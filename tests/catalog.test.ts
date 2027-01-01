import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, inArray, like } from "drizzle-orm";
import { hc } from "hono/client";
import { app } from "../apps/web/server/app.ts";
import type { AppType } from "../apps/web/server/app.ts";
import {
  db,
  githubRepositories,
  software,
  softwarePackages,
  softwareReviews,
  closeDb,
  pgClient,
} from "@openpick/server-core/db";
import { getWiki, pendingWiki, saveWiki, pendingEmbeddings, saveEmbedding } from "@openpick/server-core/wiki";
import { retrieveSoftware } from "../apps/web/server/chat-retrieval.ts";
import { loadWorkerConfig } from "@openpick/worker-core/config";
import { runWorkerSweep, syncPackagesStage } from "@openpick/worker-core/tasks";

const client = hc<AppType>("http://localhost", {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init)),
});

test("software chat prefers Mac local model, falls back to Gemini gateway, and recovers with Mac", async (t) => {
  const env = ["CHAT_GEMINI_GATEWAY_URL", "CHAT_GEMINI_GATEWAY_TOKEN", "CHAT_LLM_URL", "CHAT_LLM_FAST_URL", "CHAT_EMBED_URL"] as const;
  const saved = env.map((name) => process.env[name]);
  t.after(async () => {
    env.forEach((name, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
    await closeDb();
  });
  process.env.CHAT_GEMINI_GATEWAY_URL = "https://gateway.invalid/v1";
  process.env.CHAT_GEMINI_GATEWAY_TOKEN = "test-gateway-token";
  process.env.CHAT_LLM_URL = "https://mac.invalid/v1";
  delete process.env.CHAT_LLM_FAST_URL;
  delete process.env.CHAT_EMBED_URL;
  t.mock.timers.enable({ apis: ["Date"] });
  const calls: Array<[string, string, string | null]> = [];
  let quotaExhausted = false;
  let macOnline = true;
  let macChatFail = false;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname.endsWith("/models")) {
      assert.equal(url.hostname, "mac.invalid");
      return macOnline
        ? Response.json({ data: [{ id: "MiniCPM5-15B-A2.5B" }] })
        : new Response(null, { status: 503 });
    }
    assert.ok(url.pathname.endsWith("/chat/completions"));
    const { model } = await request.json() as { model: string };
    calls.push([url.hostname, model, request.headers.get("authorization")]);
    if (url.hostname === "mac.invalid") {
      assert.equal(model, "MiniCPM5-15B-A2.5B");
      if (macChatFail) {
        return Response.json({ error: { message: "Mac busy" } }, { status: 503 });
      }
    } else {
      assert.equal(url.hostname, "gateway.invalid");
      if (quotaExhausted) {
        return Response.json({ error: { message: "Quota exhausted" } }, { status: 429 });
      }
    }
    const chunk = { id: "test", model, choices: [{ index: 0, delta: { role: "assistant", content: "推荐结果" }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
  const post = () => app.request("/api/software-chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "LocalSend" }] }),
  });
  const available = async () => (await app.request("/api/software-chat")).json();

  // 1. Mac online -> preferred first without touching Gemini gateway.
  assert.match(await (await post()).text(), /event: done/);
  assert.deepEqual(calls, [["mac.invalid", "MiniCPM5-15B-A2.5B", "Bearer local-no-auth"]]);

  // 2. Mac chat error -> seamlessly falls back to Gemini gateway and cools down Mac cache.
  macChatFail = true;
  assert.match(await (await post()).text(), /event: done/);
  assert.deepEqual(calls.slice(1), [
    ["mac.invalid", "MiniCPM5-15B-A2.5B", "Bearer local-no-auth"],
    ["gateway.invalid", "gemma-4-26b-a4b-it", "Bearer test-gateway-token"],
  ]);

  // 3. While Mac is offline/cooled down -> alternates Gemini gateway models.
  macOnline = false;
  assert.match(await (await post()).text(), /event: done/);
  assert.deepEqual(calls.at(-1), ["gateway.invalid", "gemma-4-31b-it", "Bearer test-gateway-token"]);

  // 4. Both Mac offline and Gemini exhausted -> unavailable + 503.
  quotaExhausted = true;
  assert.match(await (await post()).text(), /"available":false/);
  assert.deepEqual(await available(), { available: false });
  assert.equal((await post()).status, 503);

  // 5. Mac recovers after cooldown -> becomes available and takes priority again.
  macOnline = true;
  macChatFail = false;
  t.mock.timers.setTime(Date.now() + 16_000);
  assert.deepEqual(await available(), { available: true });
  assert.match(await (await post()).text(), /event: done/);
  assert.deepEqual(calls.at(-1), ["mac.invalid", "MiniCPM5-15B-A2.5B", "Bearer local-no-auth"]);
});

test("PostgreSQL catalog: MCP writes, publish, search, download counts and unpublish", async (t) => {
  const slug = `test-${Date.now()}`;
  t.after(async () => { await db().delete(software).where(eq(software.slug, slug)); await closeDb(); });
  const token = process.env.ADMIN_TOKEN;
  assert.ok(token, "A local test admin token is required");
  const headers = { Authorization: `Bearer ${token}` };
  const input = {
    slug, name: "数据库集成测试工具", summary: "验证真实存储和发布流程", description: "测试专用资料",
    category: "集成测试", repositoryUrl: "https://github.com/honojs/hono", license: "MIT",
    platform: "Windows", version: "test", officialUrl: "https://github.com/honojs/hono/releases",
    sha256: "", published: false,
  };
  assert.equal((await app.request("/api/admin/software", { method: "POST" })).status, 404);
  assert.equal((await client.api.ready.$get()).status, 200);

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

  const mcpCreate = await callMcp(1, "upsert_software", input);
  assert.equal(mcpCreate.result.isError, undefined);
  const createdPayload = JSON.parse(mcpCreate.result.content[0].text);
  assert.equal(createdPayload.action, "created");
  const item = createdPayload.item;
  assert.ok(item.id);
  assert.equal((await client.api.software[":slug"].$get({ param: { slug }, query: {} })).status, 404);

  const { softwareMarkdown } = await import("../apps/web/server/software-markdown.ts");
  const markdown = () => softwareMarkdown(new Request("https://example.com/"), "https://example.com", "/software/" + slug, "zh", true);
  assert.equal((await markdown()).status, 404);
  const mcpPublish = await callMcp(2, "upsert_software", { ...input, published: true });
  assert.equal(mcpPublish.result.isError, undefined);
  assert.equal(JSON.parse(mcpPublish.result.content[0].text).action, "updated");

  assert.equal((await markdown()).status, 200);
  const [initialWiki] = await pendingWiki(1, slug);
  assert.ok(initialWiki);
  assert.equal(await saveWiki(slug, initialWiki.revision, "按用途查找工具"), true);
  assert.equal((await getWiki(slug))?.scenario, "按用途查找工具");
  const [embeddingTarget] = await pendingEmbeddings(1, slug);
  assert.ok(embeddingTarget?.source.includes("按用途查找工具"));
  const values = Array<number>(1024).fill(0);
  values[0] = 1;
  assert.equal(await saveEmbedding(slug, initialWiki.revision, values), true);
  assert.equal((await pendingEmbeddings(1, slug)).length, 0);
  const previousBase = process.env.CHAT_EMBED_URL;
  process.env.CHAT_EMBED_URL = "http://embedding.local/v1";
  const embeddingFetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: [{ embedding: values }] }));
  try {
    assert.equal((await retrieveSoftware("xyzzy"))[0]?.slug, slug);
    embeddingFetch.mock.mockImplementation(async () => { throw new Error("timeout"); });
    assert.equal((await retrieveSoftware(slug))[0]?.slug, slug);
  } finally {
    embeddingFetch.mock.restore();
    if (previousBase === undefined) delete process.env.CHAT_EMBED_URL;
    else process.env.CHAT_EMBED_URL = previousBase;
  }
  await db().update(software).set({ summary: "修改后的软件简介" }).where(eq(software.id, item.id));
  assert.equal(await getWiki(slug), undefined);
  assert.equal(await saveEmbedding(slug, initialWiki.revision, values), false);
  assert.equal(await saveWiki(slug, initialWiki.revision, "过期的用途"), false);
  const [updatedWiki] = await pendingWiki(1, slug);
  assert.ok(updatedWiki);
  assert.equal(await saveWiki(slug, updatedWiki.revision, "更新后的用途"), true);

  const results = await client.api.software.$get({ query: { q: "集成测试工具", category: "集成测试" } });
  assert.equal(results.status, 200);
  if (results.status !== 200) throw new Error("List failed");
  const listedItem = (await results.json()).items[0];
  assert.equal(listedItem?.slug, slug);
  assert.equal(Object.hasOwn(listedItem!, "readme"), false);
  assert.equal(Object.hasOwn(listedItem!, "aiSummary"), false);

  const target = `/api/software/${slug}/download/official`;
  const redirect = await app.request(target);
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), input.officialUrl);
  const [afterClick] = await db()
    .select({ clickCount: software.clickCount })
    .from(software)
    .where(eq(software.id, item.id));
  assert.equal(afterClick!.clickCount, 1);
  assert.equal((await pendingWiki(1, slug)).length, 0);
  assert.equal((await app.request(target, { method: "HEAD" })).status, 302);
  const [afterHead] = await db()
    .select({ clickCount: software.clickCount })
    .from(software)
    .where(eq(software.id, item.id));
  assert.equal(afterHead!.clickCount, 1);
  assert.equal((await app.request(`/api/software/${slug}/download/baidu`)).status, 404);

  const mcpHide = await callMcp(3, "upsert_software", { ...input, published: false });
  assert.equal(mcpHide.result.isError, undefined);
  assert.equal((await markdown()).status, 404);
  assert.equal(await getWiki(slug), undefined);
  assert.equal((await app.request(target)).status, 404);
  assert.equal((await client.api.software[":slug"].$get({ param: { slug }, query: {} })).status, 404);

  const mcpUpsert = await callMcp(10, "upsert_software", { ...input, version: "test-mcp", published: false });
  assert.equal(mcpUpsert.result.isError, undefined);
  assert.equal(JSON.parse(mcpUpsert.result.content[0].text).action, "updated");

  const sha256 = "a".repeat(64);
  const mcpBind = await callMcp(11, "upsert_software", { ...input, sha256, published: true });
  assert.equal(mcpBind.result.isError, undefined);
  assert.equal(JSON.parse(mcpBind.result.content[0].text).item.sha256, sha256);

  const mcpGet = await callMcp(12, "get_software", { slug });
  assert.equal(JSON.parse(mcpGet.result.content[0].text).item.published, true);

  const mcpList = await callMcp(13, "list_software", { q: slug, publishedOnly: true });
  assert.equal(JSON.parse(mcpList.result.content[0].text).items[0]?.slug, slug);
});

test("software detail surfaces related published projects", async (t) => {
  const nowMs = Date.now();
  const prefix = `detail-test-${nowMs}`;
  const repoIds = Array.from({ length: 203 }, (_, idx) => String(nowMs * 1000 + idx));
  t.after(async () => {
    await db().delete(software).where(like(software.slug, `${prefix}-%`));
    await db().delete(githubRepositories).where(inArray(githubRepositories.repoId, repoIds));
    await closeDb();
  });
  await db().insert(githubRepositories).values(
    repoIds.map((repoId, idx) => ({
      repoId,
      fullName: `example/${prefix}-${idx + 1}`,
      verifiedAt: new Date().toISOString(),
    })),
  );
  const insertedReviews = await db().insert(softwareReviews).values(
    repoIds.map((repoId) => ({
      repoId,
      policyVersion: "v1",
      evidenceHash: `ev-${prefix}-${repoId}`,
      decision: "approved",
      reviewerKind: "auto",
    })),
  ).returning({ id: softwareReviews.id, repoId: softwareReviews.repoId });
  for (const rev of insertedReviews) {
    await db()
      .update(githubRepositories)
      .set({ currentReviewId: String(rev.id) })
      .where(eq(githubRepositories.repoId, rev.repoId));
  }
  const base = {
    name: "Detail test", summary: "Test", description: "", category: prefix,
    repositoryUrl: "https://github.com/example/tool", license: "MIT", platform: "Windows",
    version: "v1", officialUrl: "https://github.com/example/tool/releases", published: true,
  };
  await db().insert(software).values([
    { ...base, slug: `${prefix}-main`, tags: [`${prefix}-tag`], githubRepoId: repoIds[0] },
    ...repoIds.slice(3).map((githubRepoId, i) => ({
      ...base, slug: `${prefix}-noise-${i}`, summary: "Unrelated", stars: 10000, githubRepoId,
    })),
    { ...base, slug: `${prefix}-category`, summary: "Unrelated", stars: 999, githubRepoId: repoIds[1] },
    { ...base, slug: `${prefix}-tag`, category: `${prefix}-other`, tags: [`${prefix}-tag`], githubRepoId: repoIds[2] },
    { ...base, slug: `${prefix}-hidden`, published: false },
    { ...base, slug: `${prefix}-unrelated`, category: `${prefix}-other`, stars: 50_000 },
  ]);

  await pgClient()`INSERT INTO alternative_reviews (source_id,target_id,decision)
    SELECT s.id,t.id,'same' FROM software s CROSS JOIN software t
    WHERE s.slug=${prefix + "-main"} AND t.slug=${prefix + "-tag"}`;
  const response = await client.api.software[":slug"].$get({ param: { slug: `${prefix}-main` }, query: {} });
  assert.equal(response.status, 200);
  if (response.status !== 200) throw new Error("Detail failed");
  const detail = await response.json();
  assert.deepEqual(detail.related.map(({ slug }) => slug), [`${prefix}-tag`]);
  const api = client.api.software[":slug"].alternatives;
  const param = { slug: `${prefix}-main` };
  const peer = await api.$get({ param, query: { platform: "windows", lang: "es" } });
  assert.equal(peer.status, 200);
  if (peer.status !== 200) throw new Error("Alternatives failed");
  assert.deepEqual((await peer.json()).items.map(row => row.slug), [`${prefix}-tag`]);
  const none = await api.$get({ param, query: { platform: "linux" } });
  assert.equal(none.status, 200);
  if (none.status !== 200) throw new Error("Empty result failed");
  assert.deepEqual((await none.json()).items, []);
  const missing = await api.$get({ param: { slug: `${prefix}-missing` }, query: {} });
  assert.equal(missing.status, 404);
});

test("remote worker accepts long READMEs, skips stale summaries and keeps official downloads", async (t) => {
  const previousToken = process.env.WORKER_TOKEN;
  process.env.WORKER_TOKEN = "test-worker-token";
  const slug = `worker-test-${Date.now()}`;
  t.after(async () => {
    if (previousToken === undefined) delete process.env.WORKER_TOKEN;
    else process.env.WORKER_TOKEN = previousToken;
    await db().delete(software).where(eq(software.slug, slug));
    await closeDb();
  });

  const post = (payload: object) => app.request("/api/worker/ingest", {
    method: "POST",
    headers: { Authorization: "Bearer test-worker-token", "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const [item] = await db().insert(software).values({
    slug, name: "Worker test", summary: "Worker test", description: "", category: "Test",
    repositoryUrl: "https://github.com/example/tool", license: "MIT", platform: "Windows",
    version: "v2", officialUrl: "https://github.com/example/tool/releases", published: true,
  }).returning();
  assert.ok(item);

  const url = `/api/worker/state?slug=${slug}`;
  const state = async () => {
    const response = await app.request(url, { headers: { Authorization: "Bearer test-worker-token" } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const readme = "a".repeat(180_000);
  assert.equal((await post({ action: "readme", slug, readme })).status, 200);
  const firstState = await state();
  const readmeUpdatedAt = firstState.summarizeTargets[0].readmeUpdatedAt;
  assert.equal(typeof readmeUpdatedAt, "string");

  assert.equal((await post({ action: "readme", slug, readme: "new README" })).status, 200);
  const summary = { action: "summary", slug, aiSummary: "summary", tags: [], model: "test" };
  assert.equal((await post({ ...summary, readmeUpdatedAt })).status, 409);
  const newState = await state();
  assert.equal(newState.summarizeTargets[0].readme, "new README");
  assert.equal((await post({ ...summary, readmeUpdatedAt: newState.summarizeTargets[0].readmeUpdatedAt })).status, 200);
  assert.equal((await post({ ...summary, locale: "de", readmeUpdatedAt: newState.summarizeTargets[0].readmeUpdatedAt })).status, 200);
  const translation = async () => (await db().select().from(software).where(eq(software.slug, slug)))[0]!.translations?.de;
  const beforeNotes = await translation();
  assert.equal((await post({
    action: "release-notes", slug, locale: "de", version: "v2", releaseNotes: "changes", releaseNotesSummary: "Neu",
  })).status, 200);
  const afterNotes = await translation();
  assert.ok(afterNotes?.releaseNotesUpdatedAt);
  assert.equal(afterNotes.updatedAt, beforeNotes?.updatedAt);

  const pkg = {
    softwareId: item.id, os: "Windows", fileName: "test.exe",
    officialUrl: "https://github.com/example/tool/releases/download/v2/test.exe",
  };
  await db().insert(softwarePackages).values({ ...pkg, version: "v1" });
  await db().insert(softwarePackages).values({ ...pkg, version: "v2", os: "Linux", fileName: "test.AppImage" });
  await db().insert(softwarePackages).values({ ...pkg, version: "v2", os: "Android", fileName: "test.apk" });
  await db().insert(softwarePackages).values({ ...pkg, version: "v2", os: "iOS", fileName: "test.ipa" });
  const [setup, portable] = await db().insert(softwarePackages).values([
    { ...pkg, version: "v2", arch: "x64" },
    { ...pkg, version: "v2", arch: "x64", fileName: "test-portable.zip" },
  ]).returning();
  assert.ok(setup && portable);
  const detail = await (await app.request(`/api/software/${slug}`)).json();
  assert.deepEqual(
    detail.packages.map((p: { version: string; fileName: string }) => `${p.version}/${p.fileName}`).sort(),
    ["v1/test.exe", "v2/test.AppImage", "v2/test.apk", "v2/test.exe", "v2/test.ipa"],
  );
  assert.equal((await app.request(`/api/software/${slug}/download/official?packageId=${portable.id}`)).status, 302);
  assert.equal((await app.request(`/api/software/${slug}/download/official?packageId=${setup.id}`)).headers.get("location"), setup.officialUrl);
  assert.equal("baiduUrl" in detail.item, false);
  assert.equal("xunleiUrl" in detail.packages[0], false);

  // 新版本发布同步应直接覆盖安装包记录，不保留历史版本
  assert.equal(
    (
      await post({
        action: "packages",
        slug,
        version: "v3",
        officialUrl: "https://github.com/example/tool/releases/tag/v3",
        sha256: "c".repeat(64),
        isNewLatestRelease: true,
        packages: [
          {
            fileName: "test-v3.exe",
            os: "Windows",
            arch: "x64",
            format: "EXE",
            sizeLabel: "10 MB",
            officialUrl: "https://github.com/example/tool/releases/download/v3/test-v3.exe",
            sha256: "c".repeat(64),
          },
        ],
      })
    ).status,
    200,
  );
  const afterUpgrade = await (await app.request(`/api/software/${slug}`)).json();
  assert.equal(afterUpgrade.item.version, "v3");
  assert.deepEqual(
    afterUpgrade.packages.map((p: { version: string; fileName: string }) => `${p.version}/${p.fileName}`),
    ["v3/test-v3.exe"],
  );
});

test("local and remote workers check releases beyond the first 50 records", async (t) => {
  const prefix = `package-page-${Date.now()}-`;
  const previousToken = process.env.WORKER_TOKEN;
  process.env.WORKER_TOKEN = "test-worker-token";
  t.after(async () => {
    if (previousToken === undefined) delete process.env.WORKER_TOKEN;
    else process.env.WORKER_TOKEN = previousToken;
    await db().delete(software).where(like(software.slug, `${prefix}%`));
    await closeDb();
  });

  const records = Array.from({ length: 51 }, (_, index) => {
    const slug = `${prefix}${index}`;
    const repositoryUrl = `https://github.com/example/${slug}`;
    return {
      slug, name: slug, repositoryUrl, summary: "", description: "", category: "Test",
      license: "MIT", platform: "Windows", version: "v1", officialUrl: `${repositoryUrl}/releases`,
      readme: "Test README", aiSummary: "Test summary", tags: ["Test"], aiSummaryUpdatedAt: new Date().toISOString(),
    };
  });
  const inserted = await db().insert(software).values(records).returning({ id: software.id });
  await db().insert(softwarePackages).values(inserted.map(({ id }, index) => ({
    softwareId: id, version: "v1", os: "Windows", fileName: "tool.exe",
    officialUrl: `${records[index]!.officialUrl}/download/v1/tool.exe`,
  })));

  const last = records[records.length - 1]!;
  const summaryPage = async (offset: number) => {
    const res = await app.request(`/api/worker/state?scope=ai&summaryLocales=es&summarizeLimit=20&summaryOffset=${offset}`, {
      headers: { Authorization: "Bearer test-worker-token" },
    });
    assert.equal(res.status, 200);
    return (await res.json()).summarizeTargets.map((row: { slug: string }) => row.slug);
  };
  assert.equal(new Set([...await summaryPage(0), ...await summaryPage(20)]).size, 40);
  const state = await app.request(`/api/worker/state?slug=${last.slug}`, {
    headers: { Authorization: "Bearer test-worker-token" },
  });
  assert.equal(state.status, 200);
  assert.equal((await state.json()).syncPackageTargets[0]?.hasPackages, true);

  const checked = new Set<string>();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === "http://worker-test.local") return app.request(request);
    assert.equal(url.origin, "https://github.com");
    const repo = url.pathname.split("/")[2]!;
    checked.add(repo);
    return Object.defineProperty(new Response(), "url", {
      value: url.href.replace(/\/latest$/, "/tag/v1"),
    });
  });

  const config = loadWorkerConfig(["--once", "--dry-run"]);
  await syncPackagesStage(config, () => false);
  assert.deepEqual(records.map(({ slug }) => slug).filter((slug) => !checked.has(slug)), []);

  checked.clear();
  await runWorkerSweep({ ...config, siteUrl: "http://worker-test.local" }, () => false);
  assert.deepEqual(records.map(({ slug }) => slug).filter((slug) => !checked.has(slug)), []);
});

test("PostgreSQL enhancements: daily clicks trending, fuzzy/repo search, collections, compare and release notes", async (t) => {
  const previousToken = process.env.WORKER_TOKEN;
  process.env.WORKER_TOKEN = "test-worker-token";
  const suffix = Date.now();
  const slugA = `cmp-alpha-${suffix}`;
  const slugB = `cmp-beta-${suffix}`;
  const colSlug = `col-test-${suffix}`;
  const { collections } = await import("@openpick/server-core/db");

  t.after(async () => {
    if (previousToken === undefined) delete process.env.WORKER_TOKEN;
    else process.env.WORKER_TOKEN = previousToken;
    await db().delete(software).where(eq(software.slug, slugA));
    await db().delete(software).where(eq(software.slug, slugB));
    await db().delete(collections).where(eq(collections.slug, colSlug));
    await closeDb();
  });

  await db().insert(software).values([
    {
      slug: slugA,
      name: "AlphaSync Tool",
      summary: "跨端加密文件同步工具",
      description: "AlphaSync",
      category: "文件传输",
      tags: ["文件传输"],
      repositoryUrl: "https://github.com/alphacorp/alphasync",
      license: "MIT",
      platform: "Windows / macOS",
      version: "v2.0.0",
      officialUrl: "https://github.com/alphacorp/alphasync/releases",
      stars: 1200,
      published: true,
    },
    {
      slug: slugB,
      name: "BetaShare",
      summary: "轻量级局域网传输软件",
      description: "BetaShare",
      category: "文件传输",
      tags: ["文件传输"],
      repositoryUrl: "https://github.com/betacorp/betashare",
      license: "Apache-2.0",
      platform: "Windows / Linux",
      version: "v1.5.0",
      officialUrl: "https://github.com/betacorp/betashare/releases",
      stars: 800,
      published: true,
    },
  ]);

  // 1. Download click increments daily clicks & reflects in sort=trending
  assert.equal((await app.request(`/api/software/${slugA}/download/official`)).status, 302);
  assert.equal((await app.request(`/api/software/${slugA}/download/official`)).status, 302);
  const trendingRes = await client.api.software.$get({ query: { sort: "trending", q: "alphacorp" } });
  assert.equal(trendingRes.status, 200);
  if (trendingRes.status !== 200) throw new Error("trending failed");
  const trendingData = await trendingRes.json();
  assert.equal(trendingData.items[0]?.slug, slugA);
  assert.ok((trendingData.items[0]?.weeklyClicks ?? 0) >= 2);

  // 2. Compare endpoint returns both apps with packages & weeklyClicks
  const compareRes = await client.api.compare.$get({ query: { slugs: `${slugA},${slugB}` } });
  assert.equal(compareRes.status, 200);
  if (compareRes.status !== 200) throw new Error("compare failed");
  const compareData = await compareRes.json();
  assert.deepEqual(compareData.items.map((e) => e.item.slug), [slugA, slugB]);
  assert.ok(compareData.items[0]!.weeklyClicks >= 2);

  // 3. Worker release-notes ingest updates versioned release notes & renders HTML in detail endpoint
  const notesRes = await app.request("/api/worker/ingest", {
    method: "POST",
    headers: { Authorization: "Bearer test-worker-token", "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "release-notes",
      slug: slugA,
      version: "v2.0.0",
      releaseNotes: "## What's New\n- Faster LAN transfer",
      releaseNotesSummary: "- 局域网传输速度提升",
    }),
  });
  assert.equal(notesRes.status, 200);
  const detailRes = await client.api.software[":slug"].$get({ param: { slug: slugA }, query: {} });
  assert.equal(detailRes.status, 200);
  if (detailRes.status !== 200) throw new Error("detail failed");
  const detailJson = await detailRes.json();
  assert.match(detailJson.releaseNotesSummaryHtml, /局域网传输速度提升/);
  assert.match(detailJson.releaseNotesHtml, /Faster LAN transfer/);

  // 4. Collections API & MCP upsert_collection
  const token = process.env.ADMIN_TOKEN;
  assert.ok(token);
  const mcpRes = await app.request("/api/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: {
        name: "upsert_collection",
        arguments: {
          slug: colSlug,
          title: "测试传输合集",
          subtitle: "测试副标题",
          description: "测试专题说明",
          kind: "alternative",
          replacesName: "AirDrop",
          filterCategory: "",
          filterTags: [],
          featuredSlugs: [slugA, slugB],
          sortOrder: 5,
          published: true,
        },
      },
    }),
  });
  assert.equal(mcpRes.status, 200);
  const colDetailRes = await client.api.collections[":slug"].$get({ param: { slug: colSlug }, query: {} });
  assert.equal(colDetailRes.status, 200);
  if (colDetailRes.status !== 200) throw new Error("collection detail failed");
  const colDetail = (await colDetailRes.json()).collection;
  assert.deepEqual(colDetail.items.map((i) => i.slug), [slugA, slugB]);
});

test("canonical tag normalization & multilingual tag/category search in PostgreSQL", async (t) => {
  const { ensureTagsInDictionary } = await import("@openpick/server-core/catalog-store");
  const { queryPublishedSoftwarePage } = await import("../apps/web/server/catalog-queries.ts");
  const slug = `tag-i18n-${Date.now()}`;
  t.after(async () => {
    await db().delete(software).where(eq(software.slug, slug));
    await closeDb();
  });

  await ensureTagsInDictionary(["开源软件", "应用启动器", "Docker 部署"]);
  await db().insert(software).values({
    slug,
    name: "BoxProbe",
    summary: "轻量工具",
    description: "BoxProbe tool",
    category: "后端与运维",
    tags: ["容器管理", "快捷启动"],
    repositoryUrl: "https://github.com/example/boxprobe",
    license: "MIT",
    platform: "Linux",
    version: "v1.0.0",
    officialUrl: "https://github.com/example/boxprobe/releases",
    published: true,
  });

  const byLocalizedTag = await queryPublishedSoftwarePage({ tag: "Containers", locale: "en", limit: 20 });
  assert.ok(byLocalizedTag.items.some((item) => item.slug === slug));

  const byEnglishSearch = await queryPublishedSoftwarePage({ q: "Containers", locale: "en", limit: 20 });
  assert.ok(byEnglishSearch.items.some((item) => item.slug === slug));

  const byGermanCategorySearch = await queryPublishedSoftwarePage({ q: "Backend", locale: "en", limit: 20 });
  assert.ok(byGermanCategorySearch.items.some((item) => item.slug === slug));
});
