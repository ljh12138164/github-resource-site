import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  isAllowedBundledEnvKey,
  loadBundledEnvForBuild,
  parseDotEnvContent,
} from "../apps/worker-desktop/env-loader.mts";
import { applyBundledEnv, applyLocalWorkerEnv, getBundledEnvSummary } from "../apps/worker-desktop/src/main/env.ts";
import {
  DesktopSettingsStore,
  getDefaultDesktopSettings,
  sanitizeDesktopSettings,
} from "../apps/worker-desktop/src/main/settings.ts";
import {
  EmbeddedXunleiBrowserController,
  sanitizeChromeUserAgent,
  type BrowserWindowLike,
  type DebuggerLike,
} from "../apps/worker-desktop/src/main/xunlei-cdp-bridge.ts";
import { loadWorkerConfig } from "@openpick/worker-core/config";
import { WorkerController } from "@openpick/worker-core/runner";
import { WorkerStateDb } from "@openpick/worker-core/state-db";
import { workerStatus } from "@openpick/worker-core/status";
import { recoverXunleiLoginOnSameBrowser } from "@openpick/worker-core/xunlei-auto-login";
import { runXunleiBrowserSweep } from "@openpick/worker-core/xunlei-browser-sync";
import {
  XunleiCdpClient,
  type CdpEventListener,
  type CdpTransport,
  type XunleiBrowserAdapter,
} from "@openpick/worker-core/xunlei-cdp";
import { XunleiSyncController } from "@openpick/worker-core/xunlei-runner";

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

  assert.equal(isAllowedBundledEnvKey("SITE_URL"), true);
  assert.equal(isAllowedBundledEnvKey("XUNLEI_LOGIN_PASSWORD"), true);
  assert.equal(isAllowedBundledEnvKey("BAIDU_COOKIE"), true);
  assert.equal(isAllowedBundledEnvKey("ADMIN_TOKEN"), false);
  assert.equal(isAllowedBundledEnvKey("POSTGRES_PASSWORD"), false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-env-bundle-"));
  const appDir = path.join(tmpRoot, "apps", "worker-desktop");
  fs.mkdirSync(appDir, { recursive: true });
  try {
    // Missing .env gracefully returns empty bundle (CI-safe)
    const emptyBundle = loadBundledEnvForBuild(appDir);
    assert.equal(emptyBundle.meta.sourceFound, false);
    assert.deepEqual(emptyBundle.values, {});

    // Present root .env bundles allowlisted keys only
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
    const loaded = loadBundledEnvForBuild(appDir);
    assert.equal(loaded.meta.sourceFound, true);
    assert.equal(loaded.values.SITE_URL, "https://software.ljhboard.cn");
    assert.equal(loaded.values.WORKER_TOKEN, "super-secret-worker-token");
    assert.equal(loaded.values.XUNLEI_LOGIN_PHONE, "13800138000");
    assert.equal(loaded.values.XUNLEI_LOGIN_PASSWORD, "xunlei-secret-pass");
    assert.equal("ADMIN_TOKEN" in loaded.values, false);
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

test("worker-desktop applyBundledEnv preserves explicit overrides and summary masks all secrets", () => {
  const targetEnv: NodeJS.ProcessEnv = {
    SITE_URL: "https://override.example",
  };
  const applied = applyBundledEnv(
    {
      SITE_URL: "https://bundled.example",
      LLM_URL: "https://llm.example/v1",
      LLM_API_KEY: "sk-secret-key-9999",
      WORKER_TOKEN: "worker-secret-token-8888",
      XUNLEI_LOGIN_PHONE: "13812345678",
      XUNLEI_LOGIN_PASSWORD: "xunlei-secret-password",
      BAIDU_COOKIE: "BDUSS=secret-bduss-value",
      GITHUB_TOKEN: "ghp_secret123456",
    },
    targetEnv,
  );

  assert.equal(targetEnv.SITE_URL, "https://override.example");
  assert.equal(targetEnv.LLM_URL, "https://llm.example/v1");
  assert.equal(applied.includes("SITE_URL"), false);
  assert.equal(applied.includes("WORKER_TOKEN"), true);

  const summary = getBundledEnvSummary(targetEnv);
  const serialized = JSON.stringify(summary);
  assert.equal(summary.siteUrl, "https://override.example");
  assert.equal(summary.flags.workerToken, true);
  assert.equal(summary.flags.llmApiKey, true);
  assert.equal(summary.flags.githubToken, true);
  assert.equal(summary.flags.baiduCookie, true);
  assert.equal(summary.flags.xunleiLogin, true);
  assert.equal(summary.xunleiPhoneMasked, "138****5678");
  // Plaintext secrets MUST NEVER appear in renderer summary payload
  assert.equal(serialized.includes("sk-secret-key-9999"), false);
  assert.equal(serialized.includes("worker-secret-token-8888"), false);
  assert.equal(serialized.includes("xunlei-secret-password"), false);
  assert.equal(serialized.includes("secret-bduss-value"), false);
  assert.equal(serialized.includes("ghp_secret123456"), false);
});

test("DesktopSettingsStore clamps bounds, persists updates, and recovers from corrupt JSON", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-settings-test-"));
  try {
    const defaults = getDefaultDesktopSettings({});
    const sanitized = sanitizeDesktopSettings(
      { intervalMs: 100, xunleiIntervalMs: 999_999_999, discover: false },
      defaults,
    );
    assert.equal(sanitized.intervalMs, 5_000);
    assert.equal(sanitized.xunleiIntervalMs, 24 * 3600_000);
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
        baiduTargets: [],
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
    "--no-baidu",
    "--no-state-db",
  ]);
  // Even if caller passes a non-zero statusPort, WorkerController forces statusPort=0 (no extra port)
  await controller.start({ ...cfg, statusPort: 3810 }, { inProcessBaiduCheck: true });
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

test("XunleiSyncController stops cleanly with exit code 78 when SITE_URL is missing and exposes cdpPort", async () => {
  const xunlei = new XunleiSyncController();
  try {
    await xunlei.start({ siteUrl: "", workerToken: "", once: true });
    const st = xunlei.getState();
    assert.equal(st.running, false);
    assert.equal(st.phase, "failed");
    assert.equal(st.lastExitCode, 78);
    assert.equal(st.cdpPort, 9229);
    assert.match(st.lastError ?? "", /SITE_URL/);
  } finally {
    xunlei.dispose();
  }
});

test("tray PNG generator outputs valid 18x18 and 36x36 Retina RGBA PNG buffers", async () => {
  const { createTrayIconPngBuffer } = await import("../apps/worker-desktop/src/main/tray-icon.ts");
  for (const size of [18, 36]) {
    const png = createTrayIconPngBuffer(size);
    assert.deepEqual(
      [...png.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    );
    assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR");
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    assert.equal(png[25], 6); // RGBA
  }
});

test("shared WorkerStateDb keeps SQLite history readable after worker stops and records unique Xunlei sweeps", async (t) => {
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
        baiduTargets: [],
      });
    }
    if (url.pathname === "/api/software") {
      return Response.json({ items: [] });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  const worker = new WorkerController();
  const xunlei = new XunleiSyncController();
  t.after(() => {
    worker.dispose();
    xunlei.dispose();
  });

  const cfg = loadWorkerConfig([
    "--once",
    "--site-url",
    "https://worker.invalid",
    "--token",
    "test-token",
    "--no-discover",
    "--no-baidu",
    "--state-db",
    dbPath,
  ]);

  await worker.start(cfg, { inProcessBaiduCheck: true, sharedStateDb: sharedDb });
  for (let i = 0; i < 50 && worker.getState().running; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(worker.getState().running, false);

  // Even after worker stops, shared SQLite history MUST remain populated
  assert.ok(worker.getState().snapshot.history.recentSweeps.length >= 1);

  // Xunlei sweep uses the same shared SQLite DB with mode="xunlei" and unique sweep ID
  await xunlei.start({
    siteUrl: "https://worker.invalid",
    workerToken: "test-token",
    once: true,
    stateDb: sharedDb,
  });
  for (let i = 0; i < 50 && xunlei.getState().running; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(xunlei.getState().running, false);
  assert.equal(xunlei.getState().loggingIn, false);
  assert.equal(xunlei.getState().lastExitCode, 0);

  const sweeps = worker.getState().snapshot.history.recentSweeps;
  assert.ok(sweeps.some((s) => s.mode === "remote"));
  assert.ok(sweeps.some((s) => s.mode === "xunlei"));
});

test("XunleiCdpClient abstracts CDP domains, execution contexts, events, and errors over any CdpTransport", async () => {
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const listeners = new Set<CdpEventListener>();
  let closed = false;

  const transport: CdpTransport = {
    label: "mock:cdp",
    async sendCommand(method, params) {
      sent.push({ method, params });
      if (method === "Runtime.enable") {
        for (const fn of listeners) {
          fn("Runtime.executionContextCreated", {
            context: { id: 10, origin: "https://pan.xunlei.com", name: "", auxData: { isDefault: true } },
          });
          fn("Runtime.executionContextCreated", {
            context: { id: 11, origin: "https://pan.xunlei.com", name: "isolated", auxData: { isDefault: false } },
          });
          fn("Runtime.executionContextCreated", {
            context: { id: 12, origin: "https://xlgateway.xunlei.com", name: "", auxData: { isDefault: true } },
          });
        }
      }
      if (method === "Runtime.evaluate") {
        if (String(params?.expression).includes("THROW_TEST")) {
          return { exceptionDetails: { exception: { description: "Simulated eval failure" } } };
        }
        return { result: { value: { ok: true, contextId: params?.contextId ?? null } } };
      }
      return {};
    },
    onEvent(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      closed = true;
      listeners.clear();
    },
  };

  const client = new XunleiCdpClient(transport);
  const receivedEvents: string[] = [];
  client.onEvent((method) => receivedEvents.push(method));

  await client.enableDomains(["Page", "DOM", "Runtime", "Network"]);
  assert.deepEqual(
    sent.map((s) => s.method),
    ["Page.enable", "DOM.enable", "Runtime.enable", "Network.enable"],
  );
  assert.deepEqual(client.getDefaultContextIds(), [10, 12]);

  for (const fn of listeners) {
    fn("Runtime.executionContextDestroyed", { executionContextId: 10 });
    fn("Network.loadingFinished", { requestId: "req-1" });
  }
  assert.deepEqual(client.getDefaultContextIds(), [12]);
  assert.ok(receivedEvents.includes("Network.loadingFinished"));

  const evalRes = await client.eval<{ ok: boolean; contextId: number | null }>("1 + 1", 12);
  assert.deepEqual(evalRes, { ok: true, contextId: 12 });

  await assert.rejects(() => client.eval("THROW_TEST"), /Simulated eval failure/);

  client.close();
  assert.equal(closed, true);
  await assert.rejects(() => client.call("Runtime.enable"), /CDP 客户端已关闭/);
});

test("EmbeddedXunleiBrowserController reuses one persistent window, hides on close, and cleanly attaches/detaches debugger", async () => {
  let createCount = 0;
  let visible = false;
  let minimized = false;
  let destroyed = false;
  let attached = false;
  let attachCount = 0;
  let detachCount = 0;
  let currentUrl = "about:blank";
  const closeHandlers: Array<(event: { preventDefault(): void }) => void> = [];
  const closedHandlers: Array<() => void> = [];
  const msgHandlers = new Set<(event: unknown, method: string, params: Record<string, unknown>) => void>();
  const detachHandlers = new Set<(event: unknown, reason: string) => void>();
  const commands: string[] = [];

  const mockDebugger: DebuggerLike = {
    attach(version) {
      assert.equal(version, "1.3");
      if (attached) throw new Error("Already attached");
      attached = true;
      attachCount++;
    },
    detach() {
      attached = false;
      detachCount++;
    },
    isAttached() {
      return attached;
    },
    async sendCommand(method) {
      commands.push(method);
      return { ok: true };
    },
    on(event: string, listener: unknown) {
      if (event === "message") msgHandlers.add(listener as never);
      if (event === "detach") detachHandlers.add(listener as never);
    },
    removeListener(event: string, listener: unknown) {
      if (event === "message") msgHandlers.delete(listener as never);
      if (event === "detach") detachHandlers.delete(listener as never);
    },
  };

  const mockWin: BrowserWindowLike = {
    webContents: {
      debugger: mockDebugger,
      getURL: () => currentUrl,
      isLoading: () => false,
      once: (_ev, cb) => cb(),
      removeListener: () => {},
    },
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    restore: () => {
      minimized = false;
    },
    show: () => {
      visible = true;
    },
    focus: () => {},
    hide: () => {
      visible = false;
    },
    destroy: () => {
      destroyed = true;
      for (const h of closedHandlers) h();
    },
    async loadURL(url) {
      currentUrl = url;
    },
    on(event: string, listener: unknown) {
      if (event === "close") closeHandlers.push(listener as never);
      if (event === "closed") closedHandlers.push(listener as never);
    },
  };

  const controller = new EmbeddedXunleiBrowserController({
    sessionLocation: "/tmp/openpick-test/Partitions/xunlei-pan",
    createWindow: () => {
      createCount++;
      return mockWin;
    },
  });

  assert.equal(
    sanitizeChromeUserAgent(
      "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 OpenPickWorker/1.0.0 Chrome/136.0.0.0 Electron/45.4.1 Safari/537.36",
    ),
    "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36",
  );

  // 1. Background connect creates hidden window and attaches debugger('1.3')
  const s1 = await controller.connectPage();
  assert.equal(createCount, 1);
  assert.equal(visible, false);
  assert.equal(attached, true);
  assert.equal(attachCount, 1);
  assert.equal(currentUrl, "https://pan.xunlei.com/");

  const seenMethods: string[] = [];
  s1.transport.onEvent((m) => seenMethods.push(m));
  for (const h of msgHandlers) h({}, "Network.responseReceived", { requestId: "r1" });
  assert.deepEqual(seenMethods, ["Network.responseReceived"]);

  await s1.transport.sendCommand("Runtime.enable");
  assert.deepEqual(commands, ["Runtime.enable"]);

  // 2. Showing window reuses the exact same window (never creates a second BrowserWindow)
  const shown = await controller.showWindow();
  assert.equal(shown.alreadyRunning, true);
  assert.equal(createCount, 1);
  assert.equal(visible, true);

  // 3. Clicking close button hides window instead of destroying it
  let prevented = false;
  for (const h of closeHandlers) {
    h({
      preventDefault() {
        prevented = true;
      },
    });
  }
  assert.equal(prevented, true);
  assert.equal(visible, false);
  assert.equal(destroyed, false);

  // 4. Closing transport + calling release() is idempotent and detaches debugger when refcount hits 0
  s1.transport.close();
  await s1.release?.();
  assert.equal(controller.getActiveTransportCount(), 0);
  assert.equal(attached, false);
  assert.equal(detachCount, 1);
  assert.equal(destroyed, false);

  // 5. Reconnecting re-attaches cleanly to the exact same window
  const s2 = await controller.connectPage();
  assert.equal(createCount, 1);
  assert.equal(attached, true);
  assert.equal(attachCount, 2);
  await s2.release?.();
  assert.equal(attached, false);

  // 6. Disposing on app quit destroys window cleanly
  controller.dispose();
  assert.equal(destroyed, true);
});

test("recoverXunleiLoginOnSameBrowser and XunleiSyncController unify auto-login & challenge pop-up on embedded adapter", async () => {
  let phase: "need_login" | "challenge" | "logged_in" = "need_login";
  let bringToFrontCalls = 0;
  let showWindowCalls = 0;
  let connectCalls = 0;
  let releaseCalls = 0;

  const adapter: XunleiBrowserAdapter = {
    mode: "electron-embedded",
    sessionLocation: "/tmp/openpick-test/Partitions/xunlei-pan",
    async showWindow() {
      showWindowCalls++;
      return { alreadyRunning: true, label: "electron:persist:xunlei-pan" };
    },
    async bringToFront() {
      bringToFrontCalls++;
    },
    async connectPage() {
      connectCalls++;
      const transport: CdpTransport = {
        label: "electron:persist:xunlei-pan",
        async sendCommand(method, params) {
          if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            if (expr.includes("challengeReason")) {
              if (phase === "need_login") {
                return {
                  result: {
                    value: {
                      href: "https://pan.xunlei.com/login",
                      loggedIn: false,
                      hasChallenge: false,
                      challengeReason: "",
                    },
                  },
                };
              }
              if (phase === "challenge") {
                // On next poll, simulate user finishing captcha manually
                phase = "logged_in";
                return {
                  result: {
                    value: {
                      href: "https://pan.xunlei.com/login",
                      loggedIn: false,
                      hasChallenge: true,
                      challengeReason: "滑块",
                    },
                  },
                };
              }
              return {
                result: {
                  value: {
                    href: "https://pan.xunlei.com/",
                    loggedIn: true,
                    hasChallenge: false,
                    challengeReason: "",
                  },
                },
              };
            }
            if (expr.includes("setNativeValue")) {
              phase = "challenge";
              return { result: { value: { submitted: true, detail: "已提交登录" } } };
            }
            return { result: { value: "" } };
          }
          return {};
        },
        onEvent() {
          return () => {};
        },
        close() {},
      };
      return {
        transport,
        label: "electron:persist:xunlei-pan",
        bringToFront: () => adapter.bringToFront(),
        release() {
          releaseCalls++;
        },
      };
    },
  };

  const challenges: string[] = [];
  await recoverXunleiLoginOnSameBrowser({
    browserAdapter: adapter,
    timeoutMs: 5_000,
    phone: "13800138000",
    password: "secret-password",
    pollIntervalMs: 10,
    submitRetryDelayMs: 10,
    isStopping: () => false,
    onLog: () => {},
    onChallenge: (reason) => challenges.push(reason),
  });

  // Auto-filled silently, then brought embedded window to front ONLY when captcha appeared
  assert.equal(connectCalls, 1);
  assert.equal(releaseCalls, 1);
  assert.equal(bringToFrontCalls, 1);
  assert.deepEqual(challenges, ["滑块"]);

  // XunleiSyncController in embedded mode exposes browserMode="electron-embedded" and cdpPort=0
  const xunlei = new XunleiSyncController({ browserAdapter: adapter });
  try {
    const initial = xunlei.getState();
    assert.equal(initial.browserMode, "electron-embedded");
    assert.equal(initial.cdpPort, 0);
    assert.equal(initial.profileDir, "/tmp/openpick-test/Partitions/xunlei-pan");

    const winRes = await xunlei.openLoginWindow();
    assert.equal(showWindowCalls, 1);
    assert.equal(winRes.cdpHttpBase, "electron:persist:xunlei-pan");

    // Already logged in -> triggerAutoLogin succeeds via embedded adapter without external Chrome
    await xunlei.triggerAutoLogin();
    assert.equal(xunlei.getState().authState, "logged_in");
    assert.equal(connectCalls, 2);
    assert.equal(releaseCalls, 2);
  } finally {
    xunlei.dispose();
  }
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

test("runXunleiBrowserSweep finds a stale folder after reload and uploads through the same embedded browser", async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const pkgContent = Buffer.from("openpick-xunlei-test-binary");
  const { createHash } = await import("node:crypto");
  const pkgSha = createHash("sha256").update(pkgContent).digest("hex");
  let publishedXunleiUrl = "";

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    if (url.pathname === "/api/software/demo-app") {
      return Response.json({
        item: {
          slug: "demo-app",
          name: "Demo App",
          version: "1.0.0",
          xunleiUrl: publishedXunleiUrl || null,
        },
        packages: [
          {
            version: "1.0.0",
            fileName: "Demo-1.0.0-arm64.dmg",
            os: "macOS",
            arch: "arm64",
            officialUrl: "https://github.com/openpick/demo-app/releases/download/v1.0.0/Demo-1.0.0-arm64.dmg",
            sha256: pkgSha,
            xunleiUrl: publishedXunleiUrl || null,
          },
        ],
      });
    }
    if (url.href === "https://github.com/openpick/demo-app/releases/download/v1.0.0/Demo-1.0.0-arm64.dmg") {
      return new Response(pkgContent, { status: 200 });
    }
    if (url.pathname === "/api/worker/ingest" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { xunleiUrl: string };
      publishedXunleiUrl = body.xunleiUrl;
      return Response.json({ ok: true });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  let loggedIn = false;
  let uploadedFiles: string[] = [];
  let connectCount = 0;
  let releaseCount = 0;
  let folderSubmissions = 0;
  let parentReloads = 0;

  const adapter: XunleiBrowserAdapter = {
    mode: "electron-embedded",
    sessionLocation: "/tmp/openpick-test/Partitions/xunlei-pan",
    async showWindow() {
      return { alreadyRunning: true, label: "electron:persist:xunlei-pan" };
    },
    async bringToFront() {},
    async connectPage() {
      connectCount++;
      const listeners = new Set<CdpEventListener>();
      const transport: CdpTransport = {
        label: "electron:persist:xunlei-pan",
        async sendCommand(method, params) {
          if (method === "Page.reload") {
            parentReloads++;
            return {};
          }
          if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
          if (method === "DOM.querySelector") return { nodeId: 2 };
          if (method === "DOM.setFileInputFiles") {
            uploadedFiles = (params?.files as string[]) ?? [];
            return {};
          }
          if (method === "Network.getResponseBody") {
            return {
              body: JSON.stringify({
                share_url: "https://pan.xunlei.com/s/V1234567890",
                pass_code: "ab12",
              }),
              base64Encoded: false,
            };
          }
          if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            if (expr === "performance.timeOrigin") return { result: { value: 100 } };
            if (expr === "performance.timeOrigin !== 100") return { result: { value: parentReloads === 1 } };
            if (expr.includes('getAttribute("title") === "demo-app"') && expr.includes(".some(")) {
              return { result: { value: parentReloads > 0 } };
            }
            if (expr.includes("const scrollable") || expr.includes("return { scrollable:")) {
              return { result: { value: { scrollable: false } } };
            }
            if (expr.includes("yes.click()") && expr.includes('setter.call(input, "demo-app")')) {
              folderSubmissions++;
              return { result: { value: undefined } };
            }
            if (expr.includes("el.closest")) {
              return { result: { value: folderSubmissions > 0 ? "同名目录已存在" : "" } };
            }
            // Auth state check in xunlei-auto-login.ts
            if (expr.includes("challengeReason")) {
              if (!loggedIn) {
                loggedIn = true;
                return {
                  result: {
                    value: {
                      href: "https://pan.xunlei.com/",
                      loggedIn: true,
                      hasChallenge: false,
                      challengeReason: "",
                    },
                  },
                };
              }
              return {
                result: {
                  value: {
                    href: "https://pan.xunlei.com/",
                    loggedIn: true,
                    hasChallenge: false,
                    challengeReason: "",
                  },
                },
              };
            }
            if (expr === "location.href") {
              return { result: { value: "https://pan.xunlei.com/" } };
            }
            if (expr.includes("hasLoginDialogOrText")) {
              return {
                result: {
                  value: {
                    ready: loggedIn,
                    hasLoginDialogOrText: !loggedIn,
                    hasCaptcha: false,
                  },
                },
              };
            }
            if (expr.includes("hasUploadInput")) {
              return {
                result: {
                  value: {
                    href: "https://pan.xunlei.com/",
                    hasUploadInput: loggedIn,
                    hasFileMenu: loggedIn,
                    hasLoginDialog: !loggedIn,
                    hasCaptchaDialog: false,
                    hasLoginText: !loggedIn,
                    hasCaptchaText: false,
                  },
                },
              };
            }
            if (expr.includes('location.pathname === "/"')) {
              return { result: { value: true } };
            }
            if (expr.includes('map((a) => a.getAttribute("title")')) {
              return { result: { value: [] } };
            }
            if (expr.includes("readyNames")) {
              return { result: { value: uploadedFiles.length > 0 } };
            }
            if (expr.includes("dialog-web-create-share__button-box")) {
              // Emit Network events for POST /drive/v1/share
              setTimeout(() => {
                for (const fn of listeners) {
                  fn("Network.requestWillBeSent", {
                    requestId: "share-req-1",
                    request: { method: "POST", url: "https://api-pan.xunlei.com/drive/v1/share" },
                  });
                  fn("Network.responseReceived", {
                    requestId: "share-req-1",
                    response: { status: 200 },
                  });
                  fn("Network.loadingFinished", { requestId: "share-req-1" });
                }
              }, 10);
              return { result: { value: undefined } };
            }
            return { result: { value: true } };
          }
          return {};
        },
        onEvent(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        close() {
          listeners.clear();
        },
      };
      return {
        transport,
        label: "electron:persist:xunlei-pan",
        bringToFront: () => adapter.bringToFront(),
        release() {
          releaseCount++;
        },
      };
    },
  };

  const result = await runXunleiBrowserSweep(
    ["demo-app", "--publish"],
    {
      login: false,
      publish: true,
      keepFiles: false,
      daemon: false,
      all: false,
      intervalMs: 60_000,
    },
    "https://worker.invalid",
    "test-token",
    "/unused-chrome-profile",
    () => false,
    undefined,
    {
      browserAdapter: adapter,
      useInProcessAutoLogin: true,
      onLog: () => {},
    },
  );

  assert.equal(result.completed, 1);
  assert.equal(folderSubmissions, 1);
  assert.equal(parentReloads, 1);
  assert.equal(uploadedFiles.length, 1);
  assert.ok(uploadedFiles[0]?.endsWith("Demo-1.0.0-arm64.dmg"));
  assert.equal(publishedXunleiUrl, "https://pan.xunlei.com/s/V1234567890?pwd=ab12");
  // Initial connect -> auth recovery connect -> post-recovery reconnect (all on the same adapter!)
  assert.equal(connectCount, 3);
  assert.equal(releaseCount, 3);
});

test("worker software CRUD schemas validate partial updates cleanly and enforce WORKER_TOKEN on HTTP routes", async () => {
  const { workerSoftwareListQuery, workerSoftwarePatchInput } = await import("@openpick/shared/worker");
  const { app } = await import("../apps/web/server/app.ts");

  assert.deepEqual(workerSoftwarePatchInput.parse({ published: false }), { published: false });
  assert.equal(workerSoftwarePatchInput.safeParse({}).success, false);
  assert.equal(workerSoftwarePatchInput.safeParse({ unknownField: 1 }).success, false);
  assert.equal(workerSoftwarePatchInput.safeParse({ xunleiUrl: "https://evil.example/s/123" }).success, false);
  assert.deepEqual(workerSoftwareListQuery.parse({ q: "local", mirror: "missing_xunlei" }), {
    q: "local",
    published: "all",
    mirror: "missing_xunlei",
    hasMirrorPackages: "all",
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
        stats: { total: 0, published: 0, draft: 0, missingBaidu: 0, missingXunlei: 0 },
        tagPool: ["系统工具"],
      });
    }
    if (init?.method === "DELETE") {
      return Response.json({ ok: true, id: 7, slug: "demo" });
    }
    return Response.json({ item: { id: 7, slug: "demo", name: "Demo" } }, { status: init?.method === "POST" ? 201 : 200 });
  }) as typeof fetch;

  const cfg = { siteUrl: "https://software.example.com/", workerToken: "tok-123", fetchImpl: mockFetch };
  await listCatalogSoftware({ q: "demo", published: "true", mirror: "missing_xunlei" }, cfg);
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
  assert.match(calls[0]?.url ?? "", /mirror=missing_xunlei/);
  assert.equal(calls[1]?.method, "POST");
  assert.equal(calls[2]?.method, "PATCH");
  assert.equal(calls[2]?.body, JSON.stringify({ published: false }));
  assert.equal(calls[3]?.method, "DELETE");

  await assert.rejects(
    () => deleteCatalogSoftware(404, cfg),
    /尚未部署最新的 \/api\/worker\/software 管理接口/,
  );

  // When rehostMedia is enabled (Electron IPC path), snapshot & owner avatar are uploaded via /api/worker/media before saving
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

test("EmbeddedXunleiBrowserController auto-reattaches debugger and re-enables domains after unexpected detach", async () => {
  let attached = false;
  let attachCalls = 0;
  const commands: string[] = [];
  const detachListeners = new Set<(event: unknown, reason: string) => void>();
  const messageListeners = new Set<(event: unknown, method: string, params: Record<string, unknown>) => void>();

  const fakeWin: BrowserWindowLike = {
    webContents: {
      debugger: {
        attach() {
          attached = true;
          attachCalls++;
        },
        detach() {
          attached = false;
        },
        isAttached() {
          return attached;
        },
        async sendCommand(method: string) {
          commands.push(method);
          return { result: { value: "ok" } };
        },
        on(event: string, listener: (...args: never[]) => void) {
          if (event === "detach") detachListeners.add(listener as never);
          if (event === "message") messageListeners.add(listener as never);
        },
        removeListener(event: string, listener: (...args: never[]) => void) {
          if (event === "detach") detachListeners.delete(listener as never);
          if (event === "message") messageListeners.delete(listener as never);
        },
      },
      getURL: () => "https://pan.xunlei.com/",
      isLoading: () => false,
      once() {},
      removeListener() {},
    },
    isDestroyed: () => false,
    isMinimized: () => false,
    restore() {},
    show() {},
    focus() {},
    hide() {},
    destroy() {},
    async loadURL() {},
    on() {},
  };

  const ctrl = new EmbeddedXunleiBrowserController({
    sessionLocation: "/tmp/test-xunlei-reattach",
    createWindow: () => fakeWin,
  });

  const session = await ctrl.connectPage();
  const seenEvents: string[] = [];
  session.transport.onEvent((method) => seenEvents.push(method));
  await session.transport.sendCommand("Runtime.enable");
  await session.transport.sendCommand("Network.enable");
  assert.equal(attachCalls, 1);

  // Simulate unexpected debugger detach (e.g. renderer reload / wake from sleep)
  attached = false;
  for (const fn of detachListeners) fn({}, "target_closed");

  // Next sendCommand should seamlessly re-attach and re-enable tracked domains
  await session.transport.sendCommand("Runtime.evaluate", { expression: "1+1" });
  assert.equal(attachCalls, 2);
  assert.deepEqual(commands, [
    "Runtime.enable",
    "Network.enable",
    "Runtime.enable",
    "Network.enable",
    "Runtime.evaluate",
  ]);

  // Event listeners remain intact after transient detach
  for (const fn of messageListeners) fn({}, "Network.loadingFinished", { requestId: "1" });
  assert.deepEqual(seenEvents, ["Network.loadingFinished"]);

  await session.release?.();
  ctrl.dispose();
});

test("runXunleiBrowserSweep skips failed single item in daemon mode, cools it down, and continues remaining slugs", async (t) => {
  const { clearXunleiSlugCooldown, getXunleiSlugCooldown } = await import(
    "@openpick/worker-core/xunlei-browser-sync"
  );
  const origFetch = globalThis.fetch;
  clearXunleiSlugCooldown();
  t.after(() => {
    globalThis.fetch = origFetch;
    clearXunleiSlugCooldown();
  });

  const pkgContent = Buffer.from("openpick-daemon-resilience-test");
  const { createHash } = await import("node:crypto");
  const pkgSha = createHash("sha256").update(pkgContent).digest("hex");
  const published = new Map<string, string>();
  let workerSoftwareEndpointUsed = false;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    if (url.pathname === "/api/worker/software") {
      workerSoftwareEndpointUsed = true;
      return Response.json({
        items: [{ slug: "bad-app" }, { slug: "good-app" }],
      });
    }
    if (url.pathname === "/api/software/bad-app" || url.pathname === "/api/software/good-app") {
      const slug = url.pathname.split("/").pop()!;
      const xunleiUrl = published.get(slug) ?? null;
      return Response.json({
        item: { slug, name: slug, version: "1.0.0", xunleiUrl },
        packages: [
          {
            version: "1.0.0",
            fileName: `${slug}-1.0.0.dmg`,
            os: "macOS",
            arch: "arm64",
            officialUrl: `https://github.com/openpick/${slug}/releases/download/v1.0.0/${slug}-1.0.0.dmg`,
            sha256: pkgSha,
            xunleiUrl,
          },
        ],
      });
    }
    if (url.hostname === "github.com") {
      return new Response(pkgContent, { status: 200 });
    }
    if (url.pathname === "/api/worker/ingest" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { slug: string; xunleiUrl: string };
      published.set(body.slug, body.xunleiUrl);
      return Response.json({ ok: true });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  let uploadedFiles: string[] = [];
  let submittedBadFolder = false;
  const adapter: XunleiBrowserAdapter = {
    mode: "electron-embedded",
    sessionLocation: "/tmp/openpick-test/Partitions/xunlei-pan",
    async showWindow() {
      return { alreadyRunning: true, label: "electron:persist:xunlei-pan" };
    },
    async bringToFront() {},
    async connectPage() {
      const listeners = new Set<CdpEventListener>();
      const transport: CdpTransport = {
        label: "electron:persist:xunlei-pan",
        async sendCommand(method, params) {
          if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
          if (method === "DOM.querySelector") return { nodeId: 2 };
          if (method === "DOM.setFileInputFiles") {
            uploadedFiles = (params?.files as string[]) ?? [];
            return {};
          }
          if (method === "Network.getResponseBody") {
            return {
              body: JSON.stringify({
                share_url: "https://pan.xunlei.com/s/V9999999999",
                pass_code: "cd34",
              }),
              base64Encoded: false,
            };
          }
          if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            if (expr === "location.href") return { result: { value: "https://pan.xunlei.com/" } };
            if (expr.includes("hasLoginDialogOrText")) {
              return { result: { value: { ready: true, hasLoginDialogOrText: false, hasCaptcha: false } } };
            }
            if (expr.includes("hasUploadInput")) {
              return {
                result: {
                  value: {
                    href: "https://pan.xunlei.com/",
                    hasUploadInput: true,
                    hasFileMenu: true,
                    hasLoginDialog: false,
                    hasCaptchaDialog: false,
                    hasLoginText: false,
                    hasCaptchaText: false,
                  },
                },
              };
            }
            if (expr.includes('location.pathname === "/"')) return { result: { value: true } };
            if (expr.includes("isLoading")) return { result: { value: { isLoading: false } } };
            if (expr.includes("scrollable")) return { result: { value: { scrollable: false } } };
            // Simulate Xunlei rejecting folder creation for "bad-app" via visible toast
            if (expr.includes('"bad-app"') && expr.includes("li.normal-item a[title]")) {
              return { result: { value: false } };
            }
            if (expr.includes('setter.call(input, "bad-app")')) {
              submittedBadFolder = true;
              return { result: { value: undefined } };
            }
            if (expr.includes("td-message") && expr.includes("敏感")) {
              return { result: { value: submittedBadFolder ? "文件名包含敏感字符，创建失败" : "" } };
            }
            if (expr.includes('map((a) => a.getAttribute("title")')) return { result: { value: [] } };
            if (expr.includes("readyNames")) return { result: { value: uploadedFiles.length > 0 } };
            if (expr.includes("dialog-web-create-share__button-box")) {
              setTimeout(() => {
                for (const fn of listeners) {
                  fn("Network.requestWillBeSent", {
                    requestId: "share-req-2",
                    request: { method: "POST", url: "https://api-pan.xunlei.com/drive/v1/share" },
                  });
                  fn("Network.responseReceived", { requestId: "share-req-2", response: { status: 200 } });
                  fn("Network.loadingFinished", { requestId: "share-req-2" });
                }
              }, 10);
              return { result: { value: undefined } };
            }
            return { result: { value: true } };
          }
          return {};
        },
        onEvent(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        close() {
          listeners.clear();
        },
      };
      return { transport, label: "electron:persist:xunlei-pan" };
    },
  };

  const statuses: Array<{ slug: string; status: string; detail?: string }> = [];
  const res = await runXunleiBrowserSweep(
    ["--all", "--publish", "--daemon"],
    {
      login: false,
      publish: true,
      keepFiles: false,
      daemon: true,
      all: true,
      intervalMs: 60_000,
    },
    "https://worker.invalid",
    "test-token",
    "/unused",
    () => false,
    undefined,
    {
      browserAdapter: adapter,
      useInProcessAutoLogin: true,
      onLog: () => {},
      onItemStatus: (slug, status, detail) => statuses.push({ slug, status, detail }),
    },
  );

  // Sweep MUST NOT crash on bad-app: it fails bad-app, puts it in cooldown, and finishes good-app!
  assert.equal(workerSoftwareEndpointUsed, true);
  assert.equal(res.completed, 1);
  assert.equal(published.get("good-app"), "https://pan.xunlei.com/s/V9999999999?pwd=cd34");
  assert.ok(getXunleiSlugCooldown("bad-app") !== null);
  assert.equal(getXunleiSlugCooldown("good-app"), null);
  assert.ok(statuses.some((s) => s.slug === "bad-app" && s.status === "failed" && /敏感字符/.test(s.detail ?? "")));
  assert.ok(statuses.some((s) => s.slug === "good-app" && s.status === "done"));

  // Second daemon sweep skips bad-app immediately via cooldown without retrying it
  const secondStatuses: Array<{ slug: string; status: string; detail?: string }> = [];
  const res2 = await runXunleiBrowserSweep(
    ["--all", "--publish", "--daemon"],
    {
      login: false,
      publish: true,
      keepFiles: false,
      daemon: true,
      all: true,
      intervalMs: 60_000,
    },
    "https://worker.invalid",
    "test-token",
    "/unused",
    () => false,
    undefined,
    {
      browserAdapter: adapter,
      useInProcessAutoLogin: true,
      onLog: () => {},
      onItemStatus: (slug, status, detail) => secondStatuses.push({ slug, status, detail }),
    },
  );
  assert.ok(secondStatuses.some((s) => s.slug === "bad-app" && s.status === "skipped" && /冷却/.test(s.detail ?? "")));
  assert.equal(res2.completed, 1);
});

test("matchesUploadedFileName recognizes Xunlei collision-renamed (N) files and avoids duplicate re-uploads", async (t) => {
  const { matchesUploadedFileName } = await import("@openpick/worker-core/xunlei-browser-sync");
  assert.equal(matchesUploadedFileName("yt-dlp_macos.zip", "yt-dlp_macos.zip"), true);
  assert.equal(matchesUploadedFileName("yt-dlp_macos(1).zip", "yt-dlp_macos.zip"), true);
  assert.equal(matchesUploadedFileName("yt-dlp_macos(7).zip", "yt-dlp_macos.zip"), true);
  assert.equal(matchesUploadedFileName("yt-dlp_macos(abc).zip", "yt-dlp_macos.zip"), false);
  assert.equal(matchesUploadedFileName("yt-dlp_macos_x64.zip", "yt-dlp_macos.zip"), false);
  assert.equal(matchesUploadedFileName("README(2)", "README"), true);

  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  const pkgContent = Buffer.from("existing-renamed-pkg");
  const { createHash } = await import("node:crypto");
  const pkgSha = createHash("sha256").update(pkgContent).digest("hex");
  let setFileCalls = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    if (url.pathname === "/api/software/yt-dlp") {
      return Response.json({
        item: { slug: "yt-dlp", name: "yt-dlp", version: "2026.11.23", xunleiUrl: "https://pan.xunlei.com/s/V11111?pwd=xy12" },
        packages: [
          {
            version: "2026.11.23",
            fileName: "yt-dlp_macos.zip",
            os: "macOS",
            arch: "",
            officialUrl: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp_macos.zip",
            sha256: pkgSha,
            xunleiUrl: "https://pan.xunlei.com/s/V11111?pwd=xy12",
          },
        ],
      });
    }
    if (url.hostname === "github.com") return new Response(pkgContent, { status: 200 });
    if (url.pathname === "/api/worker/ingest" && init?.method === "POST") return Response.json({ ok: true });
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  const adapter: XunleiBrowserAdapter = {
    mode: "electron-embedded",
    sessionLocation: "/tmp/test-xunlei-dedup",
    async showWindow() {
      return { alreadyRunning: true, label: "electron:persist:xunlei-pan" };
    },
    async bringToFront() {},
    async connectPage() {
      const listeners = new Set<CdpEventListener>();
      const transport: CdpTransport = {
        label: "electron:persist:xunlei-pan",
        async sendCommand(method, params) {
          if (method === "DOM.setFileInputFiles") {
            setFileCalls++;
            return {};
          }
          if (method === "Network.getResponseBody") {
            return {
              body: JSON.stringify({ share_url: "https://pan.xunlei.com/s/V11111", pass_code: "xy12" }),
              base64Encoded: false,
            };
          }
          if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            if (expr === "location.href") return { result: { value: "https://pan.xunlei.com/" } };
            if (expr.includes("hasLoginDialogOrText")) {
              return { result: { value: { ready: true, hasLoginDialogOrText: false, hasCaptcha: false } } };
            }
            if (expr.includes("hasUploadInput")) {
              return {
                result: {
                  value: {
                    href: "https://pan.xunlei.com/",
                    hasUploadInput: true,
                    hasFileMenu: true,
                    hasLoginDialog: false,
                    hasCaptchaDialog: false,
                    hasLoginText: false,
                    hasCaptchaText: false,
                  },
                },
              };
            }
            if (expr.includes('location.pathname === "/"')) return { result: { value: true } };
            if (expr.includes("isLoading")) return { result: { value: { isLoading: false } } };
            // Folder ALREADY contains collision-renamed yt-dlp_macos(7).zip
            if (expr.includes('map((a) => a.getAttribute("title")')) {
              return { result: { value: ["yt-dlp_macos(7).zip"] } };
            }
            if (expr.includes("dialog-web-create-share__button-box")) {
              setTimeout(() => {
                for (const fn of listeners) {
                  fn("Network.requestWillBeSent", {
                    requestId: "share-req-3",
                    request: { method: "POST", url: "https://api-pan.xunlei.com/drive/v1/share" },
                  });
                  fn("Network.responseReceived", { requestId: "share-req-3", response: { status: 200 } });
                  fn("Network.loadingFinished", { requestId: "share-req-3" });
                }
              }, 10);
              return { result: { value: undefined } };
            }
            return { result: { value: true } };
          }
          return {};
        },
        onEvent(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        close() {
          listeners.clear();
        },
      };
      return { transport, label: "electron:persist:xunlei-pan" };
    },
  };

  const result = await runXunleiBrowserSweep(
    ["yt-dlp", "--publish"],
    { login: false, publish: true, keepFiles: false, daemon: false, all: false, intervalMs: 60_000 },
    "https://worker.invalid",
    "test-token",
    "/unused",
    () => false,
    undefined,
    { browserAdapter: adapter, useInProcessAutoLogin: true, onLog: () => {} },
  );

  assert.equal(result.completed, 1);
  assert.equal(setFileCalls, 0);
});

test("downloadAndHashPackage cleans up partial file on mid-stream abort without ERR_STREAM_DESTROYED", async (t) => {
  const { downloadAndHashPackage } = await import("@openpick/worker-core/baidu");
  const origFetch = globalThis.fetch;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-dl-stream-test-"));
  const uncaught: unknown[] = [];
  const onUncaught = (err: unknown) => uncaught.push(err);
  process.on("uncaughtException", onUncaught);

  t.after(() => {
    globalThis.fetch = origFetch;
    process.off("uncaughtException", onUncaught);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Simulate a GitHub download stream that emits one chunk then errors mid-download
  globalThis.fetch = (async () => {
    let chunkIndex = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunkIndex === 0) {
          chunkIndex++;
          controller.enqueue(new Uint8Array(64 * 1024).fill(0x41));
        } else {
          controller.error(new Error("simulated network reset"));
        }
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "application/octet-stream" } });
  }) as typeof fetch;

  const dest = path.join(tmpDir, "partial.dmg");
  await assert.rejects(
    () =>
      downloadAndHashPackage(
        "https://github.com/openpick/demo/releases/download/v1.0.0/partial.dmg",
        "",
        dest,
      ),
    /simulated network reset/,
  );

  // Give libuv / fs callbacks a tick to verify zero late ERR_STREAM_DESTROYED emissions
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(uncaught, []);
});

test("downloadAndHashPackage uses gh-proxy.com by default and falls back to direct GitHub on proxy error or SHA mismatch", async (t) => {
  const {
    buildProxiedReleaseUrl,
    downloadAndHashPackage,
    resolveGithubDownloadProxy,
  } = await import("@openpick/worker-core/baidu");
  const { createHash } = await import("node:crypto");

  assert.equal(resolveGithubDownloadProxy({}), "https://gh-proxy.com/");
  assert.equal(resolveGithubDownloadProxy({ GITHUB_DOWNLOAD_PROXY: "0" }), "");
  assert.equal(
    resolveGithubDownloadProxy({ GITHUB_DOWNLOAD_PROXY: "https://mirror.example.com" }),
    "https://mirror.example.com/",
  );
  const releaseUrl = "https://github.com/openpick/demo/releases/download/v1.0.0/app.dmg";
  assert.equal(
    buildProxiedReleaseUrl(releaseUrl, "https://gh-proxy.com/"),
    `https://gh-proxy.com/${releaseUrl}`,
  );
  assert.equal(buildProxiedReleaseUrl("https://evil.example.com/a.dmg", "https://gh-proxy.com/"), null);

  const origFetch = globalThis.fetch;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-gh-proxy-test-"));
  t.after(() => {
    globalThis.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const realPayload = Buffer.from("real-github-release-binary-payload");
  const realSha = createHash("sha256").update(realPayload).digest("hex");

  // 1. Proxy succeeds -> direct GitHub is NEVER touched
  const seenUrls1: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seenUrls1.push(href);
    return new Response(realPayload, { status: 200, headers: { "content-type": "application/octet-stream" } });
  }) as typeof fetch;

  const dest1 = path.join(tmpDir, "via-proxy.dmg");
  const res1 = await downloadAndHashPackage(releaseUrl, realSha, dest1);
  assert.equal(res1.sha256, realSha);
  assert.deepEqual(seenUrls1, [`https://gh-proxy.com/${releaseUrl}`]);

  // 2. Proxy returns corrupted bytes (SHA mismatch) -> automatically falls back to direct GitHub and passes!
  const seenUrls2: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seenUrls2.push(href);
    if (href.startsWith("https://gh-proxy.com/")) {
      return new Response(Buffer.from("corrupted-proxy-bytes"), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    }
    return new Response(realPayload, { status: 200, headers: { "content-type": "application/octet-stream" } });
  }) as typeof fetch;

  const dest2 = path.join(tmpDir, "fallback.dmg");
  const res2 = await downloadAndHashPackage(releaseUrl, realSha, dest2);
  assert.equal(res2.sha256, realSha);
  assert.deepEqual(seenUrls2, [`https://gh-proxy.com/${releaseUrl}`, releaseUrl]);
});

test("uploadFileToBaiduWeb supports instant rapidUpload and 4-way concurrent multipart superfile2 upload", async (t) => {
  const { uploadFileToBaiduWeb } = await import("@openpick/worker-core/baidu");
  const { createHash } = await import("node:crypto");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-baidu-web-test-"));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Create a 2.5 KiB file split into 3 chunks (chunkSizeBytes = 1024)
  const localFile = path.join(tmpDir, "demo.bin");
  const payload = Buffer.alloc(2560, 0x61);
  payload.fill(0x62, 1024, 2048);
  payload.fill(0x63, 2048, 2560);
  fs.writeFileSync(localFile, payload);

  const uploadedParts: number[] = [];
  let createBlockList: string[] = [];

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/api/gettemplatevariable") {
      return Response.json({ errno: 0, result: { bdstoken: "tok-test", loginstate: 1 } });
    }
    if (url.pathname === "/api/precreate") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      if (body.get("path")?.includes("rapid")) {
        return Response.json({ errno: 0, return_type: 2 });
      }
      return Response.json({ errno: 0, return_type: 1, uploadid: "up-123", block_list: [0, 1, 2] });
    }
    if (url.pathname === "/rest/2.0/pcs/file") {
      return Response.json({ servers: [{ server: "https://c7.pcs.baidu.com" }] });
    }
    if (url.pathname === "/rest/2.0/pcs/superfile2") {
      const seq = Number(url.searchParams.get("partseq"));
      uploadedParts.push(seq);
      const start = seq * 1024;
      const md5 = createHash("md5").update(payload.subarray(start, Math.min(payload.length, start + 1024))).digest("hex");
      return Response.json({ md5, partseq: String(seq) });
    }
    if (url.pathname === "/api/create") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      createBlockList = JSON.parse(body.get("block_list") ?? "[]") as string[];
      return Response.json({ errno: 0, fs_id: 999 });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  // 1. Instant rapid-upload path (0 chunks uploaded)
  const rapid = await uploadFileToBaiduWeb(localFile, "/apps/bypy/oss-index/demo/1.0/rapid.bin", {
    isStopping: () => false,
    cookieOverride: "BDUSS=test; STOKEN=test",
    fetchImpl: mockFetch,
    chunkSizeBytes: 1024,
  });
  assert.deepEqual(rapid, { rapidUpload: true, chunks: 0 });
  assert.equal(uploadedParts.length, 0);

  // 2. Concurrent multipart upload path (3 chunks uploaded & merged via create)
  const multi = await uploadFileToBaiduWeb(localFile, "/apps/bypy/oss-index/demo/1.0/demo.bin", {
    isStopping: () => false,
    cookieOverride: "BDUSS=test; STOKEN=test",
    fetchImpl: mockFetch,
    chunkSizeBytes: 1024,
    concurrency: 3,
  });
  assert.deepEqual(multi, { rapidUpload: false, chunks: 3 });
  assert.deepEqual(uploadedParts.sort((a, b) => a - b), [0, 1, 2]);
  assert.equal(createBlockList.length, 3);
});

test("shared package cache deduplicates concurrent downloads, serves hits, protects leases, and hardlinks files", async (t) => {
  const { createHash } = await import("node:crypto");
  const {
    acquireCachedPackage,
    materializeCachedFileToPath,
    prunePackageCache,
  } = await import("@openpick/worker-core/package-cache");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-pkg-cache-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const bytes = Buffer.from("openpick-shared-cache-payload-1234567890");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const md5 = createHash("md5").update(bytes).digest("hex");
  const url = "https://github.com/demo/app/releases/download/v1.0.0/app-win-x64.exe";

  let downloadCalls = 0;
  const downloader = async (_u: string, _expected: string, destPath: string) => {
    downloadCalls++;
    await new Promise((r) => setTimeout(r, 40));
    fs.writeFileSync(destPath, bytes);
    return { sha256, md5, size: bytes.length };
  };

  // Concurrent single-flight: Baidu + Xunlei request same URL simultaneously -> only 1 download
  const [leaseA, leaseB, leaseC] = await Promise.all([
    acquireCachedPackage(url, sha256, { fileName: "app-win-x64.exe", cacheDir: tmpDir, downloader }),
    acquireCachedPackage(url, sha256, { fileName: "app-win-x64.exe", cacheDir: tmpDir, downloader }),
    acquireCachedPackage(url, sha256, { fileName: "app-win-x64.exe", cacheDir: tmpDir, downloader }),
  ]);

  assert.equal(downloadCalls, 1);
  assert.equal(leaseA.filePath, leaseB.filePath);
  assert.equal(leaseB.filePath, leaseC.filePath);
  assert.equal(leaseA.sha256, sha256);
  assert.equal(leaseA.md5, md5);

  // Materialize via hardlink for Xunlei with real filename; deleting materialized dir preserves cache file
  const stageFile = path.join(tmpDir, "xunlei-stage", "app-win-x64.exe");
  materializeCachedFileToPath(leaseC.filePath, stageFile);
  assert.deepEqual(fs.readFileSync(stageFile), bytes);
  fs.rmSync(path.dirname(stageFile), { recursive: true, force: true });
  assert.equal(fs.existsSync(leaseA.filePath), true);

  // While leased, aggressive LRU prune (maxBytes = 1) must NOT delete the in-use cached file
  const prunedWhileLeased = prunePackageCache({ cacheDir: tmpDir, maxBytes: 1 });
  assert.equal(prunedWhileLeased.removedFiles, 0);
  assert.equal(fs.existsSync(leaseA.filePath), true);

  leaseA.release();
  leaseB.release();
  leaseC.release();

  // Subsequent request hits disk cache directly without invoking downloader
  const hit = await acquireCachedPackage(url, sha256, { fileName: "app-win-x64.exe", cacheDir: tmpDir, downloader });
  assert.equal(downloadCalls, 1);
  assert.equal(hit.fromCache, true);
  hit.release();

  // Once all leases are released, LRU prune reclaims space
  const prunedAfterRelease = prunePackageCache({ cacheDir: tmpDir, maxBytes: 1 });
  assert.equal(prunedAfterRelease.removedFiles, 1);
  assert.equal(prunedAfterRelease.remainingBytes, 0);
});

test("runWithConcurrency bounds parallelism and workerSoftwareListQuery accepts hasMirrorPackages", async () => {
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
    mirror: "missing_xunlei",
    hasMirrorPackages: "true",
    limit: "200",
  });
  assert.equal(parsed.published, "true");
  assert.equal(parsed.mirror, "missing_xunlei");
  assert.equal(parsed.hasMirrorPackages, "true");
  assert.equal(parsed.limit, 200);
});

test("downloadAndHashPackage aborts slow gh-proxy streams quickly and falls back to direct GitHub", async (t) => {
  const { createHash } = await import("node:crypto");
  const {
    downloadAndHashPackage,
    DOWNLOAD_TOTAL_TIMEOUT_MS,
    PROXY_SLOW_CHECK_WINDOW_MS,
  } = await import("@openpick/worker-core/baidu");

  assert.equal(DOWNLOAD_TOTAL_TIMEOUT_MS, 180_000);
  assert.equal(PROXY_SLOW_CHECK_WINDOW_MS, 20_000);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openpick-slow-proxy-test-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const payload = Buffer.from("fast-direct-github-release-payload-ok");
  const expectedSha = createHash("sha256").update(payload).digest("hex");
  const releaseUrl = "https://github.com/demo/app/releases/download/v2.0.0/app.zip";
  const seenUrls: string[] = [];

  const origFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = origFetch;
  });

  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seenUrls.push(u);
    if (u.startsWith("https://gh-proxy.com/")) {
      // Simulate slow gh-proxy dribbling tiny chunks for a large declared file
      let sent = 0;
      const slowStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await new Promise((r) => setTimeout(r, 30));
          sent++;
          if (sent <= 10) controller.enqueue(new Uint8Array(64));
          else controller.close();
        },
      });
      return new Response(slowStream, {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(10 * 1024 * 1024),
        },
      });
    }
    return new Response(payload, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(payload.length),
      },
    });
  }) as typeof fetch;

  const dest = path.join(tmpDir, "app.zip");
  const res = await downloadAndHashPackage(releaseUrl, expectedSha, dest, {
    proxySlowWindowMs: 50,
    proxyMinBytesPerSec: 150 * 1024,
  });

  assert.equal(res.sha256, expectedSha);
  assert.equal(res.size, payload.length);
  assert.deepEqual(seenUrls, [`https://gh-proxy.com/${releaseUrl}`, releaseUrl]);
});

test("classifyMirrorFailureCooldownMs cools down 404/oversized errors for 12h and transient failures for 30m", async () => {
  const {
    classifyMirrorFailureCooldownMs,
    MIRROR_NOT_FOUND_COOLDOWN_MS,
    MIRROR_TRANSIENT_COOLDOWN_MS,
  } = await import("@openpick/worker-core/tasks");

  assert.equal(
    classifyMirrorFailureCooldownMs("下载失败 (404): https://github.com/a/b/releases/download/v1/x.zip"),
    MIRROR_NOT_FOUND_COOLDOWN_MS,
  );
  assert.equal(
    classifyMirrorFailureCooldownMs("安装包体积超过 500 MB 上限 (620.0 MB)"),
    MIRROR_NOT_FOUND_COOLDOWN_MS,
  );
  assert.equal(
    classifyMirrorFailureCooldownMs("fetch failed"),
    MIRROR_TRANSIENT_COOLDOWN_MS,
  );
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

test("remote wiki stage refreshes targets after summary mutations, falls back cleanly on 404, and skips 409 conflicts", async (t) => {
  const { runAiPipelineSweep, updateWikiStage } = await import("@openpick/worker-core/tasks");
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
    ...loadWorkerConfig(["--once", "--no-discover", "--no-baidu"]),
    siteUrl: "http://worker-wiki-test.local",
    workerToken: "test-worker-token",
    summarizeLimit: 5,
  };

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
  const fetchMock2 = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "tiktoken.pages.dev") return Response.json({ bpe_ranks: "", special_tokens: {}, pat_str: "." });
    if (url.origin === "http://127.0.0.1:18080") {
      if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "MiniCPM5-15B-A2.5B" }] });
      const body = (await req.json()) as { messages?: Array<{ content?: string }> };
      const sys = body.messages?.[0]?.content ?? "";
      return sse(sys.includes("中文用途短语") ? "终端快速跳转目录工具" : summaryJson);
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
        baiduTargets: [],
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
        baiduTargets: [],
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