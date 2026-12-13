import { defineHandler } from "nitro";
import { resolvePublicOrigin } from "../public-origin.ts";

const SEARCH_CRAWLERS = [
  "Googlebot",
  "Bingbot",
  "Baiduspider",
  "Bytespider",
  "Sogou web spider",
  "YisouSpider",
  "360Spider",
  "OAI-SearchBot",
  "ChatGPT-User",
  "PerplexityBot",
  "Perplexity-User",
  "Claude-SearchBot",
  "Claude-User",
  "Applebot",
] as const;

export default defineHandler((event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  const crawlerBlocks = SEARCH_CRAWLERS.flatMap((ua) => [
    `User-agent: ${ua}`,
    "Allow: /",
    "Disallow: /api/",
    "Disallow: /stats/",
    "",
  ]);
  const body = [
    ...crawlerBlocks,
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",
    "Disallow: /api/mcp",
    "Disallow: /stats/",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ].join("\n");

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400",
    },
  });
});
