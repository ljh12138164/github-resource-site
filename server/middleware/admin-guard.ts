import { defineHandler } from "nitro";
import { isLocalDirectRequest } from "../local-only.ts";

export default defineHandler((event) => {
  const path = event.url.pathname;
  if ((path === "/admin" || path.startsWith("/admin/")) && !isLocalDirectRequest(event.req)) {
    return new Response("页面不存在", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return undefined;
});
