import { eq } from "drizzle-orm";
import { defineHandler } from "nitro";
import { buildHreflangAlternates, SUPPORTED_LOCALES } from "@openpick/shared/i18n";
import { collections, db, software } from "@openpick/server-core/db";
import { buildCompareHref, curatedComparisons } from "../../src/lib/compare-url.ts";
import { collectionOrder, matchCollectionItems } from "../catalog-queries.ts";
import { resolvePublicOrigin } from "../public-origin.ts";
import { buildCatalogUrl, THIN_CATEGORY_THRESHOLD } from "../../src/lib/seo.ts";

const SITEMAP_PLATFORMS = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function localizedUrlNodes(
  origin: string,
  strippedPathWithQuery: string,
  lastmod: string,
  changefreq: string,
  priority: string,
): string[] {
  const alternates = buildHreflangAlternates(origin, strippedPathWithQuery);
  const altLinks = alternates
    .map(
      (alt) =>
        `    <xhtml:link rel="alternate" hreflang="${escapeXml(alt.hreflang)}" href="${escapeXml(alt.href)}" />`,
    )
    .join("\n");

  return SUPPORTED_LOCALES.map((code) => {
    const selfAlt = alternates.find((a) => a.hreflang === (code === "zh" ? "zh-Hans" : code)) ?? alternates[0]!;
    return [
      "  <url>",
      `    <loc>${escapeXml(selfAlt.href)}</loc>`,
      lastmod ? `    <lastmod>${lastmod}</lastmod>` : "",
      `    <changefreq>${changefreq}</changefreq>`,
      `    <priority>${priority}</priority>`,
      altLinks,
      "  </url>",
    ]
      .filter(Boolean)
      .join("\n");
  });
}

function latest(rows: { updatedAt: string }[], initial = "") {
  return rows.reduce((max, row) => {
    const iso = row.updatedAt ? new Date(row.updatedAt).toISOString() : "";
    return iso > max ? iso : max;
  }, initial ? new Date(initial).toISOString() : "");
}

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  let comparisons: string[] = [];
  let rows: Array<{ slug: string; category: string; platform: string; updatedAt: string }> = [];
  const collectionRows: Array<{ slug: string; updatedAt: string }> = [];
  try {
    const [softwareRows, cols] = await Promise.all([
      db()
        .select({
          slug: software.slug,
          category: software.category,
          tags: software.tags,
          platform: software.platform,
          updatedAt: software.updatedAt,
        })
        .from(software)
        .where(eq(software.published, true))
        .orderBy(...collectionOrder),
      db()
        .select({
          slug: collections.slug,
          updatedAt: collections.updatedAt,
          filterTags: collections.filterTags,
          filterCategory: collections.filterCategory,
          featuredSlugs: collections.featuredSlugs,
        })
        .from(collections)
        .where(eq(collections.published, true)),
    ]);
    rows = softwareRows;
    const published = new Map(softwareRows.map((row) => [row.slug, row]));
    for (const col of cols) {
      const members = matchCollectionItems(col, published);
      const isThinOrMismatched =
        members.length < 2 ||
        (col.slug === "1password-alternatives" && members.every((m) => m.slug === "maigret"));
      if (isThinOrMismatched) continue;
      collectionRows.push({ slug: col.slug, updatedAt: latest(members, col.updatedAt) });
    }
    comparisons = curatedComparisons.flatMap(({ slugs }) => {
      const members = slugs.flatMap((slug) => published.get(slug) ?? []);
      return members.length === slugs.length
        ? localizedUrlNodes(origin, buildCompareHref(slugs, "en"), latest(members), "weekly", "0.7")
        : [];
    });
  } catch {
    return new Response("Sitemap temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "60" },
    });
  }

  const latestMod = latest(rows);

  const categoryMeta = new Map<string, { latest: string; count: number }>();
  const platformLatest = new Map<string, string>();
  for (const row of rows) {
    const mod = row.updatedAt ? new Date(row.updatedAt).toISOString() : "";
    if (row.category) {
      const prev = categoryMeta.get(row.category);
      categoryMeta.set(row.category, {
        latest: !prev || mod > prev.latest ? mod : prev.latest,
        count: (prev?.count ?? 0) + 1,
      });
    }
    const lowerPlat = (row.platform ?? "").toLowerCase();
    for (const plat of SITEMAP_PLATFORMS) {
      if (lowerPlat.includes(plat.toLowerCase())) {
        const prev = platformLatest.get(plat) ?? "";
        if (!prev || mod > prev) platformLatest.set(plat, mod);
      }
    }
  }

  const urls = [
    ...localizedUrlNodes(origin, "/", latestMod, "daily", "1.0"),
    ...localizedUrlNodes(origin, "/catalog", latestMod, "daily", "0.9"),
    ...localizedUrlNodes(origin, "/collections", latest(collectionRows), "weekly", "0.85"),
    ...localizedUrlNodes(origin, "/compare", "", "weekly", "0.6"),
    ...localizedUrlNodes(origin, "/about", "", "monthly", "0.4"),
    ...comparisons,
    ...collectionRows.flatMap((col) =>
      localizedUrlNodes(origin, `/collections/${encodeURIComponent(col.slug)}`, col.updatedAt, "weekly", "0.8"),
    ),
    ...Array.from(categoryMeta.entries())
      .filter(([, meta]) => meta.count >= THIN_CATEGORY_THRESHOLD)
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([cat, meta]) => {
        const relativePath = buildCatalogUrl("", { category: cat }, "en");
        return localizedUrlNodes(origin, relativePath, meta.latest, "weekly", "0.75");
      }),
    ...SITEMAP_PLATFORMS.filter((plat) => platformLatest.has(plat)).flatMap((plat) => {
      const relativePath = buildCatalogUrl("", { platform: plat }, "en");
      return localizedUrlNodes(origin, relativePath, platformLatest.get(plat)!, "weekly", "0.7");
    }),
    ...rows.flatMap((row) => {
      const mod = row.updatedAt ? new Date(row.updatedAt).toISOString() : "";
      return localizedUrlNodes(origin, `/software/${encodeURIComponent(row.slug)}`, mod, "weekly", "0.8");
    }),
  ];

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");

  return new Response(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=86400",
    },
  });
});
