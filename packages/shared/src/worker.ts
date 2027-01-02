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

/** 仅允许单段安全文件名，禁止路径分隔符、`..` 及隐藏文件前缀（允许 Debian 版本号中的 `~`） */
export const SAFE_PACKAGE_FILE_NAME_RE = /^(?!\.{1,2}$)[A-Za-z0-9][A-Za-z0-9._+@()~ -]{0,199}$/;

function isSafeHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

const httpsUrlField = (maxLen: number) =>
  z.string().trim().url().max(maxLen).refine(isSafeHttpsUrl, "仅允许无凭据的 HTTPS 地址");

const optionalHttpsUrlField = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .refine((v) => v === "" || isSafeHttpsUrl(v), "仅允许空字符串或无凭据的 HTTPS 地址")
    .optional();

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

export const workerInstallChannelInput = z.object({
  manager: z.enum(["winget", "scoop", "brew_cask", "brew_formula", "docker"]),
  packageId: z.string().trim().min(1).max(128),
  bucketOrTap: z.string().trim().max(64).default(""),
  evidenceUrl: optionalHttpsUrlField(500).default(""),
});

export type WorkerInstallChannelInput = z.infer<typeof workerInstallChannelInput>;

function isRealIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === value;
}

export const githubRepoIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
export const isoDateSchema = z.string().refine(isRealIsoDate, "日期必须为有效的 YYYY-MM-DD");
export const mondayIsoDateSchema = isoDateSchema.refine((value) => {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() === 1;
}, "期号必须是周一日期");
export const weeklyListQuery = z.object({
  lang: workerLocaleSchema.optional(),
  page: z
    .string()
    .regex(/^[1-9]\d*$/, "page must be a positive integer")
    .refine((v) => {
      const n = Number(v);
      return Number.isSafeInteger(n) && n <= 1000;
    }, "page out of range")
    .optional(),
});
export const weeklyWeekStartParam = z.object({
  weekStart: mondayIsoDateSchema,
});
export const weeklyJobKindSchema = z.enum([
  "board",
  "resolve",
  "review",
  "stars",
  "issue",
  "write",
  "publish",
]);
export type WeeklyJobKind = z.infer<typeof weeklyJobKindSchema>;

export const utilityReviewEvidenceSchema = z.strictObject({
  audience: z.string().trim().max(300),
  task: z.string().trim().max(400),
  entry: z.string().trim().max(400),
  steps: z.array(z.string().trim().max(300)).max(10),
  expectedResult: z.string().trim().max(300),
  limitations: z.string().trim().max(400),
  evidenceRefs: z.array(z.string().trim().min(1).max(80)).max(20),
});

export const weeklyReviewMetaSchema = z.object({
  repoId: githubRepoIdSchema,
  fullName: z.string().trim().min(3).max(200),
  source: z.enum(["wide", "trending", "size_recheck"]),
  policyVersion: z.string().trim().min(1).max(40),
  evidenceHash: z.string().regex(/^[0-9a-f]{64}$/i),
  decision: z.enum(["approved", "needs_review", "rejected"]),
  reasonCodes: z.array(z.string().trim().min(1).max(64)).max(20),
  facts: z.record(z.string(), z.unknown()).default({}),
  reviewerKind: z.enum(["auto", "human"]).default("auto"),
});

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
    repositoryUrl: httpsUrlField(300),
    license: z.string().trim().min(1).max(60),
    platform: z.string().trim().min(1).max(80),
    version: z.string().trim().min(1).max(80),
    officialUrl: httpsUrlField(500),
    sha256: z.string().trim().max(128).default(""),
    readme: z.string().max(MAX_README_LENGTH),
    aiSummary: z.string().min(1).max(19_000),
    aiSummaryModel: z.string().trim().min(1).max(120),
    stars: z.number().int().min(0).max(10_000_000).optional(),
    pushedAt: z.string().trim().max(64).nullable().optional(),
    previewImageUrl: optionalHttpsUrlField(2000),
    avatarUrl: optionalHttpsUrlField(2000),
    releaseNotes: z.string().max(40_000).optional(),
    releaseNotesSummary: z.string().max(8_000).optional(),
    displayName: z.string().trim().max(100).optional(),
    shortRole: z.string().trim().max(64).optional(),
    githubRepoId: githubRepoIdSchema.optional(),
    githubArchived: z.boolean().nullable().optional(),
    repoCheckedAt: z.string().trim().max(64).optional(),
    releaseTag: z.string().trim().max(80).nullable().optional(),
    releasePublishedAt: z.string().trim().max(64).nullable().optional(),
    releaseCheckedAt: z.string().trim().max(64).optional(),
    packagesComplete: z.boolean().optional(),
    uiModes: z.array(z.enum(["gui", "cli", "web"])).max(3).optional(),
    uiSource: z.enum(["manual", "review", "inferred"]).optional(),
    source: z.enum(["wide", "trending", "size_recheck"]).optional(),
    review: weeklyReviewMetaSchema.optional(),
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
    installChannels: z.array(workerInstallChannelInput).max(5).optional(),
  }),
  z.object({
    action: z.literal("meta"),
    slug: slugSchema,
    stars: z.number().int().min(0).max(10_000_000),
    pushedAt: z.string().trim().max(64).nullable().optional(),
    previewImageUrl: optionalHttpsUrlField(2000),
    replacePreviewImage: z.boolean().optional(),
    avatarUrl: optionalHttpsUrlField(2000),
    replaceAvatarUrl: z.boolean().optional(),
    githubRepoId: githubRepoIdSchema.optional(),
    githubArchived: z.boolean().nullable().optional(),
    repoCheckedAt: z.string().trim().max(64).optional(),
    releaseTag: z.string().trim().max(80).nullable().optional(),
    releasePublishedAt: z.string().trim().max(64).nullable().optional(),
    releaseCheckedAt: z.string().trim().max(64).optional(),
    observedAt: z.string().trim().max(64).optional(),
  }),
  z.object({
    action: z.literal("packages"),
    slug: slugSchema,
    version: z.string().trim().min(1).max(80),
    officialUrl: httpsUrlField(500),
    sha256: z.string().trim().max(128).default(""),
    readme: z.string().max(MAX_README_LENGTH).optional(),
    releaseNotes: z.string().max(40_000).optional(),
    releaseNotesSummary: z.string().max(8_000).optional(),
    isNewLatestRelease: z.boolean(),
    previousVersion: z.string().trim().min(1).max(80).optional(),
    packagesComplete: z.boolean().optional(),
    packagesCheckedAt: z.string().trim().max(64).optional(),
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
  z.object({
    action: z.literal("install-channels"),
    slug: slugSchema,
    channels: z.array(workerInstallChannelInput).max(5),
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

export const weeklyDraftOutputSchema = z.strictObject({
  locale: workerLocaleSchema,
  intro: z.string().trim().max(160),
  cards: z.array(
    z.strictObject({
      ref: z.string().regex(/^s[1-9]\d*$/),
      summary: z.string().trim().min(1).max(240),
      evidence: z.array(z.string().regex(/^s[1-9]\d*\.(?:summary|platform|days|delta|pushed)$/)).min(1).max(5),
    }),
  ),
});

export type WeeklyDraftOutput = z.infer<typeof weeklyDraftOutputSchema>;

const weeklyJobLeaseSchema = {
  key: z.string().trim().min(1).max(200),
  runToken: z.uuid(),
};

export const weeklyClaimInput = z.strictObject({
  kinds: z.array(weeklyJobKindSchema).min(1).max(7),
});

export const weeklyHeartbeatInput = z.strictObject(weeklyJobLeaseSchema);

export const weeklyFailInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  errorCode: z.string().trim().min(1).max(80),
  terminal: z.enum(["retry_wait", "failed", "no_material", "missed"]).optional(),
  retryAfterSeconds: z.number().int().min(0).max(86_400).optional(),
  metrics: z.record(z.string(), z.unknown()).optional(),
});

export const weeklyBoardResultInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  kind: z.literal("board"),
  boardDay: isoDateSchema,
  fetchedAt: z.string().trim().min(1).max(64),
  status: z.enum(["valid", "valid_empty"]),
  sourceUrl: z.string().trim().url().max(300),
  bodyHash: z.string().regex(/^[0-9a-f]{64}$/i),
  items: z.array(
    z.strictObject({
      sourcePosition: z.number().int().min(1).max(200),
      observedName: z.string().trim().min(3).max(200),
    }),
  ).max(200),
});

export const weeklyResolveResultInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  kind: z.literal("resolve"),
  runId: z.string().regex(/^[1-9]\d*$/),
  sourcePosition: z.number().int().min(1).max(200),
  repoId: githubRepoIdSchema,
  fullName: z.string().trim().min(3).max(200),
  verifiedAt: z.string().trim().min(1).max(64),
  publicVisible: z.boolean(),
  archived: z.boolean(),
  boardDay: isoDateSchema,
});

export const weeklyStarsResultInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  kind: z.literal("stars"),
  repoId: githubRepoIdSchema,
  sampleDay: isoDateSchema,
  stars: z.number().int().min(0).max(100_000_000),
  sampledAt: z.string().trim().min(1).max(64),
});

export const weeklyMaterialsInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  weekStart: mondayIsoDateSchema,
  inputHash: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  locale: workerLocaleSchema.optional(),
  batch: z.number().int().min(0).max(100).optional(),
});

export const weeklyFreezeInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  weekStart: mondayIsoDateSchema,
  weekEnd: isoDateSchema,
  snapshotAt: z.string().trim().min(1).max(64),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/i),
  promptVersion: z.string().trim().min(1).max(40),
  templateVersion: z.string().trim().min(1).max(40),
  coveredDays: z.array(isoDateSchema).max(7),
  missingDays: z.array(isoDateSchema).max(7),
  sourceRunIds: z.array(z.string().regex(/^[1-9]\d*$/)).max(14),
  boardSoftwareIds: z.array(z.number().int().positive()),
  newSoftwareIds: z.array(z.number().int().positive()),
  growthSoftwareIds: z.array(z.number().int().positive()),
  emptyReason: z.string().trim().max(120).optional(),
  items: z.array(
    z.strictObject({
      softwareId: z.number().int().positive(),
      repoId: githubRepoIdSchema,
      reviewId: z.string().regex(/^[1-9]\d*$/).nullable(),
      visibilityRevision: z.number().int().min(0),
      slug: slugSchema,
      name: z.string().trim().min(1).max(120),
      repositoryUrl: z.string().trim().url().max(300),
      platform: z.string().trim().max(100),
      pushedAt: z.string().trim().max(64).nullable(),
      daysOnBoard: z.number().int().min(0).max(7),
      firstDay: isoDateSchema.nullable(),
      lastDay: isoDateSchema.nullable(),
      firstPos: z.number().int().min(1).nullable(),
      boardDays: z.array(isoDateSchema).max(7),
      startStars: z.number().int().min(0).nullable(),
      startSampledAt: z.string().trim().max(64).nullable(),
      endStars: z.number().int().min(0).nullable(),
      endSampledAt: z.string().trim().max(64).nullable(),
      delta7d: z.number().int().nullable(),
      firstPublishedAt: z.string().trim().max(64).nullable(),
      summaries: z.record(workerLocaleSchema, z.string().max(400)),
    }),
  ),
});

export const weeklyCheckpointInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  weekStart: mondayIsoDateSchema,
  inputHash: z.string().regex(/^[0-9a-f]{64}$/i),
  locale: workerLocaleSchema,
  batch: z.number().int().min(0).max(100),
  totalBatches: z.number().int().min(1).max(100),
  intro: z.string().trim().max(160).default(""),
  cards: z.array(
    z.strictObject({
      ref: z.string().regex(/^s[1-9]\d*$/),
      summary: z.string().trim().min(1).max(240),
      evidence: z.array(z.string().min(1).max(80)).min(1).max(5),
    }),
  ),
  model: z.string().trim().max(120).default(""),
  skippedEmpty: z.boolean().default(false),
  metrics: z.record(z.string(), z.unknown()).optional(),
});

export const weeklyPublishInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  weekStart: mondayIsoDateSchema,
  inputHash: z.string().regex(/^[0-9a-f]{64}$/i),
  locale: workerLocaleSchema,
  title: z.string().trim().min(1).max(160),
});

export const weeklyReviewResultInput = z.strictObject({
  ...weeklyJobLeaseSchema,
  kind: z.literal("review"),
  repoId: githubRepoIdSchema,
  fullName: z.string().trim().min(3).max(200),
  policyVersion: z.string().trim().min(1).max(40),
  evidenceHash: z.string().regex(/^[0-9a-f]{64}$/i),
  decision: z.enum(["approved", "needs_review", "rejected"]),
  reasonCodes: z.array(z.string().trim().min(1).max(64)).max(20),
  facts: z.record(z.string(), z.unknown()).default({}),
  reviewerKind: z.enum(["auto", "human"]).default("auto"),
});

export const weeklyResultInput = z.discriminatedUnion("kind", [
  weeklyBoardResultInput,
  weeklyResolveResultInput,
  weeklyStarsResultInput,
  weeklyReviewResultInput,
]);

export type WeeklyFailInput = z.infer<typeof weeklyFailInput>;
export type WeeklyBoardResultInput = z.infer<typeof weeklyBoardResultInput>;
export type WeeklyResolveResultInput = z.infer<typeof weeklyResolveResultInput>;
export type WeeklyStarsResultInput = z.infer<typeof weeklyStarsResultInput>;
export type WeeklyReviewResultInput = z.infer<typeof weeklyReviewResultInput>;
export type WeeklyFreezeInput = z.infer<typeof weeklyFreezeInput>;
export type WeeklyCheckpointInput = z.infer<typeof weeklyCheckpointInput>;
export type WeeklyPublishInput = z.infer<typeof weeklyPublishInput>;
