import { createHash } from "node:crypto";
import fs from "node:fs";
import { isAllowedPackageDownloadUrl, SAFE_PACKAGE_FILE_NAME_RE } from "@openpick/shared/worker";
import { downloadAndHashPackage, ShareLinkError, type BaiduSyncPackage } from "./baidu.ts";
import { workerLogger } from "./logger.ts";
import { acquireCachedPackage } from "./package-cache.ts";

const OPEN_API_BASE = "https://open-api.123pan.com";
const WEB_LOGIN_BASE = "https://login.123pan.com";
const WEB_API_BASE = "https://yun.123pan.cn/b";
const DEFAULT_SHARE_DOMAIN = "https://www.123pan.cn/s/";
const PAN123_UPLOAD_CONCURRENCY = 4;
const PAN123_PRESIGN_BATCH_SIZE = 10;
const PAN123_SLICE_RETRIES = 3;

const WEB_COMMON_HEADERS = {
  "app-version": "3",
  platform: "web",
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
};

let cachedOpenToken = "";
let cachedOpenTokenExpiresAt = 0;

let cachedWebToken = "";
let cachedWebCookie = "";
let pendingWebLogin: Promise<{ token: string; cookie: string }> | null = null;

const TRANSIENT_PAN123_CODES = new Set([408, 429, 500, 502, 503, 504, 5206]);
const TRANSIENT_PAN123_MSG_RE =
  /超时|请稍后重试|系统繁忙|服务(?:异常|繁忙|不可用)|网络(?:异常|超时|错误)|限流|频繁|timeout|timed out|aborted|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|HTTP 5\d\d|HTTP 429/i;

/** 判断 123云盘接口/登录错误是否属于服务端临时抖动（如 code=5206 登录超时），此类错误应重试而非触发全局致命停机 */
export function isTransientPan123Error(code?: number, message?: string, httpStatus?: number): boolean {
  if (typeof httpStatus === "number" && (httpStatus === 408 || httpStatus === 429 || httpStatus >= 500)) {
    return true;
  }
  if (typeof code === "number" && TRANSIENT_PAN123_CODES.has(code)) {
    return true;
  }
  return Boolean(message && TRANSIENT_PAN123_MSG_RE.test(message));
}

interface Pan123ApiEnvelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

function isWebAuthMode(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.PAN123_WEB_TOKEN?.trim()) return true;
  return Boolean(env.PAN123_PASSPORT?.trim() && env.PAN123_PASSWORD?.trim());
}

/** 判断 123云盘凭据是否已配置（优先免费普通账号网页模式，其次兼容 OpenAPI v2 模式） */
export function hasPan123Config(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isWebAuthMode(env)) return true;
  if (env.PAN123_ACCESS_TOKEN?.trim()) return true;
  return Boolean(env.PAN123_CLIENT_ID?.trim() && env.PAN123_CLIENT_SECRET?.trim());
}

/** 规范化拼接 123云盘分享短链（默认 https://www.123pan.cn/s/<shareKey>） */
export function buildPan123ShareUrl(shareKey: string, shareDomain = process.env.PAN123_SHARE_DOMAIN): string {
  const key = shareKey.trim().replace(/^\/+/, "");
  if (!key) return "";
  const base = (shareDomain?.trim() || DEFAULT_SHARE_DOMAIN).replace(/\/+$/, "");
  return `${base}/${key}`;
}

/* ============================================================================
 * 模式 A：普通账号免费网页端接口（yun.123pan.cn/b + login.123pan.com，0 费用）
 * 支持账号密码自动登录，token 过期（code=401/20101）时自动重新登录续期。
 * ============================================================================ */

async function ensureWebSession(forceRelogin = false): Promise<{ token: string; cookie: string }> {
  const manualToken = process.env.PAN123_WEB_TOKEN?.trim();
  if (manualToken && !forceRelogin) {
    return { token: manualToken, cookie: `authorToken=${manualToken}` };
  }

  if (!forceRelogin && cachedWebToken) {
    return { token: cachedWebToken, cookie: cachedWebCookie };
  }

  if (pendingWebLogin) {
    return pendingWebLogin;
  }

  const passport = process.env.PAN123_PASSPORT?.trim();
  const password = process.env.PAN123_PASSWORD?.trim();
  if (!passport || !password) {
    if (manualToken) {
      throw new ShareLinkError("123云盘 PAN123_WEB_TOKEN 已过期且未配置账号密码，无法自动续期");
    }
    throw new Error("未配置 123云盘账号密码（PAN123_PASSPORT / PAN123_PASSWORD）");
  }

  const loginPromise = (async (): Promise<{ token: string; cookie: string }> => {
    const maxAttempts = 3;
    let lastTransientMsg = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${WEB_LOGIN_BASE}/api/user/sign_in`, {
          method: "POST",
          headers: { ...WEB_COMMON_HEADERS, "content-type": "application/json" },
          body: JSON.stringify({ passport, password, remember: true }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastTransientMsg = `123云盘登录请求超时/网络异常: ${msg}`;
        if (attempt < maxAttempts) {
          workerLogger.warn("pan123", `${lastTransientMsg}，第 ${attempt}/${maxAttempts} 次重试...`);
          await new Promise((r) => setTimeout(r, 2_000 * attempt));
          continue;
        }
        throw new Error(lastTransientMsg);
      }

      if (!res.ok) {
        const msg = `123云盘登录失败: HTTP ${res.status}`;
        if (isTransientPan123Error(undefined, msg, res.status)) {
          lastTransientMsg = msg;
          if (attempt < maxAttempts) {
            workerLogger.warn("pan123", `${msg}，第 ${attempt}/${maxAttempts} 次重试...`);
            await new Promise((r) => setTimeout(r, 2_000 * attempt));
            continue;
          }
          throw new Error(msg);
        }
        throw new ShareLinkError(msg);
      }

      const setCookies =
        typeof res.headers.getSetCookie === "function"
          ? res.headers.getSetCookie().map((c) => c.split(";")[0]).filter(Boolean)
          : [];
      const json = (await res.json()) as Pan123ApiEnvelope<{ token?: string }>;
      if ((json.code !== 200 && json.code !== 0) || !json.data?.token) {
        const msg = `123云盘登录失败 (code=${json.code}): ${json.message ?? "unknown"}`;
        if (isTransientPan123Error(json.code, json.message)) {
          lastTransientMsg = msg;
          if (attempt < maxAttempts) {
            workerLogger.warn("pan123", `${msg}（服务端临时超时），第 ${attempt}/${maxAttempts} 次重试...`);
            await new Promise((r) => setTimeout(r, 2_500 * attempt));
            continue;
          }
          // 服务端临时抖动（如 code=5206 登录超时）仅使单条任务失败待下轮重试，不触发全局致命停机
          throw new Error(msg);
        }
        throw new ShareLinkError(msg);
      }

      cachedWebToken = json.data.token;
      cachedWebCookie = [...setCookies, `authorToken=${cachedWebToken}`].join("; ");
      return { token: cachedWebToken, cookie: cachedWebCookie };
    }
    throw new Error(lastTransientMsg || "123云盘登录暂时失败，请稍后重试");
  })();

  pendingWebLogin = loginPromise;
  try {
    return await loginPromise;
  } finally {
    if (pendingWebLogin === loginPromise) pendingWebLogin = null;
  }
}

async function pan123WebRequest<T>(
  apiPath: string,
  body?: Record<string, unknown>,
  options: { method?: "GET" | "POST"; timeoutMs?: number } = {},
): Promise<T> {
  const base = (process.env.PAN123_WEB_BASE?.trim() || WEB_API_BASE).replace(/\/+$/, "");

  for (let attempt = 0; attempt < 2; attempt++) {
    const { token, cookie } = await ensureWebSession(attempt > 0);
    const res = await fetch(`${base}/api/${apiPath.replace(/^\/+/, "")}`, {
      method: options.method ?? "POST",
      headers: {
        ...WEB_COMMON_HEADERS,
        authorization: `Bearer ${token}`,
        cookie,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? 25_000),
    });
    if (!res.ok) {
      throw new Error(`123云盘网页接口失败 (${apiPath}): HTTP ${res.status}`);
    }
    const json = (await res.json()) as Pan123ApiEnvelope<T>;
    // 401 / 20101 表示 token 失效，清缓存并自动用账号密码重登续期一次
    if ((json.code === 401 || json.code === 20101) && attempt === 0) {
      cachedWebToken = "";
      cachedWebCookie = "";
      workerLogger.warn("pan123", `123云盘 token 失效 (code=${json.code})，自动重新登录续期`);
      continue;
    }
    if ((json.code !== 0 && json.code !== 200) || json.data === undefined) {
      throw new Error(`123云盘网页接口返回错误 (${apiPath}, code=${json.code}): ${json.message ?? "unknown"}`);
    }
    return json.data;
  }

  throw new ShareLinkError(`123云盘鉴权续期失败 (${apiPath})`);
}

interface Pan123WebEntry {
  FileId?: number;
  FileName?: string;
  Type?: number;
  Trashed?: boolean;
}

async function* listWebEntries(parentFileId: number) {
  for (let page = 1; page <= 20; page++) {
    const query = new URLSearchParams({
      driveId: "0",
      limit: "100",
      next: "0",
      orderBy: "file_id",
      orderDirection: "asc",
      parentFileId: String(parentFileId),
      trashed: "false",
      inDirectSpace: "false",
      event: "homeListFile",
      Page: String(page),
    });
    const data = await pan123WebRequest<{
      Next?: string | number;
      InfoList?: Pan123WebEntry[];
    }>(`file/list/new?${query.toString()}`, undefined, { method: "GET" });

    const list = data.InfoList ?? [];
    yield* list.filter((item) => item.FileId && !item.Trashed);
    if (!list.length || String(data.Next ?? "-1") === "-1") break;
  }
}

async function findWebEntry(parentFileId: number, matches: (item: Pan123WebEntry) => boolean): Promise<Pan123WebEntry | null> {
  for await (const item of listWebEntries(parentFileId)) {
    if (matches(item)) return item;
  }
  return null;
}

async function findWebChildDir(parentFileId: number, dirName: string): Promise<number | null> {
  return (await findWebEntry(parentFileId, (item) => item.Type === 1 && item.FileName === dirName))?.FileId ?? null;
}

export async function listPan123CleanupFolders(root: string, slug: string, version: string) {
  const web = isWebAuthMode();
  const findDir = web ? findWebChildDir : findOpenChildDir;
  const rootId = await findDir(0, root);
  const parentId = rootId === null ? null : await findDir(rootId, slug);
  const currentId = parentId === null ? null : await findDir(parentId, version);
  if (parentId === null || currentId === null) throw new Error("123 云盘缺少当前版本目录");
  const folders: string[] = [];
  const files: string[] = [];
  if (web) {
    for await (const item of listWebEntries(parentId)) if (item.Type === 1 && item.FileName) folders.push(item.FileName);
    for await (const item of listWebEntries(currentId)) if (item.Type === 0 && item.FileName) files.push(item.FileName);
  } else {
    for await (const item of listOpenEntries(parentId)) if (item.type === 1 && item.filename) folders.push(item.filename);
    for await (const item of listOpenEntries(currentId)) if (item.type === 0 && item.filename) files.push(item.filename);
  }
  return { folders, files };
}

export async function trashRetiredPan123Folder(root: string, slug: string, oldVersion: string, currentVersion: string) {
  if (oldVersion === currentVersion) throw new Error("当前 123 云盘目录仍在使用");
  const web = isWebAuthMode();
  const findDir = web ? findWebChildDir : findOpenChildDir;
  const rootId = await findDir(0, root);
  const parentId = rootId === null ? null : await findDir(rootId, slug);
  if (parentId === null) throw new Error("123 云盘缺少已登记的应用目录");
  const currentId = await findDir(parentId, currentVersion);
  if (currentId === null) throw new Error("123 云盘当前版本目录不存在");
  if (web) {
    const currentFile = await findWebEntry(currentId, (item) => item.Type === 0);
    if (!currentFile) throw new Error("123 云盘当前版本目录没有安装包");
    const old = await findWebEntry(parentId, (item) => item.Type === 1 && item.FileName === oldVersion);
    if (!old?.FileId) return;
    const { token, cookie } = await ensureWebSession();
    const base = process.env.PAN123_WEB_BASE?.trim();
    const endpoint = new URL("/a/api/file/trash", base || "https://www.123pan.com");
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { ...WEB_COMMON_HEADERS, authorization: `Bearer ${token}`, cookie, "content-type": "application/json" },
      body: JSON.stringify({ driveId: 0, fileTrashInfoList: [old], operation: true }),
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
    });
    const result = await res.json() as { code?: number };
    if (!res.ok || (result.code !== 0 && result.code !== 200)) {
      throw new Error(`123 云盘移动至回收站失败 (HTTP ${res.status}, code=${result.code ?? "unknown"})`);
    }
  } else {
    const current = await pan123OpenRequest<{ fileList?: Array<{ type?: number; trashed?: number }> }>(
      `/api/v2/file/list?parentFileId=${currentId}&limit=100`);
    if (!current.fileList?.some((entry) => entry.type === 0 && !entry.trashed)) {
      throw new Error("123 云盘当前版本目录没有安装包");
    }
    const oldId = await findDir(parentId, oldVersion);
    if (oldId === null) return;
    await pan123OpenRequest("/api/v1/file/trash", { method: "POST", body: { fileIDs: [oldId] } });
  }
  if (await findDir(parentId, oldVersion) !== null) throw new Error("123 云盘旧目录仍可见，稍后复核");
}

async function ensurePan123WebDir(parentFileId: number, name: string): Promise<number> {
  const existing = await findWebChildDir(parentFileId, name);
  if (existing !== null) return existing;

  const data = await pan123WebRequest<{ FileId?: number; Info?: { FileId?: number } }>("file/upload_request", {
    driveId: 0,
    duplicate: 0,
    etag: "",
    fileName: name,
    parentFileId,
    size: 0,
    type: 1,
    NotReuse: false,
  });
  const dirId = data.Info?.FileId ?? data.FileId;
  if (!dirId) throw new Error(`123云盘创建/复用目录失败: ${name}`);
  return dirId;
}

async function putS3Chunk(presignedUrl: string, chunk: Uint8Array<ArrayBuffer>, label: string): Promise<void> {
  const res = await fetch(presignedUrl, {
    method: "PUT",
    body: new Blob([chunk]),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) {
    throw new Error(`123云盘 S3 上传失败 (${label}): HTTP ${res.status}`);
  }
}

async function uploadLocalFileWeb(
  parentFileId: number,
  fileName: string,
  localPath: string,
  md5: string,
  size: number,
  isStopping: () => boolean,
  onSliceProgress?: (sliceNo: number, totalSlices: number) => void,
): Promise<number> {
  const ud = await pan123WebRequest<{
    FileId?: number;
    Reuse?: boolean;
    SliceSize?: number;
    Bucket?: string;
    Key?: string;
    StorageNode?: string;
    UploadId?: string;
    Info?: { FileId?: number };
  }>("file/upload_request", {
    driveId: 0,
    duplicate: 2, // 同名覆盖，确保版本文件一致
    etag: md5,
    fileName,
    parentFileId,
    size,
    type: 0,
    NotReuse: false,
  });

  if (ud.Reuse) {
    return ud.Info?.FileId ?? ud.FileId ?? 0;
  }

  const sliceSize = Math.max(1024 * 1024, Number(ud.SliceSize) || 16 * 1024 * 1024);
  const s3Meta = {
    bucket: ud.Bucket ?? "",
    key: ud.Key ?? "",
    storageNode: ud.StorageNode ?? "",
    uploadId: ud.UploadId ?? "",
  };
  const isMultipart = size > sliceSize;

  if (!isMultipart) {
    onSliceProgress?.(1, 1);
    const auth = await pan123WebRequest<{ presignedUrls?: Record<string, string> }>("file/s3_upload_object/auth", s3Meta);
    const putUrl = auth.presignedUrls?.["1"];
    if (!putUrl) throw new Error(`123云盘未返回单片 S3 上传地址: ${fileName}`);
    const bytes = fs.readFileSync(localPath);
    await putS3Chunk(putUrl, new Uint8Array(bytes), fileName);
  } else {
    const totalSlices = Math.max(1, Math.ceil(size / sliceSize));
    const presignedUrlMap = new Map<number, string>();
    for (let batchStart = 1; batchStart <= totalSlices; batchStart += PAN123_PRESIGN_BATCH_SIZE) {
      if (isStopping()) throw new Error("收到退出信号，中止 123云盘分片上传");
      const batchEnd = Math.min(totalSlices, batchStart + PAN123_PRESIGN_BATCH_SIZE - 1);
      const prep = await pan123WebRequest<{ presignedUrls?: Record<string, string> }>(
        "file/s3_repare_upload_parts_batch",
        { ...s3Meta, partNumberStart: batchStart, partNumberEnd: batchEnd + 1 },
      );
      for (const [k, v] of Object.entries(prep.presignedUrls ?? {})) {
        const num = Number(k);
        if (Number.isFinite(num) && v) presignedUrlMap.set(num, v);
      }
    }

    const handle = await fs.promises.open(localPath, "r");
    let nextSlice = 1;
    let completedSlices = 0;
    const workerCount = Math.min(PAN123_UPLOAD_CONCURRENCY, totalSlices);

    const fetchSinglePresignedUrl = async (sliceNo: number): Promise<string> => {
      const prep = await pan123WebRequest<{ presignedUrls?: Record<string, string> }>(
        "file/s3_repare_upload_parts_batch",
        { ...s3Meta, partNumberStart: sliceNo, partNumberEnd: sliceNo + 1 },
      );
      const url = prep.presignedUrls?.[String(sliceNo)];
      if (!url) throw new Error(`123云盘未返回分片 ${sliceNo} 上传地址: ${fileName}`);
      return url;
    };

    try {
      const uploadWorker = async () => {
        while (true) {
          if (isStopping()) throw new Error("收到退出信号，中止 123云盘分片上传");
          const sliceNo = nextSlice++;
          if (sliceNo > totalSlices) return;

          const offset = (sliceNo - 1) * sliceSize;
          const chunkLen = Math.min(sliceSize, size - offset);
          const buf = Buffer.allocUnsafe(chunkLen);
          const { bytesRead } = await handle.read(buf, 0, chunkLen, offset);
          const sliceBuf = bytesRead === chunkLen ? buf : buf.subarray(0, bytesRead);
          const chunkView = new Uint8Array(sliceBuf);

          let lastErr: unknown;
          let putUrl = presignedUrlMap.get(sliceNo) ?? "";
          for (let attempt = 1; attempt <= PAN123_SLICE_RETRIES; attempt++) {
            if (isStopping()) throw new Error("收到退出信号，中止 123云盘分片上传");
            try {
              if (!putUrl || attempt > 1) {
                putUrl = await fetchSinglePresignedUrl(sliceNo);
              }
              await putS3Chunk(putUrl, chunkView, `${fileName}#${sliceNo}/${totalSlices}`);
              lastErr = null;
              break;
            } catch (err) {
              lastErr = err;
              if (attempt < PAN123_SLICE_RETRIES && !isStopping()) {
                await new Promise((r) => setTimeout(r, 800 * attempt));
              }
            }
          }
          if (lastErr) throw lastErr;
          completedSlices++;
          onSliceProgress?.(completedSlices, totalSlices);
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => uploadWorker()));
    } finally {
      await handle.close().catch(() => {});
    }
  }

  await pan123WebRequest("file/upload_complete/v2", {
    FileId: ud.FileId ?? 0,
    ...s3Meta,
    isMultipart,
  }, { timeoutMs: 30_000 });

  return ud.FileId ?? 0;
}

async function createPan123WebShareLink(slug: string, dirId: number): Promise<string> {
  try {
    const data = await pan123WebRequest<{ ShareKey?: string; shareKey?: string }>("share/create", {
      driveId: 0,
      event: "shareCreate",
      fileIdList: String(dirId),
      shareName: slug,
      expiration: "9999-12-31T23:59:59+08:00", // 永久有效
      sharePwd: "", // 无提取码
      displayStatus: 2,
      fillPwdSwitch: 1,
      isPayShare: false,
      isReward: 0,
      payAmount: 0,
      renameVisible: false,
      resourceDesc: "",
      trafficLimit: 0,
      trafficLimitSwitch: 1,
      trafficSwitch: 1, // 关闭免登录流量包，0 成本
    });
    const key = data.ShareKey || data.shareKey || "";
    const shareUrl = key ? buildPan123ShareUrl(key) : "";
    if (!shareUrl) {
      throw new ShareLinkError(`123云盘创建分享未返回 ShareKey: ${slug}`);
    }
    return shareUrl;
  } catch (error) {
    if (error instanceof ShareLinkError) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    if (isTransientPan123Error(undefined, msg)) {
      throw new Error(`123云盘分享链接创建暂时失败 (${slug}): ${msg}`);
    }
    throw new ShareLinkError(`123云盘分享链接创建失败 (${slug}): ${msg}`);
  }
}

/* ============================================================================
 * 模式 B：官方 OpenAPI v2 接口（需开发者权益包，保留兼容）
 * ============================================================================ */

async function getPan123OpenAccessToken(): Promise<string> {
  const direct = process.env.PAN123_ACCESS_TOKEN?.trim();
  if (direct) return direct;

  if (cachedOpenToken && Date.now() < cachedOpenTokenExpiresAt - 10 * 60_000) {
    return cachedOpenToken;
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

  cachedOpenToken = json.data.accessToken;
  const parsedExp = json.data.expiredAt ? Date.parse(json.data.expiredAt) : NaN;
  cachedOpenTokenExpiresAt = Number.isFinite(parsedExp) ? parsedExp : Date.now() + 24 * 3600_000;
  return cachedOpenToken;
}

async function pan123OpenRequest<T>(
  endpoint: string,
  options: { method?: "GET" | "POST"; body?: Record<string, unknown>; baseUrl?: string; timeoutMs?: number } = {},
): Promise<T> {
  const token = await getPan123OpenAccessToken();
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

async function* listOpenEntries(parentFileId: number) {
  let lastFileId = 0;
  for (let page = 0; page < 20; page++) {
    const query = new URLSearchParams({
      parentFileId: String(parentFileId),
      limit: "100",
      ...(lastFileId > 0 ? { lastFileId: String(lastFileId) } : {}),
    });
    const data = await pan123OpenRequest<{
      lastFileId?: number;
      fileList?: Array<{ fileId?: number; filename?: string; type?: number; trashed?: number }>;
    }>(`/api/v2/file/list?${query.toString()}`);

    const list = data.fileList ?? [];
    yield* list.filter((item) => item.fileId && !item.trashed);
    if (!data.lastFileId || data.lastFileId === -1 || list.length === 0) break;
    lastFileId = data.lastFileId;
  }
}

async function findOpenChildDir(parentFileId: number, dirName: string): Promise<number | null> {
  for await (const item of listOpenEntries(parentFileId)) {
    if (item.type === 1 && item.filename === dirName) return item.fileId ?? null;
  }
  return null;
}

async function ensurePan123OpenDir(parentID: number, name: string): Promise<number> {
  const existing = await findOpenChildDir(parentID, name);
  if (existing !== null) return existing;
  const created = await pan123OpenRequest<{ dirID?: number }>("/upload/v1/file/mkdir", {
    method: "POST",
    body: { name, parentID },
  });
  if (!created.dirID) {
    throw new Error(`123云盘创建目录失败: ${name}`);
  }
  return created.dirID;
}

async function uploadOpenSliceToPan123(
  uploadServer: string,
  preuploadID: string,
  sliceNo: number,
  sliceBuf: Buffer,
): Promise<void> {
  const token = await getPan123OpenAccessToken();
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

async function uploadLocalFileOpen(
  parentFileID: number,
  fileName: string,
  localPath: string,
  md5: string,
  size: number,
  isStopping: () => boolean,
  onSliceProgress?: (sliceNo: number, totalSlices: number) => void,
): Promise<number> {
  const created = await pan123OpenRequest<{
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
      duplicate: 2,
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

  const handle = await fs.promises.open(localPath, "r");
  let nextSlice = 1;
  let completedSlices = 0;
  const workerCount = Math.min(PAN123_UPLOAD_CONCURRENCY, totalSlices);
  try {
    const uploadWorker = async () => {
      while (true) {
        if (isStopping()) throw new Error("收到退出信号，中止 123云盘分片上传");
        const sliceNo = nextSlice++;
        if (sliceNo > totalSlices) return;
        const offset = (sliceNo - 1) * sliceSize;
        const chunkLen = Math.min(sliceSize, size - offset);
        const buf = Buffer.allocUnsafe(chunkLen);
        const { bytesRead } = await handle.read(buf, 0, chunkLen, offset);
        const sliceBuf = bytesRead === chunkLen ? buf : buf.subarray(0, bytesRead);

        let lastErr: unknown;
        for (let attempt = 1; attempt <= PAN123_SLICE_RETRIES; attempt++) {
          if (isStopping()) throw new Error("收到退出信号，中止 123云盘分片上传");
          try {
            await uploadOpenSliceToPan123(uploadServer, created.preuploadID!, sliceNo, sliceBuf);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (attempt < PAN123_SLICE_RETRIES && !isStopping()) {
              await new Promise((r) => setTimeout(r, 800 * attempt));
            }
          }
        }
        if (lastErr) throw lastErr;
        completedSlices++;
        onSliceProgress?.(completedSlices, totalSlices);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => uploadWorker()));
  } finally {
    await handle.close().catch(() => {});
  }

  for (let attempt = 0; attempt < 30; attempt++) {
    const done = await pan123OpenRequest<{ completed?: boolean; fileID?: number }>("/upload/v2/file/upload_complete", {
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

async function createPan123OpenShareLink(slug: string, dirId: number): Promise<string> {
  try {
    const data = await pan123OpenRequest<{ shareID?: number; shareKey?: string }>("/api/v1/share/create", {
      method: "POST",
      body: {
        shareName: slug,
        shareExpire: 0,
        fileIDList: String(dirId),
        sharePwd: "",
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
    if (isTransientPan123Error(undefined, msg)) {
      throw new Error(`123云盘分享链接创建暂时失败 (${slug}): ${msg}`);
    }
    throw new ShareLinkError(`123云盘分享链接创建失败 (${slug}): ${msg}`);
  }
}

/**
 * 将选定的安装包流式下载、校验 SHA-256、上传至 123云盘 `/oss-index/<slug>/<version>/`，
 * 单版本同步分享对应版本目录，多版本同步共享软件目录。
 */
export async function uploadAndSharePackagesToPan123(
  slug: string,
  packages: BaiduSyncPackage[],
  isStopping: () => boolean,
  onProgress?: (detail: string) => void,
): Promise<{
  pan123Url: string;
  packageHashes: Array<{ version: string; fileName: string; sha256: string }>;
  managedFolder?: string;
}> {
  const useWebMode = isWebAuthMode();
  const ensureDir = useWebMode ? ensurePan123WebDir : ensurePan123OpenDir;
  const uploadFile = useWebMode ? uploadLocalFileWeb : uploadLocalFileOpen;
  const createShare = useWebMode ? createPan123WebShareLink : createPan123OpenShareLink;

  const rootParentId = Number(process.env.PAN123_ROOT_DIR_ID ?? "0") || 0;
  const rootDirName = (process.env.PAN123_ROOT_DIR_NAME ?? "oss-index").trim() || "oss-index";

  onProgress?.(`准备 123云盘目录 /${rootDirName}/${slug}`);
  const rootDirId = await ensureDir(rootParentId, rootDirName);
  const slugDirId = await ensureDir(rootDirId, slug);

  const versionDirCache = new Map<string, number>();
  const packageHashes: Array<{ version: string; fileName: string; sha256: string }> = [];

  for (let i = 0; i < packages.length; i++) {
    const pkg = packages[i];
    if (isStopping()) throw new Error("123云盘同步已停止");
    if (!SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName)) {
      throw new Error(`拒绝不安全的安装包文件名: ${pkg.fileName}`);
    }
    if (!isAllowedPackageDownloadUrl(pkg.officialUrl)) {
      throw new Error(`拒绝不安全的安装包下载来源: ${pkg.officialUrl}`);
    }

    let versionDirId = versionDirCache.get(pkg.version);
    if (versionDirId === undefined) {
      versionDirId = await ensureDir(slugDirId, pkg.version);
      versionDirCache.set(pkg.version, versionDirId);
    }

    const stepPrefix = `(${i + 1}/${packages.length})`;
    onProgress?.(`${stepPrefix} 下载校验 ${pkg.fileName}${pkg.sizeLabel ? ` (${pkg.sizeLabel})` : ""}`);
    workerLogger.info("pan123", `acquiring ${pkg.fileName} for ${slug}`, {
      size: pkg.sizeLabel || "unknown",
      mode: useWebMode ? "web" : "openapi",
    });

    const lease = await acquireCachedPackage(pkg.officialUrl, pkg.sha256, {
      fileName: pkg.fileName,
      downloader: downloadAndHashPackage,
    });
    const { filePath: localFile, sha256, md5, size, fromCache } = lease;
    packageHashes.push({ version: pkg.version, fileName: pkg.fileName, sha256 });

    onProgress?.(`${stepPrefix} ${fromCache ? "命中缓存，" : ""}上传 123云盘 ${pkg.fileName}`);
    workerLogger.info("pan123", `uploading ${pkg.fileName} to /${rootDirName}/${slug}/${pkg.version}/${pkg.fileName}`, {
      bytes: size,
      mode: useWebMode ? "web" : "openapi",
      fromCache,
    });
    try {
      const startedAt = Date.now();
      await uploadFile(
        versionDirId,
        pkg.fileName,
        localFile,
        md5,
        size,
        isStopping,
        (sliceNo, totalSlices) => {
          onProgress?.(`${stepPrefix} 上传 123云盘 ${pkg.fileName}（已完成 ${sliceNo}/${totalSlices} 片）`);
        },
      );
      const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000).toFixed(1);
      workerLogger.info("pan123", `uploaded ${pkg.fileName} (${elapsedSec}s, fromCache=${fromCache})`);
    } finally {
      lease.release();
    }
  }

  if (isStopping()) throw new Error("123云盘同步已停止");
  const onlyVersion = versionDirCache.size === 1 ? [...versionDirCache.entries()][0] : undefined;
  const shareDirId = onlyVersion ? onlyVersion[1] : slugDirId;
  const shareLabel = onlyVersion ? `${slug}-${onlyVersion[0]}` : slug;
  const sharePath = onlyVersion ? `/${rootDirName}/${slug}/${onlyVersion[0]}` : `/${rootDirName}/${slug}`;
  onProgress?.(`正在生成 123云盘永久分享链接 ${sharePath}`);
  const pan123Url = await createShare(shareLabel, shareDirId);
  return { pan123Url, packageHashes, managedFolder: onlyVersion && rootParentId === 0 ? sharePath : undefined };
}
