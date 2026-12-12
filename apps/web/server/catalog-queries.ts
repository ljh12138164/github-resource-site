import { and, arrayOverlaps, asc, desc, eq, getTableColumns, ilike, inArray, ne, or, sql } from "drizzle-orm";
import {
  findCatalogCategory,
  legacyTagCategories,
  PRESET_TAGS,
  type CatalogStats,
  type CollectionDetail,
  type CollectionKind,
  type CollectionSummary,
  type CompareSoftwareEntry,
  type Software,
  type SoftwareListItem,
  type SoftwarePackage,
} from "@openpick/shared/software";
import { selectPreferredPackages } from "@openpick/shared/mirror-packages";
import {
  collections,
  db,
  software,
  softwareDailyClicks,
  softwarePackages,
  tagsTable,
} from "@openpick/server-core/db";
import { createImageProxyUrl } from "./image-proxy.ts";
import { renderSafeMarkdownHtml } from "./markdown.ts";
import { isManagedR2MediaUrl } from "./r2-media.ts";

let pgTrgmAvailablePromise: Promise<boolean> | null = null;

async function hasPgTrgmExtension(): Promise<boolean> {
  if (!pgTrgmAvailablePromise) {
    pgTrgmAvailablePromise = db()
      .execute(sql`SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'`)
      .then((rows) => Array.isArray(rows) && rows.length > 0)
      .catch(() => false);
  }
  return pgTrgmAvailablePromise;
}

export function resetPgTrgmCache(): void {
  pgTrgmAvailablePromise = null;
}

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
      xunleiUrl: software.xunleiUrl,
    })
    .from(software)
    .where(eq(software.published, true));

  let totalStars = 0;
  let mirrorCount = 0;
  const platCounts = new Map<string, number>(KNOWN_PLATFORMS.map((p) => [p, 0]));

  for (const row of rows) {
    totalStars += row.stars ?? 0;
    if (row.baiduUrl || row.xunleiUrl) mirrorCount++;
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
  sort?: "default" | "stars" | "updated" | "clicks" | "trending";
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

const hasMirror = sql<boolean>`(${software.xunleiUrl} <> '' OR ${software.baiduUrl} <> '')`;

const weeklyClicksExpr = sql<number>`coalesce((
  SELECT sum(${softwareDailyClicks.clicks})::int
  FROM ${softwareDailyClicks}
  WHERE ${softwareDailyClicks.softwareId} = ${software.id}
    AND ${softwareDailyClicks.clickDate} >= CURRENT_DATE - interval '6 days'
), 0)`;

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
  weeklyClicks: weeklyClicksExpr,
  hasXunlei: sql<boolean>`(${software.xunleiUrl} <> '')`,
  hasBaidu: sql<boolean>`(${software.baiduUrl} <> '')`,
  hasMirror,
};

function buildCatalogConditions(filters: PublishedSoftwareFilters, useTrgm: boolean) {
  const { q = "", category = "", tag = "", platform = "", mirror = "" } = filters;
  const conditions = [eq(software.published, true)];
  const trimmedQ = q.trim();
  if (trimmedQ) {
    const pattern = `%${escapeLike(trimmedQ)}%`;
    const ilikeClauses = [
      ilike(software.name, pattern),
      ilike(software.slug, pattern),
      ilike(software.summary, pattern),
      sql`"wikiScenario" ILIKE ${pattern}`,
      ilike(software.category, pattern),
      ilike(software.platform, pattern),
      ilike(software.repositoryUrl, pattern),
      sql`array_to_string(${software.tags}, ' ') ILIKE ${pattern}`,
    ];
    if (useTrgm && trimmedQ.length >= 2) {
      ilikeClauses.push(
        sql`word_similarity(${trimmedQ}, ${software.name}) >= 0.35`,
        sql`similarity(${software.slug}, ${trimmedQ.toLowerCase()}) >= 0.3`,
        sql`word_similarity(${trimmedQ}, ${software.summary}) >= 0.38`,
      );
    }
    conditions.push(or(...ilikeClauses)!);
  }
  if (category) conditions.push(eq(software.category, category));
  if (tag) conditions.push(sql`${software.tags} @> ARRAY[${tag}]::text[]`);
  if (platform) conditions.push(ilike(software.platform, `%${escapeLike(platform)}%`));
  if (mirror === "baidu") conditions.push(sql`${software.baiduUrl} <> ''`);
  if (mirror === "xunlei") conditions.push(sql`${software.xunleiUrl} <> ''`);
  if (mirror === "any") conditions.push(hasMirror);
  return conditions;
}

function buildCatalogOrder(
  sort: PublishedSoftwareFilters["sort"] = "default",
  q = "",
  useTrgm = false,
) {
  const trimmedQ = q.trim();
  if (sort === "trending") {
    return [desc(weeklyClicksExpr), desc(software.clickCount), desc(software.stars), asc(software.id)];
  }
  if (sort === "stars") {
    return [desc(software.stars), desc(software.clickCount), asc(software.id)];
  }
  if (sort === "clicks") {
    return [desc(software.clickCount), desc(software.stars), asc(software.id)];
  }
  if (sort === "updated") {
    return [desc(sql`coalesce(${software.pushedAt}, ${software.updatedAt})`), asc(software.id)];
  }

  if (trimmedQ) {
    const exactLower = trimmedQ.toLowerCase();
    const prefixPattern = `${escapeLike(trimmedQ)}%`;
    const containsPattern = `%${escapeLike(trimmedQ)}%`;
    const matchTier = sql<number>`CASE
      WHEN lower(${software.name}) = ${exactLower} OR lower(${software.slug}) = ${exactLower} THEN 4
      WHEN ${software.name} ILIKE ${prefixPattern} OR ${software.slug} ILIKE ${prefixPattern} THEN 3
      WHEN ${software.name} ILIKE ${containsPattern} OR ${software.slug} ILIKE ${containsPattern} OR ${software.repositoryUrl} ILIKE ${containsPattern} THEN 2
      WHEN ${software.summary} ILIKE ${containsPattern} OR array_to_string(${software.tags}, ' ') ILIKE ${containsPattern} THEN 1
      ELSE 0
    END`;
    if (useTrgm && trimmedQ.length >= 2) {
      const trgmScore = sql<number>`greatest(word_similarity(${trimmedQ}, ${software.name}), similarity(${software.slug}, ${exactLower}), word_similarity(${trimmedQ}, ${software.summary}))`;
      return [desc(matchTier), desc(trgmScore), desc(hasMirror), desc(software.stars), asc(software.id)];
    }
    return [desc(matchTier), desc(hasMirror), desc(software.stars), asc(software.id)];
  }

  // 综合推荐默认优先展示带国内网盘镜像的高星软件，提升访客首次访问转化
  return [desc(hasMirror), desc(software.stars), desc(software.clickCount), asc(software.id)];
}

const catalogSearchAliases = new Map([
  ["局域网互传", "文件传输"],
  ["局域网传文件", "文件传输"],
  ["本地优先笔记", "笔记与知识库"],
]);

export function resolveLegacyCatalogFilter(
  category: string,
  categories: readonly { name: string }[],
  tags?: readonly { name: string }[],
): { category?: string; tag?: string } {
  if (!category || categories.some(({ name }) => name === category)) return {};
  const trimmed = category.trim();
  const canonical = findCatalogCategory(trimmed);
  if (canonical && canonical !== category && categories.some(({ name }) => name === canonical)) {
    return { category: canonical };
  }
  if (legacyTagCategories.has(trimmed)) {
    if (!tags || tags.some(({ name }) => name === trimmed)) {
      return { category: "", tag: trimmed };
    }
    return { category: "" };
  }
  return {};
}

export async function queryPublishedSoftwarePage(
  filters: PublishedSoftwareFilters = {},
): Promise<PublishedSoftwarePage> {
  const category = !filters.category ? catalogSearchAliases.get(filters.q?.trim() ?? "") : undefined;
  if (category) filters = { ...filters, category, q: "" };
  if (filters.category) {
    const legacy = resolveLegacyCatalogFilter(filters.category, await queryCategoryCounts());
    filters = { ...filters, ...legacy, tag: filters.tag || legacy.tag };
  }
  const useTrgm = filters.q?.trim() ? await hasPgTrgmExtension() : false;
  const conditions = buildCatalogConditions(filters, useTrgm);
  const orderBy = buildCatalogOrder(filters.sort, filters.q, useTrgm);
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
  releaseNotesSummaryHtml: string;
  releaseNotesHtml: string;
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
    releaseNotesSummaryHtml: item.releaseNotesSummary
      ? renderSafeMarkdownHtml(item.releaseNotesSummary, item.repositoryUrl)
      : "",
    releaseNotesHtml: item.releaseNotes ? renderSafeMarkdownHtml(item.releaseNotes, item.repositoryUrl) : "",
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

const {
  mirrorFolders: _mf,
  baiduRejectedVersion: _brv,
  readme: _readme,
  releaseNotes: _rn,
  ...compareColumns
} = getTableColumns(software);

export async function queryCompareSoftware(slugs: readonly string[]): Promise<CompareSoftwareEntry[]> {
  const uniqueSlugs = Array.from(new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean))).slice(0, 4);
  if (!uniqueSlugs.length) return [];

  const rows = await db()
    .select({
      row: compareColumns,
      weeklyClicks: weeklyClicksExpr,
    })
    .from(software)
    .where(and(eq(software.published, true), inArray(software.slug, uniqueSlugs)));

  if (!rows.length) return [];
  const ids = rows.map((r) => r.row.id);
  const allPackages = await db()
    .select()
    .from(softwarePackages)
    .where(inArray(softwarePackages.softwareId, ids))
    .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));

  const pkgMap = new Map<number, SoftwarePackage[]>();
  for (const pkg of allPackages) {
    const list = pkgMap.get(pkg.softwareId) ?? [];
    list.push(pkg);
    pkgMap.set(pkg.softwareId, list);
  }

  const bySlug = new Map<string, CompareSoftwareEntry>();
  for (const { row, weeklyClicks } of rows) {
    bySlug.set(row.slug, {
      item: attachImageProxyUrls({ ...row, readme: "", releaseNotes: "" }),
      packages: selectPreferredPackages(pkgMap.get(row.id) ?? []),
      weeklyClicks,
    });
  }

  return uniqueSlugs.map((slug) => bySlug.get(slug)).filter((entry): entry is CompareSoftwareEntry => Boolean(entry));
}

export function matchCollectionItems<T extends Pick<SoftwareListItem, "slug" | "category" | "tags">>(
  col: Pick<typeof collections.$inferSelect, "featuredSlugs" | "filterCategory" | "filterTags">,
  bySlug: ReadonlyMap<string, T>,
): T[] {
  const picked: T[] = [];
  const seen = new Set<string>();

  for (const slug of col.featuredSlugs ?? []) {
    const found = bySlug.get(slug);
    if (found && !seen.has(found.slug)) {
      picked.push(found);
      seen.add(found.slug);
    }
  }

  const filterCat = (col.filterCategory ?? "").trim();
  const filterTags = (col.filterTags ?? []).map((t) => t.trim()).filter(Boolean);
  if (filterCat || filterTags.length > 0) {
    const tagSet = new Set(filterTags);
    for (const item of bySlug.values()) {
      if (seen.has(item.slug)) continue;
      const catMatch = filterCat ? item.category === filterCat : false;
      const tagMatch = filterTags.length > 0 ? (item.tags ?? []).some((t) => tagSet.has(t)) : false;
      if (catMatch || tagMatch) {
        picked.push(item);
        seen.add(item.slug);
      }
      if (picked.length >= 48) break;
    }
  }

  return picked;
}

export const collectionOrder = [desc(hasMirror), desc(software.stars), desc(software.clickCount), asc(software.id)];

export async function queryCollections(options: { includeEmpty?: boolean } = {}): Promise<CollectionSummary[]> {
  const [colRows, allPublishedRows] = await Promise.all([
    db()
      .select()
      .from(collections)
      .where(eq(collections.published, true))
      .orderBy(asc(collections.sortOrder), asc(collections.id)),
    db()
      .select({
        slug: software.slug, category: software.category, tags: software.tags,
        name: software.name, repositoryUrl: software.repositoryUrl, avatarUrl: software.avatarUrl,
      })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(...collectionOrder),
  ]);
  const allPublished = new Map(allPublishedRows.map((row) => [row.slug, row]));

  const summaries: CollectionSummary[] = [];
  for (const col of colRows) {
    const matched = matchCollectionItems(col, allPublished);
    if (!options.includeEmpty && matched.length === 0) continue;
    summaries.push({
      slug: col.slug,
      title: col.title,
      subtitle: col.subtitle,
      description: col.description,
      kind: (col.kind === "alternative" ? "alternative" : "collection") as CollectionKind,
      replacesName: col.replacesName,
      filterCategory: col.filterCategory,
      filterTags: col.filterTags ?? [],
      featuredSlugs: col.featuredSlugs ?? [],
      itemCount: matched.length,
      previewItems: matched.slice(0, 4).map((item) => ({
        slug: item.slug,
        name: item.name,
        repositoryUrl: item.repositoryUrl,
        avatarUrl: item.avatarUrl,
      })),
      updatedAt: col.updatedAt,
    });
  }
  return summaries;
}

export async function queryCollectionDetail(slug: string): Promise<CollectionDetail | null> {
  const [col] = await db()
    .select()
    .from(collections)
    .where(and(eq(collections.slug, slug), eq(collections.published, true)))
    .limit(1);
  if (!col) return null;

  const memberConditions = [];
  if (col.featuredSlugs?.length) {
    memberConditions.push(inArray(software.slug, col.featuredSlugs));
  }
  if (col.filterCategory?.trim()) {
    memberConditions.push(eq(software.category, col.filterCategory.trim()));
  }
  const cleanTags = (col.filterTags ?? []).map((t) => t.trim()).filter(Boolean);
  if (cleanTags.length > 0) {
    memberConditions.push(
      sql`${software.tags} && ARRAY[${sql.join(cleanTags.map((t) => sql`${t}`), sql`, `)}]::text[]`,
    );
  }

  const candidateRows = memberConditions.length
    ? await db()
        .select(softwareListFields)
        .from(software)
        .where(and(eq(software.published, true), or(...memberConditions)!))
        .orderBy(...collectionOrder)
    : [];
  const matched = matchCollectionItems(col, new Map(candidateRows.map((row) => [row.slug, row]))).map(attachImageProxyUrls);
  if (matched.length === 0) return null;
  return {
    slug: col.slug,
    title: col.title,
    subtitle: col.subtitle,
    description: col.description,
    kind: (col.kind === "alternative" ? "alternative" : "collection") as CollectionKind,
    replacesName: col.replacesName,
    filterCategory: col.filterCategory,
    filterTags: col.filterTags ?? [],
    featuredSlugs: col.featuredSlugs ?? [],
    itemCount: matched.length,
    previewItems: matched.slice(0, 4).map((item) => ({
      slug: item.slug,
      name: item.name,
      repositoryUrl: item.repositoryUrl,
      avatarUrl: item.avatarUrl,
      avatarProxyUrl: item.avatarProxyUrl,
    })),
    updatedAt: col.updatedAt,
    items: matched,
  };
}

export async function recordDailySoftwareClick(softwareId: number): Promise<void> {
  await db()
    .insert(softwareDailyClicks)
    .values({
      softwareId,
      clickDate: sql`CURRENT_DATE`,
      clicks: 1,
    })
    .onConflictDoUpdate({
      target: [softwareDailyClicks.softwareId, softwareDailyClicks.clickDate],
      set: {
        clicks: sql`${softwareDailyClicks.clicks} + 1`,
      },
    });
}
