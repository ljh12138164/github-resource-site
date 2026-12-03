import { asc, eq } from "drizzle-orm";
import { defineHandler } from "nitro";
import { db, software } from "@openpick/server-core/db";
import { queryCollections } from "../catalog-queries.ts";
import { resolvePublicOrigin } from "../public-origin.ts";
import { buildCatalogUrl } from "../../src/lib/seo.ts";

const SITEMAP_PLATFORMS = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function urlNode(loc: string, lastmod: string, changefreq: string, priority: string): string {
  return `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
}

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  let rows: Array<{ slug: string; category: string; platform: string; updatedAt: string }> = [];
  let collectionRows: Array<{ slug: string; updatedAt: string }> = [];
  try {
    const [softwareRows, cols] = await Promise.all([
      db()
        .select({
          slug: software.slug,
          category: software.category,
          platform: software.platform,
          updatedAt: software.updatedAt,
        })
        .from(software)
        .where(eq(software.published, true))
        .orderBy(asc(software.id)),
      queryCollections(),
    ]);
    rows = softwareRows;
    collectionRows = cols.map((col) => ({ slug: col.slug, updatedAt: col.updatedAt }));
  } catch {
    return new Response("Sitemap temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "60" },
    });
  }

  const nowIso = new Date().toISOString();
  const latestMod =
    rows.reduce((max, r) => {
      const iso = r.updatedAt ? new Date(r.updatedAt).toISOString() : "";
      return iso > max ? iso : max;
    }, "") || nowIso;

  const categoryLatest = new Map<string, string>();
  const platformLatest = new Map<string, string>();
  for (const row of rows) {
    const mod = row.updatedAt ? new Date(row.updatedAt).toISOString() : nowIso;
    if (row.category) {
      const prev = categoryLatest.get(row.category) ?? "";
      if (mod > prev) categoryLatest.set(row.category, mod);
    }
    const lowerPlat = (row.platform ?? "").toLowerCase();
    for (const plat of SITEMAP_PLATFORMS) {
      if (lowerPlat.includes(plat.toLowerCase())) {
        const prev = platformLatest.get(plat) ?? "";
        if (mod > prev) platformLatest.set(plat, mod);
      }
    }
  }

  const urls = [
    urlNode(`${origin}/`, latestMod, "daily", "1.0"),
    urlNode(`${origin}/catalog`, latestMod, "daily", "0.9"),
    urlNode(`${origin}/collections`, latestMod, "weekly", "0.85"),
    urlNode(`${origin}/compare`, latestMod, "weekly", "0.6"),
    urlNode(`${origin}/about`, latestMod, "monthly", "0.4"),
    ...collectionRows.map((col) => {
      const mod = col.updatedAt ? new Date(col.updatedAt).toISOString() : latestMod;
      return urlNode(`${origin}/collections/${encodeURIComponent(col.slug)}`, mod, "weekly", "0.8");
    }),
    ...Array.from(categoryLatest.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cat, mod]) => urlNode(buildCatalogUrl(origin, { category: cat }), mod, "weekly", "0.7")),
    ...SITEMAP_PLATFORMS.filter((plat) => platformLatest.has(plat)).map((plat) =>
      urlNode(buildCatalogUrl(origin, { platform: plat }), platformLatest.get(plat)!, "weekly", "0.7"),
    ),
    ...rows.map((row) => {
      const mod = row.updatedAt ? new Date(row.updatedAt).toISOString() : nowIso;
      return urlNode(`${origin}/software/${encodeURIComponent(row.slug)}`, mod, "weekly", "0.8");
    }),
  ];

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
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
