import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import { hc } from "hono/client";
import { app } from "../apps/web/server/app.ts";
import type { AppType } from "../apps/web/server/app.ts";
import { openXunleiSession } from "../scripts/xunlei-session.ts";
import { selectRetiredMirrorVersions } from "@openpick/worker-core/mirror-cleanup";

const client = hc<AppType>("http://localhost", {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init)),
});

test("software chat accepts 9B and keeps 4B available during rollout", async (t) => {
  const oldUrl = process.env.CHAT_LLM_URL;
  const oldFastUrl = process.env.CHAT_LLM_FAST_URL;
  delete process.env.CHAT_LLM_FAST_URL;
  t.after(() => {
    if (oldUrl === undefined) delete process.env.CHAT_LLM_URL;
    else process.env.CHAT_LLM_URL = oldUrl;
    if (oldFastUrl !== undefined) process.env.CHAT_LLM_FAST_URL = oldFastUrl;
  });
  const models = new Map([
    ["large.invalid", ["qwen3.6-35b-tr2.25-g"]],
    ["small.invalid", ["another-model", "qwen3.5-9b"]],
    ["new.invalid", ["MiniCPM5-15B-A2.5B"]],
    ["both.invalid", ["qwen3.5-9b", "MiniCPM5-15B-A2.5B"]],
    ["gateway.invalid", ["llama-embed/openpick-embed", "llama-chat/MiniCPM5-15B-A2.5B"]],
    ["embed-only.invalid", ["llama-embed/openpick-embed"]],
  ]);
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const hostname = new URL(url).hostname;
    if (hostname === "alias.invalid") {
      return Response.json({ data: [{ id: "qwen3.5-9b", aliases: ["qwen3.5-9b", "MiniCPM5-15B-A2.5B"] }] });
    }
    const ids = models.get(hostname);
    assert.ok(ids);
    return Response.json({ data: ids.map(id => ({ id })) });
  });
  process.env.CHAT_LLM_URL = "https://large.invalid/v1";
  assert.deepEqual(await (await app.request("/api/software-chat")).json(), { available: false });
  process.env.CHAT_LLM_URL = "https://embed-only.invalid/v1";
  assert.deepEqual(await (await app.request("/api/software-chat")).json(), { available: false });
  process.env.CHAT_LLM_URL = "https://gateway.invalid/v1";
  assert.deepEqual(await (await app.request("/api/software-chat")).json(), { available: true });
  process.env.CHAT_LLM_URL = "https://large.invalid/v1";
  const refused = await app.request("/api/software-chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "LocalSend" }] }),
  });
  assert.equal(refused.status, 503);
  process.env.CHAT_LLM_URL = "https://small.invalid/v1";
  assert.deepEqual(await (await app.request("/api/software-chat")).json(), { available: true });
  process.env.CHAT_LLM_URL = "https://new.invalid/v1";
  assert.deepEqual(await (await app.request("/api/software-chat")).json(), { available: true });
  const { resolveModelId } = await import("@openpick/server-core/summarize");
  assert.equal(await resolveModelId("https://both.invalid/v1"), "MiniCPM5-15B-A2.5B");
  assert.equal(await resolveModelId("https://alias.invalid/v1"), "MiniCPM5-15B-A2.5B");
  assert.equal(await resolveModelId("https://gateway.invalid/v1"), "MiniCPM5-15B-A2.5B");
});

test("mirror cleanup includes older Cindy folders and excludes linked or newer versions", () => {
  const job = {
    lease: "8df88e9f-d702-4e33-b52b-0215140f9c60", id: 1, provider: "xunlei" as const,
    slug: "cindy", version: "v0.1.153", folder: "/oss-index/cindy/v0.1.153", root: "oss-index",
    shareUrl: "https://pan.xunlei.com/s/current", fileNames: ["cindy.exe"],
    protectedVersions: ["v0.1.153", "v0.1.151"], retiredVersions: [],
  };
  assert.deepEqual(selectRetiredMirrorVersions(job,
    ["v0.1.153", "v0.1.150", "v0.1.148", "v0.1.151", "v0.1.154", "docs", "../other"]), ["v0.1.150", "v0.1.148"]);
});

test("Xunlei session renews before expiry, rotates refresh tokens and retries one rejected request", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "xunlei-session-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "session.json");
  await writeFile(file, JSON.stringify({
    authorization: "Bearer access-0",
    refresh_token: "refresh-0",
    expires_at: Math.floor(Date.now() / 1000) + 10,
    "x-device-id": "test-device",
    "x-client-id": "test-client",
    "x-captcha-token": "test-verification",
  }), { mode: 0o600 });

  let renewed = 0;
  const authorizations: string[] = [];
  const mockFetch = (async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.hostname === "xluser-ssl.xunlei.com") {
      assert.equal(url.pathname, "/v1/auth/token");
      assert.equal(headers.get("x-device-id"), "test-device");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        grant_type: "refresh_token", client_id: "test-client", refresh_token: `refresh-${renewed}`,
      });
      renewed++;
      return Response.json({ access_token: `access-${renewed}`, refresh_token: `refresh-${renewed}`, expires_in: 3600 });
    }
    assert.equal(url.href, "https://api-pan.xunlei.com/drive/v1/about");
    assert.equal(headers.get("x-captcha-token"), "test-verification");
    assert.equal(headers.has("refresh_token"), false);
    authorizations.push(headers.get("authorization") ?? "");
    if (renewed === 1) return Response.json({ error: "invalid_token" }, { status: 401 });
    return Response.json({ kind: "drive#about" });
  }) as typeof fetch;

  const { request } = await openXunleiSession(file, mockFetch);
  assert.deepEqual(await request("about"), { kind: "drive#about" });
  assert.deepEqual(await request("about"), { kind: "drive#about" });
  assert.deepEqual(authorizations, ["Bearer access-1", "Bearer access-2", "Bearer access-2"]);
  assert.equal(renewed, 2);
  const persisted = JSON.parse(await readFile(file, "utf8"));
  assert.equal(persisted.refresh_token, "refresh-2");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("Xunlei concurrent 401 responses share one renewal", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "xunlei-concurrent-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "session.json");
  await writeFile(file, JSON.stringify({
    authorization: "Bearer old",
    refresh_token: "before",
    "x-device-id": "test-device",
    "x-client-id": "test-client",
    "x-captcha-token": "test-verification",
  }), { mode: 0o600 });

  let renewals = 0;
  const mockFetch = (async (input, init) => {
    if (new URL(String(input)).pathname === "/v1/auth/token") {
      renewals++;
      assert.equal(JSON.parse(String(init?.body)).refresh_token, "before");
      await delay(150);
      return Response.json({ access_token: "new", refresh_token: "after", expires_in: 3600 });
    }
    if (new Headers(init?.headers).get("authorization") === "Bearer new") {
      return Response.json({ kind: "drive#about" });
    }
    return Response.json({ error: "invalid_token" }, { status: 401 });
  }) as typeof fetch;

  const first = await openXunleiSession(file, mockFetch);
  const second = await openXunleiSession(file, mockFetch);
  const results = await Promise.all([first.request("about"), first.request("about"), second.request("about")]);
  assert.deepEqual(results, Array.from({ length: 3 }, () => ({ kind: "drive#about" })));
  assert.equal(renewals, 1);
});

test("Xunlei refresh proceeds after a process holding the connection is killed", { timeout: 8_000 }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "xunlei-killed-"));
  const file = path.join(dir, "session.json");
  await writeFile(file, JSON.stringify({
    refresh_token: "before",
    "x-device-id": "test-device",
    "x-client-id": "test-client",
    "x-captcha-token": "test-verification",
  }), { mode: 0o600 });
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { DatabaseSync } from "node:sqlite";
    const lock = new DatabaseSync(process.argv[1]);
    lock.exec("BEGIN IMMEDIATE");
    console.log("locked");
    setInterval(() => {}, 1000);
  `, file + ".refresh.sqlite"], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  const [ready] = await Promise.race([once(child.stdout!, "data"), exited]);
  assert.equal(String(ready).trim(), "locked");

  let renewed = false;
  const mockFetch = (async (input) => {
    if (new URL(String(input)).pathname === "/v1/auth/token") {
      renewed = true;
      return Response.json({ access_token: "new", expires_in: 3600 });
    }
    return Response.json({ kind: "drive#about" });
  }) as typeof fetch;
  const { request } = await openXunleiSession(file, mockFetch);
  const pending = request("about");
  await delay(175);
  assert.equal(renewed, false);
  child.kill("SIGKILL");
  await exited;
  assert.deepEqual(await pending, { kind: "drive#about" });
  assert.equal(renewed, true);
});

test("Xunlei session refreshes per-action verification tokens on captcha_invalid and stops on interactive challenges", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "xunlei-action-token-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "session.json");
  await writeFile(file, JSON.stringify({
    authorization: "Bearer live-access",
    "x-device-id": "test-device",
    "x-client-id": "test-client",
    "x-captcha-token": "stale-seed-token",
  }), { mode: 0o600 });

  const initActions: string[] = [];
  const mockFetch = (async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.hostname === "xluser-ssl.xunlei.com" && url.pathname === "/v1/shield/captcha/init") {
      const body = JSON.parse(String(init?.body)) as { action: string; captcha_token: string };
      assert.equal(body.captcha_token, "stale-seed-token");
      initActions.push(body.action);
      if (body.action === "POST:/drive/v1/share") {
        return Response.json({ url: "https://pan.xunlei.com/verify" }, { status: 200 });
      }
      return Response.json({ captcha_token: `fresh-for-${body.action}`, expires_in: 300 }, { status: 200 });
    }
    const method = init?.method ?? "GET";
    const expectedToken = `fresh-for-${method}:${url.pathname}`;
    if (headers.get("x-captcha-token") !== expectedToken) {
      return Response.json({ error: "captcha_invalid", error_code: 9 }, { status: 400 });
    }
    return Response.json({ ok: true, action: `${method}:${url.pathname}` }, { status: 200 });
  }) as typeof fetch;

  const { request } = await openXunleiSession(file, mockFetch);
  assert.deepEqual(await request("about"), { ok: true, action: "GET:/drive/v1/about" });
  assert.deepEqual(await request("about"), { ok: true, action: "GET:/drive/v1/about" });
  assert.deepEqual(await request("files", { kind: "drive#folder", name: "oss-index" }), {
    ok: true,
    action: "POST:/drive/v1/files",
  });
  assert.deepEqual(initActions, ["GET:/drive/v1/about", "POST:/drive/v1/files"]);
  await assert.rejects(
    request("share", { file_ids: ["1"] }),
    /迅雷会话需要在官方网页重新登录或完成验证/,
  );

  const expiredOnly = await openXunleiSession(file, (async () =>
    Response.json({ error: "invalid_token" }, { status: 401 })) as typeof fetch);
  await assert.rejects(expiredOnly.request("about"), /迅雷会话需要在官方网页重新登录或完成验证/);
});

test("RPC validates and normalizes repository input", async () => {
  const response = await client.api.repositories.inspect.$post({
    json: { owner: " honojs ", name: " hono " },
  });
  assert.equal(response.status, 200);
  if (response.status !== 200) throw new Error("Expected successful RPC");
  assert.deepEqual(await response.json(), {
    repository: {
      owner: "honojs", name: "hono", fullName: "honojs/hono",
      url: "https://github.com/honojs/hono",
    },
  });
});

test("Zod rejects missing, malformed and unexpected fields", async () => {
  for (const input of [
    {}, { owner: "honojs" }, { owner: 42, name: "hono" },
    { owner: "", name: "hono" }, { owner: "bad/owner", name: "hono" },
    { owner: "honojs", name: ".." },
    { owner: "honojs", name: "hono", unexpected: true },
  ]) {
    const response = await app.request("/api/repositories/inspect", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 400, JSON.stringify(input));
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    const body = await response.json();
    assert.equal(body.error, "请检查仓库信息");
    assert.ok(body.issues.length > 0);
  }
});

test("malformed JSON and unknown API return JSON errors", async () => {
  const malformed = await app.request("/api/repositories/inspect", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, "请求格式不正确");
  const missing = await app.request("/api/missing");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "接口不存在" });
});

test("boundary helpers classify release assets, filter GitHub candidates, parse Baidu share links, and clean READMEs", async () => {
  const { classifyReleaseAsset, evaluateGithubRepoCandidate } = await import("@openpick/server-core/github");
  const { parseBaiduShareText } = await import("@openpick/server-core/baidu");
  const { cleanReadmeForPrompt } = await import("@openpick/server-core/summarize");

  assert.deepEqual(classifyReleaseAsset("LocalSend-1.17.0-windows-x86-64.exe"), {
    os: "Windows",
    arch: "x64",
    format: "EXE",
  });
  assert.deepEqual(classifyReleaseAsset("LocalSend-CLI-1.18.2-windows-arm-64.exe"), {
    os: "Windows",
    arch: "arm64",
    format: "EXE",
  });
  assert.deepEqual(classifyReleaseAsset("LocalSend-1.17.0-macos.dmg"), {
    os: "macOS",
    arch: "universal",
    format: "DMG",
  });
  for (const [name, arch] of [
    ["LocalSend-android-arm32v7.apk", "arm32"],
    ["SoloMD_armeabi-v7a.apk", "arm32"],
    ["backtrace-windows-386.exe", "x86"],
    ["tool-windows-i386.exe", "x86"],
    ["tool-windows-ia32.exe", "x86"],
    ["tool-windows-x86_64.exe", "x64"],
    ["tool-android-arm64-v8a.apk", "arm64"],
    ["tool-windows-setup.exe", ""],
  ]) assert.equal(classifyReleaseAsset(name)?.arch, arch, name);
  assert.equal(classifyReleaseAsset("checksums.sha256"), null);
  assert.equal(classifyReleaseAsset("Notepad4_de_x64_r5716.zip"), null);

  assert.equal(
    evaluateGithubRepoCandidate({
      name: "awesome-mac",
      description: "Curated list of macOS apps",
      archived: false,
      fork: false,
      stars: 50000,
      licenseSpdx: "MIT",
      pushedAt: new Date().toISOString(),
      packagesCount: 1,
    }).eligible,
    false,
  );
  assert.equal(
    evaluateGithubRepoCandidate({
      name: "localsend",
      description: "An open-source cross-platform alternative to AirDrop",
      archived: false,
      fork: false,
      stars: 55000,
      licenseSpdx: "MIT",
      pushedAt: new Date().toISOString(),
      packagesCount: 5,
    }).eligible,
    true,
  );

  assert.deepEqual(
    parseBaiduShareText(
      "通过网盘分享的文件：LocalSend-1.17.0-windows-x86-64.exe 链接: https://pan.baidu.com/s/1abcDEF_123 提取码: 8x9a",
    ),
    [
      {
        url: "https://pan.baidu.com/s/1abcDEF_123",
        code: "8x9a",
        normalizedUrl: "https://pan.baidu.com/s/1abcDEF_123?pwd=8x9a",
        hintTarget: "LocalSend-1.17.0-windows-x86-64.exe",
      },
    ],
  );

  const cleaned = cleanReadmeForPrompt(
    "<!-- comment -->\n[![Build](https://img.shields.io/badge/build-pass-green)](https://example.com)\n# LocalSend\nFast LAN file transfer.\n## Changelog\n- old item",
  );
  assert.ok(cleaned.includes("# LocalSend"));
  assert.ok(!cleaned.includes("img.shields.io"));
  assert.ok(!cleaned.includes("old item"));

  const { extractTagsFromLlmResponse, parseLlmSummaryJson, createLangChainModel } = await import("@openpick/server-core/summarize");
  assert.deepEqual(
    extractTagsFromLlmResponse("TAGS: 文件传输, 网络工具\nLocalSend 是局域网文件传输工具。"),
    {
      tags: ["文件传输", "网络工具"],
      oneLineSummary: "",
      body: "LocalSend 是局域网文件传输工具。",
    },
  );
  assert.deepEqual(
    parseLlmSummaryJson(
      '```json\n{"oneLineSummary":"局域网加密传文件工具","tags":["文件传输","文件传输","网络工具"],"aiSummary":"LocalSend 用于在局域网设备间直接传输文件。"}\n```',
    ),
    {
      oneLineSummary: "局域网加密传文件工具",
      tags: ["文件传输", "网络工具"],
      aiSummary: "LocalSend 用于在局域网设备间直接传输文件。",
    },
  );
  assert.throws(() => parseLlmSummaryJson('{"oneLineSummary":"缺少标签和正文"}'));
  assert.throws(() => createLangChainModel("https://llm.ljhboard.cn/v1", "MiniCPM5-15B-A2.5B", ""));
  const llm = createLangChainModel("https://llm.ljhboard.cn/v1", "MiniCPM5-15B-A2.5B", "test-api-key");
  assert.equal(llm.model, "MiniCPM5-15B-A2.5B");
  const localLlm = createLangChainModel("http://127.0.0.1:8080/v1", "MiniCPM5-15B-A2.5B", "");
  assert.equal(localLlm.model, "MiniCPM5-15B-A2.5B");

  const { loadWorkerConfig } = await import("@openpick/worker-core/config");
  const cfg = loadWorkerConfig(["--once", "--discover", "--discover-limit=3", "--dry-run"]);
  assert.deepEqual(cfg, {
    once: true,
    discover: true,
    discoverLimit: 3,
    summarizeLimit: 5,
    baidu: true,
    baiduLimit: 2,
    checkBaidu: false,
    baiduCheckIntervalMs: 6 * 3600_000,
    versionCheckIntervalMs: 6 * 3600_000,
    intervalMs: 30_000,
    dryRun: true,
    targetSlug: undefined,
    siteUrl: undefined,
    workerToken: process.env.WORKER_TOKEN?.trim() || undefined,
    reviewDryRun: false,
    reviewLimit: 21,
    reviewOutDir: ".review-cache",
    reviewBuckets: [],
    forceRecheck: false,
    statusHost: "127.0.0.1",
    statusPort: 0,
    stateDbPath: "data/worker-state.sqlite",
    summaryLocales: ["zh", "en", "ja", "ko", "es", "de"],
  });
  assert.deepEqual(loadWorkerConfig(["--summary-locales=en,zh,en"]).summaryLocales, ["en", "zh"]);
  assert.equal(loadWorkerConfig([]).statusPort, 3810);
  assert.equal(loadWorkerConfig(["--no-baidu", "--no-state-db"]).baidu, false);
  assert.equal(loadWorkerConfig(["--no-baidu", "--no-state-db"]).stateDbPath, "");
  assert.equal(loadWorkerConfig(["--once", "--check-baidu"]).checkBaidu, true);
  assert.equal(loadWorkerConfig(["--baidu-check-interval=60000"]).baiduCheckIntervalMs, 60_000);
  assert.equal(loadWorkerConfig(["--version-check-interval=120000"]).versionCheckIntervalMs, 120_000);

  const { buildBaiduCheckCommand } = await import("@openpick/worker-core/baidu");
  assert.deepEqual(
    buildBaiduCheckCommand({
      siteUrl: "https://software.ljhboard.cn",
      apply: true,
      platform: "darwin",
      hasPnpm: true,
    }),
    {
      cmd: "pnpm",
      args: ["baidu:check", "--site-url", "https://software.ljhboard.cn", "--apply"],
    },
  );
  const winCmd = buildBaiduCheckCommand({
    siteUrl: "https://software.ljhboard.cn",
    apply: true,
    slug: "clash-verge-rev",
    platform: "win32",
  });
  assert.equal(winCmd.cmd, process.execPath);
  assert.ok(winCmd.args.includes("check") && winCmd.args.includes("--apply") && winCmd.args.includes("clash-verge-rev"));

  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { WorkerStateDb } = await import("@openpick/worker-core/state-db");
  const { startWorkerStatusServer, workerStatus } = await import("@openpick/worker-core/status");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "worker-state-test-"));
  const tmpDbPath = path.join(tmpDir, "worker-state.sqlite");
  const stateDb = await WorkerStateDb.open(tmpDbPath);
  workerStatus.attachStateDb(stateDb);
  workerStatus.configure({ mode: "remote", siteUrl: "https://software.ljhboard.cn" });
  workerStatus.beginSweep();
  workerStatus.setPhase("baidu");
  workerStatus.setQueue("baidu", ["flow-launcher"]);
  workerStatus.upsertQueueItem("baidu", "flow-launcher", "running", "上传分片 1/2");
  workerStatus.upsertQueueItem("baidu", "flow-launcher", "done", "已上传并分享");
  workerStatus.setCurrentTask("baidu", "flow-launcher", "上传中");
  const statusSrv = await startWorkerStatusServer("127.0.0.1", 0);
  try {
    const jsonRes = await fetch(`${statusSrv.url}/api/status`);
    assert.equal(jsonRes.status, 200);
    const snap = await jsonRes.json();
    assert.equal(snap.phase, "baidu");
    assert.equal(snap.currentTask.slug, "flow-launcher");
    assert.equal(snap.queues.baidu[0].slug, "flow-launcher");
    assert.equal(snap.history.recentSweeps.length, 1);
    assert.equal(snap.history.recentTasks.length, 1);
    assert.equal(snap.history.recentTasks[0].stage, "baidu");
    assert.equal(snap.history.recentTasks[0].status, "done");

    const htmlRes = await fetch(`${statusSrv.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /OpenPick ai-worker/);
    assert.match(html, /flow-launcher/);
    assert.match(html, /SQLite 任务执行记录/);

    const fragRes = await fetch(`${statusSrv.url}/fragment`);
    assert.equal(fragRes.status, 200);
    assert.match(await fragRes.text(), /上传中/);

    workerStatus.finishSweep(
      {
        durationMs: 1234,
        discovered: 1,
        packagesSynced: 2,
        readmesSynced: 1,
        summarized: 1,
        baiduSynced: 1,
        llmFailed: 0,
      },
      0,
    );
    const finishedSweeps = stateDb.getRecentSweeps(5);
    assert.equal(finishedSweeps[0].status, "done");
    assert.equal(finishedSweeps[0].baiduSynced, 1);

    const { ShareLinkError } = await import("@openpick/worker-core/baidu");
    const { mergeBaiduSetCookies } = await import("@openpick/server-core/baidu");
    const mergedCookie = mergeBaiduSetCookies(
      "BDUSS=abc; STOKEN=old_stoken; PANPSC=old_panpsc",
      [
        "PANPSC=new_panpsc; Path=/; HttpOnly",
        "STOKEN=new_stoken; Domain=.pan.baidu.com; Path=/",
        "EXPIRED=deleted; Max-Age=0; Path=/",
      ],
      false,
    );
    assert.deepEqual(mergedCookie.updatedKeys, ["PANPSC", "STOKEN"]);
    assert.match(mergedCookie.cookie, /PANPSC=new_panpsc/);
    assert.match(mergedCookie.cookie, /STOKEN=new_stoken/);
    assert.doesNotMatch(mergedCookie.cookie, /EXPIRED/);

    const shareErr = new ShareLinkError("share failed");
    assert.equal(shareErr.name, "ShareLinkError");
    workerStatus.beginSweep();
    workerStatus.finishSweep(
      {
        durationMs: 100,
        discovered: 0,
        packagesSynced: 0,
        readmesSynced: 0,
        summarized: 0,
        baiduSynced: 0,
        llmFailed: 0,
      },
      0,
      shareErr.message,
    );
    assert.equal(stateDb.getRecentSweeps(5)[0].status, "failed");
    // 确认 DELETE 日志模式下不会产生 -wal / -shm 伴生文件，方便单文件推送到 GitHub
    assert.equal(fs.existsSync(`${tmpDbPath}-wal`), false);
    assert.equal(fs.existsSync(`${tmpDbPath}-shm`), false);
  } finally {
    workerStatus.closeStateDb();
    await statusSrv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const {
    ensurePublicSearchQuery,
    extractReadmeInstallClues,
    extractReadmeSnapshotUrl,
    isRedistributableLicense,
    verifyRepoIngestEligibility,
  } = await import("@openpick/server-core/github");
  assert.equal(
    extractReadmeSnapshotUrl(
      [
        "![Build](https://img.shields.io/badge/build-pass-green)",
        '<img src="./assets/logo.png" width="64" />',
        "![Main App Screenshot](./docs/screenshot-main.png)",
      ].join("\n"),
      "https://github.com/localsend/localsend",
    ),
    "https://raw.githubusercontent.com/localsend/localsend/HEAD/docs/screenshot-main.png",
  );
  assert.equal(
    extractReadmeSnapshotUrl(
      '![Badge](https://img.shields.io/github/stars/foo/bar) <img src="https://github.com/foo/bar/blob/main/media/preview.webp?raw=true" width="800" />',
      "https://github.com/foo/bar",
    ),
    "https://raw.githubusercontent.com/foo/bar/main/media/preview.webp",
  );
  const { parseRepoReviewJson } = await import("@openpick/server-core/summarize");
  assert.equal(ensurePublicSearchQuery("topic:cli stars:>=30"), "topic:cli stars:>=30 is:public");
  assert.equal(ensurePublicSearchQuery("topic:cli is:public"), "topic:cli is:public");
  assert.equal(isRedistributableLicense("MIT"), true);
  assert.equal(isRedistributableLicense("GPL-3.0-only"), true);
  assert.equal(isRedistributableLicense("BSD-3-Clause（含组件声明）"), true);
  assert.equal(isRedistributableLicense("NOASSERTION"), false);
  assert.equal(isRedistributableLicense("Proprietary"), false);

  const hugeFiller = "Background detail line.\n".repeat(250);
  const longCode = Array.from({ length: 30 }, (_, i) => `echo line-${i + 1}`).join("\n");
  const noisyReadme = [
    '<p align="center"><picture><img src="https://example.com/logo.png"/></picture></p>',
    "English | 简体中文 | 日本語 | Español",
    "- [Overview](#overview)",
    "- [Installation](#installation)",
    "# DemoCLI",
    "A standalone command-line tool for inspecting JSON streams.",
    "## Screenshots",
    "![shot](https://example.com/shot.png)",
    "## Background",
    hugeFiller,
    "## Installation",
    "```bash",
    "pipx install democli",
    "brew install democli",
    "```",
    "```bash",
    longCode,
    "```",
    "## Sponsors",
    "Thanks to all sponsors.",
  ].join("\n");

  const structuredClean = cleanReadmeForPrompt(noisyReadme, 2_000);
  assert.ok(structuredClean.includes("# DemoCLI"));
  assert.ok(structuredClean.includes("pipx install democli"), "Late Installation section must survive priority budgeting");
  assert.ok(structuredClean.includes("... (truncated)"), "Code blocks over 20 lines should be truncated");
  assert.ok(!structuredClean.includes("example.com/logo.png"));
  assert.ok(!structuredClean.includes("Thanks to all sponsors."));
  assert.ok(!structuredClean.includes("English | 简体中文"));
  assert.ok(structuredClean.length <= 2_000);

  const clues = extractReadmeInstallClues("Run `pipx install foo` or `docker compose up -d` or visit https://chromewebstore.google.com/detail/xyz");
  assert.deepEqual(clues.packageManagers, ["pipx"]);
  assert.deepEqual(clues.containerClues, ["docker_compose"]);
  assert.deepEqual(clues.storeClues, ["chrome_web_store"]);

  const cliCheck = verifyRepoIngestEligibility({
    licenseSpdx: "MIT",
    homepage: "",
    releasePackagesCount: 0,
    rootFiles: ["pyproject.toml"],
    hasPackageJsonBin: false,
    hasPyprojectScripts: true,
    installClues: clues,
  });
  assert.equal(cliCheck.canIndex, true);
  assert.equal(cliCheck.canMirrorPackages, false);

  const noLicenseCheck = verifyRepoIngestEligibility({
    licenseSpdx: "NOASSERTION",
    homepage: "https://example.com",
    releasePackagesCount: 2,
    rootFiles: [],
    hasPackageJsonBin: false,
    hasPyprojectScripts: false,
    installClues: { packageManagers: [], containerClues: [], storeClues: [] },
  });
  assert.equal(noLicenseCheck.canIndex, false);
  assert.equal(noLicenseCheck.canMirrorPackages, false);

  assert.deepEqual(
    parseRepoReviewJson(
      '<think>checking...</think>\n```json\n{"verdict":"approve","canRunStandalone":true,"softwareType":"cli","distributionChannels":["package_manager","package_manager"],"confidence":"high","reason":"支持 pipx install 直接作为命令行工具运行。"}\n```',
    ),
    {
      verdict: "approve",
      canRunStandalone: true,
      softwareType: "cli",
      distributionChannels: ["package_manager"],
      confidence: "high",
      reason: "支持 pipx install 直接作为命令行工具运行。",
    },
  );
  assert.throws(() => parseRepoReviewJson('{"verdict":"maybe","canRunStandalone":true,"softwareType":"cli","reason":"x"}'));
});

test("remote worker recovers from state timeouts and exits on fatal errors with open handles", async () => {
  const runWorker = (statuses: number[], once = false) => promisify(execFile)(
    process.execPath,
    ["--input-type=module", "--eval", `
      const statuses = ${JSON.stringify(statuses)};
      process.argv = [process.execPath, "packages/worker-core/src/index.ts", "--site-url", "https://worker.invalid",
        "--token", "test-token", "--interval", "5000", "--no-discover", "--no-baidu",
        "--status-port", "0", "--no-state-db", ...${JSON.stringify(once ? ["--once"] : [])}];

      // Keep the event loop active even after the worker finishes its cleanup.
      setInterval(() => {}, 60_000);
      const schedule = globalThis.setTimeout;
      globalThis.setTimeout = (callback, delay, ...args) => {
        if (delay === 10_000 || delay === 20_000) {
          console.log("backoff", delay);
          return schedule(callback, 1, ...args);
        }
        return schedule(callback, delay, ...args);
      };

      globalThis.fetch = async (url) => {
        if (url.pathname !== "/api/worker/state") throw new Error("Unexpected worker request");
        const status = statuses.shift();
        if (status === 0) throw new DOMException("State request timed out", "TimeoutError");
        if (status !== 200) return new Response(null, { status });
        schedule(() => process.emit("SIGTERM"), 25);
        return Response.json({ syncPackageTargets: [], missingReadmeTargets: [], summarizeTargets: [] });
      };
      await import("./packages/worker-core/src/index.ts");
    `],
    { timeout: 8_000 },
  );

  await Promise.all([
    runWorker([0, 503, 200]).then(({ stdout, stderr }) => {
      assert.match(stderr, /\/api\/worker\/state.*State request timed out/);
      assert.match(stderr, /\/api\/worker\/state.*HTTP 503/);
      assert.match(stdout, /backoff 10000[\s\S]*backoff 20000[\s\S]*completed sweep.*"consecutiveFailures":0/);
    }),
    assert.rejects(runWorker([401]), { code: 1, stderr: /fatal worker error.*HTTP 401/s }),
    assert.rejects(runWorker([503], true), { code: 1, stderr: /fatal worker error.*HTTP 503/s }),
  ]);
});

test("worker API requires WORKER_TOKEN remotely and validates ingest payload", async () => {
  const prevWorkerToken = process.env.WORKER_TOKEN;
  process.env.WORKER_TOKEN = "test-worker-secret-token";
  try {
    const unauth = await app.request("/api/worker/state", {
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(unauth.status, 401);

    const wrongToken = await app.request("/api/worker/ingest", {
      method: "POST",
      headers: {
        "x-forwarded-for": "203.0.113.10",
        Authorization: "Bearer wrong-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "readme", slug: "localsend", readme: "ok" }),
    });
    assert.equal(wrongToken.status, 401);

    const badPayload = await app.request("/api/worker/ingest", {
      method: "POST",
      headers: {
        "x-forwarded-for": "203.0.113.10",
        Authorization: "Bearer test-worker-secret-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "unknown", slug: "localsend" }),
    });
    assert.equal(badPayload.status, 400);

    const { workerIngestInput, workerPackageInput, isAllowedPackageDownloadUrl } = await import("@openpick/shared/worker");
    const { catalogQuery, softwareInput } = await import("@openpick/shared/software");
    assert.equal(catalogQuery.parse({ mirror: "xunlei" }).mirror, "xunlei");
    assert.equal(
      softwareInput.parse({
        slug: "notepad4",
        name: "Notepad4",
        summary: "轻量文本编辑器",
        description: "desc",
        category: "文本编辑器",
        repositoryUrl: "https://github.com/zufuliu/notepad4",
        license: "BSD-3-Clause",
        platform: "Windows",
        version: "v1",
        officialUrl: "https://github.com/zufuliu/notepad4/releases",
        xunleiUrl: "https://pan.xunlei.com/s/example?pwd=abcd#",
      }).xunleiUrl,
      "https://pan.xunlei.com/s/example?pwd=abcd#",
    );
    const validBaidu = workerIngestInput.parse({
      action: "baidu",
      slug: "localsend",
      baiduUrl: "https://pan.baidu.com/s/1abcDEF?pwd=9x8y",
      packageHashes: [{ version: "1.18.2", fileName: "LocalSend.exe", sha256: "a".repeat(64) }],
    });
    assert.equal(validBaidu.action, "baidu");
    assert.equal(
      workerIngestInput.parse({ action: "baidu-block", slug: "clash-verge-rev", reason: "资源违规" }).action,
      "baidu-block",
    );

    const { checkBaiduShareLink, createBaiduShareLinkDetailed, isBaiduSensitiveSoftware } = await import(
      "@openpick/server-core/baidu"
    );
    assert.equal(isBaiduSensitiveSoftware({ slug: "clash-verge-rev", name: "Clash Verge Rev" }), true);
    assert.equal(isBaiduSensitiveSoftware({ slug: "clash-nyanpasu" }), true);
    assert.equal(isBaiduSensitiveSoftware({ slug: "my-tool", repositoryUrl: "https://github.com/org/sing-box" }), true);
    assert.equal(isBaiduSensitiveSoftware({ slug: "localsend", name: "LocalSend" }), false);
    assert.equal(isBaiduSensitiveSoftware({ slug: "clypra", name: "Clypra" }), false);

    // 区分百度分享失败原因：errno=115 为单资源违规，errno=-6 为 Cookie 失效
    const mockShareFetch = (shareBody: Record<string, unknown>): typeof fetch =>
      (async (input) => {
        const u = String(input);
        if (u.includes("/api/gettemplatevariable")) {
          return new Response(JSON.stringify({ errno: 0, result: { bdstoken: "tok123", loginstate: 1 } }), { status: 200 });
        }
        if (u.includes("/api/list")) {
          return new Response(
            JSON.stringify({ errno: 0, list: [{ fs_id: 99, server_filename: "clash-verge-rev", path: "/apps/bypy/oss-index/clash-verge-rev" }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(shareBody), { status: 200 });
      }) as typeof fetch;

    const violationRes = await createBaiduShareLinkDetailed(
      "/apps/bypy/oss-index/clash-verge-rev",
      "BDUSS=test",
      mockShareFetch({ errno: 115, show_msg: "该文件禁止分享" }),
    );
    assert.equal(violationRes.ok, false);
    if (!violationRes.ok) assert.equal(violationRes.reason, "violation");

    const authRes = await createBaiduShareLinkDetailed(
      "/apps/bypy/oss-index/clash-verge-rev",
      "BDUSS=test",
      mockShareFetch({ errno: -6 }),
    );
    assert.equal(authRes.ok, false);
    if (!authRes.ok) assert.equal(authRes.reason, "auth");

    // 校验分享链接健康检测：明确失效 -> invalid，提取码验证通过 -> ok，风控/5xx -> unknown（不误清）
    const deadRes = await checkBaiduShareLink(
      "https://pan.baidu.com/s/1DEAD?pwd=abcd",
      (async () => new Response("<title>百度网盘-链接不存在</title>", { status: 200 })) as typeof fetch,
    );
    assert.equal(deadRes.status, "invalid");

    const okRes = await checkBaiduShareLink("https://pan.baidu.com/s/1GOOD?pwd=abcd", (async (input) => {
      const u = String(input);
      if (u.includes("/share/verify")) return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
      if (u.includes("?pwd=")) return new Response("<title>百度网盘 请输入提取码</title>", { status: 200 });
      return new Response("<title>localsend_免费高速下载|百度网盘</title><div>file_list</div>", { status: 200 });
    }) as typeof fetch);
    assert.equal(okRes.status, "ok");

    const captchaRes = await checkBaiduShareLink("https://pan.baidu.com/s/1CAP?pwd=abcd", (async (input) => {
      const u = String(input);
      if (u.includes("/share/verify")) return new Response(JSON.stringify({ errno: -62 }), { status: 200 });
      return new Response("<title>百度网盘 请输入提取码</title>", { status: 200 });
    }) as typeof fetch);
    assert.equal(captchaRes.status, "unknown");

    const xunlei = {
      action: "xunlei",
      slug: "notepad4",
      xunleiUrl: "https://pan.xunlei.com/s/example?pwd=abcd#",
      packageHashes: [{ version: "v1", fileName: "Notepad4.zip", sha256: "b".repeat(64) }],
    };
    assert.deepEqual(workerIngestInput.parse(xunlei), xunlei);
    assert.equal(workerIngestInput.safeParse({ ...xunlei, xunleiUrl: "https://pan.xunlei.com.evil.example/s/example" }).success, false);

    // 180,000 字符 README 与 summary 修订时间字段必须通过校验
    assert.equal(
      workerIngestInput.parse({ action: "readme", slug: "localsend", readme: "a".repeat(180_000) }).action,
      "readme",
    );
    assert.equal(
      workerIngestInput.parse({
        action: "summary",
        slug: "localsend",
        aiSummary: "summary",
        tags: [],
        model: "qwen",
        readmeUpdatedAt: "2026-11-21T17:00:00.000Z",
      }).action,
      "summary",
    );

    // 拒绝路径穿越文件名与非 GitHub Release 下载源
    assert.throws(() =>
      workerPackageInput.parse({
        fileName: "../evil.exe",
        os: "Windows",
        arch: "x64",
        format: "EXE",
        sizeLabel: "1MB",
        officialUrl: "https://github.com/localsend/localsend/releases/download/v1/LocalSend.exe",
        sha256: "",
      }),
    );
    assert.throws(() =>
      workerPackageInput.parse({
        fileName: "LocalSend.exe",
        os: "Windows",
        arch: "x64",
        format: "EXE",
        sizeLabel: "1MB",
        officialUrl: "http://169.254.169.254/latest/meta-data",
        sha256: "",
      }),
    );
    assert.equal(
      isAllowedPackageDownloadUrl("https://objects.githubusercontent.com/github-production-release-asset/foo"),
      true,
    );
    assert.equal(isAllowedPackageDownloadUrl("https://evil.example/LocalSend.exe"), false);

    // 未配置 WORKER_TOKEN 时禁止回退接受 ADMIN_TOKEN
    delete process.env.WORKER_TOKEN;
    const prevAdminToken = process.env.ADMIN_TOKEN;
    process.env.ADMIN_TOKEN = "local-only-admin-secret";
    try {
      const adminOnWorkerApi = await app.request("/api/worker/state", {
        headers: { Authorization: "Bearer local-only-admin-secret" },
      });
      assert.equal(adminOnWorkerApi.status, 401);
    } finally {
      if (prevAdminToken === undefined) delete process.env.ADMIN_TOKEN;
      else process.env.ADMIN_TOKEN = prevAdminToken;
    }
  } finally {
    if (prevWorkerToken === undefined) delete process.env.WORKER_TOKEN;
    else process.env.WORKER_TOKEN = prevWorkerToken;
  }
});

test("removed admin routes return 404 and MCP API rejects proxied, remote, or non-loopback peer IP", async () => {
  assert.equal((await app.request("/api/admin/software")).status, 404);
  for (const path of ["/api/admin/software", "/api/mcp"]) {
    const proxied = await app.request(path, {
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(proxied.status, 404, path);
    assert.deepEqual(await proxied.json(), { error: "接口不存在" });

    const remoteHost = await app.request(`https://example.com${path}`);
    assert.equal(remoteHost.status, 404, path);
  }

  const { isLocalDirectRequest, isLocalSocketAddress } = await import("../apps/web/server/local-only.ts");
  assert.equal(isLocalSocketAddress(undefined), false);
  assert.equal(isLocalSocketAddress("127.0.0.1"), true);
  assert.equal(isLocalSocketAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLocalSocketAddress("203.0.113.10"), false);

  const noPeerReq = new Request("http://localhost:3000/api/mcp");
  assert.equal(isLocalDirectRequest(noPeerReq, { requirePeerIp: true }), false);

  const remotePeerReq = Object.assign(new Request("http://localhost:3000/api/mcp"), {
    ip: "203.0.113.10",
  });
  assert.equal(isLocalDirectRequest(remotePeerReq, { requirePeerIp: true }), false);

  const loopbackPeerReq = Object.assign(new Request("http://localhost:3000/api/mcp"), {
    ip: "127.0.0.1",
  });
  assert.equal(isLocalDirectRequest(loopbackPeerReq, { requirePeerIp: true }), true);
});

test("SEO helpers resolve proxied HTTPS origin and emit canonical catalog/detail metadata", async () => {
  const { resolvePublicOrigin } = await import("../apps/web/server/public-origin.ts");
  const {
    buildCatalogSeo,
    buildCollectionDetailSeo,
    buildDetailSeo,
    halfWidthLength,
    SITE_DEFAULT_TITLE,
  } = await import("../apps/web/src/lib/seo.ts");

  const prevPublicUrl = process.env.PUBLIC_URL;
  delete process.env.PUBLIC_URL;
  try {
    const proxiedReq = new Request("http://127.0.0.1:18105/sitemap.xml", {
      headers: {
        "x-forwarded-proto": "https, http",
        "x-forwarded-host": "software.ljhboard.cn",
      },
    });
    assert.equal(resolvePublicOrigin(proxiedReq), "https://software.ljhboard.cn");
    assert.equal(resolvePublicOrigin(new Request("http://127.0.0.1:3000/")), "http://127.0.0.1:3000");

    process.env.PUBLIC_URL = "https://software.ljhboard.cn/path";
    assert.equal(resolvePublicOrigin(new Request("http://127.0.0.1:3000/")), "https://software.ljhboard.cn");
  } finally {
    if (prevPublicUrl === undefined) delete process.env.PUBLIC_URL;
    else process.env.PUBLIC_URL = prevPublicUrl;
  }

  const origin = "https://software.ljhboard.cn";
  const catalogSeo = buildCatalogSeo([], "", "", origin, `${origin}/catalog?sort=stars`, { pathname: "/catalog" });
  assert.equal(catalogSeo.canonicalUrl, `${origin}/catalog`);
  assert.equal(catalogSeo.robots, "index, follow");
  assert.equal((catalogSeo.jsonLd[0] as Record<string, unknown>).potentialAction, undefined);

  const searchSeo = buildCatalogSeo([], "", "", origin, `${origin}/catalog?q=localsend`, {
    pathname: "/catalog",
    query: "localsend",
  });
  assert.equal(searchSeo.robots, "noindex, follow");
  assert.equal(searchSeo.canonicalUrl, `${origin}/catalog`);

  const detailSample = {
    id: 1,
    slug: "localsend",
    name: "LocalSend",
    summary: "局域网跨平台加密传文件工具。",
    description: "An open source cross-platform alternative to AirDrop.",
    category: "文件传输",
    tags: ["文件传输", "网络工具"],
    repositoryUrl: "https://github.com/localsend/localsend",
    license: "Apache-2.0",
    platform: "Windows / macOS / Linux",
    version: "v1.18.2",
    officialUrl: "https://github.com/localsend/localsend/releases",
    baiduUrl: "",
    baiduBlocked: false,
    xunleiUrl: "",
    sha256: "",
    readme: "",
    aiSummary: "",
    stars: 50000,
    previewImageUrl: "https://raw.githubusercontent.com/localsend/localsend/HEAD/shot.png",
    avatarUrl: "",
    published: true,
    clickCount: 10,
    updatedAt: "2026-11-22T04:48:16.224Z",
  };
  const detailSeo = buildDetailSeo(detailSample, [], origin, "zh");
  assert.equal(detailSeo.canonicalUrl, `${origin}/zh/software/localsend`);
  assert.equal(detailSeo.image, `${origin}/og/localsend.png?lang=zh`);
  const appSchema = detailSeo.jsonLd[0] as Record<string, unknown>;
  assert.equal(appSchema.url, `${origin}/zh/software/localsend`);
  assert.equal(appSchema.screenshot, "https://raw.githubusercontent.com/localsend/localsend/HEAD/shot.png");
  assert.equal(appSchema.dateModified, "2026-11-22T04:48:16.224Z");
  const breadcrumb = detailSeo.jsonLd[1] as { itemListElement: Array<{ item: string }> };
  assert.equal(breadcrumb.itemListElement[1]?.item, `${origin}/zh/category/file-transfer`);
  assert.equal(appSchema.applicationCategory, "UtilitiesApplication");
  assert.equal(appSchema.isAccessibleForFree, true);
  assert.ok(detailSeo.alternates?.some((a) => a.hreflang === "en" && a.href === `${origin}/software/localsend`));
  assert.ok(detailSeo.alternates?.some((a) => a.hreflang === "zh-Hans" && a.href === `${origin}/zh/software/localsend`));
  assert.ok(detailSeo.alternates?.some((a) => a.hreflang === "ja" && a.href === `${origin}/ja/software/localsend`));
  assert.ok(detailSeo.alternates?.some((a) => a.hreflang === "ko" && a.href === `${origin}/ko/software/localsend`));
  assert.ok(detailSeo.alternates?.some((a) => a.hreflang === "es" && a.href === `${origin}/es/software/localsend`));
  assert.ok(detailSeo.alternates?.some((a) => a.hreflang === "de" && a.href === `${origin}/de/software/localsend`));
  assert.ok(detailSeo.alternates?.some((a) => a.hreflang === "x-default" && a.href === `${origin}/software/localsend`));

  const detailSeoEn = buildDetailSeo(
    {
      ...detailSample,
      baiduUrl: "https://pan.baidu.com/s/def",
      xunleiUrl: "https://pan.xunlei.com/s/ghi",
    },
    [],
    origin,
    "en",
  );
  assert.equal(detailSeoEn.canonicalUrl, `${origin}/software/localsend`);
  assert.equal(detailSeoEn.image, `${origin}/og/localsend.png`);
  assert.doesNotMatch(`${detailSeoEn.title}\n${detailSeoEn.description}\n${JSON.stringify(detailSeoEn.jsonLd)}`, /迅雷|百度|网盘|xunlei|baidu/i);

  const detailSeoJa = buildDetailSeo(
    {
      ...detailSample,
      baiduUrl: "https://pan.baidu.com/s/def",
      xunleiUrl: "https://pan.xunlei.com/s/ghi",
    },
    [],
    origin,
    "ja",
  );
  assert.equal(detailSeoJa.canonicalUrl, `${origin}/ja/software/localsend`);
  assert.equal(detailSeoJa.image, `${origin}/og/localsend.png?lang=ja`);
  assert.doesNotMatch(`${detailSeoJa.title}\n${detailSeoJa.description}\n${JSON.stringify(detailSeoJa.jsonLd)}`, /迅雷|百度|网盘|xunlei|baidu/i);

  // Pagination links + netdisk priority + SVG og:image filtering + Baidu/IndexNow push
  const pagedSeo = buildCatalogSeo([], "", "", origin, `${origin}/catalog?page=2`, {
    pathname: "/catalog",
    page: 2,
    totalPages: 4,
  });
  assert.equal(pagedSeo.canonicalUrl, `${origin}/catalog?page=2`);
  assert.equal(pagedSeo.prevUrl, `${origin}/catalog`);
  assert.equal(pagedSeo.nextUrl, `${origin}/catalog?page=3`);

  const { getAvailableMirrors } = await import("../apps/web/src/lib/download.ts");
  assert.deepEqual(
    getAvailableMirrors({
      baiduUrl: "https://pan.baidu.com/s/def",
      xunleiUrl: "https://pan.xunlei.com/s/ghi",
    }).map((m) => m.kind),
    ["xunlei", "baidu"],
  );

  const mirroredDetailSeo = buildDetailSeo(
    {
      id: 2,
      slug: "localsend",
      name: "LocalSend",
      summary: "局域网跨平台加密传文件工具。",
      description: "desc",
      category: "开发工具",
      tags: ["文件传输"],
      repositoryUrl: "https://github.com/localsend/localsend",
      license: "Apache-2.0",
      platform: "Windows / macOS",
      version: "v1.19.0",
      officialUrl: "https://github.com/localsend/localsend/releases",
      baiduUrl: "https://pan.baidu.com/s/def",
      baiduBlocked: false,
      xunleiUrl: "https://pan.xunlei.com/s/ghi",
      sha256: "",
      readme: "",
      aiSummary: "",
      stars: 50000,
      previewImageUrl: "https://raw.githubusercontent.com/localsend/localsend/HEAD/banner.svg",
      avatarUrl: "",
      published: true,
      clickCount: 10,
      updatedAt: "2026-11-24T04:48:16.224Z",
    },
    [],
    origin,
    "zh",
  );
  assert.match(mirroredDetailSeo.title, /迅雷\/百度网盘/);
  assert.match(mirroredDetailSeo.description, /迅雷网盘、百度网盘/);
  assert.equal(mirroredDetailSeo.image, `${origin}/og/localsend.png?lang=zh`);
  assert.equal((mirroredDetailSeo.jsonLd[0] as Record<string, unknown>).screenshot, undefined);
  assert.equal((mirroredDetailSeo.jsonLd[0] as Record<string, unknown>).applicationCategory, "DeveloperApplication");

  const { buildSoftwarePushUrls, pushUrlsToSearchEngines } = await import("../apps/web/server/search-push.ts");
  assert.deepEqual(buildSoftwarePushUrls("http://127.0.0.1:3000", ["localsend"]), []);
  assert.deepEqual(
    buildSoftwarePushUrls(origin, ["localsend", "localsend"]),
    [
      `${origin}/software/localsend`,
      `${origin}/zh/software/localsend`,
      `${origin}/ja/software/localsend`,
      `${origin}/ko/software/localsend`,
      `${origin}/es/software/localsend`,
      `${origin}/de/software/localsend`,
    ],
  );

  // Multi-facet & mirror views must emit noindex, follow and consolidate canonical
  const multiFacetSeo = buildCatalogSeo([], "", "开发工具", origin, `${origin}/zh/catalog?category=开发工具&platform=Windows`, {
    pathname: "/zh/catalog",
    platform: "Windows",
    page: 2,
    totalPages: 4,
    locale: "zh",
  });
  assert.equal(multiFacetSeo.robots, "noindex, follow");
  assert.equal(multiFacetSeo.canonicalUrl, `${origin}/zh/category/dev-tools`);
  assert.equal(multiFacetSeo.alternates, undefined);
  assert.equal(multiFacetSeo.prevUrl, undefined);
  assert.equal(multiFacetSeo.nextUrl, undefined);

  const thinCategorySeo = buildCatalogSeo([], "", "下载管理", origin, `${origin}/category/download-managers`, {
    pathname: "/category/download-managers",
    locale: "en",
    categoryCount: 3,
  });
  assert.equal(thinCategorySeo.robots, "noindex, follow");
  assert.equal(thinCategorySeo.alternates, undefined);

  const mirrorSeo = buildCatalogSeo([], "", "", origin, `${origin}/catalog?mirror=baidu`, {
    pathname: "/catalog",
    mirror: "baidu",
  });
  assert.equal(mirrorSeo.robots, "noindex, follow");
  assert.equal(mirrorSeo.canonicalUrl, `${origin}/catalog`);

  // Publisher sameAs includes sibling ljhboard.cn ecosystem domains and Detail emits synchronized FAQPage JSON-LD
  const { PUBLISHER_SAME_AS, buildDetailFaqItems } = await import("../apps/web/src/lib/seo.ts");
  assert.ok(!PUBLISHER_SAME_AS.includes("https://news.ljhboard.cn/"));
  assert.ok(PUBLISHER_SAME_AS.includes("https://blog.ljhboard.cn/"));
  assert.ok(PUBLISHER_SAME_AS.includes("https://token.ljhboard.cn/"));
  const faqSchema = mirroredDetailSeo.jsonLd[2] as {
    "@type": string;
    mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>;
  };
  assert.equal(faqSchema["@type"], "FAQPage");
  assert.equal(faqSchema.mainEntity.length, 4);
  assert.match(faqSchema.mainEntity[1]!.name, /怎么选安装包/);
  assert.doesNotMatch(JSON.stringify(faqSchema), /确保纯净|无二次捆绑/);
  assert.equal(
    faqSchema.mainEntity[0]?.name,
    buildDetailFaqItems(
      {
        id: 2,
        slug: "localsend",
        name: "LocalSend",
        summary: "局域网跨平台加密传文件工具。",
        description: "desc",
        category: "开发工具",
        tags: ["文件传输"],
        repositoryUrl: "https://github.com/localsend/localsend",
        license: "Apache-2.0",
        platform: "Windows / macOS",
        version: "v1.19.0",
        officialUrl: "https://github.com/localsend/localsend/releases",
        baiduUrl: "https://pan.baidu.com/s/def",
        baiduBlocked: false,
        xunleiUrl: "https://pan.xunlei.com/s/ghi",
        sha256: "",
        readme: "",
        aiSummary: "",
        stars: 50000,
        previewImageUrl: "",
        avatarUrl: "",
        published: true,
        clickCount: 10,
        updatedAt: "2026-11-24T04:48:16.224Z",
      },
      [],
      "zh",
    )[0]?.question,
  );
  assert.match(faqSchema.mainEntity[2]?.acceptedAnswer.text ?? "", /迅雷网盘/);

  assert.ok(halfWidthLength(SITE_DEFAULT_TITLE) <= 60);
  assert.ok(halfWidthLength(detailSeo.title) <= 60);
  assert.ok(halfWidthLength(mirroredDetailSeo.title) <= 60);
  assert.match(detailSeo.title, /局域网传文件工具/);

  const longSlugSeo = buildDetailSeo(
    {
      id: 3,
      slug: "super-long-open-source-clipboard-synchronization-desktop-utility",
      name: "Super Long Open Source Clipboard Synchronization Desktop Utility",
      summary: "跨设备安全同步剪贴板历史、图片与代码片段的本地工具。支持 Windows 与 macOS 双端快速唤醒检索。",
      description: "desc",
      category: "办公效率",
      tags: ["剪贴板管理", "开源软件"],
      repositoryUrl: "https://github.com/example/clipboard-sync",
      license: "MIT",
      platform: "Windows / macOS",
      version: "v2.0.0",
      officialUrl: "https://github.com/example/clipboard-sync/releases",
      baiduUrl: "https://pan.baidu.com/s/test",
      baiduBlocked: false,
      xunleiUrl: "https://pan.xunlei.com/s/test",
      sha256: "",
      readme: "",
      aiSummary: "",
      stars: 1200,
      previewImageUrl: "",
      avatarUrl: "",
      published: true,
      clickCount: 1,
      updatedAt: "2026-12-10T00:00:00.000Z",
    },
    [],
    origin,
    "zh",
  );
  assert.ok(halfWidthLength(longSlugSeo.title) <= 60);
  assert.match(longSlugSeo.title, /剪贴板管理/);
  assert.ok(longSlugSeo.description.length <= 160);
  assert.ok(/[。…]$/.test(longSlugSeo.description));

  const enrichedCategorySeo = buildCatalogSeo(
    [
      {
        slug: "localsend",
        name: "LocalSend",
        summary: "局域网互传",
        category: "文件传输",
        tags: ["文件传输"],
        repositoryUrl: "https://github.com/localsend/localsend",
        license: "Apache-2.0",
        platform: "Windows / macOS",
        version: "v1.18.2",
        stars: 50000,
        pushedAt: "2026-12-10T00:00:00.000Z",
        previewImageUrl: "",
        avatarUrl: "",
        clickCount: 10,
        hasMirror: false,
        hasBaidu: false,
        hasXunlei: false,
      },
    ],
    "",
    "文件传输",
    origin,
    `${origin}/zh/category/file-transfer`,
    { pathname: "/zh/category/file-transfer", locale: "zh" },
  );
  assert.match(enrichedCategorySeo.description, /LocalSend/);

  const colSeo = buildCollectionDetailSeo(
    {
      slug: "local-ai-desktop",
      title: "本地 AI 桌面客户端合集",
      subtitle: "支持本地大模型与多模型 API 的开源 AI 桌面工具",
      description: "支持本地运行的开源 AI 工具合集，包含 aingdesk。",
      kind: "collection",
      replacesName: "",
      filterCategory: "",
      filterTags: [],
      featuredSlugs: ["aingdesk", "openclaw"],
      itemCount: 13,
      previewItems: [],
      updatedAt: "2026-12-10T00:00:00.000Z",
      items: [
        {
          slug: "aingdesk",
          name: "AingDesk",
          summary: "本地 AI 桌面客户端",
          category: "AI 工具",
          tags: ["AI 工具"],
          repositoryUrl: "https://github.com/example/aingdesk",
          license: "MIT",
          platform: "Windows / macOS",
          version: "v1.0.0",
          stars: 1000,
          pushedAt: "2026-12-10T00:00:00.000Z",
          previewImageUrl: "",
          avatarUrl: "",
          clickCount: 1,
          hasMirror: false,
          hasBaidu: false,
          hasXunlei: false,
        },
      ],
    },
    origin,
  );
  assert.ok(halfWidthLength(colSeo.title) <= 60);
  assert.equal(colSeo.robots, "noindex, follow");
  assert.equal(colSeo.description.match(/aingdesk/gi)?.length, 1);

  const prevBaiduToken = process.env.BAIDU_PUSH_TOKEN;
  const prevBaiduSite = process.env.BAIDU_PUSH_SITE;
  const prevIndexKey = process.env.INDEXNOW_KEY;
  const prevCfToken = process.env.CLOUDFLARE_API_TOKEN;
  const prevCfZoneId = process.env.CLOUDFLARE_ZONE_ID;
  process.env.BAIDU_PUSH_TOKEN = "baidu-test-token";
  process.env.BAIDU_PUSH_SITE = origin;
  process.env.INDEXNOW_KEY = "openpick-indexnow-key-1234";
  process.env.CLOUDFLARE_API_TOKEN = "cf-purge-test-token";
  process.env.CLOUDFLARE_ZONE_ID = "zone-12345";
  try {
    const calls: Array<{ url: string; body: string }> = [];
    const mockFetch = (async (input, init) => {
      calls.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const res = await pushUrlsToSearchEngines([`${origin}/software/localsend`], origin, mockFetch);
    assert.equal(res.cloudflare?.ok, true);
    assert.equal(res.baidu?.ok, true);
    assert.equal(res.indexNow?.ok, true);
    const cfCall = calls.find((c) => c.url === "https://api.cloudflare.com/client/v4/zones/zone-12345/purge_cache");
    assert.ok(cfCall);
    const cfFiles = (JSON.parse(cfCall.body) as { files: string[] }).files;
    assert.ok(cfFiles.includes(`${origin}/software/localsend`));
    assert.ok(cfFiles.includes(`${origin}/zh/software/localsend`));
    assert.ok(cfFiles.includes(`${origin}/rss.xml`));
    assert.ok(cfFiles.includes(`${origin}/llms-full.txt`));
    const baiduCall = calls.find((c) => c.url.startsWith("http://data.zz.baidu.com/urls?"));
    assert.ok(baiduCall);
    assert.equal(
      baiduCall.url,
      `http://data.zz.baidu.com/urls?site=${origin}&token=baidu-test-token`,
    );
    assert.equal(baiduCall.body, `${origin}/software/localsend`);
    const indexCall = calls.find((c) => c.url === "https://api.indexnow.org/indexnow");
    assert.ok(indexCall);
    assert.deepEqual(JSON.parse(indexCall.body), {
      host: "software.ljhboard.cn",
      key: "openpick-indexnow-key-1234",
      keyLocation: `${origin}/indexnow-key.txt`,
      urlList: [`${origin}/software/localsend`],
    });

    // Baidu 400 over quota is flagged gracefully
    const quotaRes = await pushUrlsToSearchEngines(
      [`${origin}/software/localsend`],
      origin,
      (async (input) => {
        if (String(input).startsWith("http://data.zz.baidu.com/")) {
          return new Response(JSON.stringify({ error: 400, message: "over quota" }), { status: 400 });
        }
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    );
    assert.equal(quotaRes.baidu?.ok, false);
    assert.equal(quotaRes.baidu?.quotaExhausted, true);
  } finally {
    if (prevBaiduToken === undefined) delete process.env.BAIDU_PUSH_TOKEN;
    else process.env.BAIDU_PUSH_TOKEN = prevBaiduToken;
    if (prevBaiduSite === undefined) delete process.env.BAIDU_PUSH_SITE;
    else process.env.BAIDU_PUSH_SITE = prevBaiduSite;
    if (prevIndexKey === undefined) delete process.env.INDEXNOW_KEY;
    else process.env.INDEXNOW_KEY = prevIndexKey;
    if (prevCfToken === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = prevCfToken;
    if (prevCfZoneId === undefined) delete process.env.CLOUDFLARE_ZONE_ID;
    else process.env.CLOUDFLARE_ZONE_ID = prevCfZoneId;
  }

  // Manifest JSON & SSR head discovery/verification checks
  const manifest = JSON.parse(await readFile(path.resolve("apps/web/public/manifest.webmanifest"), "utf8")) as {
    short_name: string;
    start_url: string;
    display: string;
  };
  assert.equal(manifest.short_name, "软架");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "standalone");

  const entryServerSrc = await readFile(path.resolve("apps/web/src/entry-server.tsx"), "utf8");
  assert.match(entryServerSrc, /codeva-iemohIq8PX/);
  assert.match(entryServerSrc, /rel="manifest" href="\/manifest\.webmanifest(\?[^"]*)?"/);
  assert.match(entryServerSrc, /type="application\/rss\+xml"[^>]*href="\$\{rssHref\}"/);
  assert.match(entryServerSrc, /LOCALE_INIT_SCRIPT/);
  assert.match(entryServerSrc, /SUMMARY_STREAM_INIT_SCRIPT/);
  assert.match(entryServerSrc, /src="\/stats\/script\.js" data-host-url="\/stats"/);
  assert.doesNotMatch(entryServerSrc, /DIRECTION_CONTRACT_COMMENT/);
});

test("xunlei browser sync parses CDP share responses, pasted share text, and batch targets", async () => {
  const { buildXunleiQuickAccessUrl, parseXunleiCliOptions, parseXunleiShareInput, resolveXunleiTargets, XUNLEI_FATAL_EXIT_CODE } = await import(
    "../scripts/xunlei-browser-sync.ts"
  );

  assert.equal(
    buildXunleiQuickAccessUrl("https://pan.xunlei.com/s/VNabc123", "k9x2"),
    "https://pan.xunlei.com/s/VNabc123?pwd=k9x2",
  );
  assert.equal(
    buildXunleiQuickAccessUrl("https://pan.xunlei.com/s/VNabc123?pwd=ab12"),
    "https://pan.xunlei.com/s/VNabc123?pwd=ab12",
  );
  assert.throws(() => buildXunleiQuickAccessUrl("https://pan.xunlei.com/s/VNabc123"));
  assert.throws(() => buildXunleiQuickAccessUrl("https://evil.example.com/s/VNabc123", "ab12"));

  assert.equal(
    parseXunleiShareInput(JSON.stringify({ share_url: "https://pan.xunlei.com/s/VNabc123", pass_code: "m3n4" })),
    "https://pan.xunlei.com/s/VNabc123?pwd=m3n4",
  );
  assert.equal(
    parseXunleiShareInput(JSON.stringify({ share_url: "https://pan.xunlei.com/s/VNabc123", pass_code: "m3n4", share_error_files: ["bad"] })),
    null,
  );
  assert.equal(
    parseXunleiShareInput("复制这段内容后打开迅雷 https://pan.xunlei.com/s/VNabc123 提取码：q7w8"),
    "https://pan.xunlei.com/s/VNabc123?pwd=q7w8",
  );
  assert.equal(
    parseXunleiShareInput("https://pan.xunlei.com/s/VNabc123?pwd=z1x2"),
    "https://pan.xunlei.com/s/VNabc123?pwd=z1x2",
  );
  assert.equal(parseXunleiShareInput("https://pan.xunlei.com/s/VNabc123"), null);

  assert.deepEqual(
    await resolveXunleiTargets(["--all", "--publish"], async (pathname) =>
      pathname === "/api/software"
        ? { items: [{ slug: "localsend" }, { slug: "notepad4" }, { slug: "mole" }] }
        : { items: [{ slug: "notepad4" }] },
    ),
    ["localsend", "mole"],
  );
  assert.deepEqual(
    await resolveXunleiTargets(["localsend", "notepad4", "--publish"], async () => ({ items: [] })),
    ["localsend", "notepad4"],
  );
  assert.equal(XUNLEI_FATAL_EXIT_CODE, 78);
  assert.deepEqual(parseXunleiCliOptions(["--all", "--publish", "--daemon", "--interval-ms=60000"]), {
    login: false,
    publish: true,
    keepFiles: false,
    daemon: true,
    all: true,
    intervalMs: 60_000,
  });
  assert.equal(parseXunleiCliOptions(["--daemon", "--interval-ms=100"]).intervalMs, 1_800_000);

  const {
    buildAgyLoginPrompt,
    computeXunleiUploadTimeoutMs,
    DEFAULT_AGY_LOGIN_TIMEOUT_MS,
    parseAgyLoginTimeoutMs,
    XunleiAuthRequiredError,
    XunleiUploadTimeoutError,
  } = await import("../scripts/xunlei-browser-sync.ts");
  assert.equal(computeXunleiUploadTimeoutMs(0), 20 * 60_000);
  assert.equal(computeXunleiUploadTimeoutMs(50 * 1024 * 1024), 20 * 60_000);
  assert.ok(computeXunleiUploadTimeoutMs(470 * 1024 * 1024) > 20 * 60_000);
  assert.equal(computeXunleiUploadTimeoutMs(5 * 1024 * 1024 * 1024), 60 * 60_000);
  assert.ok(new XunleiUploadTimeoutError("timeout") instanceof Error);
  assert.ok(new XunleiAuthRequiredError("expired") instanceof Error);
  assert.equal(DEFAULT_AGY_LOGIN_TIMEOUT_MS, 10 * 60_000);
  assert.equal(parseAgyLoginTimeoutMs(undefined), 10 * 60_000);
  assert.equal(parseAgyLoginTimeoutMs("120000"), 120_000);
  assert.equal(parseAgyLoginTimeoutMs("5000"), 10 * 60_000);

  const agyPrompt = buildAgyLoginPrompt("http://127.0.0.1:9229", "/tmp/xunlei-prof", 600_000);
  assert.match(agyPrompt, /xunlei-auto-login/);
  assert.match(agyPrompt, /http:\/\/127\.0\.0\.1:9229/);
  assert.match(agyPrompt, /--strict-existing/);
  assert.match(agyPrompt, /XUNLEI_LOGIN_PHONE/);

  const { parseXunleiLoginCliOptions } = await import("../.agents/skills/xunlei-auto-login/scripts/login-same-browser.ts");
  assert.deepEqual(
    parseXunleiLoginCliOptions(["--strict-existing", "--verify-only", "--timeout-ms=540000"], {
      XUNLEI_CDP_URL: "http://127.0.0.1:9333/",
    }),
    {
      cdpUrl: "http://127.0.0.1:9333",
      timeoutMs: 540_000,
      inspect: false,
      verifyOnly: true,
      strictExisting: true,
    },
  );
});

test("worker cooldown helpers expire and normalize keys cleanly", async () => {
  const { collectActiveCooldownKeys, isInCooldown, markCooldown } = await import("@openpick/worker-core/tasks");
  const map = new Map<string, number>();
  markCooldown(map, "NativeTavern", 10_000, 1_000);
  assert.equal(isInCooldown(map, "nativetavern", 5_000), true);
  assert.deepEqual(collectActiveCooldownKeys(map, 5_000), ["nativetavern"]);
  assert.equal(isInCooldown(map, "nativetavern", 11_000), false);
  assert.deepEqual(collectActiveCooldownKeys(map, 11_000), []);

  const {
    checkMirrorableReleasePackages,
    isApprovedSoftwareReview,
    normalizeRepoSlug,
    resolveDiscoveredOfficialUrl,
    resolveDiscoveredPlatform,
  } = await import("@openpick/worker-core/discover");
  const { buildWideDiscoveryBuckets } = await import("@openpick/server-core/github");

  const wideBuckets = buildWideDiscoveryBuckets(new Date("2026-11-24T00:00:00Z"));
  assert.equal(
    wideBuckets.filter((b) => !b.query.includes("topic:")).length,
    4,
  );
  assert.ok(wideBuckets.some((b) => b.id === "wide_popular" && !b.query.includes("topic:")));
  assert.ok(wideBuckets.some((b) => b.id === "wide_mid" && !b.query.includes("topic:")));
  assert.ok(wideBuckets.some((b) => b.id === "wide_rising" && !b.query.includes("topic:")));
  assert.ok(wideBuckets.some((b) => b.id === "desktop_app"));
  assert.ok(wideBuckets.every((b) => b.id !== "confusing_controls" && b.id !== "self_hosted" && b.id !== "browser_ext"));

  assert.equal(checkMirrorableReleasePackages([], "").ok, false);
  assert.equal(
    checkMirrorableReleasePackages([{ os: "Linux", arch: "x64", fileName: "app.AppImage", sizeLabel: "30 MB" }], "v1.0.0").ok,
    false,
  );
  assert.equal(
    checkMirrorableReleasePackages([{ os: "Windows", arch: "x64", fileName: "app.exe", sizeLabel: "750 MB" }], "v1.0.0").ok,
    false,
  );
  assert.deepEqual(
    checkMirrorableReleasePackages(
      [
        { os: "Windows", arch: "x64", fileName: "app-setup.exe", sizeLabel: "45 MB" },
        { os: "macOS", arch: "arm64", fileName: "app-arm64.dmg", sizeLabel: "52 MB" },
      ],
      "v1.0.0",
    ),
    { ok: true, count: 2 },
  );

  assert.equal(
    isApprovedSoftwareReview(
      { verdict: "approve", canRunStandalone: true, softwareType: "cli", confidence: "high" },
      { canIndex: true },
    ),
    true,
  );
  assert.equal(
    isApprovedSoftwareReview(
      { verdict: "approve", canRunStandalone: true, softwareType: "library", confidence: "high" },
      { canIndex: true },
    ),
    false,
  );
  assert.equal(
    isApprovedSoftwareReview(
      { verdict: "approve", canRunStandalone: true, softwareType: "self_hosted", confidence: "low" },
      { canIndex: true },
    ),
    false,
  );
  assert.equal(
    isApprovedSoftwareReview(
      { verdict: "approve", canRunStandalone: true, softwareType: "desktop", confidence: "high" },
      { canIndex: false },
    ),
    false,
  );

  assert.equal(resolveDiscoveredPlatform("cli", []), "CLI / 跨平台");
  assert.equal(resolveDiscoveredPlatform("self_hosted", []), "Docker / 自托管");
  assert.equal(resolveDiscoveredPlatform("browser_extension", []), "浏览器扩展");
  assert.equal(resolveDiscoveredPlatform("desktop", [{ os: "macOS" }, { os: "Windows" }]), "Windows / macOS");
  assert.equal(
    resolveDiscoveredOfficialUrl({ htmlUrl: "https://github.com/a/b", homepage: "https://b.dev" }, ""),
    "https://b.dev/",
  );
  assert.equal(
    resolveDiscoveredOfficialUrl({ htmlUrl: "https://github.com/a/b", homepage: "" }, "v1.2.0"),
    "https://github.com/a/b/releases/tag/v1.2.0",
  );
  assert.equal(normalizeRepoSlug("My_Cool.App!"), "my-cool-app");

  const { buildEarlyHintsLinkHeader, SECURITY_HEADERS } = await import("../apps/web/src/lib/early-hints.ts");
  assert.equal(
    buildEarlyHintsLinkHeader({
      cssHrefs: ["/assets/entry-client-abc.css", "https://evil.example/a.css", "/assets/entry-client-abc.css"],
      entryHref: "/assets/entry-client-def.js",
      preloadJsHrefs: ["/assets/vendor-react-123.js"],
    }),
    "</assets/entry-client-abc.css>; rel=preload; as=style, </assets/entry-client-def.js>; rel=preload; as=script; crossorigin, </assets/vendor-react-123.js>; rel=preload; as=script; crossorigin",
  );
  assert.equal(SECURITY_HEADERS["x-content-type-options"], "nosniff");
  assert.equal(SECURITY_HEADERS["x-frame-options"], "DENY");
});

test("server-side Markdown pre-rendering sanitizes XSS and resolves GitHub assets", async () => {
  const { renderSafeMarkdownHtml, resolveGithubAsset } = await import("../apps/web/server/markdown.ts");
  const repo = "https://github.com/localsend/localsend";

  assert.equal(
    resolveGithubAsset("./assets/demo.png", repo, "raw"),
    "https://raw.githubusercontent.com/localsend/localsend/HEAD/assets/demo.png",
  );
  assert.equal(
    resolveGithubAsset("docs/guide.md", repo, "blob"),
    "https://github.com/localsend/localsend/blob/HEAD/docs/guide.md",
  );
  assert.equal(resolveGithubAsset("#install", repo, "blob"), "#install");

  const markdown = [
    "# Title",
    "",
    "| Col A | Col B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "[Docs](docs/guide.md) [Jump](#install) [Evil](javascript:alert(1))",
    "",
    "![Shot](./img/shot.png)",
    "",
    '<p align="center">Centered</p>',
    '<picture><source srcset=".github/assets/logo-dark.svg" media="(prefers-color-scheme: dark)"><source srcset="./assets/logo-1x.png 1x, ./assets/logo-2x.png 2x"><img src=".github/assets/logo-light.svg" alt="Logo" /></picture>',
    '<script>alert("xss")</script>',
    '<img src="https://example.com/a.png" onerror="alert(1)" />',
  ].join("\n");

  const html = renderSafeMarkdownHtml(markdown, repo);
  assert.match(html, /<h3>Title<\/h3>/);
  assert.match(html, /<table>.*<th>Col A<\/th>.*<td>2<\/td>.*<\/table>/s);
  assert.match(
    html,
    /href="https:\/\/github\.com\/localsend\/localsend\/blob\/HEAD\/docs\/guide\.md"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
  );
  assert.match(html, /<a href="#install">Jump<\/a>/);
  assert.match(
    html,
    /srcSet="https:\/\/raw\.githubusercontent\.com\/localsend\/localsend\/HEAD\/\.github\/assets\/logo-dark\.svg"|srcset="https:\/\/raw\.githubusercontent\.com\/localsend\/localsend\/HEAD\/\.github\/assets\/logo-dark\.svg"/,
  );
  assert.match(
    html,
    /https:\/\/raw\.githubusercontent\.com\/localsend\/localsend\/HEAD\/assets\/logo-1x\.png 1x, https:\/\/raw\.githubusercontent\.com\/localsend\/localsend\/HEAD\/assets\/logo-2x\.png 2x/,
  );
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /onerror/i);
  assert.match(
    html,
    /src="https:\/\/raw\.githubusercontent\.com\/localsend\/localsend\/HEAD\/img\/shot\.png"[^>]*loading="lazy"[^>]*decoding="async"[^>]*referrerpolicy="no-referrer"/i,
  );
  assert.match(html, /<p align="center">Centered<\/p>/);
  assert.equal(renderSafeMarkdownHtml("   ", repo), "");
  assert.equal(renderSafeMarkdownHtml(markdown, repo), html);
});

test("snapshot refresh probes reachability, upgrades to newer valid README screenshots, and heals broken links safely", async () => {
  const { probeSnapshotImageReachable, resolveFreshSoftwareSnapshotUrl } = await import(
    "@openpick/server-core/github"
  );
  const { workerIngestInput } = await import("@openpick/shared/worker");

  const repo = "https://github.com/acme/editor";
  const readme = [
    "# Acme Editor",
    "![Main Screenshot](./docs/broken-v1.png)",
    "![Desktop Preview](./docs/v2-preview.png)",
  ].join("\n");

  const brokenUrl = "https://raw.githubusercontent.com/acme/editor/HEAD/docs/broken-v1.png";
  const validNewUrl = "https://raw.githubusercontent.com/acme/editor/HEAD/docs/v2-preview.png";
  const oldOgImage = "https://repository-images.githubusercontent.com/12345/old-og.png";

  // 1. Falls back from broken #1 candidate to valid #2 candidate and upgrades over old ogImage
  const upgraded = await resolveFreshSoftwareSnapshotUrl({
    currentUrl: oldOgImage,
    readme,
    repositoryUrl: repo,
    ogImage: oldOgImage,
    probeImage: async (url) => (url === brokenUrl ? "broken" : "ok"),
  });
  assert.deepEqual(upgraded, { url: validNewUrl, changed: true, replace: true });

  // 2. Transient network failures ("unknown") preserve existing working URL instead of clearing it
  const preservedOnNetworkBlip = await resolveFreshSoftwareSnapshotUrl({
    currentUrl: oldOgImage,
    readme,
    repositoryUrl: repo,
    ogImage: oldOgImage,
    probeImage: async () => "unknown",
  });
  assert.deepEqual(preservedOnNetworkBlip, { url: oldOgImage, changed: false, replace: false });

  // 3. If all fresh candidates fail AND currentUrl is confirmed 404/broken, clear it to avoid broken UI
  const clearedBroken = await resolveFreshSoftwareSnapshotUrl({
    currentUrl: brokenUrl,
    readme: "# No images anymore",
    repositoryUrl: repo,
    probeImage: async () => "broken",
  });
  assert.deepEqual(clearedBroken, { url: "", changed: true, replace: true });

  // 4. probeSnapshotImageReachable handles HEAD 405 -> GET Range fallback and rejects HTML/localhost
  let calls = 0;
  const probeFallback = await probeSnapshotImageReachable("https://cdn.example.com/shot.png", (async (_input, init) => {
    calls++;
    if (init?.method === "HEAD") return new Response(null, { status: 405 });
    return new Response(new Uint8Array([0x89]), { status: 206, headers: { "content-type": "image/png" } });
  }) as typeof fetch);
  assert.equal(probeFallback, "ok");
  assert.equal(calls, 2);

  const probeHtml = await probeSnapshotImageReachable("https://cdn.example.com/404.png", (async () =>
    new Response("<html>Not found</html>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch);
  assert.equal(probeHtml, "broken");
  assert.equal(await probeSnapshotImageReachable("https://127.0.0.1/shot.png"), "broken");

  // 5. workerIngestInput accepts replacePreviewImage on meta action
  const parsedMeta = workerIngestInput.parse({
    action: "meta",
    slug: "acme-editor",
    stars: 4200,
    pushedAt: "2026-11-25T00:00:00Z",
    previewImageUrl: validNewUrl,
    replacePreviewImage: true,
  });
  assert.equal(parsedMeta.action, "meta");
  if (parsedMeta.action === "meta") {
    assert.equal(parsedMeta.replacePreviewImage, true);
  }
});

test("discovery safety prefilter rejects ad-relays/NSFW/benchmarks/scaffolds and LLM JSON parser repairs minor syntax issues", async () => {
  const { detectDisqualifiedDiscoveryRepo } = await import("@openpick/server-core/github");
  const { LlmSafetyRefusalError, parseLlmSummaryJson, parseRepoReviewJson } = await import(
    "@openpick/server-core/summarize"
  );

  // Paid relay / jailbreak ad repo like gpt6-Astra
  assert.match(
    detectDisqualifiedDiscoveryRepo({
      fullName: "3641397194-wq/gpt6-Astra",
      name: "gpt6-Astra",
      description: "冷咖啡破甲工作台 · 官方付费中转与闭源定制",
      topics: ["jailbreak", "gpt-6-2"],
    }) ?? "",
    /商业引流|付费中转/,
  );
  // NSFW repo
  assert.match(
    detectDisqualifiedDiscoveryRepo({
      fullName: "ccloli/E-Hentai-Downloader",
      name: "E-Hentai-Downloader",
      description: "Download E-Hentai galleries",
    }) ?? "",
    /成人|NSFW/,
  );
  // Benchmark framework
  assert.match(
    detectDisqualifiedDiscoveryRepo({
      fullName: "IBM/AssetOpsBench",
      name: "AssetOpsBench",
      description: "Unified benchmark framework for industrial AI agents",
      topics: ["benchmark"],
    }) ?? "",
    /评测基准/,
  );
  // Starter template / scaffold
  assert.match(
    detectDisqualifiedDiscoveryRepo({
      fullName: "agmmnn/tauri-ui",
      name: "tauri-ui",
      description: "基于 shadcn/ui 和 Tauri 的桌面应用脚手架",
    }) ?? "",
    /脚手架|开发框架/,
  );
  // Legitimate open-source software must pass prefilter
  assert.equal(
    detectDisqualifiedDiscoveryRepo({
      fullName: "localsend/localsend",
      name: "localsend",
      description: "An open-source cross-platform alternative to AirDrop",
      topics: ["flutter", "file-sharing"],
    }),
    null,
  );
  assert.equal(
    detectDisqualifiedDiscoveryRepo({
      fullName: "ollama/ollama",
      name: "ollama",
      description: "Get up and running with local large language models.",
      topics: ["llm", "cli"],
    }),
    null,
  );

  // LLM JSON parser handles unclosed <think>, trailing commas, raw newlines inside strings, and trailing prose with braces
  const repaired = parseLlmSummaryJson(
    `<think>thinking about summary...\n{"oneLineSummary":"局域网文件传输工具","tags":["文件传输",],"aiSummary":"支持多端互传\n无需外网服务器",} note: {ignored}`,
  );
  assert.equal(repaired.oneLineSummary, "局域网文件传输工具");
  assert.deepEqual(repaired.tags, ["文件传输"]);
  assert.match(repaired.aiSummary, /支持多端互传\n无需外网服务器/);

  // Model safety refusal raises LlmSafetyRefusalError instead of generic JSON error
  assert.throws(
    () => parseLlmSummaryJson("抱歉，我无法为涉及破甲越狱或付费中转广告的内容生成总结。"),
    LlmSafetyRefusalError,
  );
  assert.throws(
    () => parseRepoReviewJson("I'm sorry, I cannot assist with summarizing jailbreak tools."),
    LlmSafetyRefusalError,
  );
});

test("500MB package size filter parses size labels, excludes oversized mirror packages, and rejects >500MB Content-Length before streaming", async (t) => {
  const {
    findOversizedPackage,
    isPackageOverSizeLimit,
    MAX_MIRROR_PACKAGE_BYTES,
    parsePackageSizeBytes,
    selectMirrorPackages,
  } = await import("@openpick/shared/mirror-packages");
  const { downloadAndHashPackage } = await import("@openpick/worker-core/baidu");

  assert.equal(MAX_MIRROR_PACKAGE_BYTES, 500 * 1024 * 1024);
  assert.equal(parsePackageSizeBytes("500 MB"), 500 * 1024 * 1024);
  assert.equal(parsePackageSizeBytes("1.25 GB"), Math.round(1.25 * 1024 ** 3));
  assert.equal(parsePackageSizeBytes("64.5 KB"), Math.round(64.5 * 1024));
  assert.equal(parsePackageSizeBytes(""), null);

  assert.equal(isPackageOverSizeLimit({ sizeLabel: "500 MB" }), false);
  assert.equal(isPackageOverSizeLimit({ sizeLabel: "501 MB" }), true);
  assert.equal(isPackageOverSizeLimit({ sizeLabel: "1.1 GB" }), true);

  const pkgs = [
    { version: "v1.0", os: "Windows", arch: "x64", fileName: "BigSetup.exe", sizeLabel: "1.2 GB" },
    { version: "v1.0", os: "macOS", arch: "arm64", fileName: "LightApp.dmg", sizeLabel: "120 MB" },
  ];
  assert.equal(findOversizedPackage(pkgs)?.fileName, "BigSetup.exe");
  assert.deepEqual(
    selectMirrorPackages(pkgs).map((p) => p.fileName),
    ["LightApp.dmg"],
  );

  const origFetch = globalThis.fetch;
  const dir = await mkdtemp(path.join(tmpdir(), "openpick-oversize-dl-"));
  t.after(async () => {
    globalThis.fetch = origFetch;
    await rm(dir, { recursive: true, force: true });
  });

  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    return new Response(new Uint8Array(16), {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(600 * 1024 * 1024),
      },
    });
  }) as typeof fetch;

  await assert.rejects(
    () =>
      downloadAndHashPackage(
        "https://github.com/ollama/ollama/releases/download/v0.9.0/OllamaSetup.exe",
        "",
        path.join(dir, "OllamaSetup.exe"),
      ),
    /安装包体积超过 500 MB 上限/,
  );
  // Must NOT fall back to direct GitHub when rejected for >500MB size limit
  assert.equal(fetchCalls, 1);
});

test("confirmed download 404s cool down both mirror queues and trigger a rescan of the same tag", async (t) => {
  const { downloadAndHashPackage } = await import("@openpick/worker-core/baidu");
  const { loadWorkerConfig } = await import("@openpick/worker-core/config");
  const { runBackgroundMaintenanceOnce } = await import("@openpick/worker-core/tasks");
  const {
    clearMissingPackageSource, getMissingPackageSource, PackageDownloadHttpError, recordMissingPackageSource,
  } = await import("../packages/worker-core/src/mirror-source.ts");
  const dir = await mkdtemp(path.join(tmpdir(), "openpick-dead-download-"));
  const items = ["same-tag-repair", "still-missing"].map((slug, i) => ({
    id: i + 1, slug, version: "v1", hasPackages: true, platform: "Windows",
    repositoryUrl: `https://github.com/example/${slug}`,
    officialUrl: `https://github.com/example/${slug}/releases/tag/v1`,
  }));
  const originalFetch = globalThis.fetch;
  const originalProxy = process.env.GITHUB_DOWNLOAD_PROXY;
  process.env.GITHUB_DOWNLOAD_PROXY = "https://proxy.invalid/";
  t.after(async () => {
    globalThis.fetch = originalFetch;
    if (originalProxy === undefined) delete process.env.GITHUB_DOWNLOAD_PROXY;
    else process.env.GITHUB_DOWNLOAD_PROXY = originalProxy;
    for (const { slug } of items) {
      const source = getMissingPackageSource(slug);
      if (source) clearMissingPackageSource(slug, source);
    }
    await rm(dir, { recursive: true, force: true });
  });

  const requestedDownloads: string[] = [];
  const stateUrls: URL[] = [];
  const ingests: Array<{ slug: string; version: string; isNewLatestRelease: boolean; packages: Array<{ fileName: string }> }> = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/download/") || url.hostname === "proxy.invalid") {
      requestedDownloads.push(url.hostname);
      return new Response(null, { status: 404 });
    }
    if (url.pathname === "/api/worker/state") {
      stateUrls.push(url);
      return Response.json({ syncPackageTargets: items });
    }
    if (url.pathname === "/api/worker/ingest") {
      ingests.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith("/releases/latest")) {
      const response = new Response("");
      Object.defineProperty(response, "url", { value: url.href.replace(/\/latest$/, "/tag/v1") });
      return response;
    }
    const slug = items.find((item) => url.pathname === `/example/${item.slug}/releases/expanded_assets/v1`)?.slug;
    assert.ok(slug, url.href);
    const fileName = slug === "same-tag-repair" ? "replacement-x64.exe" : "removed-x64.exe";
    return new Response(`<li class="Box-row"><a href="/example/${slug}/releases/download/v1/${fileName}">asset</a></li>`);
  };

  for (const item of items) {
    const deadUrl = `${item.repositoryUrl}/releases/download/v1/removed-x64.exe`;
    await assert.rejects(downloadAndHashPackage(deadUrl, "", path.join(dir, "asset.exe")), (error) => {
      assert.ok(error instanceof PackageDownloadHttpError);
      assert.equal(error.url, deadUrl);
      assert.equal(recordMissingPackageSource(item.slug, item.version, error), 24 * 3600_000);
      return true;
    });
  }
  assert.deepEqual(requestedDownloads, ["proxy.invalid", "github.com", "proxy.invalid", "github.com"]);
  const config = loadWorkerConfig(["--site-url=https://worker.invalid", "--token=test-token"]);
  assert.equal((await runBackgroundMaintenanceOnce(config, () => false)).packagesSynced, 1);
  assert.equal(ingests.length, 1);
  assert.equal(ingests[0]?.slug, "same-tag-repair");
  assert.equal(ingests[0]?.version, "v1");
  assert.equal(ingests[0]?.isNewLatestRelease, false);
  assert.equal(ingests[0]?.packages[0]?.fileName, "replacement-x64.exe");

  await runBackgroundMaintenanceOnce(config, () => false);
  assert.equal(stateUrls[0]?.searchParams.get("excludeBaiduSlugs"), "same-tag-repair,still-missing");
  assert.equal(stateUrls[1]?.searchParams.get("excludeBaiduSlugs"), "still-missing");
  assert.equal(ingests.length, 1);
});

test("image proxy signs safe URLs, proxies WebP through imgproxy, and rejects invalid or tampered requests", async (t) => {
  const {
    createImageProxyUrl,
    githubOwnerAvatarUrl,
    isSafeExternalImageUrl,
  } = await import("../apps/web/server/image-proxy.ts");

  assert.equal(
    isSafeExternalImageUrl("https://raw.githubusercontent.com/localsend/localsend/main/shot.png"),
    true,
  );
  assert.equal(isSafeExternalImageUrl("https://github.com/localsend.png?size=256"), true);
  assert.equal(isSafeExternalImageUrl("http://127.0.0.1/internal.png"), false);
  assert.equal(isSafeExternalImageUrl("http://10.0.0.1/private.png"), false);
  assert.equal(isSafeExternalImageUrl("http://169.254.169.254/latest/meta-data"), false);
  assert.equal(isSafeExternalImageUrl("http://100.64.0.1/cgnat.png"), false);
  assert.equal(isSafeExternalImageUrl("https://[::1]/loopback.png"), false);
  assert.equal(isSafeExternalImageUrl("https://localhost/test.png"), false);
  assert.equal(isSafeExternalImageUrl("https://user:pass@example.com/a.png"), false);
  assert.equal(isSafeExternalImageUrl("https://example.com/logo.svg"), false);
  assert.equal(isSafeExternalImageUrl("https://example.com/anim.gif"), false);
  assert.equal(
    githubOwnerAvatarUrl("https://github.com/localsend/localsend"),
    "https://github.com/localsend.png?size=256",
  );
  assert.equal(githubOwnerAvatarUrl("https://gitlab.com/foo/bar"), null);

  const prevImgproxyUrl = process.env.IMGPROXY_URL;
  const prevSigningSecret = process.env.IMGPROXY_SIGNING_SECRET;
  const prevAdminToken = process.env.ADMIN_TOKEN;
  const origFetch = globalThis.fetch;

  t.after(() => {
    globalThis.fetch = origFetch;
    if (prevImgproxyUrl === undefined) delete process.env.IMGPROXY_URL;
    else process.env.IMGPROXY_URL = prevImgproxyUrl;
    if (prevSigningSecret === undefined) delete process.env.IMGPROXY_SIGNING_SECRET;
    else process.env.IMGPROXY_SIGNING_SECRET = prevSigningSecret;
    if (prevAdminToken === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = prevAdminToken;
  });

  delete process.env.IMGPROXY_URL;
  delete process.env.IMGPROXY_SIGNING_SECRET;
  process.env.ADMIN_TOKEN = "test-openpick-admin-secret";
  assert.equal(
    createImageProxyUrl("https://raw.githubusercontent.com/localsend/localsend/main/shot.png", "snapshot"),
    null,
  );

  process.env.IMGPROXY_URL = "http://imgproxy:8080";
  const snapshotUrl = createImageProxyUrl(
    "https://raw.githubusercontent.com/localsend/localsend/main/shot.png",
    "snapshot",
  );
  const avatarUrl = createImageProxyUrl("https://github.com/localsend.png?size=256", "avatar");
  assert.ok(snapshotUrl?.startsWith("/api/img?"));
  assert.ok(avatarUrl?.startsWith("/api/img?"));
  assert.equal(createImageProxyUrl("https://example.com/banner.svg", "snapshot"), null);

  const upstreamUrls: string[] = [];
  let failUpstream = false;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    upstreamUrls.push(url);
    if (failUpstream) {
      return new Response("upstream error", { status: 500 });
    }
    return new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46]), {
      status: 200,
      headers: { "content-type": "image/webp" },
    });
  }) as typeof fetch;

  const snapRes = await app.request(snapshotUrl!);
  assert.equal(snapRes.status, 200);
  assert.equal(snapRes.headers.get("content-type"), "image/webp");
  assert.equal(
    snapRes.headers.get("cache-control"),
    "public, max-age=2592000, s-maxage=2592000, immutable",
  );
  assert.equal(snapRes.headers.get("x-content-type-options"), "nosniff");
  assert.match(upstreamUrls[0] ?? "", /^http:\/\/imgproxy:8080\/insecure\/rs:fit:960:600\/q:82\/f:webp\//);

  const avatarRes = await app.request(avatarUrl!);
  assert.equal(avatarRes.status, 200);
  assert.match(upstreamUrls[1] ?? "", /^http:\/\/imgproxy:8080\/insecure\/rs:fill:128:128\/q:82\/f:webp\//);

  const tampered = new URL(snapshotUrl!, "http://localhost");
  tampered.searchParams.set("s", "0".repeat(32));
  const tamperedRes = await app.request(tampered.pathname + tampered.search);
  assert.equal(tamperedRes.status, 403);
  assert.equal(tamperedRes.headers.get("cache-control"), "no-store");

  const invalidPreset = new URL(snapshotUrl!, "http://localhost");
  invalidPreset.searchParams.set("p", "huge");
  const badPresetRes = await app.request(invalidPreset.pathname + invalidPreset.search);
  assert.equal(badPresetRes.status, 400);

  const privateTarget = new URL(snapshotUrl!, "http://localhost");
  privateTarget.searchParams.set("u", Buffer.from("http://127.0.0.1/secret.png").toString("base64url"));
  const privateRes = await app.request(privateTarget.pathname + privateTarget.search);
  assert.equal(privateRes.status, 400);

  failUpstream = true;
  const failRes = await app.request(snapshotUrl!);
  assert.equal(failRes.status, 502);
  assert.equal(failRes.headers.get("cache-control"), "no-store");
});

test("CI release bundle matches deploy-openpick allowlist and keeps LF line endings for server scripts", async () => {
  const workflow = await readFile(path.resolve(".github/workflows/ci.yml"), "utf8");
  const deployScript = await readFile(path.resolve("deploy/server/deploy-openpick"), "utf8");

  const tarMatch = workflow.match(/tar -czf openpick-release\.tar\.gz\s+([\s\S]*?)\n\s+- uses: actions\/upload-artifact/);
  assert.ok(tarMatch, "ci.yml must package openpick-release.tar.gz");
  const ciEntries = tarMatch[1]
    .replace(/\\\r?\n/g, " ")
    .trim()
    .split(/\s+/)
    .sort();

  const filesMatch = deployScript.match(/FILES=\(([\s\S]*?)\)/);
  assert.ok(filesMatch, "deploy-openpick must declare FILES allowlist");
  const scriptEntries = filesMatch[1].trim().split(/\s+/).sort();

  assert.deepEqual(ciEntries, scriptEntries);
  assert.ok(scriptEntries.includes("deploy/compose.yaml"));
  assert.ok(scriptEntries.includes("deploy/server/software.ljhboard.cn.conf"));

  for (const entry of scriptEntries) {
    if (entry === "image.tar") continue;
    const raw = await readFile(path.resolve(entry), "utf8");
    assert.equal(raw.includes("\r"), false, `${entry} must use LF line endings`);
  }
});

test("R2 media endpoint validates raster images, signs S3 PUT requests, and preserves Referer for ljhboard.cn WAF", async (t) => {
  const {
    buildSignedR2PutRequest,
    buildVipsThumbnailArgs,
    detectRasterImageType,
    isManagedR2MediaUrl,
    MAX_UPLOAD_IMAGE_BYTES,
    R2_IMMUTABLE_CACHE_CONTROL,
  } = await import("../apps/web/server/r2-media.ts");
  const { imageReferrerPolicy } = await import("../apps/web/src/lib/format.ts");

  assert.deepEqual(buildVipsThumbnailArgs("/tmp/in.png", "/tmp/out.webp", "snapshot"), [
    "/tmp/in.png",
    "-s",
    "1280x800>",
    "-o",
    "/tmp/out.webp[Q=82,strip]",
  ]);
  assert.deepEqual(buildVipsThumbnailArgs("/tmp/in.png", "/tmp/out.webp", "readme"), [
    "/tmp/in.png",
    "-s",
    "1280x1600>",
    "-o",
    "/tmp/out.webp[Q=82,strip]",
  ]);
  assert.deepEqual(buildVipsThumbnailArgs("/tmp/in.png", "/tmp/out.webp", "avatar"), [
    "/tmp/in.png",
    "-s",
    "128x128",
    "--smartcrop",
    "attention",
    "-o",
    "/tmp/out.webp[Q=82,strip]",
  ]);

  // Referer policy keeps strict-origin-when-cross-origin for our own R2 domain (WAF hotlink check)
  assert.equal(
    imageReferrerPolicy("https://media.ljhboard.cn/openpick/snapshots/demo-1234.webp"),
    "strict-origin-when-cross-origin",
  );
  assert.equal(imageReferrerPolicy("/api/img?u=abc"), "strict-origin-when-cross-origin");
  assert.equal(
    imageReferrerPolicy("https://raw.githubusercontent.com/localsend/localsend/HEAD/shot.png"),
    "no-referrer",
  );

  // Magic-byte validation accepts raster formats and rejects HTML/SVG
  const fakePng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const fakeWebp = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ]);
  assert.equal(detectRasterImageType(fakePng)?.ext, "png");
  assert.equal(detectRasterImageType(fakeWebp)?.ext, "webp");
  assert.equal(detectRasterImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  assert.equal(
    isManagedR2MediaUrl("https://media.ljhboard.cn/openpick/avatars/demo-1234.webp", "https://media.ljhboard.cn"),
    true,
  );
  assert.equal(
    isManagedR2MediaUrl("https://raw.githubusercontent.com/a/b/main/c.png", "https://media.ljhboard.cn"),
    false,
  );

  const signed = buildSignedR2PutRequest({
    config: {
      accountId: "acct123",
      bucket: "ljhboard-media",
      publicUrl: "https://media.ljhboard.cn",
      accessKeyId: "key123",
      secretAccessKey: "secret456",
    },
    key: "openpick/snapshots/demo-abcd.webp",
    body: fakeWebp,
    contentType: "image/webp",
    now: new Date("2026-11-27T07:00:00.000Z"),
  });
  assert.equal(signed.url, "https://acct123.r2.cloudflarestorage.com/ljhboard-media/openpick/snapshots/demo-abcd.webp");
  assert.equal(signed.headers["Cache-Control"], R2_IMMUTABLE_CACHE_CONTROL);
  assert.match(signed.headers.Authorization ?? "", /^AWS4-HMAC-SHA256 Credential=key123\/20261127\/auto\/s3\/aws4_request/);

  const prevEnv = {
    WORKER_TOKEN: process.env.WORKER_TOKEN,
    WORKER_MEDIA_LIMIT_CONCURRENCY: process.env.WORKER_MEDIA_LIMIT_CONCURRENCY,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_BUCKET: process.env.R2_BUCKET,
    R2_PUBLIC_URL: process.env.R2_PUBLIC_URL,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
  };
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  process.env.WORKER_TOKEN = "worker-media-test-token";
  delete process.env.R2_ACCOUNT_ID;
  const unconfigured = await app.request("/api/worker/media?kind=snapshot&keyHint=demo", {
    method: "POST",
    headers: { Authorization: "Bearer worker-media-test-token", "Content-Type": "image/webp" },
    body: fakeWebp,
  });
  assert.equal(unconfigured.status, 503);

  process.env.R2_ACCOUNT_ID = "acct123";
  process.env.R2_BUCKET = "ljhboard-media";
  process.env.R2_PUBLIC_URL = "https://media.ljhboard.cn";
  process.env.R2_ACCESS_KEY_ID = "key123";
  process.env.R2_SECRET_ACCESS_KEY = "secret456";

  const putCalls: Array<{
    url: string;
    method: string;
    contentType: string | null;
    cacheControl: string | null;
    payloadHash: string | null;
    body: Uint8Array;
  }> = [];
  globalThis.fetch = (async (input, init) => {
    const headers = new Headers(init?.headers);
    putCalls.push({
      url: String(input),
      method: init?.method ?? "GET",
      contentType: headers.get("content-type"),
      cacheControl: headers.get("cache-control"),
      payloadHash: headers.get("x-amz-content-sha256"),
      body: init?.body as Uint8Array,
    });
    return new Response(null, { status: 200 });
  }) as typeof fetch;

  const badUpload = await app.request("/api/worker/media?kind=snapshot&keyHint=demo", {
    method: "POST",
    headers: { Authorization: "Bearer worker-media-test-token", "Content-Type": "image/svg+xml" },
    body: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
  });
  assert.equal(badUpload.status, 400);

  const okUpload = await app.request("/api/worker/media?kind=avatar&keyHint=LocalSend", {
    method: "POST",
    headers: { Authorization: "Bearer worker-media-test-token", "Content-Type": "image/webp" },
    body: fakeWebp,
  });
  assert.equal(okUpload.status, 200);
  const body = (await okUpload.json()) as { url: string; key: string; contentType: string; bytes: number };
  assert.match(body.url, /^https:\/\/media\.ljhboard\.cn\/openpick\/avatars\/localsend-[0-9a-f]{16}\.webp$/);
  assert.equal(putCalls.length, 1);
  assert.equal(putCalls[0]?.method, "PUT");
  assert.equal(putCalls[0]?.cacheControl, R2_IMMUTABLE_CACHE_CONTROL);
  assert.equal(putCalls[0]?.payloadHash, signed.headers["x-amz-content-sha256"]);
  assert.deepEqual(putCalls[0]?.body, Uint8Array.from(fakeWebp));

  const readmeUpload = await app.request("/api/worker/media?kind=readme&keyHint=LocalSend", {
    method: "POST",
    headers: { Authorization: "Bearer worker-media-test-token", "Content-Type": "image/webp" },
    body: fakeWebp,
  });
  assert.equal(readmeUpload.status, 200);
  const readmeBody = (await readmeUpload.json()) as { url: string };
  assert.match(readmeBody.url, /^https:\/\/media\.ljhboard\.cn\/openpick\/readme\/localsend-[0-9a-f]{16}\.webp$/);

  const postUpload = async (body: BodyInit, contentLength?: number) => app.request(
    new Request("http://localhost/api/worker/media?kind=snapshot", {
      method: "POST",
      headers: {
        Authorization: "Bearer worker-media-test-token",
        "Content-Type": "image/webp",
        ...(contentLength !== undefined ? { "Content-Length": String(contentLength) } : {}),
      },
      body,
      ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
    }),
  );

  let oversizedCancelled = false;
  const oversized = await postUpload(new ReadableStream<Uint8Array>({
    start(controller) {
      const chunk = new Uint8Array(MAX_UPLOAD_IMAGE_BYTES / 2);
      controller.enqueue(chunk);
      controller.enqueue(chunk);
      controller.enqueue(new Uint8Array(1));
    },
    cancel() { oversizedCancelled = true; },
  }));
  assert.equal(oversized.status, 413);
  assert.equal(oversizedCancelled, true);
  assert.equal(putCalls.length, 2);

  // Hold two real upload requests at the (mocked) R2 write. A third request should
  // be refused before consuming its body, and a new upload should work after release.
  let markWritesStarted!: () => void;
  const writesStarted = new Promise<void>((resolve) => { markWritesStarted = resolve; });
  let allowWrites!: () => void;
  const finishWrites = new Promise<void>((resolve) => { allowWrites = resolve; });
  let activeWrites = 0;
  globalThis.fetch = (async () => {
    if (++activeWrites === 2) markWritesStarted();
    await finishWrites;
    return new Response(null, { status: 200 });
  }) as typeof fetch;

  process.env.WORKER_MEDIA_LIMIT_CONCURRENCY = "1";
  const first = postUpload(fakeWebp);
  const second = postUpload(fakeWebp);
  try {
    await Promise.race([
      writesStarted,
      first.then((response) => assert.fail(`First upload returned ${response.status} before both writes were active`)),
      second.then((response) => assert.fail(`Second upload returned ${response.status} before both writes were active`)),
    ]);
    let bodyPulled = false;
    const busyResponse = await postUpload(new ReadableStream<Uint8Array>({
      pull(controller) {
        bodyPulled = true;
        controller.enqueue(fakeWebp);
        controller.close();
      },
    }, { highWaterMark: 0 }));
    assert.equal(busyResponse.status, 503);
    assert.equal(busyResponse.headers.get("Retry-After"), "2");
    assert.equal(bodyPulled, false);
  } finally {
    allowWrites();
    assert.equal((await first).status, 200);
    assert.equal((await second).status, 200);
  }

  const streamed = await postUpload(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(fakeWebp.subarray(0, 7));
      controller.enqueue(fakeWebp.subarray(7));
      controller.close();
    },
  }), fakeWebp.length);
  assert.equal(streamed.status, 200);
  assert.equal((await streamed.json()).bytes, fakeWebp.byteLength);

  delete process.env.WORKER_MEDIA_LIMIT_CONCURRENCY;
  let unrestrictedWrites = 0;
  let startedAll!: () => void;
  const allStarted = new Promise<void>((resolve) => { startedAll = resolve; });
  let releaseAll!: () => void;
  const holdAll = new Promise<void>((resolve) => { releaseAll = resolve; });
  globalThis.fetch = (async () => {
    if (++unrestrictedWrites === 3) startedAll();
    await holdAll;
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  const unrestricted = Array.from({ length: 3 }, () => postUpload(fakeWebp));
  try {
    await Promise.race([
      allStarted,
      ...unrestricted.map((resp) => resp.then((res) => assert.fail(`Upload returned ${res.status} before all writes started`))),
    ]);
  } finally {
    releaseAll();
    assert.deepEqual((await Promise.all(unrestricted)).map((res) => res.status), [200, 200, 200]);
  }

  const { renderSafeMarkdownHtml } = await import("../apps/web/server/markdown.ts");
  const mdHtml = renderSafeMarkdownHtml(
    "![r2](https://media.ljhboard.cn/openpick/readme/demo-1234.webp)\n![gh](https://raw.githubusercontent.com/a/b/HEAD/x.png)",
    "https://github.com/a/b",
  );
  assert.match(
    mdHtml,
    /<img[^>]*src="https:\/\/media\.ljhboard\.cn\/openpick\/readme\/demo-1234\.webp"[^>]*referrerPolicy="strict-origin-when-cross-origin"/i,
  );
  assert.match(
    mdHtml,
    /<img[^>]*src="https:\/\/raw\.githubusercontent\.com\/a\/b\/HEAD\/x\.png"[^>]*referrerPolicy="no-referrer"/i,
  );

  const { rehostReadmeImagesViaServer } = await import("../packages/worker-core/src/media-rehost.ts");
  const sampleReadme = [
    "![badge](https://img.shields.io/github/stars/demo/app.svg)",
    "![shot](./docs/ui.png)",
    "<img src=\"https://github.com/demo/app/blob/main/assets/hero.jpg\" width=\"600\" />",
    "![anim](./docs/demo.gif)",
    "![done](https://media.ljhboard.cn/openpick/readme/already-hosted.webp)",
    "```md",
    "![in-code](./docs/ignored.png)",
    "```",
  ].join("\n");

  const rehostedUrls: string[] = [];
  const mockRehostFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("https://raw.githubusercontent.com/")) {
      rehostedUrls.push(url);
      return new Response(fakePng, { status: 200, headers: { "content-type": "image/png" } });
    }
    if (url.includes("/api/worker/media?kind=readme")) {
      return Response.json({
        url: `https://media.ljhboard.cn/openpick/readme/app-${rehostedUrls.length}.webp`,
        key: `openpick/readme/app-${rehostedUrls.length}.webp`,
        contentType: "image/webp",
        bytes: 16,
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const rehostResult = await rehostReadmeImagesViaServer({
    readme: sampleReadme,
    repositoryUrl: "https://github.com/demo/app",
    slug: "app",
    siteUrl: "https://software.example.com",
    workerToken: "tok",
    r2PublicUrl: "https://media.ljhboard.cn",
    fetchImpl: mockRehostFetch,
    concurrency: 1,
  });

  assert.equal(rehostResult.replacedCount, 2);
  assert.deepEqual(rehostedUrls, [
    "https://raw.githubusercontent.com/demo/app/HEAD/docs/ui.png",
    "https://raw.githubusercontent.com/demo/app/main/assets/hero.jpg",
  ]);
  assert.match(rehostResult.readme, /!\[shot\]\(https:\/\/media\.ljhboard\.cn\/openpick\/readme\/app-1\.webp\)/);
  assert.match(rehostResult.readme, /<img src="https:\/\/media\.ljhboard\.cn\/openpick\/readme\/app-2\.webp"/);
  assert.match(rehostResult.readme, /img\.shields\.io/);
  assert.match(rehostResult.readme, /!\[anim\]\(\.\/docs\/demo\.gif\)/);
  assert.match(rehostResult.readme, /!\[in-code\]\(\.\/docs\/ignored\.png\)/);

  const { workerIngestInput } = await import("@openpick/shared/worker");
  assert.equal(
    workerIngestInput.parse({
      action: "readme",
      slug: "localsend",
      readme: "# hi",
      preserveRevision: true,
    }).action,
    "readme",
  );
});

test("R2 storage quota guard enforces 9.5 GB hard cap with HTTP 507 and skips retries", async (t) => {
  const {
    assertR2StorageQuota,
    DEFAULT_R2_MAX_STORAGE_BYTES,
    parseR2MaxStorageBytes,
    R2StorageQuotaExceededError,
    resetR2UsageCache,
  } = await import("../apps/web/server/r2-media.ts");
  const { isTransientSiteStatus } = await import("../packages/worker-core/src/remote-http.ts");

  assert.equal(DEFAULT_R2_MAX_STORAGE_BYTES, 9_500_000_000);
  assert.equal(parseR2MaxStorageBytes(undefined), 9_500_000_000);
  assert.equal(parseR2MaxStorageBytes("0"), 0);
  assert.equal(parseR2MaxStorageBytes("9500000000"), 9_500_000_000);
  assert.equal(parseR2MaxStorageBytes("not-a-number"), 9_500_000_000);
  assert.equal(isTransientSiteStatus(507), false);
  assert.equal(isTransientSiteStatus(502), true);

  const prevEnv = {
    WORKER_TOKEN: process.env.WORKER_TOKEN,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_BUCKET: process.env.R2_BUCKET,
    R2_PUBLIC_URL: process.env.R2_PUBLIC_URL,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_USAGE_API_TOKEN: process.env.R2_USAGE_API_TOKEN,
    R2_MAX_STORAGE_BYTES: process.env.R2_MAX_STORAGE_BYTES,
  };
  const origFetch = globalThis.fetch;
  t.after(() => {
    resetR2UsageCache();
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const fakeWebp = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ]);

  process.env.WORKER_TOKEN = "worker-quota-test-token";
  process.env.R2_ACCOUNT_ID = "acct-quota";
  process.env.R2_BUCKET = "ljhboard-media";
  process.env.R2_PUBLIC_URL = "https://media.ljhboard.cn";
  process.env.R2_ACCESS_KEY_ID = "key123";
  process.env.R2_SECRET_ACCESS_KEY = "secret456";
  process.env.R2_USAGE_API_TOKEN = "cf-readonly-token";
  process.env.R2_MAX_STORAGE_BYTES = "100";

  let cfMetricsBytes = 50;
  let cfBucketBytes = 75;
  let usageFetches = 0;
  let r2PutCalls = 0;

  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.endsWith("/r2/metrics")) {
      usageFetches++;
      return Response.json({
        success: true,
        result: {
          standard: { published: { payloadSize: cfMetricsBytes, metadataSize: 0 }, uploaded: { payloadSize: 0, metadataSize: 0 } },
          infrequentAccess: { published: { payloadSize: 0, metadataSize: 0 }, uploaded: { payloadSize: 0, metadataSize: 0 } },
        },
      });
    }
    if (url.endsWith("/r2/buckets")) {
      return Response.json({
        success: true,
        result: { buckets: [{ name: "ljhboard-media" }, { name: "ppt" }] },
      });
    }
    if (url.endsWith("/r2/buckets/ljhboard-media/usage")) {
      return Response.json({
        success: true,
        result: { payloadSize: String(cfBucketBytes), metadataSize: "0", infrequentAccessPayloadSize: "0", infrequentAccessMetadataSize: "0" },
      });
    }
    if (url.endsWith("/r2/buckets/ppt/usage")) {
      return Response.json({
        success: true,
        result: { payloadSize: "0", metadataSize: "0", infrequentAccessPayloadSize: "0", infrequentAccessMetadataSize: "0" },
      });
    }
    if (init?.method === "PUT" && url.includes(".r2.cloudflarestorage.com/")) {
      r2PutCalls++;
      return new Response(null, { status: 200 });
    }
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;

  resetR2UsageCache();

  // First 16B upload: max(50, 75) + 16 = 91 <= 100 => allowed
  const first = await app.request("/api/worker/media?kind=avatar&keyHint=first", {
    method: "POST",
    headers: { Authorization: "Bearer worker-quota-test-token", "Content-Type": "image/webp" },
    body: fakeWebp,
  });
  assert.equal(first.status, 200);
  assert.equal(r2PutCalls, 1);
  assert.equal(usageFetches, 1);

  // Second 16B upload within TTL: optimistic 91 + 16 = 107 > 100 => blocked with HTTP 507 without re-querying CF or PUTting to R2
  const second = await app.request("/api/worker/media?kind=avatar&keyHint=second", {
    method: "POST",
    headers: { Authorization: "Bearer worker-quota-test-token", "Content-Type": "image/webp" },
    body: fakeWebp,
  });
  assert.equal(second.status, 507);
  const blockedBody = (await second.json()) as { error: string; usedBytes: number; maxBytes: number };
  assert.match(blockedBody.error, /保护上限/);
  assert.equal(blockedBody.usedBytes, 91);
  assert.equal(blockedBody.maxBytes, 100);
  assert.equal(r2PutCalls, 1);
  assert.equal(usageFetches, 1);

  // Once TTL expires and space is freed on CF, assertR2StorageQuota refreshes and allows uploads again
  cfMetricsBytes = 10;
  cfBucketBytes = 20;
  await assertR2StorageQuota(
    {
      accountId: "acct-quota",
      bucket: "ljhboard-media",
      publicUrl: "https://media.ljhboard.cn",
      accessKeyId: "key123",
      secretAccessKey: "secret456",
      usageApiToken: "cf-readonly-token",
      maxStorageBytes: 100,
    },
    16,
    { fetchImpl: globalThis.fetch, now: () => Date.now() + 10 * 60 * 1000 },
  );
  assert.equal(usageFetches, 2);

  // Explicit over-limit throws R2StorageQuotaExceededError
  await assert.rejects(
    assertR2StorageQuota(
      {
        accountId: "acct-quota",
        bucket: "ljhboard-media",
        publicUrl: "https://media.ljhboard.cn",
        accessKeyId: "key123",
        secretAccessKey: "secret456",
        usageApiToken: "cf-readonly-token",
        maxStorageBytes: 100,
      },
      90,
      { fetchImpl: globalThis.fetch },
    ),
    R2StorageQuotaExceededError,
  );

  // Setting R2_MAX_STORAGE_BYTES=0 explicitly disables the quota cap
  process.env.R2_MAX_STORAGE_BYTES = "0";
  const disabled = await app.request("/api/worker/media?kind=avatar&keyHint=disabled", {
    method: "POST",
    headers: { Authorization: "Bearer worker-quota-test-token", "Content-Type": "image/webp" },
    body: fakeWebp,
  });
  assert.equal(disabled.status, 200);
  assert.equal(r2PutCalls, 2);
});

test("RSS & Atom feed builders emit valid XML with release notes and mirrors", async () => {
  const { buildRssXml, buildAtomXml } = await import("../apps/web/server/feeds.ts");
  const sample = [
    {
      slug: "localsend",
      name: "LocalSend",
      summary: "跨平台局域网文件互传工具",
      category: "文件传输",
      tags: ["文件传输", "网络工具"],
      platform: "Windows / macOS / Linux",
      version: "v1.18.2",
      license: "Apache-2.0",
      stars: 58200,
      repositoryUrl: "https://github.com/localsend/localsend",
      releaseNotesSummary: "- 新增断点续传\n- 修复 macOS 发现设备偶发延迟",
      releaseNotesVersion: "v1.18.2",
      xunleiUrl: "https://pan.xunlei.com/s/test",
      baiduUrl: "",
      updatedAt: "2026-12-01T08:00:00.000Z",
    },
  ];
  const rss = buildRssXml("https://software.ljhboard.cn", sample);
  assert.match(rss, /<rss version="2\.0"/);
  assert.match(rss, /https:\/\/software\.ljhboard\.cn\/rss\.xml/);
  assert.match(rss, /LocalSend v1\.18\.2/);
  assert.match(rss, /迅雷网盘/);
  assert.match(rss, /新增断点续传/);

  // Stale release notes from an older version must not be emitted under the new version
  const staleRss = buildRssXml("https://software.ljhboard.cn", [{ ...sample[0]!, version: "v1.19.0" }]);
  assert.doesNotMatch(staleRss, /新增断点续传/);

  const atom = buildAtomXml("https://software.ljhboard.cn", sample);
  assert.match(atom, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/);
  assert.match(atom, /https:\/\/software\.ljhboard\.cn\/atom\.xml/);
  assert.match(atom, /<entry>/);
  assert.match(atom, /LocalSend v1\.18\.2/);
});

test("Dynamic branded OG card renders crisp 1200x630 PNG with CJK text", async () => {
  const { renderOgCardPng, wrapTextLines } = await import("../apps/web/server/og-image.ts");
  assert.equal(wrapTextLines("一个非常长的开源软件描述文本用来验证中文自动换行截断行为是否正常工作", 14, 2).length, 2);
  const png = await renderOgCardPng("unit-test-og", {
    title: "LocalSend 开源局域网传输",
    subtitle: "跨平台局域网文件与文本互传工具，免登录不限速。",
    badge: "开源免费",
    version: "v1.18.2",
    category: "文件传输",
    statusText: "国内网盘高速下载",
    statusVerified: true,
    metrics: [
      { label: "GitHub Stars", value: "★ 58.2k", accent: "star" },
      { label: "适用平台", value: "Win / Mac / Linux" },
      { label: "开源协议", value: "Apache-2.0" },
      { label: "高速网盘", value: "迅雷 / 百度", accent: "verified" },
    ],
  });
  assert.ok(png.byteLength > 5_000);
  // PNG magic header: 89 50 4E 47
  assert.deepEqual(Array.from(png.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);
});

test("Compare URL helpers and query schema validate slugs cleanly", async () => {
  const { buildCompareHref, parseComparePairParam } = await import("../apps/web/src/lib/compare-url.ts");
  assert.equal(buildCompareHref(["localsend", "notepad4"]), "/compare/localsend-vs-notepad4");
  assert.equal(buildCompareHref(["notepad4", "localsend"]), "/compare/localsend-vs-notepad4");
  assert.deepEqual(parseComparePairParam("localsend-vs-notepad4-vs-flow-launcher"), [
    "flow-launcher",
    "localsend",
    "notepad4",
  ]);
  assert.deepEqual(parseComparePairParam("localsend-vs-localsend"), []);
  assert.deepEqual(parseComparePairParam("localsend-vs-%"), []);
  const bad = await app.request("/api/compare?slugs=INVALID!SLUG");
  assert.equal(bad.status, 400);
});
test("automatic catalog categories stay within the primary taxonomy", async () => {
  const { catalogCategories, findCatalogCategory, resolveCatalogCategory } = await import("@openpick/shared/software");
  const { resolveLegacyCatalogFilter } = await import("../apps/web/server/catalog-queries.ts");

  assert.equal(catalogCategories.length, 23);
  assert.equal(findCatalogCategory("  文件搜索  "), "文件管理");
  assert.equal(findCatalogCategory("AI"), "AI 工具");
  assert.equal(resolveCatalogCategory("数据库与分析", ["AI 工具"]), "数据库与分析");
  assert.equal(resolveCatalogCategory("新标签", ["桌面应用", "浏览器扩展"]), "浏览器与扩展");
  assert.equal(resolveCatalogCategory("", ["未知用途"]), "系统工具");
  assert.deepEqual(resolveLegacyCatalogFilter("文件搜索", [{ name: "文件搜索" }]), {});
  assert.deepEqual(resolveLegacyCatalogFilter("文件搜索", [{ name: "文件管理" }]), { category: "文件管理" });
  assert.deepEqual(resolveLegacyCatalogFilter("AI", [{ name: "AI 工具" }]), { category: "AI 工具" });
  assert.deepEqual(resolveLegacyCatalogFilter("  文件管理  ", [{ name: "文件管理" }]), { category: "文件管理" });
  assert.deepEqual(resolveLegacyCatalogFilter("桌面应用", [], [{ name: "桌面应用" }]), { category: "", tag: "桌面应用" });
  assert.deepEqual(resolveLegacyCatalogFilter("桌面应用", [], [{ name: "其他标签" }]), { category: "" });
  assert.deepEqual(resolveLegacyCatalogFilter("NoSuchCategory", [{ name: "文件管理" }]), {});
});

test("detectSoftwareInterface distinguishes GUI, CLI, and neutral records", async () => {
  const { detectSoftwareInterface } = await import("../apps/web/src/lib/format.ts");

  assert.equal(
    detectSoftwareInterface({ slug: "scrcpy-gui", name: "Scrcpy GUI", summary: "为命令行工具提供图形界面" }),
    "gui",
  );
  assert.equal(
    detectSoftwareInterface({ slug: "wezterm", name: "WezTerm", tags: ["终端命令行"], summary: "GPU 加速终端模拟器" }),
    "gui",
  );
  assert.equal(
    detectSoftwareInterface({ slug: "ffmpeg-front", name: "FFFront", summary: "可视化工具，告别命令行转码" }),
    "gui",
  );
  assert.equal(
    detectSoftwareInterface({ slug: "yt-dlp", name: "yt-dlp", summary: "Terminal tool to download videos" }),
    "cli",
  );
  assert.equal(
    detectSoftwareInterface({ slug: "demo-cli", name: "Demo CLI", summary: "自动化代理工具" }),
    "cli",
  );
  assert.equal(
    detectSoftwareInterface({ slug: "ripgrep", name: "ripgrep", tags: ["命令行工具"], summary: "高速文本检索" }),
    "cli",
  );
  assert.equal(
    detectSoftwareInterface({ slug: "localsend", name: "LocalSend", tags: ["文件传输"], summary: "局域网跨设备传文件" }),
    null,
  );
});

test("only curated comparisons with editorial guidance allow indexing", async () => {
  const { buildCompareSeo } = await import("../apps/web/src/lib/seo.ts");
  const { curatedComparisons, buildCompareHref } = await import("../apps/web/src/lib/compare-url.ts");
  for (const { slugs, guides } of curatedComparisons) {
    const entries = [...slugs].reverse().map((slug) => ({ item: { slug, name: slug } })) as Parameters<typeof buildCompareSeo>[0];
    const enMeta = buildCompareSeo(entries, "", [...slugs], "en");
    assert.equal(enMeta.robots, "index, follow");
    assert.equal(enMeta.description, guides.en);
    assert.equal(enMeta.canonicalUrl, buildCompareHref(slugs, "en"));

    const zhMeta = buildCompareSeo(entries, "", [...slugs], "zh");
    assert.equal(zhMeta.robots, "index, follow");
    assert.equal(zhMeta.description, guides.zh);
    assert.equal(zhMeta.canonicalUrl, buildCompareHref(slugs, "zh"));
    assert.equal(buildCompareSeo(entries.slice(1), "", [...slugs.slice(1)], "en").robots, "noindex, follow");
  }
});

test("i18n routing helpers, browser language parser, seen-summary LRU, and non-zh mirror stripping work accurately", async () => {
  const {
    buildHreflangAlternates,
    extractLocaleFromPathname,
    isSearchOrAiBotUserAgent,
    localizePathname,
    parseAcceptLanguage,
    parseLocaleCookie,
    serializeLocaleCookie,
  } = await import("@openpick/shared/i18n");
  const { findCategoryBySlug, getCategoryLabel, getCategorySlug } = await import("@openpick/shared/software");
  const { getTagLabel } = await import("@openpick/shared/taxonomy-i18n");
  const { appendSeenSummaryKey, makeSummarySeenKey, parseSeenSummaryList } = await import("../apps/web/src/lib/summary-seen.ts");
  const { buildAtomXml, buildRssXml } = await import("../apps/web/server/feeds.ts");
  const { parseLlmSummaryJson } = await import("@openpick/server-core/summarize");
  const { getAvailableMirrors, getCurrentMirrors } = await import("../apps/web/src/lib/download.ts");

  assert.equal(parseAcceptLanguage("zh-CN,zh;q=0.9,en;q=0.8"), "zh");
  assert.equal(parseAcceptLanguage("en-US,en;q=0.9,zh-CN;q=0.8"), "en");
  assert.equal(parseAcceptLanguage("fr-FR;q=0.9,ja;q=0.8"), "ja");
  assert.equal(parseAcceptLanguage("ko-KR,ko;q=0.9,en;q=0.8"), "ko");
  assert.equal(parseAcceptLanguage("es-419,es;q=0.9,en;q=0.8"), "es");
  assert.equal(parseAcceptLanguage("de-AT,de;q=0.9,en;q=0.8"), "de");
  assert.equal(parseAcceptLanguage("fr-FR;q=0.9,nl-NL;q=0.8"), null);
  assert.equal(parseLocaleCookie("foo=bar; openpick_lang=zh"), "zh");
  assert.equal(parseLocaleCookie("foo=bar; openpick_lang=ja"), "ja");
  assert.match(serializeLocaleCookie("zh", true), /openpick_lang=zh.*Secure/);

  assert.deepEqual(extractLocaleFromPathname("/"), { locale: "en", hasPrefix: false, strippedPathname: "/" });
  assert.deepEqual(extractLocaleFromPathname("/zh"), { locale: "zh", hasPrefix: true, strippedPathname: "/" });
  assert.deepEqual(extractLocaleFromPathname("/ja"), { locale: "ja", hasPrefix: true, strippedPathname: "/" });
  assert.deepEqual(extractLocaleFromPathname("/ko/collections"), {
    locale: "ko",
    hasPrefix: true,
    strippedPathname: "/collections",
  });
  assert.deepEqual(extractLocaleFromPathname("/zh/software/localsend"), {
    locale: "zh",
    hasPrefix: true,
    strippedPathname: "/software/localsend",
  });
  assert.deepEqual(extractLocaleFromPathname("/de/software/localsend"), {
    locale: "de",
    hasPrefix: true,
    strippedPathname: "/software/localsend",
  });
  assert.equal(localizePathname("/software/localsend", "zh"), "/zh/software/localsend");
  assert.equal(localizePathname("/software/localsend", "ja"), "/ja/software/localsend");
  assert.equal(localizePathname("/es/software/localsend", "de"), "/de/software/localsend");
  assert.equal(localizePathname("/zh/software/localsend", "en"), "/software/localsend");

  assert.equal(isSearchOrAiBotUserAgent("Googlebot/2.1"), true);
  assert.equal(isSearchOrAiBotUserAgent("Baiduspider/2.0"), true);
  assert.equal(isSearchOrAiBotUserAgent("Bytespider"), true);
  assert.equal(isSearchOrAiBotUserAgent("Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36"), false);

  const alts = buildHreflangAlternates("https://software.ljhboard.cn", "/category/file-transfer");
  assert.deepEqual(alts, [
    { hreflang: "en", href: "https://software.ljhboard.cn/category/file-transfer" },
    { hreflang: "zh-Hans", href: "https://software.ljhboard.cn/zh/category/file-transfer" },
    { hreflang: "ja", href: "https://software.ljhboard.cn/ja/category/file-transfer" },
    { hreflang: "ko", href: "https://software.ljhboard.cn/ko/category/file-transfer" },
    { hreflang: "es", href: "https://software.ljhboard.cn/es/category/file-transfer" },
    { hreflang: "de", href: "https://software.ljhboard.cn/de/category/file-transfer" },
    { hreflang: "x-default", href: "https://software.ljhboard.cn/category/file-transfer" },
  ]);

  assert.equal(getCategorySlug("文件传输"), "file-transfer");
  assert.equal(findCategoryBySlug("file-transfer"), "文件传输");
  assert.equal(getCategoryLabel("文件传输", "en"), "File Transfer");
  assert.equal(getCategoryLabel("文件传输", "ja"), "ファイル転送");
  assert.equal(getCategoryLabel("文件传输", "ko"), "파일 전송");
  assert.equal(getCategoryLabel("文件传输", "es"), "Transferencia de archivos");
  assert.equal(getCategoryLabel("文件传输", "de"), "Dateiübertragung");
  assert.equal(getTagLabel("文件传输", "en"), "File Transfer");
  assert.equal(getTagLabel("文件传输", "ja"), "ファイル転送");

  // Netdisk channels must only exist for Chinese locales
  const mirrorSample = {
    version: "v1.0.0",
    baiduUrl: "https://pan.baidu.com/s/abc",
    xunleiUrl: "https://pan.xunlei.com/s/xyz",
  };
  for (const nonZh of ["en", "ja", "ko", "es", "de"] as const) {
    assert.equal(getAvailableMirrors(mirrorSample, nonZh).length, 0);
    assert.equal(getCurrentMirrors(mirrorSample, nonZh).length, 0);
  }
  assert.equal(getCurrentMirrors(mirrorSample, "zh").length, 2);

  // Seen summary tracking stores per-locale LRU up to capacity
  let list = parseSeenSummaryList(JSON.stringify([makeSummarySeenKey("localsend", "en")]));
  assert.deepEqual(list, ["localsend:en"]);
  list = appendSeenSummaryKey(list, "localsend:zh", 2);
  list = appendSeenSummaryKey(list, "notepad4:en", 2);
  assert.deepEqual(list, ["localsend:zh", "notepad4:en"]);

  // Localized LLM JSON output supports multi-language shortRole
  const enParsed = parseLlmSummaryJson(
    '{"oneLineSummary":"Local network encrypted file sharing tool","shortRole":"LAN File Transfer Tool","tags":["文件传输"],"aiSummary":"LocalSend enables fast P2P sharing over Wi-Fi."}',
    "en",
  );
  assert.equal(enParsed.shortRole, "LAN File Transfer Tool");
  const jaParsed = parseLlmSummaryJson(
    '{"oneLineSummary":"ローカルネットワーク向け暗号化ファイル共有ツール","shortRole":"LANファイル共有ツール","tags":["文件传输"],"aiSummary":"同一Wi-Fi間で高速共有できます。"}',
    "ja",
  );
  assert.equal(jaParsed.shortRole, "LANファイル共有ツール");

  // Non-zh RSS / Atom feeds exclude netdisk mentions across locales
  const enRss = buildRssXml(
    "https://software.ljhboard.cn",
    [
      {
        slug: "localsend",
        name: "LocalSend",
        summary: "局域网互传",
        category: "文件传输",
        tags: ["文件传输"],
        platform: "Windows / macOS",
        version: "v1.18.2",
        license: "Apache-2.0",
        stars: 50000,
        repositoryUrl: "https://github.com/localsend/localsend",
        releaseNotesSummary: "",
        xunleiUrl: "https://pan.xunlei.com/s/test",
        baiduUrl: "https://pan.baidu.com/s/test",
        translations: {
          en: {
            summary: "LAN encrypted file sharing tool",
            releaseNotesSummary: "- Added resume support",
            releaseNotesVersion: "v1.18.2",
          },
          ja: {
            summary: "高速LANファイル共有",
            releaseNotesSummary: "- 再開機能を追加",
            releaseNotesVersion: "v1.18.2",
          },
        },
        updatedAt: "2026-12-01T08:00:00.000Z",
      },
    ],
    "en",
  );
  assert.match(enRss, /LAN encrypted file sharing tool/);
  assert.match(enRss, /Added resume support/);
  assert.doesNotMatch(enRss, /迅雷|百度|网盘/);
  const jaRss = buildRssXml(
    "https://software.ljhboard.cn",
    [
      {
        slug: "localsend",
        name: "LocalSend",
        summary: "局域网互传",
        category: "文件传输",
        tags: ["文件传输"],
        platform: "Windows / macOS",
        version: "v1.18.2",
        license: "Apache-2.0",
        stars: 50000,
        repositoryUrl: "https://github.com/localsend/localsend",
        releaseNotesSummary: "",
        xunleiUrl: "https://pan.xunlei.com/s/test",
        baiduUrl: "https://pan.baidu.com/s/test",
        translations: {
          ja: {
            summary: "高速LANファイル共有",
            releaseNotesSummary: "- 再開機能を追加",
            releaseNotesVersion: "v1.18.2",
          },
        },
        updatedAt: "2026-12-01T08:00:00.000Z",
      },
    ],
    "ja",
  );
  assert.match(jaRss, /高速LANファイル共有/);
  assert.doesNotMatch(jaRss, /迅雷|百度|网盘/);
  const jaAtom = buildAtomXml("https://software.ljhboard.cn", [], "ja");
  assert.match(jaAtom, /xml:lang="ja"/);
});

test("public Markdown resolves GitHub links and strips embedded markup without touching code", async () => {
  const { publicMarkdown } = await import("../apps/web/server/software-markdown.ts");
  const source = '# Title\n\n[manual](docs/index.md)\n\n![Logo](./icon.png)\n\n<script>bad()</script>\n\n[bad](javascript:alert)\n\n```js\nconsole.log(42)\n```';
  const result = publicMarkdown(source, "https://github.com/test/project", "en");
  assert.match(result, /https:\/\/github.com\/test\/project\/blob\/HEAD\/docs\/index.md/);
  assert.match(result, /https:\/\/raw.githubusercontent.com\/test\/project\/HEAD\/icon.png/);
  assert.doesNotMatch(result, /<script|javascript:|bad\(\)/);
  assert.match(result, /```js\nconsole.log\(42\)/);
  assert.notEqual(publicMarkdown(source, "https://github.com/test/other", "en"), result);
});

test("canonical tag consolidation eliminates noise/unmapped tags and covers all 6 locales", async () => {
  const { SUPPORTED_LOCALES } = await import("@openpick/shared/i18n");
  const { findCatalogCategoriesByQuery } = await import("@openpick/shared/software");
  const {
    CANONICAL_TAG_META,
    CANONICAL_TAGS,
    NOISE_TAGS,
    TAG_ALIAS_MAP,
    findCanonicalTagsByQuery,
    getTagLabel,
    normalizeSoftwareTags,
    resolveTagFilter,
  } = await import("@openpick/shared/taxonomy-i18n");

  for (const noise of NOISE_TAGS) {
    assert.equal(CANONICAL_TAGS.includes(noise as never), false, `noise tag overlaps canonical: ${noise}`);
    assert.equal(noise in TAG_ALIAS_MAP, false, `noise tag overlaps alias: ${noise}`);
  }
  for (const tag of CANONICAL_TAGS) {
    for (const loc of SUPPORTED_LOCALES) {
      const label = getTagLabel(tag, loc);
      assert.ok(label.trim().length > 0, `missing label for ${tag} in ${loc}`);
      if (loc === "en" || loc === "ko" || loc === "es" || loc === "de") {
        assert.equal(/[\u4e00-\u9fff]/.test(label), false, `CJK leakage in ${loc} tag label: ${tag} -> ${label}`);
      }
      if (loc === "ja" && /[\u4e00-\u9fff]/.test(tag)) {
        assert.notEqual(label, tag, `untranslated Japanese tag: ${tag}`);
      }
    }
  }

  assert.deepEqual(
    normalizeSoftwareTags(["应用启动器", "开源软件", "桌面应用", "文件搜索", "文件搜索"], "办公效率"),
    ["快捷启动", "文件搜索"],
  );
  assert.deepEqual(normalizeSoftwareTags(["开源软件", "Rust 应用"], "文件管理"), ["文件管理"]);
  assert.equal(resolveTagFilter("File Transfer"), "文件传输");
  assert.equal(resolveTagFilter("ランチャー"), "快捷启动");
  assert.equal(resolveTagFilter("应用启动器"), "快捷启动");
  assert.ok(findCanonicalTagsByQuery("Containers").includes("容器管理"));
  assert.ok(findCanonicalTagsByQuery("パスワー").length === 0 || findCanonicalTagsByQuery("セキュリティ").includes("安全与密码"));
  assert.ok(findCatalogCategoriesByQuery("Entwicklertools").includes("开发工具"));
});

test("worker remote pipelines request scoped /api/worker/state and server rejects invalid scope", async () => {
  const { loadWorkerConfig } = await import("@openpick/worker-core/config");
  const { runAiPipelineSweep, runBackgroundMaintenanceOnce, runMirrorPipelineOnce } = await import(
    "@openpick/worker-core/tasks"
  );

  const prevFetch = globalThis.fetch;
  const requestedScopes: Array<string | null> = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/worker/state") {
      requestedScopes.push(url.searchParams.get("scope"));
      return Response.json({
        r2PublicUrl: "",
        existingSlugs: [],
        existingRepos: [],
        tagPool: [],
        syncPackageTargets: [],
        missingReadmeTargets: [],
        summarizeTargets: [],
        wikiEmbeddingTargets: [],
        wikiTargets: [],
        releaseNotesTargets: [],
        baiduTargets: [],
        metaTargets: [],
      });
    }
    return Response.json({ ok: true, items: [], job: null });
  };

  try {
    const config = loadWorkerConfig(["--site-url=https://worker.invalid", "--token=test-token", "--no-discover"]);
    await runMirrorPipelineOnce(config, () => false);
    await runAiPipelineSweep(config, () => false);
    await runBackgroundMaintenanceOnce(config, () => false);
    assert.deepEqual(requestedScopes, ["mirror", "ai", "maintenance"]);
  } finally {
    globalThis.fetch = prevFetch;
  }

  const prevWorkerToken = process.env.WORKER_TOKEN;
  process.env.WORKER_TOKEN = "test-worker-scope-token";
  try {
    const badScope = await app.request("/api/worker/state?scope=invalid", {
      headers: { Authorization: "Bearer test-worker-scope-token" },
    });
    assert.equal(badScope.status, 400);
  } finally {
    if (prevWorkerToken === undefined) delete process.env.WORKER_TOKEN;
    else process.env.WORKER_TOKEN = prevWorkerToken;
  }
});


test("worker media sign endpoint signs a content-addressed R2 PUT without receiving image bytes", async (t) => {
  const keys = ["WORKER_TOKEN", "R2_ACCOUNT_ID", "R2_BUCKET", "R2_PUBLIC_URL", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_USAGE_API_TOKEN"];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  Object.assign(process.env, {
    WORKER_TOKEN: "worker-media-sign-token",
    R2_ACCOUNT_ID: "acct123",
    R2_BUCKET: "ljhboard-media",
    R2_PUBLIC_URL: "https://media.ljhboard.cn",
    R2_ACCESS_KEY_ID: "key123",
    R2_SECRET_ACCESS_KEY: "secret456",
  });
  delete process.env.R2_USAGE_API_TOKEN;

  const sign = (body: unknown, token = "worker-media-sign-token") => app.request("/api/worker/media/sign", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const sha256 = "ab".repeat(32);
  const input = { kind: "avatar", keyHint: "LocalSend", sha256, bytes: 1234, contentType: "image/webp" };

  assert.equal((await sign(input, "wrong")).status, 401);
  assert.equal((await sign({ ...input, sha256: "xyz" })).status, 400);
  assert.equal((await sign({ ...input, contentType: "image/png" })).status, 400);
  assert.equal((await sign({ ...input, bytes: 13 * 1024 * 1024 })).status, 400);

  const ok = await sign(input);
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { uploadUrl: string; url: string; key: string; headers: Record<string, string> };
  assert.equal(body.key, `openpick/avatars/localsend-${sha256.slice(0, 16)}.webp`);
  assert.equal(body.url, `https://media.ljhboard.cn/${body.key}`);
  assert.equal(body.uploadUrl, `https://acct123.r2.cloudflarestorage.com/ljhboard-media/${body.key}`);
  assert.equal(body.headers["x-amz-content-sha256"], sha256);
  assert.match(body.headers.Authorization ?? "", /^AWS4-HMAC-SHA256 Credential=key123\//);

  delete process.env.R2_ACCOUNT_ID;
  assert.equal((await sign(input)).status, 503);
});