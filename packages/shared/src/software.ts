import { z } from "zod";
import { SUPPORTED_LOCALES, type SupportedLocale } from "./i18n.ts";

export {
  catalogCategories,
  CATALOG_CATEGORY_META,
  findCatalogCategoriesByQuery,
  findCatalogCategory,
  findCategoryBySlug,
  getCategoryIntro,
  getCategoryLabel,
  getCategoryRoleLabel,
  getCategorySlug,
  legacyTagCategories,
  resolveCatalogCategory,
} from "./catalog-categories.ts";

export const localeParamSchema = z.enum(SUPPORTED_LOCALES);

export interface SoftwareLocaleTranslation {
  summary?: string;
  shortRole?: string;
  aiSummary?: string;
  releaseNotesSummary?: string;
  releaseNotesVersion?: string;
  releaseNotesUpdatedAt?: string;
  updatedAt?: string;
  model?: string;
}

export type SoftwareTranslations = Partial<Record<SupportedLocale, SoftwareLocaleTranslation>>;

export interface CollectionLocaleTranslation {
  title?: string;
  subtitle?: string;
  description?: string;
  replacesName?: string;
}

export type CollectionTranslations = Partial<Record<SupportedLocale, CollectionLocaleTranslation>>;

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
  sha256: z.union([z.literal(""), z.string().regex(/^[a-f0-9]{64}$/i)]).default(""),
  readme: z.string().max(200000).default(""),
  aiSummary: z.string().max(20000).default(""),
  stars: z.coerce.number().int().min(0).max(10_000_000).default(0),
  previewImageUrl: z.union([z.literal(""), httpsUrl]).default(""),
  avatarUrl: z.union([z.literal(""), httpsUrl]).default(""),
  displayName: z.string().trim().max(100).optional(),
  translations: z
    .partialRecord(
      localeParamSchema,
      z.object({
        summary: z.string().trim().max(200).optional(),
        shortRole: z.string().trim().max(64).optional(),
        aiSummary: z.string().max(19_000).optional(),
        releaseNotesSummary: z.string().max(8_000).optional(),
        releaseNotesVersion: z.string().max(80).optional(),
        releaseNotesUpdatedAt: z.string().max(64).optional(),
        updatedAt: z.string().max(64).optional(),
        model: z.string().max(120).optional(),
      }),
    )
    .optional(),
  published: z.boolean().default(false),
});

export type SoftwareInput = z.infer<typeof softwareInput>;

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
  shortRole?: string;
  translations?: SoftwareTranslations;
  hasLocalizedSummary?: boolean;
  githubRepoId?: string | null;
  firstPublishedAt?: string | null;
  publicationKnown?: boolean;
  visibilityRevision?: number;
  githubArchived?: boolean | null;
  repoCheckedAt?: string | null;
  releaseTag?: string | null;
  releasePublishedAt?: string | null;
  releaseCheckedAt?: string | null;
  packagesCheckedVersion?: string | null;
  packagesCheckedAt?: string | null;
  supportedOs?: string[] | null;
  uiModes?: string[] | null;
  uiSource?: string | null;
  contentModifiedAt?: string | null;
  asOf?: string;
  packagesComplete?: boolean;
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
  sha256: string;
  verifiedRepoUrl?: string | null;
  verifiedArch?: string | null;
  clickCount: number;
  updatedAt: string;
}

export const INSTALL_MANAGER_VALUES = ["winget", "scoop", "brew_cask", "brew_formula", "docker"] as const;
export type InstallManager = (typeof INSTALL_MANAGER_VALUES)[number];

export const INSTALL_MANAGER_FILTER_VALUES = ["any", "winget", "scoop", "brew", "docker"] as const;
export type InstallManagerFilter = (typeof INSTALL_MANAGER_FILTER_VALUES)[number];

export interface InstallChannel {
  manager: InstallManager;
  packageId: string;
  bucketOrTap: string;
  command: string;
  verified: boolean;
  evidenceUrl: string;
  verifiedAt: string | null;
}

export interface PackageFact {
  os: string;
  arch: string | null;
  format: string;
  hasSha256: boolean;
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
  weeklyClicks?: number;
  previewProxyUrl?: string;
  avatarProxyUrl?: string;
  displayName?: string;
  shortRole?: string;
  githubArchived?: boolean | null;
  repoCheckedAt?: string | null;
  releaseTag?: string | null;
  releasePublishedAt?: string | null;
  releaseCheckedAt?: string | null;
  supportedOs?: string[] | null;
  uiModes?: string[] | null;
  uiSource?: string | null;
  contentModifiedAt?: string | null;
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
  packageFacts?: PackageFact[];
  packagesComplete?: boolean;
  asOf?: string;
  weeklyClicks: number;
}

export interface CatalogStats {
  totalCount: number;
  totalStars: number;
  platforms: Array<{ name: string; count: number }>;
}

export const SUPPORTED_OS_FILTER_VALUES = ["windows", "macos", "linux", "android", "ios"] as const;
export type SupportedOsFilter = (typeof SUPPORTED_OS_FILTER_VALUES)[number];

export const UI_MODE_FILTER_VALUES = ["gui", "cli", "web"] as const;
export type UiModeFilter = (typeof UI_MODE_FILTER_VALUES)[number];

export const PUSHED_WITHIN_VALUES = [30, 90, 365] as const;
export type PushedWithinDays = (typeof PUSHED_WITHIN_VALUES)[number];

export const PACKAGE_ARCH_FILTER_VALUES = ["x64", "arm64", "arm32", "x86", "universal"] as const;
export type PackageArchFilter = (typeof PACKAGE_ARCH_FILTER_VALUES)[number];

export const PACKAGE_FORMAT_FILTER_VALUES = [
  "exe",
  "msi",
  "msix",
  "dmg",
  "pkg",
  "appimage",
  "deb",
  "rpm",
  "apk",
  "ipa",
  "zip",
  "tar.gz",
  "7z",
  "gz",
  "xz",
  "flatpak",
  "snap",
] as const;
export type PackageFormatFilter = (typeof PACKAGE_FORMAT_FILTER_VALUES)[number];

export const ADVANCED_CATALOG_FILTER_KEYS = [
  "platforms",
  "minStars",
  "license",
  "pushedWithin",
  "ui",
  "os",
  "arch",
  "formats",
  "official",
  "sha256",
  "manager",
] as const;

export const OS_FILTER_TO_DB_NAME: Record<SupportedOsFilter, "Windows" | "macOS" | "Linux" | "Android" | "iOS"> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  android: "Android",
  ios: "iOS",
};

export interface AdvancedCatalogFilters {
  platforms?: SupportedOsFilter[];
  minStars?: number;
  license?: string;
  pushedWithin?: PushedWithinDays;
  ui?: UiModeFilter[];
  os?: SupportedOsFilter;
  arch?: PackageArchFilter;
  formats?: PackageFormatFilter[];
  official?: true;
  sha256?: true;
  manager?: InstallManagerFilter;
}

export interface ParsedCatalogQuery extends AdvancedCatalogFilters {
  q?: string;
  category?: string;
  tag?: string;
  platform?: string;
  sort?: "default" | "stars" | "updated" | "clicks" | "trending";
  page?: number;
  limit?: number;
  lang?: SupportedLocale;
}

export type ParseCatalogResult =
  | { ok: true; value: ParsedCatalogQuery }
  | { ok: false; field: string; message: string };

const SPDX_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;
const SORT_VALUES = new Set(["default", "stars", "updated", "clicks", "trending"]);

function parseEnumList<T extends string>(
  raw: string,
  allowed: readonly T[],
  field: string,
  maxItems: number,
): { ok: true; values: T[] } | { ok: false; field: string; message: string } {
  if (raw.length > 160) return { ok: false, field, message: `${field} is too long` };
  const parts = raw.split(",");
  if (parts.length === 0 || parts.length > maxItems) {
    return { ok: false, field, message: `${field} has invalid item count` };
  }
  const seen = new Set<T>();
  for (const part of parts) {
    if (!part || part.trim() !== part) {
      return { ok: false, field, message: `${field} contains an empty or padded item` };
    }
    const lower = part.toLowerCase() as T;
    if (!(allowed as readonly string[]).includes(lower)) {
      return { ok: false, field, message: `${field} contains unsupported value "${part}"` };
    }
    seen.add(lower);
  }
  // Canonicalize order by the fixed enum sequence.
  const ordered = allowed.filter((item) => seen.has(item));
  return { ok: true, values: ordered };
}

function getSingleParam(
  params: URLSearchParams,
  key: string,
): { ok: true; value: string | undefined } | { ok: false; field: string; message: string } {
  const all = params.getAll(key);
  if (all.length === 0) return { ok: true, value: undefined };
  if (all.length > 1) return { ok: false, field: key, message: `Duplicate parameter "${key}"` };
  return { ok: true, value: all[0] };
}

export function hasAdvancedCatalogFilters(filters: AdvancedCatalogFilters): boolean {
  return Boolean(
    (filters.platforms && filters.platforms.length > 0) ||
      filters.minStars !== undefined ||
      filters.license !== undefined ||
      filters.pushedWithin !== undefined ||
      (filters.ui && filters.ui.length > 0) ||
      filters.os !== undefined ||
      filters.arch !== undefined ||
      (filters.formats && filters.formats.length > 0) ||
      filters.official === true ||
      filters.sha256 === true ||
      filters.manager !== undefined,
  );
}

export function parseCatalogSearchParams(
  input: URLSearchParams | string | Record<string, string | string[] | undefined>,
  options?: { allowLegacyPlatform?: boolean },
): ParseCatalogResult {
  const params = new URLSearchParams();
  if (typeof input === "string") {
    const raw = input.startsWith("?") ? input.slice(1) : input;
    for (const [k, v] of new URLSearchParams(raw).entries()) params.append(k, v);
  } else if (input instanceof URLSearchParams) {
    for (const [k, v] of input.entries()) params.append(k, v);
  } else {
    for (const [k, v] of Object.entries(input)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) params.append(k, item);
      } else {
        params.append(k, v);
      }
    }
  }

  const out: ParsedCatalogQuery = {};

  for (const key of ["q", "category", "tag", "platform", "sort", "page", "limit", "lang", ...ADVANCED_CATALOG_FILTER_KEYS] as const) {
    const res = getSingleParam(params, key);
    if (!res.ok) return res;
    const raw = res.value;
    if (raw === undefined) continue;

    switch (key) {
      case "q": {
        const trimmed = raw.trim();
        if (trimmed.length > 100) return { ok: false, field: "q", message: "q exceeds 100 characters" };
        if (trimmed) out.q = trimmed;
        break;
      }
      case "category": {
        const trimmed = raw.trim();
        if (trimmed.length > 40) return { ok: false, field: "category", message: "category exceeds 40 characters" };
        if (trimmed) out.category = trimmed;
        break;
      }
      case "tag": {
        const trimmed = raw.trim();
        if (trimmed.length > 24) return { ok: false, field: "tag", message: "tag exceeds 24 characters" };
        if (trimmed) out.tag = trimmed;
        break;
      }
      case "platform": {
        if (options?.allowLegacyPlatform === false) {
          return { ok: false, field: "platform", message: "platform is not allowed here" };
        }
        const trimmed = raw.trim();
        if (trimmed.length > 40) return { ok: false, field: "platform", message: "platform exceeds 40 characters" };
        if (trimmed) out.platform = trimmed;
        break;
      }
      case "sort": {
        if (!raw) break;
        if (!SORT_VALUES.has(raw)) return { ok: false, field: "sort", message: `Unsupported sort "${raw}"` };
        out.sort = raw as ParsedCatalogQuery["sort"];
        break;
      }
      case "page": {
        if (!/^[1-9]\d*$/.test(raw)) return { ok: false, field: "page", message: "page must be a positive integer" };
        const num = Number(raw);
        if (!Number.isSafeInteger(num) || num > 1000) return { ok: false, field: "page", message: "page out of range" };
        out.page = num;
        break;
      }
      case "limit": {
        if (!/^[1-9]\d*$/.test(raw)) return { ok: false, field: "limit", message: "limit must be a positive integer" };
        const num = Number(raw);
        if (!Number.isSafeInteger(num) || num > 500) return { ok: false, field: "limit", message: "limit out of range" };
        out.limit = num;
        break;
      }
      case "lang": {
        const parsed = localeParamSchema.safeParse(raw);
        if (!parsed.success) return { ok: false, field: "lang", message: `Unsupported lang "${raw}"` };
        out.lang = parsed.data;
        break;
      }
      case "platforms": {
        const list = parseEnumList(raw, SUPPORTED_OS_FILTER_VALUES, "platforms", 5);
        if (!list.ok) return list;
        out.platforms = list.values;
        break;
      }
      case "minStars": {
        if (!/^(?:0|[1-9]\d*)$/.test(raw)) {
          return { ok: false, field: "minStars", message: "minStars must be a non-negative integer" };
        }
        const num = Number(raw);
        if (!Number.isSafeInteger(num) || num > 10_000_000) {
          return { ok: false, field: "minStars", message: "minStars must be between 0 and 10000000" };
        }
        out.minStars = num;
        break;
      }
      case "license": {
        if (!raw || !SPDX_TOKEN_RE.test(raw)) {
          return { ok: false, field: "license", message: "license must be a single SPDX identifier" };
        }
        out.license = raw;
        break;
      }
      case "pushedWithin": {
        if (raw !== "30" && raw !== "90" && raw !== "365") {
          return { ok: false, field: "pushedWithin", message: "pushedWithin must be 30, 90, or 365" };
        }
        out.pushedWithin = Number(raw) as PushedWithinDays;
        break;
      }
      case "ui": {
        const list = parseEnumList(raw, UI_MODE_FILTER_VALUES, "ui", 3);
        if (!list.ok) return list;
        out.ui = list.values;
        break;
      }
      case "os": {
        const lower = raw.toLowerCase() as SupportedOsFilter;
        if (!(SUPPORTED_OS_FILTER_VALUES as readonly string[]).includes(lower)) {
          return { ok: false, field: "os", message: `Unsupported os "${raw}"` };
        }
        out.os = lower;
        break;
      }
      case "arch": {
        const lower = raw.toLowerCase() as PackageArchFilter;
        if (!(PACKAGE_ARCH_FILTER_VALUES as readonly string[]).includes(lower)) {
          return { ok: false, field: "arch", message: `Unsupported arch "${raw}"` };
        }
        out.arch = lower;
        break;
      }
      case "formats": {
        const list = parseEnumList(raw, PACKAGE_FORMAT_FILTER_VALUES, "formats", 10);
        if (!list.ok) return list;
        out.formats = list.values;
        break;
      }
      case "official": {
        if (raw !== "1") return { ok: false, field: "official", message: "official must be 1" };
        out.official = true;
        break;
      }
      case "sha256": {
        if (raw !== "1") return { ok: false, field: "sha256", message: "sha256 must be 1" };
        out.sha256 = true;
        break;
      }
      case "manager": {
        const lower = raw.toLowerCase() as InstallManagerFilter;
        if (!(INSTALL_MANAGER_FILTER_VALUES as readonly string[]).includes(lower)) {
          return { ok: false, field: "manager", message: `Unsupported manager "${raw}"` };
        }
        out.manager = lower;
        break;
      }
    }
  }

  if (out.platform && out.platforms) {
    return { ok: false, field: "platforms", message: "Cannot combine platform and platforms" };
  }
  if ((out.arch || out.formats?.length) && !out.os) {
    return { ok: false, field: "os", message: "arch and formats require os" };
  }

  return { ok: true, value: out };
}

export function serializeCatalogFilters(query: ParsedCatalogQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.category) params.set("category", query.category);
  if (query.tag) params.set("tag", query.tag);
  if (query.platform && !query.platforms?.length) params.set("platform", query.platform);
  if (query.platforms?.length) {
    params.set("platforms", SUPPORTED_OS_FILTER_VALUES.filter((v) => query.platforms!.includes(v)).join(","));
  }
  if (query.minStars !== undefined) params.set("minStars", String(query.minStars));
  if (query.license) params.set("license", query.license);
  if (query.pushedWithin !== undefined) params.set("pushedWithin", String(query.pushedWithin));
  if (query.ui?.length) {
    params.set("ui", UI_MODE_FILTER_VALUES.filter((v) => query.ui!.includes(v)).join(","));
  }
  if (query.os) {
    params.set("os", query.os);
    if (query.arch) params.set("arch", query.arch);
    if (query.formats?.length) {
      params.set("formats", PACKAGE_FORMAT_FILTER_VALUES.filter((v) => query.formats!.includes(v)).join(","));
    }
  }
  if (query.official) params.set("official", "1");
  if (query.sha256) params.set("sha256", "1");
  if (query.manager) params.set("manager", query.manager);
  if (query.sort && query.sort !== "default") params.set("sort", query.sort);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  if (query.lang) params.set("lang", query.lang);
  return params;
}

export const catalogQuery = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(40).optional(),
  tag: z.string().trim().max(24).optional(),
  platform: z.string().trim().max(40).optional(),
  sort: z.enum(["default", "stars", "updated", "clicks", "trending"]).optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  lang: localeParamSchema.optional(),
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
  lang: localeParamSchema.optional(),
});

export const langQuery = z.object({
  lang: localeParamSchema.optional(),
});

export const slugParam = z.object({ slug: slugSchema });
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
