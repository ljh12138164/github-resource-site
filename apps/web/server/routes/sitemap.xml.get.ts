import { asc, eq } from "drizzle-orm";
import { defineHandler } from "nitro";
import { db, software } from "@openpick/server-core/db";
import { resolvePublicOrigin } from "../public-origin.ts";

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  let rows: Array<{ slug: string; updatedAt: string }> = [];
  try {
    rows = await db()
      .select({ slug: software.slug, updatedAt: software.updatedAt })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(asc(software.id));
  } catch {
    // Fallback to homepage-only sitemap if DB is temporarily unavailable.
  }

  const nowIso = new Date().toISOString();
  const latestMod = rows.reduce((max, r) => {
    const iso = r.updatedAt ? new Date(r.updatedAt).toISOString() : "";
    return iso > max ? iso : max;
  }, "") || nowIso;

  const urls = [
    `  <url>\n    <loc>${escapeXml(origin)}/</loc>\n    <lastmod>${latestMod}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>1.0</priority>\n  </url>`,
    `  <url>\n    <loc>${escapeXml(origin)}/catalog</loc>\n    <lastmod>${latestMod}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.9</priority>\n  </url>`,
    ...rows.map((row) => {
      const mod = row.updatedAt ? new Date(row.updatedAt).toISOString() : nowIso;
      return `  <url>\n    <loc>${escapeXml(`${origin}/software/${encodeURIComponent(row.slug)}`)}</loc>\n    <lastmod>${mod}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>`;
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
      "Cache-Control": "public, max-age=1800",
    },
  });
});
