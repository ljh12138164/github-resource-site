import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { hc } from "hono/client";
import { app } from "../server/app.ts";
import type { AppType } from "../server/app.ts";
import { db, software, closeDb } from "../server/db.ts";

const client = hc<AppType>("http://localhost", {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init)),
});

test("PostgreSQL catalog: protected writes, publish, search, download counts and unpublish", async (t) => {
  const slug = `test-${Date.now()}`;
  t.after(async () => { await db().delete(software).where(eq(software.slug, slug)); await closeDb(); });
  const token = process.env.ADMIN_TOKEN;
  assert.ok(token, "A local test admin token is required");
  const headers = { Authorization: `Bearer ${token}` };
  const input = {
    slug, name: "数据库集成测试工具", summary: "验证真实存储和发布流程", description: "测试专用资料",
    category: "集成测试", repositoryUrl: "https://github.com/honojs/hono", license: "MIT",
    platform: "Windows", version: "test", officialUrl: "https://github.com/honojs/hono/releases",
    baiduUrl: "", sha256: "", published: false,
  };
  assert.equal((await client.api.admin.software.$post({ json: input })).status, 401);
  assert.equal((await client.api.ready.$get()).status, 200);
  const created = await client.api.admin.software.$post({ json: input }, { headers });
  assert.equal(created.status, 201);
  if (created.status !== 201) throw new Error("Create failed");
  const item = (await created.json()).item;
  assert.ok(item.id);
  assert.equal((await client.api.software[":slug"].$get({ param: { slug } })).status, 404);
  assert.equal((await client.api.admin.software.$post({ json: input }, { headers })).status, 409);

  const published = await client.api.admin.software[":id"].$put({ param: { id: String(item.id) }, json: { ...input, published: true } }, { headers });
  assert.equal(published.status, 200);
  const results = await client.api.software.$get({ query: { q: "集成测试工具", category: "集成测试" } });
  assert.equal(results.status, 200);
  if (results.status !== 200) throw new Error("List failed");
  assert.equal((await results.json()).items[0]?.slug, slug);

  const target = `/api/software/${slug}/download/official`;
  const redirect = await app.request(target);
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), input.officialUrl);
  const [afterClick] = await db()
    .select({ clickCount: software.clickCount })
    .from(software)
    .where(eq(software.id, item.id));
  assert.equal(afterClick!.clickCount, 1);
  assert.equal((await app.request(target, { method: "HEAD" })).status, 302);
  const [afterHead] = await db()
    .select({ clickCount: software.clickCount })
    .from(software)
    .where(eq(software.id, item.id));
  assert.equal(afterHead!.clickCount, 1);
  assert.equal((await app.request(`/api/software/${slug}/download/baidu`)).status, 404);

  const hidden = await client.api.admin.software[":id"].$put({ param: { id: String(item.id) }, json: input }, { headers });
  assert.equal(hidden.status, 200);
  assert.equal((await app.request(target)).status, 404);
  assert.equal((await client.api.software[":slug"].$get({ param: { slug } })).status, 404);

  const callMcp = async (id: number, name: string, argumentsPayload: Record<string, unknown>) => {
    const res = await app.request("/api/mcp", {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: argumentsPayload } }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };

  const mcpUpsert = await callMcp(10, "upsert_software", { ...input, version: "test-mcp", published: false });
  assert.equal(mcpUpsert.result.isError, undefined);
  assert.equal(JSON.parse(mcpUpsert.result.content[0].text).action, "updated");

  const baiduUrl = "https://pan.baidu.com/s/1mcpUnitTestPass";
  const sha256 = "a".repeat(64);
  const mcpBind = await callMcp(11, "bind_baidu_link", { slug, baiduUrl, sha256, published: true });
  assert.equal(mcpBind.result.isError, undefined);
  assert.equal(JSON.parse(mcpBind.result.content[0].text).item.baiduUrl, baiduUrl);
  assert.equal(JSON.parse(mcpBind.result.content[0].text).item.sha256, sha256);

  const mcpGet = await callMcp(12, "get_software", { slug });
  assert.equal(JSON.parse(mcpGet.result.content[0].text).item.published, true);

  const mcpList = await callMcp(13, "list_software", { q: slug, publishedOnly: true });
  assert.equal(JSON.parse(mcpList.result.content[0].text).items[0]?.slug, slug);
});
