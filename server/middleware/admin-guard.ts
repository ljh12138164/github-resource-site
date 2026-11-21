import { defineHandler } from "nitro";
import { isLocalDirectRequest } from "../local-only.ts";

export default defineHandler((event) => {
  const path = event.url.pathname;
  const isAdminPage = path === "/admin" || path.startsWith("/admin/");
  const isLocalApi =
    path === "/api/admin" ||
    path.startsWith("/api/admin/") ||
    path === "/api/mcp" ||
    path.startsWith("/api/mcp/");

  if ((isAdminPage || isLocalApi) && !isLocalDirectRequest(event.req, { requirePeerIp: true })) {
    if (isLocalApi) {
      return new Response(JSON.stringify({ error: "接口不存在" }), {
        status: 404,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }
    return new Response("页面不存在", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return undefined;
});
