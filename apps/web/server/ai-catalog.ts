import { defineHandler } from "nitro";
import { publicMcpOrigin } from "./public-mcp-discovery.ts";

export default defineHandler((event) => {
  const origin = publicMcpOrigin(event.req);
  const isArd = new URL(event.req.url).pathname.endsWith("/ard.json");
  return Response.json({
    specVersion: "1.0",
    entries: [{
      identifier: `urn:air:${new URL(origin).hostname}:mcp:openpick`,
      displayName: "OpenPick MCP",
      type: "application/mcp-server-card+json",
      url: `${origin}/mcp/server-card`,
      representativeQueries: [
        "find open source software on github",
        "compare open source tools",
        "GitHub 开源软件推荐",
      ],
    }],
  }, {
    headers: {
      "content-type": isArd
        ? "application/ard+json; charset=utf-8"
        : "application/ai-catalog+json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=3600",
    },
  });
});
