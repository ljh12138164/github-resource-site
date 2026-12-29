import { defineHandler } from "nitro";
import { isLocalDirectRequest } from "../local-only.ts";

export default defineHandler((event) => {
  let path: string;
  try {
    path = decodeURIComponent(event.url.pathname);
  } catch {
    return new Response(JSON.stringify({ error: "请求路径格式不正确" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  const isLocalMcp = path === "/api/mcp" || path.startsWith("/api/mcp/");

  if (isLocalMcp && !isLocalDirectRequest(event.req, { requirePeerIp: true })) {
    return new Response(JSON.stringify({ error: "接口不存在" }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  return undefined;
});
