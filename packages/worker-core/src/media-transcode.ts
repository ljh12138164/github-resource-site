import { createHash } from "node:crypto";
import { detectRasterImageType, MAX_UPLOAD_IMAGE_BYTES, type R2MediaKind } from "@openpick/shared/media";

export interface WorkerTranscodedImage {
  body: Buffer;
  contentType: "image/webp" | "image/gif";
  sha256: string;
}

type SharpFactory = (typeof import("sharp"))["default"];

// `sharp` is a native module: if it is missing (e.g. a packaged app without node_modules) callers
// get null and fall back to server-side transcoding instead of failing.
let sharpPromise: Promise<SharpFactory | null> | undefined;
function loadSharp(): Promise<SharpFactory | null> {
  sharpPromise ??= import("sharp").then((m) => m.default).catch(() => null);
  return sharpPromise;
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Same output as the server's `vipsthumbnail` path (WebP Q82, metadata stripped, per-kind bounds),
 * computed on the worker. Animated GIFs pass through untouched. Returns null when the image can't
 * be handled locally so the caller can hand the original bytes to the server.
 */
export async function transcodeImageForUpload(
  input: Buffer,
  kind: R2MediaKind,
): Promise<WorkerTranscodedImage | null> {
  const detected = detectRasterImageType(input);
  if (!detected) return null;
  if (detected.ext === "gif") {
    return { body: input, contentType: "image/gif", sha256: sha256Hex(input) };
  }

  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    const image = sharp(input, { limitInputPixels: 100_000_000 }).rotate();
    const resized =
      kind === "avatar"
        ? image.resize(128, 128, { fit: "cover", position: sharp.strategy.attention })
        : image.resize({
            width: 1280,
            height: kind === "readme" ? 1600 : 800,
            fit: "inside",
            withoutEnlargement: true,
          });
    const body = await resized.webp({ quality: 82 }).toBuffer();
    if (body.byteLength === 0 || body.byteLength > MAX_UPLOAD_IMAGE_BYTES) return null;
    if (detectRasterImageType(body)?.ext !== "webp") return null;
    return { body, contentType: "image/webp", sha256: sha256Hex(body) };
  } catch {
    return null;
  }
}
