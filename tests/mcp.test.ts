import assert from "node:assert/strict";
import { test } from "node:test";
import { app } from "../apps/web/server/app.ts";

function mcpRequest(body: unknown, token?: string) {
  return app.request("/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

test("MCP endpoint requires admin bearer token and advertises catalog tools", async (t) => {
  const prevToken = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = "test-mcp-token-for-unit-checks";
  t.after(() => {
    if (prevToken === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = prevToken;
  });

  const unauth = await mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } });
  assert.equal(unauth.status, 401);

  const badAuth = await mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong-token");
  assert.equal(badAuth.status, 401);

  const init = await mcpRequest(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test-agent", version: "1.0" } },
    },
    process.env.ADMIN_TOKEN,
  );
  assert.equal(init.status, 200);
  const initJson = await init.json();
  assert.equal(initJson.result.serverInfo.name, "github-resource-site");
  assert.ok(initJson.result.capabilities.tools);

  const listed = await mcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }, process.env.ADMIN_TOKEN);
  assert.equal(listed.status, 200);
  const listedJson = await listed.json();
  const names = (listedJson.result.tools as { name: string }[]).map((tool) => tool.name);
  assert.deepEqual(names.sort(), [
    "get_software",
    "list_collections",
    "list_software",
    "upsert_collection",
    "upsert_software",
  ]);

  const removedTool = await mcpRequest(
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "bind_baidu_link",
        arguments: { slug: "localsend", baiduUrl: "https://example.com/not-baidu" },
      },
    },
    process.env.ADMIN_TOKEN,
  );
  assert.equal(removedTool.status, 200);
  const removedToolJson = await removedTool.json();
  assert.equal(removedToolJson.result.isError, true);
  assert.match(removedToolJson.result.content[0].text, /not found|unknown|not available|invalid/i);
});
