import { defineHandler } from "nitro";
import { handlePublicMcp } from "../public-mcp.ts";

export default defineHandler((event) => handlePublicMcp(event.req));
