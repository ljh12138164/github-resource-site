import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { selectMirrorPackages } from "../shared/mirror-packages.ts";
import { slugSchema, xunleiShareUrlSchema, type Software, type SoftwarePackage } from "../shared/software.ts";
import { SAFE_PACKAGE_FILE_NAME_RE } from "../shared/worker.ts";
import { downloadAndHashPackage } from "../worker/baidu.ts";

const XUNLEI_SHARE_API_RE = /^https:\/\/api-pan\.xunlei\.com\/drive\/v1\/share(?:\?|$)/;
const XUNLEI_SHARE_URL_IN_TEXT_RE = /https:\/\/pan\.xunlei\.com\/s\/[^\s"'<>]+/i;
const PASS_CODE_IN_TEXT_RE = /(?:提取码|访问码|密码|pwd)\s*[:：=]?\s*([A-Za-z0-9]{4,8})/i;
const DEFAULT_CDP_PORT = 9229;
const UPLOAD_TIMEOUT_MS = 20 * 60_000;
const DEFAULT_DAEMON_INTERVAL_MS = 30 * 60_000;
const BETWEEN_ITEMS_DELAY_MS = 5_000;
export const XUNLEI_FATAL_EXIT_CODE = 78;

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

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

interface CdpPageTarget {
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

class PageCdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }>();
  private eventListeners = new Set<(method: string, params: Record<string, unknown>) => void>();

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      let msg: CdpMessage;
      try {
        msg = JSON.parse(String(event.data)) as CdpMessage;
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
        else entry.resolve(msg.result ?? {});
        return;
      }
      if (msg.method) {
        for (const fn of this.eventListeners) fn(msg.method, msg.params ?? {});
      }
    });
    ws.addEventListener("close", () => {
      for (const { reject } of this.pending.values()) {
        reject(new Error("浏览器 DevTools 连接已关闭"));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl: string): Promise<PageCdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error(`无法连接 DevTools: ${wsUrl}`)), { once: true });
    });
    const client = new PageCdpClient(ws);
    await client.call("Runtime.enable");
    await client.call("DOM.enable");
    await client.call("Network.enable");
    return client;
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("浏览器连接未打开"));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  onEvent(fn: (method: string, params: Record<string, unknown>) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  async eval<T>(expression: string): Promise<T> {
    const res = await this.call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      const desc = (res.exceptionDetails as { exception?: { description?: string }; text?: string });
      throw new Error(desc.exception?.description || desc.text || "页面脚本执行异常");
    }
    return (res.result as { value?: T } | undefined)?.value as T;
  }

  close() {
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
    } catch {
      // ignore
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForCondition<T>(
  check: () => Promise<T | null | undefined | false>,
  timeoutMs: number,
  timeoutMessage: string,
  pollMs = 400,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await sleep(pollMs);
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
  cdp: PageCdpClient;
  ownedBrowser?: ChildProcess;
}> {
  const cdpUrlOverride = process.env.XUNLEI_CDP_URL?.trim();
  const tryBases = cdpUrlOverride ? [cdpUrlOverride] : [`http://127.0.0.1:${DEFAULT_CDP_PORT}`];

  for (const base of tryBases) {
    try {
      const wsUrl = await resolvePageWsUrl(base);
      const cdp = await PageCdpClient.connect(wsUrl);
      console.error(`[xunlei-browser] 已复用运行中的持久化 Chrome (${base})`);
      return { cdp };
    } catch {
      if (cdpUrlOverride) throw new Error(`无法连接 XUNLEI_CDP_URL (${cdpUrlOverride})`);
    }
  }

  const browserBin = findBrowserBinary();
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  console.error(`[xunlei-browser] 正在启动持久化 Chrome：${browserBin}`);
  const browser = spawn(
    browserBin,
    [
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      "--no-first-run",
      "--no-default-browser-check",
      "https://pan.xunlei.com/",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const port = await waitForDevToolsHttpPort(browser);
  const wsUrl = await waitForCondition(
    async () => {
      try {
        return await resolvePageWsUrl(`http://127.0.0.1:${port}`);
      } catch {
        return null;
      }
    },
    10_000,
    "等待 Chrome 页面就绪超时",
  );
  const cdp = await PageCdpClient.connect(wsUrl);
  return { cdp, ownedBrowser: browser };
}

/** 检测是否弹出登录/扫码/验证码/安全验证（绝不尝试绕过或求解，发现立即停止迅雷任务） */
async function assertLoggedInAndNoChallenge(cdp: PageCdpClient): Promise<void> {
  const state = await cdp.eval<{
    href: string;
    hasUploadInput: boolean;
    hasFileMenu: boolean;
    challengeText: string;
  }>(`(() => {
    const bodyText = (document.body?.innerText || "").slice(0, 4000);
    const hasChallengeDialog = [...document.querySelectorAll("iframe, [class*=captcha], [class*=verify], [class*=Verify], [class*=login], [class*=Login]")]
      .some((el) => {
        if (el.offsetParent === null) return false;
        const src = (el.getAttribute?.("src") || "").toLowerCase();
        const cls = (el.className || "").toString().toLowerCase();
        return /captcha|verify|geetest|tencent|nc_|login/.test(src + " " + cls);
      });
    let challengeText = "";
    if (hasChallengeDialog) challengeText = "页面出现登录或安全验证弹窗";
    else if (/请先登录|扫码登录|账号密码登录|安全验证|滑动完成拼图|人机验证/.test(bodyText)) {
      challengeText = "页面提示需要登录或人工安全验证";
    }
    return {
      href: location.href,
      hasUploadInput: Boolean(document.querySelector('input#file[type="file"]')),
      hasFileMenu: Boolean(document.querySelector(".FileMenu__menus--HFKwO")),
      challengeText,
    };
  })()`);

  if (state.challengeText) {
    throw new Error(`迅雷网盘${state.challengeText}，请在 Chrome 窗口中手动完成后重试（绝不自动绕过验证）`);
  }
  if (!state.href.startsWith("https://pan.xunlei.com/") || !state.hasUploadInput || !state.hasFileMenu) {
    throw new Error("迅雷网盘尚未处于已登录文件列表页，请先运行 `pnpm xunlei:browser --login` 登录");
  }
}

async function ensureOnPanRoot(cdp: PageCdpClient): Promise<void> {
  const href = await cdp.eval<string>("location.href");
  if (!href.startsWith("https://pan.xunlei.com/")) {
    await cdp.call("Page.navigate", { url: "https://pan.xunlei.com/" });
    await sleep(2_000);
  }
  await waitForCondition(
    async () => {
      const ready = await cdp.eval<boolean>(
        `Boolean(document.querySelector('input#file[type="file"]') && document.querySelector(".FileMenu__menus--HFKwO"))`,
      );
      if (ready) return true;
      await assertLoggedInAndNoChallenge(cdp).catch((e) => {
        if (String(e).includes("手动完成")) throw e;
      });
      return false;
    },
    15_000,
    "等待迅雷网盘主界面加载超时（可能未登录或会话已过期）",
  );
  await assertLoggedInAndNoChallenge(cdp);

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
  );
  await sleep(600);
}

async function enterOrCreateFolder(cdp: PageCdpClient, folderName: string): Promise<void> {
  await assertLoggedInAndNoChallenge(cdp);
  const encoded = JSON.stringify(folderName);

  const exists = await cdp.eval<boolean>(`(() => {
    return [...document.querySelectorAll("li.normal-item a[title]")]
      .some((a) => a.getAttribute("title") === ${encoded});
  })()`);

  if (!exists) {
    console.error(`[xunlei-browser] 创建目录：${folderName}`);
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
    );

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

    await waitForCondition(
      async () => {
        await assertLoggedInAndNoChallenge(cdp);
        return cdp.eval<boolean>(`(() => {
          return [...document.querySelectorAll("li.normal-item a[title]")]
            .some((a) => a.getAttribute("title") === ${encoded});
        })()`);
      },
      15_000,
      `等待迅雷目录出现超时：${folderName}`,
    );
  }

  // Click into folder
  await cdp.eval(`(() => {
    const link = [...document.querySelectorAll("li.normal-item a[title]")]
      .find((a) => a.getAttribute("title") === ${encoded});
    if (!link) throw new Error("未找到目录入口：" + ${encoded});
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
  );
  await sleep(700);
}

async function uploadFilesIntoCurrentFolder(
  cdp: PageCdpClient,
  expectedFileNames: string[],
  localFilePathsByName: Map<string, string>,
): Promise<void> {
  await assertLoggedInAndNoChallenge(cdp);
  const existing = await cdp.eval<string[]>(
    `[...document.querySelectorAll("li.normal-item a[title]")].map((a) => a.getAttribute("title") || "")`,
  );
  const existingSet = new Set(existing);
  const missingNames = expectedFileNames.filter((name) => !existingSet.has(name));

  if (!missingNames.length) {
    console.error(`[xunlei-browser] 当前目录已存在全部 ${expectedFileNames.length} 个目标文件，跳过上传`);
    return;
  }

  const filesToUpload = missingNames.map((name) => localFilePathsByName.get(name)!);
  console.error(`[xunlei-browser] 通过网页上传 ${filesToUpload.length} 个文件：${missingNames.join(", ")}`);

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

  // Wait until every expected file appears in the folder list with a non-placeholder size
  const expectedJson = JSON.stringify(expectedFileNames);
  await waitForCondition(
    async () => {
      await assertLoggedInAndNoChallenge(cdp);
      return cdp.eval<boolean>(`(() => {
        const expected = ${expectedJson};
        const rows = [...document.querySelectorAll("li.normal-item")];
        const readyNames = new Set(
          rows
            .map((li) => ({
              name: li.querySelector("a[title]")?.getAttribute("title") || "",
              size: (li.querySelector('[class*="SourceListItem__size"]')?.textContent || "").trim(),
            }))
            .filter((r) => r.name && r.size && r.size !== "-")
            .map((r) => r.name),
        );
        return expected.every((name) => readyNames.has(name));
      })()`);
    },
    UPLOAD_TIMEOUT_MS,
    `等待迅雷网页上传完成超时（目标文件：${missingNames.join(", ")}）`,
    1_500,
  );
  console.error(`[xunlei-browser] 文件上传完成并已在目录中可见`);
}

async function shareChildFolderAndCaptureUrl(
  cdp: PageCdpClient,
  parentFolderName: string,
  childFolderName: string,
): Promise<string> {
  await assertLoggedInAndNoChallenge(cdp);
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
    () =>
      cdp.eval<boolean>(`(() => {
        return [...document.querySelectorAll("li.normal-item a[title]")]
          .some((a) => a.getAttribute("title") === ${childEncoded});
      })()`),
    10_000,
    `返回上级目录 ${parentFolderName} 查找 ${childFolderName} 超时`,
  );
  await sleep(500);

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
        await sleep(20_000);
        await assertLoggedInAndNoChallenge(cdp);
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

async function fetchJson<T>(site: string, pathname: string): Promise<T> {
  const res = await fetch(new URL(pathname, site), { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${pathname} HTTP ${res.status}`);
  return (await res.json()) as T;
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

async function runSweep(
  args: string[],
  opts: XunleiCliOptions,
  site: string,
  token: string | undefined,
  profileDir: string,
  isStopping: () => boolean,
): Promise<{ completed: number; total: number }> {
  const slugs = await resolveXunleiTargets(args, (pathname) =>
    fetchJson<{ items: Array<{ slug: string }> }>(site, pathname),
  );
  if (!slugs.length) {
    if (opts.all) {
      console.error("[xunlei-browser] 当前所有已发布软件均已存在迅雷网盘链接，本轮无需同步。");
      return { completed: 0, total: 0 };
    }
    throw new Error(
      "Usage: bun --env-file=.env scripts/xunlei-browser-sync.ts <slug...|--all|--login> [--publish] [--daemon] [--interval-ms=1800000] [--keep-files]",
    );
  }

  let cdp: PageCdpClient | undefined;
  let ownedBrowser: ChildProcess | undefined;
  let completed = 0;

  try {
    const conn = await openOrAttachXunleiPage(profileDir);
    cdp = conn.cdp;
    ownedBrowser = conn.ownedBrowser;

    for (const slug of slugs) {
      if (isStopping()) break;

      const detailPath = `/api/software/${slug}`;
      let item: Software;
      let packages: SoftwarePackage[];
      try {
        const detail = await fetchJson<{ item: Software; packages: SoftwarePackage[] }>(site, detailPath);
        item = detail.item;
        packages = detail.packages;
      } catch (error) {
        if (!opts.daemon) throw error;
        console.error(`[xunlei-browser] 跳过 ${slug}（拉取软件详情暂时失败，下轮重试）：${error instanceof Error ? error.message : String(error)}`);
        continue;
      }

      const selected = selectMirrorPackages(packages.filter((pkg) => pkg.version === item.version));
      if (!selected.length || selected.some((pkg) => !SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName))) {
        console.error(`[xunlei-browser] 跳过 ${slug}：当前版本没有可同步的安装包`);
        continue;
      }

      const stageRoot = await mkdtemp(path.join(os.tmpdir(), `xunlei-browser-${slug}-`));
      const versionDir = path.join(stageRoot, slug, item.version);
      await mkdir(versionDir, { recursive: true });

      const packageHashes: Array<{ version: string; fileName: string; sha256: string }> = [];
      const localFilePathsByName = new Map<string, string>();

      try {
        console.error(
          `[xunlei-browser] (${completed + 1}/${slugs.length}) 下载并校验 ${slug} ${item.version} (${selected.length} 个包)...`,
        );
        try {
          for (const pkg of selected) {
            if (isStopping()) break;
            const localPath = path.join(versionDir, pkg.fileName);
            const { sha256, size } = await downloadAndHashPackage(pkg.officialUrl, pkg.sha256, localPath);
            packageHashes.push({ version: pkg.version, fileName: pkg.fileName, sha256 });
            localFilePathsByName.set(pkg.fileName, localPath);
            console.error(`  ✓ ${pkg.fileName} (${(size / (1024 * 1024)).toFixed(1)} MB)`);
          }
        } catch (error) {
          if (!opts.daemon) throw error;
          console.error(
            `[xunlei-browser] 跳过 ${slug}（GitHub 下载暂时失败，未触达迅雷，下轮重试）：${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }
        if (isStopping()) break;

        await ensureOnPanRoot(cdp);
        await enterOrCreateFolder(cdp, "oss-index");
        await enterOrCreateFolder(cdp, slug);
        await enterOrCreateFolder(cdp, item.version);
        await uploadFilesIntoCurrentFolder(
          cdp,
          selected.map((pkg) => pkg.fileName),
          localFilePathsByName,
        );
        const xunleiUrl = await shareChildFolderAndCaptureUrl(cdp, slug, item.version);
        console.error(`[xunlei-browser] 已自动创建并捕获迅雷分享链接：${xunleiUrl}`);

        const payload = { action: "xunlei" as const, slug, xunleiUrl, packageHashes };
        if (opts.publish) {
          const ingestRes = await fetch(new URL("/api/worker/ingest", site), {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(30_000),
          });
          if (!ingestRes.ok) {
            const errBody = await ingestRes.text().catch(() => "");
            throw new Error(`发布迅雷链接失败 HTTP ${ingestRes.status}${errBody ? `: ${errBody}` : ""}`);
          }

          const verified = await fetchJson<{ item: Software; packages: SoftwarePackage[] }>(site, detailPath);
          const publishedMap = new Map(
            verified.packages.filter((pkg) => pkg.version === item.version).map((pkg) => [pkg.fileName, pkg.xunleiUrl]),
          );
          if (
            verified.item.xunleiUrl !== xunleiUrl ||
            selected.some((pkg) => publishedMap.get(pkg.fileName) !== xunleiUrl)
          ) {
            throw new Error("线上详情与刚发布的迅雷链接不一致");
          }
          console.error(`[xunlei-browser] 线上已发布并核对通过：${slug} (${selected.length} 个包)`);
        }

        completed++;
        console.log(JSON.stringify(payload));
        if (completed < slugs.length && !isStopping()) {
          await sleepAbortable(BETWEEN_ITEMS_DELAY_MS, isStopping);
        }
      } finally {
        if (!opts.keepFiles) {
          await rm(stageRoot, { recursive: true, force: true });
        } else {
          console.error(`[xunlei-browser] 已保留下载目录：${versionDir}`);
        }
      }
    }
    return { completed, total: slugs.length };
  } finally {
    cdp?.close();
    if (ownedBrowser && ownedBrowser.exitCode === null) {
      ownedBrowser.kill("SIGTERM");
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const opts = parseXunleiCliOptions(args);
  const profileDir =
    process.env.XUNLEI_PROFILE_DIR?.trim() ||
    path.join(os.homedir(), ".config", "openpick", "xunlei-chrome-profile");

  if (opts.login) {
    await runLoginMode(profileDir);
    return;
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
      const { completed } = await runSweep(args, opts, site, token, profileDir, () => stopping);
      totalCompleted += completed;
      if (!opts.daemon || stopping) break;
      console.error(
        `[xunlei-browser] 本轮完成 ${completed} 款，${Math.round(opts.intervalMs / 1000)}s 后进行下一轮检查...`,
      );
      await sleepAbortable(opts.intervalMs, () => stopping);
    } while (!stopping);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(
      `[xunlei-browser] 迅雷网盘同步失败，已仅停止迅雷任务（累计完成 ${totalCompleted}；退出码 ${XUNLEI_FATAL_EXIT_CODE}，不影响主 Worker 的 123云盘 / 百度网盘 / 版本更新）：${msg}`,
    );
    process.exitCode = XUNLEI_FATAL_EXIT_CODE;
  }
}

const pmExecPath = process.env.pm_exec_path;
const isEntrypoint =
  (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) ||
  (Boolean(pmExecPath) && import.meta.url === pathToFileURL(path.resolve(pmExecPath!)).href);
if (isEntrypoint) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
