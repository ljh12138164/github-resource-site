import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isAllowedPackageDownloadUrl, SAFE_PACKAGE_FILE_NAME_RE } from "../shared/worker.ts";
import { downloadAndHashPackage, ShareLinkError, type BaiduSyncPackage } from "./baidu.ts";
import { workerLogger } from "./logger.ts";

const OPEN_API_BASE = "https://open-api.123pan.com";
const DEFAULT_SHARE_DOMAIN = "https://www.123pan.com/s/";

let cachedAccessToken = "";
let cachedTokenExpiresAt = 0;

interface Pan123ApiEnvelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

/** 判断 123云盘开放平台凭据是否已配置（支持直接传 Access Token 或 ClientID + ClientSecret） */
export function hasPan123Config(): boolean {
  if (process.env.PAN123_ACCESS_TOKEN?.trim()) return true;
  return Boolean(process.env.PAN123_CLIENT_ID?.trim() && process.env.PAN123_CLIENT_SECRET?.trim());
}

/** 规范化拼接 123云盘分享短链（默认 https://www.123pan.com/s/<shareKey>） */
export function buildPan123ShareUrl(shareKey: string, shareDomain = process.env.PAN123_SHARE_DOMAIN): string {
  const key = shareKey.trim().replace(/^\/+/, "");
  if (!key) return "";
  const base = (shareDomain?.trim() || DEFAULT_SHARE_DOMAIN).replace(/\/+$/, "");
  return `${base}/${key}`;
}

async function getPan123AccessToken(): Promise<string> {
  const direct = process.env.PAN123_ACCESS_TOKEN?.trim();
  if (direct) return direct;

  if (cachedAccessToken && Date.now() < cachedTokenExpiresAt - 10 * 60_000) {
    return cachedAccessToken;
  }

  const clientID = process.env.PAN123_CLIENT_ID?.trim();
  const clientSecret = process.env.PAN123_CLIENT_SECRET?.trim();
  if (!clientID || !clientSecret) {
    throw new Error("未配置 123云盘 OpenAPI 凭据（PAN123_CLIENT_ID / PAN123_CLIENT_SECRET 或 PAN123_ACCESS_TOKEN）");
  }

  const res = await fetch(`${OPEN_API_BASE}/api/v1/access_token`, {
    method: "POST",
    headers: {
      Platform: "open_platform",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ clientID, clientSecret }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`123云盘获取 access_token 失败: HTTP ${res.status}`);
  const json = (await res.json()) as Pan123ApiEnvelope<{ accessToken?: string; expiredAt?: string }>;
  if (json.code !== 0 || !json.data?.accessToken) {
    throw new Error(`123云盘获取 access_token 失败 (code=${json.code}): ${json.message ?? "unknown"}`);
  }

  cachedAccessToken = json.data.accessToken;
  const parsedExp = json.data.expiredAt ? Date.parse(json.data.expiredAt) : NaN;
  cachedTokenExpiresAt = Number.isFinite(parsedExp) ? parsedExp : Date.now() + 24 * 3600_000;
  return cachedAccessToken;
}

async function pan123Request<T>(
  endpoint: string,
  options: { method?: "GET" | "POST"; body?: Record<string, unknown>; baseUrl?: string; timeoutMs?: number } = {},
): Promise<T> {
  const token = await getPan123AccessToken();
  const base = (options.baseUrl ?? OPEN_API_BASE).replace(/\/+$/, "");
  const res = await fetch(`${base}${endpoint}`, {
    method: options.method ?? "GET",
    headers: {
      Platform: "open_platform",
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
  });
  if (!res.ok) {
    throw new Error(`123云盘接口失败 (${endpoint}): HTTP ${res.status}`);
  }
  const json = (await res.json()) as Pan123ApiEnvelope<T>;
  if (json.code !== 0 || json.data === undefined) {
    throw new Error(`123云盘接口返回错误 (${endpoint}, code=${json.code}): ${json.message ?? "unknown"}`);
  }
  return json.data;
}

async function findChildDir(parentFileId: number, dirName: string): Promise<number | null> {
  let lastFileId = 0;
  for (let page = 0; page < 20; page++) {
    const query = new URLSearchParams({
      parentFileId: String(parentFileId),
      limit: "100",
      ...(lastFileId > 0 ? { lastFileId: String(lastFileId) } : {}),
    });
    const data = await pan123Request<{
      lastFileId?: number;
      fileList?: Array<{ fileId?: number; filename?: string; type?: number; trashed?: number }>;
    }>(`/api/v2/file/list?${query.toString()}`);

    const list = data.fileList ?? [];
    const hit = list.find((item) => item.type === 1 && !item.trashed && item.filename === dirName);
    if (hit?.fileId) return hit.fileId;
    if (!data.lastFileId || data.lastFileId === -1 || list.length === 0) break;
    lastFileId = data.lastFileId;
  }
  return null;
}

async function ensurePan123Dir(parentID: number, name: string): Promise<number> {
  const existing = await findChildDir(parentID, name);
  if (existing !== null) return existing;
  const created = await pan123Request<{ dirID?: number }>("/upload/v1/file/mkdir", {
    method: "POST",
    body: { name, parentID },
  });
  if (!created.dirID) {
    throw new Error(`123云盘创建目录失败: ${name}`);
  }
  return created.dirID;
}

async function uploadSliceToPan123(
  uploadServer: string,
  preuploadID: string,
  sliceNo: number,
  sliceBuf: Buffer,
): Promise<void> {
  const token = await getPan123AccessToken();
  const sliceMD5 = createHash("md5").update(sliceBuf).digest("hex").toLowerCase();
  const form = new FormData();
  form.append("preuploadID", preuploadID);
  form.append("sliceNo", String(sliceNo));
  form.append("sliceMD5", sliceMD5);
  form.append("slice", new Blob([new Uint8Array(sliceBuf)]));

  const base = uploadServer.replace(/\/+$/, "");
  const res = await fetch(`${base}/upload/v2/file/slice`, {
    method: "POST",
    headers: {
      Platform: "open_platform",
      Authorization: `Bearer ${token}`,
    },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    throw new Error(`123云盘分片 ${sliceNo} 上传失败: HTTP ${res.status}`);
  }
  const json = (await res.json()) as Pan123ApiEnvelope<unknown>;
  if (json.code !== 0) {
    throw new Error(`123云盘分片 ${sliceNo} 返回错误 (code=${json.code}): ${json.message ?? "unknown"}`);
  }
}

async function uploadLocalFileToPan123(
  parentFileID: number,
  fileName: string,
  localPath: string,
  md5: string,
  size: number,
  isStopping: () => boolean,
  onSliceProgress?: (sliceNo: number, totalSlices: number) => void,
): Promise<number> {
  const created = await pan123Request<{
    fileID?: number;
    preuploadID?: string;
    reuse?: boolean;
    sliceSize?: number;
    servers?: string[];
  }>("/upload/v2/file/create", {
    method: "POST",
    body: {
      parentFileID,
      filename: fileName,
      etag: md5,
      size,
      duplicate: 2, // 同名覆盖，确保重传版本一致
    },
  });

  if (created.reuse) {
    return created.fileID ?? 0;
  }
  if (!created.preuploadID) {
    throw new Error(`123云盘初始化上传未返回 preuploadID: ${fileName}`);
  }

  const sliceSize = Math.max(1024 * 1024, created.sliceSize ?? 10 * 1024 * 1024);
  const uploadServer = created.servers?.[0] || OPEN_API_BASE;
  const totalSlices = Math.max(1, Math.ceil(size / sliceSize));

  const fd = fs.openSync(localPath, "r");
  try {
    for (let sliceNo = 1; sliceNo <= totalSlices; sliceNo++) {
      if (isStopping()) throw new Error("收到退出信号，中止 123云盘分片上传");
      const offset = (sliceNo - 1) * sliceSize;
      const chunkLen = Math.min(sliceSize, size - offset);
      const buf = Buffer.allocUnsafe(chunkLen);
      const bytesRead = fs.readSync(fd, buf, 0, chunkLen, offset);
      const sliceBuf = bytesRead === chunkLen ? buf : buf.subarray(0, bytesRead);
      onSliceProgress?.(sliceNo, totalSlices);
      await uploadSliceToPan123(uploadServer, created.preuploadID, sliceNo, sliceBuf);
    }
  } finally {
    fs.closeSync(fd);
  }

  // 确认合片完成（大文件服务端可能异步合并，最多轮询 30 次）
  for (let attempt = 0; attempt < 30; attempt++) {
    const done = await pan123Request<{ completed?: boolean; fileID?: number }>("/upload/v2/file/upload_complete", {
      method: "POST",
      baseUrl: uploadServer,
      body: { preuploadID: created.preuploadID },
      timeoutMs: 30_000,
    });
    if (done.completed) return done.fileID ?? 0;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`123云盘合片超时: ${fileName}`);
}

/** 为指定软件目录创建「永久有效、无提取码、不扣分享流量包」的公开分享链接 */
async function createPan123ShareLink(slug: string, dirId: number): Promise<string> {
  try {
    const data = await pan123Request<{ shareID?: number; shareKey?: string }>("/api/v1/share/create", {
      method: "POST",
      body: {
        shareName: slug,
        shareExpire: 0, // 0 = 永久有效
        fileIDList: String(dirId),
        sharePwd: "", // 无提取码，直达文件列表
      },
    });
    const shareUrl = data.shareKey ? buildPan123ShareUrl(data.shareKey) : "";
    if (!shareUrl) {
      throw new ShareLinkError(`123云盘创建分享未返回 shareKey: ${slug}`);
    }
    return shareUrl;
  } catch (error) {
    if (error instanceof ShareLinkError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    throw new ShareLinkError(`123云盘分享链接创建失败 (${slug}): ${msg}`);
  }
}

/**
 * 将当前版本的全部合法安装包流式下载、校验 SHA-256、上传至 123云盘 `/oss-index/<slug>/<version>/`，
 * 并对整软件目录 `/oss-index/<slug>` 生成永久免提取码分享链接（天然兼容多版本与 App 转存 ≥100MB 分佣）。
 */
export async function uploadAndSharePackagesToPan123(
  slug: string,
  packages: BaiduSyncPackage[],
  isStopping: () => boolean,
  onProgress?: (detail: string) => void,
): Promise<{
  pan123Url: string;
  packageHashes: Array<{ version: string; fileName: string; sha256: string }>;
}> {
  const rootParentId = Number(process.env.PAN123_ROOT_DIR_ID ?? "0") || 0;
  const rootDirName = (process.env.PAN123_ROOT_DIR_NAME ?? "oss-index").trim() || "oss-index";

  onProgress?.(`准备 123云盘目录 /${rootDirName}/${slug}`);
  const rootDirId = await ensurePan123Dir(rootParentId, rootDirName);
  const slugDirId = await ensurePan123Dir(rootDirId, slug);

  const versionDirCache = new Map<string, number>();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `oss-123-${slug}-`));
  const packageHashes: Array<{ version: string; fileName: string; sha256: string }> = [];

  try {
    for (let i = 0; i < packages.length; i++) {
      const pkg = packages[i];
      if (isStopping()) break;
      if (!SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName)) {
        throw new Error(`拒绝不安全的安装包文件名: ${pkg.fileName}`);
      }
      if (!isAllowedPackageDownloadUrl(pkg.officialUrl)) {
        throw new Error(`拒绝不安全的安装包下载来源: ${pkg.officialUrl}`);
      }

      let versionDirId = versionDirCache.get(pkg.version);
      if (versionDirId === undefined) {
        versionDirId = await ensurePan123Dir(slugDirId, pkg.version);
        versionDirCache.set(pkg.version, versionDirId);
      }

      const localFile = path.join(tempDir, `${randomUUID()}.pkg`);
      const stepPrefix = `(${i + 1}/${packages.length})`;
      onProgress?.(`${stepPrefix} 下载校验 ${pkg.fileName}${pkg.sizeLabel ? ` (${pkg.sizeLabel})` : ""}`);
      workerLogger.info("pan123", `downloading ${pkg.fileName} for ${slug}`, {
        size: pkg.sizeLabel || "unknown",
      });

      const { sha256, md5, size } = await downloadAndHashPackage(pkg.officialUrl, pkg.sha256, localFile);
      packageHashes.push({ version: pkg.version, fileName: pkg.fileName, sha256 });

      workerLogger.info("pan123", `uploading ${pkg.fileName} to /${rootDirName}/${slug}/${pkg.version}/${pkg.fileName}`, {
        bytes: size,
      });
      try {
        await uploadLocalFileToPan123(
          versionDirId,
          pkg.fileName,
          localFile,
          md5,
          size,
          isStopping,
          (sliceNo, totalSlices) => {
            onProgress?.(`${stepPrefix} 上传 123云盘 ${pkg.fileName}（分片 ${sliceNo}/${totalSlices}）`);
          },
        );
      } finally {
        fs.rmSync(localFile, { force: true });
      }
    }

    onProgress?.(`正在生成 123云盘永久分享链接 /${rootDirName}/${slug}`);
    const pan123Url = await createPan123ShareLink(slug, slugDirId);
    return { pan123Url, packageHashes };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
