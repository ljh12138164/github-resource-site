import { workerLogger } from "./logger.ts";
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
  return value.startsWith(`${origin}/`);
}

function isSkippableImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return true;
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
    const res = await fetchImpl(sourceUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": "OpenPick-Worker/1.0",
        Accept: "image/webp,image/avif,image/png,image/jpeg,image/*;q=0.8",
      },
      signal: AbortSignal.timeout(20_000),
    });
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

export async function uploadImageToWorkerMedia(options: {
  siteUrl: string;
  workerToken: string;
  kind: "snapshot" | "avatar";
  keyHint: string;
  buffer: Buffer;
  contentType: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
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
    body: new Uint8Array(options.buffer),
  };

  try {
    const res = options.fetchImpl
      ? await options.fetchImpl(url, { ...init, signal: AbortSignal.timeout(25_000) })
      : await fetchSiteWithRetry(url, init, {
          label: `/api/worker/media (${options.kind}:${options.keyHint})`,
          timeoutMs: 25_000,
          maxAttempts: 3,
          baseDelayMs: 1_500,
        });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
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

export async function rehostImageUrlViaServer(options: {
  sourceUrl: string | null | undefined;
  kind: "snapshot" | "avatar";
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
}
