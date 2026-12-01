import { and, arrayOverlaps, asc, desc, eq, ilike, ne, or, sql } from "drizzle-orm";
import {
  PRESET_TAGS,
  type CatalogStats,
  type Software,
  type SoftwareListItem,
  type SoftwarePackage,
} from "@openpick/shared/software";
import { selectPreferredPackages } from "@openpick/shared/mirror-packages";
import { db, software, softwarePackages, tagsTable } from "@openpick/server-core/db";
import { createImageProxyUrl } from "./image-proxy.ts";
import { renderSafeMarkdownHtml } from "./markdown.ts";
import { isManagedR2MediaUrl } from "./r2-media.ts";

function isGithubHostedImageUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === "github.com" || host.endsWith(".githubusercontent.com");
  } catch {
    return false;
  }
}

function attachImageProxyUrls<T extends { previewImageUrl: string; avatarUrl?: string; repositoryUrl: string }>(
  item: T,
): T & { previewProxyUrl?: string; avatarProxyUrl?: string } {
  const skipPreviewProxy =
    !item.previewImageUrl ||
    isManagedR2MediaUrl(item.previewImageUrl) ||
    isGithubHostedImageUrl(item.previewImageUrl);
  const previewProxyUrl = skipPreviewProxy ? null : createImageProxyUrl(item.previewImageUrl, "snapshot");
  if (!previewProxyUrl) return item;
  return {
    ...item,
    previewProxyUrl,
  };
}

export const CATALOG_PAGE_SIZE = 48;

const META_CACHE_TTL_MS = 60_000;
let metaCacheGen = 0;

interface TtlEntry<T> {
  value?: T;
  expiresAt: number;
  inflight?: Promise<T>;
  gen: number;
}

function createTtlCache<T>(loader: () => Promise<T>): () => Promise<T> {
  // ponytail: 60s in-process TTL cache; single-instance ECS only, move to Redis/Valkey if horizontally scaled
  let entry: TtlEntry<T> = { expiresAt: 0, gen: -1 };
  return () => {
    const now = Date.now();
    const gen = metaCacheGen;
    if (entry.gen === gen && entry.value !== undefined && now < entry.expiresAt) {
      return Promise.resolve(entry.value);
    }
    if (entry.gen === gen && entry.inflight) {
      return entry.inflight;
    }
    const promise = loader()
      .then((value) => {
        if (metaCacheGen === gen) {
          entry = { value, expiresAt: Date.now() + META_CACHE_TTL_MS, gen };
        }
        return value;
      })
      .catch((err) => {
        if (entry.inflight === promise) {
          entry = { expiresAt: 0, gen: -1 };
        }
        throw err;
      });
    entry = { expiresAt: 0, inflight: promise, gen };
    return promise;
  };
}

export function invalidateCatalogMetaCache(): void {
  metaCacheGen++;
}

export function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export const queryCategoryCounts: () => Promise<Array<{ name: string; count: number }>> = createTtlCache(() =>
  db()
    .select({ name: software.category, count: sql<number>`count(*)::int` })
    .from(software)
    .where(eq(software.published, true))
    .groupBy(software.category)
    .orderBy(asc(software.category)),
);

export const queryTagCounts: () => Promise<Array<{ name: string; count: number }>> = createTtlCache(async () => {
  const dictRows = await db()
    .select({ name: tagsTable.name, sortOrder: tagsTable.sortOrder })
    .from(tagsTable)
    .orderBy(asc(tagsTable.sortOrder), asc(tagsTable.id));
  const pubRows = await db()
    .select({ tags: software.tags })
    .from(software)
    .where(eq(software.published, true));

  const counts = new Map<string, number>();
  for (const d of dictRows) counts.set(d.name, 0);
  for (const p of PRESET_TAGS) if (!counts.has(p)) counts.set(p, 0);
  for (const row of pubRows) {
    for (const t of row.tags ?? []) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
});

const KNOWN_PLATFORMS = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;

export const queryCatalogStats: () => Promise<CatalogStats> = createTtlCache(async () => {
  const rows = await db()
    .select({
      stars: software.stars,
      platform: software.platform,
      baiduUrl: software.baiduUrl,
      pan123Url: software.pan123Url,
      xunleiUrl: software.xunleiUrl,
    })
    .from(software)
    .where(eq(software.published, true));

  let totalStars = 0;
  let mirrorCount = 0;
  const platCounts = new Map<string, number>(KNOWN_PLATFORMS.map((p) => [p, 0]));

  for (const row of rows) {
    totalStars += row.stars ?? 0;
    if (row.baiduUrl || row.pan123Url || row.xunleiUrl) mirrorCount++;
    const lower = (row.platform ?? "").toLowerCase();
    for (const p of KNOWN_PLATFORMS) {
      if (lower.includes(p.toLowerCase())) {
        platCounts.set(p, (platCounts.get(p) ?? 0) + 1);
      }
    }
  }

  return {
    totalCount: rows.length,
    totalStars,
    mirrorCount,
    platforms: KNOWN_PLATFORMS.map((name) => ({ name, count: platCounts.get(name) ?? 0 })).filter((p) => p.count > 0),
  };
});

export interface PublishedSoftwareFilters {
  q?: string;
  category?: string;
  tag?: string;
  platform?: string;
  mirror?: string;
  sort?: "default" | "stars" | "updated" | "clicks";
  page?: number;
  limit?: number;
}

export interface PublishedSoftwarePage {
  items: SoftwareListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const hasMirror = sql<boolean>`(${software.xunleiUrl} <> '' OR ${software.baiduUrl} <> '' OR ${software.pan123Url} <> '')`;

const softwareListFields = {
  slug: software.slug,
  name: software.name,
  summary: software.summary,
  category: software.category,
  tags: software.tags,
  repositoryUrl: software.repositoryUrl,
  platform: software.platform,
  version: software.version,
  license: software.license,
  stars: software.stars,
  pushedAt: software.pushedAt,
  previewImageUrl: software.previewImageUrl,
  avatarUrl: software.avatarUrl,
  clickCount: software.clickCount,
  hasXunlei: sql<boolean>`(${software.xunleiUrl} <> '')`,
  hasBaidu: sql<boolean>`(${software.baiduUrl} <> '')`,
  hasPan123: sql<boolean>`(${software.pan123Url} <> '')`,
  hasMirror,
};

function buildCatalogConditions(filters: PublishedSoftwareFilters) {
  const { q = "", category = "", tag = "", platform = "", mirror = "" } = filters;
  const conditions = [eq(software.published, true)];
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    conditions.push(
      or(
        ilike(software.name, pattern),
        ilike(software.summary, pattern),
        ilike(software.category, pattern),
        ilike(software.platform, pattern),
        sql`array_to_string(${software.tags}, ' ') ILIKE ${pattern}`,
      )!,
    );
  }
  if (category) conditions.push(eq(software.category, category));
  if (tag) conditions.push(sql`${software.tags} @> ARRAY[${tag}]::text[]`);
  if (platform) conditions.push(ilike(software.platform, `%${escapeLike(platform)}%`));
  if (mirror === "baidu") conditions.push(sql`${software.baiduUrl} <> ''`);
  if (mirror === "pan123") conditions.push(sql`${software.pan123Url} <> ''`);
  if (mirror === "xunlei") conditions.push(sql`${software.xunleiUrl} <> ''`);
  if (mirror === "any") conditions.push(hasMirror);
  return conditions;
}

function buildCatalogOrder(sort: PublishedSoftwareFilters["sort"] = "default") {
  return sort === "stars"
    ? [desc(software.stars), desc(software.clickCount), asc(software.id)]
    : sort === "clicks"
      ? [desc(software.clickCount), desc(software.stars), asc(software.id)]
      : sort === "updated"
        ? [desc(sql`coalesce(${software.pushedAt}, ${software.updatedAt})`), asc(software.id)]
        : // 综合推荐默认优先展示带国内网盘镜像的高星软件，提升访客首次访问转化
          [desc(hasMirror), desc(software.stars), desc(software.clickCount), asc(software.id)];
}

export async function queryPublishedSoftwarePage(
  filters: PublishedSoftwareFilters = {},
): Promise<PublishedSoftwarePage> {
  const conditions = buildCatalogConditions(filters);
  const orderBy = buildCatalogOrder(filters.sort);
  const pageSize = Math.min(500, Math.max(1, filters.limit ?? CATALOG_PAGE_SIZE));
  const requestedPage = Math.max(1, filters.page ?? 1);

  const [countRow] = await db()
    .select({ total: sql<number>`count(*)::int` })
    .from(software)
    .where(and(...conditions));
  const total = countRow?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const rows = await db()
    .select(softwareListFields)
    .from(software)
    .where(and(...conditions))
    .orderBy(...orderBy)
    .limit(pageSize)
    .offset(offset);

  return { items: rows.map(attachImageProxyUrls), total, page, pageSize, totalPages };
}

export async function queryPublishedSoftware(filters: PublishedSoftwareFilters = {}): Promise<SoftwareListItem[]> {
  const { items } = await queryPublishedSoftwarePage({
    ...filters,
    limit: filters.limit ?? 500,
    page: filters.page ?? 1,
  });
  return items;
}

export async function querySoftwareDetail(slug: string): Promise<{
  item: Software;
  packages: SoftwarePackage[];
  aiSummaryHtml: string;
  readmeHtml: string;
} | null> {
  const [item] = await db()
    .select()
    .from(software)
    .where(and(eq(software.slug, slug), eq(software.published, true)));
  if (!item) return null;
  const { mirrorFolders: _managedFolders, baiduRejectedVersion: _baiduRejectedVersion, ...publicItem } = item;
  const packages = await db()
    .select()
    .from(softwarePackages)
    .where(eq(softwarePackages.softwareId, item.id))
    .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));
  return {
    item: attachImageProxyUrls(publicItem),
    packages: selectPreferredPackages(packages),
    aiSummaryHtml: item.aiSummary ? renderSafeMarkdownHtml(item.aiSummary, item.repositoryUrl) : "",
    readmeHtml: renderSafeMarkdownHtml(item.readme || item.description, item.repositoryUrl),
  };
}

export async function queryRelatedSoftware(item: Software, limit = 6): Promise<SoftwareListItem[]> {
  const tagSet = new Set(item.tags ?? []);
  const rows = await db()
    .select(softwareListFields)
    .from(software)
    .where(and(
      eq(software.published, true),
      ne(software.slug, item.slug),
      or(eq(software.category, item.category), tagSet.size ? arrayOverlaps(software.tags, [...tagSet]) : undefined),
    ))
    .orderBy(desc(hasMirror), desc(software.stars), asc(software.id))
    .limit(200);
  return rows
    .map((entry) => {
      const sharedTags = (entry.tags ?? []).filter((t) => tagSet.has(t)).length;
      const sameCategory = entry.category === item.category ? 2 : 0;
      const mirrorBoost = entry.hasMirror ? 1 : 0;
      return { entry, score: sharedTags * 3 + sameCategory + mirrorBoost };
    })
    .sort((a, b) => b.score - a.score || b.entry.stars - a.entry.stars)
    .slice(0, limit)
    .map((r) => attachImageProxyUrls(r.entry));
}
