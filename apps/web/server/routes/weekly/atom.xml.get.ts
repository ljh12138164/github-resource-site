import { defineHandler } from "nitro";
import { resolveLocale } from "@openpick/shared/i18n";
import { queryWeeklyFeedEntries } from "@openpick/server-core/weekly-store";
import { buildWeeklyAtomXml } from "../../feeds.ts";
import { resolvePublicOrigin } from "../../public-origin.ts";

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  const locale = resolveLocale(event.url.searchParams.get("lang"));
  try {
    const entries = await queryWeeklyFeedEntries(locale, 20);
    return new Response(buildWeeklyAtomXml(origin, entries, locale), {
      status: 200,
      headers: {
        "Content-Type": "application/atom+xml; charset=utf-8",
        "Cache-Control": "no-store",
        "Cloudflare-CDN-Cache-Control": "no-store",
      },
    });
  } catch {
    return new Response("Weekly feed temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "60" },
    });
  }
});
