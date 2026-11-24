import { and, asc, desc, eq, ilike, ne, or, sql } from "drizzle-orm";
import {
  PRESET_TAGS,
  type CatalogStats,
  type Software,
  type SoftwareListItem,
  type SoftwarePackage,
} from "@openpick/shared/software";
import { selectPreferredPackages } from "@openpick/shared/mirror-packages";
import { db, software, softwarePackages, tagsTable } from "@openpick/server-core/db";
import { renderSafeMarkdownHtml } from "./markdown.ts";

export function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export async function queryCategoryCounts(): Promise<Array<{ name: string; count: number }>> {
  return db()
    .select({ name: software.category, count: sql<number>`count(*)::int` })
    .from(software)
    .where(eq(software.published, true))
    .groupBy(software.category)
    .orderBy(asc(software.category));
}

export async function queryTagCounts(): Promise<Array<{ name: string; count: number }>> {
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
}

const KNOWN_PLATFORMS = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;

export async function queryCatalogStats(): Promise<CatalogStats> {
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
}

export interface PublishedSoftwareFilters {
  q?: string;
  category?: string;
  tag?: string;
  platform?: string;
  mirror?: string;
  sort?: "default" | "stars" | "updated" | "clicks";
}

const hasMirror = sql<boolean>`(${software.pan123Url} <> '' OR ${software.baiduUrl} <> '' OR ${software.xunleiUrl} <> '')`;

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
  clickCount: software.clickCount,
  hasPan123: sql<boolean>`(${software.pan123Url} <> '')`,
  hasBaidu: sql<boolean>`(${software.baiduUrl} <> '')`,
  hasMirror,
};

export async function queryPublishedSoftware(filters: PublishedSoftwareFilters = {}): Promise<SoftwareListItem[]> {
  const { q = "", category = "", tag = "", platform = "", mirror = "", sort = "default" } = filters;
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

  const orderBy =
    sort === "stars"
      ? [desc(software.stars), desc(software.clickCount), asc(software.id)]
      : sort === "clicks"
        ? [desc(software.clickCount), desc(software.stars), asc(software.id)]
        : sort === "updated"
          ? [desc(sql`coalesce(${software.pushedAt}, ${software.updatedAt})`), asc(software.id)]
          : [desc(software.stars), desc(software.clickCount), asc(software.id)];

  return db()
    .select(softwareListFields)
    .from(software)
    .where(and(...conditions))
    .orderBy(...orderBy)
    .limit(100);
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
  const packages = await db()
    .select()
    .from(softwarePackages)
    .where(eq(softwarePackages.softwareId, item.id))
    .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));
  return {
    item,
    packages: selectPreferredPackages(packages),
    aiSummaryHtml: item.aiSummary ? renderSafeMarkdownHtml(item.aiSummary, item.repositoryUrl) : "",
    readmeHtml: renderSafeMarkdownHtml(item.readme || item.description, item.repositoryUrl),
  };
}

export async function queryRelatedSoftware(item: Software, limit = 3): Promise<SoftwareListItem[]> {
  const rows = await db()
    .select(softwareListFields)
    .from(software)
    .where(and(eq(software.published, true), ne(software.slug, item.slug)))
    .orderBy(desc(software.stars), asc(software.id))
    .limit(100);
  const sameCat = rows.filter((entry) => entry.category === item.category);
  const others = rows.filter((entry) => entry.category !== item.category);
  return [...sameCat, ...others].slice(0, limit);
}
