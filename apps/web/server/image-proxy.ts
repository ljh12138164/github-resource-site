import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const IMAGE_PROXY_PRESETS = {
  snapshot: "rs:fit:960:600/q:82/f:webp",
  avatar: "rs:fill:128:128/q:82/f:webp",
} as const;

export type ImageProxyPreset = keyof typeof IMAGE_PROXY_PRESETS;

const MAX_IMAGE_URL_LENGTH = 2048;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts;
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

function isImageProxyPreset(value: string): value is ImageProxyPreset {
  return value === "snapshot" || value === "avatar";
}

export function isSafeExternalImageUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl.length > MAX_IMAGE_URL_LENGTH) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const lowerPath = parsed.pathname.toLowerCase();
  if (lowerPath.endsWith(".svg") || lowerPath.endsWith(".gif")) return false;

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || hostname.includes(":")) return false;
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return false;
  }

  const ipVersion = isIP(hostname);
  if (ipVersion === 6) return false;
  if (ipVersion === 4) return !isPrivateOrReservedIpv4(hostname);
  if (!hostname.includes(".")) return false;

  return true;
}

function getImageProxySigningSecret(): string {
  return (
    process.env.IMGPROXY_SIGNING_SECRET?.trim() ||
    process.env.ADMIN_TOKEN?.trim() ||
    process.env.WORKER_TOKEN?.trim() ||
    ""
  );
}

function signImageProxyParams(url: string, preset: ImageProxyPreset, secret: string): string {
  return createHmac("sha256", secret)
    .update(`openpick-img:${preset}:${url}`)
    .digest("base64url")
    .slice(0, 22);
}

function verifyImageProxySignature(
  url: string,
  preset: ImageProxyPreset,
  signature: string,
  secret: string,
): boolean {
  if (!signature || !secret) return false;
  const expected = signImageProxyParams(url, preset, secret);
  const actualBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function githubOwnerAvatarUrl(repositoryUrl: string): string | null {
  try {
    const parsed = new URL(repositoryUrl);
    if (parsed.hostname !== "github.com") return null;
    const owner = parsed.pathname.split("/").filter(Boolean)[0];
    return owner ? `https://github.com/${encodeURIComponent(owner)}.png?size=256` : null;
  } catch {
    return null;
  }
}

export function createImageProxyUrl(rawUrl: string | null | undefined, preset: ImageProxyPreset): string | null {
  if (!process.env.IMGPROXY_URL?.trim()) return null;
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  if (!isSafeExternalImageUrl(trimmed)) return null;
  const secret = getImageProxySigningSecret();
  if (!secret) return null;
  const encoded = Buffer.from(trimmed, "utf8").toString("base64url");
  const sig = signImageProxyParams(trimmed, preset, secret);
  return `/api/img?u=${encodeURIComponent(encoded)}&p=${preset}&s=${encodeURIComponent(sig)}`;
}

function decodeBase64UrlParam(encoded: string): string | null {
  if (!encoded || encoded.length > 3000 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    return Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

function buildImgproxyRequestUrl(
  imgproxyBase: string,
  targetUrl: string,
  preset: ImageProxyPreset,
): string {
  const base = imgproxyBase.trim().replace(/\/+$/, "");
  const encoded = Buffer.from(targetUrl, "utf8").toString("base64url");
  return `${base}/insecure/${IMAGE_PROXY_PRESETS[preset]}/${encoded}`;
}

export async function handleImageProxyRequest(request: Request): Promise<Response> {
  const imgproxyUrl = process.env.IMGPROXY_URL?.trim();
  const secret = getImageProxySigningSecret();
  if (!imgproxyUrl || !secret) {
    return new Response("Image proxy unavailable", { status: 503, headers: NO_STORE_HEADERS });
  }

  const { searchParams } = new URL(request.url);
  const encodedUrl = searchParams.get("u") ?? "";
  const preset = searchParams.get("p") ?? "";
  const sig = searchParams.get("s") ?? "";

  if (!isImageProxyPreset(preset)) {
    return new Response("Invalid preset", { status: 400, headers: NO_STORE_HEADERS });
  }

  const targetUrl = decodeBase64UrlParam(encodedUrl);
  if (!targetUrl || !isSafeExternalImageUrl(targetUrl)) {
    return new Response("Invalid image URL", { status: 400, headers: NO_STORE_HEADERS });
  }

  if (!verifyImageProxySignature(targetUrl, preset, sig, secret)) {
    return new Response("Invalid signature", { status: 403, headers: NO_STORE_HEADERS });
  }

  try {
    const upstream = await fetch(buildImgproxyRequestUrl(imgproxyUrl, targetUrl, preset), {
      headers: { Accept: "image/webp,*/*;q=0.8" },
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    const contentType = upstream.headers.get("content-type") ?? "";
    const isAllowedRaster = /^image\/(webp|png|jpeg|avif)(?:;|$)/i.test(contentType);
    if (!upstream.ok || !isAllowedRaster) {
      void upstream.body?.cancel().catch(() => {});
      return new Response("Upstream image error", { status: 502, headers: NO_STORE_HEADERS });
    }
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=2592000, s-maxage=2592000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response("Image proxy timeout", { status: 502, headers: NO_STORE_HEADERS });
  }
}
