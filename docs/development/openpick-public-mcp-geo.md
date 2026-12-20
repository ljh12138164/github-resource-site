# Public MCP and technical GEO

OpenPick's public catalog MCP is separate from its existing loopback-only administrator MCP. The public service uses the official dual-era Streamable HTTP SDK. It exposes only six tools, a stable catalog-information resource, a server-card resource, and a recommendation prompt. Read-only catalog queries run inside read-only PostgreSQL transactions, with bounded output, statement timeout, and at most two concurrent catalog transactions per app process. Nginx applies a route-specific body, rate and connection cap. No public tool invokes an AI model, writes data, executes a download, or fetches a user-supplied URL.

## Public endpoints

| Path | Purpose |
| --- | --- |
| `/mcp` | Public Streamable HTTP MCP |
| `/mcp/server-card`, `/.well-known/mcp/server-card.json` | Server connection card |
| `/.well-known/ai-catalog.json` | Server card discovery |
| `/mcp-guide.html` | Client setup, also linked from site footer and `/llms.txt` |
| `/api/mcp` | Existing private administration; unchanged |

The download tool only lists known assets on the project's own GitHub Releases. It excludes obsolete versions and mirror URLs, uses the stored platform/architecture metadata, and only reports a SHA-256 value that is recorded and well-formed. An unclassified macOS installer is not assumed to support a requested architecture. Summary and tag data are supplied for citation, not execution.

The two protocol eras are exercised separately. Discovery caches static tool/resource metadata on 2026 clients; HTTP requests and dynamic catalog tools are not publicly cached.

## Local GEO audit

The existing six locale detail pages now expose linked application/source entities, visible upstream links and license facts. Exported Markdown labels technical facts and distinguishes the README sync date. Unknown source and license values are not invented. Curated comparison pages link to upstream evidence where available.

With development or a built local site running, check all locale views (HTML without JavaScript, structured data, Markdown and robots):

```sh
node scripts/audit-geo.mjs http://127.0.0.1:3000
```

For internal agent use, configure a **local stdio** MCP command, from the repo root:

```sh
node apps/web/scripts/geo-mcp.mjs
```

The one audit tool takes a locale. Its site origin is fixed at launch (default `http://127.0.0.1:3000`; override with `OPENPICK_GEO_ORIGIN`). The audit accepts only local loopback or the exact canonical SoftRack origin, never follows redirects, and limits fetch sizes and time. It checks extractability and provenance, not AI citation probability.

Paid citation monitoring, publishing, MCP Apps, and external-source rewrite automation are not enabled. Previously removed cloud-drive functionality is not restored.
