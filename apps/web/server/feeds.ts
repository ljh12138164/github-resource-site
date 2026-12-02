import { desc, eq } from "drizzle-orm";
import { db, software } from "@openpick/server-core/db";

export interface FeedEntry {
  slug: string;
  name: string;
  summary: string;
  category: string;
  tags: string[];
  platform: string;
  version: string;
  license: string;
  stars: number;
  repositoryUrl: string;
  releaseNotesSummary: string;
  releaseNotesVersion?: string;
  xunleiUrl: string;
  baiduUrl: string;
  pan123Url: string;
  updatedAt: string;
}

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function safeIsoDate(raw: string | null | undefined, fallback: Date): Date {
  if (!raw) return fallback;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? fallback : new Date(ms);
}

function buildEntrySummaryText(item: FeedEntry): string {
  const mirrors: string[] = [];
  if (item.xunleiUrl) mirrors.push("迅雷网盘");
  if (item.baiduUrl) mirrors.push("百度网盘");
  if (item.pan123Url) mirrors.push("123云盘");
  const mirrorText = mirrors.length ? `国内高速网盘：${mirrors.join(" / ")}` : "GitHub 官方源直链";
  const parts = [
    item.summary,
    `版本：${item.version} | 适用平台：${item.platform} | 开源协议：${item.license}${item.stars > 0 ? ` | Stars：${item.stars}` : ""}`,
    `下载渠道：${mirrorText}`,
  ];
  if (
    item.releaseNotesSummary.trim() &&
    (!item.releaseNotesVersion || item.releaseNotesVersion === item.version)
  ) {
    parts.push(`版本更新亮点：\n${item.releaseNotesSummary.trim()}`);
  }
  return parts.join("\n\n");
}

export async function queryRecentFeedEntries(limit = 50): Promise<FeedEntry[]> {
  try {
    return await db()
      .select({
        slug: software.slug,
        name: software.name,
        summary: software.summary,
        category: software.category,
        tags: software.tags,
        platform: software.platform,
        version: software.version,
        license: software.license,
        stars: software.stars,
        repositoryUrl: software.repositoryUrl,
        releaseNotesSummary: software.releaseNotesSummary,
        releaseNotesVersion: software.releaseNotesVersion,
        xunleiUrl: software.xunleiUrl,
        baiduUrl: software.baiduUrl,
        pan123Url: software.pan123Url,
        updatedAt: software.updatedAt,
      })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(desc(software.updatedAt), desc(software.id))
      .limit(limit);
  } catch {
    return [];
  }
}

export function buildRssXml(origin: string, entries: readonly FeedEntry[]): string {
  const now = new Date();
  const latestDate = entries.length ? safeIsoDate(entries[0]?.updatedAt, now) : now;
  const itemsXml = entries.map((item) => {
    const link = `${origin}/software/${encodeURIComponent(item.slug)}`;
    const pubDate = safeIsoDate(item.updatedAt, now).toUTCString();
    const title = `${item.name} ${item.version} — ${item.category}`;
    const desc = buildEntrySummaryText(item);
    const categories = Array.from(new Set([item.category, ...(item.tags ?? [])])).filter(Boolean);
    const catNodes = categories.map((cat) => `      <category>${escapeXml(cat)}</category>`).join("\n");
    return [
      "    <item>",
      `      <title>${escapeXml(title)}</title>`,
      `      <link>${escapeXml(link)}</link>`,
      `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
      `      <pubDate>${pubDate}</pubDate>`,
      `      <description>${escapeXml(desc)}</description>`,
      catNodes,
      "    </item>",
    ]
      .filter(Boolean)
      .join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    "    <title>软架 SoftRack · 开源软件精选</title>",
    `    <link>${escapeXml(`${origin}/`)}</link>`,
    `    <atom:link href="${escapeXml(`${origin}/rss.xml`)}" rel="self" type="application/rss+xml" />`,
    "    <description>精选持续维护的 GitHub 开源桌面与跨平台软件，提供中文导读、版本更新日志与国内网盘高速下载。</description>",
    "    <language>zh-CN</language>",
    `    <lastBuildDate>${latestDate.toUTCString()}</lastBuildDate>`,
    "    <ttl>30</ttl>",
    ...itemsXml,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

export function buildAtomXml(origin: string, entries: readonly FeedEntry[]): string {
  const now = new Date();
  const latestDate = entries.length ? safeIsoDate(entries[0]?.updatedAt, now) : now;
  const entryNodes = entries.map((item) => {
    const link = `${origin}/software/${encodeURIComponent(item.slug)}`;
    const updated = safeIsoDate(item.updatedAt, now).toISOString();
    const title = `${item.name} ${item.version} — ${item.category}`;
    const summary = buildEntrySummaryText(item);
    const categories = Array.from(new Set([item.category, ...(item.tags ?? [])])).filter(Boolean);
    const catNodes = categories
      .map((cat) => `    <category term="${escapeXml(cat)}" />`)
      .join("\n");
    return [
      "  <entry>",
      `    <id>${escapeXml(link)}</id>`,
      `    <title>${escapeXml(title)}</title>`,
      `    <link href="${escapeXml(link)}" rel="alternate" type="text/html" />`,
      `    <updated>${updated}</updated>`,
      `    <summary type="text">${escapeXml(summary)}</summary>`,
      catNodes,
      "  </entry>",
    ]
      .filter(Boolean)
      .join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-CN">',
    `  <id>${escapeXml(`${origin}/`)}</id>`,
    "  <title>软架 SoftRack · 开源软件精选</title>",
    "  <subtitle>精选持续维护的 GitHub 开源桌面与跨平台软件，提供中文导读、版本更新日志与国内网盘高速下载。</subtitle>",
    `  <link href="${escapeXml(`${origin}/atom.xml`)}" rel="self" type="application/atom+xml" />`,
    `  <link href="${escapeXml(`${origin}/`)}" rel="alternate" type="text/html" />`,
    `  <updated>${latestDate.toISOString()}</updated>`,
    ...entryNodes,
    "</feed>",
    "",
  ].join("\n");
}
