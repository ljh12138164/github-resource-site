import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { auditGeo, geoLocales, validateGeoOrigin } from "../../../scripts/audit-geo.mjs";

// Chosen by the operator at launch, never by a tool argument.
const origin = validateGeoOrigin(process.env.OPENPICK_GEO_ORIGIN || "http://127.0.0.1:3000");

const server = () => {
  const mcp = new McpServer({ name: "openpick-local-geo", version: "1.0.0" });
  mcp.registerTool("audit_technical_geo", {
    description: "Check one LocalSend locale for SSR facts, canonical URL, linked source schema, Markdown and public search-crawler policy. Read-only; no external measurements.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: z.strictObject({ locale: z.enum(geoLocales).default("en") }),
  }, async ({ locale }) => {
    try {
      const result = await auditGeo(origin, [locale]);
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      // Avoid forwarding external HTML or detailed socket diagnostics as agent context.
      const issue = error instanceof Error ? error.name : "AuditError";
      return {
        isError: true,
        content: [{ type: "text", text: `GEO audit unavailable or a standard check failed (${issue}). Run the local CLI for details.` }],
      };
    }
  });
  return mcp;
};

await serveStdio(server);
