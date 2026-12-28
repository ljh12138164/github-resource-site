import { defineHandler } from "nitro";

const UMAMI_ORIGIN = "https://analytics.ljhboard.cn";

/** 同源代理 Umami 统计脚本与上报接口，降低浏览器拦截率 */
export default defineHandler(async (event) => {
  const subpath = event.url.pathname.replace(/^\/stats\/?/, "");
  const method = event.req.method.toUpperCase();

  const isScript = subpath === "script.js" && (method === "GET" || method === "HEAD");
  const isSend = subpath === "api/send" && method === "POST";
  if (!isScript && !isSend) {
    return new Response("Not Found", { status: 404 });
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
      body: isSend ? await event.req.arrayBuffer() : undefined,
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
