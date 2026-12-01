import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { selectMirrorPackages } from "@openpick/shared/mirror-packages";
import { slugSchema, xunleiShareUrlSchema, type Software, type SoftwarePackage } from "@openpick/shared/software";
import { SAFE_PACKAGE_FILE_NAME_RE, type MirrorCleanupJob } from "@openpick/shared/worker";
import { downloadAndHashPackage } from "./baidu.ts";
import { getMissingPackageSource, recordMissingPackageSource } from "./mirror-source.ts";
import { hasRemoteXunleiCleanup, runMirrorCleanupJobs, selectRetiredMirrorVersions } from "./mirror-cleanup.ts";
import {
  acquireCachedPackage,
  materializeCachedFileToPath,
  type CachedPackageLease,
} from "./package-cache.ts";
import { fetchSiteJsonWithRetry, fetchSiteWithRetry } from "./remote-http.ts";
import {
  bringXunleiChromeToFrontOnMac,
  recoverXunleiLoginOnSameBrowser,
} from "./xunlei-auto-login.ts";
import {
  createWebSocketCdpTransport,
  XunleiCdpClient,
  type XunleiBrowserAdapter,
  type XunleiBrowserSession,
} from "./xunlei-cdp.ts";

const XUNLEI_SHARE_API_RE = /^https:\/\/api-pan\.xunlei\.com\/drive\/v1\/share(?:\?|$)/;
const XUNLEI_SHARE_URL_IN_TEXT_RE = /https:\/\/pan\.xunlei\.com\/s\/[^\s"'<>]+/i;
const PASS_CODE_IN_TEXT_RE = /(?:提取码|访问码|密码|pwd)\s*[:：=]?\s*([A-Za-z0-9]{4,8})/i;
const DEFAULT_CDP_PORT = 9229;
const MIN_UPLOAD_TIMEOUT_MS = 20 * 60_000;
const MAX_UPLOAD_TIMEOUT_MS = 60 * 60_000;
const UPLOAD_BUDGET_BYTES_PER_SEC = 200 * 1024;
const MAX_CONSECUTIVE_UPLOAD_TIMEOUTS = 3;
const MAX_CONSECUTIVE_ITEM_FAILURES = 5;
const DEFAULT_DAEMON_INTERVAL_MS = 30 * 60_000;
const BETWEEN_ITEMS_DELAY_MS = 5_000;
export const DEFAULT_AGY_LOGIN_TIMEOUT_MS = 10 * 60_000;
const MAX_AGY_LOGIN_RECOVERIES_PER_SWEEP = 2;
export const XUNLEI_FATAL_EXIT_CODE = 78;
export const XUNLEI_ITEM_FAILURE_COOLDOWN_MS = 60 * 60_000;
export const XUNLEI_UPLOAD_FAILURE_COOLDOWN_MS = 2 * 60 * 60_000;
const UPLOAD_STALL_NO_ACTIVITY_MS = 2 * 60_000;

const xunleiSlugCooldown = new Map<string, { expiresAt: number; reason: string }>();

export function markXunleiSlugCooldown(
  slug: string,
  ttlMs: number,
  reason: string,
  now = Date.now(),
): void {
  xunleiSlugCooldown.set(slug.toLowerCase(), { expiresAt: now + ttlMs, reason });
}

export function getXunleiSlugCooldown(
  slug: string,
  now = Date.now(),
): { remainingMs: number; reason: string } | null {
  const key = slug.toLowerCase();
  const entry = xunleiSlugCooldown.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    xunleiSlugCooldown.delete(key);
    return null;
  }
  return { remainingMs: entry.expiresAt - now, reason: entry.reason };
}

export function clearXunleiSlugCooldown(slug?: string): void {
  if (slug) {
    xunleiSlugCooldown.delete(slug.toLowerCase());
  } else {
    xunleiSlugCooldown.clear();
  }
}

export class XunleiUploadTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XunleiUploadTimeoutError";
  }
}

export class XunleiUploadFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XunleiUploadFailedError";
  }
}

class XunleiFolderVisibilityError extends Error {}

export class XunleiAuthRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XunleiAuthRequiredError";
  }
}

export class XunleiChallengeError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.name = "XunleiChallengeError";
    this.reason = reason;
  }
}

export class XunleiStoppedError extends Error {
  constructor(message = "收到停止信号，已中止迅雷同步任务") {
    super(message);
    this.name = "XunleiStoppedError";
  }
}

export function parseAgyLoginTimeoutMs(raw = process.env.XUNLEI_AGY_LOGIN_TIMEOUT_MS): number {
  const parsed = raw ? Number(raw) : DEFAULT_AGY_LOGIN_TIMEOUT_MS;
  return Number.isFinite(parsed) && parsed >= 30_000 ? parsed : DEFAULT_AGY_LOGIN_TIMEOUT_MS;
}

export function resolveAgyBinary(env: Record<string, string | undefined> = process.env): string {
  const override = env.XUNLEI_AGY_BIN?.trim();
  if (override) return override;
  const localBin = path.join(os.homedir(), ".local", "bin", "agy");
  if (existsSync(localBin)) return localBin;
  return "agy";
}

export function buildAgyLoginPrompt(cdpHttpBase: string, profileDir: string, timeoutMs: number): string {
  const scriptTimeoutMs = Math.max(30_000, timeoutMs - 30_000);
  return [
    "迅雷上传任务的登录态已过期，请立即使用工作区 Skill `xunlei-auto-login`（读取 `.agents/skills/xunlei-auto-login/SKILL.md`）协助在同一个浏览器中重新登录迅雷网盘。",
    `硬性要求：`,
    `1. 必须且只能连接正在运行的同一个 Chrome CDP 地址：${cdpHttpBase}（Profile：${profileDir}），严禁启动新浏览器、严禁使用内置 browser 子代理、严禁关闭该浏览器。`,
    `2. 凭据已配置在项目 .env 的 XUNLEI_LOGIN_PHONE 和 XUNLEI_LOGIN_PASSWORD 中，严禁在输出中打印密码。`,
    `3. 请直接执行：bun --env-file=.env .agents/skills/xunlei-auto-login/scripts/login-same-browser.ts --strict-existing --cdp-url=${cdpHttpBase} --timeout-ms=${scriptTimeoutMs}`,
    `4. 严禁尝试求解或绕过任何滑块/拼图/图形验证码/短信验证；如出现验证码请保留窗口前台等待人工处理，超时则直接返回失败。`,
    `5. 完成后用 --verify-only 确认 ${cdpHttpBase} 上的 pan.xunlei.com 已登录并简洁汇报结果。`,
  ].join("\n");
}

function resolveRepoRoot(): string {
  let dir = path.dirname(new URL(import.meta.url).pathname);
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml")) || existsSync(path.join(dir, ".agents"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
}

async function invokeAgyXunleiLoginRecovery(options: {
  cdpHttpBase: string;
  profileDir: string;
  timeoutMs: number;
  isStopping: () => boolean;
}): Promise<void> {
  const { cdpHttpBase, profileDir, timeoutMs, isStopping } = options;
  if (process.env.XUNLEI_AUTO_LOGIN === "0") {
    throw new Error("已通过 XUNLEI_AUTO_LOGIN=0 禁用 agy 自动协助登录");
  }
  const agyBin = resolveAgyBinary();
  const prompt = buildAgyLoginPrompt(cdpHttpBase, profileDir, timeoutMs);
  const timeoutSec = Math.ceil(timeoutMs / 1_000);
  const repoRoot = resolveRepoRoot();

  console.error(
    `[xunlei-browser] 检测到迅雷登录过期，保持同一 Chrome (${cdpHttpBase}) 运行并调用 agy (skill: xunlei-auto-login) 协助登录（硬超时 ${Math.round(timeoutMs / 60_000)} 分钟）...`,
  );

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      agyBin,
      [
        "--print",
        "--print-timeout",
        `${timeoutSec}s`,
        "--dangerously-skip-permissions",
        prompt,
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          XUNLEI_CDP_URL: cdpHttpBase,
          XUNLEI_PROFILE_DIR: profileDir,
          XUNLEI_AGY_LOGIN_TIMEOUT_MS: String(Math.max(30_000, timeoutMs - 30_000)),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let settled = false;
    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined;
    const stopPoll = setInterval(() => {
      if (isStopping() && child.exitCode === null) {
        child.kill("SIGTERM");
      }
    }, 1_000);

    const cleanup = () => {
      clearTimeout(hardTimer);
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
      clearInterval(stopPoll);
    };

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };

    const hardTimer = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        killEscalationTimer = setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
        }, 5_000);
      }
      finish(new Error(`agy 协助迅雷登录超过 ${Math.round(timeoutMs / 60_000)} 分钟超时，已终止登录协助`));
    }, timeoutMs);

    const forwardLines = (chunk: string) => {
      for (const rawLine of chunk.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        // 避免泄露任何可能的密码字段
        const secret = process.env.XUNLEI_LOGIN_PASSWORD?.trim();
        const safeLine = secret ? line.replaceAll(secret, "***") : line;
        console.error(`[xunlei-agy] ${safeLine}`);
      }
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", forwardLines);
    child.stderr?.on("data", forwardLines);

    child.once("error", (err) => {
      finish(new Error(`无法启动 agy CLI (${agyBin})：${err.message}`));
    });
    child.once("exit", (code, signal) => {
      if (code === 0) {
        finish();
      } else {
        finish(new Error(`agy 协助迅雷登录失败（exit=${code ?? "null"}, signal=${signal ?? "none"}）`));
      }
    });
  });
}

/** 按待上传总字节数动态计算上传等待超时（保底 20 分钟、上限 60 分钟），避免大包误超时 */
export function computeXunleiUploadTimeoutMs(totalBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return MIN_UPLOAD_TIMEOUT_MS;
  const estimatedMs = Math.ceil(totalBytes / UPLOAD_BUDGET_BYTES_PER_SEC) * 1_000 + 5 * 60_000;
  return Math.max(MIN_UPLOAD_TIMEOUT_MS, Math.min(MAX_UPLOAD_TIMEOUT_MS, estimatedMs));
}

export interface XunleiCliOptions {
  login: boolean;
  publish: boolean;
  keepFiles: boolean;
  daemon: boolean;
  all: boolean;
  intervalMs: number;
}

export function parseXunleiCliOptions(args: string[]): XunleiCliOptions {
  const intervalArg = args.find((arg) => arg.startsWith("--interval-ms="));
  const parsedInterval = intervalArg ? Number(intervalArg.slice("--interval-ms=".length)) : DEFAULT_DAEMON_INTERVAL_MS;
  const intervalMs =
    Number.isFinite(parsedInterval) && parsedInterval >= 10_000 ? parsedInterval : DEFAULT_DAEMON_INTERVAL_MS;
  return {
    login: args.includes("--login"),
    publish: args.includes("--publish"),
    keepFiles: args.includes("--keep-files"),
    daemon: args.includes("--daemon"),
    all: args.includes("--all"),
    intervalMs,
  };
}

export function buildXunleiQuickAccessUrl(shareUrl: string, passCode?: string): string {
  const parsed = xunleiShareUrlSchema.safeParse(shareUrl.trim());
  if (!parsed.success) {
    throw new Error("迅雷分享链接格式无效");
  }
  const url = new URL(parsed.data);
  const cleanPass = passCode?.trim();
  if (!url.searchParams.get("pwd") && cleanPass) {
    url.searchParams.set("pwd", cleanPass);
  }
  if (!url.searchParams.get("pwd")) {
    throw new Error("迅雷分享链接缺少提取码（pwd 参数）");
  }
  return url.href;
}

export function parseXunleiShareInput(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;

  if (text.startsWith("{")) {
    try {
      const json = JSON.parse(text) as {
        share_url?: string;
        pass_code?: string;
        share_error_files?: unknown[];
      };
      if (json.share_error_files?.length || !json.share_url) return null;
      return buildXunleiQuickAccessUrl(json.share_url, json.pass_code);
    } catch {
      return null;
    }
  }

  const urlMatch = text.match(XUNLEI_SHARE_URL_IN_TEXT_RE);
  if (!urlMatch) return null;
  const cleanedUrl = urlMatch[0].replace(/[),.;。，；！？]+$/, "");
  const codeMatch = text.match(PASS_CODE_IN_TEXT_RE);
  try {
    return buildXunleiQuickAccessUrl(cleanedUrl, codeMatch?.[1]);
  } catch {
    return null;
  }
}

export async function resolveXunleiTargets(
  args: string[],
  fetchList: (pathname: string) => Promise<{ items: Array<{ slug: string }> }>,
): Promise<string[]> {
  const syncAll = args.includes("--all");
  const explicitSlugs = args.filter((arg) => !arg.startsWith("-")).map((raw) => slugSchema.parse(raw));
  if (syncAll) {
    const [allRes, syncedRes] = await Promise.all([
      fetchList("/api/software"),
      fetchList("/api/software?mirror=xunlei"),
    ]);
    const synced = new Set(syncedRes.items.map((entry) => entry.slug));
    return allRes.items.map((entry) => entry.slug).filter((slug) => !synced.has(slug));
  }
  return explicitSlugs;
}

function findPlaywrightChromiumOnMac(): string | null {
  const cacheDir = path.join(os.homedir(), "Library", "Caches", "ms-playwright");
  if (!existsSync(cacheDir)) return null;
  const dirs = readdirSync(cacheDir)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  for (const dir of dirs) {
    for (const subdir of ["chrome-mac-arm64", "chrome-mac"]) {
      const candidate = path.join(cacheDir, dir, subdir, "Chromium.app", "Contents", "MacOS", "Chromium");
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function findBrowserBinary(): string {
  const override = process.env.CHROME_PATH?.trim();
  if (override) {
    if (!existsSync(override)) throw new Error(`CHROME_PATH 不存在：${override}`);
    return override;
  }

  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          findPlaywrightChromiumOnMac(),
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error("未找到可用的 Chrome/Chromium 浏览器，可通过环境变量 CHROME_PATH 指定可执行路径");
}

interface CdpPageTarget {
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

async function connectWebSocketPageCdp(wsUrl: string, label = wsUrl): Promise<XunleiCdpClient> {
  const transport = await createWebSocketCdpTransport(wsUrl, label);
  const client = new XunleiCdpClient(transport);
  await client.enableDomains(["Runtime", "DOM", "Network"]);
  return client;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForCondition<T>(
  check: () => Promise<T | null | undefined | false>,
  timeoutMs: number,
  timeoutMessage: string,
  pollMs = 400,
  isStopping?: () => boolean,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isStopping?.()) {
      throw new XunleiStoppedError();
    }
    const val = await check();
    if (val) return val;
    if (isStopping?.()) {
      throw new XunleiStoppedError();
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const sleepMs = Math.min(pollMs, remaining);
    if (isStopping && sleepMs > 400) {
      let left = sleepMs;
      while (left > 0) {
        if (isStopping()) throw new XunleiStoppedError();
        const slice = Math.min(400, left);
        await sleep(slice);
        left -= slice;
      }
    } else {
      await sleep(sleepMs);
    }
  }
  if (isStopping?.()) {
    throw new XunleiStoppedError();
  }
  throw new Error(timeoutMessage);
}

async function waitForDevToolsHttpPort(browser: ChildProcess, timeoutMs = 15_000): Promise<number> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderrBuf = "";
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("启动浏览器超时，未获取到 DevTools 监听端口"));
    }, timeoutMs);
    const finish = (err?: Error, port?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(port!);
    };
    browser.stderr?.setEncoding("utf8");
    browser.stderr?.on("data", (chunk: string) => {
      stderrBuf += chunk;
      const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) finish(undefined, Number(match[1]));
    });
    browser.once("error", (err) => finish(err));
    browser.once("exit", (code) => {
      finish(new Error(`浏览器已提前退出 (code=${code ?? "unknown"})；若已有迅雷持久化 Chrome 窗口，请确保其监听端口或先关闭后重试`));
    });
  });
}

async function resolvePageWsUrl(httpBase: string): Promise<string> {
  const pages = (await (await fetch(`${httpBase}/json/list`, { signal: AbortSignal.timeout(5_000) })).json()) as CdpPageTarget[];
  const xunleiPage = pages.find((p) => p.type === "page" && p.url.includes("pan.xunlei.com") && p.webSocketDebuggerUrl);
  if (xunleiPage?.webSocketDebuggerUrl) return xunleiPage.webSocketDebuggerUrl;
  const anyPage = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
  if (anyPage?.webSocketDebuggerUrl) return anyPage.webSocketDebuggerUrl;
  throw new Error("未找到可用的浏览器标签页");
}

async function openOrAttachXunleiPage(profileDir: string): Promise<{
  cdp: XunleiCdpClient;
  cdpHttpBase: string;
  ownedBrowser?: ChildProcess;
}> {
  const cdpUrlOverride = process.env.XUNLEI_CDP_URL?.trim().replace(/\/+$/, "");
  const envPort = Number(process.env.XUNLEI_CDP_PORT ?? DEFAULT_CDP_PORT);
  const preferredPort = Number.isFinite(envPort) && envPort > 0 && envPort <= 65535 ? envPort : DEFAULT_CDP_PORT;
  const tryBases = cdpUrlOverride ? [cdpUrlOverride] : [`http://127.0.0.1:${preferredPort}`];

  for (const base of tryBases) {
    try {
      const wsUrl = await resolvePageWsUrl(base);
      const cdp = await connectWebSocketPageCdp(wsUrl, base);
      console.error(`[xunlei-browser] 已复用运行中的持久化 Chrome (${base})`);
      return { cdp, cdpHttpBase: base };
    } catch {
      if (cdpUrlOverride) throw new Error(`无法连接 XUNLEI_CDP_URL (${cdpUrlOverride})`);
    }
  }

  const browserBin = findBrowserBinary();
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  console.error(`[xunlei-browser] 正在启动持久化 Chrome（端口 ${preferredPort}）：${browserBin}`);
  const browser = spawn(
    browserBin,
    [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${preferredPort}`,
      "--remote-debugging-address=127.0.0.1",
      "--no-first-run",
      "--no-default-browser-check",
      "https://pan.xunlei.com/",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const port = await waitForDevToolsHttpPort(browser);
  const cdpHttpBase = `http://127.0.0.1:${port}`;
  const wsUrl = await waitForCondition(
    async () => {
      try {
        return await resolvePageWsUrl(cdpHttpBase);
      } catch {
        return null;
      }
    },
    10_000,
    "等待 Chrome 页面就绪超时",
  );
  const cdp = await connectWebSocketPageCdp(wsUrl, cdpHttpBase);
  return { cdp, cdpHttpBase, ownedBrowser: browser };
}

interface ChallengeContext {
  windowHint: string;
  isStopping?: () => boolean;
  onChallengeDetected?: (reason: string) => Promise<void> | void;
  onChallengeResolved?: () => void;
}

/** 检测到验证码/安全验证弹窗时：置顶同一浏览器窗口并挂起等待人工完成验证，严禁绕过验证，也不立刻杀死常驻同步 */
async function waitForChallengeClear(cdp: XunleiCdpClient, reason: string, ctx?: ChallengeContext): Promise<void> {
  await ctx?.onChallengeDetected?.(reason);
  const windowHint = ctx?.windowHint || "Chrome 窗口";
  const timeoutMs = parseAgyLoginTimeoutMs();
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (ctx?.isStopping?.()) {
      throw new XunleiStoppedError();
    }
    await sleep(1_500);
    if (ctx?.isStopping?.()) {
      throw new XunleiStoppedError();
    }
    const probe = await cdp.eval<{
      hasCaptchaDialog?: boolean;
      hasCaptchaText?: boolean;
      hasLoginDialog?: boolean;
      hasLoginText?: boolean;
      hasUploadInput?: boolean;
    }>(`(() => {
      const bodyText = (document.body?.innerText || "").slice(0, 4000);
      const visibleEls = [...document.querySelectorAll("iframe, [class*=captcha], [class*=verify], [class*=Verify], [class*=login], [class*=Login]")]
        .filter((el) => el.offsetParent !== null);
      const hasLoginDialog = visibleEls.some((el) => /login|xluser|passport/.test(((el.getAttribute?.("src") || "") + " " + (el.className || "")).toLowerCase()));
      const hasCaptchaDialog = visibleEls.some((el) => /captcha|verify|geetest|tencent|nc_/.test(((el.getAttribute?.("src") || "") + " " + (el.className || "")).toLowerCase()));
      return {
        hasUploadInput: Boolean(document.querySelector('input#file[type="file"]')),
        hasLoginDialog,
        hasCaptchaDialog,
        hasLoginText: /请先登录|扫码登录|账号密码登录|密码登录|立即登录/.test(bodyText),
        hasCaptchaText: /安全验证|滑动完成拼图|人机验证|图形验证码/.test(bodyText),
      };
    })()`).catch(() => null);

    if (!probe || typeof probe !== "object") continue;
    if (probe.hasLoginDialog || probe.hasLoginText) {
      throw new XunleiAuthRequiredError("安全验证后页面要求重新登录迅雷网盘");
    }
    if (!probe.hasCaptchaDialog && !probe.hasCaptchaText) {
      ctx?.onChallengeResolved?.();
      return;
    }
  }

  throw new XunleiChallengeError(
    reason,
    `迅雷网盘页面出现${reason}，等待 ${Math.round(timeoutMs / 60_000)} 分钟仍未在${windowHint}中完成验证（绝不自动绕过验证）`,
  );
}

/** 检测是否弹出登录/扫码/验证码/安全验证（登录过期可触发同浏览器自动登录；人机安全验证置顶等待人工处理，绝不绕过） */
async function assertLoggedInAndNoChallenge(cdp: XunleiCdpClient, ctx?: ChallengeContext): Promise<void> {
  if (ctx?.isStopping?.()) {
    throw new XunleiStoppedError();
  }
  const state = await cdp.eval<{
    href: string;
    hasUploadInput: boolean;
    hasFileMenu: boolean;
    hasLoginDialog: boolean;
    hasCaptchaDialog: boolean;
    hasLoginText: boolean;
    hasCaptchaText: boolean;
  }>(`(() => {
    const bodyText = (document.body?.innerText || "").slice(0, 4000);
    const visibleEls = [...document.querySelectorAll("iframe, [class*=captcha], [class*=verify], [class*=Verify], [class*=login], [class*=Login]")]
      .filter((el) => el.offsetParent !== null);
    const hasLoginDialog = visibleEls.some((el) => {
      const src = (el.getAttribute?.("src") || "").toLowerCase();
      const cls = (el.className || "").toString().toLowerCase();
      return /login|xluser|passport/.test(src + " " + cls);
    });
    const hasCaptchaDialog = visibleEls.some((el) => {
      const src = (el.getAttribute?.("src") || "").toLowerCase();
      const cls = (el.className || "").toString().toLowerCase();
      return /captcha|verify|geetest|tencent|nc_/.test(src + " " + cls);
    });
    const hasFileMenu = Boolean(
      document.querySelector(".FileMenu__menus--HFKwO") ||
      document.querySelector('[class*="FileMenu__menus"]') ||
      document.querySelector(".td-breadcrumb__text") ||
      document.querySelector("li.normal-item") ||
      document.querySelector('[class*="SourceList"]'),
    );
    return {
      href: location.href,
      hasUploadInput: Boolean(document.querySelector('input#file[type="file"]')),
      hasFileMenu,
      hasLoginDialog,
      hasCaptchaDialog,
      hasLoginText: /请先登录|扫码登录|账号密码登录|密码登录|立即登录/.test(bodyText),
      hasCaptchaText: /安全验证|滑动完成拼图|人机验证|图形验证码/.test(bodyText),
    };
  })()`);

  if (state.hasCaptchaDialog || state.hasCaptchaText) {
    await waitForChallengeClear(cdp, "安全验证/人机验证", ctx);
    return;
  }
  const hasFileWorkspace = state.href.startsWith("https://pan.xunlei.com/") && state.hasUploadInput && state.hasFileMenu;
  if (state.hasLoginDialog || state.hasLoginText || !hasFileWorkspace) {
    throw new XunleiAuthRequiredError("迅雷网盘登录态已失效或尚未进入已登录文件列表页");
  }
}

async function waitForPanWorkspace(cdp: XunleiCdpClient, ctx?: ChallengeContext): Promise<void> {
  const timeoutMsg = "等待迅雷网盘主界面加载超时（可能未登录或会话已过期）";
  try {
    await waitForCondition(
      async () => {
        const probe = await cdp.eval<{
          ready: boolean;
          hasLoginDialogOrText: boolean;
          hasCaptcha: boolean;
        }>(`(() => {
          const bodyText = (document.body?.innerText || "").slice(0, 4000);
          const visibleEls = [...document.querySelectorAll("iframe, [class*=captcha], [class*=verify], [class*=Verify], [class*=login], [class*=Login]")]
            .filter((el) => el.offsetParent !== null);
          const hasLoginDialog = visibleEls.some((el) => /login|xluser|passport/.test(((el.getAttribute?.("src") || "") + " " + (el.className || "")).toLowerCase()));
          const hasCaptchaDialog = visibleEls.some((el) => /captcha|verify|geetest|tencent|nc_/.test(((el.getAttribute?.("src") || "") + " " + (el.className || "")).toLowerCase()));
          const hasFileWorkspaceUi = Boolean(
            document.querySelector(".FileMenu__menus--HFKwO") ||
            document.querySelector('[class*="FileMenu__menus"]') ||
            document.querySelector(".td-breadcrumb__text") ||
            document.querySelector('[class*="SourceList"]'),
          );
          const ready = Boolean(document.querySelector('input#file[type="file"]') && hasFileWorkspaceUi);
          return {
            ready,
            hasLoginDialogOrText: hasLoginDialog || /请先登录|扫码登录|账号密码登录|密码登录|立即登录/.test(bodyText),
            hasCaptcha: hasCaptchaDialog || /安全验证|滑动完成拼图|人机验证|图形验证码/.test(bodyText),
          };
        })()`).catch(() => null);
        if (!probe) return false;
        if (probe.ready && !probe.hasLoginDialogOrText && !probe.hasCaptcha) return true;
        if (probe.hasCaptcha) {
          await waitForChallengeClear(cdp, "安全验证/人机验证", ctx);
          return false;
        }
        if (probe.hasLoginDialogOrText) {
          throw new XunleiAuthRequiredError("迅雷网盘出现登录弹窗或未登录提示");
        }
        return false;
      },
      15_000,
      timeoutMsg,
      400,
      ctx?.isStopping,
    );
  } catch (error) {
    if (error instanceof Error && error.message === timeoutMsg) {
      throw new XunleiAuthRequiredError(timeoutMsg);
    }
    throw error;
  }
  await assertLoggedInAndNoChallenge(cdp, ctx);
}

async function ensureOnPanRoot(cdp: XunleiCdpClient, ctx?: ChallengeContext): Promise<void> {
  const href = await cdp.eval<string>("location.href");
  if (!href.startsWith("https://pan.xunlei.com/")) {
    await cdp.call("Page.navigate", { url: "https://pan.xunlei.com/" });
    await sleepAbortable(2_000, () => Boolean(ctx?.isStopping?.()));
  }
  await waitForPanWorkspace(cdp, ctx);

  // Close any open share dialog or inline folder input, then jump to 全部文件 root
  await cdp.eval(`(() => {
    document.querySelector(".dialog-web-create-share .td-dialog__close")?.click();
    document.querySelector(".xlp-action-no")?.click();
    const rootLink = [...document.querySelectorAll(".td-breadcrumb__text a")]
      .find((a) => (a.innerText || "").trim() === "全部文件");
    rootLink?.click();
  })()`);
  await waitForCondition(
    () => cdp.eval<boolean>(`location.pathname === "/" && (!location.search || location.search === "?path=%2F")`),
    10_000,
    "返回迅雷「全部文件」根目录超时",
    400,
    ctx?.isStopping,
  );
  await waitForFolderListSettled(cdp, ctx?.isStopping);
}

/** 等待目录列表加载指示器消失，避免长目录渲染未完成时误判目录不存在 */
async function waitForFolderListSettled(cdp: XunleiCdpClient, isStopping?: () => boolean): Promise<void> {
  await sleepAbortable(600, () => Boolean(isStopping?.()));
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    if (isStopping?.()) throw new XunleiStoppedError();
    const res = await cdp
      .eval<{ isLoading?: boolean }>(`(() => {
        const spinners = [...document.querySelectorAll('.td-loading, [class*="Loading"], [class*="loading-mask"]')];
        const isLoading = spinners.some((el) => {
          if (el.offsetParent === null) return false;
          const style = getComputedStyle(el);
          return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0;
        });
        return { isLoading };
      })()`)
      .catch(() => null);
    if (!res || typeof res !== "object" || res.isLoading !== true) break;
    await sleepAbortable(300, () => Boolean(isStopping?.()));
  }
}

const FIND_XUNLEI_SCROLLER_JS = `(() => {
  const isScrollable = (el) => {
    if (!el || el === document.documentElement) return false;
    const style = getComputedStyle(el);
    if (style.overflowY === "hidden" || style.overflowY === "clip") return false;
    return el.scrollHeight > el.clientHeight + 20;
  };
  const sample = document.querySelector("li.normal-item") || document.querySelector('[class*="SourceList"]');
  let cur = sample?.parentElement || null;
  while (cur && cur !== document.body) {
    if (isScrollable(cur)) return cur;
    cur = cur.parentElement;
  }
  const allCandidates = [...document.querySelectorAll('div, main, section, ul')]
    .filter((el) => el.clientHeight >= 200 && isScrollable(el) && (!sample || el.contains(sample)));
  if (allCandidates.length > 0) {
    allCandidates.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
    return allCandidates[0];
  }
  return document.scrollingElement;
})()`;

/**
 * 在可能分页/虚拟滚动的迅雷目录列表中查找指定名称的条目：
 * 1. 先检查当前 DOM 是否已存在（零开销快路径）
 * 2. 若未找到，滚动列表容器逐步向下加载更多分页并查找（最多 200 步，支持长目录 1000+ 项与懒加载等待）
 * 3. 若整页扫描仍未找到，将列表滚回顶部以便后续新建目录可见
 */
async function findItemInListWithScroll(
  cdp: XunleiCdpClient,
  itemName: string,
  isStopping?: () => boolean,
): Promise<boolean> {
  const encoded = JSON.stringify(itemName);
  const checkNow = () =>
    cdp.eval<boolean>(`(() => {
      return [...document.querySelectorAll("li.normal-item a[title]")]
        .some((a) => a.getAttribute("title") === ${encoded});
    })()`);

  if (await checkNow()) return true;

  const scrollProbe = await cdp
    .eval<{ scrollable?: boolean }>(`(() => {
      const scroller = ${FIND_XUNLEI_SCROLLER_JS};
      return { scrollable: Boolean(scroller && scroller.scrollHeight > scroller.clientHeight + 20) };
    })()`)
    .catch(() => null);

  if (!scrollProbe || typeof scrollProbe !== "object" || scrollProbe.scrollable !== true) return false;

  // Reset scroll to top before full scan
  await cdp
    .eval(`(() => {
      const scroller = ${FIND_XUNLEI_SCROLLER_JS};
      if (scroller) {
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      }
    })()`)
    .catch(() => {});
  await sleepAbortable(250, () => Boolean(isStopping?.()));

  if (await checkNow()) return true;

  let stuckSteps = 0;
  let lastScrollHeight = 0;
  for (let step = 0; step < 200; step++) {
    if (isStopping?.()) throw new XunleiStoppedError();
    const scrollInfo = await cdp
      .eval<{ moved?: boolean; atBottom?: boolean; found?: boolean; scrollHeight?: number }>(`(() => {
        const existsNow = [...document.querySelectorAll("li.normal-item a[title]")]
          .some((a) => a.getAttribute("title") === ${encoded});
        if (existsNow) return { found: true, moved: false, atBottom: false, scrollHeight: 0 };
        const scroller = ${FIND_XUNLEI_SCROLLER_JS};
        if (!scroller) return { found: false, moved: false, atBottom: true, scrollHeight: 0 };
        const before = scroller.scrollTop;
        const delta = Math.max(300, Math.floor(scroller.clientHeight * 0.78));
        scroller.scrollTop = before + delta;
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        window.dispatchEvent(new Event("scroll"));
        const after = scroller.scrollTop;
        const atBottom = after + scroller.clientHeight >= scroller.scrollHeight - 8;
        return { found: false, moved: after > before + 2, atBottom, scrollHeight: scroller.scrollHeight };
      })()`)
      .catch(() => null);

    if (!scrollInfo || typeof scrollInfo !== "object") return false;
    if (scrollInfo.found) return true;
    await sleepAbortable(260, () => Boolean(isStopping?.()));
    if (await checkNow()) return true;

    const currentHeight = typeof scrollInfo.scrollHeight === "number" ? scrollInfo.scrollHeight : 0;
    const heightGrew = currentHeight > lastScrollHeight + 10;
    if (currentHeight > lastScrollHeight) lastScrollHeight = currentHeight;

    if (!scrollInfo.moved || scrollInfo.atBottom) {
      if (heightGrew) {
        stuckSteps = 0;
        continue;
      }
      stuckSteps++;
      // 触底时给迅雷分页 XHR 足够时间加载下一页（最多连续等待 4 次，累计 ~3.5s）
      await waitForFolderListSettled(cdp, isStopping);
      if (await checkNow()) return true;
      await sleepAbortable(650, () => Boolean(isStopping?.()));
      if (await checkNow()) return true;
      const afterWaitHeight = await cdp
        .eval<number>(`(() => {
          const scroller = ${FIND_XUNLEI_SCROLLER_JS};
          return scroller ? scroller.scrollHeight : 0;
        })()`)
        .catch(() => 0);
      if (typeof afterWaitHeight === "number" && afterWaitHeight > lastScrollHeight + 10) {
        lastScrollHeight = afterWaitHeight;
        stuckSteps = 0;
        continue;
      }
      if (stuckSteps >= 4) break;
    } else {
      stuckSteps = 0;
    }
  }

  // Scroll back to top so new-folder inline input or top items are visible
  await cdp
    .eval(`(() => {
      const scroller = ${FIND_XUNLEI_SCROLLER_JS};
      if (scroller) {
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      }
    })()`)
    .catch(() => {});
  return false;
}

/** 读取迅雷页面可见的错误 Toast 提示（仅检查通知容器，避免误匹配文件名） */
async function readVisibleXunleiToastError(cdp: XunleiCdpClient): Promise<string> {
  const msg = await cdp
    .eval<string>(`(() => {
      const els = [...document.querySelectorAll('.td-message, .td-message__content, .td-notification, .xl-message, .el-message, [class*="message"], [class*="Message"], [class*="toast"], [class*="Toast"], [class*="notify"], [class*="Notify"], [role="alert"]')];
      for (const el of els) {
        if (el.offsetParent === null) continue;
        if (el.closest("li.normal-item")) continue;
        const text = (el.textContent || "").trim().replace(/\\s+/g, " ");
        if (text && text.length <= 160 && /(?:已存在|同名|重名|名称重复|文件(?:夹)?名称?重复|敏感|违规|违禁|非法|不能包含|创建失败|上传失败|空间不足|容量不足|文件过大|无法上传|操作失败|不超过\\s*1\\s*GB|超过\\s*1\\s*GB|请使用迅雷客户端上传|单次上传数量不允许超过)/.test(text)) {
          return text.slice(0, 120);
        }
      }
      return "";
    })()`)
    .catch(() => "");
  return typeof msg === "string" ? msg : "";
}

async function createFolderAndWait(
  cdp: XunleiCdpClient,
  folderName: string,
  ctx?: ChallengeContext,
): Promise<"visible" | "duplicate" | "pending"> {
  const encoded = JSON.stringify(folderName);
  console.error(`[xunlei-browser] 创建目录：${folderName}`);
  await cdp.eval(`document.querySelector(".xlp-action-no")?.click()`).catch(() => {});
  const clickedNew = await cdp.eval<boolean>(`(() => {
    const item = [...document.querySelectorAll(".pan-dropdown-menu-item")]
      .find((el) => (el.textContent || "").includes("新建文件夹"));
    if (!item) return false;
    item.click();
    return true;
  })()`);
  if (!clickedNew) throw new Error(`未找到「新建文件夹」入口，无法创建 ${folderName}`);

  await waitForCondition(
    () =>
      cdp.eval<boolean>(
        `Boolean([...document.querySelectorAll('[class*="SourceListItem__input"] input[type="text"]')].find((el) => el.offsetParent !== null))`,
      ),
    5_000,
    "等待新建文件夹输入框出现超时",
    400,
    ctx?.isStopping,
  );

  const previousToast = await readVisibleXunleiToastError(cdp);
  await cdp.eval(`(() => {
    const input = [...document.querySelectorAll('[class*="SourceListItem__input"] input[type="text"]')]
      .find((el) => el.offsetParent !== null);
    if (!input) throw new Error("未找到可见的新建文件夹输入框");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, ${encoded});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const yes = input.closest('[class*="SourceListItem__input"]')?.querySelector(".xlp-action-yes");
    if (!yes) throw new Error("未找到确认新建文件夹按钮");
    yes.click();
  })()`);

  const waitDeadline = Date.now() + 8_000;
  while (Date.now() < waitDeadline) {
    if (ctx?.isStopping?.()) throw new XunleiStoppedError();
    await assertLoggedInAndNoChallenge(cdp, ctx);

    const inView = await cdp.eval<boolean>(`(() => {
      return [...document.querySelectorAll("li.normal-item a[title]")]
        .some((a) => a.getAttribute("title") === ${encoded});
    })()`);
    if (inView) return "visible";

    const toastErr = await readVisibleXunleiToastError(cdp);
    if (toastErr && toastErr !== previousToast) {
      await cdp.eval(`document.querySelector(".xlp-action-no")?.click()`).catch(() => {});
      if (/(?:已存在|同名|重名|重复)/.test(toastErr)) return "duplicate";
      throw new Error(`迅雷拒绝创建目录 ${folderName}：${toastErr}`);
    }

    await sleepAbortable(400, () => Boolean(ctx?.isStopping?.()));
  }

  await cdp.eval(`document.querySelector(".xlp-action-no")?.click()`).catch(() => {});
  return "pending";
}

async function reloadParentFolder(cdp: XunleiCdpClient, parentUrl: string, ctx?: ChallengeContext): Promise<void> {
  const timeOrigin = await cdp.eval<number>("performance.timeOrigin");
  await cdp.call("Page.reload", { ignoreCache: false });
  await waitForCondition(
    () => cdp.eval<boolean>(`performance.timeOrigin !== ${JSON.stringify(timeOrigin)}`).catch(() => false),
    15_000,
    "刷新迅雷父目录超时",
    400,
    ctx?.isStopping,
  );
  await waitForPanWorkspace(cdp, ctx);
  const currentUrl = await cdp.eval<string>("location.href");
  if (currentUrl !== parentUrl) throw new Error("迅雷刷新后离开原父目录，无法安全重试创建");
  await waitForFolderListSettled(cdp, ctx?.isStopping);
}

async function enterOrCreateFolder(cdp: XunleiCdpClient, folderName: string, ctx?: ChallengeContext): Promise<void> {
  await assertLoggedInAndNoChallenge(cdp, ctx);
  let exists = await findItemInListWithScroll(cdp, folderName, ctx?.isStopping);
  if (!exists) {
    const parentUrl = await cdp.eval<string>("location.href");
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await createFolderAndWait(cdp, folderName, ctx);
      exists = result === "visible" || await findItemInListWithScroll(cdp, folderName, ctx?.isStopping);
      if (exists) break;

      // 创建请求可能已成功，但当前标签页仍显示旧列表。先重新加载原父目录，再决定是否重试。
      await reloadParentFolder(cdp, parentUrl, ctx);
      exists = await findItemInListWithScroll(cdp, folderName, ctx?.isStopping);
      if (exists || result === "duplicate") break;
    }
    if (!exists) {
      throw new XunleiFolderVisibilityError(`等待迅雷目录出现超时：${folderName}（已刷新父目录重新查找）`);
    }
  }

  await openExistingFolder(cdp, folderName, ctx);
}

async function openExistingFolder(cdp: XunleiCdpClient, folderName: string, ctx?: ChallengeContext) {
  const encoded = JSON.stringify(folderName);
  // Click into folder (ensure visible in DOM if list scrolled)
  await cdp.eval(`(() => {
    const link = [...document.querySelectorAll("li.normal-item a[title]")]
      .find((a) => a.getAttribute("title") === ${encoded});
    if (!link) throw new Error("未找到目录入口：" + ${encoded});
    link.scrollIntoView({ block: "center" });
    link.click();
  })()`);

  await waitForCondition(
    () =>
      cdp.eval<boolean>(`(() => {
        const pathParam = new URLSearchParams(location.search).get("path") || "";
        const segs = pathParam.split("/").filter(Boolean);
        if (segs.at(-1) === ${encoded}) return true;
        const texts = [...document.querySelectorAll(".td-breadcrumb__text")];
        const last = texts.at(-1);
        return Boolean(last && ((last.getAttribute("title") || last.textContent || "").trim() === ${encoded}));
      })()`),
    10_000,
    `进入迅雷目录超时：${folderName}`,
    400,
    ctx?.isStopping,
  );
  await waitForFolderListSettled(cdp, ctx?.isStopping);
}

/** 判断迅雷目录中实际文件名是否匹配目标包名（兼容迅雷重名自动追加的 `stem(1).ext` / `stem(7).ext` 后缀，避免死循环重复上传） */
export function matchesUploadedFileName(actualName: string, expectedName: string): boolean {
  const actual = actualName.trim();
  const expected = expectedName.trim();
  if (!actual || !expected) return false;
  if (actual === expected) return true;
  const dot = expected.lastIndexOf(".");
  const stem = dot > 0 ? expected.slice(0, dot) : expected;
  const ext = dot > 0 ? expected.slice(dot) : "";
  if (!actual.startsWith(`${stem}(`) || !actual.endsWith(`)${ext}`)) return false;
  const inner = actual.slice(stem.length + 1, actual.length - ext.length - 1);
  return /^\d+$/.test(inner);
}

async function uploadFilesIntoCurrentFolder(
  cdp: XunleiCdpClient,
  expectedFileNames: string[],
  localFilePathsByName: Map<string, string>,
  fileSizesByName: Map<string, number>,
  ctx?: ChallengeContext,
): Promise<void> {
  await assertLoggedInAndNoChallenge(cdp, ctx);
  const existing = await cdp.eval<string[]>(
    `[...document.querySelectorAll("li.normal-item a[title]")].map((a) => a.getAttribute("title") || "")`,
  );
  const existingList = Array.isArray(existing) ? existing : [];
  const missingNames = expectedFileNames.filter(
    (name) => !existingList.some((actual) => matchesUploadedFileName(actual, name)),
  );

  if (!missingNames.length) {
    console.error(`[xunlei-browser] 当前目录已存在全部 ${expectedFileNames.length} 个目标文件，跳过上传`);
    return;
  }

  const filesToUpload = missingNames.map((name) => localFilePathsByName.get(name)!);
  const totalMissingBytes = missingNames.reduce((sum, name) => sum + (fileSizesByName.get(name) ?? 0), 0);
  const uploadTimeoutMs = computeXunleiUploadTimeoutMs(totalMissingBytes);
  console.error(
    `[xunlei-browser] 通过网页上传 ${filesToUpload.length} 个文件（${(totalMissingBytes / (1024 * 1024)).toFixed(1)} MB，超时 ${Math.round(uploadTimeoutMs / 60_000)} 分钟）：${missingNames.join(", ")}`,
  );

  // Clear previous input value so selecting files reliably triggers React/Vue change handlers
  await cdp
    .eval(`(() => {
      const input = document.querySelector('input#file[type="file"]');
      if (input) input.value = "";
    })()`)
    .catch(() => {});

  const doc = (await cdp.call("DOM.getDocument", { depth: -1 })) as { root?: { nodeId?: number } };
  const rootId = doc.root?.nodeId;
  if (!rootId) throw new Error("无法获取页面 DOM 根节点");
  const query = (await cdp.call("DOM.querySelector", { nodeId: rootId, selector: 'input#file[type="file"]' })) as {
    nodeId?: number;
  };
  if (!query.nodeId) throw new Error("未找到迅雷网页上传控件 input#file");

  await cdp.call("DOM.setFileInputFiles", {
    nodeId: query.nodeId,
    files: filesToUpload,
  });

  // Wait until every expected file (or its Xunlei collision-renamed `stem(N).ext` counterpart) appears with a non-placeholder size
  const expectedJson = JSON.stringify(expectedFileNames);
  const timeoutMessage = `等待迅雷网页上传完成超时（目标文件：${missingNames.join(", ")}）`;
  const uploadStartedAt = Date.now();
  let lastProgressAt = uploadStartedAt;
  let lastObservedReadyCount = expectedFileNames.length - missingNames.length;

  try {
    await waitForCondition(
      async () => {
        await assertLoggedInAndNoChallenge(cdp, ctx);
        const allReady = await cdp.eval<boolean>(`(() => {
          const expected = ${expectedJson};
          const matchesExpected = (actual, target) => {
            if (actual === target) return true;
            const dot = target.lastIndexOf(".");
            const stem = dot > 0 ? target.slice(0, dot) : target;
            const ext = dot > 0 ? target.slice(dot) : "";
            if (!actual.startsWith(stem + "(") || !actual.endsWith(")" + ext)) return false;
            const inner = actual.slice(stem.length + 1, actual.length - ext.length - 1);
            return /^\\d+$/.test(inner);
          };
          const rows = [...document.querySelectorAll("li.normal-item")];
          const readyNames = rows
            .map((li) => ({
              name: li.querySelector("a[title]")?.getAttribute("title") || "",
              size: (li.querySelector('[class*="SourceListItem__size"]')?.textContent || "").trim(),
            }))
            .filter((r) => r.name && r.size && r.size !== "-")
            .map((r) => r.name);
          return expected.every((target) => readyNames.some((actual) => matchesExpected(actual, target)));
        })()`);
        if (allReady === true) return true;

        // Check visible error toasts or transfer-panel failure messages so blocked/failed uploads fail fast instead of stalling 20 min
        const toastErr = await readVisibleXunleiToastError(cdp);
        if (toastErr && /(?:上传失败|违规|违禁|敏感|禁止上传|空间不足|容量不足|文件过大|无法上传|不超过\s*1\s*GB|超过\s*1\s*GB|请使用迅雷客户端上传|单次上传数量不允许超过)/.test(toastErr)) {
          throw new XunleiUploadFailedError(`迅雷网页提示上传失败：${toastErr}`);
        }

        const progressProbe = await cdp
          .eval<{
            readyCount?: number;
            hasPlaceholderRow?: boolean;
            hasActiveTransfer?: boolean;
            transferError?: string;
          }>(`(() => {
            const expected = ${expectedJson};
            const matchesExpected = (actual, target) => {
              if (actual === target) return true;
              const dot = target.lastIndexOf(".");
              const stem = dot > 0 ? target.slice(0, dot) : target;
              const ext = dot > 0 ? target.slice(dot) : "";
              if (!actual.startsWith(stem + "(") || !actual.endsWith(")" + ext)) return false;
              const inner = actual.slice(stem.length + 1, actual.length - ext.length - 1);
              return /^\\d+$/.test(inner);
            };
            const rows = [...document.querySelectorAll("li.normal-item")];
            let readyCount = 0;
            let hasPlaceholderRow = false;
            for (const target of expected) {
              const matched = rows.find((li) => {
                const name = li.querySelector("a[title]")?.getAttribute("title") || "";
                return name && matchesExpected(name, target);
              });
              if (matched) {
                const size = (matched.querySelector('[class*="SourceListItem__size"]')?.textContent || "").trim();
                if (size && size !== "-") readyCount++;
                else hasPlaceholderRow = true;
              }
            }
            const bodyText = (document.body?.innerText || "").slice(0, 6000);
            const activeCountMatch = bodyText.match(/正在上传\\s*[（(]\\s*(\\d+)\\s*[）)]/);
            let hasActiveTransfer = false;
            if (activeCountMatch) {
              hasActiveTransfer = Number(activeCountMatch[1]) > 0;
            } else {
              const transferEls = [...document.querySelectorAll('[class*="Upload"], [class*="upload"], [class*="Transfer"], [class*="transfer"], [class*="task-list"]')];
              for (const el of transferEls) {
                if (el.offsetParent === null) continue;
                const txt = (el.textContent || "").trim().replace(/\\s+/g, " ");
                if (!txt || txt.length > 2000) continue;
                if (/(?:上传中|校验中|KB\\/s|MB\\/s|B\\/s|\\b(?:[1-9]?\\d)\\s*%)/.test(txt)) {
                  hasActiveTransfer = true;
                  break;
                }
              }
            }
            let transferError = "";
            const transferEls = [...document.querySelectorAll('[class*="Upload"], [class*="upload"], [class*="Transfer"], [class*="transfer"], [class*="task-list"]')];
            for (const el of transferEls) {
              if (el.offsetParent === null) continue;
              const txt = (el.textContent || "").trim().replace(/\\s+/g, " ");
              if (!txt || txt.length > 2000) continue;
              if (/(?:上传失败|违规|违禁|空间不足|容量不足|文件过大|无法上传)/.test(txt)) {
                transferError = txt.slice(0, 120);
                break;
              }
            }
            return { readyCount, hasPlaceholderRow, hasActiveTransfer, transferError };
          })()`)
          .catch(() => null);

        if (progressProbe && typeof progressProbe === "object") {
          if (progressProbe.transferError && !progressProbe.hasActiveTransfer) {
            throw new XunleiUploadFailedError(`迅雷传输面板提示失败：${progressProbe.transferError}`);
          }
          const readyCount = typeof progressProbe.readyCount === "number" ? progressProbe.readyCount : 0;
          if (readyCount > lastObservedReadyCount || progressProbe.hasPlaceholderRow || progressProbe.hasActiveTransfer) {
            lastObservedReadyCount = Math.max(lastObservedReadyCount, readyCount);
            lastProgressAt = Date.now();
          } else if (Date.now() - lastProgressAt >= UPLOAD_STALL_NO_ACTIVITY_MS) {
            throw new XunleiUploadTimeoutError(
              `迅雷网页上传超过 ${Math.round(UPLOAD_STALL_NO_ACTIVITY_MS / 60_000)} 分钟无任何传输活动（可能被拦截或未触发上传：${missingNames.join(", ")}）`,
            );
          }
        }
        return false;
      },
      uploadTimeoutMs,
      timeoutMessage,
      1_500,
      ctx?.isStopping,
    );
  } catch (error) {
    if (error instanceof Error && error.message === timeoutMessage) {
      // 若此时页面实际已掉登录或弹出验证，则按登录/验证流程处理；否则标记为单项目上传超时
      await assertLoggedInAndNoChallenge(cdp, ctx);
      throw new XunleiUploadTimeoutError(timeoutMessage);
    }
    throw error;
  }
  console.error(`[xunlei-browser] 文件上传完成并已在目录中可见`);
}

async function shareChildFolderAndCaptureUrl(
  cdp: XunleiCdpClient,
  parentFolderName: string,
  childFolderName: string,
  ctx?: ChallengeContext,
): Promise<string> {
  await assertLoggedInAndNoChallenge(cdp, ctx);
  const parentEncoded = JSON.stringify(parentFolderName);
  const childEncoded = JSON.stringify(childFolderName);

  // Navigate up to parent folder via breadcrumb
  await cdp.eval(`(() => {
    const link = [...document.querySelectorAll(".td-breadcrumb__text a")]
      .find((a) => (a.textContent || "").trim() === ${parentEncoded});
    if (!link) throw new Error("未找到上级面包屑：" + ${parentEncoded});
    link.click();
  })()`);

  await waitForCondition(
    () => findItemInListWithScroll(cdp, childFolderName, ctx?.isStopping),
    30_000,
    `返回上级目录 ${parentFolderName} 查找 ${childFolderName} 超时`,
    500,
    ctx?.isStopping,
  );
  await sleepAbortable(500, () => Boolean(ctx?.isStopping?.()));

  // Arm CDP Network listener for POST /drive/v1/share BEFORE clicking 创建链接
  let resolveShare!: (url: string) => void;
  let rejectShare!: (err: Error) => void;
  const sharePromise = new Promise<string>((resolve, reject) => {
    resolveShare = resolve;
    rejectShare = reject;
  });

  const postShareReqIds = new Set<string>();
  const trackedShareReqs = new Map<string, number>();
  const offEvent = cdp.onEvent((method, params) => {
    if (method === "Network.requestWillBeSent") {
      const req = params.request as { url?: string; method?: string } | undefined;
      const requestId = params.requestId as string | undefined;
      if (requestId && req?.method === "POST" && req.url && XUNLEI_SHARE_API_RE.test(req.url)) {
        postShareReqIds.add(requestId);
      }
    } else if (method === "Network.responseReceived") {
      const response = params.response as { status?: number } | undefined;
      const requestId = params.requestId as string | undefined;
      if (requestId && postShareReqIds.has(requestId)) {
        postShareReqIds.delete(requestId);
        trackedShareReqs.set(requestId, response?.status ?? 0);
      }
    } else if (method === "Network.loadingFinished") {
      const requestId = params.requestId as string | undefined;
      if (!requestId || !trackedShareReqs.has(requestId)) return;
      const status = trackedShareReqs.get(requestId)!;
      trackedShareReqs.delete(requestId);
      cdp
        .call("Network.getResponseBody", { requestId })
        .then((res) => {
          const body = res.body;
          if (typeof body !== "string") return;
          const text = res.base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body;
          if (status !== 200) {
            rejectShare(new Error(`迅雷分享接口返回 HTTP ${status}: ${text.slice(0, 200)}`));
            return;
          }
          const url = parseXunleiShareInput(text);
          if (!url) {
            rejectShare(new Error(`迅雷分享接口未返回有效快速访问链接：${text.slice(0, 200)}`));
            return;
          }
          resolveShare(url);
        })
        .catch((err) => rejectShare(err instanceof Error ? err : new Error(String(err))));
    }
  });

  try {
    // Open share dialog on child folder row
    await cdp.eval(`(() => {
      const row = [...document.querySelectorAll("li.normal-item")]
        .find((li) => li.querySelector("a[title]")?.getAttribute("title") === ${childEncoded});
      const btn = row?.querySelector("a.xlp-mac-share");
      if (!btn) throw new Error("未找到目录行的分享按钮：" + ${childEncoded});
      btn.click();
    })()`);

    await waitForCondition(
      () => cdp.eval<boolean>(`Boolean(document.querySelector(".dialog-web-create-share"))`),
      8_000,
      "等待迅雷分享弹窗出现超时",
      400,
      ctx?.isStopping,
    );

    // Ensure quick-access checkbox is checked, then click 创建链接
    await cdp.eval(`(() => {
      const dialog = document.querySelector(".dialog-web-create-share");
      if (!dialog) throw new Error("分享弹窗不存在");
      const quickBox = dialog.querySelector(".dialog-web-create-share__checkbox");
      if (quickBox && !quickBox.classList.contains("is-checked")) {
        quickBox.querySelector("input")?.click();
      }
      const createBtn = [...dialog.querySelectorAll(".dialog-web-create-share__button-box button")]
        .find((btn) => (btn.textContent || "").includes("创建链接"));
      if (!createBtn) throw new Error("未找到「创建链接」按钮");
      createBtn.click();
    })()`);

    const xunleiUrl = await Promise.race([
      sharePromise,
      (async () => {
        await sleepAbortable(20_000, () => Boolean(ctx?.isStopping?.()));
        if (ctx?.isStopping?.()) throw new XunleiStoppedError();
        await assertLoggedInAndNoChallenge(cdp, ctx);
        throw new Error("等待迅雷创建分享链接响应超时");
      })(),
    ]);

    // Close share dialog cleanly
    await cdp.eval(`document.querySelector(".dialog-web-create-share .td-dialog__close")?.click()`).catch(() => {});
    return xunleiUrl;
  } finally {
    offEvent();
  }
}

async function cleanupXunleiFolders(
  cdp: XunleiCdpClient, ctx: ChallengeContext, job: MirrorCleanupJob, checkCurrent: (oldVersion: string) => Promise<boolean>,
) {
  await ensureOnPanRoot(cdp, ctx);
  const enter = async (name: string) => {
    if (!await findItemInListWithScroll(cdp, name, ctx.isStopping)) throw new Error(`迅雷目录不存在：${name}`);
    await openExistingFolder(cdp, name, ctx);
  };
  const verifyPath = async (expected: string) => {
    const actual = await cdp.eval<string>(`(new URLSearchParams(location.search).get("path") || "").replace(/\\/$/, "")`);
    if (actual !== expected) throw new Error("迅雷目录路径与待清理记录不一致");
  };
  const parent = path.posix.dirname(job.folder);
  await enter(job.root);
  await enter(job.slug);
  await verifyPath(parent);
  const parentUrl = await cdp.eval<string>("location.href");
  const returnToParent = async () => {
    const slug = JSON.stringify(job.slug);
    await cdp.eval(`(() => {
      const link = [...document.querySelectorAll(".td-breadcrumb__text a")]
        .find(a => (a.textContent || "").trim() === ${slug});
      if (!link) throw new Error("未找到迅雷软件目录的面包屑");
      link.click();
    })()`);
    await waitForCondition(() => cdp.eval<boolean>(`location.href === ${JSON.stringify(parentUrl)}`),
      10_000, "返回迅雷软件目录超时", 400, ctx.isStopping);
    await waitForFolderListSettled(cdp, ctx.isStopping);
  };
  await enter(job.version);
  await verifyPath(job.folder);
  const readVisibleNames = () => cdp.eval<string[]>(`[...document.querySelectorAll("li.normal-item a[title]")]
    .map(a => a.getAttribute("title")).filter(Boolean)`);
  const files = await readVisibleNames();
  if (!job.fileNames.every((name) => files.some((file) => matchesUploadedFileName(file, name)))) {
    throw new Error("迅雷当前版本目录缺少已发布的安装包");
  }

  await returnToParent();
  const visible = await readVisibleNames();
  const candidates = selectRetiredMirrorVersions(job, [...visible, ...job.retiredVersions]);
  const retired: string[] = [];
  for (const version of candidates) {
    await verifyPath(parent);
    if (!await findItemInListWithScroll(cdp, version, ctx.isStopping)) {
      if (job.retiredVersions.includes(version)) retired.push(version);
      continue;
    }
    // 先进入目标确认它确实是同一软件下的版本目录。
    await openExistingFolder(cdp, version, ctx);
    await verifyPath(`${parent}/${version}`);
    await returnToParent();
    if (!await findItemInListWithScroll(cdp, version, ctx.isStopping) || !await checkCurrent(version)) {
      throw new Error("迅雷目录或线上当前版本已变化");
    }
    const encoded = JSON.stringify(version);
    await cdp.eval(`(() => {
      const rows = [...document.querySelectorAll("li.normal-item")]
        .filter(row => row.querySelector("a[title]")?.getAttribute("title") === ${encoded});
      const button = rows.length === 1 && rows[0].querySelector("a.xlp-action-trash:not(.trash-btn)");
      if (!button) throw new Error("无法定位唯一的迅雷回收站操作");
      button.click();
    })()`);
    await waitForCondition(
      () => cdp.eval<boolean>(`(() => {
        const dialog = [...document.querySelectorAll(".message-box")]
          .find(el => el.getClientRects().length &&
            (el.querySelector("p.content")?.textContent || "").includes("放入云盘回收站将自动保留"));
        const confirm = dialog?.querySelector("#pc-delete-files .btn-group button.btn-confirm");
        if (!confirm || !confirm.getClientRects().length || confirm.disabled) return false;
        confirm.click();
        return true;
      })()`),
      5_000, "未出现可确认的迅雷回收站提示", 300, ctx.isStopping,
    ).catch(async (error) => {
      await cdp.eval(`(() => {
        const dialog = [...document.querySelectorAll(".message-box")]
          .find(el => el.getClientRects().length && (el.textContent || "").includes("确认删除所选文件/文件夹"));
        dialog?.querySelector("#pc-delete-files .btn-group button.btn-default")?.click();
      })()`).catch(() => {});
      throw error;
    });
    await waitForCondition(
      async () => !(await readVisibleNames()).includes(version),
      10_000, "迅雷旧目录仍可见", 400, ctx.isStopping,
    );
    await waitForFolderListSettled(cdp, ctx.isStopping);
    if (await findItemInListWithScroll(cdp, version, ctx.isStopping)) throw new Error("迅雷旧目录仍可见");
    retired.push(version);
  }
  if (retired.length) console.error(`[xunlei-browser] 已将 ${job.slug} 的旧版移入回收站：${retired.join("、")}`);
  return retired;
}

async function fetchJson<T>(
  site: string,
  pathname: string,
  options?: {
    isStopping?: () => boolean;
    maxAttempts?: number;
    timeoutMs?: number;
    onRetry?: (attempt: number, maxAttempts: number, reason: string) => void;
  },
): Promise<T> {
  return fetchSiteJsonWithRetry<T>(
    new URL(pathname, site),
    {},
    {
      label: pathname,
      timeoutMs: options?.timeoutMs ?? 20_000,
      maxAttempts: options?.maxAttempts ?? 3,
      baseDelayMs: 1_500,
      isStopping: options?.isStopping,
      onRetry: options?.onRetry,
    },
  );
}

export function getDefaultXunleiProfileDir(): string {
  return (
    process.env.XUNLEI_PROFILE_DIR?.trim() ||
    path.join(os.homedir(), ".config", "openpick", "xunlei-chrome-profile")
  );
}

export interface XunleiSweepHooks {
  onLog?: (level: "info" | "warn" | "error", message: string) => void;
  onTargets?: (slugs: string[]) => void;
  onItemStatus?: (
    slug: string,
    status: "pending" | "running" | "done" | "skipped" | "failed",
    detail?: string,
    xunleiUrl?: string,
  ) => void;
  onAuthState?: (state: "idle" | "checking" | "logged_in" | "recovering" | "challenge" | "error", detail?: string) => void;
  onChallenge?: (reason: string) => void;
  /** 桌面应用内置模式：直接在进程内使用同浏览器 CDP 自动登录，无需外部 bun/agy 进程 */
  useInProcessAutoLogin?: boolean;
  /** 自定义浏览器适配器（Electron 桌面端通过内置 BrowserWindow + webContents.debugger 实现，彻底消除外部 Chrome / 9229 依赖） */
  browserAdapter?: XunleiBrowserAdapter;
}

/**
 * 打开（或置顶）持久化迅雷 Chrome 登录窗口（仅 CLI 外部 Chrome 模式使用）：
 * 若目标 CDP 端口已存在 Chrome 实例，直接导航并置顶标签；否则以同一 Profile 启动 Chrome。
 */
export async function openXunleiLoginWindow(
  profileDir = getDefaultXunleiProfileDir(),
  onLog?: (level: "info" | "warn" | "error", message: string) => void,
): Promise<{ alreadyRunning: boolean; cdpHttpBase: string }> {
  const log = onLog ?? ((_level, msg) => console.error(`[xunlei-browser] ${msg}`));
  const cdpPort = Number(process.env.XUNLEI_CDP_PORT ?? DEFAULT_CDP_PORT) || DEFAULT_CDP_PORT;
  const cdpHttpBase = `http://127.0.0.1:${cdpPort}`;

  try {
    const wsUrl = await resolvePageWsUrl(cdpHttpBase);
    const cdp = await connectWebSocketPageCdp(wsUrl, cdpHttpBase);
    try {
      await cdp.call("Page.bringToFront").catch(() => {});
      await bringXunleiChromeToFrontOnMac(cdpHttpBase).catch(() => {});
      const href = await cdp.eval<string>("location.href").catch(() => "");
      if (!href.startsWith("https://pan.xunlei.com/")) {
        await cdp.call("Page.navigate", { url: "https://pan.xunlei.com/" }).catch(() => {});
      }
      log("info", `已置顶正在运行的持久化迅雷 Chrome 窗口 (${cdpHttpBase})`);
      return { alreadyRunning: true, cdpHttpBase };
    } finally {
      cdp.close();
    }
  } catch {
    // No active Chrome on CDP port; spawn persistent profile browser detached so user can sign in freely
  }

  const browserBin = findBrowserBinary();
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  log("info", `正在打开持久化迅雷 Chrome 登录窗口 (${profileDir})...`);
  const browser = spawn(
    browserBin,
    [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${cdpPort}`,
      "--remote-debugging-address=127.0.0.1",
      "--no-first-run",
      "--no-default-browser-check",
      "https://pan.xunlei.com/",
    ],
    { stdio: "ignore", detached: true },
  );
  browser.unref();
  return { alreadyRunning: false, cdpHttpBase };
}

async function runLoginMode(profileDir: string): Promise<void> {
  const browserBin = findBrowserBinary();
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  console.error(`[xunlei-browser] 正在打开持久化 Chrome 登录窗口，请在浏览器内完成登录（完成后关闭窗口即可）：`);
  const browser = spawn(
    browserBin,
    [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${DEFAULT_CDP_PORT}`,
      "--remote-debugging-address=127.0.0.1",
      "--no-first-run",
      "--no-default-browser-check",
      "https://pan.xunlei.com/",
    ],
    { stdio: "inherit" },
  );
  await new Promise<void>((resolve) => browser.once("exit", () => resolve()));
}

async function sleepAbortable(ms: number, isStopping: () => boolean): Promise<void> {
  const step = 1_000;
  let remaining = ms;
  while (remaining > 0 && !isStopping()) {
    await sleep(Math.min(step, remaining));
    remaining -= step;
  }
}

export async function runXunleiBrowserSweep(
  args: string[],
  opts: XunleiCliOptions,
  site: string,
  token: string | undefined,
  profileDir: string,
  isStopping: () => boolean,
  onCompleted?: () => void,
  hooks?: XunleiSweepHooks,
): Promise<{ completed: number; total: number }> {
  const log = (level: "info" | "warn" | "error", msg: string) => {
    hooks?.onLog?.(level, msg);
    if (!hooks?.onLog) console.error(`[xunlei-browser] ${msg}`);
  };

  let slugs: string[] | null = null;
  if (opts.all && token) {
    try {
      const workerListRes = await fetchSiteWithRetry(
        new URL("/api/worker/software?published=true&mirror=missing_xunlei&hasMirrorPackages=true&limit=200", site),
        {
          headers: { Authorization: `Bearer ${token}` },
        },
        {
          label: "/api/worker/software",
          timeoutMs: 25_000,
          maxAttempts: 3,
          baseDelayMs: 1_500,
          isStopping,
          onRetry: (attempt, max, reason) =>
            log("warn", `拉取迅雷待上传队列临时失败 (${reason})，重试 (${attempt}/${max})...`),
        },
      );
      if (workerListRes.ok) {
        const data = (await workerListRes.json()) as { items?: Array<{ slug?: string; packageCount?: number }> };
        if (Array.isArray(data.items)) {
          slugs = data.items
            .filter((entry) => entry.packageCount === undefined || entry.packageCount > 0)
            .map((entry) => entry.slug?.trim() ?? "")
            .filter(Boolean)
            .map((raw) => slugSchema.parse(raw));
        }
      }
    } catch {
      // Fall back to public catalog endpoints below
    }
  }
  if (slugs === null) {
    slugs = await resolveXunleiTargets(args, (pathname) =>
      fetchJson<{ items: Array<{ slug: string }> }>(site, pathname, {
        isStopping,
        onRetry: (attempt, max, reason) =>
          log("warn", `拉取目录列表 ${pathname} 临时失败 (${reason})，重试 (${attempt}/${max})...`),
      }),
    );
  }
  hooks?.onTargets?.(slugs);
  const cleanupConnection = { siteUrl: site, workerToken: token };
  const cleanupQueued = opts.publish && opts.all && Boolean(token) && !isStopping() &&
    await hasRemoteXunleiCleanup(cleanupConnection).catch(() => false);
  if (!slugs.length && !cleanupQueued) {
    if (opts.all) {
      log("info", "当前所有已发布软件均已存在迅雷网盘链接，本轮无需同步。");
      return { completed: 0, total: 0 };
    }
    throw new Error(
      "Usage: bun --env-file=.env scripts/xunlei-browser-sync.ts <slug...|--all|--login> [--publish] [--daemon] [--interval-ms=1800000] [--keep-files]",
    );
  }

  const browserAdapter = hooks?.browserAdapter;
  const isEmbeddedElectron = browserAdapter?.mode === "electron-embedded";
  let cdp: XunleiCdpClient | undefined;
  let activeSession: XunleiBrowserSession | undefined;
  let cdpHttpBase = "";
  let browserLabel = "";
  let ownedBrowser: ChildProcess | undefined;
  let completed = 0;
  let consecutiveUploadTimeouts = 0;
  let consecutiveItemFailures = 0;
  let agyLoginRecoveries = 0;

  const challengeCtx: ChallengeContext = {
    windowHint: isEmbeddedElectron ? "内置迅雷窗口" : "Chrome 窗口",
    isStopping,
    onChallengeDetected: async (reason) => {
      hooks?.onAuthState?.("challenge", reason);
      if (activeSession?.bringToFront) {
        await activeSession.bringToFront().catch(() => {});
      } else if (browserAdapter) {
        await browserAdapter.bringToFront().catch(() => {});
      }
      hooks?.onChallenge?.(reason);
    },
    onChallengeResolved: () => {
      hooks?.onAuthState?.("logged_in", `已完成安全验证，继续同步 (${browserLabel})`);
      log("info", "安全验证已解除，继续迅雷同步任务。");
    },
  };

  const releaseActiveCdp = async () => {
    cdp?.close();
    cdp = undefined;
    if (activeSession) {
      const s = activeSession;
      activeSession = undefined;
      await s.release?.();
    }
  };

  const connectEmbeddedPage = async () => {
    const session = await browserAdapter!.connectPage();
    const client = new XunleiCdpClient(session.transport);
    await client.enableDomains(["Runtime", "DOM", "Network"]);
    activeSession = session;
    cdp = client;
    browserLabel = session.label;
  };

  const recoverAuthOnSameBrowser = async (reason: string): Promise<void> => {
    if (agyLoginRecoveries >= MAX_AGY_LOGIN_RECOVERIES_PER_SWEEP) {
      hooks?.onAuthState?.("error", reason);
      throw new Error(`本轮已触发 ${agyLoginRecoveries} 次自动登录协助仍无法维持登录态：${reason}`);
    }
    agyLoginRecoveries++;
    const timeoutMs = parseAgyLoginTimeoutMs();
    const targetDesc = isEmbeddedElectron ? `内置迅雷窗口 (${browserLabel})` : `同一 Chrome (${cdpHttpBase})`;
    hooks?.onAuthState?.("recovering", `检测到登录过期，正在${targetDesc}恢复登录...`);
    log("warn", `检测到迅雷登录过期（${reason}），保持${targetDesc}运行并自动恢复登录...`);
    // 仅断开当前 CDP 会话，严禁销毁内置窗口或关闭 ownedBrowser，保证登录与上传任务共用同一个浏览器实例
    await releaseActiveCdp();
    if (browserAdapter) {
      await recoverXunleiLoginOnSameBrowser({
        browserAdapter,
        timeoutMs,
        isStopping,
        onLog: log,
        onChallenge: (challengeReason) => {
          hooks?.onAuthState?.("challenge", challengeReason);
          hooks?.onChallenge?.(challengeReason);
        },
      });
    } else if (hooks?.useInProcessAutoLogin) {
      await recoverXunleiLoginOnSameBrowser({
        cdpHttpBase,
        timeoutMs,
        isStopping,
        onLog: log,
        onChallenge: (challengeReason) => {
          hooks?.onAuthState?.("challenge", challengeReason);
          hooks?.onChallenge?.(challengeReason);
        },
      });
    } else {
      await invokeAgyXunleiLoginRecovery({
        cdpHttpBase,
        profileDir,
        timeoutMs,
        isStopping,
      });
    }
    if (isStopping()) return;
    // 严格重连同一个浏览器实例，确保登录态与上传任务共用同一会话
    if (browserAdapter) {
      await connectEmbeddedPage();
    } else {
      const wsUrl = await resolvePageWsUrl(cdpHttpBase);
      cdp = await connectWebSocketPageCdp(wsUrl, cdpHttpBase);
    }
    await ensureOnPanRoot(cdp!, challengeCtx);
    hooks?.onAuthState?.("logged_in", `${targetDesc} 登录态已恢复`);
    log("info", `${targetDesc} 登录态恢复并核验通过，继续同步任务。`);
  };

  try {
    if (browserAdapter) {
      hooks?.onAuthState?.("checking", "正在连接 Electron 内置迅雷窗口并检查登录态...");
      await connectEmbeddedPage();
    } else {
      hooks?.onAuthState?.("checking", "正在连接持久化 Chrome 并检查迅雷登录态...");
      const conn = await openOrAttachXunleiPage(profileDir);
      cdp = conn.cdp;
      cdpHttpBase = conn.cdpHttpBase;
      browserLabel = conn.cdpHttpBase;
      ownedBrowser = conn.ownedBrowser;
    }

    // 下载安装包前先预检登录态；若已过期立即用同一个浏览器触发登录恢复
    try {
      await ensureOnPanRoot(cdp!, challengeCtx);
      hooks?.onAuthState?.("logged_in", `已连接 ${browserLabel}`);
    } catch (error) {
      if (error instanceof XunleiAuthRequiredError) {
        await recoverAuthOnSameBrowser(error.message);
      } else {
        throw error;
      }
    }

    if (cleanupQueued) {
      try {
        await runMirrorCleanupJobs(cleanupConnection, "xunlei",
          (job, checkCurrent) => cleanupXunleiFolders(cdp!, challengeCtx, job, checkCurrent), isStopping);
      } catch (error) {
        log("warn", `迅雷旧目录清理暂不可用，下轮重试：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    for (let index = 0; index < slugs.length; index++) {
      const slug = slugs[index]!;
      if (isStopping()) break;

      // 常驻全量模式下，近期反复失败/超时的软件先冷却跳过，避免每轮开局白等 20 分钟阻塞队列
      if (opts.daemon && opts.all) {
        const cooldown = getXunleiSlugCooldown(slug);
        if (cooldown) {
          const remainMin = Math.max(1, Math.ceil(cooldown.remainingMs / 60_000));
          hooks?.onItemStatus?.(slug, "skipped", `失败冷却中（剩余约 ${remainMin} 分钟）：${cooldown.reason}`);
          log("info", `冷却跳过 ${slug}（剩余约 ${remainMin} 分钟，上次原因：${cooldown.reason}）`);
          continue;
        }
      }

      const detailPath = `/api/software/${slug}`;
      hooks?.onItemStatus?.(slug, "running", `(${index + 1}/${slugs.length}) 读取软件与安装包信息`);
      let item: Software;
      let packages: SoftwarePackage[];
      try {
        const detail = await fetchJson<{ item: Software; packages: SoftwarePackage[] }>(site, detailPath, {
          isStopping,
          onRetry: (attempt, max, reason) => {
            hooks?.onItemStatus?.(slug, "running", `拉取详情临时超时/失败，重试 (${attempt}/${max})...`);
            log("warn", `拉取 ${slug} 详情临时失败 (${reason})，重试 (${attempt}/${max})...`);
          },
        });
        item = detail.item;
        packages = detail.packages;
      } catch (error) {
        if (!opts.daemon) throw error;
        const msg = error instanceof Error ? error.message : String(error);
        hooks?.onItemStatus?.(slug, "skipped", `拉取详情失败，下轮重试: ${msg}`);
        log("warn", `跳过 ${slug}（拉取软件详情暂时失败，下轮重试）：${msg}`);
        continue;
      }

      const selected = selectMirrorPackages(packages.filter((pkg) => pkg.version === item.version));
      if (!selected.length || selected.some((pkg) => !SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName))) {
        hooks?.onItemStatus?.(slug, "skipped", "当前版本没有可同步的安装包");
        log("info", `跳过 ${slug}：当前版本没有可同步的安装包`);
        continue;
      }
      const missingSource = opts.daemon && opts.all ? getMissingPackageSource(slug) : undefined;
      if (missingSource?.version === item.version && selected.some((pkg) => missingSource.urls.has(pkg.officialUrl))) {
        const remainingHours = Math.max(1, Math.ceil((missingSource.expiresAt - Date.now()) / 3_600_000));
        hooks?.onItemStatus?.(slug, "skipped", `安装包直链失效，冷却中（剩余约 ${remainingHours} 小时）`);
        continue;
      }

      const stageRoot = await mkdtemp(path.join(os.tmpdir(), `xunlei-browser-${slug}-`));
      const versionDir = path.join(stageRoot, slug, item.version);
      await mkdir(versionDir, { recursive: true });

      const packageHashes: Array<{ version: string; fileName: string; sha256: string }> = [];
      const localFilePathsByName = new Map<string, string>();
      const fileSizesByName = new Map<string, number>();
      const cacheLeases: CachedPackageLease[] = [];

      try {
        log("info", `(${index + 1}/${slugs.length}) 获取并校验 ${slug} ${item.version} (${selected.length} 个包)...`);
        try {
          for (let pkgIdx = 0; pkgIdx < selected.length; pkgIdx++) {
            const pkg = selected[pkgIdx]!;
            if (isStopping()) break;
            hooks?.onItemStatus?.(
              slug,
              "running",
              `获取校验 (${pkgIdx + 1}/${selected.length}) ${pkg.fileName}`,
            );
            const lease = await acquireCachedPackage(pkg.officialUrl, pkg.sha256, {
              fileName: pkg.fileName,
              downloader: downloadAndHashPackage,
            });
            cacheLeases.push(lease);
            const localPath = path.join(versionDir, pkg.fileName);
            materializeCachedFileToPath(lease.filePath, localPath);
            packageHashes.push({ version: pkg.version, fileName: pkg.fileName, sha256: lease.sha256 });
            localFilePathsByName.set(pkg.fileName, localPath);
            fileSizesByName.set(pkg.fileName, lease.size);
            log(
              "info",
              `  ✓ ${pkg.fileName} (${(lease.size / (1024 * 1024)).toFixed(1)} MB${lease.fromCache ? ", 命中本地缓存" : ""})`,
            );
          }
        } catch (error) {
          if (!opts.daemon) throw error;
          const msg = error instanceof Error ? error.message : String(error);
          const sourceCooldown = recordMissingPackageSource(slug, item.version, error);
          if (sourceCooldown > 0) {
            hooks?.onItemStatus?.(slug, "skipped", `安装包直链失效，已暂停下载：${msg}`);
            log("warn", `跳过 ${slug}（安装包直链失效，等待版本巡检）：${msg}`);
            continue;
          }
          if (msg.includes("安装包体积超过")) {
            markXunleiSlugCooldown(slug, 24 * 60 * 60_000, "安装包超过 500 MB 上限");
            hooks?.onItemStatus?.(slug, "skipped", "安装包超过 500 MB 上限，已跳过");
            log("info", `跳过 ${slug}（${msg}）`);
            continue;
          }
          hooks?.onItemStatus?.(slug, "skipped", `GitHub 下载失败，下轮重试: ${msg}`);
          log("warn", `跳过 ${slug}（GitHub 下载暂时失败，未触达迅雷，下轮重试）：${msg}`);
          continue;
        }
        if (isStopping()) break;

        let xunleiUrl = "";
        let skippedCurrentItem = false;
        for (let authAttempt = 0; authAttempt < 2; authAttempt++) {
          if (isStopping()) break;
          try {
            hooks?.onItemStatus?.(slug, "running", `准备迅雷目录 /oss-index/${slug}/${item.version}`);
            await ensureOnPanRoot(cdp!, challengeCtx);
            await enterOrCreateFolder(cdp!, "oss-index", challengeCtx);
            await enterOrCreateFolder(cdp!, slug, challengeCtx);
            await enterOrCreateFolder(cdp!, item.version, challengeCtx);
            hooks?.onItemStatus?.(slug, "running", `上传 ${selected.length} 个安装包至迅雷网盘...`);
            await uploadFilesIntoCurrentFolder(
              cdp!,
              selected.map((pkg) => pkg.fileName),
              localFilePathsByName,
              fileSizesByName,
              challengeCtx,
            );
            consecutiveUploadTimeouts = 0;
            hooks?.onItemStatus?.(slug, "running", "正在创建并捕获迅雷分享链接...");
            xunleiUrl = await shareChildFolderAndCaptureUrl(cdp!, slug, item.version, challengeCtx);
            break;
          } catch (error) {
            if (error instanceof XunleiStoppedError || isStopping()) {
              break;
            }
            if (error instanceof XunleiAuthRequiredError && authAttempt === 0) {
              await recoverAuthOnSameBrowser(error.message);
              continue;
            }
            if (error instanceof XunleiAuthRequiredError || error instanceof XunleiChallengeError) {
              hooks?.onItemStatus?.(slug, "failed", error.message);
              throw error;
            }
            if (error instanceof XunleiFolderVisibilityError && opts.daemon) {
              markXunleiSlugCooldown(slug, XUNLEI_ITEM_FAILURE_COOLDOWN_MS, error.message);
              hooks?.onItemStatus?.(slug, "failed", `${error.message}（已冷却 1 小时，继续后续）`);
              log("warn", `跳过 ${slug}（${error.message}；继续后续软件）`);
              skippedCurrentItem = true;
              break;
            }
            if (error instanceof XunleiUploadTimeoutError && opts.daemon) {
              consecutiveUploadTimeouts++;
              consecutiveItemFailures++;
              markXunleiSlugCooldown(slug, XUNLEI_UPLOAD_FAILURE_COOLDOWN_MS, "上传超时");
              if (consecutiveUploadTimeouts >= MAX_CONSECUTIVE_UPLOAD_TIMEOUTS) {
                throw new Error(`连续 ${consecutiveUploadTimeouts} 次迅雷网页上传超时：${error.message}`);
              }
              hooks?.onItemStatus?.(
                slug,
                "failed",
                `上传超时（${consecutiveUploadTimeouts}/${MAX_CONSECUTIVE_UPLOAD_TIMEOUTS}），已冷却 2 小时并继续后续`,
              );
              log(
                "warn",
                `跳过 ${slug}（${error.message}；已冷却 2 小时，刷新页面继续后续软件，当前连续超时 ${consecutiveUploadTimeouts}/${MAX_CONSECUTIVE_UPLOAD_TIMEOUTS}）`,
              );
              await cdp!.call("Page.reload", { ignoreCache: false }).catch(() => {});
              await sleepAbortable(2_000, isStopping);
              skippedCurrentItem = true;
              break;
            }
            if (opts.daemon) {
              const msg = error instanceof Error ? error.message : String(error);
              consecutiveItemFailures++;
              const cooldownMs =
                error instanceof XunleiUploadFailedError
                  ? XUNLEI_UPLOAD_FAILURE_COOLDOWN_MS
                  : XUNLEI_ITEM_FAILURE_COOLDOWN_MS;
              markXunleiSlugCooldown(slug, cooldownMs, msg.slice(0, 80));
              hooks?.onItemStatus?.(
                slug,
                "failed",
                `${msg}（已冷却 ${Math.round(cooldownMs / 3_600_000)} 小时，继续后续）`,
              );
              if (consecutiveItemFailures >= MAX_CONSECUTIVE_ITEM_FAILURES) {
                throw new Error(`连续 ${consecutiveItemFailures} 款软件同步失败（最后失败 ${slug}）：${msg}`);
              }
              log(
                "warn",
                `单条跳过 ${slug}（连续失败 ${consecutiveItemFailures}/${MAX_CONSECUTIVE_ITEM_FAILURES}，刷新页面继续后续软件）：${msg}`,
              );
              await cdp!.call("Page.reload", { ignoreCache: false }).catch(() => {});
              await sleepAbortable(2_000, isStopping);
              skippedCurrentItem = true;
              break;
            }
            hooks?.onItemStatus?.(slug, "failed", error instanceof Error ? error.message : String(error));
            throw error;
          }
        }
        if (isStopping()) break;
        if (skippedCurrentItem || !xunleiUrl) continue;
        log("info", `已自动创建并捕获迅雷分享链接：${xunleiUrl}`);

        const payload = {
          action: "xunlei" as const, slug, xunleiUrl, packageHashes,
          managedFolder: `/oss-index/${slug}/${item.version}`,
        };
        if (opts.publish) {
          hooks?.onItemStatus?.(slug, "running", "正在回写线上并核对分享链接...");
          try {
            const ingestRes = await fetchSiteWithRetry(
              new URL("/api/worker/ingest", site),
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${token}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify(payload),
              },
              {
                label: `/api/worker/ingest (xunlei:${slug})`,
                timeoutMs: 25_000,
                maxAttempts: 4,
                baseDelayMs: 2_000,
                isStopping,
                onRetry: (attempt, max, reason) => {
                  hooks?.onItemStatus?.(slug, "running", `回写线上临时失败，重试 (${attempt}/${max})...`);
                  log("warn", `回写 ${slug} 迅雷链接临时失败 (${reason})，重试 (${attempt}/${max})...`);
                },
              },
            );
            if (!ingestRes.ok) {
              const errBody = await ingestRes.text().catch(() => "");
              throw new Error(`发布迅雷链接失败 HTTP ${ingestRes.status}${errBody ? `: ${errBody}` : ""}`);
            }

            const verified = await fetchJson<{ item: Software; packages: SoftwarePackage[] }>(site, detailPath, {
              isStopping,
              onRetry: (attempt, max, reason) => {
                hooks?.onItemStatus?.(slug, "running", `核对线上详情临时失败，重试 (${attempt}/${max})...`);
                log("warn", `核对 ${slug} 线上链接临时失败 (${reason})，重试 (${attempt}/${max})...`);
              },
            });
            const publishedMap = new Map(
              verified.packages.filter((pkg) => pkg.version === item.version).map((pkg) => [pkg.fileName, pkg.xunleiUrl]),
            );
            if (
              verified.item.xunleiUrl !== xunleiUrl ||
              selected.some((pkg) => publishedMap.get(pkg.fileName) !== xunleiUrl)
            ) {
              throw new Error("线上详情与刚发布的迅雷链接不一致");
            }
            log("info", `线上已发布并核对通过：${slug} (${selected.length} 个包)`);
          } catch (error) {
            if (!opts.daemon) throw error;
            const msg = error instanceof Error ? error.message : String(error);
            consecutiveItemFailures++;
            markXunleiSlugCooldown(slug, XUNLEI_ITEM_FAILURE_COOLDOWN_MS, msg.slice(0, 80));
            hooks?.onItemStatus?.(slug, "failed", `回写线上失败，稍后重试: ${msg}`);
            log("warn", `跳过 ${slug}（回写线上暂时失败，继续后续软件）：${msg}`);
            if (consecutiveItemFailures >= MAX_CONSECUTIVE_ITEM_FAILURES) {
              throw new Error(`连续 ${consecutiveItemFailures} 款软件同步/发布失败：${msg}`);
            }
            continue;
          }
        }

        consecutiveItemFailures = 0;
        consecutiveUploadTimeouts = 0;
        clearXunleiSlugCooldown(slug);
        completed++;
        hooks?.onItemStatus?.(slug, "done", `已发布 ${selected.length} 个包`, xunleiUrl);
        onCompleted?.();
        if (!hooks?.onLog) console.log(JSON.stringify(payload));
        if (index + 1 < slugs.length && !isStopping()) {
          await sleepAbortable(BETWEEN_ITEMS_DELAY_MS, isStopping);
        }
      } finally {
        for (const lease of cacheLeases) {
          lease.release();
        }
        if (!opts.keepFiles) {
          await rm(stageRoot, { recursive: true, force: true });
        } else {
          log("info", `已保留下载目录：${versionDir}`);
        }
      }
    }
    if (completed > 0 && opts.publish && opts.all && Boolean(token) && !isStopping() &&
        await hasRemoteXunleiCleanup(cleanupConnection).catch(() => false)) {
      try {
        await runMirrorCleanupJobs(cleanupConnection, "xunlei",
          (job, checkCurrent) => cleanupXunleiFolders(cdp!, challengeCtx, job, checkCurrent), isStopping);
      } catch (error) {
        log("warn", `迅雷同步后旧目录清理暂不可用，下轮重试：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { completed, total: slugs.length };
  } catch (error) {
    if (error instanceof XunleiStoppedError || isStopping()) {
      return { completed, total: slugs.length };
    }
    throw error;
  } finally {
    await releaseActiveCdp();
    if (ownedBrowser && ownedBrowser.exitCode === null) {
      ownedBrowser.kill("SIGTERM");
    }
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const opts = parseXunleiCliOptions(args);
  const profileDir = getDefaultXunleiProfileDir();

  if (opts.login) {
    await runLoginMode(profileDir);
    return 0;
  }

  const site = process.env.SITE_URL?.trim();
  if (!site) throw new Error("缺少 SITE_URL");
  const token = process.env.WORKER_TOKEN?.trim();
  if (opts.publish && !token) throw new Error("使用 --publish 时必须配置 WORKER_TOKEN");

  let stopping = false;
  const onSignal = (sig: string) => {
    console.error(`[xunlei-browser] 收到 ${sig}，正在安全停止迅雷同步任务...`);
    stopping = true;
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  let totalCompleted = 0;
  try {
    do {
      const { completed } = await runXunleiBrowserSweep(args, opts, site, token, profileDir, () => stopping, () => {
        totalCompleted++;
      });
      if (!opts.daemon || stopping) break;
      console.error(
        `[xunlei-browser] 本轮完成 ${completed} 款（累计 ${totalCompleted} 款），${Math.round(opts.intervalMs / 1000)}s 后进行下一轮检查...`,
      );
      await sleepAbortable(opts.intervalMs, () => stopping);
    } while (!stopping);
    return 0;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(
      `[xunlei-browser] 迅雷网盘同步失败，已仅停止迅雷任务（累计完成 ${totalCompleted}；退出码 ${XUNLEI_FATAL_EXIT_CODE}，不影响主 Worker 的 123云盘 / 百度网盘 / 版本更新）：${msg}`,
    );
    return XUNLEI_FATAL_EXIT_CODE;
  }
}

export async function runXunleiBrowserCli(): Promise<void> {
  try {
    const exitCode = await main();
    process.exitCode = exitCode;
    setTimeout(() => process.exit(exitCode), 200);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 200);
  }
}

const pmExecPath = process.env.pm_exec_path;
const isEntrypoint =
  (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) ||
  (Boolean(pmExecPath) && import.meta.url === pathToFileURL(path.resolve(pmExecPath!)).href);
if (isEntrypoint) {
  void runXunleiBrowserCli();
}
