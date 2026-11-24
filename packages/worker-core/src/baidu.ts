import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBaiduShareLinkDetailed, keepAliveBaiduCookie, loadBaiduWebCookie } from "@openpick/server-core/baidu";
import { isAllowedPackageDownloadUrl, SAFE_PACKAGE_FILE_NAME_RE } from "@openpick/shared/worker";
import { workerLogger } from "./logger.ts";

const MAX_REDIRECT_HOPS = 5;
const MAX_PACKAGE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB safety cap
const BAIDU_KEEPALIVE_INTERVAL_MS = 3 * 3600_000; // 每 3 小时轻量心跳一次，刷新 PANPSC/STOKEN
let lastBaiduKeepAliveMs = 0;

/** 定期对 `~/.bypy/cookie.txt` 执行轻量保活（刷新滚动 Set-Cookie），若发现登录态彻底失效则抛出 ShareLinkError 停止任务 */
export async function maybeKeepAliveBaiduSession(force = false): Promise<void> {
  if (!loadBaiduWebCookie()) return;
  const now = Date.now();
  if (!force && lastBaiduKeepAliveMs > 0 && now - lastBaiduKeepAliveMs < BAIDU_KEEPALIVE_INTERVAL_MS) {
    return;
  }
  const res = await keepAliveBaiduCookie();
  lastBaiduKeepAliveMs = now;
  if (!res.valid) {
    throw new ShareLinkError(
      `百度网盘 Cookie 保活校验失败 (errno=${res.errno})，登录态已失效，请更新 ~/.bypy/cookie.txt`,
    );
  }
  if (res.updatedKeys.length > 0) {
    workerLogger.info("baidu", "refreshed Baidu web session cookies", { updatedKeys: res.updatedKeys });
  }
}

/** 网盘分享链接创建失败（如 Cookie/Token 过期或全局接口拒绝）时抛出，触发 Worker 立即停止任务 */
export class ShareLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShareLinkError";
  }
}

/** 单个软件命中百度网盘资源违规/禁止分享时抛出：仅跳过并拉黑该软件的百度同步，不中断整个 Worker 队列 */
export class BaiduResourceViolationError extends Error {
  readonly errno: number;
  constructor(message: string, errno = 115) {
    super(message);
    this.name = "BaiduResourceViolationError";
    this.errno = errno;
  }
}

export interface BypyRunner {
  cmd: string;
  prefixArgs: string[];
}

export interface BaiduSyncPackage {
  version: string;
  os: string;
  arch: string;
  fileName: string;
  sizeLabel: string;
  officialUrl: string;
  sha256: string;
}

export function hasBypyAuth(): boolean {
  return fs.existsSync(path.join(os.homedir(), ".bypy", "bypy.json"));
}

export function resolveBypyRunner(): BypyRunner | null {
  const home = os.homedir();
  const macPythonBins = ["3.9", "3.10", "3.11", "3.12", "3.13", "3.14"].map((ver) => ({
    cmd: path.join(home, "Library", "Python", ver, "bin", "bypy"),
    prefixArgs: [] as string[],
  }));

  const candidates: BypyRunner[] = [
    { cmd: "bypy", prefixArgs: [] },
    { cmd: path.join(home, ".local", "bin", "bypy"), prefixArgs: [] },
    ...macPythonBins,
    { cmd: "python3", prefixArgs: ["-X", "utf8", "-m", "bypy"] },
    {
      cmd: path.join(home, "AppData", "Local", "Python", "bin", "python.exe"),
      prefixArgs: ["-X", "utf8", "-m", "bypy"],
    },
    { cmd: "python", prefixArgs: ["-X", "utf8", "-m", "bypy"] },
  ];

  for (const candidate of candidates) {
    const check = spawnSync(candidate.cmd, [...candidate.prefixArgs, "--version"], {
      encoding: "utf8",
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
      timeout: 10_000,
    });
    if (check.status === 0) return candidate;
  }
  return null;
}

async function fetchAllowedReleaseResponse(initialUrl: string): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!isAllowedPackageDownloadUrl(currentUrl)) {
      throw new Error(`拒绝访问非允许的安装包下载地址: ${currentUrl}`);
    }
    const res = await fetch(currentUrl, {
      headers: { "User-Agent": "oss-index" },
      redirect: "manual",
      signal: AbortSignal.timeout(300_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`重定向响应缺少 Location 头: ${currentUrl}`);
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error(`安装包下载重定向次数超过上限 (${MAX_REDIRECT_HOPS}): ${initialUrl}`);
}

export async function downloadAndHashPackage(
  url: string,
  expectedSha256: string,
  destPath: string,
): Promise<{ sha256: string; md5: string; size: number }> {
  const res = await fetchAllowedReleaseResponse(url);
  if (!res.ok) {
    throw new Error(`下载失败 (${res.status}): ${url}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/html")) {
    throw new Error(`拒绝保存 HTML 错误页 (${contentType}): ${url}`);
  }
  if (!res.body) {
    throw new Error(`下载响应无正文流: ${url}`);
  }

  const sha256Hash = createHash("sha256");
  const md5Hash = createHash("md5");
  const out = fs.createWriteStream(destPath);
  const reader = res.body.getReader();
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PACKAGE_BYTES) {
        throw new Error(`安装包体积超过安全上限 (${MAX_PACKAGE_BYTES} bytes): ${url}`);
      }
      sha256Hash.update(value);
      md5Hash.update(value);
      if (!out.write(value)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            out.off("error", onErr);
            resolve();
          };
          const onErr = (err: Error) => {
            out.off("drain", onDrain);
            reject(err);
          };
          out.once("drain", onDrain);
          out.once("error", onErr);
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      const onFinish = () => {
        out.off("error", onErr);
        resolve();
      };
      const onErr = (err: Error) => {
        out.off("finish", onFinish);
        reject(err);
      };
      out.once("error", onErr);
      out.end(onFinish);
    });
  } catch (error) {
    out.destroy();
    fs.rmSync(destPath, { force: true });
    throw error;
  }

  const actualSha256 = sha256Hash.digest("hex").toLowerCase();
  if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
    fs.rmSync(destPath, { force: true });
    throw new Error(`SHA-256 校验不一致: 期望 ${expectedSha256}，实际 ${actualSha256}`);
  }
  return {
    sha256: actualSha256,
    md5: md5Hash.digest("hex").toLowerCase(),
    size: totalBytes,
  };
}

/** 异步执行 bypy 上传，使用 `-q -s 512M` 绕过百度 PCS 禁用分片接口（Error 31064），同时保持状态页和退出信号实时响应 */
async function runBypyUploadAsync(
  runner: BypyRunner,
  localFile: string,
  remotePath: string,
  size: number,
  isStopping: () => boolean,
): Promise<void> {
  // 按 256 KiB/s 预留上传时间，并保留至少 15 分钟供小文件重试。
  const timeoutSeconds = Math.max(900, Math.ceil(size / (256 * 1024)) + 60);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(runner.cmd, [...runner.prefixArgs, "-q", "-s", "512M", "upload", localFile, remotePath], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });
    let output = "";
    const append = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > 4000) output = output.slice(-4000);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`bypy 上传超时 (${timeoutSeconds}s): ${remotePath}`));
    }, timeoutSeconds * 1000);

    const stopPoll = setInterval(() => {
      if (isStopping()) child.kill("SIGTERM");
    }, 1000);

    const cleanup = () => {
      clearTimeout(timer);
      clearInterval(stopPoll);
    };

    child.once("error", (err) => {
      cleanup();
      reject(err);
    });
    child.once("close", (code) => {
      cleanup();
      const trimmed = output.trim();
      if (code === 0 && !/\bError\s+\d+\b/.test(trimmed)) resolve();
      else reject(new Error(`bypy 上传失败 (exit ${code ?? "signal"}): ${trimmed.slice(-240)}`));
    });
  });
}

export async function uploadAndSharePackagesToBaidu(
  slug: string,
  packages: BaiduSyncPackage[],
  runner: BypyRunner,
  isStopping: () => boolean,
  onProgress?: (detail: string) => void,
): Promise<{
  baiduUrl: string;
  packageHashes: Array<{ version: string; fileName: string; sha256: string }>;
}> {
  // 上传大体积安装包前先做服务端登录态校验与滚动 Cookie 刷新，杜绝传完几百 MB 后才发现 Cookie 失效
  onProgress?.("前置校验百度网盘 Cookie 登录态与保活");
  await maybeKeepAliveBaiduSession(true);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `oss-pkg-${slug}-`));
  const packageHashes: Array<{ version: string; fileName: string; sha256: string }> = [];

  try {
    for (let i = 0; i < packages.length; i++) {
      const pkg = packages[i];
      if (isStopping()) throw new Error("百度网盘同步已停止");
      if (!SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName)) {
        throw new Error(`拒绝不安全的安装包文件名: ${pkg.fileName}`);
      }
      if (!isAllowedPackageDownloadUrl(pkg.officialUrl)) {
        throw new Error(`拒绝不安全的安装包下载来源: ${pkg.officialUrl}`);
      }
      const localFile = path.join(tempDir, `${randomUUID()}.pkg`);
      const stepPrefix = `(${i + 1}/${packages.length})`;
      onProgress?.(`${stepPrefix} 下载校验 ${pkg.fileName}${pkg.sizeLabel ? ` (${pkg.sizeLabel})` : ""}`);
      workerLogger.info("baidu", `downloading ${pkg.fileName} for ${slug}`, {
        size: pkg.sizeLabel || "unknown",
      });
      const { sha256, size } = await downloadAndHashPackage(pkg.officialUrl, pkg.sha256, localFile);
      packageHashes.push({ version: pkg.version, fileName: pkg.fileName, sha256 });

      const remotePath = `oss-index/${slug}/${pkg.version}/${pkg.fileName}`;
      onProgress?.(`${stepPrefix} 上传至网盘 ${pkg.fileName}`);
      workerLogger.info("baidu", `uploading ${pkg.fileName} to /apps/bypy/${remotePath}`);
      try {
        await runBypyUploadAsync(runner, localFile, remotePath, size, isStopping);
      } finally {
        fs.rmSync(localFile, { force: true });
      }
    }

    if (isStopping()) throw new Error("百度网盘同步已停止");
    const versions = new Set(packages.map((p) => p.version).filter(Boolean));
    const shareRemotePath =
      versions.size === 1 ? `/apps/bypy/oss-index/${slug}/${packages[0]!.version}` : `/apps/bypy/oss-index/${slug}`;
    onProgress?.(`正在生成网盘公开分享链接 ${shareRemotePath}`);
    const share = await createBaiduShareLinkDetailed(shareRemotePath);
    if (!share.ok) {
      if (share.reason === "auth") {
        throw new ShareLinkError(
          `百度网盘分享链接创建失败 (${slug}): ${share.message}，请检查 ~/.bypy/cookie.txt 或 BAIDU_COOKIE`,
        );
      }
      if (share.reason === "violation") {
        throw new BaiduResourceViolationError(
          `百度网盘判定资源违规/禁止分享 (${slug}): ${share.message}`,
          share.errno,
        );
      }
      throw new Error(`百度网盘分享链接创建失败 (${slug}): ${share.message}`);
    }

    return {
      baiduUrl: share.shareUrl,
      packageHashes,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export interface BaiduCheckChildOptions {
  siteUrl?: string;
  workerToken?: string;
  apply: boolean;
  slug?: string;
  intervalMs?: number;
  cwd?: string;
}

const BAIDU_CHECK_CHILD_TIMEOUT_MS = 10 * 60_000;

/**
 * 构造 `baidu:check` 子进程命令：
 * - macOS / Linux 优先直接调用 `pnpm baidu:check ...`；
 * - Windows（避免 Node 直接 spawn `.cmd` 报错）或未在 PATH 中找到 `pnpm` 时自动回退到当前运行时（bun/node）直跑 `scripts/baidu-pipeline.mjs check`。
 */
export function buildBaiduCheckCommand(opts: {
  siteUrl?: string;
  apply: boolean;
  slug?: string;
  platform?: NodeJS.Platform;
  hasPnpm?: boolean;
}): { cmd: string; args: string[] } {
  const checkArgs: string[] = [];
  if (opts.siteUrl) checkArgs.push("--site-url", opts.siteUrl);
  if (opts.apply) checkArgs.push("--apply");
  if (opts.slug) checkArgs.push("--slug", opts.slug);

  const platform = opts.platform ?? process.platform;
  const canUsePnpm =
    platform !== "win32" &&
    (opts.hasPnpm ?? spawnSync("pnpm", ["--version"], { encoding: "utf8", timeout: 5_000 }).status === 0);

  if (canUsePnpm) {
    return { cmd: "pnpm", args: ["baidu:check", ...checkArgs] };
  }

  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const envArgs = isBun
    ? fs.existsSync(path.resolve(process.cwd(), ".env"))
      ? ["--env-file=.env"]
      : []
    : ["--env-file-if-exists=.env"];
  return {
    cmd: process.execPath,
    args: [...envArgs, path.resolve(process.cwd(), "scripts/baidu-pipeline.mjs"), "check", ...checkArgs],
  };
}

/** 启动单次 `baidu:check` 子进程，将其输出接入 workerLogger，并在收到退出信号时发送 SIGTERM 防止孤儿进程 */
export async function runBaiduCheckChildOnce(
  opts: BaiduCheckChildOptions,
  signal: AbortSignal,
): Promise<{ exitCode: number | null }> {
  if (signal.aborted) return { exitCode: null };
  const { cmd, args } = buildBaiduCheckCommand({
    siteUrl: opts.siteUrl,
    apply: opts.apply,
    slug: opts.slug,
  });
  workerLogger.info("baidu-check", "starting baidu:check child process", {
    cmd,
    args,
    mode: opts.siteUrl ? "remote" : "local",
    apply: opts.apply,
  });

  return new Promise<{ exitCode: number | null }>((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd ?? process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...(opts.workerToken ? { WORKER_TOKEN: opts.workerToken } : {}),
      },
    });

    const pipeLines = (stream: NodeJS.ReadableStream | null, level: "info" | "warn") => {
      if (!stream) return;
      let buf = "";
      stream.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;
          if (level === "warn" || line.startsWith("[INVALID]")) {
            workerLogger.warn("baidu-check", line);
          } else {
            workerLogger.info("baidu-check", line);
          }
        }
      });
      stream.on("end", () => {
        const line = buf.trim();
        if (line) {
          if (level === "warn" || line.startsWith("[INVALID]")) workerLogger.warn("baidu-check", line);
          else workerLogger.info("baidu-check", line);
        }
      });
    };

    pipeLines(child.stdout, "info");
    pipeLines(child.stderr, "warn");

    const killChild = () => {
      if (!child.killed) child.kill("SIGTERM");
    };
    const timer = setTimeout(() => {
      workerLogger.warn("baidu-check", `baidu:check child timed out after ${BAIDU_CHECK_CHILD_TIMEOUT_MS}ms`);
      killChild();
    }, BAIDU_CHECK_CHILD_TIMEOUT_MS);

    signal.addEventListener("abort", killChild, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", killChild);
    };

    child.once("error", (err) => {
      cleanup();
      workerLogger.warn("baidu-check", "failed to spawn baidu:check child process", { error: err.message });
      resolve({ exitCode: -1 });
    });
    child.once("close", (code) => {
      cleanup();
      if (code === 0) {
        workerLogger.info("baidu-check", "baidu:check child finished", { exitCode: code });
      } else if (!signal.aborted) {
        workerLogger.warn("baidu-check", "baidu:check child exited non-zero", { exitCode: code });
      }
      resolve({ exitCode: code });
    });
  });
}

/** 在常驻 ai-worker 内启动独立的定时 `baidu:check` 子进程调度器（串行不重叠、退出时优雅终止） */
export function startBaiduCheckScheduler(
  opts: BaiduCheckChildOptions & { intervalMs: number },
  signal: AbortSignal,
): { stop: () => Promise<void> } {
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });

  const loopPromise = (async () => {
    while (!signal.aborted) {
      await runBaiduCheckChildOnce(opts, signal);
      if (signal.aborted) break;
      await sleep(opts.intervalMs);
    }
  })();

  return {
    stop: async () => {
      await loopPromise;
    },
  };
}
