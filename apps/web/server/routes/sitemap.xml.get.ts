import { defineHandler } from "nitro";
import { resolvePublicOrigin } from "../public-origin.ts";
import { buildSitemapIndexXml } from "../sitemap.ts";

export default defineHandler((event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  return new Response(buildSitemapIndexXml(origin), {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=86400",
    },
  });
});
