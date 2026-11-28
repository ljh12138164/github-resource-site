import { desc, eq } from "drizzle-orm";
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
  let rows: Array<{
    slug: string;
    name: string;
    summary: string;
    category: string;
    platform: string;
    version: string;
    license: string;
    updatedAt: string;
  }> = [];

  try {
    rows = await db()
      .select({
        slug: software.slug,
        name: software.name,
        summary: software.summary,
        category: software.category,
        platform: software.platform,
        version: software.version,
        license: software.license,
        updatedAt: software.updatedAt,
      })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(desc(software.updatedAt), desc(software.id))
      .limit(30);
  } catch {
    // Fallback to empty RSS channel if DB is temporarily unavailable.
  }

  const lastBuildDate =
    rows[0]?.updatedAt && !Number.isNaN(Date.parse(rows[0].updatedAt))
      ? new Date(rows[0].updatedAt).toUTCString()
      : new Date().toUTCString();

  const itemsXml = rows.map((row) => {
    const link = `${origin}/software/${encodeURIComponent(row.slug)}`;
    const pubDate =
      row.updatedAt && !Number.isNaN(Date.parse(row.updatedAt))
        ? new Date(row.updatedAt).toUTCString()
        : lastBuildDate;
    const descText = `${row.summary}（版本：${row.version} · 系统：${row.platform} · 协议：${row.license}）`;
    return [
      "    <item>",
      `      <title>${escapeXml(`${row.name} ${row.version}`)}</title>`,
      `      <link>${escapeXml(link)}</link>`,
      `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
      `      <pubDate>${pubDate}</pubDate>`,
      `      <category>${escapeXml(row.category)}</category>`,
      `      <description>${escapeXml(descText)}</description>`,
      "    </item>",
    ].join("\n");
  });

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    "    <title>OpenPick · 开源软件精选</title>",
    `    <link>${escapeXml(`${origin}/`)}</link>`,
    `    <atom:link href="${escapeXml(`${origin}/rss.xml`)}" rel="self" type="application/rss+xml" />`,
    "    <description>GitHub 持续维护的高质量开源桌面与跨平台软件中文介绍与国内高速下载</description>",
    "    <language>zh-CN</language>",
    `    <lastBuildDate>${lastBuildDate}</lastBuildDate>`,
    ...itemsXml,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");

  return new Response(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=3600",
    },
  });
});
