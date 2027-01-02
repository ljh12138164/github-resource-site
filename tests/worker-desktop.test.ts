import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  isWorkerEnvKey,
  parseDotEnvContent,
} from "../apps/worker-desktop/env-loader.mts";
import { applyLocalWorkerEnv, getWorkerEnvSummary } from "../apps/worker-desktop/src/main/env.ts";
import {
  DesktopSettingsStore,
  getDefaultDesktopSettings,
  sanitizeDesktopSettings,
} from "../apps/worker-desktop/src/main/settings.ts";
import { loadWorkerConfig } from "@openpick/worker-core/config";
import { WorkerController } from "@openpick/worker-core/runner";
import { WorkerStateDb } from "@openpick/worker-core/state-db";
import { workerStatus } from "@openpick/worker-core/status";

test("worker-desktop env-loader parses .env safely, allowlists worker keys, and handles missing .env", () => {
  const parsed = parseDotEnvContent(`
    # comment line
    SITE_URL="https://software.ljhboard.cn"
    export LLM_URL='http://127.0.0.1:8080/v1'
    WORKER_TOKEN=tok=with=equals
    BAIDU_COOKIE="sec\\"ret\\nline"
    EMPTY_KEY=
    UNRELATED_SECRET=should-not-be-bundled
  `);

  assert.equal(parsed.SITE_URL, "https://software.ljhboard.cn");
  assert.equal(parsed.LLM_URL, "http://127.0.0.1:8080/v1");
  assert.equal(parsed.WORKER_TOKEN, "tok=with=equals");
  assert.equal(parsed.BAIDU_COOKIE, 'sec"ret\nline');
  assert.equal("EMPTY_KEY" in parsed, false);

  assert.equal(isWorkerEnvKey("SITE_URL"), true);
  for (const key of ["WEEKLY_CONSUMER_ENABLED", "GEMINI_EDGE_URL", "WEEKLY_GEMINI_MODEL", "WEEKLY_GEMINI_TOKEN"]) {
    assert.equal(isWorkerEnvKey(key), true, key);
  }
  assert.equal(isWorkerEnvKey("WEEKLY_ADMIN_TOKEN"), false);
  assert.equal(isWorkerEnvKey("XUNLEI_LOGIN_PASSWORD"), false);
  assert.equal(isWorkerEnvKey("BAIDU_COOKIE"), false);
  assert.equal(isWorkerEnvKey("AI_BAIDU_ENABLED"), false);
  assert.equal(isWorkerEnvKey("ADMIN_TOKEN"), false);
  assert.equal(isWorkerEnvKey("POSTGRES_PASSWORD"), false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-env-bundle-"));
  try {
    fs.writeFileSync(
      path.join(tmpRoot, ".env"),
      [
        "SITE_URL=https://software.ljhboard.cn",
        "WORKER_TOKEN=super-secret-worker-token",
        "ADMIN_TOKEN=never-bundle-admin-token",
        "XUNLEI_LOGIN_PHONE=13800138000",
        "XUNLEI_LOGIN_PASSWORD=xunlei-secret-pass",
      ].join("\n"),
    );
    const runtimeEnv: NodeJS.ProcessEnv = { SITE_URL: "https://override.example" };
    applyLocalWorkerEnv(path.join(tmpRoot, "missing.env"), runtimeEnv);
    applyLocalWorkerEnv(path.join(tmpRoot, ".env"), runtimeEnv);
    assert.equal(runtimeEnv.SITE_URL, "https://override.example");
    assert.equal(runtimeEnv.WORKER_TOKEN, "super-secret-worker-token");
    assert.equal("ADMIN_TOKEN" in runtimeEnv, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("worker-desktop runtime summary masks all secrets", () => {
  const targetEnv: NodeJS.ProcessEnv = {
    SITE_URL: "https://override.example",
  };
  Object.assign(targetEnv, {
    LLM_API_KEY: "sk-secret-key-9999",
    WORKER_TOKEN: "worker-secret-token-8888",
    GITHUB_TOKEN: "ghp_secret123456",
  });
  const summary = getWorkerEnvSummary(targetEnv);
  const serialized = JSON.stringify(summary);
  assert.equal(summary.siteUrl, "https://override.example");
  assert.equal(summary.flags.workerToken, true);
  assert.equal(summary.flags.llmApiKey, true);
  assert.equal(summary.flags.githubToken, true);
  // Plaintext secrets MUST NEVER appear in renderer summary payload
  assert.equal(serialized.includes("sk-secret-key-9999"), false);
  assert.equal(serialized.includes("worker-secret-token-8888"), false);
  assert.equal(serialized.includes("ghp_secret123456"), false);
});

test("DesktopSettingsStore clamps bounds, persists updates, and recovers from corrupt JSON", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-settings-test-"));
  try {
    const defaults = getDefaultDesktopSettings({});
    const sanitized = sanitizeDesktopSettings(
      { intervalMs: 100, versionCheckIntervalMs: 999_999_999, discover: false },
      defaults,
    );
    assert.equal(sanitized.intervalMs, 5_000);
    assert.equal(sanitized.discover, false);

    const store = new DesktopSettingsStore(tmpDir);
    const updated = store.update({ dryRun: true, intervalMs: 45_000 });
    assert.equal(updated.dryRun, true);
    assert.equal(updated.intervalMs, 45_000);

    const reloaded = new DesktopSettingsStore(tmpDir);
    assert.equal(reloaded.get().dryRun, true);
    assert.equal(reloaded.get().intervalMs, 45_000);

    // Corrupt JSON falls back cleanly to defaults
    fs.writeFileSync(path.join(tmpDir, "desktop-settings.json"), "{broken json");
    const recovered = new DesktopSettingsStore(tmpDir);
    assert.equal(recovered.get().dryRun, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Tauri imports previous settings once without overwriting either profile", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "op-settings-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const old = new DesktopSettingsStore(path.join(root, "OpenPick Worker"));
  old.update({ dryRun: true, autoStartWorker: false, intervalMs: 10_000 });
  const target = path.join(root, "cn.openpick.worker");
  const migrated = new DesktopSettingsStore(target);
  assert.deepEqual(migrated.get(), old.get());
  migrated.update({ intervalMs: 15_000 });
  assert.equal(new DesktopSettingsStore(target).get().intervalMs, 15_000);
  assert.equal(new DesktopSettingsStore(path.join(root, "OpenPick Worker")).get().intervalMs, 10_000);
});

test("Tauri recovers unfinished sweeps and keeps a history row per summary locale", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "op-sweeps-"));
  const db = await WorkerStateDb.open(path.join(root, "worker.sqlite"));
  t.after(() => {
    workerStatus.closeStateDb();
    fs.rmSync(root, { recursive: true, force: true });
  });
  workerStatus.attachStateDb(db);
  workerStatus.beginSweep();
  workerStatus.upsertQueueItem("summarize", "orfeo", "running", "es", "es");
  workerStatus.upsertQueueItem("summarize", "orfeo", "done", "es", "es");
  workerStatus.upsertQueueItem("summarize", "orfeo", "running", "de", "de");
  assert.equal(db.getRecentTasks().length, 2);
  db.recoverInterruptedSweeps();
  assert.equal(db.getRecentSweeps()[0]?.status, "stopped");
  assert.deepEqual(db.getRecentTasks().map((row) => [row.stage, row.status]), [
    ["summarize:de", "skipped"], ["summarize:es", "done"],
  ]);
});

test("WorkerController runs embedded sweep with zero HTTP status port and emits state updates", async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  let stateCalls = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    if (url.pathname === "/api/worker/state") {
      stateCalls++;
      return Response.json({
        syncPackageTargets: [],
        missingReadmeTargets: [],
        summarizeTargets: [],
      });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  const controller = new WorkerController();
  const seenPhases = new Set<string>();
  const unsub = controller.subscribe((st) => {
    seenPhases.add(st.snapshot.phase);
  });
  t.after(() => {
    unsub();
    controller.dispose();
  });

  const cfg = loadWorkerConfig([
    "--once",
    "--site-url",
    "https://worker.invalid",
    "--token",
    "test-token",
    "--no-discover",
    "--no-state-db",
  ]);
  // Even if caller passes a non-zero statusPort, WorkerController forces statusPort=0 (no extra port)
  await controller.start({ ...cfg, statusPort: 3810 });
  // Wait for single sweep to finish
  for (let i = 0; i < 50 && controller.getState().running; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }

  const finalState = controller.getState();
  assert.equal(stateCalls, 1);
  assert.equal(finalState.running, false);
  assert.equal(finalState.lastExitCode, 0);
  assert.equal(finalState.snapshot.phase, "stopped");
  assert.ok(seenPhases.has("starting") || seenPhases.has("stopped"));
});

test("shared WorkerStateDb keeps SQLite history readable after worker stops", async (t) => {
  const origFetch = globalThis.fetch;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-shared-db-test-"));
  const dbPath = path.join(tmpDir, "worker-state.sqlite");
  const sharedDb = await WorkerStateDb.open(dbPath);
  workerStatus.attachStateDb(sharedDb);

  t.after(() => {
    globalThis.fetch = origFetch;
    workerStatus.closeStateDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    if (url.pathname === "/api/worker/state") {
      return Response.json({
        syncPackageTargets: [],
        missingReadmeTargets: [],
        summarizeTargets: [],
      });
    }
    if (url.pathname === "/api/software") {
      return Response.json({ items: [] });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  const worker = new WorkerController();
  t.after(() => {
    worker.dispose();
  });

  const cfg = loadWorkerConfig([
    "--once",
    "--site-url",
    "https://worker.invalid",
    "--token",
    "test-token",
    "--no-discover",
    "--state-db",
    dbPath,
  ]);

  await worker.start(cfg, { sharedStateDb: sharedDb });
  for (let i = 0; i < 50 && worker.getState().running; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(worker.getState().running, false);

  // Even after worker stops, shared SQLite history MUST remain populated.
  assert.ok(worker.getState().snapshot.history.recentSweeps.some((s) => s.mode === "remote"));
});

test("ecosystem.config.cjs points to a valid web server path for both Docker and monorepo layouts", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const configPath = path.resolve(import.meta.dirname, "../ecosystem.config.cjs");
  delete require.cache[configPath];
  const eco = require(configPath) as { apps: Array<{ name: string; script: string }> };
  assert.equal(eco.apps[0]?.name, "openpick-web");
  const hasRootOutput = fs.existsSync(path.resolve(import.meta.dirname, "../.output/server/index.mjs"));
  const hasMonorepoOutput = fs.existsSync(
    path.resolve(import.meta.dirname, "../apps/web/.output/server/index.mjs"),
  );
  if (!hasRootOutput && hasMonorepoOutput) {
    assert.equal(eco.apps[0]?.script, "apps/web/.output/server/index.mjs");
  } else {
    assert.equal(eco.apps[0]?.script, ".output/server/index.mjs");
  }
});

test("worker software CRUD schemas validate partial updates cleanly and enforce WORKER_TOKEN on HTTP routes", async () => {
  const { workerSoftwareListQuery, workerSoftwarePatchInput } = await import("@openpick/shared/worker");
  const { app } = await import("../apps/web/server/app.ts");

  assert.deepEqual(workerSoftwarePatchInput.parse({ published: false }), { published: false });
  assert.equal(workerSoftwarePatchInput.safeParse({}).success, false);
  assert.equal(workerSoftwarePatchInput.safeParse({ unknownField: 1 }).success, false);
  assert.equal(workerSoftwarePatchInput.safeParse({ xunleiUrl: "https://evil.example/s/123" }).success, false);
  assert.deepEqual(workerSoftwareListQuery.parse({ q: "local" }), {
    q: "local",
    published: "all",
    limit: 200,
  });

  const prevWorkerToken = process.env.WORKER_TOKEN;
  const prevAdminToken = process.env.ADMIN_TOKEN;
  process.env.WORKER_TOKEN = "crud-worker-secret";
  process.env.ADMIN_TOKEN = "crud-admin-secret";
  try {
    const unauth = await app.request("http://localhost/api/worker/software");
    assert.equal(unauth.status, 401);

    const adminRejected = await app.request("http://localhost/api/worker/software", {
      headers: { Authorization: "Bearer crud-admin-secret" },
    });
    assert.equal(adminRejected.status, 401);

    const badId = await app.request("http://localhost/api/worker/software/not-a-number", {
      headers: { Authorization: "Bearer crud-worker-secret" },
    });
    assert.equal(badId.status, 400);

    const emptyPatch = await app.request("http://localhost/api/worker/software/1", {
      method: "PATCH",
      headers: {
        Authorization: "Bearer crud-worker-secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.equal(emptyPatch.status, 400);
  } finally {
    if (prevWorkerToken === undefined) delete process.env.WORKER_TOKEN;
    else process.env.WORKER_TOKEN = prevWorkerToken;
    if (prevAdminToken === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = prevAdminToken;
  }
});

test("desktop catalog client sends WORKER_TOKEN CRUD requests and surfaces clear errors", async () => {
  const {
    createCatalogSoftware,
    deleteCatalogSoftware,
    listCatalogSoftware,
    parseGithubRepoInput,
    updateCatalogSoftware,
  } = await import("../apps/worker-desktop/src/main/catalog-client.ts");

  assert.deepEqual(parseGithubRepoInput("localsend/localsend"), { owner: "localsend", name: "localsend" });
  assert.deepEqual(parseGithubRepoInput("https://github.com/localsend/localsend.git/"), {
    owner: "localsend",
    name: "localsend",
  });
  assert.equal(parseGithubRepoInput("https://gitlab.com/a/b"), null);

  const calls: Array<{ url: string; method: string; auth: string | null; body?: string }> = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? "GET",
      auth: headers.get("Authorization"),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (url.includes("/api/worker/software/404")) {
      return Response.json({ error: "接口不存在" }, { status: 404 });
    }
    if ((init?.method ?? "GET") === "GET") {
      return Response.json({
        items: [],
        total: 0,
        stats: { total: 0, published: 0, draft: 0 },
        tagPool: ["系统工具"],
      });
    }
    if (init?.method === "DELETE") {
      return Response.json({ ok: true, id: 7, slug: "demo" });
    }
    return Response.json({ item: { id: 7, slug: "demo", name: "Demo" } }, { status: init?.method === "POST" ? 201 : 200 });
  }) as typeof fetch;

  const cfg = { siteUrl: "https://software.example.com/", workerToken: "tok-123", fetchImpl: mockFetch };
  await listCatalogSoftware({ q: "demo", published: "true" }, cfg);
  await createCatalogSoftware(
    {
      slug: "demo",
      name: "Demo",
      summary: "Summary",
      description: "Desc",
      category: "系统工具",
      tags: ["系统工具"],
      repositoryUrl: "https://github.com/demo/demo",
      license: "MIT",
      platform: "macOS",
      version: "v1.0.0",
      officialUrl: "https://github.com/demo/demo/releases",
      published: true,
    },
    cfg,
  );
  await updateCatalogSoftware(7, { published: false }, cfg);
  await deleteCatalogSoftware(7, cfg);

  assert.equal(calls.length, 4);
  assert.equal(calls[0]?.auth, "Bearer tok-123");
  assert.match(calls[0]?.url ?? "", /q=demo/);
  assert.equal(calls[1]?.method, "POST");
  assert.equal(calls[2]?.method, "PATCH");
  assert.equal(calls[2]?.body, JSON.stringify({ published: false }));
  assert.equal(calls[3]?.method, "DELETE");

  await assert.rejects(
    () => deleteCatalogSoftware(404, cfg),
    /尚未部署最新的 \/api\/worker\/software 管理接口/,
  );

  // When rehostMedia is enabled (Tauri IPC path), snapshot & owner avatar are uploaded via /api/worker/media before saving
  const rehostCalls: Array<{ url: string; method: string; body?: string }> = [];
  const fakePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const rehostFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    rehostCalls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (url.startsWith("https://raw.githubusercontent.com/") || url.startsWith("https://github.com/")) {
      return new Response(fakePng, { status: 200, headers: { "content-type": "image/png" } });
    }
    if (url.includes("/api/worker/media?kind=snapshot")) {
      return Response.json({
        url: "https://media.ljhboard.cn/openpick/snapshots/demo-1111111111111111.webp",
        key: "openpick/snapshots/demo-1111111111111111.webp",
        contentType: "image/webp",
        bytes: 16,
      });
    }
    if (url.includes("/api/worker/media?kind=avatar")) {
      return Response.json({
        url: "https://media.ljhboard.cn/openpick/avatars/demo-2222222222222222.webp",
        key: "openpick/avatars/demo-2222222222222222.webp",
        contentType: "image/webp",
        bytes: 16,
      });
    }
    return Response.json({ item: { id: 8, slug: "demo", name: "Demo" } }, { status: 201 });
  }) as typeof fetch;

  await createCatalogSoftware(
    {
      slug: "demo",
      name: "Demo",
      summary: "Summary",
      description: "Desc",
      category: "系统工具",
      tags: ["系统工具"],
      repositoryUrl: "https://github.com/demo/demo",
      license: "MIT",
      platform: "macOS",
      version: "v1.0.0",
      officialUrl: "https://github.com/demo/demo/releases",
      previewImageUrl: "https://raw.githubusercontent.com/demo/demo/main/shot.png",
      published: true,
    },
    { siteUrl: "https://software.example.com", workerToken: "tok-123", fetchImpl: rehostFetch, rehostMedia: true },
  );

  const createCall = rehostCalls.find((c) => c.url.endsWith("/api/worker/software") && c.method === "POST");
  assert.ok(createCall?.body);
  const savedPayload = JSON.parse(createCall.body) as { previewImageUrl?: string; avatarUrl?: string };
  assert.equal(savedPayload.previewImageUrl, "https://media.ljhboard.cn/openpick/snapshots/demo-1111111111111111.webp");
  assert.equal(savedPayload.avatarUrl, "https://media.ljhboard.cn/openpick/avatars/demo-2222222222222222.webp");
});

test("desktop only retries a transient media response when the concurrency safeguard is enabled", async (t) => {
  const { createCatalogSoftware } = await import("../apps/worker-desktop/src/main/catalog-client.ts");
  const oldLimit = process.env.WORKER_MEDIA_LIMIT_CONCURRENCY;
  t.after(() => {
    if (oldLimit === undefined) delete process.env.WORKER_MEDIA_LIMIT_CONCURRENCY;
    else process.env.WORKER_MEDIA_LIMIT_CONCURRENCY = oldLimit;
  });

  const source = "https://raw.githubusercontent.com/example/demo/main/preview.png";
  const hosted = "https://media.example.test/image.webp";
  let attempts = 0;
  let savedUrl = "";
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === source) {
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        headers: { "Content-Type": "image/png" },
      });
    }
    if (url.startsWith("https://software.example.test/api/worker/media?kind=snapshot")) {
      if (++attempts === 1) return new Response(null, { status: 503, headers: { "Retry-After": "2" } });
      return Response.json({ url: hosted });
    }
    assert.equal(url, "https://software.example.test/api/worker/software");
    savedUrl = JSON.parse(String(init?.body)).previewImageUrl;
    return Response.json({ item: { id: 1 } }, { status: 201 });
  });

  const save = () => createCatalogSoftware({
    slug: "demo", name: "Demo", summary: "Summary", description: "Description",
    category: "系统工具", tags: ["系统工具"], repositoryUrl: "https://github.com/example/demo",
    license: "MIT", platform: "macOS", version: "v1.0.0", officialUrl: "https://github.com/example/demo",
    previewImageUrl: source, avatarUrl: "https://media.example.test/avatar.webp", published: true,
  }, {
    siteUrl: "https://software.example.test", workerToken: "local-test", rehostMedia: true,
    r2PublicUrl: "https://media.example.test",
  });

  delete process.env.WORKER_MEDIA_LIMIT_CONCURRENCY;
  await save();
  assert.equal(attempts, 1);
  assert.equal(savedUrl, source);

  process.env.WORKER_MEDIA_LIMIT_CONCURRENCY = "1";
  attempts = 0;
  await save();
  assert.equal(attempts, 2);
  assert.equal(savedUrl, hosted);
});

test("desktop saves share media slots before downloading, even across a slow upload", { timeout: 15_000 }, async (t) => {
  const oldLimit = process.env.WORKER_MEDIA_LIMIT_CONCURRENCY;
  process.env.WORKER_MEDIA_LIMIT_CONCURRENCY = "1";
  t.after(() => {
    if (oldLimit === undefined) delete process.env.WORKER_MEDIA_LIMIT_CONCURRENCY;
    else process.env.WORKER_MEDIA_LIMIT_CONCURRENCY = oldLimit;
  });
  const { createCatalogSoftware } = await import("../apps/worker-desktop/src/main/catalog-client.ts");
  let markFirstUploadsStarted!: () => void;
  const firstUploadsStarted = new Promise<void>((resolve) => { markFirstUploadsStarted = resolve; });
  let releaseUploads!: () => void;
  const holdUploads = new Promise<void>((resolve) => { releaseUploads = resolve; });
  let active = 0;
  let maxActive = 0;
  let downloads = 0;
  let started = 0;
  let busy = 0;
  const saved = new Map<string, { previewImageUrl?: string; avatarUrl?: string; readme?: string }>();

  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== "https://software.example.test") {
      downloads += 1;
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        headers: { "Content-Type": "image/png" },
      });
    }
    if (url.pathname === "/api/worker/media") {
      if (active >= 2) {
        busy += 1;
        return new Response(null, { status: 503, headers: { "Retry-After": "2" } });
      }
      const id = ++started;
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (id === 2) markFirstUploadsStarted();
      await holdUploads;
      active -= 1;
      return Response.json({ url: `https://media.example.test/${url.searchParams.get("kind")}-${id}.webp` });
    }
    assert.equal(url.pathname, "/api/worker/software");
    const payload = JSON.parse(String(init?.body));
    saved.set(payload.slug, payload);
    return Response.json({ item: { id: saved.size } }, { status: 201 });
  });

  const saves = ["first", "second"].map((slug) => {
    const repositoryUrl = `https://github.com/${slug}/demo`;
    return createCatalogSoftware({
      slug,
      name: slug,
      summary: "Summary",
      description: "Description",
      category: "系统工具",
      tags: ["系统工具"],
      repositoryUrl,
      previewImageUrl: `https://raw.githubusercontent.com/${slug}/demo/main/preview.png`,
      readme: Array.from({ length: 4 }, (_, i) => `![Screenshot ${i}](./docs/${i}.png)`).join("\n"),
      license: "MIT",
      platform: "macOS",
      version: "v1.0.0",
      officialUrl: repositoryUrl,
      published: true,
    }, { siteUrl: "https://software.example.test", workerToken: "local-test", rehostMedia: true });
  });
  const completed = Promise.all(saves);
  void completed.catch(() => {}); // Await it after releasing the upload gate.
  try {
    await firstUploadsStarted;
    // Beyond the uploader's old 2s + 4s retry delays; waiting work must not attempt
    // doomed retries or download data until it has an upload slot.
    await new Promise<void>((resolve) => setTimeout(resolve, 6_100));
    assert.equal(downloads, 2);
    assert.equal(started, 2);
    assert.equal(busy, 0);
  } finally {
    releaseUploads();
    await completed;
  }

  assert.equal(maxActive, 2);
  assert.equal(started, 12);
  assert.equal(saved.size, 2);
  for (const payload of saved.values()) {
    assert.match(payload.previewImageUrl ?? "", /^https:\/\/media\.example\.test\/snapshot-/);
    assert.match(payload.avatarUrl ?? "", /^https:\/\/media\.example\.test\/avatar-/);
    assert.equal((payload.readme?.match(/https:\/\/media\.example\.test\/readme-/g) ?? []).length, 4);
  }
});

test("runWithConcurrency bounds parallelism and retains published filtering", async () => {
  const { runWithConcurrency } = await import("@openpick/worker-core/tasks");
  const { workerSoftwareListQuery } = await import("@openpick/shared/worker");

  let active = 0;
  let peak = 0;
  const done: number[] = [];
  await runWithConcurrency([1, 2, 3, 4, 5, 6, 7, 8], 3, () => false, async (n) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 15));
    done.push(n);
    active--;
  });
  assert.equal(done.length, 8);
  assert.ok(peak >= 2 && peak <= 3, `expected peak concurrency 2..3, got ${peak}`);

  const parsed = workerSoftwareListQuery.parse({
    published: "true",
    limit: "200",
  });
  assert.equal(parsed.published, "true");
  assert.equal(parsed.limit, 200);
});

test("fetchSiteWithRetry retries Cloudflare 525 and transient timeouts, and does not retry 4xx", async () => {
  const { fetchSiteWithRetry, fetchSiteJsonWithRetry, shouldPersistDiscoverRejection } = await import(
    "@openpick/worker-core/remote-http"
  );

  let attempts = 0;
  const retries: string[] = [];
  const res = await fetchSiteWithRetry(
    "https://example.test/api/worker/ingest",
    { method: "POST", body: "{}" },
    {
      maxAttempts: 4,
      baseDelayMs: 5,
      timeoutMs: 2_000,
      onRetry: (_attempt, _max, reason) => retries.push(reason),
      fetchImpl: (async () => {
        attempts++;
        if (attempts === 1) return new Response("SSL handshake failed", { status: 525 });
        if (attempts === 2) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        if (attempts === 3) throw new TypeError("fetch failed");
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    },
  );
  assert.equal(res.status, 200);
  assert.equal(attempts, 4);
  assert.deepEqual(retries, ["HTTP 525", "The operation was aborted due to timeout", "fetch failed"]);

  let clientErrAttempts = 0;
  const res400 = await fetchSiteWithRetry(
    "https://example.test/api/worker/ingest",
    { method: "POST" },
    {
      maxAttempts: 4,
      baseDelayMs: 5,
      fetchImpl: (async () => {
        clientErrAttempts++;
        return new Response("bad request", { status: 400 });
      }) as typeof fetch,
    },
  );
  assert.equal(res400.status, 400);
  assert.equal(clientErrAttempts, 1);

  let jsonAttempts = 0;
  const payload = await fetchSiteJsonWithRetry<{ ok: boolean }>(
    "https://example.test/api/software/demo",
    {},
    {
      maxAttempts: 3,
      baseDelayMs: 5,
      fetchImpl: (async () => {
        jsonAttempts++;
        if (jsonAttempts === 1) return new Response("<html>525</html>", { status: 525 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    },
  );
  assert.deepEqual(payload, { ok: true });
  assert.equal(jsonAttempts, 2);

  assert.equal(shouldPersistDiscoverRejection(new Error("The operation was aborted due to timeout")), false);
  assert.equal(shouldPersistDiscoverRejection(new Error("fetch failed")), false);
  assert.equal(shouldPersistDiscoverRejection(new Error("回传远程写入失败 (discover:digup): HTTP 525")), false);
  assert.equal(shouldPersistDiscoverRejection(new Error("模型未返回合法 JSON 对象")), true);
});

test("summary tolerates oversized model tags without losing the body", async () => {
  const { parseLlmSummaryJson } = await import("@openpick/server-core/summarize");
  const raw = JSON.stringify({ oneLineSummary: "启动器", tags: ["x-minecraft-launcher", "游戏工具"], aiSummary: "管理游戏版本" });
  assert.deepEqual(parseLlmSummaryJson(raw).tags, ["游戏工具"]);
  assert.deepEqual(parseLlmSummaryJson(raw.replace("游戏工具", "x-minecraft-launcher")).tags, []);
  assert.deepEqual(parseLlmSummaryJson(raw.replace("x-minecraft-launcher", "x".repeat(25)), "de").tags, ["游戏工具"]);
});

function summaryFixture(t: import("node:test").TestContext) {
  const prevEnv = {
    LLM_URL: process.env.LLM_URL,
    LLM_MODEL: process.env.LLM_MODEL,
    EMBED_URL: process.env.EMBED_URL,
    WORKER_TOKEN: process.env.WORKER_TOKEN,
  };
  process.env.LLM_URL = "http://127.0.0.1:18080/v1";
  process.env.LLM_MODEL = "qwen-test";
  delete process.env.EMBED_URL;
  process.env.WORKER_TOKEN = "test-worker-token";
  t.after(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const sse = (content: string) =>
    new Response(
      `data: ${JSON.stringify({ id: "cmpl-1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ id: "cmpl-1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n` +
        `data: [DONE]\n\n`,
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );

  const summaryJson = JSON.stringify({
    oneLineSummary: "智能目录跳转命令工具",
    tags: ["效率工具"],
    aiSummary: "智能记录常用目录并快速跳转，显著减少终端 cd 输入，支持主流 Shell 集成与跨平台使用。",
  });

  const baseConfig = {
    ...loadWorkerConfig(["--once", "--no-discover"]),
    siteUrl: "http://worker-wiki-test.local",
    workerToken: "test-worker-token",
    summarizeLimit: 5,
  };

  return { sse, summaryJson, baseConfig };
}

test("bad summary output cools down only that revision and locale, service failures back off", async (t) => {
  const { runAiPipelineSweep } = await import("@openpick/worker-core/tasks");
  const { sse, summaryJson, baseConfig } = summaryFixture(t);
  const config = { ...baseConfig, summarizeLimit: 2, siteUrl: "http://summary-test.local" };
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let revision = "v1";
  let locales = ["es"];
  let slugs = ["orfeo", "next", "third"];
  let mode = "invalid";
  let calls = 0;
  const writes: string[] = [];
  const localizedSummaryJson = JSON.stringify({
    oneLineSummary: "Smart directory jumper CLI tool",
    tags: ["CLI"],
    aiSummary: "Tracks frequently visited directories for fast shell navigation across platforms.",
  });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "tiktoken.pages.dev") return Response.json({ bpe_ranks: "", special_tokens: {}, pat_str: "." });
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "MiniCPM5-15B-A2.5B" }] });
    if (url.pathname.endsWith("/chat/completions")) {
      calls++;
      if (mode === "offline") return Response.json({ error: { message: "unauthorized" } }, { status: 401 });
      return sse(mode === "invalid" && calls <= 2 ? "{}" : localizedSummaryJson);
    }
    if (url.pathname === "/api/worker/state") {
      const offset = Number(url.searchParams.get("summaryOffset"));
      const targets = slugs.map((slug, id) => ({
        id, slug, name: slug, summary: slug, platform: "Desktop", readme: "# " + slug,
        readmeUpdatedAt: revision, missingLocales: id === 0 ? locales : ["es"], tags: [],
      }));
      return Response.json({ tagPool: [], missingReadmeTargets: [], wikiTargets: [],
        summarizeTargets: targets.slice(offset, offset + Number(url.searchParams.get("summarizeLimit"))) });
    }
    if (url.pathname === "/api/worker/wiki-targets") return Response.json({ items: [] });
    if (url.pathname === "/api/worker/ingest") {
      const { slug, locale } = await req.json();
      if (mode === "reject") return Response.json({ error: "bad content" }, { status: 422 });
      writes.push(slug + ":" + locale);
      return Response.json({ ok: true });
    }
    throw new Error(req.url);
  });
  const sweep = () => runAiPipelineSweep(config, () => false);
  assert.equal((await sweep()).llmFailed, 0);
  assert.deepEqual(writes.splice(0), ["next:es"]);
  locales = ["es", "de"];
  await sweep();
  assert.deepEqual(writes.splice(0), ["orfeo:de", "next:es"]);
  locales = ["es"];
  await sweep();
  assert.deepEqual(writes.splice(0), ["next:es", "third:es"]);
  revision = "v2";
  mode = "offline";
  assert.equal((await sweep()).llmFailed, 1);
  assert.equal(writes.length, 0);
  mode = "ok";
  await sweep();
  assert.deepEqual(writes.splice(0), ["orfeo:es", "next:es"]);
  revision = "v1";
  t.mock.timers.tick(30 * 60_000);
  await sweep();
  assert.deepEqual(writes.splice(0), ["orfeo:es", "next:es"]);

  config.summarizeLimit = 20;
  slugs = Array.from({ length: 21 }, (_, i) => "page-" + i);
  mode = "reject";
  await sweep();
  mode = "ok";
  await sweep();
  assert.deepEqual(writes, ["page-20:es"]);
  t.mock.timers.tick(30 * 60_000);
});

test("remote wiki stage refreshes targets after summary mutations, falls back cleanly on 404, and skips 409 conflicts", async (t) => {
  const { runAiPipelineSweep, updateWikiStage } = await import("@openpick/worker-core/tasks");
  const { sse, summaryJson, baseConfig } = summaryFixture(t);
  // 1. updateWikiStage: HTTP 409 should be skipped without counting as failed; other 4xx still fail.
  const revConflict = "11111111-1111-4111-8111-111111111111";
  const revBad = "22222222-2222-4222-8222-222222222222";
  const fetchMock1 = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "tiktoken.pages.dev") return Response.json({ bpe_ranks: "", special_tokens: {}, pat_str: "." });
    if (url.origin === "http://127.0.0.1:18080") {
      if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "MiniCPM5-15B-A2.5B" }] });
      return sse("终端快速跳转目录工具");
    }
    if (url.pathname === "/api/worker/ingest") {
      const body = (await req.json()) as { slug: string };
      if (body.slug === "zoxide") {
        return Response.json({ error: "软件已修改，请重新生成 Wiki" }, { status: 409 });
      }
      return Response.json({ error: "bad payload" }, { status: 400 });
    }
    throw new Error(`unexpected fetch: ${req.url}`);
  });
  const stageRes = await updateWikiStage(baseConfig, () => false, [
    { slug: "zoxide", revision: revConflict, source: "zoxide" },
    { slug: "broken", revision: revBad, source: "broken" },
  ]);
  fetchMock1.mock.restore();
  assert.deepEqual(stageRes, { updated: 0, failed: 1 });

  // 2. runAiPipelineSweep: refreshes /api/worker/wiki-targets after summary updates revision.
  const revOld = "33333333-3333-4333-8333-333333333333";
  const revFresh = "44444444-4444-4444-8444-444444444444";
  const ingestedWiki: Array<{ slug: string; revision: string }> = [];
  const formats: unknown[] = [];
  const fetchMock2 = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "tiktoken.pages.dev") return Response.json({ bpe_ranks: "", special_tokens: {}, pat_str: "." });
    if (url.origin === "http://127.0.0.1:18080") {
      if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "MiniCPM5-15B-A2.5B" }] });
      const body = (await req.json()) as { messages?: Array<{ content?: string }>; response_format?: unknown };
      const sys = body.messages?.[0]?.content ?? "";
      if (sys.includes("中文用途短语")) return sse("终端快速跳转目录工具");
      formats.push(body.response_format);
      return sse(formats.length === 1 ? "invalid JSON" : summaryJson);
    }
    if (url.pathname === "/api/worker/state") {
      return Response.json({
        existingSlugs: ["zoxide"],
        existingRepos: ["https://github.com/ajeetdsouza/zoxide"],
        tagPool: ["效率工具"],
        syncPackageTargets: [],
        missingReadmeTargets: [],
        summarizeTargets: [
          {
            id: 1,
            slug: "zoxide",
            name: "zoxide",
            summary: "smarter cd",
            platform: "Cross-platform",
            readme: "# zoxide\nA smarter cd command.",
            readmeUpdatedAt: "2026-01-01T00:00:00.000Z",
            tags: [],
          },
        ],
        wikiTargets: [{ slug: "zoxide", revision: revOld, source: "old source" }],
        wikiEmbeddingTargets: [],
        releaseNotesTargets: [],
        metaTargets: [],
      });
    }
    if (url.pathname === "/api/worker/wiki-targets") {
      assert.equal(url.searchParams.get("kind"), "wiki");
      return Response.json({ items: [{ slug: "zoxide", revision: revFresh, source: "fresh source" }] });
    }
    if (url.pathname === "/api/worker/ingest") {
      const body = (await req.json()) as { action: string; slug: string; revision?: string };
      if (body.action === "wiki") {
        ingestedWiki.push({ slug: body.slug, revision: body.revision ?? "" });
        return body.revision === revFresh
          ? Response.json({ ok: true }, { status: 200 })
          : Response.json({ error: "软件已修改，请重新生成 Wiki" }, { status: 409 });
      }
      return Response.json({ ok: true }, { status: 200 });
    }
    throw new Error(`unexpected fetch: ${req.url}`);
  });
  const sweepRes = await runAiPipelineSweep(baseConfig, () => false);
  fetchMock2.mock.restore();
  assert.deepEqual(formats, [undefined, { type: "json_object" }]);
  assert.deepEqual(ingestedWiki, [{ slug: "zoxide", revision: revFresh }]);
  assert.equal(sweepRes.llmFailed, 0);
  assert.equal(sweepRes.summarized, 2);

  // 3. Fallback on legacy server (404 on /api/worker/wiki-targets): skips slug mutated by summary in same sweep.
  const ingestedFallback: string[] = [];
  const fetchMock3 = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "tiktoken.pages.dev") return Response.json({ bpe_ranks: "", special_tokens: {}, pat_str: "." });
    if (url.origin === "http://127.0.0.1:18080") {
      if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "MiniCPM5-15B-A2.5B" }] });
      const body = (await req.json()) as { messages?: Array<{ content?: string }> };
      const sys = body.messages?.[0]?.content ?? "";
      return sse(sys.includes("中文用途短语") ? "轻量桌面播放器" : summaryJson);
    }
    if (url.pathname === "/api/worker/state") {
      return Response.json({
        existingSlugs: ["zoxide", "boxplayer"],
        existingRepos: ["https://github.com/ajeetdsouza/zoxide", "https://github.com/example/boxplayer"],
        tagPool: ["效率工具"],
        syncPackageTargets: [],
        missingReadmeTargets: [],
        summarizeTargets: [
          {
            id: 1,
            slug: "zoxide",
            name: "zoxide",
            summary: "smarter cd",
            platform: "Cross-platform",
            readme: "# zoxide\nA smarter cd command.",
            readmeUpdatedAt: "2026-01-01T00:00:00.000Z",
            tags: [],
          },
        ],
        wikiTargets: [
          { slug: "zoxide", revision: revOld, source: "stale zoxide" },
          { slug: "boxplayer", revision: revFresh, source: "boxplayer" },
        ],
        wikiEmbeddingTargets: [],
        releaseNotesTargets: [],
        metaTargets: [],
      });
    }
    if (url.pathname === "/api/worker/wiki-targets") {
      return new Response("Not Found", { status: 404 });
    }
    if (url.pathname === "/api/worker/ingest") {
      const body = (await req.json()) as { action: string; slug: string };
      if (body.action === "wiki") ingestedFallback.push(body.slug);
      return Response.json({ ok: true }, { status: 200 });
    }
    throw new Error(`unexpected fetch: ${req.url}`);
  });
  const fallbackRes = await runAiPipelineSweep(baseConfig, () => false);
  fetchMock3.mock.restore();
  assert.deepEqual(ingestedFallback, ["boxplayer"]);
  assert.equal(fallbackRes.llmFailed, 0);
});


test("worker transcodes locally, asks the server only for a signature, and PUTs straight to R2", async () => {
  const sharp = (await import("sharp")).default;
  const { createHash } = await import("node:crypto");
  const { uploadImageToWorkerMedia } = await import("../packages/worker-core/src/media-rehost.ts");
  const png = await sharp({ create: { width: 2000, height: 1200, channels: 3, background: "#336699" } }).png().toBuffer();

  const run = async (signResponse: () => Response) => {
    const calls: string[] = [];
    let signBody: Record<string, unknown> | undefined;
    let putBody: Uint8Array | undefined;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url === "https://site.example.test/api/worker/media/sign") {
        signBody = JSON.parse(String(init?.body));
        return signResponse();
      }
      if (url.startsWith("https://acct.r2.cloudflarestorage.com/")) {
        putBody = init?.body as Uint8Array;
        return new Response(null, { status: 200 });
      }
      if (url.startsWith("https://site.example.test/api/worker/media?kind=snapshot")) {
        return Response.json({ url: "https://media.example.test/legacy.webp" });
      }
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;
    const result = await uploadImageToWorkerMedia({
      siteUrl: "https://site.example.test", workerToken: "tok", kind: "snapshot", keyHint: "demo",
      buffer: png, contentType: "image/png", fetchImpl,
    });
    return { result, calls, signBody, putBody };
  };

  const signed = () => Response.json({
    uploadUrl: "https://acct.r2.cloudflarestorage.com/bucket/openpick/snapshots/demo.webp",
    headers: { "x-amz-date": "20261215T000000Z" },
    url: "https://media.example.test/openpick/snapshots/demo.webp",
    key: "openpick/snapshots/demo.webp",
  });

  const direct = await run(signed);
  assert.equal(direct.result, "https://media.example.test/openpick/snapshots/demo.webp");
  assert.deepEqual(direct.calls.map((u) => new URL(u).pathname.split("/")[1]), ["api", "bucket"]);
  assert.ok(direct.putBody);
  assert.equal(direct.signBody?.sha256, createHash("sha256").update(direct.putBody).digest("hex"));
  assert.equal(direct.signBody?.bytes, direct.putBody.byteLength);
  assert.equal(direct.signBody?.contentType, "image/webp");
  const meta = await sharp(direct.putBody).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 1280, 768]);

  // Older servers without /media/sign: original bytes go through the legacy server-side path.
  const legacy = await run(() => new Response(null, { status: 404 }));
  assert.equal(legacy.result, "https://media.example.test/legacy.webp");
  assert.equal(legacy.putBody, undefined);

  // Quota exhaustion is final: no legacy retry that would hit the same limit.
  const quota = await run(() => new Response("full", { status: 507 }));
  assert.equal(quota.result, null);
  assert.equal(quota.calls.length, 1);
});

test("fetchLatestGithubReleaseTag uses manual redirects, cancels bodies, and enforces a hard timeout", async () => {
  const { fetchLatestGithubReleaseTag } = await import("../packages/server-core/src/github.ts");

  let cancelledCount = 0;
  let redirectCalls = 0;
  const tag = await fetchLatestGithubReleaseTag(
    "https://github.com/old-org/demo",
    (async (input, init) => {
      redirectCalls++;
      assert.equal(init?.redirect, "manual");
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          cancelledCount++;
        },
      });
      const url = String(input);
      if (url.includes("/old-org/demo/releases/latest")) {
        return new Response(body, {
          status: 301,
          headers: { location: "https://github.com/new-org/demo/releases/latest" },
        });
      }
      return new Response(body, {
        status: 302,
        headers: { location: "/new-org/demo/releases/tag/v2.3.4" },
      });
    }) as typeof fetch,
  );
  assert.equal(tag, "v2.3.4");
  assert.equal(redirectCalls, 2);
  assert.equal(cancelledCount, 2);
  const nested = await fetchLatestGithubReleaseTag(
    "https://github.com/UniClipboard/UniClipboard",
    (async () => new Response(null, {
      status: 302,
      headers: { location: "/UniClipboard/UniClipboard/releases/tag/desktop/v2.5.2-build.1?ref=latest" },
    })) as typeof fetch,
  );
  assert.equal(nested, "desktop/v2.5.2-build.1");

  // Even when a runtime's fetch ignores AbortSignal, the hard timeout still unblocks the slot.
  let aborted = false;
  await assert.rejects(
    () =>
      fetchLatestGithubReleaseTag(
        "https://github.com/stalled/demo",
        ((_input, init) =>
          new Promise<Response>(() => {
            init?.signal?.addEventListener("abort", () => {
              aborted = true;
            });
          })) as typeof fetch,
        50,
      ),
    /GitHub 请求超时/,
  );
  assert.equal(aborted, true);
});

test("an overlong generated one-line summary does not discard an otherwise valid README result", async () => {
  const { parseLlmSummaryJson } = await import("@openpick/server-core/summarize");
  const input = { oneLineSummary: "", shortRole: "MIDI Tutor", tags: ["MIDI"], aiSummary: "Practice MIDI files." };

  // Localized README generation may produce a valid object with a sentence longer than 200 characters.
  const longEnglish = "Orfeo turns MIDI files into interactive piano lessons. ".repeat(5);
  const localized = parseLlmSummaryJson(JSON.stringify({ ...input, oneLineSummary: longEnglish }), "en");
  assert.equal(localized.oneLineSummary.length <= 200, true);
  assert.ok(localized.oneLineSummary.startsWith("Orfeo turns MIDI files"));
  assert.ok(localized.oneLineSummary.endsWith("…"));
  assert.deepEqual({ ...localized, oneLineSummary: "" }, input);
  const exactLimit = "x".repeat(200);
  assert.equal(parseLlmSummaryJson(JSON.stringify({ ...input, oneLineSummary: exactLimit }), "en").oneLineSummary, exactLimit);

  const longChinese = "琴".repeat(178) + "🎹弹奏";
  const zh = parseLlmSummaryJson(JSON.stringify({ ...input, oneLineSummary: longChinese }), "zh");
  assert.equal(zh.oneLineSummary, "琴".repeat(178) + "…");
  assert.throws(() => parseLlmSummaryJson(JSON.stringify({ ...input, oneLineSummary: 123 }), "en"));
  assert.throws(() => parseLlmSummaryJson(JSON.stringify({ ...input, oneLineSummary: longEnglish, aiSummary: "" }), "en"));
});

test("review regressions: >4 LLM tags truncated, HTTP 500 not retried 4x, and workerStatus pins sweepId across concurrent sweeps", async (t) => {
  const { parseLlmSummaryJson } = await import("@openpick/server-core/summarize");
  const { fetchSiteWithRetry, shouldPersistDiscoverRejection } = await import("../packages/worker-core/src/remote-http.ts");
  const { WorkerStateDb } = await import("@openpick/worker-core/state-db");
  const { workerStatus } = await import("@openpick/worker-core/status");

  // 1. Model emitting >4 tags (e.g. srcbox) truncates to 4 instead of throwing SummaryContentError.
  const manyTags = parseLlmSummaryJson(
    JSON.stringify({
      oneLineSummary: "开源代码管理工具",
      tags: ["开发工具", "代码管理", "效率工具", "终端命令行", "文本编辑", "文件管理"],
      aiSummary: "用于整理和管理本地与远程代码片段。",
    }),
    "zh",
  );
  assert.equal(manyTags.tags.length, 4);

  // 2. Deterministic HTTP 500 is NOT retried 4x by fetchSiteWithRetry, yet still does not blacklist discover candidates.
  let attempts = 0;
  const res = await fetchSiteWithRetry(
    "https://example.test/api/worker/ingest",
    { method: "POST" },
    {
      maxAttempts: 4,
      baseDelayMs: 1,
      fetchImpl: (async () => {
        attempts += 1;
        return new Response('{"error":"请求处理失败"}', { status: 500 });
      }) as typeof fetch,
    },
  );
  assert.equal(res.status, 500);
  assert.equal(attempts, 1);
  assert.equal(shouldPersistDiscoverRejection(new Error("HTTP 500")), false);

  // 3. workerStatus pins sweepId on running tasks so concurrent beginSweep/finishSweep never orphans sweep_id=0 running rows.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-status-pin-"));
  const dbPath = path.join(dir, "worker-state.sqlite");
  const prevDb = workerStatus.getStateDb();
  const stateDb = await WorkerStateDb.open(dbPath);
  t.after(() => {
    workerStatus.attachStateDb(prevDb);
    stateDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  workerStatus.attachStateDb(stateDb);
  // Start a maintenance task while idle (sweepId = 0), then start & finish an AI sweep, then finish the task.
  workerStatus.upsertQueueItem("packages", "autoclip-test", "running", "检测 v1.0.0");
  workerStatus.beginSweep({ preserveQueues: ["packages"] });
  workerStatus.upsertQueueItem("packages", "autoclip-test", "done", "v1.0.0 · 2 个包");
  workerStatus.finishSweep({ durationMs: 10, discovered: 0, packagesSynced: 1, readmesSynced: 0, summarized: 0, llmFailed: 0 }, 0);
  const stuck = stateDb.getRecentTasks(20).filter((r) => r.slug === "autoclip-test" && r.status === "running");
  assert.equal(stuck.length, 0);
});
