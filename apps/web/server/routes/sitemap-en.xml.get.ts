import { defineHandler } from "nitro";
import { resolvePublicOrigin } from "../public-origin.ts";
import { handleSitemapShardRequest } from "../sitemap.ts";

export default defineHandler((event) =>
  handleSitemapShardRequest(resolvePublicOrigin(event.req, event.url), "en", event.req.signal),
);
