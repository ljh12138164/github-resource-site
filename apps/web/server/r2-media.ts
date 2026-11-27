import { execFile } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type R2MediaKind = "snapshot" | "avatar" | "readme";

export interface R2MediaConfig {
  accountId: string;
  bucket: string;
  publicUrl: string;
  accessKeyId: string;
  secretAccessKey: string;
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
export const R2_IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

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
  return { accountId, bucket, publicUrl, accessKeyId, secretAccessKey };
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

export function buildSignedR2PutRequest(params: {
  config: R2MediaConfig;
  key: string;
  body: Buffer;
  contentType: string;
  cacheControl?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const { config, key, body, contentType, cacheControl = R2_IMMUTABLE_CACHE_CONTROL, now = new Date() } = params;
  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = encodeR2ObjectPath(config.bucket, key);
  const { amzDate, dateStamp } = formatAmzDate(now);
  const payloadHash = sha256Hex(body);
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
  const hash = sha256Hex(processed.body).slice(0, 16);
  const folder = options.kind === "avatar" ? "avatars" : options.kind === "readme" ? "readme" : "snapshots";
  const hint = sanitizeMediaKeyHint(options.keyHint);
  const key = `openpick/${folder}/${hint}-${hash}.${processed.ext}`;

  const signed = buildSignedR2PutRequest({
    config,
    key,
    body: processed.body,
    contentType: processed.contentType,
  });

  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(signed.url, {
    method: "PUT",
    headers: signed.headers,
    body: new Uint8Array(processed.body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`上传 R2 失败 (HTTP ${response.status})${errText ? `: ${errText.slice(0, 160)}` : ""}`);
  }

  return {
    url: `${config.publicUrl}/${key}`,
    key,
    contentType: processed.contentType,
    bytes: processed.body.byteLength,
  };
}
