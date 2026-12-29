import { defineHandler } from "nitro";
import { resolvePublicOrigin } from "../public-origin.ts";
import { handleSitemapShardRequest } from "../sitemap.ts";

export default defineHandler((event) =>
  handleSitemapShardRequest(resolvePublicOrigin(event.req, event.url), "de", event.req.signal),
);
