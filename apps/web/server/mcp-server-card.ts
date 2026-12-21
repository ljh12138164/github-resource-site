import { defineHandler } from "nitro";
import { publicMcpOrigin, publicMcpServerCard } from "./public-mcp-discovery.ts";

export default defineHandler((event) => Response.json(publicMcpServerCard(publicMcpOrigin(event.req)), {
  headers: {
    "content-type": "application/mcp-server-card+json; charset=utf-8",
    "access-control-allow-origin": "*",
    "cache-control": "public, max-age=3600",
  },
}));
