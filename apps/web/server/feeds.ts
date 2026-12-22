import { desc, eq } from "drizzle-orm";
import {
  getFeedHref,
  isChineseLocale,
  LOCALE_CONFIGS,
  localizePathname,
  type SupportedLocale,
} from "@openpick/shared/i18n";
import { getCategoryLabel, type SoftwareTranslations } from "@openpick/shared/software";
import { formatLicenseText, formatPlatformText, getTagLabel } from "@openpick/shared/taxonomy-i18n";
import { db, software } from "@openpick/server-core/db";
import type { WeeklyArchiveEntry } from "@openpick/server-core/weekly-store";
import { resolveLocalizedSummary } from "./catalog-queries.ts";

export interface FeedEntry {
  slug: string;
  name: string;
  displayName?: string;
  summary: string;
  description?: string;
  category: string;
  tags: string[];
  platform: string;
  version: string;
  license: string;
  stars: number;
  repositoryUrl: string;
  releaseNotesSummary: string;
  releaseNotesVersion?: string;
  translations?: SoftwareTranslations;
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

const FEED_CHANNEL_COPY: Record<
  SupportedLocale,
  {
    title: string;
    description: string;
    version: string;
    platforms: string;
    license: string;
    officialSource: string;
    highlights: string;
  }
> = {
  zh: {
    title: "软架 SoftRack · 开源软件精选",
    description: "精选持续维护的 GitHub 开源桌面与跨平台软件，提供中文导读、版本更新日志与 GitHub 官方下载入口。",
    version: "版本",
    platforms: "适用平台",
    license: "开源协议",
    officialSource: "官方源码",
    highlights: "版本更新亮点",
  },
  en: {
    title: "SoftRack · Open-Source Software Directory",
    description: "Curated GitHub open-source desktop and cross-platform software with AI capability briefs, release notes, and official binaries.",
    version: "Version",
    platforms: "Platforms",
    license: "License",
    officialSource: "Official Source",
    highlights: "Release Highlights",
  },
  ja: {
    title: "SoftRack · オープンソースソフトウェア厳選集",
    description: "GitHub で継続保守されている高品質オープンソースアプリのAI概要、リリースハイライト、公式配布リンクを配信。",
    version: "バージョン",
    platforms: "対応OS",
    license: "ライセンス",
    officialSource: "公式リポジトリ",
    highlights: "更新ハイライト",
  },
  ko: {
    title: "SoftRack · 오픈소스 소프트웨어 큐레이션",
    description: "GitHub에서 활발히 유지보수되는 오픈소스 데스크톱·크로스 플랫폼 앱의 AI 요약과 릴리스 노트를 제공합니다.",
    version: "버전",
    platforms: "지원 플랫폼",
    license: "라이선스",
    officialSource: "공식 저장소",
    highlights: "주요 변경 사항",
  },
  es: {
    title: "SoftRack · Directorio Open Source",
    description: "Software abierto de GitHub con resúmenes técnicos de IA, notas de lanzamiento y enlaces oficiales.",
    version: "Versión",
    platforms: "Plataformas",
    license: "Licencia",
    officialSource: "Repositorio oficial",
    highlights: "Novedades de versión",
  },
  de: {
    title: "SoftRack · Open-Source-Software-Verzeichnis",
    description: "Kuratierte Open-Source-Desktop- und Cross-Platform-Tools von GitHub mit KI-Kurzbeschreibungen und Release-Highlights.",
    version: "Version",
    platforms: "Plattformen",
    license: "Lizenz",
    officialSource: "Offizielles Repo",
    highlights: "Release-Highlights",
  },
};

function buildEntrySummaryText(item: FeedEntry, locale: SupportedLocale): string {
  const isZh = isChineseLocale(locale);
  const copy = FEED_CHANNEL_COPY[locale] ?? FEED_CHANNEL_COPY.en;
  const summaryText = resolveLocalizedSummary(
    {
      summary: item.summary,
      description: item.description,
      category: item.category,
      platform: item.platform,
      translations: item.translations,
    },
    locale,
  );
  const localizedReleaseNotesSummary =
    item.translations?.[locale]?.releaseNotesSummary?.trim() ||
    (isZh ? item.releaseNotesSummary.trim() : "");
  const effectiveNotesVersion =
    item.translations?.[locale]?.releaseNotesVersion || item.releaseNotesVersion;
  const hasCurrentReleaseNotes =
    Boolean(localizedReleaseNotesSummary) &&
    (!effectiveNotesVersion || effectiveNotesVersion === item.version);

  const parts: string[] = [summaryText];

  if (isZh) {
    parts.push(
      `版本：${item.version} | 适用平台：${item.platform} | 开源协议：${item.license}${item.stars > 0 ? ` | Stars：${item.stars}` : ""}`,
      "下载渠道：GitHub 官方源直链",
    );
    if (hasCurrentReleaseNotes) {
      parts.push(`版本更新亮点：\n${localizedReleaseNotesSummary}`);
    }
  } else {
    parts.push(
      `${copy.version}: ${item.version} | ${copy.platforms}: ${formatPlatformText(item.platform, locale)} | ${copy.license}: ${formatLicenseText(item.license, locale)}${item.stars > 0 ? ` | Stars: ${item.stars}` : ""}`,
      `${copy.officialSource}: ${item.repositoryUrl}`,
    );
    if (hasCurrentReleaseNotes) {
      parts.push(`${copy.highlights}:\n${localizedReleaseNotesSummary}`);
    }
  }

  return parts.join("\n\n");
}

export async function queryRecentFeedEntries(
  limit = 50,
): Promise<FeedEntry[]> {
  try {
    const rows = await db()
      .select({
        slug: software.slug,
        name: software.name,
        displayName: software.displayName,
        summary: software.summary,
        description: software.description,
        category: software.category,
        tags: software.tags,
        platform: software.platform,
        version: software.version,
        license: software.license,
        stars: software.stars,
        repositoryUrl: software.repositoryUrl,
        releaseNotesSummary: software.releaseNotesSummary,
        releaseNotesVersion: software.releaseNotesVersion,
        translations: software.translations,
        updatedAt: software.updatedAt,
      })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(desc(software.updatedAt), desc(software.id))
      .limit(limit);

    return rows.map((row) => ({
      ...row,
      displayName: row.displayName ?? undefined,
      translations: (row.translations as SoftwareTranslations | null) ?? undefined,
    }));
  } catch {
    return [];
  }
}

export function buildRssXml(
  origin: string,
  entries: readonly FeedEntry[],
  locale: SupportedLocale = "zh",
): string {
  const copy = FEED_CHANNEL_COPY[locale] ?? FEED_CHANNEL_COPY.en;
  const now = new Date();
  const latestDate = entries.length ? safeIsoDate(entries[0]?.updatedAt, now) : now;
  const selfUrl = `${origin}${getFeedHref("rss", locale)}`;
  const siteLink = `${origin}${localizePathname("/", locale)}`;

  const itemsXml = entries.map((item) => {
    const appName = item.displayName?.trim() || item.name;
    const link = `${origin}${localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale)}`;
    const pubDate = safeIsoDate(item.updatedAt, now).toUTCString();
    const catLabel = getCategoryLabel(item.category, locale);
    const title = `${appName} ${item.version} — ${catLabel}`;
    const desc = buildEntrySummaryText(item, locale);
    const categories = Array.from(
      new Set([catLabel, ...(item.tags ?? []).map((tag) => getTagLabel(tag, locale))]),
    ).filter(Boolean);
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
    `    <title>${escapeXml(copy.title)}</title>`,
    `    <link>${escapeXml(siteLink)}</link>`,
    `    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml" />`,
    `    <description>${escapeXml(copy.description)}</description>`,
    `    <language>${LOCALE_CONFIGS[locale].htmlLang}</language>`,
    `    <lastBuildDate>${latestDate.toUTCString()}</lastBuildDate>`,
    "    <ttl>30</ttl>",
    ...itemsXml,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

export function buildAtomXml(
  origin: string,
  entries: readonly FeedEntry[],
  locale: SupportedLocale = "zh",
): string {
  const copy = FEED_CHANNEL_COPY[locale] ?? FEED_CHANNEL_COPY.en;
  const now = new Date();
  const latestDate = entries.length ? safeIsoDate(entries[0]?.updatedAt, now) : now;
  const selfUrl = `${origin}${getFeedHref("atom", locale)}`;
  const siteLink = `${origin}${localizePathname("/", locale)}`;

  const entryNodes = entries.map((item) => {
    const appName = item.displayName?.trim() || item.name;
    const link = `${origin}${localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale)}`;
    const updated = safeIsoDate(item.updatedAt, now).toISOString();
    const catLabel = getCategoryLabel(item.category, locale);
    const title = `${appName} ${item.version} — ${catLabel}`;
    const summary = buildEntrySummaryText(item, locale);
    const categories = Array.from(
      new Set([catLabel, ...(item.tags ?? []).map((tag) => getTagLabel(tag, locale))]),
    ).filter(Boolean);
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
    `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${LOCALE_CONFIGS[locale].htmlLang}">`,
    `  <id>${escapeXml(siteLink)}</id>`,
    `  <title>${escapeXml(copy.title)}</title>`,
    `  <subtitle>${escapeXml(copy.description)}</subtitle>`,
    `  <link href="${escapeXml(selfUrl)}" rel="self" type="application/atom+xml" />`,
    `  <link href="${escapeXml(siteLink)}" rel="alternate" type="text/html" />`,
    `  <updated>${latestDate.toISOString()}</updated>`,
    ...entryNodes,
    "</feed>",
    "",
  ].join("\n");
}

const WEEKLY_FEED_TITLES: Record<SupportedLocale, { title: string; desc: string }> = {
  zh: { title: "软架 SoftRack · 开源软件周刊", desc: "每周汇总仍公开且通过审核的 GitHub 日榜开源软件与新收录。" },
  en: { title: "SoftRack · Weekly Open-Source Digest", desc: "Weekly roundup of reviewed GitHub trending open-source software and new additions." },
  ja: { title: "SoftRack · オープンソース週報", desc: "毎週の GitHub トレンドから審査済みオープンソースソフトを厳選して配信します。" },
  ko: { title: "SoftRack · 오픈소스 주간 요약", desc: "매주 검토를 통과한 GitHub 트렌딩 오픈소스 소프트웨어와 신규 항목을 정리합니다." },
  es: { title: "SoftRack · Resumen Semanal Open Source", desc: "Resumen semanal de software libre revisado en las tendencias de GitHub." },
  de: { title: "SoftRack · Open-Source-Wochenübersicht", desc: "Wöchentliche Übersicht geprüfter Open-Source-Software aus den GitHub-Trends." },
};

export function buildWeeklyRssXml(
  origin: string,
  entries: readonly WeeklyArchiveEntry[],
  locale: SupportedLocale = "en",
): string {
  const copy = WEEKLY_FEED_TITLES[locale] ?? WEEKLY_FEED_TITLES.en;
  const now = new Date();
  const latestDate = entries.length ? safeIsoDate(entries[0]?.publishedAt, now) : now;
  const langSuffix = locale === "en" ? "" : `?lang=${locale}`;
  const selfUrl = `${origin}/weekly/rss.xml${langSuffix}`;
  const archiveLink = `${origin}${localizePathname("/weekly", locale)}`;
  const itemsXml = entries.map((item) => {
    const link = `${origin}${localizePathname(`/weekly/${encodeURIComponent(item.weekStart)}`, locale)}`;
    return [
      "    <item>",
      `      <title>${escapeXml(item.title)}</title>`,
      `      <link>${escapeXml(link)}</link>`,
      `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
      `      <pubDate>${safeIsoDate(item.publishedAt, now).toUTCString()}</pubDate>`,
      `      <description>${escapeXml(item.intro)}</description>`,
      "    </item>",
    ].join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(copy.title)}</title>`,
    `    <link>${escapeXml(archiveLink)}</link>`,
    `    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml" />`,
    `    <description>${escapeXml(copy.desc)}</description>`,
    `    <language>${LOCALE_CONFIGS[locale].htmlLang}</language>`,
    `    <lastBuildDate>${latestDate.toUTCString()}</lastBuildDate>`,
    ...itemsXml,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

export function buildWeeklyAtomXml(
  origin: string,
  entries: readonly WeeklyArchiveEntry[],
  locale: SupportedLocale = "en",
): string {
  const copy = WEEKLY_FEED_TITLES[locale] ?? WEEKLY_FEED_TITLES.en;
  const now = new Date();
  const latestDate = entries.length ? safeIsoDate(entries[0]?.publishedAt, now) : now;
  const langSuffix = locale === "en" ? "" : `?lang=${locale}`;
  const selfUrl = `${origin}/weekly/atom.xml${langSuffix}`;
  const archiveLink = `${origin}${localizePathname("/weekly", locale)}`;
  const entryNodes = entries.map((item) => {
    const link = `${origin}${localizePathname(`/weekly/${encodeURIComponent(item.weekStart)}`, locale)}`;
    return [
      "  <entry>",
      `    <id>${escapeXml(link)}</id>`,
      `    <title>${escapeXml(item.title)}</title>`,
      `    <link href="${escapeXml(link)}" rel="alternate" type="text/html" />`,
      `    <updated>${safeIsoDate(item.publishedAt, now).toISOString()}</updated>`,
      `    <summary type="text">${escapeXml(item.intro)}</summary>`,
      "  </entry>",
    ].join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${LOCALE_CONFIGS[locale].htmlLang}">`,
    `  <id>${escapeXml(archiveLink)}</id>`,
    `  <title>${escapeXml(copy.title)}</title>`,
    `  <subtitle>${escapeXml(copy.desc)}</subtitle>`,
    `  <link href="${escapeXml(selfUrl)}" rel="self" type="application/atom+xml" />`,
    `  <link href="${escapeXml(archiveLink)}" rel="alternate" type="text/html" />`,
    `  <updated>${latestDate.toISOString()}</updated>`,
    ...entryNodes,
    "</feed>",
    "",
  ].join("\n");
}
