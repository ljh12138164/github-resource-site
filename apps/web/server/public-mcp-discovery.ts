export const OPENPICK_MCP_ID = {
  name: "cn.ljhboard.software/openpick",
  title: "OpenPick (SoftRack)",
  version: "1.0.0",
  description: "Read-only discovery, comparison and official downloads for published open-source software.",
} as const;

const DEFAULT_ORIGIN = "https://software.ljhboard.cn";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function publicMcpOrigin(request: Request) {
  const requestUrl = new URL(request.url);
  const configured = process.env.PUBLIC_URL?.trim();
  if (configured) {
    try {
      const origin = new URL(configured);
      if (["https:", "http:"].includes(origin.protocol)) return origin.origin;
    } catch {
      // Never use a caller-provided forwarded host as a citation origin.
    }
  }
  if (process.env.NODE_ENV !== "production" && LOCAL_HOSTS.has(requestUrl.hostname)) return requestUrl.origin;
  return DEFAULT_ORIGIN;
}

export function publicMcpServerCard(origin: string) {
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    ...OPENPICK_MCP_ID,
    websiteUrl: `${origin}/mcp-guide.html`,
    remotes: [{
      type: "streamable-http",
      url: `${origin}/mcp`,
      supportedProtocolVersions: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"],
    }],
  };
}
