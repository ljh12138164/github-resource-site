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

export async function embedText(base: string, text: string, timeout: number) {
  return traceLlmCall(
    {
      name: "embed.wiki",
      kind: "EMBEDDING",
      model: "openpick-embed",
      provider: "openai",
      feature: "wiki-embed",
      target: base,
      input: text,
      metadata: { inputLength: text.length },
    },
    async (ctx) => {
      const response = await fetch(base.replace(/\/+$/, "") + "/embeddings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
