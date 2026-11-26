import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { workerLogger } from "./logger.ts";

export interface PackageDownloadResult {
  sha256: string;
  md5: string;
  size: number;
}

export interface CachedPackageLease extends PackageDownloadResult {
  filePath: string;
  cacheKey: string;
  fromCache: boolean;
  release: () => void;
}

interface CacheMetaFile {
  cacheKey: string;
  url: string;
  fileName: string;
  sha256: string;
  md5: string;
  size: number;
  createdAt: number;
  lastAccessedAt: number;
}

export interface AcquireCachedPackageOptions {
  fileName?: string;
  cacheDir?: string;
  ttlMs?: number;
  maxBytes?: number;
  downloader: (url: string, expectedSha256: string, destPath: string) => Promise<PackageDownloadResult>;
}

const DEFAULT_CACHE_TTL_MS = 4 * 3600_000; // 4 小时足够覆盖百度 + 123 + 迅雷三端同步
const DEFAULT_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 最多保留 2 GiB 本地缓存，LRU 自动回收

/** 按 cacheKey 跟踪当前正在上传/使用的文件租约，避免被并发清理误删 */
const activeLeases = new Map<string, number>();

/** Single-flight 去重表：同一 URL 在多网盘并发请求时仅下载一次 */
const inFlightDownloads = new Map<string, Promise<CacheMetaFile & { filePath: string }>>();

export function resolvePackageCacheDir(overrideDir?: string): string {
  const raw = overrideDir?.trim() || process.env.OPENPICK_PKG_CACHE_DIR?.trim();
  return raw ? path.resolve(raw) : path.join(os.tmpdir(), "openpick-pkg-cache");
}

export function buildPackageCacheKey(url: string, expectedSha256: string): string {
  return createHash("sha256")
    .update(`${url.trim()}|${expectedSha256.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
}

function addLease(cacheKey: string): () => void {
  activeLeases.set(cacheKey, (activeLeases.get(cacheKey) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const prev = activeLeases.get(cacheKey) ?? 0;
    if (prev <= 1) activeLeases.delete(cacheKey);
    else activeLeases.set(cacheKey, prev - 1);
  };
}

function isLeased(cacheKey: string): boolean {
  return (activeLeases.get(cacheKey) ?? 0) > 0;
}

function getCachePaths(cacheDir: string, cacheKey: string) {
  return {
    dataPath: path.join(cacheDir, `${cacheKey}.pkg`),
    metaPath: path.join(cacheDir, `${cacheKey}.json`),
  };
}

function readValidCacheMeta(
  cacheDir: string,
  cacheKey: string,
  expectedSha256: string,
  ttlMs: number,
  now = Date.now(),
): (CacheMetaFile & { filePath: string }) | null {
  const { dataPath, metaPath } = getCachePaths(cacheDir, cacheKey);
  try {
    if (!fs.existsSync(dataPath) || !fs.existsSync(metaPath)) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<CacheMetaFile>;
    if (
      typeof meta.sha256 !== "string" ||
      typeof meta.md5 !== "string" ||
      typeof meta.size !== "number" ||
      typeof meta.createdAt !== "number"
    ) {
      return null;
    }
    if (now - meta.createdAt > ttlMs) return null;
    if (expectedSha256 && meta.sha256.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
      return null;
    }
    const stat = fs.statSync(dataPath);
    if (!stat.isFile() || stat.size !== meta.size) return null;

    const updated: CacheMetaFile = {
      cacheKey,
      url: typeof meta.url === "string" ? meta.url : "",
      fileName: typeof meta.fileName === "string" ? meta.fileName : "",
      sha256: meta.sha256,
      md5: meta.md5,
      size: meta.size,
      createdAt: meta.createdAt,
      lastAccessedAt: now,
    };
    try {
      fs.writeFileSync(metaPath, JSON.stringify(updated), "utf8");
    } catch {
      // 忽略访问时间更新失败
    }
    return { ...updated, filePath: dataPath };
  } catch {
    return null;
  }
}

/** 清理过期、损坏及超出总容量上限的缓存文件（自动跳过仍在租约中的文件） */
export function prunePackageCache(opts: {
  cacheDir?: string;
  ttlMs?: number;
  maxBytes?: number;
  now?: number;
} = {}): { removedFiles: number; remainingBytes: number } {
  const cacheDir = resolvePackageCacheDir(opts.cacheDir);
  const ttlMs = opts.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_CACHE_MAX_BYTES;
  const now = opts.now ?? Date.now();

  if (!fs.existsSync(cacheDir)) return { removedFiles: 0, remainingBytes: 0 };

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return { removedFiles: 0, remainingBytes: 0 };
  }

  let removedFiles = 0;
  const candidates: Array<{
    cacheKey: string;
    dataPath: string;
    metaPath: string;
    size: number;
    lastAccessedAt: number;
    leased: boolean;
  }> = [];

  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const fullPath = path.join(cacheDir, ent.name);

    // 清理异常残留超过 1 小时的 .part 临时文件
    if (ent.name.endsWith(".part")) {
      try {
        const st = fs.statSync(fullPath);
        if (now - st.mtimeMs > 3600_000) {
          fs.rmSync(fullPath, { force: true });
          removedFiles++;
        }
      } catch {
        // ignore
      }
      continue;
    }

    if (!ent.name.endsWith(".pkg")) continue;
    const cacheKey = ent.name.slice(0, -4);
    const { dataPath, metaPath } = getCachePaths(cacheDir, cacheKey);
    const leased = isLeased(cacheKey);

    let size = 0;
    let createdAt = 0;
    let lastAccessedAt = 0;
    let validMeta = false;
    try {
      const st = fs.statSync(dataPath);
      size = st.size;
      createdAt = st.mtimeMs;
      lastAccessedAt = st.mtimeMs;
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<CacheMetaFile>;
        if (typeof meta.createdAt === "number" && typeof meta.size === "number" && meta.size === size) {
          createdAt = meta.createdAt;
          lastAccessedAt = typeof meta.lastAccessedAt === "number" ? meta.lastAccessedAt : meta.createdAt;
          validMeta = true;
        }
      }
    } catch {
      continue;
    }

    if (!leased && (!validMeta || now - createdAt > ttlMs)) {
      fs.rmSync(dataPath, { force: true });
      fs.rmSync(metaPath, { force: true });
      removedFiles++;
      continue;
    }

    candidates.push({ cacheKey, dataPath, metaPath, size, lastAccessedAt, leased });
  }

  // 清理没有对应 .pkg 的孤儿 .json 元数据文件
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
    const cacheKey = ent.name.slice(0, -5);
    if (!isLeased(cacheKey) && !fs.existsSync(path.join(cacheDir, `${cacheKey}.pkg`))) {
      fs.rmSync(path.join(cacheDir, ent.name), { force: true });
    }
  }

  let totalBytes = candidates.reduce((acc, item) => acc + item.size, 0);
  if (totalBytes > maxBytes) {
    candidates.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    for (const item of candidates) {
      if (totalBytes <= maxBytes) break;
      if (item.leased) continue;
      fs.rmSync(item.dataPath, { force: true });
      fs.rmSync(item.metaPath, { force: true });
      totalBytes -= item.size;
      removedFiles++;
    }
  }

  return { removedFiles, remainingBytes: Math.max(0, totalBytes) };
}

/**
 * 获取本地共享缓存中的已校验安装包：
 * - 命中有效缓存时 0 网络下载、0 重复哈希，直接返回带租约的文件路径；
 * - 多个网盘并发请求同一安装包时通过 single-flight 合并为单次下载；
 * - 调用方上传完成后必须在 `finally` 中调用 `lease.release()`。
 */
export async function acquireCachedPackage(
  url: string,
  expectedSha256: string,
  opts: AcquireCachedPackageOptions,
): Promise<CachedPackageLease> {
  const cacheDir = resolvePackageCacheDir(opts.cacheDir);
  const ttlMs = opts.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_CACHE_MAX_BYTES;
  const cacheKey = buildPackageCacheKey(url, expectedSha256);
  const flightKey = `${cacheDir}::${cacheKey}`;

  fs.mkdirSync(cacheDir, { recursive: true });

  const cached = readValidCacheMeta(cacheDir, cacheKey, expectedSha256, ttlMs);
  if (cached) {
    const release = addLease(cacheKey);
    workerLogger.info("cache", `命中本地安装包缓存，跳过重复下载`, {
      fileName: opts.fileName || cached.fileName || cacheKey,
      sizeMB: Number((cached.size / (1024 * 1024)).toFixed(1)),
    });
    return {
      filePath: cached.filePath,
      cacheKey,
      sha256: cached.sha256,
      md5: cached.md5,
      size: cached.size,
      fromCache: true,
      release,
    };
  }

  const existingFlight = inFlightDownloads.get(flightKey);
  if (existingFlight) {
    const release = addLease(cacheKey);
    try {
      const done = await existingFlight;
      workerLogger.info("cache", `复用并发下载中的安装包（single-flight）`, {
        fileName: opts.fileName || done.fileName || cacheKey,
        sizeMB: Number((done.size / (1024 * 1024)).toFixed(1)),
      });
      return {
        filePath: done.filePath,
        cacheKey,
        sha256: done.sha256,
        md5: done.md5,
        size: done.size,
        fromCache: true,
        release,
      };
    } catch (err) {
      release();
      throw err;
    }
  }

  const release = addLease(cacheKey);
  const { dataPath, metaPath } = getCachePaths(cacheDir, cacheKey);
  const partPath = path.join(cacheDir, `${cacheKey}.${randomUUID()}.part`);

  const downloadPromise = (async (): Promise<CacheMetaFile & { filePath: string }> => {
    try {
      const result = await opts.downloader(url, expectedSha256, partPath);
      const now = Date.now();
      const meta: CacheMetaFile = {
        cacheKey,
        url,
        fileName: opts.fileName ?? "",
        sha256: result.sha256,
        md5: result.md5,
        size: result.size,
        createdAt: now,
        lastAccessedAt: now,
      };
      fs.renameSync(partPath, dataPath);
      const metaTmp = `${metaPath}.${randomUUID()}.tmp`;
      fs.writeFileSync(metaTmp, JSON.stringify(meta), "utf8");
      fs.renameSync(metaTmp, metaPath);
      prunePackageCache({ cacheDir, ttlMs, maxBytes, now });
      return { ...meta, filePath: dataPath };
    } catch (err) {
      fs.rmSync(partPath, { force: true });
      throw err;
    } finally {
      inFlightDownloads.delete(flightKey);
    }
  })();

  inFlightDownloads.set(flightKey, downloadPromise);
  try {
    const done = await downloadPromise;
    return {
      filePath: done.filePath,
      cacheKey,
      sha256: done.sha256,
      md5: done.md5,
      size: done.size,
      fromCache: false,
      release,
    };
  } catch (err) {
    release();
    throw err;
  }
}

/** 将缓存文件零拷贝硬链接至目标文件名（供迅雷网页上传使用真实文件名）；跨分区时自动回退复制 */
export function materializeCachedFileToPath(cachedFilePath: string, destPath: string): void {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.rmSync(destPath, { force: true });
  try {
    fs.linkSync(cachedFilePath, destPath);
  } catch {
    fs.copyFileSync(cachedFilePath, destPath);
  }
}
