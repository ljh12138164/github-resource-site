import { z } from "zod";

export const PRESET_TAGS = [
  "文件传输",
  "快捷启动",
  "文件搜索",
  "文本编辑器",
  "开发工具",
  "终端命令行",
  "远程控制",
  "笔记与知识库",
  "影音媒体",
  "截图与录屏",
  "系统工具",
  "安全与密码",
  "网络工具",
  "AI 工具",
] as const;

export const slugSchema = z.string().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const httpsUrl = z.url().max(2000).refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
}, "请输入不含账号密码的 HTTPS 地址");

export const baiduShareUrlSchema = z.union([
  z.literal(""),
  httpsUrl.refine((value) => new URL(value).hostname === "pan.baidu.com", "请输入百度网盘地址"),
]);

export const PAN123_SHARE_HOSTS = new Set([
  "www.123pan.com",
  "123pan.com",
  "www.123pan.cn",
  "123pan.cn",
  "www.123684.com",
  "www.123865.com",
  "www.123912.com",
  "www.123912.cn",
]);

export const pan123ShareUrlSchema = z.union([
  z.literal(""),
  httpsUrl.refine((value) => {
    const host = new URL(value).hostname.toLowerCase();
    return PAN123_SHARE_HOSTS.has(host) || /^[0-9]+\.share\.123pan\.cn$/.test(host);
  }, "请输入 123云盘官方分享地址"),
]);

export const xunleiShareUrlSchema = httpsUrl.refine((value) => {
  const url = new URL(value);
  return url.origin === "https://pan.xunlei.com" && /^\/s\/[\w-]+\/?$/.test(url.pathname);
}, "请输入迅雷网盘官方分享地址");

export const tagItemSchema = z.string().trim().min(1).max(24);

export const softwareInput = z.strictObject({
  slug: slugSchema,
  name: z.string().trim().min(1).max(100),
  summary: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(12000),
  category: z.string().trim().min(1).max(40),
  tags: z.array(tagItemSchema).max(8).default([]),
  repositoryUrl: httpsUrl.refine((value) => new URL(value).hostname === "github.com", "请输入 GitHub 项目地址"),
  license: z.string().trim().min(1).max(100),
  platform: z.string().trim().min(1).max(80),
  version: z.string().trim().min(1).max(80),
  officialUrl: httpsUrl,
  baiduUrl: baiduShareUrlSchema.default(""),
  baiduBlocked: z.boolean().default(false),
  pan123Url: pan123ShareUrlSchema.default(""),
  xunleiUrl: z.union([z.literal(""), xunleiShareUrlSchema]).default(""),
  sha256: z.union([z.literal(""), z.string().regex(/^[a-f0-9]{64}$/i)]).default(""),
  readme: z.string().max(200000).default(""),
  aiSummary: z.string().max(20000).default(""),
  stars: z.coerce.number().int().min(0).max(10_000_000).default(0),
  previewImageUrl: z.union([z.literal(""), httpsUrl]).default(""),
  avatarUrl: z.union([z.literal(""), httpsUrl]).default(""),
  published: z.boolean().default(false),
});

export type SoftwareInput = z.infer<typeof softwareInput>;
export type MirrorProvider = "baidu" | "pan123" | "xunlei";
export type MirrorVersions = Partial<Record<MirrorProvider, string>>;

export type Software = SoftwareInput & {
  id: number;
  clickCount: number;
  updatedAt: string;
  pushedAt?: string | null;
  readmeUpdatedAt?: string | null;
  aiSummaryUpdatedAt?: string | null;
  aiSummaryModel?: string;
  releaseNotes?: string;
  releaseNotesSummary?: string;
  releaseNotesVersion?: string;
  releaseNotesUpdatedAt?: string | null;
  previewProxyUrl?: string;
  avatarProxyUrl?: string;
  mirrorVersions?: MirrorVersions;
};

export interface SoftwarePackage {
  id: number;
  softwareId: number;
  version: string;
  os: string;
  arch: string;
  format: string;
  fileName: string;
  sizeLabel: string;
  officialUrl: string;
  baiduUrl: string;
  pan123Url: string;
  xunleiUrl: string;
  sha256: string;
  clickCount: number;
  updatedAt: string;
}

export type SoftwareListItem = Pick<
  Software,
  | "slug"
  | "name"
  | "summary"
  | "category"
  | "tags"
  | "repositoryUrl"
  | "platform"
  | "version"
  | "license"
  | "stars"
  | "pushedAt"
  | "previewImageUrl"
  | "avatarUrl"
  | "clickCount"
> & {
  hasMirror: boolean;
  hasPan123: boolean;
  hasBaidu: boolean;
  hasXunlei: boolean;
  weeklyClicks?: number;
  previewProxyUrl?: string;
  avatarProxyUrl?: string;
};

export type CollectionKind = "alternative" | "collection";

export interface CollectionSummary {
  slug: string;
  title: string;
  subtitle: string;
  description: string;
  kind: CollectionKind;
  replacesName: string;
  filterCategory: string;
  filterTags: string[];
  featuredSlugs: string[];
  itemCount: number;
  previewItems: Array<Pick<SoftwareListItem, "slug" | "name" | "repositoryUrl" | "avatarUrl" | "avatarProxyUrl">>;
  updatedAt: string;
}

export interface CollectionDetail extends CollectionSummary {
  items: SoftwareListItem[];
}

export const collectionInput = z.strictObject({
  slug: slugSchema,
  title: z.string().trim().min(1).max(120),
  subtitle: z.string().trim().max(200).default(""),
  description: z.string().trim().max(4000).default(""),
  kind: z.enum(["alternative", "collection"]).default("collection"),
  replacesName: z.string().trim().max(80).default(""),
  filterCategory: z.string().trim().max(40).default(""),
  filterTags: z.array(tagItemSchema).max(12).default([]),
  featuredSlugs: z.array(slugSchema).max(30).default([]),
  sortOrder: z.coerce.number().int().min(0).max(10000).default(100),
  published: z.boolean().default(true),
});

export type CollectionInput = z.infer<typeof collectionInput>;

export interface CompareSoftwareEntry {
  item: Software;
  packages: SoftwarePackage[];
  weeklyClicks: number;
}

export interface CatalogStats {
  totalCount: number;
  totalStars: number;
  mirrorCount: number;
  platforms: Array<{ name: string; count: number }>;
}

export const catalogQuery = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(40).optional(),
  tag: z.string().trim().max(24).optional(),
  platform: z.string().trim().max(40).optional(),
  mirror: z.enum(["baidu", "pan123", "xunlei", "any", ""]).optional(),
  sort: z.enum(["default", "stars", "updated", "clicks", "trending"]).optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const compareQuery = z.object({
  slugs: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .transform((raw) =>
      Array.from(
        new Set(
          raw
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        ),
      ).slice(0, 4),
    )
    .refine((list) => list.length >= 1 && list.every((s) => slugSchema.safeParse(s).success), "软件标识格式不正确"),
});

export const slugParam = z.object({ slug: slugSchema });
export const downloadParam = slugParam.extend({ kind: z.enum(["official", "baidu", "pan123", "xunlei"]) });
export const downloadQuery = z.object({
  packageId: z
    .string()
    .max(10)
    .regex(/^[1-9]\d*$/)
    .optional(),
});
export const idParam = z.object({
  id: z.string().max(10).regex(/^[1-9]\d*$/).refine((id) => Number(id) <= 2147483647),
});

export const baiduBackfillInput = z.strictObject({
  text: z.string().trim().min(1).max(20000),
  packageId: z.number().int().positive().optional(),
});
