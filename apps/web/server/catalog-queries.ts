import { and, arrayOverlaps, asc, desc, eq, getTableColumns, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { isChineseLocale, type SupportedLocale } from "@openpick/shared/i18n";
import {
  findCatalogCategoriesByQuery,
  findCatalogCategory,
  getCategoryRoleLabel,
  legacyTagCategories,
  type CatalogStats,
  type CollectionDetail,
  type CollectionKind,
  type CollectionSummary,
  type CollectionTranslations,
  type CompareSoftwareEntry,
  type Software,
  type SoftwareListItem,
  type SoftwarePackage,
  type SoftwareTranslations,
} from "@openpick/shared/software";
import {
  CANONICAL_TAGS,
  findCanonicalTagsByQuery,
  formatPlatformText,
  resolveTagFilter,
} from "@openpick/shared/taxonomy-i18n";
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

export function getCatalogMetaGen(): number {
  return metaCacheGen;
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
  for (const p of CANONICAL_TAGS) if (!counts.has(p)) counts.set(p, 0);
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
  locale?: SupportedLocale;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

function clipConciseDescription(raw: string, maxLen = 180): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastStop = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf(", "), slice.lastIndexOf(" "));
  const cut = lastStop >= maxLen * 0.55 ? slice.slice(0, lastStop).trimEnd() : slice.trimEnd();
  return /[.!?]$/.test(cut) ? cut : `${cut}…`;
}

const NON_ZH_SUMMARY_FALLBACK: Record<Exclude<SupportedLocale, "zh">, (role: string, plat: string) => string> = {
  en: (role, plat) => (plat ? `Open-source ${role} for ${plat}.` : `Open-source ${role} project on GitHub.`),
  ja: (role, plat) => (plat ? `${plat} 向けのオープンソース ${role}。` : `GitHub で公開されているオープンソース ${role}。`),
  ko: (role, plat) => (plat ? `${plat}용 오픈소스 ${role}.` : `GitHub에서 제공되는 오픈소스 ${role}.`),
  es: (role, plat) => (plat ? `${role} de código abierto para ${plat}.` : `${role} de código abierto en GitHub.`),
  de: (role, plat) => (plat ? `Open-Source-${role} für ${plat}.` : `Open-Source-${role}-Projekt auf GitHub.`),
};

export function localizedSummaryProjection(locale: SupportedLocale) {
  return {
    localizedSummary: sql<string | null>`${software.translations}->${locale}->>'summary'`,
    enSummary:
      locale === "zh"
        ? sql<string | null>`NULL`
        : sql<string | null>`${software.translations}->'en'->>'summary'`,
  };
}

export function resolveLocalizedSummary(
  row: {
    summary: string;
    description?: string;
    category: string;
    platform: string;
    translations?: SoftwareTranslations;
    localizedSummary?: string | null;
    enSummary?: string | null;
  },
  locale: SupportedLocale,
): string {
  const translated = row.localizedSummary?.trim() || row.translations?.[locale]?.summary?.trim();
  if (translated) return translated;
  if (locale === "zh") return row.summary;
  const enFallback = row.enSummary?.trim() || row.translations?.en?.summary?.trim();
  if (enFallback) return enFallback;
  const rawDesc = row.description?.trim() ?? "";
  if (rawDesc && !CJK_CHAR_RE.test(rawDesc)) {
    return clipConciseDescription(rawDesc, 180);
  }
  const rawSummary = row.summary?.trim() ?? "";
  if (rawSummary && !CJK_CHAR_RE.test(rawSummary)) {
    return rawSummary;
  }
  const role = getCategoryRoleLabel(row.category, locale);
  const plat = formatPlatformText(row.platform, locale);
  return NON_ZH_SUMMARY_FALLBACK[locale](role, plat);
}

function localizeListRow<
  T extends Omit<SoftwareListItem, "shortRole" | "displayName" | "hasMirror" | "hasBaidu" | "hasXunlei"> & {
    displayName?: string | null;
    description?: string | null;
    localizedSummary?: string | null;
    enSummary?: string | null;
    localizedShortRole?: string | null;
    hasMirror: boolean;
    hasBaidu: boolean;
    hasXunlei: boolean;
  },
>(row: T, locale: SupportedLocale): SoftwareListItem {
  const showMirrors = isChineseLocale(locale);
  const { description, localizedSummary, enSummary, localizedShortRole, displayName, ...rest } = row;
  const shortRole = localizedShortRole?.trim();
  const displayNameTrimmed = displayName?.trim() || undefined;
  return attachImageProxyUrls({
    ...rest,
    name: displayNameTrimmed || row.name,
    ...(displayNameTrimmed ? { displayName: displayNameTrimmed } : {}),
    ...(shortRole ? { shortRole } : {}),
    summary: resolveLocalizedSummary(
      {
        summary: row.summary,
        description: description ?? undefined,
        category: row.category,
        platform: row.platform,
        localizedSummary,
        enSummary,
      },
      locale,
    ),
    hasMirror: showMirrors ? row.hasMirror : false,
    hasBaidu: showMirrors ? row.hasBaidu : false,
    hasXunlei: showMirrors ? row.hasXunlei : false,
  }) as SoftwareListItem;
}

function stripPackageMirrors(pkg: SoftwarePackage, showMirrors: boolean): SoftwarePackage {
  if (showMirrors) return pkg;
  return { ...pkg, baiduUrl: "", xunleiUrl: "" };
}

function localizeCollectionRow(
  col: { title: string; subtitle: string; description: string; replacesName: string; translations?: CollectionTranslations },
  locale: SupportedLocale,
) {
  const t = col.translations?.[locale];
  const en = locale !== "zh" ? col.translations?.en : undefined;
  return {
    title: t?.title?.trim() || en?.title?.trim() || col.title,
    subtitle: t?.subtitle?.trim() || en?.subtitle?.trim() || col.subtitle,
    description: t?.description?.trim() || en?.description?.trim() || col.description,
    replacesName: t?.replacesName?.trim() || en?.replacesName?.trim() || col.replacesName,
  };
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

function softwareListFieldsFor(locale: SupportedLocale) {
  return {
    slug: software.slug,
    name: software.name,
    displayName: software.displayName,
    summary: software.summary,
    description: software.description,
    ...localizedSummaryProjection(locale),
    localizedShortRole: sql<string | null>`${software.translations}->${locale}->>'shortRole'`,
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
}

function buildCatalogConditions(filters: PublishedSoftwareFilters, useTrgm: boolean) {
  const { q = "", category = "", tag = "", platform = "", mirror = "", locale = "zh" } = filters;
  const resolvedTag = resolveTagFilter(tag);
  const conditions = [eq(software.published, true)];
  const trimmedQ = q.trim();
  if (trimmedQ) {
    const pattern = `%${escapeLike(trimmedQ)}%`;
    const matchedTags = findCanonicalTagsByQuery(trimmedQ);
    const matchedCategories = findCatalogCategoriesByQuery(trimmedQ);
    const ilikeClauses = [
      ilike(software.name, pattern),
      ilike(software.displayName, pattern),
      ilike(software.slug, pattern),
      ilike(software.summary, pattern),
      ilike(software.description, pattern),
      sql`coalesce(${software.translations}::text, '') ILIKE ${pattern}`,
      sql`"wikiScenario" ILIKE ${pattern}`,
      ilike(software.category, pattern),
      ilike(software.platform, pattern),
      ilike(software.repositoryUrl, pattern),
      sql`array_to_string(${software.tags}, ' ') ILIKE ${pattern}`,
    ];
    if (matchedTags.length > 0) {
      ilikeClauses.push(
        sql`${software.tags} && ARRAY[${sql.join(matchedTags.map((t) => sql`${t}`), sql`, `)}]::text[]`,
      );
    }
    if (matchedCategories.length > 0) {
      ilikeClauses.push(inArray(software.category, matchedCategories));
    }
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
  if (resolvedTag) conditions.push(sql`${software.tags} @> ARRAY[${resolvedTag}]::text[]`);
  if (platform) conditions.push(ilike(software.platform, `%${escapeLike(platform)}%`));
  if (isChineseLocale(locale)) {
    if (mirror === "baidu") conditions.push(sql`${software.baiduUrl} <> ''`);
    if (mirror === "xunlei") conditions.push(sql`${software.xunleiUrl} <> ''`);
    if (mirror === "any") conditions.push(hasMirror);
  }
  return conditions;
}

function buildCatalogOrder(
  sort: PublishedSoftwareFilters["sort"] = "default",
  q = "",
  useTrgm = false,
  locale: SupportedLocale = "zh",
) {
  const trimmedQ = q.trim();
  const showMirrors = isChineseLocale(locale);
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
    const matchedTags = findCanonicalTagsByQuery(trimmedQ);
    const matchedCategories = findCatalogCategoriesByQuery(trimmedQ);
    const taxonomyTierClause =
      matchedTags.length > 0 && matchedCategories.length > 0
        ? sql`OR ${software.tags} && ARRAY[${sql.join(matchedTags.map((t) => sql`${t}`), sql`, `)}]::text[] OR ${inArray(software.category, matchedCategories)}`
        : matchedTags.length > 0
          ? sql`OR ${software.tags} && ARRAY[${sql.join(matchedTags.map((t) => sql`${t}`), sql`, `)}]::text[]`
          : matchedCategories.length > 0
            ? sql`OR ${inArray(software.category, matchedCategories)}`
            : sql``;
    const matchTier = sql<number>`CASE
      WHEN lower(${software.name}) = ${exactLower} OR lower(${software.displayName}) = ${exactLower} OR lower(${software.slug}) = ${exactLower} THEN 4
      WHEN ${software.name} ILIKE ${prefixPattern} OR ${software.displayName} ILIKE ${prefixPattern} OR ${software.slug} ILIKE ${prefixPattern} THEN 3
      WHEN ${software.name} ILIKE ${containsPattern} OR ${software.displayName} ILIKE ${containsPattern} OR ${software.slug} ILIKE ${containsPattern} OR ${software.repositoryUrl} ILIKE ${containsPattern} THEN 2
      WHEN ${software.summary} ILIKE ${containsPattern} OR ${software.description} ILIKE ${containsPattern} OR array_to_string(${software.tags}, ' ') ILIKE ${containsPattern} ${taxonomyTierClause} THEN 1
      ELSE 0
    END`;
    if (useTrgm && trimmedQ.length >= 2) {
      const trgmScore = sql<number>`greatest(word_similarity(${trimmedQ}, ${software.name}), similarity(${software.slug}, ${exactLower}), word_similarity(${trimmedQ}, ${software.summary}))`;
      return showMirrors
        ? [desc(matchTier), desc(trgmScore), desc(hasMirror), desc(software.stars), asc(software.id)]
        : [desc(matchTier), desc(trgmScore), desc(software.stars), asc(software.id)];
    }
    return showMirrors
      ? [desc(matchTier), desc(hasMirror), desc(software.stars), asc(software.id)]
      : [desc(matchTier), desc(software.stars), asc(software.id)];
  }

  // 中文默认优先展示带国内网盘镜像的高星软件，非中文按 GitHub Star 与点击热度排序
  return showMirrors
    ? [desc(hasMirror), desc(software.stars), desc(software.clickCount), asc(software.id)]
    : [desc(software.stars), desc(software.clickCount), asc(software.id)];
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
  const locale = filters.locale ?? "zh";
  const category = !filters.category ? catalogSearchAliases.get(filters.q?.trim() ?? "") : undefined;
  if (category) filters = { ...filters, category, q: "" };
  if (filters.category) {
    const legacy = resolveLegacyCatalogFilter(filters.category, await queryCategoryCounts());
    filters = { ...filters, ...legacy, tag: filters.tag || legacy.tag };
  }
  const useTrgm = filters.q?.trim() ? await hasPgTrgmExtension() : false;
  const conditions = buildCatalogConditions({ ...filters, locale }, useTrgm);
  const orderBy = buildCatalogOrder(filters.sort, filters.q, useTrgm, locale);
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
    .select(softwareListFieldsFor(locale))
    .from(software)
    .where(and(...conditions))
    .orderBy(...orderBy)
    .limit(pageSize)
    .offset(offset);

  return { items: rows.map((row) => localizeListRow(row, locale)), total, page, pageSize, totalPages };
}

export async function queryPublishedSoftware(filters: PublishedSoftwareFilters = {}): Promise<SoftwareListItem[]> {
  const { items } = await queryPublishedSoftwarePage({
    ...filters,
    limit: filters.limit ?? 500,
    page: filters.page ?? 1,
  });
  return items;
}

export async function queryPublishedSoftwareItem(slug: string, locale: SupportedLocale) {
  const [item] = await db()
    .select()
    .from(software)
    .where(and(eq(software.slug, slug), eq(software.published, true)));
  if (!item) return null;
  const showMirrors = isChineseLocale(locale);
  const { mirrorFolders: _managedFolders, baiduRejectedVersion: _baiduRejectedVersion, ...publicItem } = item;
  const localizedAiSummary =
    item.translations?.[locale]?.aiSummary?.trim() || (locale === "zh" ? item.aiSummary : "");
  const localizedReleaseNotesSummary =
    item.translations?.[locale]?.releaseNotesSummary?.trim() ||
    (locale === "zh" ? item.releaseNotesSummary : "");
  const shortRole = item.translations?.[locale]?.shortRole?.trim();
  const displayName = item.displayName?.trim();

  return attachImageProxyUrls({
    ...publicItem,
    name: displayName || publicItem.name,
    ...(displayName ? { displayName } : {}),
    ...(shortRole ? { shortRole } : {}),
    summary: resolveLocalizedSummary(publicItem, locale),
    aiSummary: localizedAiSummary,
    releaseNotesSummary: localizedReleaseNotesSummary,
    hasLocalizedSummary: Boolean(localizedAiSummary),
    ...(showMirrors ? {} : { baiduUrl: "", xunleiUrl: "", mirrorVersions: {} }),
  });
}

export async function querySoftwareDetail(
  slug: string,
  locale: SupportedLocale = "zh",
): Promise<{
  item: Software;
  packages: SoftwarePackage[];
  aiSummaryHtml: string;
  readmeHtml: string;
  releaseNotesSummaryHtml: string;
  releaseNotesHtml: string;
} | null> {
  const item = await queryPublishedSoftwareItem(slug, locale);
  if (!item) return null;
  const showMirrors = isChineseLocale(locale);
  const packages = await db()
    .select()
    .from(softwarePackages)
    .where(eq(softwarePackages.softwareId, item.id))
    .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));

  return {
    item,
    packages: selectPreferredPackages(packages).map((pkg) => stripPackageMirrors(pkg, showMirrors)),
    aiSummaryHtml: item.aiSummary ? renderSafeMarkdownHtml(item.aiSummary, item.repositoryUrl) : "",
    readmeHtml: renderSafeMarkdownHtml(item.readme || item.description, item.repositoryUrl),
    releaseNotesSummaryHtml: item.releaseNotesSummary
      ? renderSafeMarkdownHtml(item.releaseNotesSummary, item.repositoryUrl)
      : "",
    releaseNotesHtml: item.releaseNotes ? renderSafeMarkdownHtml(item.releaseNotes, item.repositoryUrl) : "",
  };
}

export async function queryRelatedSoftware(
  item: Software,
  limit = 6,
  locale: SupportedLocale = "zh",
): Promise<SoftwareListItem[]> {
  const tagSet = new Set(item.tags ?? []);
  const showMirrors = isChineseLocale(locale);
  const rows = await db()
    .select(softwareListFieldsFor(locale))
    .from(software)
    .where(and(
      eq(software.published, true),
      ne(software.slug, item.slug),
      or(eq(software.category, item.category), tagSet.size ? arrayOverlaps(software.tags, [...tagSet]) : undefined),
    ))
    .orderBy(...(showMirrors ? [desc(hasMirror), desc(software.stars), asc(software.id)] : [desc(software.stars), asc(software.id)]))
    .limit(200);
  return rows
    .map((entry) => {
      const sharedTags = (entry.tags ?? []).filter((t) => tagSet.has(t)).length;
      const sameCategory = entry.category === item.category ? 2 : 0;
      const mirrorBoost = showMirrors && entry.hasMirror ? 1 : 0;
      return { entry, score: sharedTags * 3 + sameCategory + mirrorBoost };
    })
    .sort((a, b) => b.score - a.score || b.entry.stars - a.entry.stars)
    .slice(0, limit)
    .map((r) => localizeListRow(r.entry, locale));
}

const {
  mirrorFolders: _mf,
  baiduRejectedVersion: _brv,
  readme: _readme,
  releaseNotes: _rn,
  ...compareColumns
} = getTableColumns(software);

export async function queryCompareSoftware(
  slugs: readonly string[],
  locale: SupportedLocale = "zh",
): Promise<CompareSoftwareEntry[]> {
  const uniqueSlugs = Array.from(new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean))).slice(0, 4);
  if (!uniqueSlugs.length) return [];
  const showMirrors = isChineseLocale(locale);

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
    const displayName = row.displayName?.trim();
    const shortRole = row.translations?.[locale]?.shortRole?.trim();
    bySlug.set(row.slug, {
      item: attachImageProxyUrls({
        ...row,
        name: displayName || row.name,
        ...(displayName ? { displayName } : {}),
        ...(shortRole ? { shortRole } : {}),
        summary: resolveLocalizedSummary(row, locale),
        readme: "",
        releaseNotes: "",
        ...(showMirrors ? {} : { baiduUrl: "", xunleiUrl: "", mirrorVersions: {} }),
      }),
      packages: selectPreferredPackages(pkgMap.get(row.id) ?? []).map((pkg) => stripPackageMirrors(pkg, showMirrors)),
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

export async function queryCollections(
  options: { includeEmpty?: boolean; locale?: SupportedLocale } = {},
): Promise<CollectionSummary[]> {
  const locale = options.locale ?? "zh";
  const [colRows, allPublishedRows] = await Promise.all([
    db()
      .select()
      .from(collections)
      .where(eq(collections.published, true))
      .orderBy(asc(collections.sortOrder), asc(collections.id)),
    db()
      .select({
        slug: software.slug, category: software.category, tags: software.tags,
        name: software.name, displayName: software.displayName,
        repositoryUrl: software.repositoryUrl, avatarUrl: software.avatarUrl,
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
    const loc = localizeCollectionRow(col, locale);
    summaries.push({
      slug: col.slug,
      title: loc.title,
      subtitle: loc.subtitle,
      description: loc.description,
      kind: (col.kind === "alternative" ? "alternative" : "collection") as CollectionKind,
      replacesName: loc.replacesName,
      filterCategory: col.filterCategory,
      filterTags: col.filterTags ?? [],
      featuredSlugs: col.featuredSlugs ?? [],
      itemCount: matched.length,
      previewItems: matched.slice(0, 4).map((item) => ({
        slug: item.slug,
        name: item.displayName?.trim() || item.name,
        repositoryUrl: item.repositoryUrl,
        avatarUrl: item.avatarUrl,
      })),
      updatedAt: col.updatedAt,
    });
  }
  return summaries;
}

export async function queryCollectionDetail(
  slug: string,
  locale: SupportedLocale = "zh",
): Promise<CollectionDetail | null> {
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
        .select(softwareListFieldsFor(locale))
        .from(software)
        .where(and(eq(software.published, true), or(...memberConditions)!))
        .orderBy(...collectionOrder)
    : [];
  const matched = matchCollectionItems(col, new Map(candidateRows.map((row) => [row.slug, row]))).map((row) =>
    localizeListRow(row, locale),
  );
  if (matched.length === 0) return null;
  const loc = localizeCollectionRow(col, locale);
  return {
    slug: col.slug,
    title: loc.title,
    subtitle: loc.subtitle,
    description: loc.description,
    kind: (col.kind === "alternative" ? "alternative" : "collection") as CollectionKind,
    replacesName: loc.replacesName,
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
