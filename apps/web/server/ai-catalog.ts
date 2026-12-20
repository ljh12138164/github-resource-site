import { defineHandler } from "nitro";
import { publicMcpOrigin } from "./public-mcp-discovery.ts";

export default defineHandler((event) => {
  const origin = publicMcpOrigin(event.req);
  return Response.json({
    specVersion: "1.0",
    entries: [{
      identifier: `urn:air:${new URL(origin).hostname}:mcp:openpick`,
      type: "application/mcp-server-card+json",
      url: `${origin}/mcp/server-card`,
    }],
  }, {
    headers: {
      "content-type": "application/ai-catalog+json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=3600",
    },
  });
});
