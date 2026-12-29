import { isIP } from "node:net";
import { asFetchBody, MAX_CONCURRENT_MEDIA_UPLOADS } from "@openpick/shared/worker";
import { workerLogger } from "./logger.ts";
import { transcodeImageForUpload } from "./media-transcode.ts";
import { fetchSiteWithRetry } from "./remote-http.ts";

export const MAX_REHOST_IMAGE_BYTES = 12 * 1024 * 1024;

export function githubOwnerAvatarInfo(repositoryUrl: string): { owner: string; url: string } | null {
  try {
    const parsed = new URL(repositoryUrl);
    if (parsed.hostname.toLowerCase() !== "github.com") return null;
    const owner = parsed.pathname.split("/").filter(Boolean)[0];
    if (!owner) return null;
    return {
      owner,
      url: `https://github.com/${encodeURIComponent(owner)}.png?size=256`,
    };
  } catch {
    return null;
  }
}

export function isHostedOnR2(rawUrl: string | null | undefined, r2PublicUrl?: string | null): boolean {
  const value = rawUrl?.trim();
  const origin = r2PublicUrl?.trim().replace(/\/+$/, "");
  if (!value || !origin) return false;
  if (!value.startsWith(`${origin}/`)) return false;
  // Require WebP/GIF on our R2 domain so any pre-fix uncompressed PNG/JPEG gets recompressed automatically
  const lower = value.toLowerCase();
  return lower.endsWith(".webp") || lower.endsWith(".gif");
}

function isPrivateOrReservedIp(host: string): boolean {
  const cleaned = host.replace(/^\[|\]$/g, "").toLowerCase();
  const ver = isIP(cleaned);
  if (ver === 6) return true;
  if (ver !== 4) return false;
  const parts = cleaned.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isSkippableImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return true;
    if (parsed.username || parsed.password) return true;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
      return true;
    }
    if (isPrivateOrReservedIp(host)) return true;
    const lowerPath = parsed.pathname.toLowerCase();
    return lowerPath.endsWith(".svg") || lowerPath.endsWith(".svgz");
  } catch {
    return true;
  }
}

export async function downloadRasterImageForRehost(
  sourceUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  if (isSkippableImageUrl(sourceUrl)) return null;
  try {
    let currentUrl = sourceUrl;
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      if (isSkippableImageUrl(currentUrl)) return null;
      const attempt = await fetchImpl(currentUrl, {
        redirect: "manual",
        headers: {
          "User-Agent": "OpenPick-Worker/1.0",
          Accept: "image/webp,image/avif,image/png,image/jpeg,image/*;q=0.8",
        },
        signal: AbortSignal.timeout(20_000),
      });
      if (attempt.status >= 300 && attempt.status < 400) {
        const location = attempt.headers.get("location");
        void attempt.body?.cancel().catch(() => {});
        if (!location || hop === 3) return null;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      res = attempt;
      break;
    }
    if (!res) return null;
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return null;
    }
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!contentType.startsWith("image/") || contentType.includes("svg")) {
      void res.body?.cancel().catch(() => {});
      return null;
    }
    const declaredLen = Number(res.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLen) && declaredLen > MAX_REHOST_IMAGE_BYTES) {
      void res.body?.cancel().catch(() => {});
      return null;
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_REHOST_IMAGE_BYTES) {
      return null;
    }
    return { buffer, contentType };
  } catch {
    return null;
  }
}

type UploadOptions = {
  siteUrl: string;
  workerToken: string;
  kind: "snapshot" | "avatar" | "readme";
  keyHint: string;
  buffer: Buffer;
  contentType: string;
  fetchImpl?: typeof fetch;
};

class MediaQuotaExceeded extends Error {}

/**
 * Transcode here, ask the server only for a signed R2 PUT, then upload straight to R2.
 * Returns null when this path is unavailable (no sharp, undecodable image, older server, R2 PUT
 * failure) so the caller can fall back to the legacy server-side path. Throws on quota exhaustion.
 */
async function uploadViaSignedR2(options: UploadOptions, base: string): Promise<string | null> {
  const transcoded = await transcodeImageForUpload(options.buffer, options.kind);
  if (!transcoded) return null;

  const signInit: RequestInit = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.workerToken.trim()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      kind: options.kind,
      keyHint: options.keyHint.trim().slice(0, 80) || undefined,
      sha256: transcoded.sha256,
      bytes: transcoded.body.byteLength,
      contentType: transcoded.contentType,
    }),
  };
  const signUrl = `${base}/api/worker/media/sign`;
  const signRes = options.fetchImpl
    ? await options.fetchImpl(signUrl, { ...signInit, signal: AbortSignal.timeout(20_000) })
    : await fetchSiteWithRetry(signUrl, signInit, {
        label: `/api/worker/media/sign (${options.kind}:${options.keyHint})`,
        timeoutMs: 20_000,
        maxAttempts: 3,
        baseDelayMs: 1_500,
      });
  if (signRes.status === 507) throw new MediaQuotaExceeded(await signRes.text().catch(() => ""));
  if (!signRes.ok) {
    void signRes.body?.cancel().catch(() => {});
    return null;
  }
  const signed = (await signRes.json()) as {
    uploadUrl?: string;
    headers?: Record<string, string>;
    url?: string;
  };
  if (
    !signed.uploadUrl?.startsWith("https://") ||
    !signed.headers ||
    typeof signed.url !== "string" ||
    !signed.url.startsWith("https://")
  ) {
    return null;
  }

  const putRes = await (options.fetchImpl ?? fetch)(signed.uploadUrl, {
    method: "PUT",
    headers: signed.headers,
    body: asFetchBody(transcoded.body),
    signal: AbortSignal.timeout(45_000),
  });
  if (!putRes.ok) {
    void putRes.body?.cancel().catch(() => {});
    return null;
  }
  return signed.url;
}

export async function uploadImageToWorkerMedia(options: UploadOptions): Promise<string | null> {
  const base = options.siteUrl.trim().replace(/\/+$/, "");
  if (!base || !options.workerToken.trim()) return null;

  try {
    const direct = await uploadViaSignedR2(options, base);
    if (direct) return direct;
  } catch (error) {
    if (error instanceof MediaQuotaExceeded) {
      workerLogger.warn("media", `R2 存储配额已达上限，跳过图片转存 (${options.kind}:${options.keyHint})`, {
        detail: error.message.slice(0, 200),
      });
      return null;
    }
    workerLogger.warn("media", `direct R2 upload failed, falling back to server (${options.kind}:${options.keyHint})`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return uploadImageViaServer(options);
}

/** Legacy path: send the original image to the server, which transcodes and uploads it. */
async function uploadImageViaServer(options: UploadOptions): Promise<string | null> {
  const base = options.siteUrl.trim().replace(/\/+$/, "");
  if (!base || !options.workerToken.trim()) return null;

  const url = new URL(`${base}/api/worker/media`);
  url.searchParams.set("kind", options.kind);
  if (options.keyHint.trim()) {
    url.searchParams.set("keyHint", options.keyHint.trim().slice(0, 80));
  }

  const init: RequestInit = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.workerToken.trim()}`,
      "Content-Type": options.contentType || "application/octet-stream",
    },
    body: asFetchBody(options.buffer),
  };

  try {
    const res = options.fetchImpl
      ? await options.fetchImpl(url, { ...init, signal: AbortSignal.timeout(45_000) })
      : await fetchSiteWithRetry(url, init, {
          label: `/api/worker/media (${options.kind}:${options.keyHint})`,
          timeoutMs: 45_000,
          maxAttempts: 3,
          baseDelayMs: 2_000,
        });
    if (!res.ok) {
      if (res.status === 507) {
        const detail = await res.text().catch(() => "");
        workerLogger.warn("media", `R2 存储配额已达上限，跳过图片转存 (${options.kind}:${options.keyHint})`, {
          status: res.status,
          detail: detail.slice(0, 200),
        });
      } else {
        void res.body?.cancel().catch(() => {});
      }
      return null;
    }
    const data = (await res.json()) as { url?: string };
    return typeof data.url === "string" && data.url.startsWith("https://") ? data.url : null;
  } catch (error) {
    workerLogger.warn("media", `upload to /api/worker/media failed (${options.kind}:${options.keyHint})`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

// Share slots across snapshots, avatars, README images and concurrent saves in this process.
let activeRehosts = 0;
const waitingRehosts: Array<() => void> = [];

async function withRehostSlot<T>(rehost: () => Promise<T>): Promise<T> {
  if (activeRehosts < MAX_CONCURRENT_MEDIA_UPLOADS) {
    activeRehosts += 1;
  } else {
    await new Promise<void>((resolve) => waitingRehosts.push(resolve));
  }

  try {
    return await rehost();
  } finally {
    const next = waitingRehosts.shift();
    if (next) next(); // Transfer this slot without letting a newer job jump the queue.
    else activeRehosts -= 1;
  }
}

export async function rehostImageUrlViaServer(options: {
  sourceUrl: string | null | undefined;
  kind: "snapshot" | "avatar" | "readme";
  keyHint: string;
  siteUrl: string;
  workerToken: string;
  r2PublicUrl?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const trimmed = options.sourceUrl?.trim();
  if (!trimmed) return null;
  if (isHostedOnR2(trimmed, options.r2PublicUrl)) {
    return trimmed;
  }
  const rehost = async () => {
    const downloaded = await downloadRasterImageForRehost(trimmed, options.fetchImpl);
    if (!downloaded) return null;
    return uploadImageToWorkerMedia({
      siteUrl: options.siteUrl,
      workerToken: options.workerToken,
      kind: options.kind,
      keyHint: options.keyHint,
      buffer: downloaded.buffer,
      contentType: downloaded.contentType,
      fetchImpl: options.fetchImpl,
    });
  };
  // Acquire before downloading so queued jobs don't retain image buffers.
  return process.env.WORKER_MEDIA_LIMIT_CONCURRENCY === "1" ? withRehostSlot(rehost) : rehost();
}

const SKIPPED_README_IMAGE_HOSTS = new Set([
  "img.shields.io",
  "shields.io",
  "badgen.net",
  "flat.badgen.net",
  "codecov.io",
  "coveralls.io",
  "travis-ci.org",
  "travis-ci.com",
  "star-history.com",
  "api.star-history.com",
  "contrib.rocks",
  "komarev.com",
  "visitor-badge.laobi.icu",
  "hits.seeyoufarm.com",
  "opencollective.com",
  "buymeacoffee.com",
  "cdn.buymeacoffee.com",
  "ko-fi.com",
  "api.producthunt.com",
  "trendshift.io",
  "repobeats.axiom.co",
  "starchart.cc",
  "vercel.com",
  "api.netlify.com",
]);

export function resolveReadmeImageUrl(rawUrl: string, repositoryUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("mailto:") || trimmed.startsWith("data:")) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.hostname.toLowerCase() === "github.com") {
        const blobMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
        if (blobMatch) {
          return `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}`;
        }
        const rawMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/raw\/(.+)$/);
        if (rawMatch) {
          return `https://raw.githubusercontent.com/${rawMatch[1]}/${rawMatch[2]}/${rawMatch[3]}`;
        }
      }
      return parsed.href;
    } catch {
      return null;
    }
  }
  try {
    const repo = new URL(repositoryUrl);
    if (repo.hostname.toLowerCase() !== "github.com") return null;
    const parts = repo.pathname.replace(/\.git$/i, "").split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const cleanPath = trimmed.replace(/^\.?\//, "").replace(/^\/+/, "");
    if (!cleanPath) return null;
    return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/HEAD/${cleanPath}`;
  } catch {
    return null;
  }
}

export function shouldRehostReadmeImageUrl(
  resolvedUrl: string | null | undefined,
  r2PublicUrl?: string | null,
): boolean {
  if (!resolvedUrl) return false;
  if (isHostedOnR2(resolvedUrl, r2PublicUrl)) return false;
  try {
    const parsed = new URL(resolvedUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (SKIPPED_README_IMAGE_HOSTS.has(host)) return false;
    const lowerPath = parsed.pathname.toLowerCase();
    if (lowerPath.endsWith(".svg") || lowerPath.endsWith(".svgz") || lowerPath.endsWith(".gif")) {
      return false;
    }
    if (host === "github.com" && /\/workflows\/.*\/badge\.svg$/i.test(lowerPath)) {
      return false;
    }
    if (lowerPath.includes("/badge") && !/\.(png|jpe?g|webp|avif)$/i.test(lowerPath)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const FENCED_CODE_SPLIT_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
const MARKDOWN_IMAGE_RE = /(!\[[^\]]*\]\(\s*)(?:<([^>\s]+)>|([^\s)]+))(\s*(?:["'][^"']*["'])?\s*\))/g;
const HTML_IMG_SRC_RE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi;

export interface ReadmeImageCandidate {
  raw: string;
  resolved: string;
}

export function extractReadmeImageCandidates(
  readme: string,
  repositoryUrl: string,
  r2PublicUrl?: string | null,
  maxImages = 20,
): ReadmeImageCandidate[] {
  if (!readme.trim()) return [];
  const candidates: ReadmeImageCandidate[] = [];
  const seenRaw = new Set<string>();
  const segments = readme.split(FENCED_CODE_SPLIT_RE);

  const consider = (raw: string | undefined) => {
    if (!raw || seenRaw.has(raw) || candidates.length >= maxImages) return;
    const resolved = resolveReadmeImageUrl(raw, repositoryUrl);
    if (!resolved || !shouldRehostReadmeImageUrl(resolved, r2PublicUrl)) return;
    seenRaw.add(raw);
    candidates.push({ raw, resolved });
  };

  for (let i = 0; i < segments.length; i += 2) {
    const text = segments[i] ?? "";
    for (const match of text.matchAll(MARKDOWN_IMAGE_RE)) {
      consider(match[2] ?? match[3]);
    }
    for (const match of text.matchAll(HTML_IMG_SRC_RE)) {
      consider(match[3]);
    }
  }
  return candidates;
}

function replaceReadmeImageUrls(readme: string, replacements: ReadonlyMap<string, string>): string {
  if (replacements.size === 0) return readme;
  const segments = readme.split(FENCED_CODE_SPLIT_RE);
  for (let i = 0; i < segments.length; i += 2) {
    let text = segments[i] ?? "";
    text = text.replace(MARKDOWN_IMAGE_RE, (full, prefix: string, angleUrl: string | undefined, plainUrl: string | undefined, suffix: string) => {
      const raw = angleUrl ?? plainUrl ?? "";
      const next = replacements.get(raw);
      if (!next) return full;
      return `${prefix}${angleUrl ? `<${next}>` : next}${suffix}`;
    });
    text = text.replace(HTML_IMG_SRC_RE, (full, prefix: string, quote: string, raw: string) => {
      const next = replacements.get(raw);
      if (!next) return full;
      return `${prefix}${quote}${next}${quote}`;
    });
    segments[i] = text;
  }
  return segments.join("");
}

export async function rehostReadmeImagesViaServer(options: {
  readme: string;
  repositoryUrl: string;
  slug: string;
  siteUrl: string;
  workerToken: string;
  r2PublicUrl?: string | null;
  fetchImpl?: typeof fetch;
  maxImages?: number;
  concurrency?: number;
}): Promise<{ readme: string; replacedCount: number; failedCount: number }> {
  const candidates = extractReadmeImageCandidates(
    options.readme,
    options.repositoryUrl,
    options.r2PublicUrl,
    options.maxImages ?? 20,
  );
  if (candidates.length === 0) {
    return { readme: options.readme, replacedCount: 0, failedCount: 0 };
  }

  const resolvedCache = new Map<string, string | null>();
  const replacements = new Map<string, string>();
  let failedCount = 0;
  let cursor = 0;
  const slots = Math.max(1, Math.min(options.concurrency ?? 4, candidates.length));

  await Promise.all(
    Array.from({ length: slots }, async () => {
      while (cursor < candidates.length) {
        const candidate = candidates[cursor++]!;
        let uploaded = resolvedCache.get(candidate.resolved);
        if (uploaded === undefined) {
          uploaded = await rehostImageUrlViaServer({
            sourceUrl: candidate.resolved,
            kind: "readme",
            keyHint: options.slug,
            siteUrl: options.siteUrl,
            workerToken: options.workerToken,
            r2PublicUrl: options.r2PublicUrl,
            fetchImpl: options.fetchImpl,
          });
          resolvedCache.set(candidate.resolved, uploaded);
        }
        if (uploaded) {
          replacements.set(candidate.raw, uploaded);
        } else {
          failedCount++;
        }
      }
    }),
  );

  if (replacements.size === 0) {
    return { readme: options.readme, replacedCount: 0, failedCount };
  }

  return {
    readme: replaceReadmeImageUrls(options.readme, replacements),
    replacedCount: replacements.size,
    failedCount,
  };
}
