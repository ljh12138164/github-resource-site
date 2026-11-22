import { z } from "zod";
import { pan123ShareUrlSchema, slugSchema } from "./software.ts";

export const PACKAGE_SYNC_BATCH_SIZE = 50;

export const MAX_README_LENGTH = 180_000;

/** 仅允许单段安全文件名，禁止路径分隔符、`..` 及隐藏文件前缀 */
export const SAFE_PACKAGE_FILE_NAME_RE = /^(?!\.{1,2}$)[A-Za-z0-9][A-Za-z0-9._+@() -]{0,199}$/;

const GITHUB_RELEASE_ASSET_HOSTS = new Set([
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);

/** 校验安装包下载与重定向来源：仅允许无凭据的 HTTPS GitHub Release 及其官方资产 CDN */
export function isAllowedPackageDownloadUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    if (host === "github.com") {
      return /^\/[^/]+\/[^/]+\/releases\/download\/.+/i.test(url.pathname);
    }
    return GITHUB_RELEASE_ASSET_HOSTS.has(host);
  } catch {
    return false;
  }
}

export const workerPackageInput = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(SAFE_PACKAGE_FILE_NAME_RE, "文件名包含非法路径字符"),
  os: z.enum(["Windows", "macOS", "Linux", "Android", "iOS"]),
  arch: z.enum(["x64", "arm64", "x86", "universal", ""]),
  format: z.string().trim().max(32),
  sizeLabel: z.string().trim().max(64),
  officialUrl: z
    .string()
    .trim()
    .url()
    .max(500)
    .refine(isAllowedPackageDownloadUrl, "安装包下载源仅允许 GitHub Release HTTPS 地址"),
  sha256: z.string().trim().max(128).default(""),
});

export type WorkerPackageInput = z.infer<typeof workerPackageInput>;

export const workerIngestInput = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("discover"),
    slug: slugSchema,
    name: z.string().trim().min(1).max(120),
    summary: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000),
    category: z.string().trim().min(1).max(40),
    tags: z.array(z.string().trim().min(1).max(24)).min(1).max(4),
    repositoryUrl: z.string().trim().url().max(300),
    license: z.string().trim().min(1).max(60),
    platform: z.string().trim().min(1).max(80),
    version: z.string().trim().min(1).max(80),
    officialUrl: z.string().trim().url().max(500),
    sha256: z.string().trim().max(128).default(""),
    readme: z.string().max(MAX_README_LENGTH),
    aiSummary: z.string().min(1).max(19_000),
    aiSummaryModel: z.string().trim().min(1).max(120),
    stars: z.number().int().min(0).max(10_000_000).optional(),
    pushedAt: z.string().trim().max(64).nullable().optional(),
    previewImageUrl: z.string().trim().max(2000).optional(),
    packages: z.array(workerPackageInput).max(200),
  }),
  z.object({
    action: z.literal("meta"),
    slug: slugSchema,
    stars: z.number().int().min(0).max(10_000_000),
    pushedAt: z.string().trim().max(64).nullable().optional(),
    previewImageUrl: z.string().trim().max(2000).optional(),
  }),
  z.object({
    action: z.literal("packages"),
    slug: slugSchema,
    version: z.string().trim().min(1).max(80),
    officialUrl: z.string().trim().url().max(500),
    sha256: z.string().trim().max(128).default(""),
    readme: z.string().max(MAX_README_LENGTH).optional(),
    isNewLatestRelease: z.boolean(),
    packages: z.array(workerPackageInput).max(200),
  }),
  z.object({
    action: z.literal("readme"),
    slug: slugSchema,
    readme: z.string().max(MAX_README_LENGTH),
  }),
  z.object({
    action: z.literal("summary"),
    slug: slugSchema,
    aiSummary: z.string().min(1).max(19_000),
    tags: z.array(z.string().trim().min(1).max(24)).max(4),
    model: z.string().trim().min(1).max(120),
    readmeUpdatedAt: z.string().trim().min(1).max(64).optional(),
  }),
  z.object({
    action: z.literal("baidu"),
    slug: slugSchema,
    baiduUrl: z.string().trim().url().max(500).or(z.literal("")),
    packageHashes: z
      .array(
        z.object({
          version: z.string().trim().min(1).max(80),
          fileName: z.string().trim().min(1).max(200),
          sha256: z.string().trim().max(128),
        }),
      )
      .max(200),
  }),
  z.object({
    action: z.literal("baidu-block"),
    slug: slugSchema,
    reason: z.string().trim().max(300).optional(),
  }),
  z.object({
    action: z.literal("pan123"),
    slug: slugSchema,
    pan123Url: pan123ShareUrlSchema,
    packageHashes: z
      .array(
        z.object({
          version: z.string().trim().min(1).max(80),
          fileName: z.string().trim().min(1).max(200),
          sha256: z.string().trim().max(128),
        }),
      )
      .max(200),
  }),
]);

export type WorkerIngestInput = z.infer<typeof workerIngestInput>;
