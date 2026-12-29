import { traceLlmCall } from "./phoenix-trace.ts";

// Change the version whenever weights, document formatting or pooling change.
export const embeddingVersion = "qwen3-embedding-0.6b-q8_0:last:v1";
export const dimensions = 1024;

export function normalizeVector(values: number[]): Float32Array {
  if (!Array.isArray(values) || values.length !== dimensions || !values.every(Number.isFinite)) {
    throw new Error("Invalid embedding dimensions or values");
  }
  const magnitude = Math.hypot(...values);
  if (!Number.isFinite(magnitude) || !magnitude) throw new Error("Invalid embedding norm");
  return Float32Array.from(values, (value) => value / magnitude);
}

function buildEmbeddingsUrl(rawBase: string): string {
  const trimmed = rawBase.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/embeddings")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/embeddings`;
  return `${trimmed}/v1/embeddings`;
}

function isLoopbackHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export async function embedText(base: string, text: string, timeout: number) {
  const endpointUrl = buildEmbeddingsUrl(base);
  const apiKey = process.env.LLM_API_KEY?.trim();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey && !isLoopbackHost(endpointUrl)) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return traceLlmCall(
    {
      name: "embed.wiki",
      kind: "EMBEDDING",
      model: "openpick-embed",
      provider: "openai",
      feature: "wiki-embed",
      target: endpointUrl,
      input: text,
      metadata: { inputLength: text.length },
    },
    async (ctx) => {
      const response = await fetch(endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "openpick-embed", input: text }),
        signal: AbortSignal.timeout(timeout),
        redirect: "error",
      });
      if (!response.ok) throw new Error("Embedding endpoint HTTP " + response.status);
      const result = await response.json();
      ctx.setOutput(`dim=${dimensions}`);
      ctx.setTokens({
        prompt: result?.usage?.prompt_tokens,
        total: result?.usage?.total_tokens,
      });
      return normalizeVector(result.data?.[0]?.embedding);
    },
  );
}

export function embeddingQuery(question: string, previous = "") {
  return "Instruct: Given a software search request, retrieve applications that match its intended use and platform.\nQuery: "
    + [previous, question].filter(Boolean).join("\n");
}
