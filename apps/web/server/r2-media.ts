import { execFile } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { asFetchBody } from "@openpick/shared/worker";

const execFileAsync = promisify(execFile);

export type R2MediaKind = "snapshot" | "avatar" | "readme";

export interface R2MediaConfig {
  accountId: string;
  bucket: string;
  publicUrl: string;
  accessKeyId: string;
  secretAccessKey: string;
  usageApiToken?: string;
  maxStorageBytes?: number;
}

export interface DetectedImageType {
  contentType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/avif";
  ext: "png" | "jpg" | "webp" | "gif" | "avif";
}

export interface TranscodedImage {
  body: Buffer;
  contentType: string;
  ext: string;
}

export const MAX_UPLOAD_IMAGE_BYTES = 12 * 1024 * 1024;

/** Read at most one image; null means the stream exceeds the image size limit. */
export async function readWorkerMediaBody(body: ReadableStream<Uint8Array> | null): Promise<Buffer | null> {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  let buffer: Buffer | null = null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return buffer?.subarray(0, size) ?? Buffer.concat(chunks, size);
      if (!value.byteLength) continue;
      const nextSize = size + value.byteLength;
      if (nextSize > MAX_UPLOAD_IMAGE_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      if (!buffer && chunks.length < 1024) {
        chunks.push(value);
        size = nextSize;
        continue;
      }
      if (!buffer || nextSize > buffer.length) {
        const next = Buffer.allocUnsafe(
          Math.min(MAX_UPLOAD_IMAGE_BYTES, Math.max(nextSize, size * 2)),
        );
        if (buffer) buffer.copy(next, 0, 0, size);
        else {
          // Extremely fragmented streams switch to a flat buffer to bound chunk metadata.
          let offset = 0;
          for (const chunk of chunks) {
            next.set(chunk, offset);
            offset += chunk.byteLength;
          }
          chunks.length = 0;
        }
        buffer = next;
      }
      buffer.set(value, size);
      size = nextSize;
    }
  } finally {
    reader.releaseLock();
  }
}

export const R2_IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
/** Cloudflare R2 免费额度按十进制 10 GB-month 计费，默认在 9.5 GB 硬熔断留出 500 MB 余量 */
export const DEFAULT_R2_MAX_STORAGE_BYTES = 9_500_000_000;
export const R2_USAGE_CACHE_TTL_MS = 5 * 60 * 1000;

export function parseR2MaxStorageBytes(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_R2_MAX_STORAGE_BYTES;
  if (trimmed === "0") return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_R2_MAX_STORAGE_BYTES;
  return Math.floor(parsed);
}

function formatDecimalGb(bytes: number): string {
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}

export class R2StorageQuotaExceededError extends Error {
  readonly usedBytes: number;
  readonly maxBytes: number;
  readonly incomingBytes: number;

  constructor(usedBytes: number, maxBytes: number, incomingBytes: number) {
    super(
      `R2 存储已达保护上限 (${formatDecimalGb(usedBytes)} / ${formatDecimalGb(maxBytes)})，已暂停上传以防止超出免费额度`,
    );
    this.name = "R2StorageQuotaExceededError";
    this.usedBytes = usedBytes;
    this.maxBytes = maxBytes;
    this.incomingBytes = incomingBytes;
  }
}

interface R2UsageCacheEntry {
  usedBytes: number;
  uploadedSinceFetch: number;
  fetchedAt: number;
  inFlight?: Promise<number>;
}

const r2UsageCache = new Map<string, R2UsageCacheEntry>();

export function resetR2UsageCache(): void {
  r2UsageCache.clear();
}

function toSafeBytes(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function fetchMetricsTotalBytes(
  accountId: string,
  usageApiToken: string,
  fetchImpl: typeof fetch,
): Promise<number | null> {
  try {
    const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/metrics`, {
      headers: { Authorization: `Bearer ${usageApiToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      success?: boolean;
      result?: {
        standard?: {
          published?: { payloadSize?: unknown; metadataSize?: unknown };
          uploaded?: { payloadSize?: unknown; metadataSize?: unknown };
        };
        infrequentAccess?: {
          published?: { payloadSize?: unknown; metadataSize?: unknown };
          uploaded?: { payloadSize?: unknown; metadataSize?: unknown };
        };
      };
    };
    if (!json.success || !json.result) return null;
    const s = json.result.standard;
    const ia = json.result.infrequentAccess;
    return (
      toSafeBytes(s?.published?.payloadSize) +
      toSafeBytes(s?.published?.metadataSize) +
      toSafeBytes(s?.uploaded?.payloadSize) +
      toSafeBytes(s?.uploaded?.metadataSize) +
      toSafeBytes(ia?.published?.payloadSize) +
      toSafeBytes(ia?.published?.metadataSize) +
      toSafeBytes(ia?.uploaded?.payloadSize) +
      toSafeBytes(ia?.uploaded?.metadataSize)
    );
  } catch {
    return null;
  }
}

async function fetchBucketsSumBytes(
  accountId: string,
  usageApiToken: string,
  fetchImpl: typeof fetch,
): Promise<number | null> {
  try {
    const listRes = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets`, {
      headers: { Authorization: `Bearer ${usageApiToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!listRes.ok) return null;
    const listJson = (await listRes.json()) as {
      success?: boolean;
      result?: { buckets?: Array<{ name?: string }> };
    };
    if (!listJson.success || !Array.isArray(listJson.result?.buckets)) return null;
    const names = listJson.result.buckets
      .map((b) => b.name?.trim())
      .filter((name): name is string => Boolean(name));
    if (names.length === 0) return 0;

    const usages = await Promise.all(
      names.map(async (name) => {
        const res = await fetchImpl(
          `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${encodeURIComponent(name)}/usage`,
          {
            headers: { Authorization: `Bearer ${usageApiToken}` },
            signal: AbortSignal.timeout(10_000),
          },
        );
        if (!res.ok) return null;
        const json = (await res.json()) as {
          success?: boolean;
          result?: {
            payloadSize?: unknown;
            metadataSize?: unknown;
            infrequentAccessPayloadSize?: unknown;
            infrequentAccessMetadataSize?: unknown;
          };
        };
        if (!json.success || !json.result) return null;
        return (
          toSafeBytes(json.result.payloadSize) +
          toSafeBytes(json.result.metadataSize) +
          toSafeBytes(json.result.infrequentAccessPayloadSize) +
          toSafeBytes(json.result.infrequentAccessMetadataSize)
        );
      }),
    );
    if (usages.some((v) => v === null)) return null;
    return usages.reduce<number>((acc, val) => acc + (val ?? 0), 0);
  } catch {
    return null;
  }
}

/** 查询账号级 R2 总存储字节数：同时取 /r2/metrics 与全部桶 /usage 的较大值，兼顾实时性与全账号口径 */
export async function fetchAccountR2UsedBytes(
  accountId: string,
  usageApiToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number | null> {
  const [metricsBytes, bucketsBytes] = await Promise.all([
    fetchMetricsTotalBytes(accountId, usageApiToken, fetchImpl),
    fetchBucketsSumBytes(accountId, usageApiToken, fetchImpl),
  ]);
  if (metricsBytes === null && bucketsBytes === null) return null;
  return Math.max(metricsBytes ?? 0, bucketsBytes ?? 0);
}

export async function getEstimatedR2UsedBytes(options: {
  accountId: string;
  usageApiToken: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
}): Promise<number | null> {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? R2_USAGE_CACHE_TTL_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const currentTime = now();
  const cached = r2UsageCache.get(options.accountId);

  if (cached && cached.fetchedAt > 0 && currentTime - cached.fetchedAt < ttlMs) {
    return cached.usedBytes + cached.uploadedSinceFetch;
  }

  if (cached?.inFlight) {
    try {
      const fresh = await cached.inFlight;
      const latest = r2UsageCache.get(options.accountId);
      return fresh + (latest?.uploadedSinceFetch ?? 0);
    } catch {
      return cached.fetchedAt > 0 ? cached.usedBytes + cached.uploadedSinceFetch : null;
    }
  }

  const refreshPromise = (async () => {
    const fresh = await fetchAccountR2UsedBytes(options.accountId, options.usageApiToken, fetchImpl);
    if (fresh === null) {
      throw new Error("Cloudflare R2 usage API unavailable");
    }
    return fresh;
  })();

  const holder: R2UsageCacheEntry = cached ?? {
    usedBytes: 0,
    uploadedSinceFetch: 0,
    fetchedAt: 0,
  };
  holder.inFlight = refreshPromise;
  r2UsageCache.set(options.accountId, holder);

  try {
    const fresh = await refreshPromise;
    r2UsageCache.set(options.accountId, {
      usedBytes: fresh,
      uploadedSinceFetch: 0,
      fetchedAt: now(),
    });
    return fresh;
  } catch {
    holder.inFlight = undefined;
    if (holder.fetchedAt > 0) {
      return holder.usedBytes + holder.uploadedSinceFetch;
    }
    r2UsageCache.delete(options.accountId);
    console.warn("[r2-media] 无法获取 Cloudflare R2 用量，本次跳过配额检查");
    return null;
  }
}

export async function assertR2StorageQuota(
  config: R2MediaConfig,
  incomingBytes: number,
  options?: { fetchImpl?: typeof fetch; now?: () => number; ttlMs?: number },
): Promise<void> {
  const maxBytes = config.maxStorageBytes ?? DEFAULT_R2_MAX_STORAGE_BYTES;
  if (!config.usageApiToken || maxBytes <= 0) return;

  const usedBytes = await getEstimatedR2UsedBytes({
    accountId: config.accountId,
    usageApiToken: config.usageApiToken,
    fetchImpl: options?.fetchImpl,
    now: options?.now,
    ttlMs: options?.ttlMs,
  });
  if (usedBytes !== null && usedBytes + incomingBytes > maxBytes) {
    throw new R2StorageQuotaExceededError(usedBytes, maxBytes, incomingBytes);
  }
}

function recordR2UploadedBytes(accountId: string, bytes: number): void {
  const cached = r2UsageCache.get(accountId);
  if (cached && cached.fetchedAt > 0 && bytes > 0) {
    cached.uploadedSinceFetch += bytes;
  }
}

export function getR2PublicOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.R2_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getR2MediaConfig(env: NodeJS.ProcessEnv = process.env): R2MediaConfig | null {
  const accountId = env.R2_ACCOUNT_ID?.trim() ?? "";
  const bucket = env.R2_BUCKET?.trim() ?? "";
  const publicUrl = getR2PublicOrigin(env) ?? "";
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim() ?? "";
  if (!accountId || !bucket || !publicUrl || !accessKeyId || !secretAccessKey) {
    return null;
  }
  const usageApiToken = env.R2_USAGE_API_TOKEN?.trim() || undefined;
  const maxStorageBytes = parseR2MaxStorageBytes(env.R2_MAX_STORAGE_BYTES);
  return { accountId, bucket, publicUrl, accessKeyId, secretAccessKey, usageApiToken, maxStorageBytes };
}

export function isManagedR2MediaUrl(
  rawUrl: string | null | undefined,
  publicOrigin: string | null = getR2PublicOrigin(),
): boolean {
  if (!rawUrl || !publicOrigin) return false;
  return rawUrl.trim().startsWith(`${publicOrigin}/`);
}

export function detectRasterImageType(data: Uint8Array): DetectedImageType | null {
  if (data.byteLength < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return { contentType: "image/png", ext: "png" };
  }
  // JPEG: FF D8 FF
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { contentType: "image/jpeg", ext: "jpg" };
  }
  // WebP: RIFF....WEBP
  if (
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return { contentType: "image/webp", ext: "webp" };
  }
  // GIF: GIF87a / GIF89a
  if (
    data[0] === 0x47 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x38 &&
    (data[4] === 0x37 || data[4] === 0x39) &&
    data[5] === 0x61
  ) {
    return { contentType: "image/gif", ext: "gif" };
  }
  // AVIF: ....ftypavif / ....ftypavis
  if (
    data[4] === 0x66 &&
    data[5] === 0x74 &&
    data[6] === 0x79 &&
    data[7] === 0x70 &&
    data[8] === 0x61 &&
    data[9] === 0x76 &&
    data[10] === 0x69 &&
    (data[11] === 0x66 || data[11] === 0x73)
  ) {
    return { contentType: "image/avif", ext: "avif" };
  }
  return null;
}

export function sanitizeMediaKeyHint(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "asset";
}

export function buildVipsThumbnailArgs(inPath: string, outPath: string, kind: R2MediaKind): string[] {
  if (kind === "avatar") {
    return [inPath, "-s", "128x128", "--smartcrop", "attention", "-o", `${outPath}[Q=82,strip]`];
  }
  if (kind === "readme") {
    return [inPath, "-s", "1280x1600>", "-o", `${outPath}[Q=82,strip]`];
  }
  return [inPath, "-s", "1280x800>", "-o", `${outPath}[Q=82,strip]`];
}

export async function transcodeImageToWebp(
  input: Buffer,
  detected: DetectedImageType,
  kind: R2MediaKind,
): Promise<TranscodedImage> {
  // Keep animated GIFs untouched if one is ever uploaded explicitly
  if (detected.ext === "gif") {
    return { body: input, contentType: detected.contentType, ext: detected.ext };
  }

  const workDir = await mkdtemp(path.join(tmpdir(), "openpick-vips-"));
  const inPath = path.join(workDir, `in.${detected.ext}`);
  const outPath = path.join(workDir, "out.webp");
  try {
    await writeFile(inPath, input);
    const args = buildVipsThumbnailArgs(inPath, outPath, kind);
    await execFileAsync("vipsthumbnail", args, { timeout: 20_000, maxBuffer: 2 * 1024 * 1024 });
    const webp = await readFile(outPath);
    if (webp.byteLength > 0 && detectRasterImageType(webp)?.ext === "webp") {
      return { body: webp, contentType: "image/webp", ext: "webp" };
    }
  } catch {
    // Graceful fallback when vipsthumbnail is absent (local Windows dev/tests) or exotic image fails
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }

  return { body: input, contentType: detected.contentType, ext: detected.ext };
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function encodeR2ObjectPath(bucket: string, key: string): string {
  const segments = [bucket, ...key.split("/").filter(Boolean)].map((seg) => encodeURIComponent(seg));
  return `/${segments.join("/")}`;
}

interface R2PutRequestOptions {
  config: R2MediaConfig;
  key: string;
  contentType: string;
  cacheControl?: string;
  now?: Date;
}

export function buildSignedR2PutRequest(
  options: R2PutRequestOptions & { body: Buffer },
): { url: string; headers: Record<string, string> } {
  const { body, ...info } = options;
  return signR2PutRequest(info, sha256Hex(body));
}

function signR2PutRequest(
  { config, key, contentType, cacheControl = R2_IMMUTABLE_CACHE_CONTROL, now = new Date() }: R2PutRequestOptions,
  payloadHash: string,
): { url: string; headers: Record<string, string> } {
  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = encodeR2ObjectPath(config.bucket, key);
  const { amzDate, dateStamp } = formatAmzDate(now);
  const region = "auto";
  const service = "s3";

  const canonicalHeaders =
    `cache-control:${cacheControl}\n` +
    `content-type:${contentType}\n` +
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = "cache-control;content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = ["PUT", canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = hmacSha256(kSigning, stringToSign).toString("hex");

  return {
    url: `https://${host}${canonicalUri}`,
    headers: {
      "Cache-Control": cacheControl,
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

export async function rehostImageBufferToR2(options: {
  buffer: Buffer;
  kind: R2MediaKind;
  keyHint?: string;
  config?: R2MediaConfig | null;
  fetchImpl?: typeof fetch;
  transcode?: (input: Buffer, detected: DetectedImageType, kind: R2MediaKind) => Promise<TranscodedImage>;
  withObjectLock?: (key: string, put: () => Promise<Response>) => Promise<Response>;
}): Promise<{ url: string; key: string; contentType: string; bytes: number }> {
  const config = options.config === undefined ? getR2MediaConfig() : options.config;
  if (!config) {
    throw new Error("R2 媒体存储未配置");
  }
  if (options.buffer.byteLength === 0 || options.buffer.byteLength > MAX_UPLOAD_IMAGE_BYTES) {
    throw new Error("图片大小必须在 1B 到 12MB 之间");
  }
  const detected = detectRasterImageType(options.buffer);
  if (!detected) {
    throw new Error("仅支持 PNG / JPEG / WebP / GIF / AVIF 位图文件");
  }

  const transcodeFn = options.transcode ?? transcodeImageToWebp;
  const processed = await transcodeFn(options.buffer, detected, options.kind);
  const fetchImpl = options.fetchImpl ?? fetch;

  await assertR2StorageQuota(config, processed.body.byteLength, { fetchImpl });

  const payloadHash = sha256Hex(processed.body);
  const hash = payloadHash.slice(0, 16);
  const folder = options.kind === "avatar" ? "avatars" : options.kind === "readme" ? "readme" : "snapshots";
  const hint = sanitizeMediaKeyHint(options.keyHint);
  const key = `openpick/${folder}/${hint}-${hash}.${processed.ext}`;

  const signed = signR2PutRequest({
    config,
    key,
    contentType: processed.contentType,
  }, payloadHash);

  const put = () => fetchImpl(signed.url, {
    method: "PUT",
    headers: signed.headers,
    body: asFetchBody(processed.body),
    signal: AbortSignal.timeout(20_000),
  });
  const response = options.withObjectLock ? await options.withObjectLock(key, put) : await put();
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`上传 R2 失败 (HTTP ${response.status})${errText ? `: ${errText.slice(0, 160)}` : ""}`);
  }

  recordR2UploadedBytes(config.accountId, processed.body.byteLength);

  return {
    url: `${config.publicUrl}/${key}`,
    key,
    contentType: processed.contentType,
    bytes: processed.body.byteLength,
  };
}
