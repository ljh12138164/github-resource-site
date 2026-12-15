import { z } from "zod";

export type R2MediaKind = "snapshot" | "avatar" | "readme";

export interface DetectedImageType {
  contentType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/avif";
  ext: "png" | "jpg" | "webp" | "gif" | "avif";
}

export const MAX_UPLOAD_IMAGE_BYTES = 12 * 1024 * 1024;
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

export function r2MediaFolder(kind: R2MediaKind): string {
  return kind === "avatar" ? "avatars" : kind === "readme" ? "readme" : "snapshots";
}

/** Content-addressed R2 object key; `sha256Hex` is the hash of the final (transcoded) bytes. */
export function buildR2MediaKey(kind: R2MediaKind, keyHint: string | undefined, sha256Hex: string, ext: string): string {
  return `openpick/${r2MediaFolder(kind)}/${sanitizeMediaKeyHint(keyHint)}-${sha256Hex.slice(0, 16)}.${ext}`;
}

/** Formats a worker may upload straight to R2 after transcoding locally. */
export const WORKER_MEDIA_EXT_BY_CONTENT_TYPE = { "image/webp": "webp", "image/gif": "gif" } as const;

/** Body of `POST /api/worker/media/sign`: metadata only, never the image bytes. */
export const workerMediaSignInput = z
  .object({
    kind: z.enum(["snapshot", "avatar", "readme"]),
    keyHint: z.string().trim().max(80).optional(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    bytes: z.number().int().min(1).max(MAX_UPLOAD_IMAGE_BYTES),
    contentType: z.enum(["image/webp", "image/gif"]),
  });
export type WorkerMediaSignInput = z.infer<typeof workerMediaSignInput>;

export interface WorkerMediaSignResponse {
  /** R2 S3 endpoint to `PUT` the exact bytes to, with `headers` unchanged. */
  uploadUrl: string;
  headers: Record<string, string>;
  /** Public URL the object is served from once the PUT succeeds. */
  url: string;
  key: string;
}