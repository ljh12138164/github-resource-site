import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { hc } from "hono/client";
import { app } from "../apps/web/server/app.ts";
import type { AppType } from "../apps/web/server/app.ts";

test("anonymous repository submissions only accept canonical public GitHub paths", async () => {
  const { githubPath, submissionLimiter } = await import("../apps/web/server/submissions.ts");
  assert.equal(githubPath(" https://github.com/Owner/demo.git/ "), "owner/demo");
  for (const url of ["https://github.com@localhost/a/b", "https://github.com/a/..", "https://github.com/a/b/issues", "https://github.com/a/%2f", "http://github.com/a/b", null]) {
    assert.equal(githubPath(url), null);
    const res = await app.request("/api/submissions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
    assert.equal(res.status, 400);
  }
  const badEmail = await app.request("/api/submissions", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://github.com/a/b", email: "not-an-email" }),
  });
  assert.equal(badEmail.status, 400);
  const allow = submissionLimiter();
  for (let i = 0; i < 5; i++) assert.ok(allow("a", 0));
  assert.equal(allow("a", 0), false);
  for (let i = 0; i < 25; i++) assert.ok(allow(String(i), 0));
  assert.equal(allow("b", 0), false);
  assert.ok(allow("a", 3600001));
});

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

test("boundary helpers classify release assets, filter GitHub candidates, and clean READMEs", async () => {
  const { classifyReleaseAsset, evaluateGithubRepoCandidate } = await import("@openpick/server-core/github");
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
  assert.equal(loadWorkerConfig(["--no-state-db"]).stateDbPath, "");
  assert.equal(loadWorkerConfig(["--version-check-interval=120000"]).versionCheckIntervalMs, 120_000);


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
  workerStatus.setPhase("packages");
  workerStatus.setQueue("packages", ["flow-launcher"]);
  workerStatus.upsertQueueItem("packages", "flow-launcher", "running", "同步安装包");
  workerStatus.upsertQueueItem("packages", "flow-launcher", "done", "同步完成");
  workerStatus.setCurrentTask("packages", "flow-launcher", "同步中");
  const statusSrv = await startWorkerStatusServer("127.0.0.1", 0);
  try {
    const jsonRes = await fetch(`${statusSrv.url}/api/status`);
    assert.equal(jsonRes.status, 200);
    const snap = await jsonRes.json();
    assert.equal(snap.phase, "packages");
    assert.equal(snap.currentTask.slug, "flow-launcher");
    assert.equal(snap.queues.packages[0].slug, "flow-launcher");
    assert.equal(snap.history.recentSweeps.length, 1);
    assert.equal(snap.history.recentTasks.length, 1);
    assert.equal(snap.history.recentTasks[0].stage, "packages");
    assert.equal(snap.history.recentTasks[0].status, "done");

    const htmlRes = await fetch(`${statusSrv.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /OpenPick ai-worker/);
    assert.match(html, /flow-launcher/);
    assert.match(html, /SQLite 任务执行记录/);

    const fragRes = await fetch(`${statusSrv.url}/fragment`);
    assert.equal(fragRes.status, 200);
    assert.match(await fragRes.text(), /同步中/);

    workerStatus.finishSweep(
      {
        durationMs: 1234,
        discovered: 1,
        packagesSynced: 2,
        readmesSynced: 1,
        summarized: 1,
        llmFailed: 0,
      },
      0,
    );
    const finishedSweeps = stateDb.getRecentSweeps(5);
    assert.equal(finishedSweeps[0].status, "done");
    assert.equal(finishedSweeps[0].packagesSynced, 2);
    workerStatus.beginSweep();
    workerStatus.finishSweep(
      {
        durationMs: 100,
        discovered: 0,
        packagesSynced: 0,
        readmesSynced: 0,
        summarized: 0,
        llmFailed: 0,
      },
      0,
      "sync failed",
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
        "--token", "test-token", "--interval", "5000", "--no-discover",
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
    const { softwareInput } = await import("@openpick/shared/software");
    assert.equal(workerIngestInput.safeParse({ action: "xunlei", slug: "localsend" }).success, false);
    assert.equal(workerIngestInput.safeParse({ action: "baidu", slug: "localsend" }).success, false);
    assert.equal("baiduUrl" in softwareInput.shape, false);
    assert.equal("xunleiUrl" in softwareInput.shape, false);
    for (const provider of ["baidu", "xunlei"]) {
      assert.equal((await app.request(`/api/software/localsend/download/${provider}`)).status, 404);
    }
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
  assert.equal(appSchema.dateModified, undefined);
  const datedSeo = buildDetailSeo({ ...detailSample, contentModifiedAt: "2026-12-01T00:00:00.000Z" }, [], origin, "zh");
  assert.equal((datedSeo.jsonLd[0] as Record<string, unknown>).dateModified, "2026-12-01T00:00:00.000Z");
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
    },
    [],
    origin,
    "ja",
  );
  assert.equal(detailSeoJa.canonicalUrl, `${origin}/ja/software/localsend`);
  assert.equal(detailSeoJa.image, `${origin}/og/localsend.png?lang=ja`);
  assert.doesNotMatch(`${detailSeoJa.title}\n${detailSeoJa.description}\n${JSON.stringify(detailSeoJa.jsonLd)}`, /迅雷|百度|网盘|xunlei|baidu/i);

  // Pagination links + SVG og:image filtering + Baidu/IndexNow push
  const pagedSeo = buildCatalogSeo([], "", "", origin, `${origin}/catalog?page=2`, {
    pathname: "/catalog",
    page: 2,
    totalPages: 4,
  });
  assert.equal(pagedSeo.canonicalUrl, `${origin}/catalog?page=2`);
  assert.equal(pagedSeo.prevUrl, `${origin}/catalog`);
  assert.equal(pagedSeo.nextUrl, `${origin}/catalog?page=3`);


  const officialDetailSeo = buildDetailSeo(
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
  assert.equal(officialDetailSeo.image, `${origin}/og/localsend.png?lang=zh`);
  assert.equal((officialDetailSeo.jsonLd[0] as Record<string, unknown>).screenshot, undefined);
  assert.equal((officialDetailSeo.jsonLd[0] as Record<string, unknown>).applicationCategory, "DeveloperApplication");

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

  // Multi-facet views must emit noindex, follow and consolidate canonical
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


  // Publisher sameAs includes sibling ljhboard.cn ecosystem domains and Detail emits synchronized FAQPage JSON-LD
  const { PUBLISHER_SAME_AS, buildDetailFaqItems } = await import("../apps/web/src/lib/seo.ts");
  assert.ok(!PUBLISHER_SAME_AS.includes("https://news.ljhboard.cn/"));
  assert.ok(PUBLISHER_SAME_AS.includes("https://blog.ljhboard.cn/"));
  assert.ok(PUBLISHER_SAME_AS.includes("https://token.ljhboard.cn/"));
  const faqSchema = officialDetailSeo.jsonLd[2] as {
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
  assert.match(faqSchema.mainEntity[2]?.acceptedAnswer.text ?? "", /官方发布页/);

  assert.ok(halfWidthLength(SITE_DEFAULT_TITLE) <= 60);
  assert.ok(halfWidthLength(detailSeo.title) <= 60);
  assert.ok(halfWidthLength(officialDetailSeo.title) <= 60);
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
  const {
    buildCloudflarePurgeUrls,
    buildWeeklyPurgeUrls,
    CF_PURGE_BATCH_SIZE,
    purgeCloudflareFiles,
    resetBaiduQuotaCircuit,
  } = await import("../apps/web/server/search-push.ts");
  try {
    const calls: Array<{ url: string; body: string }> = [];
    const mockFetch = (async (input, init) => {
      const url = String(input);
      calls.push({ url, body: String(init?.body ?? "") });
      if (url.includes("/purge_cache")) {
        return new Response(JSON.stringify({ success: true, errors: [] }), { status: 200 });
      }
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const res = await pushUrlsToSearchEngines(
      [`${origin}/software/localsend`],
      origin,
      mockFetch,
      {
        collectionSlugs: ["lan-transfer"],
        comparePairs: ["altersend-vs-flyingcarpet-vs-localsend"],
      },
    );
    assert.equal(res.cloudflare?.ok, true);
    assert.equal(res.cloudflare?.batchCount, 1);
    assert.equal(res.cloudflare?.failedBatches, 0);
    assert.equal(res.baidu?.ok, true);
    assert.equal(res.indexNow?.ok, true);
    const cfCall = calls.find((c) => c.url === "https://api.cloudflare.com/client/v4/zones/zone-12345/purge_cache");
    assert.ok(cfCall);
    const cfFiles = (JSON.parse(cfCall.body) as { files: string[] }).files;
    assert.ok(cfFiles.includes(`${origin}/software/localsend`));
    assert.ok(cfFiles.includes(`${origin}/zh/software/localsend`));
    assert.ok(cfFiles.includes(`${origin}/og/localsend.png`));
    assert.ok(cfFiles.includes(`${origin}/og/localsend.png?lang=zh`));
    assert.ok(cfFiles.includes(`${origin}/og/localsend.png?lang=ja`));
    assert.ok(cfFiles.includes(`${origin}/zh/collections/lan-transfer`));
    assert.ok(cfFiles.includes(`${origin}/og/collection-lan-transfer.png?lang=zh`));
    assert.ok(cfFiles.includes(`${origin}/zh/compare/altersend-vs-flyingcarpet-vs-localsend`));
    assert.ok(cfFiles.includes(`${origin}/og/compare-altersend-vs-flyingcarpet-vs-localsend.png?lang=zh`));
    assert.ok(cfFiles.includes(`${origin}/sitemap.xml`));
    assert.ok(cfFiles.includes(`${origin}/sitemap-zh.xml`));
    assert.ok(cfFiles.includes(`${origin}/sitemap-en.xml`));
    assert.ok(cfFiles.includes(`${origin}/rss.xml`));
    assert.ok(cfFiles.includes(`${origin}/atom.xml`));
    assert.ok(cfFiles.includes(`${origin}/llms-full.txt`));
    assert.equal(CF_PURGE_BATCH_SIZE, 100);

    // Weekly purge includes root sitemap, 6 locale shards, archive and issue URLs
    const weeklyUrls = buildWeeklyPurgeUrls(origin, "2026-12-14");
    assert.ok(weeklyUrls.includes(`${origin}/sitemap.xml`));
    assert.ok(weeklyUrls.includes(`${origin}/sitemap-de.xml`));
    assert.ok(weeklyUrls.includes(`${origin}/zh/weekly`));
    assert.ok(weeklyUrls.includes(`${origin}/zh/weekly/2026-12-14`));
    assert.ok(weeklyUrls.includes(`${origin}/weekly/2026-12-14`));

    // Sequential batching at 100 URLs/batch with retry on 5xx and strict success:true checking
    const manyUrls = Array.from({ length: 205 }, (_, i) => `${origin}/software/app-${i}`);
    const batchSizes: number[] = [];
    let attemptOnBatch2 = 0;
    const batchedRes = await purgeCloudflareFiles(manyUrls, (async (_input, init) => {
      const files = (JSON.parse(String(init?.body ?? "{}")) as { files: string[] }).files;
      batchSizes.push(files.length);
      if (files.length === 100 && batchSizes.filter((s) => s === 100).length === 2) {
        attemptOnBatch2++;
        if (attemptOnBatch2 === 1) return new Response("temp error", { status: 503 });
      }
      if (files.length === 5) {
        return new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "denied" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, errors: [] }), { status: 200 });
    }) as typeof fetch);
    assert.deepEqual(batchSizes, [100, 100, 100, 5]);
    assert.equal(batchedRes?.batchCount, 3);
    assert.equal(batchedRes?.failedBatches, 1);
    assert.equal(batchedRes?.ok, false);
    assert.equal(buildCloudflarePurgeUrls(origin, manyUrls).length > 205, true);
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
        if (String(input).includes("/purge_cache")) {
          return new Response(JSON.stringify({ success: true, errors: [] }), { status: 200 });
        }
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    );
    assert.equal(quotaRes.baidu?.ok, false);
    assert.equal(quotaRes.baidu?.quotaExhausted, true);

    // Subsequent pushes on the same Beijing day trip the circuit breaker without calling Baidu again
    let skippedBaiduCalls = 0;
    const skippedRes = await pushUrlsToSearchEngines(
      [`${origin}/software/localsend`],
      origin,
      (async (input) => {
        if (String(input).startsWith("http://data.zz.baidu.com/")) {
          skippedBaiduCalls++;
          return new Response("unexpected", { status: 500 });
        }
        if (String(input).includes("/purge_cache")) {
          return new Response(JSON.stringify({ success: true, errors: [] }), { status: 200 });
        }
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    );
    assert.equal(skippedBaiduCalls, 0);
    assert.equal(skippedRes.baidu?.quotaExhausted, true);
    assert.equal(skippedRes.baidu?.skipped, true);
  } finally {
    resetBaiduQuotaCircuit();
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
  assert.match(entryServerSrc, /src="https:\/\/analytics\.ljhboard\.cn\/script\.js"/);
  assert.doesNotMatch(entryServerSrc, /DIRECTION_CONTRACT_COMMENT/);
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

test("RSS & Atom feed builders emit valid XML with release notes", async () => {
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
      updatedAt: "2026-12-01T08:00:00.000Z",
    },
  ];
  const rss = buildRssXml("https://software.ljhboard.cn", sample);
  assert.match(rss, /<rss version="2\.0"/);
  assert.match(rss, /https:\/\/software\.ljhboard\.cn\/rss\.xml/);
  assert.match(rss, /LocalSend v1\.18\.2/);
  assert.match(rss, /GitHub 官方源直链/);
  assert.doesNotMatch(rss, /迅雷|百度网盘/);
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
    statusText: "GitHub 官方下载",
    statusVerified: true,
    metrics: [
      { label: "GitHub Stars", value: "★ 58.2k", accent: "star" },
      { label: "适用平台", value: "Win / Mac / Linux" },
      { label: "开源协议", value: "Apache-2.0" },
      { label: "官方来源", value: "GitHub", accent: "verified" },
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

test("i18n routing helpers, browser language parser, seen-summary LRU work accurately", async () => {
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
  const { runAiPipelineSweep, runBackgroundMaintenanceOnce } = await import(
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
        metaTargets: [],
      });
    }
    return Response.json({ ok: true, items: [], job: null });
  };

  try {
    const config = loadWorkerConfig(["--site-url=https://worker.invalid", "--token=test-token", "--no-discover"]);
    await runAiPipelineSweep(config, () => false);
    await runBackgroundMaintenanceOnce(config, () => false);
    assert.deepEqual(requestedScopes, ["ai", "maintenance"]);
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
test("Chinese collection SEO maps real tasks to the existing canonical routes", async () => {
  const { getCollectionGuide } = await import("../apps/web/src/lib/collection-guides.ts");
  const { buildCollectionDetailSeo, getSiteDefaultTitle, halfWidthLength } = await import("../apps/web/src/lib/seo.ts");
  const origin = "https://software.example.test";
  const scenarios = [
    ["airdrop-alternatives", ["localsend", "flyingcarpet"], /iPhone 和 Windows 互传文件/],
    ["snipaste-obs-alternatives", ["obs-studio", "esearch", "recordly"], /免费开源录屏与截图软件/],
    ["android-screen-control", ["scrcpy", "scrcpy-gui"], /安卓手机投屏到电脑/],
  ] as const;
  for (const [slug, available, query] of scenarios) {
    const col = {
      slug,
      title: "原合集名称",
      subtitle: "原合集副标题",
      description: "原合集介绍。",
      kind: "collection" as const,
      replacesName: "",
      filterCategory: "",
      filterTags: [],
      featuredSlugs: [...available],
      itemCount: available.length,
      previewItems: [],
      updatedAt: "2026-12-17T00:00:00.000Z",
      items: available.map((entry) => ({
        slug: entry,
        name: entry,
        summary: "",
        category: "",
        tags: [],
        repositoryUrl: `https://github.com/example/${entry}`,
        license: "",
        platform: "",
        version: "",
        stars: 0,
        pushedAt: "",
        previewImageUrl: "",
        avatarUrl: "",
        clickCount: 0,
      })),
    };
    const guide = getCollectionGuide(col, "zh");
    assert.ok(guide);
    assert.deepEqual(guide.choices.map(({ slug: entry }) => entry), [...available]);
    const zhSeo = buildCollectionDetailSeo(col, origin, "zh");
    assert.match(zhSeo.title, query);
    assert.ok(halfWidthLength(zhSeo.title) <= 60);
    assert.equal(zhSeo.description, guide.intro);
    assert.equal(zhSeo.jsonLd[0]?.name, guide.heading);
    assert.equal(zhSeo.canonicalUrl, `${origin}/zh/collections/${slug}`);
    assert.equal(zhSeo.robots, "index, follow");
    const enGuide = getCollectionGuide(col, "en");
    assert.ok(enGuide);
    const enSeo = buildCollectionDetailSeo({ ...col, title: "Existing collection" }, origin, "en");
    assert.match(enSeo.title, new RegExp(enGuide.title.slice(0, 18)));
    assert.equal(enSeo.description, enGuide.intro);
    const incomplete = { ...col, items: col.items.slice(1) };
    assert.equal(getCollectionGuide(incomplete, "zh"), undefined);
    assert.equal(getCollectionGuide(incomplete, "en"), undefined);
    assert.match(buildCollectionDetailSeo(incomplete, origin, "zh").title, /原合集名称/);
    assert.match(buildCollectionDetailSeo({ ...incomplete, title: "Existing collection" }, origin, "en").title, /Existing collection/);
  }
  assert.match(getSiteDefaultTitle("zh"), /开源软件推荐与官方下载/);
  assert.doesNotMatch(getSiteDefaultTitle("zh"), /国内高速下载/);
});

test("every seeded collection has task-led search copy in all six languages", async () => {
  const { getCollectionIntent } = await import("../apps/web/src/lib/collection-intent/index.ts");
  const { buildCollectionDetailSeo, halfWidthLength } = await import("../apps/web/src/lib/seo.ts");
  const { LOCALE_CONFIGS, SUPPORTED_LOCALES, localizePathname } = await import("@openpick/shared/i18n");
  const migration = await readFile(new URL("../db/024-i18n-translations.sql", import.meta.url), "utf8");
  const localizedCollections = migration.slice(migration.indexOf("UPDATE collections"));
  const slugs = [...new Set([...localizedCollections.matchAll(/WHERE slug = '([^']+)'/g)].map((m) => m[1]))];
  assert.equal(slugs.length, 13);
  const origin = "https://software.example.test";
  for (const locale of SUPPORTED_LOCALES) {
    const titles = new Set<string>();
    for (const slug of slugs) {
      const collection = {
        slug, title: "Default collection", description: "Default introduction", items: [
          { slug: "fixture-one", name: "Fixture one" },
          { slug: "fixture-two", name: "Fixture two" },
        ],
        itemCount: 2,
      } as Parameters<typeof buildCollectionDetailSeo>[0];
      const intent = getCollectionIntent(collection, locale);
      assert.ok(intent, `${locale}/${slug}`);
      assert.ok(intent.title && intent.heading && intent.intro && intent.tip);
      const seo = buildCollectionDetailSeo(collection, origin, locale, intent);
      assert.ok(seo.title.startsWith(intent.title), seo.title);
      assert.ok(halfWidthLength(seo.title) <= 60, seo.title);
      assert.equal(seo.jsonLd[0]?.name, intent.heading);
      assert.notEqual(seo.description, collection.description);
      assert.equal(seo.canonicalUrl, origin + localizePathname(`/collections/${slug}`, locale));
      assert.equal(seo.robots, "index, follow");
      assert.ok(seo.alternates?.some((link) =>
        link.hreflang === LOCALE_CONFIGS[locale].hreflang && link.href === seo.canonicalUrl));
      titles.add(seo.title);

      const thin = { ...collection, items: collection.items.slice(0, 1) };
      assert.equal(getCollectionIntent(thin, locale), undefined);
      const thinSeo = buildCollectionDetailSeo(thin, origin, locale, intent);
      assert.equal(thinSeo.robots, "noindex, follow");
      assert.ok(!thinSeo.title.startsWith(intent.title));
    }
    assert.equal(titles.size, slugs.length, locale);
  }
  assert.equal(getCollectionIntent({ slug: "constructor", items: [] }, "en"), undefined);
});

test("review regressions: XML control char stripping, SVG rejection in image-proxy, and percent-encoded admin-guard", async (t) => {
  const { escapeXml } = await import("../apps/web/server/feeds.ts");
  const { createImageProxyUrl, handleImageProxyRequest } = await import("../apps/web/server/image-proxy.ts");
  const adminGuard = (await import("../apps/web/server/middleware/admin-guard.ts")).default;

  // 1. escapeXml strips illegal XML 1.0 control characters while preserving tabs/newlines.
  assert.equal(escapeXml("ok\x00\x08\x0B\x1F\x7F\t\n<tag>"), "ok\t\n&lt;tag&gt;");

  // 2. image-proxy rejects image/svg+xml and cancels upstream body.
  const prevUrl = process.env.IMGPROXY_URL;
  const prevSecret = process.env.IMGPROXY_SIGNING_SECRET;
  process.env.IMGPROXY_URL = "http://imgproxy.local:8080";
  process.env.IMGPROXY_SIGNING_SECRET = "test-imgproxy-secret";
  t.after(() => {
    if (prevUrl === undefined) delete process.env.IMGPROXY_URL;
    else process.env.IMGPROXY_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.IMGPROXY_SIGNING_SECRET;
    else process.env.IMGPROXY_SIGNING_SECRET = prevSecret;
  });
  const signedPath = createImageProxyUrl("https://example.com/photo.png", "snapshot");
  assert.ok(signedPath);
  let cancelled = false;
  t.mock.method(globalThis, "fetch", async () => {
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "image/svg+xml" } });
  });
  const res = await handleImageProxyRequest(new Request(`https://software.example.test${signedPath}`));
  assert.equal(res.status, 502);
  assert.equal(cancelled, true);

  // 3. admin-guard blocks percent-encoded /api/%6dcp from non-loopback requests.
  const blocked = await adminGuard({
    url: new URL("https://software.example.test/api/%6dcp"),
    req: new Request("https://software.example.test/api/%6dcp", {
      headers: { "x-forwarded-for": "203.0.113.10" },
    }),
  } as never);
  assert.ok(blocked instanceof Response);
  assert.equal(blocked.status, 404);
});
