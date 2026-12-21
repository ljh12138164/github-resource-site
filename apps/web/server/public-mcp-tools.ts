import type { McpServer } from "@modelcontextprotocol/server";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { collections, db, software, softwareDailyClicks, softwarePackages } from "@openpick/server-core/db";
import { localizePathname, type SupportedLocale } from "@openpick/shared/i18n";
import { findCatalogCategory, localeParamSchema, slugSchema } from "@openpick/shared/software";
import { localizedSummaryProjection, resolveLocalizedSummary } from "./catalog-queries.ts";
import { buildCompareHref, MAX_COMPARE_ITEMS } from "../src/lib/compare-url.ts";

type ReadTx = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0];
const locale = localeParamSchema.default("en");
const limit = z.number().int().min(1).max(20).default(8);
const keyword = z.string().trim().min(1).max(100);
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const published = eq(software.published, true);
const popular = [desc(software.stars), asc(software.id)];

function escapeLike(input: string) {
  return input.replace(/[\\%_]/g, "\\$&");
}

function cap(text: string, max: number) {
  return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function selectFields(lang: SupportedLocale) {
  return {
    id: software.id, slug: software.slug, name: software.name, displayName: software.displayName,
    summary: software.summary, description: software.description, category: software.category,
    tags: software.tags, platform: software.platform, license: software.license, version: software.version,
    stars: software.stars, repositoryUrl: software.repositoryUrl, pushedAt: software.pushedAt,
    ...localizedSummaryProjection(lang),
  };
}

type PublicRow = Pick<
  typeof software.$inferSelect,
  "id" | "slug" | "name" | "displayName" | "summary" | "description" | "category" | "tags" |
  "platform" | "license" | "version" | "stars" | "repositoryUrl" | "pushedAt"
> & { localizedSummary: string | null; enSummary: string | null };

function githubPath(rawUrl: string) {
  try {
    const url = new URL(rawUrl);
    if (url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash) return null;
    return url.pathname;
  } catch {
    return null;
  }
}

function githubRepo(rawUrl: string) {
  return /^\/([a-z\d-]+)\/([a-z\d_.-]+)\/?$/i.exec(githubPath(rawUrl) ?? "");
}

export function isProjectReleaseAsset(repositoryUrl: string, assetUrl: string): boolean {
  const repo = githubRepo(repositoryUrl);
  const path = githubPath(assetUrl);
  if (!repo || !path) return false;
  const [, owner, name, releases, download, ...assets] = path.split("/");
  try {
    return owner?.toLowerCase() === repo[1]!.toLowerCase() &&
      name?.toLowerCase() === repo[2]!.toLowerCase() &&
      releases === "releases" && download === "download" && assets.length >= 2 &&
      assets.every((part) => Boolean(part) && !/[\x00-\x1f\x7f\\]/.test(decodeURIComponent(part)));
  } catch {
    return false;
  }
}

function hasUniversalMarker(fileName: string) {
  return /(?:^|[-_. ])(?:universal2?|all-arch)(?=$|[-_. ])/i.test(fileName) &&
    !/(?:^|[-_. ])(?:x64|amd64|x86|i[3-6]86|win32|win64|arm(?:[-_]?(?:32|64)|v[67]|hf|el)?|armeabi|aarch64|apple-silicon|riscv64|ia32|avx2|avx512)(?=$|[-_. ])/i.test(fileName);
}

function present(row: PublicRow, lang: SupportedLocale, origin: string) {
  const repo = githubRepo(row.repositoryUrl);
  const path = localizePathname("/software/" + encodeURIComponent(row.slug), lang);
  return {
    slug: row.slug, name: cap(row.displayName.trim() || row.name, 120),
    summary: cap(resolveLocalizedSummary(row, lang), 320),
    category: cap(row.category, 60), tags: row.tags.slice(0, 10).map((tag) => cap(tag, 60)),
    platform: cap(row.platform, 100), license: cap(row.license, 80), version: cap(row.version, 80),
    stars: row.stars, lastPushAt: row.pushedAt,
    canonicalUrl: new URL(path, origin).href,
    markdownUrl: new URL("/md" + path + ".md", origin).href,
    repositoryUrl: repo ? "https://github.com/" + repo[1] + "/" + repo[2] : null,
  };
}

// The web app shares a five-connection pool with the catalog. Do not queue a public MCP burst in it.
let activeReads = 0;

async function read<T extends Record<string, unknown>>(operation: (tx: ReadTx) => Promise<T>) {
  if (activeReads >= 2) {
    return { isError: true as const, content: [{ type: "text" as const, text: "Public catalog is busy; retry shortly." }] };
  }
  activeReads++;
  try {
    const result = await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '2000ms'`);
      return operation(tx);
    }, { accessMode: "read only", isolationLevel: "repeatable read" });
    return { structuredContent: result, content: [{ type: "text" as const, text: JSON.stringify(result) }] };
  } catch {
    return { isError: true as const, content: [{ type: "text" as const, text: "Public catalog temporarily unavailable." }] };
  } finally {
    activeReads--;
  }
}

async function bySlug(tx: ReadTx, slug: string, lang: SupportedLocale) {
  const [row] = await tx.select(selectFields(lang)).from(software)
    .where(and(published, eq(software.slug, slug))).limit(1);
  return row;
}

export function registerPublicTools(server: McpServer, origin: string) {
  server.registerTool("search_software", {
    description: "Search published software by keywords, category, platform, license or minimum GitHub stars.",
    inputSchema: z.strictObject({
      q: keyword.optional(), category: keyword.optional(), platform: keyword.optional(),
      license: keyword.optional(), minStars: z.number().int().min(0).max(2_147_483_647).optional(), locale, limit,
    }),
    annotations,
  }, (args) => read(async (tx) => {
    const { q, category, platform, license, minStars, locale: lang } = args;
    const term = q ? "%" + escapeLike(q) + "%" : undefined;
    const projection = localizedSummaryProjection(lang);
    const exact = q
      ? [sql`CASE WHEN lower(${software.name}) = lower(${q}) OR lower(${software.displayName}) = lower(${q}) OR lower(${software.slug}) = lower(${q}) THEN 1 ELSE 0 END DESC`]
      : [];
    const rows = await tx.select(selectFields(lang)).from(software).where(and(published,
      category ? ilike(software.category, escapeLike(findCatalogCategory(category) ?? category)) : undefined,
      platform ? ilike(software.platform, "%" + escapeLike(platform) + "%") : undefined,
      license ? ilike(software.license, escapeLike(license)) : undefined,
      minStars === undefined ? undefined : sql`${software.stars} >= ${minStars}`,
      term ? or(ilike(software.name, term), ilike(software.displayName, term), ilike(software.slug, term),
        ilike(software.summary, term), ilike(software.description, term),
        sql`coalesce(nullif(trim(${projection.localizedSummary}), ''), ${projection.enSummary}) ILIKE ${term}`,
        sql`array_to_string(${software.tags}, ' ') ILIKE ${term}`) : undefined,
    )).orderBy(...exact, ...popular).limit(args.limit);
    return { items: rows.map((row) => present(row, lang, origin)) };
  }));

  server.registerTool("find_alternatives", {
    description: "Find published curated open-source alternatives and task collections. Results are catalog curation, not AI-generated.",
    inputSchema: z.strictObject({ q: keyword, locale, limit: z.number().int().min(1).max(5).default(3) }), annotations,
  }, ({ q, locale: lang, limit: n }) => read(async (tx) => {
    const term = "%" + escapeLike(q) + "%";
    const matches = await tx.select({
      slug: collections.slug, kind: collections.kind, title: collections.title, subtitle: collections.subtitle,
      replacesName: collections.replacesName, featuredSlugs: collections.featuredSlugs,
      filterCategory: collections.filterCategory, filterTags: collections.filterTags, translations: collections.translations,
    }).from(collections).where(and(eq(collections.published, true), or(
      ilike(collections.slug, term), ilike(collections.title, term), ilike(collections.subtitle, term),
      ilike(collections.replacesName, term),
      ...["title", "subtitle", "replacesName"].map((field) => {
        const local = sql`${collections.translations}->${lang}->>${field}`;
        return lang === "zh" || lang === "en"
          ? sql`${local} ILIKE ${term}`
          : sql`coalesce(nullif(${local}, ''), ${collections.translations}->'en'->>${field}) ILIKE ${term}`;
      }),
    ))).orderBy(asc(collections.sortOrder), asc(collections.id)).limit(n);
    const found = [];
    for (const group of matches) {
      const slugs = group.featuredSlugs.slice(0, 48);
      const filters = or(
        slugs.length ? inArray(software.slug, slugs) : undefined,
        group.filterCategory ? eq(software.category, group.filterCategory) : undefined,
        group.filterTags.length ? sql`${software.tags} && ARRAY[${sql.join(group.filterTags.map((tag) => sql`${tag}`), sql`, `)}]::text[]` : undefined,
      );
      if (!filters) continue;
      const curatedOrder = slugs.length
        ? [sql`coalesce(array_position(ARRAY[${sql.join(slugs.map((slug) => sql`${slug}`), sql`, `)}]::text[], ${software.slug}), 100)`]
        : [];
      const rows = await tx.select(selectFields(lang)).from(software)
        .where(and(published, filters)).orderBy(...curatedOrder, ...popular).limit(8);
      if (!rows.length) continue;
      const loc = group.translations[lang];
      const en = lang !== "zh" ? group.translations.en : undefined;
      const path = localizePathname("/collections/" + encodeURIComponent(group.slug), lang);
      found.push({
        slug: group.slug, kind: group.kind === "alternative" ? "alternative" : "collection",
        title: cap(loc?.title || en?.title || group.title, 160),
        subtitle: cap(loc?.subtitle || en?.subtitle || group.subtitle, 240),
        replacesName: cap(loc?.replacesName || en?.replacesName || group.replacesName, 100),
        canonicalUrl: origin + path,
        markdownUrl: origin + "/md" + path + ".md",
        items: rows.map((row) => present(row, lang, origin)),
      });
    }
    return { collections: found };
  }));

  server.registerTool("get_software_detail", {
    description: "Read a published software entry by slug, including public metadata and canonical sources. Does not include full README or internal fields.",
    inputSchema: z.strictObject({ slug: slugSchema, locale }), annotations,
  }, ({ slug, locale: lang }) => read(async (tx) => {
    const row = await bySlug(tx, slug, lang);
    return { item: row ? present(row, lang, origin) : null };
  }));

  server.registerTool("get_download_package", {
    description: "Find a published app's current-version official GitHub release packages by OS and CPU architecture. No files are downloaded or executed.",
    inputSchema: z.strictObject({
      slug: slugSchema, os: z.enum(["Windows", "macOS", "Linux", "Android", "iOS"]),
      arch: z.enum(["x64", "arm64", "x86", "arm32", "arm", "universal", "riscv64"])
        .transform((arch) => arch === "arm" ? "arm32" : arch).optional(), locale,
    }), annotations,
  }, ({ slug, os, arch, locale: lang }) => read(async (tx) => {
    const row = await bySlug(tx, slug, lang);
    if (!row) return { item: null, packages: [], upstreamReleasesUrl: null };
    const item = present(row, lang, origin);
    const pkg = softwarePackages;
    const archOrder = arch ? [sql`CASE WHEN ${pkg.arch} = ${arch} THEN 1 ELSE 0 END DESC`] : [];
    const candidates = await tx.select({
      version: pkg.version, os: pkg.os, arch: pkg.arch, format: pkg.format,
      fileName: pkg.fileName, sizeLabel: pkg.sizeLabel, officialUrl: pkg.officialUrl, sha256: pkg.sha256,
    }).from(pkg).where(and(
      eq(pkg.softwareId, row.id), eq(pkg.version, row.version), eq(pkg.os, os),
      arch ? or(eq(pkg.arch, arch), eq(pkg.arch, "universal")) : undefined,
    )).orderBy(...archOrder, asc(pkg.fileName), asc(pkg.id)).limit(32);
    const packages = candidates.filter((candidate) => {
      if (!isProjectReleaseAsset(row.repositoryUrl, candidate.officialUrl)) return false;
      // Import can use "universal" for unnamed macOS DMGs; that is not compatibility evidence.
      return !arch || candidate.arch !== "universal" ||
        ((arch === "universal" || arch === "x64" || arch === "arm64") && hasUniversalMarker(candidate.fileName));
    })
      .slice(0, 8).map((candidate) => ({
        version: cap(candidate.version, 80), os: candidate.os, arch: cap(candidate.arch, 24),
        format: cap(candidate.format, 40), fileName: cap(candidate.fileName, 256),
        size: cap(candidate.sizeLabel, 40), url: candidate.officialUrl,
        architectureEvidence: !candidate.arch || (candidate.arch === "universal" && !hasUniversalMarker(candidate.fileName))
          ? "unknown" : "catalog-metadata",
        sha256: /^[a-f0-9]{64}$/i.test(candidate.sha256) ? candidate.sha256.toLowerCase() : null,
      }));
    return { item, packages, upstreamReleasesUrl: item.repositoryUrl ? item.repositoryUrl + "/releases" : null };
  }));

  server.registerTool("compare_software", {
    description: "Compare two to four distinct public software slugs using consistent catalog fields and canonical source URLs.",
    inputSchema: z.strictObject({
      slugs: z.array(slugSchema).min(2).max(4).refine((s) => new Set(s).size === s.length, "Provide distinct slugs"), locale,
    }), annotations,
  }, ({ slugs, locale: lang }) => read(async (tx) => {
    const rows = await tx.select(selectFields(lang)).from(software)
      .where(and(published, inArray(software.slug, slugs))).limit(4);
    const index = new Map(rows.map((row) => [row.slug, present(row, lang, origin)]));
    const missingSlugs = slugs.filter((slug) => !index.has(slug));
    const path = buildCompareHref(slugs, lang);
    const hasPage = !missingSlugs.length && slugs.length <= MAX_COMPARE_ITEMS &&
      !slugs.some((slug) => slug.includes("-vs-"));
    return {
      items: slugs.flatMap((slug) => index.get(slug) ?? []), missingSlugs,
      ...(hasPage ? { canonicalUrl: origin + path, markdownUrl: origin + "/md" + path + ".md" } : {}),
    };
  }));

  server.registerTool("list_trending_or_categories", {
    description: "List trending apps using the last seven days of catalog clicks, or list the categories of published software.",
    inputSchema: z.strictObject({
      view: z.enum(["trending", "categories"]).default("trending"), locale, category: keyword.optional(),
      limit: z.number().int().min(1).max(32).optional(),
    }), annotations,
  }, ({ view, locale: lang, category, limit: n }) => read(async (tx) => {
    if (view === "categories") {
      const count = sql<number>`count(*)::int`;
      const categories = await tx.select({ category: software.category, count }).from(software)
        .where(published).groupBy(software.category).orderBy(desc(count), asc(software.category)).limit(n ?? 32);
      return { categories: categories.map((row) => ({
        ...row, canonicalUrl: new URL(localizePathname("/catalog", lang) + "?category=" + encodeURIComponent(row.category), origin).href,
      })) };
    }
    const recent = tx.select({
      softwareId: softwareDailyClicks.softwareId,
      clicks: sql<number>`sum(${softwareDailyClicks.clicks})`.as("weekly_clicks"),
    }).from(softwareDailyClicks).where(sql`${softwareDailyClicks.clickDate} >= CURRENT_DATE - interval '6 days'`)
      .groupBy(softwareDailyClicks.softwareId).as("recent");
    const rows = await tx.select(selectFields(lang)).from(software)
      .leftJoin(recent, eq(recent.softwareId, software.id))
      .where(and(published, category ? ilike(software.category, escapeLike(findCatalogCategory(category) ?? category)) : undefined))
      .orderBy(sql`coalesce(${recent.clicks}, 0) DESC`, desc(software.clickCount), ...popular).limit(Math.min(n ?? 8, 20));
    return { items: rows.map((row) => present(row, lang, origin)) };
  }));
}
