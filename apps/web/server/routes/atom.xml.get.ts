import { defineHandler } from "nitro";
import { resolveLocale } from "@openpick/shared/i18n";
import { buildAtomXml, queryRecentFeedEntries } from "../feeds.ts";
import { resolvePublicOrigin } from "../public-origin.ts";

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  const locale = resolveLocale(event.url.searchParams.get("lang"));
  try {
    const entries = await queryRecentFeedEntries(50);
    const xml = buildAtomXml(origin, entries, locale);
    return new Response(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/atom+xml; charset=utf-8",
        "Cache-Control": "public, max-age=1800",
      },
    });
  } catch {
    return new Response("Service temporarily unavailable", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "60",
      },
    });
  }
});
