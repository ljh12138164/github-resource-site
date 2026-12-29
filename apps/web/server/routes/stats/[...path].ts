import { defineHandler } from "nitro";

const UMAMI_ORIGIN = "https://analytics.ljhboard.cn";

const MAX_STATS_BODY_BYTES = 8_192;

async function readBoundedBody(stream: ReadableStream<Uint8Array> | null): Promise<Uint8Array | null> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_STATS_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } finally {
    reader.releaseLock();
  }
}

/** 同源代理 Umami 统计脚本与上报接口，降低浏览器拦截率 */
export default defineHandler(async (event) => {
  const subpath = event.url.pathname.replace(/^\/stats\/?/, "");
  const method = event.req.method.toUpperCase();

  const isScript = subpath === "script.js" && (method === "GET" || method === "HEAD");
  const isSend = subpath === "api/send" && method === "POST";
  if (!isScript && !isSend) {
    return new Response("Not Found", { status: 404 });
  }

  let sendBody: Uint8Array<ArrayBuffer> | undefined;
  if (isSend) {
    const contentLength = Number(event.req.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_STATS_BODY_BYTES) {
      return new Response("Payload Too Large", { status: 413 });
    }
    const bounded = await readBoundedBody(event.req.body);
    if (bounded === null) {
      return new Response("Payload Too Large", { status: 413 });
    }
    sendBody = new Uint8Array(bounded);
  }

  const upstreamHeaders = new Headers();
  for (const name of ["user-agent", "accept", "accept-language", "content-type", "referer", "x-forwarded-for"]) {
    const val = event.req.headers.get(name);
    if (val) upstreamHeaders.set(name, val);
  }

  try {
    const res = await fetch(`${UMAMI_ORIGIN}/${subpath}`, {
      method,
      headers: upstreamHeaders,
      body: isSend ? sendBody : undefined,
      signal: AbortSignal.timeout(8_000),
    });

    const outHeaders = new Headers();
    const contentType = res.headers.get("content-type");
    if (contentType) outHeaders.set("content-type", contentType);
    outHeaders.set("cache-control", isScript ? "public, max-age=86400, s-maxage=604800" : "no-store");

    return new Response(method === "HEAD" ? null : res.body, {
      status: res.status,
      headers: outHeaders,
    });
  } catch {
    return new Response(null, { status: 502 });
  }
});
