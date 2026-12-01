import { defineHandler } from "nitro";
import { buildAtomXml, queryRecentFeedEntries } from "../feeds.ts";
import { resolvePublicOrigin } from "../public-origin.ts";

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  const entries = await queryRecentFeedEntries(50);
  const xml = buildAtomXml(origin, entries);
  return new Response(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/atom+xml; charset=utf-8",
      "Cache-Control": "public, max-age=1800",
    },
  });
});
