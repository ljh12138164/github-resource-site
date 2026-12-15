import { SpanStatusCode, type Tracer } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BasicTracerProvider, BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";

const MAX_TEXT_CHARS = 16_000;
const PROJECT_NAME = "github-resource-site";

export interface PhoenixTokenCounts {
  prompt?: number;
  completion?: number;
  total?: number;
}

export interface PhoenixTraceOptions {
  name: string;
  kind?: "LLM" | "EMBEDDING";
  model: string;
  provider?: string;
  feature: string;
  target?: string;
  input?: string;
  metadata?: Record<string, unknown>;
}

export interface PhoenixTraceContext {
  markFirstToken: () => void;
  setOutput: (text: string) => void;
  setModel: (model: string) => void;
  setTokens: (tokens: PhoenixTokenCounts) => void;
  setMetadata: (extra: Record<string, unknown>) => void;
}

const noopContext: PhoenixTraceContext = {
  markFirstToken: () => undefined,
  setOutput: () => undefined,
  setModel: () => undefined,
  setTokens: () => undefined,
  setMetadata: () => undefined,
};

interface TracerState {
  key: string;
  provider: BasicTracerProvider;
  tracer: Tracer;
}

let cachedState: TracerState | null = null;

function resolveEndpoint(raw?: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return null;
    }
    const cleanPath = url.pathname.replace(/\/+$/, "");
    url.pathname = cleanPath.endsWith("/v1/traces") ? cleanPath : `${cleanPath}/v1/traces`;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function getTracerState(): TracerState | null {
  const endpoint = resolveEndpoint(process.env.PHOENIX_COLLECTOR_ENDPOINT);
  const apiKey = process.env.PHOENIX_API_KEY?.trim();
  if (!endpoint || !apiKey) return null;

  const key = `${endpoint}\n${apiKey}`;
  if (cachedState?.key === key) return cachedState;

  try {
    if (cachedState) {
      void cachedState.provider.shutdown().catch(() => undefined);
      cachedState = null;
    }
    const exporter = new OTLPTraceExporter({
      url: endpoint,
      headers: { Authorization: `Bearer ${apiKey}` },
      timeoutMillis: 5_000,
    });
    const processor = new BatchSpanProcessor(exporter, {
      maxQueueSize: 512,
      maxExportBatchSize: 64,
      scheduledDelayMillis: 3_000,
      exportTimeoutMillis: 5_000,
    });
    const provider = new BasicTracerProvider({
      resource: resourceFromAttributes({
        "service.name": PROJECT_NAME,
        "openinference.project.name": PROJECT_NAME,
      }),
      spanProcessors: [processor],
    });
    cachedState = { key, provider, tracer: provider.getTracer(PROJECT_NAME) };
    return cachedState;
  } catch {
    return null;
  }
}

function truncateText(value: string): string {
  return value.length <= MAX_TEXT_CHARS ? value : value.slice(0, MAX_TEXT_CHARS);
}

function isValidTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export async function traceLlmCall<T>(
  options: PhoenixTraceOptions,
  fn: (ctx: PhoenixTraceContext) => Promise<T>,
): Promise<T> {
  const state = getTracerState();
  if (!state) return fn(noopContext);

  const startedAt = Date.now();
  let modelName = options.model;
  let outputText: string | undefined;
  let ttftMs: number | undefined;
  let tokens: PhoenixTokenCounts = {};
  let extraMetadata: Record<string, unknown> = options.metadata ? { ...options.metadata } : {};

  const span = (() => {
    try {
      return state.tracer.startSpan(options.name);
    } catch {
      return null;
    }
  })();

  if (!span) return fn(noopContext);

  const ctx: PhoenixTraceContext = {
    markFirstToken: () => {
      if (ttftMs === undefined) ttftMs = Date.now() - startedAt;
    },
    setOutput: (text: string) => {
      outputText = text;
    },
    setModel: (model: string) => {
      if (model.trim()) modelName = model.trim();
    },
    setTokens: (next: PhoenixTokenCounts) => {
      tokens = { ...tokens, ...next };
    },
    setMetadata: (extra: Record<string, unknown>) => {
      extraMetadata = { ...extraMetadata, ...extra };
    },
  };

  let failed = false;
  try {
    const result = await fn(ctx);
    try {
      span.setStatus({ code: SpanStatusCode.OK });
    } catch {}
    return result;
  } catch (error) {
    failed = true;
    try {
      span.recordException(error instanceof Error ? error : new Error(String(error)));
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
    } catch {}
    throw error;
  } finally {
    try {
      const kind = options.kind ?? "LLM";
      span.setAttribute("openinference.span.kind", kind);
      span.setAttribute(kind === "EMBEDDING" ? "embedding.model_name" : "llm.model_name", modelName);
      if (options.provider) span.setAttribute("llm.provider", options.provider);
      if (options.input !== undefined) span.setAttribute("input.value", truncateText(options.input));
      if (outputText !== undefined) span.setAttribute("output.value", truncateText(outputText));
      if (isValidTokenCount(tokens.prompt)) span.setAttribute("llm.token_count.prompt", tokens.prompt);
      if (isValidTokenCount(tokens.completion)) {
        span.setAttribute("llm.token_count.completion", tokens.completion);
      }
      if (isValidTokenCount(tokens.total)) span.setAttribute("llm.token_count.total", tokens.total);
      const metadataPayload = {
        feature: options.feature,
        ...(options.target ? { target: options.target } : {}),
        ...(ttftMs !== undefined ? { ttftMs } : {}),
        ...(failed ? { error: true } : {}),
        ...extraMetadata,
      };
      span.setAttribute("metadata", truncateText(JSON.stringify(metadataPayload)));
      span.end();
    } catch {}
  }
}

export async function flushPhoenixTraces(): Promise<void> {
  if (!cachedState) return;
  try {
    await cachedState.provider.forceFlush();
  } catch {}
}

export async function resetPhoenixTracerForTest(): Promise<void> {
  if (!cachedState) return;
  const state = cachedState;
  cachedState = null;
  try {
    await state.provider.shutdown();
  } catch {}
}
