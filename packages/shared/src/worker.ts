import { z } from "zod";
import { SUPPORTED_LOCALES } from "./i18n.ts";
import {
  slugSchema,
  softwareInput,
  tagItemSchema,
  type Software,
  type SoftwarePackage,
} from "./software.ts";

export const workerLocaleSchema = z.enum(SUPPORTED_LOCALES);

export const PACKAGE_SYNC_BATCH_SIZE = 50;
export const MAX_CONCURRENT_MEDIA_UPLOADS = 2;

/** Use the existing bytes when a fetch body has ordinary, non-shared backing storage. */
export function asFetchBody(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes);
}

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
  arch: z.enum(["x64", "arm64", "arm32", "x86", "universal", ""]),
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
  z.object({ action: z.literal("wiki-embedding"), slug: slugSchema, revision: z.uuid(),
    model: z.string().max(100), vector: z.array(z.number().min(-1).max(1)).length(1024).refine((v) => v.some((x) => x !== 0)) }),
  z.object({ action: z.literal("wiki"), slug: slugSchema, revision: z.uuid(), scenario: z.string().trim().min(1).max(160) }),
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
    avatarUrl: z.string().trim().max(2000).optional(),
    releaseNotes: z.string().max(40_000).optional(),
    releaseNotesSummary: z.string().max(8_000).optional(),
    displayName: z.string().trim().max(100).optional(),
    shortRole: z.string().trim().max(64).optional(),
    translations: z
      .partialRecord(
        workerLocaleSchema,
        z.object({
          summary: z.string().trim().max(200).optional(),
          shortRole: z.string().trim().max(64).optional(),
          aiSummary: z.string().max(19_000).optional(),
          model: z.string().trim().max(120).optional(),
          updatedAt: z.string().trim().max(64).optional(),
        }),
      )
      .optional(),
    packages: z.array(workerPackageInput).max(200),
  }),
  z.object({
    action: z.literal("meta"),
    slug: slugSchema,
    stars: z.number().int().min(0).max(10_000_000),
    pushedAt: z.string().trim().max(64).nullable().optional(),
    previewImageUrl: z.string().trim().max(2000).optional(),
    replacePreviewImage: z.boolean().optional(),
    avatarUrl: z.string().trim().max(2000).optional(),
    replaceAvatarUrl: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("packages"),
    slug: slugSchema,
    version: z.string().trim().min(1).max(80),
    officialUrl: z.string().trim().url().max(500),
    sha256: z.string().trim().max(128).default(""),
    readme: z.string().max(MAX_README_LENGTH).optional(),
    releaseNotes: z.string().max(40_000).optional(),
    releaseNotesSummary: z.string().max(8_000).optional(),
    isNewLatestRelease: z.boolean(),
    previousVersion: z.string().trim().min(1).max(80).optional(),
    packages: z.array(workerPackageInput).max(200),
  }),
  z.object({
    action: z.literal("release-notes"),
    slug: slugSchema,
    version: z.string().trim().min(1).max(80),
    releaseNotes: z.string().max(40_000).default(""),
    releaseNotesSummary: z.string().max(8_000).default(""),
    locale: workerLocaleSchema.optional().default("zh"),
  }),
  z.object({
    action: z.literal("readme"),
    slug: slugSchema,
    readme: z.string().max(MAX_README_LENGTH),
    preserveRevision: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("summary"),
    slug: slugSchema,
    locale: workerLocaleSchema.optional().default("zh"),
    oneLineSummary: z.string().trim().max(200).optional(),
    shortRole: z.string().trim().max(64).optional(),
    aiSummary: z.string().min(1).max(19_000),
    tags: z.array(z.string().trim().min(1).max(24)).max(4).default([]),
    model: z.string().trim().min(1).max(120),
    readmeUpdatedAt: z.string().trim().min(1).max(64).optional(),
  }),
]);

export type WorkerIngestInput = z.infer<typeof workerIngestInput>;

export const workerSoftwareListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  published: z.enum(["all", "true", "false"]).optional().default("all"),
  limit: z.coerce.number().int().min(1).max(500).optional().default(200),
});

export interface WorkerSoftwareListQuery {
  q?: string;
  published?: "all" | "true" | "false";
  limit?: number;
}

const optionalHttpsUrl = z
  .url()
  .max(2000)
  .refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  }, "请输入不含账号密码的 HTTPS 地址");

export const workerSoftwareCreateInput = softwareInput;

/** 局部更新软件记录（禁止默认值覆盖未传入的字段） */
export const workerSoftwarePatchInput = z
  .strictObject({
    slug: slugSchema.optional(),
    name: z.string().trim().min(1).max(100).optional(),
    summary: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().min(1).max(12000).optional(),
    category: z.string().trim().min(1).max(40).optional(),
    tags: z.array(tagItemSchema).max(8).optional(),
    repositoryUrl: optionalHttpsUrl
      .refine((value) => new URL(value).hostname === "github.com", "请输入 GitHub 项目地址")
      .optional(),
    license: z.string().trim().min(1).max(100).optional(),
    platform: z.string().trim().min(1).max(80).optional(),
    version: z.string().trim().min(1).max(80).optional(),
    officialUrl: optionalHttpsUrl.optional(),
    sha256: z.union([z.literal(""), z.string().regex(/^[a-f0-9]{64}$/i)]).optional(),
    readme: z.string().max(200000).optional(),
    aiSummary: z.string().max(20000).optional(),
    stars: z.coerce.number().int().min(0).max(10_000_000).optional(),
    previewImageUrl: z.union([z.literal(""), optionalHttpsUrl]).optional(),
    avatarUrl: z.union([z.literal(""), optionalHttpsUrl]).optional(),
    published: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, "请至少提供一个需要修改的字段");

export type WorkerSoftwareCreateInput = z.input<typeof workerSoftwareCreateInput>;
export type WorkerSoftwarePatchInput = z.infer<typeof workerSoftwarePatchInput>;

export interface WorkerSoftwareListItem {
  id: number;
  slug: string;
  name: string;
  summary: string;
  category: string;
  tags: string[];
  repositoryUrl: string;
  license: string;
  platform: string;
  version: string;
  officialUrl: string;
  stars: number;
  clickCount: number;
  published: boolean;
  previewImageUrl: string;
  avatarUrl: string;
  pushedAt: string | null;
  updatedAt: string;
  packageCount: number;
}

export interface WorkerSoftwareListResponse {
  items: WorkerSoftwareListItem[];
  total: number;
  stats: {
    total: number;
    published: number;
    draft: number;
  };
  tagPool: string[];
}

export interface WorkerSoftwareDetailResponse {
  item: Software;
  packages: SoftwarePackage[];
}
