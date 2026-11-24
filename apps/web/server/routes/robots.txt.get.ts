import { defineHandler } from "nitro";
import { resolvePublicOrigin } from "../public-origin.ts";

export default defineHandler((event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  const body = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/mcp",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ].join("\n");

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
});
