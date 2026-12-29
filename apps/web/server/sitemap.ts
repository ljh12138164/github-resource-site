import { eq } from "drizzle-orm";
import {
  buildHreflangAlternates,
  LOCALE_CONFIGS,
  localizePathname,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openpick/shared/i18n";
import { collections, db, software } from "@openpick/server-core/db";
import { queryWeeklyPublishedLocalesMap } from "@openpick/server-core/weekly-store";
import { buildCompareHref, curatedComparisons } from "../src/lib/compare-url.ts";
import { buildCatalogUrl, THIN_CATEGORY_THRESHOLD } from "../src/lib/seo.ts";
import { collectionOrder, matchCollectionItems } from "./catalog-queries.ts";
import { escapeXml } from "./feeds.ts";

const SITEMAP_PLATFORMS = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;
const MAX_WAITERS = 4;
const WAIT_TIMEOUT_MS = 7_000;

let activeBuilds = 0;
const waitQueue: Array<{ grant: () => void; cancel: () => void }> = [];

async function acquireShardLock(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (activeBuilds === 0) {
    activeBuilds = 1;
    return true;
  }
  if (waitQueue.length >= MAX_WAITERS) return false;
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      const idx = waitQueue.indexOf(waiter);
      if (idx !== -1) waitQueue.splice(idx, 1);
      clearTimeout(timer);
      resolve(false);
    };
    const waiter = {
      grant: () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(true);
      },
      cancel: () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(false);
      },
    };
    const timer = setTimeout(() => {
      const idx = waitQueue.indexOf(waiter);
      if (idx !== -1) waitQueue.splice(idx, 1);
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, WAIT_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    waitQueue.push(waiter);
  });
}

function releaseShardLock(): void {
  const next = waitQueue.shift();
  if (next) {
    // Pass ownership directly to the next queued request while keeping activeBuilds = 1.
    next.grant();
  } else {
    activeBuilds = 0;
  }
}

function singleLocaleUrlNode(
  origin: string,
  strippedPathWithQuery: string,
  locale: SupportedLocale,
  lastmod: string,
  changefreq: string,
  priority: string,
  allowedLocales?: readonly SupportedLocale[],
): string {
  const qIdx = strippedPathWithQuery.indexOf("?");
  const rawPath = qIdx === -1 ? strippedPathWithQuery : strippedPathWithQuery.slice(0, qIdx);
  const search = qIdx === -1 ? "" : strippedPathWithQuery.slice(qIdx);

  let alternates: Array<{ hreflang: string; href: string }>;
  if (allowedLocales) {
    alternates = allowedLocales.map((code) => ({
      hreflang: LOCALE_CONFIGS[code].hreflang,
      href: `${origin}${localizePathname(rawPath, code)}${search}`,
    }));
    if (allowedLocales.includes("en")) {
      alternates.push({
        hreflang: "x-default",
        href: `${origin}${localizePathname(rawPath, "en")}${search}`,
      });
    }
  } else {
    alternates = buildHreflangAlternates(origin, strippedPathWithQuery);
  }

  const selfHref = `${origin}${localizePathname(rawPath, locale)}${search}`;
  const altLinks = alternates
    .map(
      (alt) =>
        `    <xhtml:link rel="alternate" hreflang="${escapeXml(alt.hreflang)}" href="${escapeXml(alt.href)}" />`,
    )
    .join("\n");

  return [
    "  <url>",
    `    <loc>${escapeXml(selfHref)}</loc>`,
    lastmod ? `    <lastmod>${lastmod}</lastmod>` : "",
    `    <changefreq>${changefreq}</changefreq>`,
    `    <priority>${priority}</priority>`,
    altLinks,
    "  </url>",
  ]
    .filter(Boolean)
    .join("\n");
}

function safeIso(value: string | null | undefined): string {
  if (!value) return "";
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

export function buildSitemapIndexXml(origin: string): string {
  const entries = SUPPORTED_LOCALES.map(
    (code) => `  <sitemap>\n    <loc>${escapeXml(`${origin}/sitemap-${code}.xml`)}</loc>\n  </sitemap>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</sitemapindex>",
    "",
  ].join("\n");
}

/** Generate a single-locale sitemap shard with strict concurrency=1 and bounded wait queue. */
export async function handleSitemapShardRequest(origin: string, locale: SupportedLocale, signal?: AbortSignal): Promise<Response> {
  const acquired = await acquireShardLock(signal);
  if (!acquired) {
    return new Response("Sitemap shard busy", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "30" },
    });
  }
  try {
    const [softwareRows, cols, weeklyMap] = await Promise.all([
      db()
        .select({
          slug: software.slug,
          category: software.category,
          tags: software.tags,
          platform: software.platform,
          contentModifiedAt: software.contentModifiedAt,
        })
        .from(software)
        .where(eq(software.published, true))
        .orderBy(...collectionOrder),
      db()
        .select({
          slug: collections.slug,
          filterTags: collections.filterTags,
          filterCategory: collections.filterCategory,
          featuredSlugs: collections.featuredSlugs,
        })
        .from(collections)
        .where(eq(collections.published, true)),
      queryWeeklyPublishedLocalesMap(),
    ]);

    const published = new Map(softwareRows.map((row) => [row.slug, row]));
    const collectionSlugs: string[] = [];
    for (const col of cols) {
      const members = matchCollectionItems(col, published);
      const isThinOrMismatched =
        members.length < 2 ||
        (col.slug === "1password-alternatives" && members.every((m) => m.slug === "maigret"));
      if (isThinOrMismatched) continue;
      collectionSlugs.push(col.slug);
    }

    const categoryCounts = new Map<string, number>();
    const platformPresent = new Set<string>();
    for (const row of softwareRows) {
      if (row.category) {
        categoryCounts.set(row.category, (categoryCounts.get(row.category) ?? 0) + 1);
      }
      const lowerPlat = (row.platform ?? "").toLowerCase();
      for (const plat of SITEMAP_PLATFORMS) {
        if (lowerPlat.includes(plat.toLowerCase())) platformPresent.add(plat);
      }
    }

    const weeklyForLocale = Array.from(weeklyMap.entries())
      .filter(([, locales]) => locales.includes(locale))
      .sort(([a], [b]) => b.localeCompare(a));

    const archiveLocales = SUPPORTED_LOCALES.filter((loc) =>
      Array.from(weeklyMap.values()).some((list) => list.includes(loc)),
    );

    const urls: string[] = [
      // Aggregate pages omit lastmod because removals cannot be represented by max(remaining).
      singleLocaleUrlNode(origin, "/", locale, "", "daily", "1.0"),
      singleLocaleUrlNode(origin, "/catalog", locale, "", "daily", "0.9"),
      singleLocaleUrlNode(origin, "/collections", locale, "", "weekly", "0.85"),
      singleLocaleUrlNode(origin, "/compare", locale, "", "weekly", "0.6"),
      singleLocaleUrlNode(origin, "/about", locale, "", "monthly", "0.4"),
    ];

    if (weeklyForLocale.length > 0) {
      urls.push(
        singleLocaleUrlNode(origin, "/weekly", locale, "", "weekly", "0.75", archiveLocales),
      );
      for (const [weekStart, publishedLocales] of weeklyForLocale) {
        urls.push(
          singleLocaleUrlNode(
            origin,
            `/weekly/${encodeURIComponent(weekStart)}`,
            locale,
            "",
            "weekly",
            "0.75",
            publishedLocales,
          ),
        );
      }
    }

    for (const { slugs } of curatedComparisons) {
      if (slugs.every((slug) => published.has(slug))) {
        urls.push(singleLocaleUrlNode(origin, buildCompareHref(slugs, "en"), locale, "", "weekly", "0.7"));
      }
    }

    for (const colSlug of collectionSlugs) {
      urls.push(
        singleLocaleUrlNode(origin, `/collections/${encodeURIComponent(colSlug)}`, locale, "", "weekly", "0.8"),
      );
    }

    for (const [cat, count] of Array.from(categoryCounts.entries()).sort(([a], [b]) => a.localeCompare(b))) {
      if (count < THIN_CATEGORY_THRESHOLD) continue;
      const relativePath = buildCatalogUrl("", { category: cat }, "en");
      urls.push(singleLocaleUrlNode(origin, relativePath, locale, "", "weekly", "0.75"));
    }

    for (const plat of SITEMAP_PLATFORMS) {
      if (!platformPresent.has(plat)) continue;
      const relativePath = buildCatalogUrl("", { platform: plat }, "en");
      urls.push(singleLocaleUrlNode(origin, relativePath, locale, "", "weekly", "0.7"));
    }

    for (const row of softwareRows) {
      urls.push(
        singleLocaleUrlNode(
          origin,
          `/software/${encodeURIComponent(row.slug)}`,
          locale,
          safeIso(row.contentModifiedAt),
          "weekly",
          "0.8",
        ),
      );
    }

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      ...urls,
      "</urlset>",
      "",
    ].join("\n");

    // Stagger s-maxage slightly by locale to avoid simultaneous cold expirations.
    const localeIdx = SUPPORTED_LOCALES.indexOf(locale);
    const sMaxAge = 1800 + localeIdx * 120;
    return new Response(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": `public, max-age=300, s-maxage=${sMaxAge}, stale-while-revalidate=86400`,
      },
    });
  } catch {
    return new Response("Sitemap temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "60" },
    });
  } finally {
    releaseShardLock();
  }
}
