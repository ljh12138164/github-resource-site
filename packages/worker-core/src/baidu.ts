import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createBaiduShareLinkDetailed,
  keepAliveBaiduCookie,
  loadBaiduWebCookie,
  mergeBaiduSetCookies,
} from "@openpick/server-core/baidu";
import { MAX_MIRROR_PACKAGE_BYTES } from "@openpick/shared/mirror-packages";
import { isAllowedPackageDownloadUrl, SAFE_PACKAGE_FILE_NAME_RE } from "@openpick/shared/worker";
import { workerLogger } from "./logger.ts";
import { PackageDownloadHttpError } from "./mirror-source.ts";
import { acquireCachedPackage } from "./package-cache.ts";

const MAX_REDIRECT_HOPS = 5;
const MAX_PACKAGE_BYTES = MAX_MIRROR_PACKAGE_BYTES; // 500 MiB safety & netdisk upload cap
export const DOWNLOAD_HEADER_TIMEOUT_MS = 30_000;
export const DOWNLOAD_TOTAL_TIMEOUT_MS = 180_000; // 单通道下载总上限 3 分钟
export const DOWNLOAD_STALL_TIMEOUT_MS = 45_000; // 连续 45 秒无新字节判停滞
export const PROXY_SLOW_CHECK_WINDOW_MS = 20_000; // gh-proxy 下载满 20 秒后评估均速
export const PROXY_MIN_AVG_BYTES_PER_SEC = 150 * 1024; // 低于 150 KB/s 立即熔断回退直连 GitHub
const BAIDU_KEEPALIVE_INTERVAL_MS = 3 * 3600_000; // 每 3 小时轻量心跳一次，刷新 PANPSC/STOKEN
const BAIDU_WEB_CHUNK_SIZE = 4 * 1024 * 1024; // 百度网盘网页端标准 4 MiB 分片
const BAIDU_WEB_SLICE_MD5_BYTES = 256 * 1024; // 秒传校验前 256 KiB slice-md5
const BAIDU_WEB_UPLOAD_CONCURRENCY = 4;
const BAIDU_WEB_CHUNK_RETRIES = 3;
const BAIDU_WEB_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const DEFAULT_GITHUB_DOWNLOAD_PROXY = "https://gh-proxy.com/";
let lastBaiduKeepAliveMs = 0;

/** 解析 GitHub Release 安装包下载代理前缀（默认 https://gh-proxy.com/；设 GITHUB_DOWNLOAD_PROXY=0/off 可禁用） */
export function resolveGithubDownloadProxy(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.GITHUB_DOWNLOAD_PROXY;
  if (raw === undefined) return DEFAULT_GITHUB_DOWNLOAD_PROXY;
  const trimmed = raw.trim();
  if (!trimmed || /^(?:0|false|off|none|direct)$/i.test(trimmed)) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return "";
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}/`;
  } catch {
    return "";
  }
}

/** 仅为已通过白名单校验的 GitHub Release 地址构造代理下载 URL（绝不代理 API 或非白名单域名） */
export function buildProxiedReleaseUrl(
  releaseUrl: string,
  proxyBase = resolveGithubDownloadProxy(),
): string | null {
  if (!proxyBase || !isAllowedPackageDownloadUrl(releaseUrl)) return null;
  try {
    const parsed = new URL(releaseUrl);
    if (parsed.hostname.toLowerCase() !== "github.com") return null;
    return `${proxyBase}${releaseUrl}`;
  } catch {
    return null;
  }
}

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

export interface DownloadPackageOptions {
  headerTimeoutMs?: number;
  totalTimeoutMs?: number;
  stallTimeoutMs?: number;
  proxySlowWindowMs?: number;
  proxyMinBytesPerSec?: number;
}

async function fetchReleaseResponse(
  initialUrl: string,
  allowedProxyOrigin: string | null,
  signal: AbortSignal,
  headerTimeoutMs: number,
): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const allowedDirect = isAllowedPackageDownloadUrl(currentUrl);
    const allowedProxy =
      Boolean(allowedProxyOrigin) &&
      (() => {
        try {
          const parsed = new URL(currentUrl);
          return parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.origin === allowedProxyOrigin;
        } catch {
          return false;
        }
      })();
    if (!allowedDirect && !allowedProxy) {
      throw new Error(`拒绝访问非允许的安装包下载地址: ${currentUrl}`);
    }
    const hopCtrl = new AbortController();
    const onParentAbort = () => hopCtrl.abort(signal.reason);
    if (signal.aborted) hopCtrl.abort(signal.reason);
    else signal.addEventListener("abort", onParentAbort, { once: true });
    const headerTimer = setTimeout(() => {
      hopCtrl.abort(new Error(`连接/响应头超时 (${Math.round(headerTimeoutMs / 1000)}s): ${currentUrl}`));
    }, headerTimeoutMs);
    let res: Response;
    try {
      res = await fetch(currentUrl, {
        headers: { "User-Agent": "oss-index" },
        redirect: "manual",
        signal: hopCtrl.signal,
      });
    } finally {
      clearTimeout(headerTimer);
      signal.removeEventListener("abort", onParentAbort);
    }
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

async function streamDownloadAndVerify(
  downloadUrl: string,
  expectedSha256: string,
  destPath: string,
  allowedProxyOrigin: string | null = null,
  opts: DownloadPackageOptions = {},
): Promise<{ sha256: string; md5: string; size: number }> {
  const headerTimeoutMs = opts.headerTimeoutMs ?? DOWNLOAD_HEADER_TIMEOUT_MS;
  const totalTimeoutMs = opts.totalTimeoutMs ?? DOWNLOAD_TOTAL_TIMEOUT_MS;
  const stallTimeoutMs = opts.stallTimeoutMs ?? DOWNLOAD_STALL_TIMEOUT_MS;
  const enforceSlowGuard = Boolean(allowedProxyOrigin);
  const slowWindowMs = opts.proxySlowWindowMs ?? PROXY_SLOW_CHECK_WINDOW_MS;
  const minBytesPerSec = opts.proxyMinBytesPerSec ?? PROXY_MIN_AVG_BYTES_PER_SEC;

  const ctrl = new AbortController();
  const totalTimer = setTimeout(() => {
    ctrl.abort(new Error(`下载超时（已超过 ${Math.round(totalTimeoutMs / 1000)}s 上限）: ${downloadUrl}`));
  }, totalTimeoutMs);

  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const resetStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      ctrl.abort(new Error(`下载停滞（连续 ${Math.round(stallTimeoutMs / 1000)}s 无新数据）: ${downloadUrl}`));
    }, stallTimeoutMs);
  };

  let handle: fs.promises.FileHandle | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let totalBytes = 0;
  let succeeded = false;
  const sha256Hash = createHash("sha256");
  const md5Hash = createHash("md5");

  try {
    const res = await fetchReleaseResponse(downloadUrl, allowedProxyOrigin, ctrl.signal, headerTimeoutMs);
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new PackageDownloadHttpError(res.status, downloadUrl);
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) {
      throw new Error(`拒绝保存 HTML 错误页 (${contentType}): ${downloadUrl}`);
    }
    if (!res.body) {
      throw new Error(`下载响应无正文流: ${downloadUrl}`);
    }
    const declaredLen = Number(res.headers.get("content-length") ?? "");
    const hasDeclaredLen = Number.isFinite(declaredLen) && declaredLen > 0;
    if (hasDeclaredLen && declaredLen > MAX_PACKAGE_BYTES) {
      await res.body.cancel().catch(() => {});
      throw new Error(
        `安装包体积超过 500 MB 上限 (${(declaredLen / (1024 * 1024)).toFixed(1)} MB): ${downloadUrl}`,
      );
    }

    reader = res.body.getReader();
    handle = await fs.promises.open(destPath, "w");
    const streamStartedAt = Date.now();
    resetStallTimer();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      resetStallTimer();
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PACKAGE_BYTES) {
        throw new Error(`安装包体积超过安全上限 (${MAX_PACKAGE_BYTES} bytes): ${downloadUrl}`);
      }
      sha256Hash.update(value);
      md5Hash.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const { bytesWritten } = await handle.write(value, offset, value.byteLength - offset);
        if (bytesWritten <= 0) {
          throw new Error(`写入临时安装包失败（0 bytes written）: ${destPath}`);
        }
        offset += bytesWritten;
      }

      if (enforceSlowGuard && slowWindowMs > 0 && minBytesPerSec > 0) {
        const elapsedMs = Date.now() - streamStartedAt;
        if (elapsedMs >= slowWindowMs) {
          const remainingBytes = hasDeclaredLen ? declaredLen - totalBytes : Infinity;
          const avgBytesPerSec = totalBytes / (elapsedMs / 1000);
          if (remainingBytes > 512 * 1024 && avgBytesPerSec < minBytesPerSec) {
            const avgKbs = (avgBytesPerSec / 1024).toFixed(1);
            const minKbs = (minBytesPerSec / 1024).toFixed(0);
            throw new Error(`代理下载过慢 (${avgKbs} KB/s < ${minKbs} KB/s)，触发快速切换: ${downloadUrl}`);
          }
        }
      }
    }
    succeeded = true;
  } catch (error) {
    const abortReason = ctrl.signal.aborted && ctrl.signal.reason instanceof Error ? ctrl.signal.reason : null;
    if (!ctrl.signal.aborted) ctrl.abort();
    await reader?.cancel().catch(() => {});
    throw abortReason ?? error;
  } finally {
    clearTimeout(totalTimer);
    if (stallTimer) clearTimeout(stallTimer);
    await handle?.close().catch(() => {});
    if (!succeeded) {
      fs.rmSync(destPath, { force: true });
    }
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

export async function downloadAndHashPackage(
  url: string,
  expectedSha256: string,
  destPath: string,
  opts: DownloadPackageOptions = {},
): Promise<{ sha256: string; md5: string; size: number }> {
  if (!isAllowedPackageDownloadUrl(url)) {
    throw new Error(`拒绝访问非允许的安装包下载地址: ${url}`);
  }
  const proxyBase = resolveGithubDownloadProxy();
  const proxiedUrl = buildProxiedReleaseUrl(url, proxyBase);
  if (proxiedUrl) {
    const proxyOrigin = new URL(proxyBase).origin;
    try {
      return await streamDownloadAndVerify(proxiedUrl, expectedSha256, destPath, proxyOrigin, opts);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("安装包体积超过")) {
        throw error;
      }
      workerLogger.warn("download", `gh-proxy 下载失败，自动回退直连 GitHub: ${msg}`);
    }
  }
  const directMaxAttempts = 2;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= directMaxAttempts; attempt++) {
    try {
      return await streamDownloadAndVerify(url, expectedSha256, destPath, null, opts);
    } catch (error) {
      lastErr = error;
      const msg = error instanceof Error ? error.message : String(error);
      const isNonRetryable =
        msg.includes("安装包体积超过") ||
        msg.includes("SHA-256") ||
        msg.includes("拒绝访问") ||
        msg.includes("拒绝保存") ||
        (error instanceof PackageDownloadHttpError && [401, 403, 404, 410].includes(error.status));
      if (isNonRetryable || attempt >= directMaxAttempts) {
        throw error;
      }
      workerLogger.warn("download", `直连 GitHub 临时失败，1.5s 后重试 (${attempt}/${directMaxAttempts}): ${msg}`);
      await new Promise((r) => setTimeout(r, 1_500));
    }
  }
  throw lastErr;
}

/** 扫描本地文件，流式计算百度网页分片上传所需的整包 MD5、前 256KiB slice-md5 及每个 4MiB 分片 MD5 */
async function computeBaiduFileBlocks(
  localFile: string,
  chunkSize = BAIDU_WEB_CHUNK_SIZE,
): Promise<{ size: number; contentMd5: string; sliceMd5: string; blockList: string[] }> {
  const stat = await fs.promises.stat(localFile);
  const size = stat.size;
  const contentHash = createHash("md5");
  const sliceHash = createHash("md5");
  const blockList: string[] = [];

  const handle = await fs.promises.open(localFile, "r");
  try {
    if (size === 0) {
      const emptyMd5 = createHash("md5").update(Buffer.alloc(0)).digest("hex");
      return { size: 0, contentMd5: emptyMd5, sliceMd5: emptyMd5, blockList: [emptyMd5] };
    }
    const readBuf = Buffer.allocUnsafe(Math.min(chunkSize, size));
    let fileOffset = 0;
    while (fileOffset < size) {
      const toRead = Math.min(chunkSize, size - fileOffset);
      let chunkLoaded = 0;
      while (chunkLoaded < toRead) {
        const { bytesRead } = await handle.read(readBuf, chunkLoaded, toRead - chunkLoaded, fileOffset + chunkLoaded);
        if (bytesRead <= 0) break;
        chunkLoaded += bytesRead;
      }
      const chunk = readBuf.subarray(0, chunkLoaded);
      contentHash.update(chunk);
      if (fileOffset < BAIDU_WEB_SLICE_MD5_BYTES) {
        const sliceLen = Math.min(chunkLoaded, BAIDU_WEB_SLICE_MD5_BYTES - fileOffset);
        sliceHash.update(chunk.subarray(0, sliceLen));
      }
      blockList.push(createHash("md5").update(chunk).digest("hex"));
      fileOffset += chunkLoaded;
    }
  } finally {
    await handle.close().catch(() => {});
  }

  return {
    size,
    contentMd5: contentHash.digest("hex"),
    sliceMd5: sliceHash.digest("hex"),
    blockList,
  };
}

/**
 * 百度网盘网页端官方分片并发直传 + 秒传 API（precreate -> locateupload -> superfile2 4路并发 -> create）：
 * - 直接复用 `~/.bypy/cookie.txt`，4MiB 分片 4 并发上传，速度远高于 `bypy -s 512M` 单连接上传；
 * - 若服务端命中同哈希文件（`return_type === 2`）直接秒传完成；
 * - 登录态失效（`errno === -6`）抛出 `ShareLinkError`，其余异常由上层优雅回退 `bypy`。
 */
export async function uploadFileToBaiduWeb(
  localFile: string,
  fullRemotePath: string,
  options: {
    isStopping: () => boolean;
    onProgress?: (detail: string) => void;
    cookieOverride?: string;
    fetchImpl?: typeof fetch;
    chunkSizeBytes?: number;
    concurrency?: number;
  },
): Promise<{ rapidUpload: boolean; chunks: number }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const chunkSize = options.chunkSizeBytes ?? BAIDU_WEB_CHUNK_SIZE;
  const concurrency = Math.max(1, Math.min(6, options.concurrency ?? BAIDU_WEB_UPLOAD_CONCURRENCY));
  const persist = !options.cookieOverride && !process.env.BAIDU_COOKIE?.trim() && fetchImpl === fetch;

  const session = await keepAliveBaiduCookie(options.cookieOverride, fetchImpl);
  if (!session.valid || !session.cookie) {
    throw new ShareLinkError(`百度网盘登录态失效 (errno=${session.errno})，请更新 ~/.bypy/cookie.txt`);
  }
  let cookie = session.cookie;
  const bdstokenParam = session.bdstoken ? `&bdstoken=${encodeURIComponent(session.bdstoken)}` : "";

  const baseHeaders = () => ({
    Cookie: cookie,
    Referer: "https://pan.baidu.com/disk/main",
    "User-Agent": BAIDU_WEB_UA,
  });

  const syncCookies = (res: Response) => {
    const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    if (setCookies.length > 0) {
      cookie = mergeBaiduSetCookies(cookie, setCookies, persist).cookie;
    }
  };

  if (options.isStopping()) throw new Error("百度网盘同步已停止");
  const { size, contentMd5, sliceMd5, blockList } = await computeBaiduFileBlocks(localFile, chunkSize);

  // 1. precreate（支持直接秒传 return_type === 2）
  const preBody = new URLSearchParams({
    path: fullRemotePath,
    size: String(size),
    isdir: "0",
    autoinit: "1",
    rtype: "3",
    block_list: JSON.stringify(blockList),
    "content-md5": contentMd5,
    "slice-md5": sliceMd5,
  });
  const preRes = await fetchImpl(
    `https://pan.baidu.com/api/precreate?clienttype=0&app_id=250528&web=1${bdstokenParam}`,
    {
      method: "POST",
      headers: { ...baseHeaders(), "Content-Type": "application/x-www-form-urlencoded" },
      body: preBody,
      signal: AbortSignal.timeout(30_000),
    },
  );
  syncCookies(preRes);
  if (!preRes.ok) {
    throw new Error(`百度网页 precreate 失败: HTTP ${preRes.status}`);
  }
  const preJson = (await preRes.json()) as {
    errno?: number;
    return_type?: number;
    uploadid?: string;
    block_list?: number[];
  };
  const preErrno = Number(preJson.errno ?? -1);
  if (preErrno === -6) {
    throw new ShareLinkError("百度网盘登录态已过期 (precreate errno=-6)");
  }
  if (preErrno !== 0) {
    throw new Error(`百度网页 precreate 返回异常 (errno=${preErrno})`);
  }
  if (preJson.return_type === 2) {
    return { rapidUpload: true, chunks: 0 };
  }
  const uploadId = preJson.uploadid?.trim();
  if (!uploadId) {
    throw new Error("百度网页 precreate 未返回 uploadid");
  }

  // 2. locateupload 获取最优就近上传节点列表
  let uploadServers: string[] = [];
  try {
    const locRes = await fetchImpl(
      `https://d.pcs.baidu.com/rest/2.0/pcs/file?method=locateupload&appid=250528&path=${encodeURIComponent(fullRemotePath)}&uploadid=${encodeURIComponent(uploadId)}&upload_version=2.0`,
      {
        headers: baseHeaders(),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (locRes.ok) {
      const locJson = (await locRes.json()) as { host?: string; servers?: Array<{ server?: string }> };
      const list = (locJson.servers ?? [])
        .map((s) => s.server?.trim() ?? "")
        .filter((s) => s.startsWith("https://"));
      if (list.length > 0) uploadServers = list;
      else if (locJson.host) uploadServers = [`https://${locJson.host}`];
    }
  } catch {
    // 忽略节点探测失败，回退默认上传域名
  }
  if (!uploadServers.length) {
    uploadServers = ["https://c3.pcs.baidu.com", "https://c7.pcs.baidu.com"];
  }

  // 3. superfile2 并发分片上传（4 路并发，每片自动跨节点重试）
  const neededIndices =
    Array.isArray(preJson.block_list) && preJson.block_list.length > 0
      ? preJson.block_list
      : blockList.map((_, idx) => idx);
  const finalBlockMd5s = [...blockList];
  const fileName = path.posix.basename(fullRemotePath);
  let nextCursor = 0;
  let uploadedCount = 0;

  const handle = await fs.promises.open(localFile, "r");
  try {
    const uploadSinglePart = async (partSeq: number) => {
      const startOffset = partSeq * chunkSize;
      const partLen = Math.min(chunkSize, Math.max(0, size - startOffset));
      const buf = Buffer.allocUnsafe(partLen);
      let loaded = 0;
      while (loaded < partLen) {
        const { bytesRead } = await handle.read(buf, loaded, partLen - loaded, startOffset + loaded);
        if (bytesRead <= 0) break;
        loaded += bytesRead;
      }
      const chunkBytes = buf.subarray(0, loaded);

      let lastErr: unknown;
      for (let attempt = 0; attempt < BAIDU_WEB_CHUNK_RETRIES; attempt++) {
        if (options.isStopping()) throw new Error("百度网盘同步已停止");
        const server = uploadServers[(partSeq + attempt) % uploadServers.length]!.replace(/\/+$/, "");
        const upUrl =
          `${server}/rest/2.0/pcs/superfile2?method=upload&app_id=250528&channel=chunlei&clienttype=0&web=1` +
          `&path=${encodeURIComponent(fullRemotePath)}&uploadid=${encodeURIComponent(uploadId)}&partseq=${partSeq}`;
        try {
          const form = new FormData();
          form.append("file", new Blob([chunkBytes]), fileName);
          const upRes = await fetchImpl(upUrl, {
            method: "POST",
            headers: baseHeaders(),
            body: form,
            signal: AbortSignal.timeout(120_000),
          });
          if (!upRes.ok) {
            throw new Error(`分片 ${partSeq} 上传失败: HTTP ${upRes.status}`);
          }
          const upJson = (await upRes.json()) as { md5?: string; error_code?: number; error_msg?: string };
          if (upJson.error_code) {
            throw new Error(`分片 ${partSeq} 接口报错 (${upJson.error_code}): ${upJson.error_msg ?? ""}`);
          }
          if (!upJson.md5) {
            throw new Error(`分片 ${partSeq} 未返回 md5`);
          }
          finalBlockMd5s[partSeq] = upJson.md5;
          uploadedCount++;
          if (neededIndices.length > 1) {
            const pct = Math.min(100, Math.round((uploadedCount / neededIndices.length) * 100));
            options.onProgress?.(`分片直传 ${uploadedCount}/${neededIndices.length} (${pct}%)`);
          }
          return;
        } catch (error) {
          lastErr = error;
          if (attempt + 1 < BAIDU_WEB_CHUNK_RETRIES && !options.isStopping()) {
            await new Promise((r) => setTimeout(r, 1_000 * (attempt + 1)));
          }
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(`分片 ${partSeq} 上传失败`);
    };

    const workers = Array.from({ length: Math.min(concurrency, neededIndices.length) }, async () => {
      while (true) {
        if (options.isStopping()) throw new Error("百度网盘同步已停止");
        const idx = nextCursor++;
        if (idx >= neededIndices.length) return;
        await uploadSinglePart(neededIndices[idx]!);
      }
    });
    await Promise.all(workers);
  } finally {
    await handle.close().catch(() => {});
  }

  // 4. create 合并分片落盘
  const createBody = new URLSearchParams({
    path: fullRemotePath,
    size: String(size),
    isdir: "0",
    rtype: "3",
    uploadid: uploadId,
    block_list: JSON.stringify(finalBlockMd5s),
  });
  const createRes = await fetchImpl(
    `https://pan.baidu.com/api/create?isdir=0&rtype=3&clienttype=0&app_id=250528&web=1${bdstokenParam}`,
    {
      method: "POST",
      headers: { ...baseHeaders(), "Content-Type": "application/x-www-form-urlencoded" },
      body: createBody,
      signal: AbortSignal.timeout(30_000),
    },
  );
  syncCookies(createRes);
  if (!createRes.ok) {
    throw new Error(`百度网页 create 合并失败: HTTP ${createRes.status}`);
  }
  const createJson = (await createRes.json()) as { errno?: number };
  const createErrno = Number(createJson.errno ?? -1);
  if (createErrno === -6) {
    throw new ShareLinkError("百度网盘登录态已过期 (create errno=-6)");
  }
  if (createErrno !== 0) {
    throw new Error(`百度网页 create 合并返回异常 (errno=${createErrno})`);
  }

  return { rapidUpload: false, chunks: neededIndices.length };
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
  runner: BypyRunner | null,
  isStopping: () => boolean,
  onProgress?: (detail: string) => void,
): Promise<{
  baiduUrl: string;
  packageHashes: Array<{ version: string; fileName: string; sha256: string }>;
  managedFolder?: string;
}> {
  // 上传大体积安装包前先做服务端登录态校验与滚动 Cookie 刷新，杜绝传完几百 MB 后才发现 Cookie 失效
  onProgress?.("前置校验百度网盘 Cookie 登录态与保活");
  await maybeKeepAliveBaiduSession(true);

  const hasWebCookie = Boolean(loadBaiduWebCookie());
  const canFallbackBypy = Boolean(runner && hasBypyAuth());
  if (!hasWebCookie && !canFallbackBypy) {
    throw new Error("未配置百度网盘 Cookie (~/.bypy/cookie.txt) 且未授权 bypy，无法执行上传");
  }

  const packageHashes: Array<{ version: string; fileName: string; sha256: string }> = [];

  for (let i = 0; i < packages.length; i++) {
    const pkg = packages[i];
    if (isStopping()) throw new Error("百度网盘同步已停止");
    if (!SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName)) {
      throw new Error(`拒绝不安全的安装包文件名: ${pkg.fileName}`);
    }
    if (!isAllowedPackageDownloadUrl(pkg.officialUrl)) {
      throw new Error(`拒绝不安全的安装包下载来源: ${pkg.officialUrl}`);
    }
    const stepPrefix = `(${i + 1}/${packages.length})`;
    onProgress?.(`${stepPrefix} 下载校验 ${pkg.fileName}${pkg.sizeLabel ? ` (${pkg.sizeLabel})` : ""}`);
    workerLogger.info("baidu", `acquiring ${pkg.fileName} for ${slug}`, {
      size: pkg.sizeLabel || "unknown",
    });
    const lease = await acquireCachedPackage(pkg.officialUrl, pkg.sha256, {
      fileName: pkg.fileName,
      downloader: downloadAndHashPackage,
    });
    const { filePath: localFile, sha256, size, fromCache } = lease;
    packageHashes.push({ version: pkg.version, fileName: pkg.fileName, sha256 });

    const remotePath = `oss-index/${slug}/${pkg.version}/${pkg.fileName}`;
    const fullRemotePath = `/apps/bypy/${remotePath}`;
    onProgress?.(`${stepPrefix} ${fromCache ? "命中缓存，" : ""}上传至网盘 ${pkg.fileName}`);
    workerLogger.info("baidu", `uploading ${pkg.fileName} to ${fullRemotePath}`, { fromCache });
    try {
      if (hasWebCookie) {
        try {
          const startedAt = Date.now();
          const res = await uploadFileToBaiduWeb(localFile, fullRemotePath, {
            isStopping,
            onProgress: (sub) => onProgress?.(`${stepPrefix} ${pkg.fileName} · ${sub}`),
          });
          const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000).toFixed(1);
          workerLogger.info("baidu", `web uploaded ${pkg.fileName} (${res.rapidUpload ? "秒传" : `${res.chunks} 分片`}, ${elapsedSec}s)`);
        } catch (webErr) {
          if (webErr instanceof ShareLinkError || isStopping() || !canFallbackBypy) {
            throw webErr;
          }
          const msg = webErr instanceof Error ? webErr.message : String(webErr);
          workerLogger.warn("baidu", `百度网页分片直传失败，回退 bypy 上传 ${pkg.fileName}: ${msg}`);
          onProgress?.(`${stepPrefix} 回退 bypy 上传 ${pkg.fileName}`);
          await runBypyUploadAsync(runner!, localFile, remotePath, size, isStopping);
        }
      } else {
        await runBypyUploadAsync(runner!, localFile, remotePath, size, isStopping);
      }
    } finally {
      lease.release();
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
    managedFolder: versions.size === 1 ? shareRemotePath : undefined,
  };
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
