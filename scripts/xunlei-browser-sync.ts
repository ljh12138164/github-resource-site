import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { selectMirrorPackages } from "../shared/mirror-packages.ts";
import { slugSchema, xunleiShareUrlSchema, type Software, type SoftwarePackage } from "../shared/software.ts";
import { SAFE_PACKAGE_FILE_NAME_RE } from "../shared/worker.ts";
import { downloadAndHashPackage } from "../worker/baidu.ts";

const XUNLEI_SHARE_API_RE = /^https:\/\/api-pan\.xunlei\.com\/drive\/v1\/share(?:\?|$)/;
const XUNLEI_SHARE_URL_IN_TEXT_RE = /https:\/\/pan\.xunlei\.com\/s\/[^\s"'<>]+/i;
const PASS_CODE_IN_TEXT_RE = /(?:提取码|访问码|密码|pwd)\s*[:：=]?\s*([A-Za-z0-9]{4,8})/i;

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
  sessionId?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
}

function waitForDevToolsWsUrl(browser: ChildProcess, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderrBuf = "";
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("启动浏览器超时，未获取到 DevTools 监听地址"));
    }, timeoutMs);

    const finish = (err?: Error, url?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(url!);
    };

    browser.stderr?.setEncoding("utf8");
    browser.stderr?.on("data", (chunk: string) => {
      stderrBuf += chunk;
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/);
      if (match) finish(undefined, match[1]);
    });
    browser.once("error", (err) => finish(err));
    browser.once("exit", (code) => {
      finish(new Error(`浏览器已提前退出 (code=${code ?? "unknown"})；若已有迅雷辅助浏览器窗口打开，请先关闭后重试`));
    });
  });
}

function captureShareUrlViaCdpAndStdin(wsUrl: string, browser: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let nextId = 1;
    const pendingBodyCalls = new Map<number, string>();
    const trackedShareRequests = new Map<string, string>();
    const ws = new WebSocket(wsUrl);
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });

    const onBrowserExit = () => {
      done(new Error("浏览器已关闭，未捕获到迅雷分享链接"));
    };

    const cleanup = () => {
      browser.off("exit", onBrowserExit);
      rl.close();
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      } catch {
        // ignore close errors
      }
    };

    const done = (err?: Error, shareUrl?: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(shareUrl!);
    };

    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): number => {
      const id = nextId++;
      const payload: Record<string, unknown> = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      ws.send(JSON.stringify(payload));
      return id;
    };

    ws.addEventListener("open", () => {
      send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      send("Target.setDiscoverTargets", { discover: true });
    });

    ws.addEventListener("message", (event) => {
      let msg: CdpMessage;
      try {
        msg = JSON.parse(String(event.data)) as CdpMessage;
      } catch {
        return;
      }

      if (msg.method === "Target.attachedToTarget") {
        const targetInfo = msg.params?.targetInfo as { type?: string } | undefined;
        const sessionId = msg.params?.sessionId as string | undefined;
        if (targetInfo?.type === "page" && sessionId) {
          send("Network.enable", {}, sessionId);
        }
        return;
      }

      if (msg.method === "Network.responseReceived" && msg.sessionId) {
        const response = msg.params?.response as { url?: string; status?: number } | undefined;
        const requestId = msg.params?.requestId as string | undefined;
        if (requestId && response?.url && XUNLEI_SHARE_API_RE.test(response.url) && response.status === 200) {
          trackedShareRequests.set(requestId, msg.sessionId);
        }
        return;
      }

      if (msg.method === "Network.loadingFinished" && msg.sessionId) {
        const requestId = msg.params?.requestId as string | undefined;
        if (requestId && trackedShareRequests.get(requestId) === msg.sessionId) {
          trackedShareRequests.delete(requestId);
          const callId = send("Network.getResponseBody", { requestId }, msg.sessionId);
          pendingBodyCalls.set(callId, requestId);
        }
        return;
      }

      if (msg.id && pendingBodyCalls.has(msg.id)) {
        pendingBodyCalls.delete(msg.id);
        const body = msg.result?.body;
        const base64Encoded = msg.result?.base64Encoded;
        if (typeof body !== "string") return;
        const text = base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body;
        const captured = parseXunleiShareInput(text);
        if (captured) {
          console.error(`\n[xunlei-browser] 已自动捕获分享链接：${captured}`);
          done(undefined, captured);
        }
      }
    });

    ws.addEventListener("error", () => {
      console.error("[xunlei-browser] DevTools 监听连接中断，你仍可直接粘贴迅雷分享链接到终端回车确认。");
    });

    browser.once("exit", onBrowserExit);

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.toLowerCase() === "q" || trimmed.toLowerCase() === "quit") {
        done(new Error("用户取消同步"));
        return;
      }
      const parsed = parseXunleiShareInput(trimmed);
      if (parsed) {
        console.error(`[xunlei-browser] 已接收粘贴的分享链接：${parsed}`);
        done(undefined, parsed);
      } else {
        console.error("未能识别为带提取码的迅雷分享链接（需包含 https://pan.xunlei.com/s/... 与 pwd/提取码），请重试或输入 q 退出：");
      }
    });
  });
}

async function fetchJson<T>(site: string, pathname: string): Promise<T> {
  const res = await fetch(new URL(pathname, site), { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${pathname} HTTP ${res.status}`);
  return (await res.json()) as T;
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

async function main() {
  const args = process.argv.slice(2);
  const publish = args.includes("--publish");
  const keepFiles = args.includes("--keep-files");
  const slugs = await resolveXunleiTargets(args, (pathname) => {
    const site = process.env.SITE_URL?.trim();
    if (!site) throw new Error("缺少 SITE_URL");
    return fetchJson<{ items: Array<{ slug: string }> }>(site, pathname);
  });
  if (!slugs.length) {
    if (args.includes("--all")) {
      console.error("[xunlei-browser] 所有已发布软件均已存在迅雷网盘链接，无需同步。");
      return;
    }
    throw new Error(
      "Usage: bun --env-file=.env scripts/xunlei-browser-sync.ts <slug...| --all> [--publish] [--keep-files]",
    );
  }

  const site = process.env.SITE_URL?.trim();
  if (!site) throw new Error("缺少 SITE_URL");
  const token = process.env.WORKER_TOKEN?.trim();
  if (publish && !token) throw new Error("使用 --publish 时必须配置 WORKER_TOKEN");

  const browserBin = findBrowserBinary();
  const profileDir =
    process.env.XUNLEI_PROFILE_DIR?.trim() ||
    path.join(os.homedir(), ".config", "openpick", "xunlei-chrome-profile");
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });

  let browser: ChildProcess | undefined;
  let wsUrl = "";
  let completed = 0;

  try {
    for (const slug of slugs) {
      const detailPath = `/api/software/${slug}`;
      const { item, packages } = await fetchJson<{ item: Software; packages: SoftwarePackage[] }>(site, detailPath);
      const selected = selectMirrorPackages(packages.filter((pkg) => pkg.version === item.version));
      if (!selected.length || selected.some((pkg) => !SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName))) {
        console.error(`[xunlei-browser] 跳过 ${slug}：当前版本没有可同步的安装包`);
        continue;
      }

      const stageRoot = await mkdtemp(path.join(os.tmpdir(), `xunlei-browser-${slug}-`));
      const versionDir = path.join(stageRoot, slug, item.version);
      await mkdir(versionDir, { recursive: true });

      const packageHashes: Array<{ version: string; fileName: string; sha256: string }> = [];
      try {
        console.error(
          `[xunlei-browser] (${completed + 1}/${slugs.length}) 准备下载并校验 ${slug} ${item.version} 的 ${selected.length} 个推荐安装包...`,
        );
        for (const pkg of selected) {
          const localPath = path.join(versionDir, pkg.fileName);
          const { sha256, size } = await downloadAndHashPackage(pkg.officialUrl, pkg.sha256, localPath);
          packageHashes.push({ version: pkg.version, fileName: pkg.fileName, sha256 });
          console.error(`  ✓ ${pkg.fileName} (${(size / (1024 * 1024)).toFixed(1)} MB)`);
        }

        if (process.platform === "darwin") {
          spawn("open", [versionDir], { stdio: "ignore", detached: true }).unref();
        }

        if (!browser || browser.exitCode !== null) {
          console.error(`[xunlei-browser] 正在启动有界面持久浏览器：${browserBin}`);
          browser = spawn(
            browserBin,
            [
              `--user-data-dir=${profileDir}`,
              "--remote-debugging-port=0",
              "--no-first-run",
              "--no-default-browser-check",
              "https://pan.xunlei.com/",
            ],
            { stdio: ["ignore", "ignore", "pipe"] },
          );
          wsUrl = await waitForDevToolsWsUrl(browser);
        }

        console.error("");
        console.error("================ 迅雷网盘半自动同步指南 ================");
        console.error(`软件：${item.name} (${slug}) ${item.version}`);
        console.error(`已校验目录：${versionDir}`);
        console.error(`建议网盘目录：oss-index/${slug}/${item.version}`);
        console.error("请在弹出的浏览器窗口中完成：");
        console.error("  1. 首次使用请登录迅雷网盘（如遇安全验证请直接在页面中手动完成，登录态会持久化保留）。");
        console.error("  2. 将已打开目录中的安装包上传至建议目录。");
        console.error("  3. 上传完成后，选中该目录/文件点击「分享」创建带提取码的快速访问链接。");
        console.error("脚本会自动监听网页版分享接口并捕获链接；也可直接粘贴分享文本或链接到此终端回车确认（输入 q 立即停止迅雷任务）。");
        console.error("========================================================");

        const xunleiUrl = await captureShareUrlViaCdpAndStdin(wsUrl, browser);
        const payload = { action: "xunlei" as const, slug, xunleiUrl, packageHashes };

        if (publish) {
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
      } finally {
        if (!keepFiles) {
          await rm(stageRoot, { recursive: true, force: true });
        } else {
          console.error(`[xunlei-browser] 已保留下载目录：${versionDir}`);
        }
      }
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(
      `[xunlei-browser] 迅雷网盘同步失败，已仅停止迅雷任务（已完成 ${completed}/${slugs.length}；不影响主 Worker 的 123云盘 / 百度网盘 / 版本更新）：${msg}`,
    );
    process.exitCode = 1;
  } finally {
    if (browser && browser.exitCode === null) {
      browser.kill("SIGTERM");
    }
  }
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
