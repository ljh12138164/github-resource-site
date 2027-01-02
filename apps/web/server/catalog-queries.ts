import { sharedTask } from "./alternative-tasks.ts";
import { and, asc, desc, eq, getTableColumns, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { SupportedLocale } from "@openpick/shared/i18n";
import {
  findCatalogCategoriesByQuery,
  findCatalogCategory,
  legacyTagCategories,
  OS_FILTER_TO_DB_NAME,
  type AdvancedCatalogFilters,
  type CatalogStats,
  type CollectionDetail,
  type CollectionKind,
  type CollectionSummary,
  type CollectionTranslations,
  type CompareSoftwareEntry,
  type InstallChannel,
  type InstallManager,
  type PackageFact,
  type Software,
  type SoftwareListItem,
  type SoftwarePackage,
} from "@openpick/shared/software";
import {
  CANONICAL_TAGS,
  findCanonicalTagsByQuery,
  resolveTagFilter,
} from "@openpick/shared/taxonomy-i18n";
import {
  isValidSha256,
  normalizePackageFormat,
  selectPreferredPackages,
  verifyReleasePackageEvidence,
} from "@openpick/shared/release-packages";
import { resolveLocalizedSummary, STALE_CHECK_MS } from "@openpick/shared/selection";
import {
  collections,
  db,
  githubRepositories,
  software,
  softwareDailyClicks,
  softwareInstallChannels,
  softwarePackages,
  softwareReviews,
  tagsTable,
} from "@openpick/server-core/db";
import {
  buildInstallPackScript,
  channelMatchesGroup,
  type PackManagerGroup,
  type VerifiedPackEntry,
} from "@openpick/server-core/install-channels";
import { buildCompareHref, curatedComparisons } from "../src/lib/compare-url.ts";
import { createImageProxyUrl } from "./image-proxy.ts";
import { renderSafeMarkdownHtml } from "./markdown.ts";
import { isPackagesManifestComplete } from "@openpick/shared/selection";
import { isManagedR2MediaUrl } from "./r2-media.ts";

export { resolveLocalizedSummary };

let pgTrgmAvailablePromise: Promise<boolean> | null = null;

async function hasPgTrgmExtension(): Promise<boolean> {
  if (!pgTrgmAvailablePromise) {
    pgTrgmAvailablePromise = db()
      .execute(sql`SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'`)
      .then((rows) => Array.isArray(rows) && rows.length > 0)
      .catch(() => {
        pgTrgmAvailablePromise = null;
        return false;
      });
  }
  return pgTrgmAvailablePromise;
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

const CATALOG_PAGE_SIZE = 48;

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

function escapeLike(value: string): string {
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
    })
    .from(software)
    .where(eq(software.published, true));

  let totalStars = 0;
  const platCounts = new Map<string, number>(KNOWN_PLATFORMS.map((p) => [p, 0]));

  for (const row of rows) {
    totalStars += row.stars ?? 0;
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
    platforms: KNOWN_PLATFORMS.map((name) => ({ name, count: platCounts.get(name) ?? 0 })).filter((p) => p.count > 0),
  };
});

export interface PublishedSoftwareFilters extends AdvancedCatalogFilters {
  q?: string;
  category?: string;
  tag?: string;
  platform?: string;
  sort?: "default" | "stars" | "updated" | "clicks" | "trending";
  page?: number;
  limit?: number;
  locale?: SupportedLocale;
  asOf?: string;
}

export function localizedSummaryProjection(locale: SupportedLocale) {
  return {
    localizedSummary: sql<string | null>`${software.translations}->${locale}->>'summary'`,
    enSummary:
      locale === "zh"
        ? sql<string | null>`NULL`
        : sql<string | null>`${software.translations}->'en'->>'summary'`,
  };
}

function localizeListRow<
  T extends Omit<SoftwareListItem, "shortRole" | "displayName"> & {
    displayName?: string | null;
    description?: string | null;
    localizedSummary?: string | null;
    enSummary?: string | null;
    localizedShortRole?: string | null;
  },
>(row: T, locale: SupportedLocale): SoftwareListItem {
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
  }) as SoftwareListItem;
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
  asOf?: string;
}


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
    githubArchived: software.githubArchived,
    repoCheckedAt: software.repoCheckedAt,
    releaseTag: software.releaseTag,
    releasePublishedAt: software.releasePublishedAt,
    releaseCheckedAt: software.releaseCheckedAt,
    supportedOs: software.supportedOs,
    uiModes: software.uiModes,
    uiSource: software.uiSource,
    contentModifiedAt: software.contentModifiedAt,
  };
}

function buildCatalogConditions(filters: PublishedSoftwareFilters, useTrgm: boolean, asOfIso: string) {
  const { q = "", category = "", tag = "", platform = "" } = filters;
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

  if (filters.platforms?.length) {
    const dbNames = filters.platforms.map((p) => OS_FILTER_TO_DB_NAME[p]);
    conditions.push(
      sql`${software.supportedOs} @> ARRAY[${sql.join(dbNames.map((n) => sql`${n}`), sql`, `)}]::text[]`,
    );
  }
  if (filters.minStars !== undefined) {
    conditions.push(sql`${software.stars} >= ${filters.minStars}`);
  }
  if (filters.license) {
    conditions.push(sql`lower(btrim(${software.license})) = ${filters.license.toLowerCase()}`);
  }
  if (filters.ui?.length) {
    conditions.push(
      sql`${software.uiModes} && ARRAY[${sql.join(filters.ui.map((u) => sql`${u}`), sql`, `)}]::text[]`,
    );
  }
  if (filters.pushedWithin) {
    const asOfMs = Date.parse(asOfIso);
    const staleLowerIso = new Date(asOfMs - STALE_CHECK_MS).toISOString();
    const pushedLowerIso = new Date(asOfMs - filters.pushedWithin * 24 * 60 * 60 * 1000).toISOString();
    conditions.push(
      sql`${software.githubArchived} IS FALSE`,
      sql`${software.repoCheckedAt} BETWEEN ${staleLowerIso}::timestamptz AND ${asOfIso}::timestamptz`,
      sql`${software.pushedAt} BETWEEN ${pushedLowerIso}::timestamptz AND ${asOfIso}::timestamptz`,
    );
  }
  if (filters.os || filters.arch || filters.formats?.length || filters.official || filters.sha256) {
    const pkgConds = [
      sql`p."softwareId" = ${software.id}`,
      sql`p.version = ${software.version}`,
      sql`p.verified_repo_url = ${software.repositoryUrl}`,
    ];
    if (filters.os) {
      pkgConds.push(sql`p.os = ${OS_FILTER_TO_DB_NAME[filters.os]}`);
    }
    if (filters.arch) {
      const archList =
        filters.arch === "x64" || filters.arch === "arm64" ? [filters.arch, "universal"] : [filters.arch];
      pkgConds.push(
        sql`p.verified_arch = ANY(ARRAY[${sql.join(archList.map((a) => sql`${a}`), sql`, `)}]::text[])`,
      );
    }
    if (filters.formats?.length) {
      pkgConds.push(
        sql`ltrim(lower(btrim(p.format)), '.') = ANY(ARRAY[${sql.join(filters.formats.map((f) => sql`${f}`), sql`, `)}]::text[])`,
      );
    }
    if (filters.sha256) {
      pkgConds.push(sql`p.sha256 ~ '^[0-9A-Fa-f]{64}$'`);
    }
    conditions.push(sql`EXISTS (SELECT 1 FROM software_packages p WHERE ${sql.join(pkgConds, sql` AND `)})`);
  }
  if (filters.manager) {
    if (filters.manager === "any") {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM software_install_channels c WHERE c.software_id = ${software.id} AND c.verified = true)`,
      );
    } else if (filters.manager === "brew") {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM software_install_channels c WHERE c.software_id = ${software.id} AND c.verified = true AND c.manager IN ('brew_cask', 'brew_formula'))`,
      );
    } else {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM software_install_channels c WHERE c.software_id = ${software.id} AND c.verified = true AND c.manager = ${filters.manager})`,
      );
    }
  }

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
      return [desc(matchTier), desc(trgmScore), desc(software.stars), asc(software.id)];
    }
    return [desc(matchTier), desc(software.stars), asc(software.id)];
  }

  return [desc(software.stars), desc(software.clickCount), asc(software.id)];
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
  const asOf = filters.asOf ?? new Date().toISOString();
  const useTrgm = filters.q?.trim() ? await hasPgTrgmExtension() : false;
  const conditions = buildCatalogConditions(filters, useTrgm, asOf);
  const useTrendingJoin = filters.sort === "trending";
  const listFields = softwareListFieldsFor(locale);
  const weeklyClicksJoin = db()
    .select({
      softwareId: softwareDailyClicks.softwareId,
      weeklyClicks: sql<number>`sum(${softwareDailyClicks.clicks})::int`.as("weekly_clicks"),
    })
    .from(softwareDailyClicks)
    .where(sql`${softwareDailyClicks.clickDate} >= CURRENT_DATE - interval '6 days'`)
    .groupBy(softwareDailyClicks.softwareId)
    .as("wc");
  const joinedWeeklyClicksExpr = sql<number>`coalesce(${weeklyClicksJoin.weeklyClicks}, 0)`;
  const orderBy = useTrendingJoin
    ? [desc(joinedWeeklyClicksExpr), desc(software.clickCount), desc(software.stars), asc(software.id)]
    : buildCatalogOrder(filters.sort, filters.q, useTrgm);
  const pageSize = Math.min(500, Math.max(1, filters.limit ?? CATALOG_PAGE_SIZE));
  const requestedPage = Math.max(1, filters.page ?? 1);

  // Use a single repeatable-read snapshot transaction so count and page match under concurrent updates.
  const hasAdvanced = Boolean(
    filters.platforms?.length ||
      filters.minStars !== undefined ||
      filters.license ||
      filters.pushedWithin ||
      filters.ui?.length ||
      filters.os ||
      filters.arch ||
      filters.formats?.length ||
      filters.official ||
      filters.sha256,
  );

  const runRead = async (executor: ReturnType<typeof db> | Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0]) => {
    const [countRow] = await executor
      .select({ total: sql<number>`count(*)::int` })
      .from(software)
      .where(and(...conditions));
    const total = countRow?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;

    const rows = useTrendingJoin
      ? await executor
          .select({ ...listFields, weeklyClicks: joinedWeeklyClicksExpr })
          .from(software)
          .leftJoin(weeklyClicksJoin, eq(weeklyClicksJoin.softwareId, software.id))
          .where(and(...conditions))
          .orderBy(...orderBy)
          .limit(pageSize)
          .offset(offset)
      : await executor
          .select(listFields)
          .from(software)
          .where(and(...conditions))
          .orderBy(...orderBy)
          .limit(pageSize)
          .offset(offset);

    return { items: rows.map((row) => localizeListRow(row, locale)), total, page, pageSize, totalPages, asOf };
  };

  if (hasAdvanced) {
    return db().transaction((tx) => runRead(tx), { accessMode: "read only", isolationLevel: "repeatable read" });
  }
  return runRead(db());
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
  const localizedAiSummary =
    item.translations?.[locale]?.aiSummary?.trim() || (locale === "zh" ? item.aiSummary : "");
  const localizedReleaseNotesSummary =
    item.translations?.[locale]?.releaseNotesSummary?.trim() ||
    (locale === "zh" ? item.releaseNotesSummary : "");
  const shortRole = item.translations?.[locale]?.shortRole?.trim();
  const displayName = item.displayName?.trim();

  return attachImageProxyUrls({
    ...item,
    name: displayName || item.name,
    ...(displayName ? { displayName } : {}),
    ...(shortRole ? { shortRole } : {}),
    summary: resolveLocalizedSummary(item, locale),
    aiSummary: localizedAiSummary,
    releaseNotesSummary: localizedReleaseNotesSummary,
    hasLocalizedSummary: Boolean(localizedAiSummary),
  });
}

function buildVerifiedPackageFacts(
  item: Pick<typeof software.$inferSelect, "repositoryUrl" | "version">,
  packages: readonly SoftwarePackage[],
): PackageFact[] {
  const seen = new Set<string>();
  const facts: PackageFact[] = [];
  for (const pkg of packages) {
    if (pkg.version !== item.version) continue;
    const ev = verifyReleasePackageEvidence(item.repositoryUrl, item.version, pkg);
    if (!ev.validSource) continue;
    const format = normalizePackageFormat(pkg.format, pkg.fileName);
    const hasSha256 = isValidSha256(pkg.sha256);
    const arch = ev.verifiedArch || null;
    const key = `${pkg.os}|${arch ?? ""}|${format}|${hasSha256 ? 1 : 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push({ os: pkg.os, arch, format, hasSha256 });
  }
  return facts.sort((a, b) => a.os.localeCompare(b.os) || (a.arch ?? "").localeCompare(b.arch ?? "") || a.format.localeCompare(b.format));
}

export async function querySoftwareOgSummary(
  slug: string,
  locale: SupportedLocale = "zh",
): Promise<{
  item: {
    slug: string;
    name: string;
    displayName?: string;
    summary: string;
    category: string;
    platform: string;
    version: string;
    license: string;
    stars: number;
    updatedAt: string;
  };
  packageCount: number;
} | null> {
  const [row] = await db()
    .select({
      id: software.id,
      slug: software.slug,
      name: software.name,
      displayName: software.displayName,
      summary: software.summary,
      description: software.description,
      category: software.category,
      platform: software.platform,
      version: software.version,
      license: software.license,
      stars: software.stars,
      updatedAt: software.updatedAt,
      ...localizedSummaryProjection(locale),
    })
    .from(software)
    .where(and(eq(software.slug, slug), eq(software.published, true)))
    .limit(1);
  if (!row) return null;

  const pkgRows = await db()
    .select({
      version: softwarePackages.version,
      os: softwarePackages.os,
      arch: softwarePackages.arch,
      fileName: softwarePackages.fileName,
    })
    .from(softwarePackages)
    .where(eq(softwarePackages.softwareId, row.id));

  const displayName = row.displayName?.trim();
  return {
    item: {
      slug: row.slug,
      name: displayName || row.name,
      ...(displayName ? { displayName } : {}),
      summary: resolveLocalizedSummary(row, locale),
      category: row.category,
      platform: row.platform,
      version: row.version,
      license: row.license,
      stars: row.stars,
      updatedAt: row.updatedAt,
    },
    packageCount: selectPreferredPackages(pkgRows).length,
  };
}

export async function queryCollectionsMatchingSoftware(
  entries: ReadonlyArray<{ slug: string; category: string; tags: readonly string[] }>,
): Promise<string[]> {
  if (!entries.length) return [];
  const colRows = await db()
    .select({
      slug: collections.slug,
      filterCategory: collections.filterCategory,
      filterTags: collections.filterTags,
      featuredSlugs: collections.featuredSlugs,
    })
    .from(collections)
    .where(eq(collections.published, true));
  const matched = new Set<string>();
  for (const col of colRows) {
    const featured = new Set(col.featuredSlugs ?? []);
    const filterCat = (col.filterCategory ?? "").trim();
    const filterTags = new Set((col.filterTags ?? []).map((t) => t.trim()).filter(Boolean));
    for (const entry of entries) {
      if (
        featured.has(entry.slug) ||
        (filterCat && entry.category === filterCat) ||
        (filterTags.size > 0 && entry.tags.some((t) => filterTags.has(t)))
      ) {
        matched.add(col.slug);
        break;
      }
    }
  }
  return Array.from(matched);
}

export async function querySoftwareDetail(
  slug: string,
  locale: SupportedLocale = "zh",
): Promise<{
  item: Software;
  packages: SoftwarePackage[];
  allPackages: SoftwarePackage[];
  installChannels: InstallChannel[];
  collections: Array<{ slug: string; title: string; kind: CollectionKind }>;
  curatedComparisons: Array<{ slugs: string[]; href: string; guide: string }>;
  aiSummaryHtml: string;
  readmeHtml: string;
  releaseNotesSummaryHtml: string;
  releaseNotesHtml: string;
} | null> {
  const asOf = new Date().toISOString();
  const item = await queryPublishedSoftwareItem(slug, locale);
  if (!item) return null;
  const [packages, channelRows, memberCollections, memberComparisons] = await Promise.all([
    db()
      .select()
      .from(softwarePackages)
      .where(eq(softwarePackages.softwareId, item.id))
      .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName)),
    db()
      .select()
      .from(softwareInstallChannels)
      .where(and(eq(softwareInstallChannels.softwareId, item.id), eq(softwareInstallChannels.verified, true)))
      .orderBy(asc(softwareInstallChannels.manager))
      .catch(() => []),
    queryCollectionsForSoftware(item.slug, locale),
    queryCuratedComparisonsForSoftware(item.slug, locale),
  ]);
  const packagesComplete = isPackagesManifestComplete(item, asOf);
  const installChannels: InstallChannel[] = channelRows.map((row) => ({
    manager: row.manager as InstallManager,
    packageId: row.packageId,
    bucketOrTap: row.bucketOrTap,
    command: row.command,
    verified: row.verified,
    evidenceUrl: row.evidenceUrl,
    verifiedAt: row.verifiedAt,
  }));

  return {
    item: { ...item, asOf, packagesComplete },
    packages: selectPreferredPackages(packages),
    allPackages: packages,
    installChannels,
    collections: memberCollections,
    curatedComparisons: memberComparisons,
    aiSummaryHtml: item.aiSummary ? renderSafeMarkdownHtml(item.aiSummary, item.repositoryUrl) : "",
    readmeHtml: renderSafeMarkdownHtml(item.readme || item.description, item.repositoryUrl),
    releaseNotesSummaryHtml: item.releaseNotesSummary
      ? renderSafeMarkdownHtml(item.releaseNotesSummary, item.repositoryUrl)
      : "",
    releaseNotesHtml: item.releaseNotes ? renderSafeMarkdownHtml(item.releaseNotes, item.repositoryUrl) : "",
  };
}

export interface InstallPackFallbackEntry {
  slug: string;
  name: string;
  reason: "no_verified_channel" | "not_found";
  alternativeManagers: InstallManager[];
  officialUrl: string;
  downloadHref: string;
}

export interface InstallPackResponse {
  manager: PackManagerGroup;
  verifiedItems: VerifiedPackEntry[];
  fallbackItems: InstallPackFallbackEntry[];
  oneLiner: string;
  script: string;
  filename: string;
}

export async function queryInstallPack(
  slugs: string[],
  manager: PackManagerGroup,
): Promise<InstallPackResponse> {
  const uniqueSlugs = Array.from(new Set(slugs)).slice(0, 30);
  if (uniqueSlugs.length === 0) {
    const empty = buildInstallPackScript(manager, []);
    return { manager, verifiedItems: [], fallbackItems: [], ...empty };
  }

  const items = await db()
    .select({
      id: software.id,
      slug: software.slug,
      name: software.name,
      officialUrl: software.officialUrl,
    })
    .from(software)
    .where(and(eq(software.published, true), inArray(software.slug, uniqueSlugs)));

  const bySlug = new Map(items.map((it) => [it.slug, it]));
  const ids = items.map((it) => it.id);
  const channelRows =
    ids.length > 0
      ? await db()
          .select()
          .from(softwareInstallChannels)
          .where(and(inArray(softwareInstallChannels.softwareId, ids), eq(softwareInstallChannels.verified, true)))
          .catch(() => [])
      : [];

  const channelsBySoftId = new Map<number, InstallChannel[]>();
  for (const row of channelRows) {
    const list = channelsBySoftId.get(row.softwareId) ?? [];
    list.push({
      manager: row.manager as InstallManager,
      packageId: row.packageId,
      bucketOrTap: row.bucketOrTap,
      command: row.command,
      verified: row.verified,
      evidenceUrl: row.evidenceUrl,
      verifiedAt: row.verifiedAt,
    });
    channelsBySoftId.set(row.softwareId, list);
  }

  const verifiedItems: VerifiedPackEntry[] = [];
  const fallbackItems: InstallPackFallbackEntry[] = [];

  for (const slug of uniqueSlugs) {
    const item = bySlug.get(slug);
    if (!item) {
      fallbackItems.push({
        slug,
        name: slug,
        reason: "not_found",
        alternativeManagers: [],
        officialUrl: "",
        downloadHref: "",
      });
      continue;
    }
    const channels = channelsBySoftId.get(item.id) ?? [];
    const matched = channels.find((c) => channelMatchesGroup(c, manager));
    if (matched) {
      verifiedItems.push({
        slug: item.slug,
        name: item.name,
        manager: matched.manager,
        packageId: matched.packageId,
        bucketOrTap: matched.bucketOrTap,
        command: matched.command,
        evidenceUrl: matched.evidenceUrl,
        verifiedAt: matched.verifiedAt,
      });
    } else {
      fallbackItems.push({
        slug: item.slug,
        name: item.name,
        reason: "no_verified_channel",
        alternativeManagers: channels.map((c) => c.manager),
        officialUrl: item.officialUrl,
        downloadHref: `/api/software/${encodeURIComponent(item.slug)}/download/official`,
      });
    }
  }

  const generated = buildInstallPackScript(manager, verifiedItems);
  return {
    manager,
    verifiedItems,
    fallbackItems,
    ...generated,
  };
}

export async function queryInstallPackPresets(): Promise<
  Array<{ id: string; titleZh: string; titleEn: string; manager: PackManagerGroup; slugs: string[] }>
> {
  const fetchTopFor = async (managers: string[], limit: number) => {
    const rows = await db()
      .select({ slug: software.slug })
      .from(softwareInstallChannels)
      .innerJoin(software, eq(software.id, softwareInstallChannels.softwareId))
      .where(
        and(
          eq(software.published, true),
          eq(softwareInstallChannels.verified, true),
          inArray(softwareInstallChannels.manager, managers),
        ),
      )
      .orderBy(desc(software.stars))
      .limit(limit)
      .catch(() => []);
    return Array.from(new Set(rows.map((r) => r.slug)));
  };

  const [winSlugs, macSlugs, dockerSlugs] = await Promise.all([
    fetchTopFor(["winget"], 8),
    fetchTopFor(["brew_cask", "brew_formula"], 8),
    fetchTopFor(["docker"], 6),
  ]);

  return [
    {
      id: "windows-dev",
      titleZh: "Windows 效率与开发装机包",
      titleEn: "Windows Dev & Essentials",
      manager: "winget",
      slugs: winSlugs,
    },
    {
      id: "macos-essentials",
      titleZh: "macOS 开源工具箱",
      titleEn: "macOS Open-Source Pack",
      manager: "brew",
      slugs: macSlugs,
    },
    {
      id: "selfhosted-docker",
      titleZh: "自托管 Docker 套件",
      titleEn: "Self-Hosted Docker Stack",
      manager: "docker",
      slugs: dockerSlugs,
    },
  ];
}

export const ALTERNATIVE_RANK_VERSION = "alt-v5";

const GENERIC_RELATED_TAGS = new Set([
  "AI 工具", "本地大模型", "命令行工具", "自托管平台", "GPU 加速", "AI 智能体", "MCP 服务",
  "开发工具",
  "终端命令行",
  "系统工具",
  "效率工具",
  "网络工具",
  "安全工具",
  "安全与密码",
  "开源工具",
  "桌面应用",
  "实用工具",
  "跨平台",
]);

const SUBDOMAIN_SIGNALS: ReadonlyArray<readonly [string, RegExp]> = [
  ["retrieval", /检索增强|智能检索|文档检索|知识库问答|retrieval.augmented|\brag\b/i],
  ["web-crawling", /网页抓取|网络爬虫|网页爬虫|网页采集|web (?:scrap|crawl)|网页搜索、抓取/i],
  ["image-generation", /文生图|图生图|生成图像|图像生成|image generation|stable diffusion/i],
  ["video-download", /视频下载|下载视频|video downloader|download videos/i],
  ["coding-assistant", /编程助手|编程代理|代码助手|coding (agent|assistant)/i],
  ["osint", /\b(osint|username|usernames|account lookup|social media accounts?|dossier|sherlock|maigret)\b|账号信息|用户名/i],
  ["dns", /\bdns\b|域名解析|nameserver/i],
  ["cloud-red-team", /\b(attack simulation|adversarial emulation|red[- ]?team)\b|攻击模拟|红队/i],
  ["password-manager", /\b(password|vault|passkey|totp|2fa|bitwarden|keepass|1password)\b|密码管理|口令/i],
];

const PURPOSE_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "into", "using", "open", "source",
  "tool", "tools", "app", "apps", "free", "fast", "simple", "easy", "modern", "cross", "platform",
  "windows", "macos", "linux", "android", "ios", "desktop", "command", "line", "cli", "gui", "api",
  "github", "software", "project", "utility", "opensource", "based", "support", "supports", "built",
  "开源", "工具", "软件", "支持", "桌面", "应用", "免费", "跨平台", "系统", "管理",
]);

export interface AlternativeCandidateInput {
  slug: string;
  name: string;
  category: string;
  tags?: readonly string[] | null;
  platform?: string | null;
  supportedOs?: readonly string[] | null;
  summary?: string | null;
  description?: string | null;
  stars: number;
}

export interface RankedAlternative<T extends AlternativeCandidateInput> {
  entry: T;
  score: number;
  reasonCodes: string[];
}

function detectSubdomains(item: AlternativeCandidateInput): Set<string> {
  const hay = `${item.slug} ${item.name} ${item.summary ?? ""} ${item.description ?? ""} ${(item.tags ?? []).join(" ")}`;
  const found = new Set<string>();
  for (const [domain, re] of SUBDOMAIN_SIGNALS) {
    if (re.test(hay)) found.add(domain);
  }
  return found;
}

function extractPurposeTokens(item: AlternativeCandidateInput): Set<string> {
  const text = `${item.summary ?? ""} ${item.description ?? ""}`.toLowerCase();
  const matches = text.match(/[a-z][a-z0-9-]{2,}|[\u4e00-\u9fff]{2,4}/g) ?? [];
  const tokens = new Set<string>();
  for (const raw of matches) {
    if (!PURPOSE_STOP_WORDS.has(raw)) tokens.add(raw);
  }
  return tokens;
}

const platformAliases: Record<string, string> = {
  win: "windows", win32: "windows", win64: "windows",
  mac: "macos", osx: "macos", darwin: "macos",
};

function supportsPlatform(item: AlternativeCandidateInput, requested: string): boolean {
  const platforms = item.supportedOs?.length ? item.supportedOs : [item.platform ?? ""];
  return platforms.some((value) =>
    value.toLowerCase().split(/[^a-z0-9]+/).some((token) => (platformAliases[token] ?? token) === requested),
  );
}

/**
 * Pure alternative ranking function shared by detail SSR, HTTP API, and regression tests.
 * Never admits a candidate solely by broad category or high star count.
 */
export function rankAlternativeCandidates<T extends AlternativeCandidateInput>(
  item: AlternativeCandidateInput,
  candidates: readonly T[],
  options: { limit?: number; platform?: string } = {},
): Array<RankedAlternative<T>> {
  const limit = options.limit ?? 5;
  const reqPlatform = options.platform?.trim().toLowerCase() ?? "";
  const sourceTags = new Set((item.tags ?? []).map((t) => t.trim()).filter(Boolean));
  const sourceSpecific = new Set([...sourceTags].filter((t) => !GENERIC_RELATED_TAGS.has(t)));
  const sourceTokens = extractPurposeTokens(item);
  const sourceSubdomains = detectSubdomains(item);
  const sourcePlatforms = ["windows", "macos", "linux", "android", "ios"].filter((p) =>
    supportsPlatform(item, p),
  );

  const ranked: Array<RankedAlternative<T>> = [];
  const seen = new Set<string>();

  for (const entry of candidates) {
    if (!entry.slug || entry.slug === item.slug || seen.has(entry.slug)) continue;
    if (reqPlatform && !supportsPlatform(entry, reqPlatform)) continue;

    const entryTags = (entry.tags ?? []).map((t) => t.trim()).filter(Boolean);
    const sharedSpecificTags = entryTags.filter((t) => sourceSpecific.has(t));
    const entryTokens = extractPurposeTokens(entry);
    let sharedPurposeTokens = 0;
    for (const tok of entryTokens) {
      if (sourceTokens.has(tok)) sharedPurposeTokens++;
    }

    const entrySubdomains = detectSubdomains(entry);
    const sharedSubdomains = [...entrySubdomains].filter((d) => sourceSubdomains.has(d));
    const hasDisjointSubdomain =
      sourceSubdomains.size > 0 && entrySubdomains.size > 0 && sharedSubdomains.length === 0;
    // Block cross-domain mismatches (e.g. cloud red-team tool vs OSINT username lookup) even when sharing a broad tag.
    if (hasDisjointSubdomain) continue;
    // Generic prose ("processing engine") cannot establish the purpose of a classified tool.
    if ((sourceSubdomains.size || entrySubdomains.size) && !sharedSubdomains.length && !sharedSpecificTags.length) continue;

    // Require concrete purpose evidence: either a specific tag + non-empty signal, or >=2 purpose tokens.
    const hasPurposeEvidence =
      (sharedSpecificTags.length >= 1 && sharedPurposeTokens >= 1) ||
      (sourceSpecific.size === 0 && sharedPurposeTokens >= 2) ||
      sharedSubdomains.length >= 1;
    if (!hasPurposeEvidence) continue;
    if (!reqPlatform && sourcePlatforms.length &&
      !sourcePlatforms.some((p) => supportsPlatform(entry, p)) &&
      ["windows", "macos", "linux", "android", "ios"].some((p) => supportsPlatform(entry, p))) continue;

    const purposeScore = Math.min(1, sharedSubdomains.length * 0.6 + sharedPurposeTokens / 6);
    const tagScore = Math.min(1, sharedSpecificTags.length / 2);
    const overlapPlatform = reqPlatform
      ? supportsPlatform(entry, reqPlatform)
      : sourcePlatforms.length > 0 && sourcePlatforms.some((p) => supportsPlatform(entry, p));
    const platformScore = overlapPlatform ? 1 : 0;

    // Weights follow PRD S02 (without vector signal: purpose 0.64, tags 0.22, platform 0.14).
    const score = Number((purposeScore * 0.64 + tagScore * 0.22 + platformScore * 0.14).toFixed(4));
    if (score < 0.22) continue;

    const reasonCodes: string[] = [];
    if (sharedSubdomains.length > 0) reasonCodes.push(`subdomain:${sharedSubdomains[0]}`);
    if (sharedSpecificTags.length > 0) reasonCodes.push("shared_specific_tag");
    if (sharedPurposeTokens >= 2) reasonCodes.push("purpose_overlap");
    if (overlapPlatform) reasonCodes.push("platform_match");

    seen.add(entry.slug);
    ranked.push({ entry, score, reasonCodes });
  }

  return ranked
    .sort((a, b) => b.score - a.score || b.entry.stars - a.entry.stars || a.entry.slug.localeCompare(b.entry.slug))
    .slice(0, limit);
}

export function alternativeTargets<T extends AlternativeCandidateInput & { id: number }>(item: T, peers: T[]) {
  const tags = new Set(item.tags?.filter(t => !GENERIC_RELATED_TAGS.has(t)));
  const pool = peers.filter(p => p.category === item.category || p.tags?.some(t => tags.has(t)));
  const ranked = rankAlternativeCandidates(item, pool, { limit: pool.length });
  const ids = new Set(ranked.slice(0, 6).map(r => r.entry.id));
  for (const platform of ["windows", "macos", "linux", "android", "ios"]) {
    for (const r of ranked.filter(r => supportsPlatform(r.entry, platform)).slice(0, 5)) ids.add(r.entry.id);
  }
  for (const peer of peers) if (sharedTask(item, peer)) ids.add(peer.id);
  return [...ids];
}

export async function querySoftwareAlternatives(
  item: Software,
  options: { limit?: number; locale?: SupportedLocale; platform?: string } = {},
): Promise<{
  items: SoftwareListItem[];
  reasonCodes: Record<string, string[]>;
  catalogVersion: string;
  rankVersion: string;
}> {
  const locale = options.locale ?? "zh";
  const limit = options.limit ?? 5;
  // Rank all eligible peers before limiting. Only hydrate the winners with localized fields and click stats.
  const eligible = and(
    eq(software.published, true),
    ne(software.slug, item.slug),
    sql`EXISTS (SELECT 1 FROM alternative_reviews ar
      WHERE ar.source_id = ${item.id} AND ar.target_id = ${software.id} AND ar.decision = 'same')`,
  );
  const approved = db().$with("approved_peers").as(db()
    .select({ id: software.id })
    .from(software)
    .innerJoin(githubRepositories, and(eq(githubRepositories.repoId, software.githubRepoId), isNull(githubRepositories.autoBlockedAt)))
    .innerJoin(
      softwareReviews,
      and(
        eq(softwareReviews.id, githubRepositories.currentReviewId),
        eq(softwareReviews.repoId, githubRepositories.repoId),
        eq(softwareReviews.decision, "approved"),
      ),
    )
    .where(eligible));
  const rows = await db().with(approved).select({
    autoTask: sql<boolean>`EXISTS (SELECT 1 FROM alternative_reviews ar WHERE ar.source_id=${item.id}
      AND ar.target_id=${software.id} AND ar.task LIKE 'auto:%' AND ar.decision='same')`,
    id: software.id, slug: software.slug, name: software.name, category: software.category,
    tags: software.tags, summary: software.summary, description: software.description,
    platform: software.platform, supportedOs: software.supportedOs, stars: software.stars,
  }).from(software).innerJoin(approved, eq(software.id, approved.id));
  const ranked = rankAlternativeCandidates(item, rows, { limit, platform: options.platform });
  const seen = new Set(ranked.map(x => x.entry.id));
  for (const entry of rows.sort((a, b) => b.stars - a.stars || a.id - b.id)) {
    if (ranked.length >= limit) break;
    if (seen.has(entry.id) || (!entry.autoTask && !sharedTask(item, entry))) continue;
    if (options.platform && !supportsPlatform(entry, options.platform)) continue;
    ranked.push({ entry, score: 0, reasonCodes: ["shared_primary_task"] });
  }
  const winners = ranked.length ? await db().select(softwareListFieldsFor(locale))
    .from(software).where(and(eq(software.published, true), inArray(software.id, ranked.map(r => r.entry.id)))) : [];
  const reasonCodes: Record<string, string[]> = {};
  const items = ranked.flatMap(({ entry, reasonCodes: codes }) => {
    const row = winners.find(w => w.slug === entry.slug);
    if (!row) return [];
    reasonCodes[entry.slug] = [...codes, "ai_same_task"];
    return [localizeListRow(row, locale)];
  });
  return {
    items,
    reasonCodes,
    catalogVersion: `gen-${metaCacheGen}`,
    rankVersion: ALTERNATIVE_RANK_VERSION,
  };
}

export async function queryRelatedSoftware(
  item: Software,
  limit = 6,
  locale: SupportedLocale = "zh",
): Promise<SoftwareListItem[]> {
  const result = await querySoftwareAlternatives(item, { limit, locale });
  return result.items;
}

const {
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

  const asOf = new Date().toISOString();
  const bySlug = new Map<string, CompareSoftwareEntry>();
  for (const { row, weeklyClicks } of rows) {
    const displayName = row.displayName?.trim();
    const shortRole = row.translations?.[locale]?.shortRole?.trim();
    const fullPackages = pkgMap.get(row.id) ?? [];
    const packagesComplete = isPackagesManifestComplete(row, asOf);
    bySlug.set(row.slug, {
      item: attachImageProxyUrls({
        ...row,
        name: displayName || row.name,
        ...(displayName ? { displayName } : {}),
        ...(shortRole ? { shortRole } : {}),
        summary: resolveLocalizedSummary(row, locale),
        readme: "",
        releaseNotes: "",
        asOf,
        packagesComplete,
      }),
      packages: selectPreferredPackages(fullPackages),
      packageFacts: buildVerifiedPackageFacts(row, fullPackages),
      packagesComplete,
      asOf,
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

export const collectionOrder = [desc(software.stars), desc(software.clickCount), asc(software.id)];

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

export async function queryCollectionsForSoftware(
  slug: string,
  locale: SupportedLocale = "zh",
): Promise<Array<{ slug: string; title: string; kind: CollectionKind }>> {
  const [colRows, allPublishedRows] = await Promise.all([
    db()
      .select()
      .from(collections)
      .where(eq(collections.published, true))
      .orderBy(asc(collections.sortOrder), asc(collections.id)),
    db()
      .select({
        slug: software.slug,
        category: software.category,
        tags: software.tags,
      })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(...collectionOrder),
  ]);
  const bySlug = new Map(allPublishedRows.map((row) => [row.slug, row]));
  const result: Array<{ slug: string; title: string; kind: CollectionKind }> = [];
  for (const col of colRows) {
    const matched = matchCollectionItems(col, bySlug);
    if (matched.length < 2) continue;
    if (col.slug === "1password-alternatives" && matched.every((m) => m.slug === "maigret")) continue;
    if (matched.some((m) => m.slug === slug)) {
      const loc = localizeCollectionRow(col, locale);
      result.push({
        slug: col.slug,
        title: loc.title,
        kind: (col.kind === "alternative" ? "alternative" : "collection") as CollectionKind,
      });
    }
  }
  return result;
}

export async function queryCuratedComparisonsForSoftware(
  slug: string,
  locale: SupportedLocale = "zh",
): Promise<Array<{ slugs: string[]; href: string; guide: string }>> {
  const matching = curatedComparisons.filter((entry) => (entry.slugs as readonly string[]).includes(slug));
  if (!matching.length) return [];
  const allSlugs = Array.from(new Set(matching.flatMap((entry) => [...entry.slugs])));
  const pubRows = await db()
    .select({ slug: software.slug })
    .from(software)
    .where(and(eq(software.published, true), inArray(software.slug, allSlugs)));
  const pubSet = new Set(pubRows.map((r) => r.slug));
  return matching
    .filter((entry) => entry.slugs.every((s) => pubSet.has(s)))
    .map((entry) => ({
      slugs: [...entry.slugs],
      href: buildCompareHref(entry.slugs, locale),
      guide: entry.guides[locale] ?? entry.guides.en,
    }));
}

export async function queryAvailableCuratedComparisons(
  locale: SupportedLocale = "zh",
): Promise<Array<{ slugs: string[]; href: string; guide: string; names: string[] }>> {
  const allSlugs = Array.from(new Set(curatedComparisons.flatMap((entry) => [...entry.slugs])));
  const pubRows = await db()
    .select({ slug: software.slug, name: software.name, displayName: software.displayName })
    .from(software)
    .where(and(eq(software.published, true), inArray(software.slug, allSlugs)));
  const bySlug = new Map(pubRows.map((r) => [r.slug, r.displayName?.trim() || r.name]));
  return curatedComparisons
    .filter((entry) => entry.slugs.every((s) => bySlug.has(s)))
    .map((entry) => ({
      slugs: [...entry.slugs],
      href: buildCompareHref(entry.slugs, locale),
      guide: entry.guides[locale] ?? entry.guides.en,
      names: entry.slugs.map((s) => bySlug.get(s) ?? s),
    }));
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
