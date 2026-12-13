import { defineHandler } from "nitro";
import { resolveLocale } from "@openpick/shared/i18n";
import { buildRssXml, queryRecentFeedEntries } from "../feeds.ts";
import { resolvePublicOrigin } from "../public-origin.ts";

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  const locale = resolveLocale(event.url.searchParams.get("lang"));
  const entries = await queryRecentFeedEntries(50, locale);
  const xml = buildRssXml(origin, entries, locale);
  return new Response(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=1800",
    },
  });
});
