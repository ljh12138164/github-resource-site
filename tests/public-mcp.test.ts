import assert from "node:assert/strict";
import { test } from "node:test";
import { handlePublicMcp } from "../apps/web/server/public-mcp.ts";
import { OPENPICK_MCP_ID, publicMcpServerCard } from "../apps/web/server/public-mcp-discovery.ts";

const URL = "https://software.ljhboard.cn/mcp";
const tools = [
  "compare_software", "find_alternatives", "get_download_package",
  "get_software_detail", "list_trending_or_categories", "search_software",
];

async function call(method: string, params: Record<string, unknown> = {}, modern = false) {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });
  if (modern) {
    headers.set("mcp-protocol-version", "2026-07-28");
    headers.set("mcp-method", method);
    if (typeof params.name === "string") headers.set("mcp-name", params.name);
    if (typeof params.uri === "string") headers.set("mcp-name", params.uri);
    params = {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
      },
    };
  }
  const res = await handlePublicMcp(new Request(URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  const text = await res.text();
  const frames = text.split(/\r?\n/).filter((line) => line.startsWith("data: "));
  return { res, rpc: JSON.parse(frames.at(-1)?.slice(6) ?? text) };
}

test("public MCP serves both legacy and modern clients without administrator access", async () => {
  const { rpc: legacy } = await call("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  });
  assert.equal(legacy.result.protocolVersion, "2025-11-25");
  assert.equal(legacy.result.serverInfo.name, OPENPICK_MCP_ID.name);
  const { rpc: modern } = await call("server/discover", {}, true);
  assert.deepEqual(modern.result.supportedVersions, ["2026-07-28"]);
  for (const modern of [false, true]) {
    const { res, rpc } = await call("tools/list", {}, modern);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("mcp-session-id"), null);
    assert.deepEqual(rpc.result.tools.map((tool: { name: string }) => tool.name).sort(), tools);
    assert.equal(rpc.result.tools.every((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint), true);
    if (modern) {
      assert.equal(rpc.result.ttlMs, 3_600_000);
      assert.equal(rpc.result.cacheScope, "public");
    }
    const { rpc: write } = await call("tools/call", { name: "upsert_software", arguments: {} }, modern);
    assert.ok(write.error || write.result?.isError);
  }
});

test("discovery and resources point only to the public catalog", async () => {
  const card = publicMcpServerCard("https://software.ljhboard.cn");
  const { rpc: resource } = await call("resources/read", { uri: "mcp://server-card.json" });
  assert.deepEqual(JSON.parse(resource.result.contents[0].text), card);
  assert.equal(card.remotes[0]?.url, URL);
  const { rpc: prompt } = await call("prompts/list", {}, true);
  assert.equal(prompt.result.prompts[0].name, "recommend_oss_stack");
});

test("rejects unexpected origins, Host, HTTP methods and oversized bodies", async () => {
  const rpcHeaders = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  assert.equal((await handlePublicMcp(new Request(URL, { method: "POST", headers: { origin: "https://example.org" } }))).status, 403);
  assert.equal((await handlePublicMcp(new Request("https://example.org/mcp", { method: "POST" }))).status, 403);
  assert.equal((await handlePublicMcp(new Request(URL, { method: "GET" }))).status, 405);
  assert.equal((await handlePublicMcp(new Request(URL, { method: "POST", headers: rpcHeaders, body: " ".repeat(16_385) }))).status, 413);
});
