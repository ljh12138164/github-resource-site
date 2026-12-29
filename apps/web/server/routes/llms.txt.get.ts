import { asc, desc, eq } from "drizzle-orm";
import { defineHandler } from "nitro";
import {
  getFeedHref,
  getLocaleQuerySuffix,
  isChineseLocale,
  LOCALE_CONFIGS,
  localizePathname,
  resolveLocale,
  type SupportedLocale,
} from "@openpick/shared/i18n";
import { getCategoryLabel } from "@openpick/shared/software";
import { formatLicenseText, formatPlatformText } from "@openpick/shared/taxonomy-i18n";
import { db, software } from "@openpick/server-core/db";
import {
  localizedSummaryProjection,
  queryAvailableCuratedComparisons,
  queryCatalogStats,
  queryCategoryCounts,
  queryCollections,
  resolveLocalizedSummary,
} from "../catalog-queries.ts";
import { resolvePublicOrigin } from "../public-origin.ts";
import { buildCatalogUrl } from "../../src/lib/seo.ts";
import { buildCompareHref } from "../../src/lib/compare-url.ts";

interface LlmsCopy {
  title: string;
  intro: string;
  keyEntriesHeading: string;
  homeLabel: string;
  homeDesc: string;
  catalogLabel: string;
  catalogDesc: string;
  collectionsLabel: string;
  collectionsDesc: string;
  compareLabel: string;
  compareDesc: string;
  llmsFullLabel: string;
  llmsFullDesc: string;
  rssLabel: string;
  rssDesc: string;
  atomLabel: string;
  atomDesc: string;
  sitemapLabel: string;
  sitemapDesc: string;
  collectionsHeading: string;
  categoriesHeading: string;
  featuredHeading: string;
  networkHeading: string;
  unitApps: (n: number) => string;
}

const LLMS_COPY: Record<SupportedLocale, LlmsCopy> = {
  zh: {
    title: "# 软架 SoftRack · 开源软件精选",
    intro:
      "> 软架（SoftRack）精选 GitHub 上持续维护的高质量开源桌面与跨平台软件，提供中文 AI 概要、原版 README、多平台架构安装包直链、官方 SHA-256 校验值。",
    keyEntriesHeading: "## 核心入口",
    homeLabel: "首页精选",
    homeDesc: "热门高星开源软件推荐与系统平台导航",
    catalogLabel: "全部开源软件目录",
    catalogDesc: "支持按分类、平台、标签筛选的完整软件库",
    collectionsLabel: "开源平替与装机合集",
    collectionsDesc: "按商业软件平替与装机场景整理的精选专题",
    compareLabel: "软件横向对比工具",
    compareDesc: "任选 2–3 款开源软件并排对比核心指标",
    llmsFullLabel: "完整目录纯文本（LLMs Full）",
    llmsFullDesc: "包含全部已收录开源软件名称、版本、平台、协议与仓库链接的完整清单",
    rssLabel: "RSS 更新订阅",
    rssDesc: "最新收录与版本更新的开源软件 RSS 2.0 订阅源",
    atomLabel: "Atom 更新订阅",
    atomDesc: "最新收录与版本更新的开源软件 Atom 1.0 订阅源",
    sitemapLabel: "XML Sitemap",
    sitemapDesc: "搜索引擎站点地图（含多语言 hreflang）",
    collectionsHeading: "## 开源平替与装机合集",
    categoriesHeading: "## 主要分类",
    featuredHeading: "## 高星代表软件（Top 30）",
    networkHeading: "## 关联站点（ljhboard.cn）",
    unitApps: (n) => `${n} 款`,
  },
  en: {
    title: "# SoftRack · Open-Source Software Directory",
    intro:
      "> SoftRack curates actively maintained open-source desktop and cross-platform software on GitHub, providing structured AI capability briefs, original READMEs, supported CPU architectures, SHA-256 verification guidance, and direct upstream release links.",
    keyEntriesHeading: "## Key Entry Points",
    homeLabel: "Home",
    homeDesc: "Featured open-source projects, curated collections, and category navigation",
    catalogLabel: "Full Software Catalog",
    catalogDesc: "Filter every indexed repository by category, platform, and topic tags",
    collectionsLabel: "Collections & Alternatives",
    collectionsDesc: "Open-source alternatives to commercial software and starter bundles",
    compareLabel: "Side-by-Side Compare",
    compareDesc: "Compare 2–3 open-source apps across stars, cadence, licenses, and installers",
    llmsFullLabel: "Full Catalog Plaintext (LLMs Full)",
    llmsFullDesc: "Complete index of every published open-source entry",
    rssLabel: "RSS Feed",
    rssDesc: "Latest open-source software releases (RSS 2.0)",
    atomLabel: "Atom Feed",
    atomDesc: "Latest open-source software releases (Atom 1.0)",
    sitemapLabel: "XML Sitemap",
    sitemapDesc: "Multilingual sitemap with hreflang alternates",
    collectionsHeading: "## Curated Alternatives & Collections",
    categoriesHeading: "## Primary Categories",
    featuredHeading: "## Top Starred Projects (Top 30)",
    networkHeading: "## Network Sites (ljhboard.cn)",
    unitApps: (n) => `${n} apps`,
  },
  ja: {
    title: "# SoftRack · オープンソースソフトウェア厳選ディレクトリ",
    intro:
      "> SoftRack は GitHub で継続保守されている高品質オープンソースソフトウェアを整理し、AI機能概要、対応OS・アーキテクチャ別インストーラー、SHA-256 検証情報、公式リリースの直リンクを提供します。",
    keyEntriesHeading: "## 主要エントリポイント",
    homeLabel: "ホーム",
    homeDesc: "注目のオープンソースソフトとカテゴリ案内",
    catalogLabel: "ソフトウェア全カタログ",
    catalogDesc: "カテゴリ・OS・タグで絞り込める完全一覧",
    collectionsLabel: "商用ソフト代替・厳選コレクション",
    collectionsDesc: "用途別・商用ソフト代替のキュレーション特集",
    compareLabel: "並列比較ツール",
    compareDesc: "最大3アプリの Star・更新頻度・ライセンス・配布形式を比較",
    llmsFullLabel: "完全テキスト索引（LLMs Full）",
    llmsFullDesc: "掲載中すべてのソフトウェア情報・公式URLの完全リスト",
    rssLabel: "RSS フィード",
    rssDesc: "最新リリース・追加ソフトの RSS 2.0 配信",
    atomLabel: "Atom フィード",
    atomDesc: "最新リリース・追加ソフトの Atom 1.0 配信",
    sitemapLabel: "XML サイトマップ",
    sitemapDesc: "多言語 hreflang 対応サイトマップ",
    collectionsHeading: "## 特集コレクション・代替リスト",
    categoriesHeading: "## 主要カテゴリ",
    featuredHeading: "## 注目プロジェクト（Top 30）",
    networkHeading: "## 関連サイト（ljhboard.cn）",
    unitApps: (n) => `${n} 件`,
  },
  ko: {
    title: "# SoftRack · 오픈소스 소프트웨어 디렉토리",
    intro:
      "> SoftRack은 GitHub에서 꾸준히 유지보수되는 고품질 오픈소스 데스크톱 및 크로스 플랫폼 앱을 선별해 AI 요약, 지원 아키텍처, SHA-256 체크섬 안내 및 공식 GitHub 릴리스 링크를 제공합니다.",
    keyEntriesHeading: "## 주요 메뉴",
    homeLabel: "홈",
    homeDesc: "인기 오픈소스 추천 및 플랫폼별 탐색",
    catalogLabel: "전체 소프트웨어 카탈로그",
    catalogDesc: "카테고리·플랫폼·태그별 검색 및 필터",
    collectionsLabel: "상용 대안 및 테마 컬렉션",
    collectionsDesc: "상용 프로그램 대체 오픈소스 및 추천 묶음",
    compareLabel: "나란히 비교하기",
    compareDesc: "2~3개 프로젝트의 Star, 라이선스, 설치 패키지 비교",
    llmsFullLabel: "전체 목록 텍스트 (LLMs Full)",
    llmsFullDesc: "등록된 모든 오픈소스 프로젝트 전체 인덱스",
    rssLabel: "RSS 피드",
    rssDesc: "최신 릴리스 및 신규 등록 RSS 2.0 피드",
    atomLabel: "Atom 피드",
    atomDesc: "최신 릴리스 및 신규 등록 Atom 1.0 피드",
    sitemapLabel: "XML 사이트맵",
    sitemapDesc: "다국어 hreflang 지원 사이트맵",
    collectionsHeading: "## 선별 컬렉션 및 대안 모음",
    categoriesHeading: "## 주요 카테고리",
    featuredHeading: "## 인기 프로젝트 (Top 30)",
    networkHeading: "## 관련 사이트 (ljhboard.cn)",
    unitApps: (n) => `${n}개`,
  },
  es: {
    title: "# SoftRack · Directorio de Software Open Source",
    intro:
      "> SoftRack recopila aplicaciones abiertas activas en GitHub con resúmenes técnicos de IA, arquitecturas compatibles, verificación SHA-256 y enlaces directos a lanzamientos oficiales.",
    keyEntriesHeading: "## Accesos Principales",
    homeLabel: "Inicio",
    homeDesc: "Proyectos destacados, colecciones y categorías",
    catalogLabel: "Catálogo Completo",
    catalogDesc: "Filtra todos los repositorios por categoría, sistema operativo y etiquetas",
    collectionsLabel: "Colecciones y Alternativas",
    collectionsDesc: "Alternativas abiertas a software propietario y selecciones iniciales",
    compareLabel: "Comparador",
    compareDesc: "Compara de 2 a 3 aplicaciones por estrellas, licencias e instaladores",
    llmsFullLabel: "Índice Completo en Texto (LLMs Full)",
    llmsFullDesc: "Listado completo con versión, sistemas, licencia y enlace a GitHub",
    rssLabel: "Fuente RSS",
    rssDesc: "Novedades y versiones recientes en formato RSS 2.0",
    atomLabel: "Fuente Atom",
    atomDesc: "Novedades y versiones recientes en formato Atom 1.0",
    sitemapLabel: "Sitemap XML",
    sitemapDesc: "Mapa del sitio multilingüe con hreflang",
    collectionsHeading: "## Colecciones y Alternativas Curadas",
    categoriesHeading: "## Categorías Principales",
    featuredHeading: "## Proyectos Destacados (Top 30)",
    networkHeading: "## Red de Sitios (ljhboard.cn)",
    unitApps: (n) => `${n} apps`,
  },
  de: {
    title: "# SoftRack · Open-Source-Software-Verzeichnis",
    intro:
      "> SoftRack kuratiert aktiv gepflegte Open-Source-Desktop- und Cross-Platform-Software auf GitHub inklusive KI-Kurzbeschreibungen, unterstützter Architekturen, SHA-256-Hinweisen und direkter Release-Links.",
    keyEntriesHeading: "## Wichtige Einstiege",
    homeLabel: "Startseite",
    homeDesc: "Ausgewählte Open-Source-Projekte, Sammlungen und Kategorien",
    catalogLabel: "Gesamtkatalog",
    catalogDesc: "Alle Einträge nach Kategorie, Betriebssystem und Themen filtern",
    collectionsLabel: "Sammlungen & Alternativen",
    collectionsDesc: "Open-Source-Alternativen zu kommerzieller Software und Starter-Stacks",
    compareLabel: "Direktvergleich",
    compareDesc: "2–3 Open-Source-Apps bei Stars, Lizenzen und Paketen vergleichen",
    llmsFullLabel: "Vollständiger Katalog (LLMs Full)",
    llmsFullDesc: "Komplettliste aller veröffentlichten Open-Source-Einträge",
    rssLabel: "RSS-Feed",
    rssDesc: "Neueste Releases als RSS 2.0",
    atomLabel: "Atom-Feed",
    atomDesc: "Neueste Releases als Atom 1.0",
    sitemapLabel: "XML-Sitemap",
    sitemapDesc: "Mehrsprachige Sitemap mit hreflang-Alternativen",
    collectionsHeading: "## Kuratierte Sammlungen & Alternativen",
    categoriesHeading: "## Hauptkategorien",
    featuredHeading: "## Beliebteste Projekte (Top 30)",
    networkHeading: "## Weitere Seiten (ljhboard.cn)",
    unitApps: (n) => `${n} Apps`,
  },
};

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  const locale = resolveLocale(event.url.searchParams.get("lang"));
  const isZh = isChineseLocale(locale);
  const langSuffix = getLocaleQuerySuffix(locale);
  const copy = LLMS_COPY[locale] ?? LLMS_COPY.en;

  let featured: Array<{
    slug: string;
    name: string;
    displayName: string;
    summary: string;
    description: string;
    category: string;
    platform: string;
    version: string;
    license: string;
    stars: number;
    localizedSummary: string | null;
    enSummary: string | null;
  }> = [];
  let categories: Array<{ name: string; count: number }> = [];
  let collectionItems: Array<{ slug: string; title: string; subtitle: string; itemCount: number }> = [];
  let totalCount = 0;

  let availableComparisons: Array<{ slugs: readonly string[]; guide: string }> = [];
  try {
    const [topRows, catRows, stats, cols, curated] = await Promise.all([
      db()
        .select({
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
          ...localizedSummaryProjection(locale),
        })
        .from(software)
        .where(eq(software.published, true))
        .orderBy(desc(software.stars), asc(software.id))
        .limit(30),
      queryCategoryCounts(),
      queryCatalogStats(),
      queryCollections({ locale }),
      queryAvailableCuratedComparisons(locale),
    ]);
    featured = topRows;
    categories = [...catRows].sort((a, b) => b.count - a.count);
    totalCount = stats.totalCount;
    collectionItems = cols.map((c) => ({
      slug: c.slug,
      title: c.title,
      subtitle: c.subtitle,
      itemCount: c.itemCount,
    }));
    availableComparisons = curated.map((entry) => ({
      slugs: entry.slugs,
      guide: entry.guide,
    }));
  } catch {
    return new Response("Service temporarily unavailable", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "60",
      },
    });
  }

  const lines = [
    copy.title,
    "",
    "Markdown: /md" + localizePathname("/software/{slug}", locale) + ".md · Accept: text/markdown",
    "Markdown: " + ["/collections", "/collections/{slug}", "/compare", "/compare/{a}-vs-{b}", "/compare/{a}-vs-{b}-vs-{c}", "/weekly/{weekStart}"]
      .map((path) => "/md" + localizePathname(path, locale) + ".md").join(" · "),
    "",
    copy.intro,
    "",
    ...(totalCount > 0
      ? [
          isZh
            ? `当前已收录 **${totalCount}** 款开源软件。`
            : `Currently indexing **${totalCount}** actively maintained open-source projects (${LOCALE_CONFIGS[locale].nativeLabel}).`,
          "",
        ]
      : []),
    copy.keyEntriesHeading,
    "",
    `- [${copy.homeLabel}](${origin}${localizePathname("/", locale)}): ${copy.homeDesc}`,
    `- [${copy.catalogLabel}](${origin}${localizePathname("/catalog", locale)}): ${copy.catalogDesc}`,
    `- [${copy.collectionsLabel}](${origin}${localizePathname("/collections", locale)}): ${copy.collectionsDesc}`,
    `- [${copy.compareLabel}](${origin}${localizePathname("/compare", locale)}): ${copy.compareDesc}`,
    `- [GitHub Trending](${origin}${localizePathname("/trending", locale)}): Daily GitHub trending repositories passing standalone software review`,
    `- [Weekly Digest](${origin}${localizePathname("/weekly", locale)}): Weekly open-source software digest archive`,
    `- [Languages](${origin}/): ` + ["en", "zh", "ja", "ko", "es", "de"]
      .map((code) => `[${LOCALE_CONFIGS[code as SupportedLocale].nativeLabel}](${origin}${localizePathname("/", code as SupportedLocale)})`)
      .join(" · "),
    `- [${copy.llmsFullLabel}](${origin}${getFeedHref("llms-full", locale)}): ${copy.llmsFullDesc}`,
    `- [${copy.rssLabel}](${origin}${getFeedHref("rss", locale)}): ${copy.rssDesc}`,
    `- [${copy.atomLabel}](${origin}${getFeedHref("atom", locale)}): ${copy.atomDesc}`,
    `- [Weekly RSS](${origin}/weekly/rss.xml${langSuffix}): Weekly digest RSS 2.0 feed`,
    `- [Weekly Atom](${origin}/weekly/atom.xml${langSuffix}): Weekly digest Atom 1.0 feed`,
    `- [${copy.sitemapLabel}](${origin}/sitemap.xml): ${copy.sitemapDesc}`,
    `- [${isZh ? "软架 SoftRack MCP" : "SoftRack MCP"}](${origin}/mcp-guide.html): Public read-only catalog connection guide`,
    `- [MCP Server Card](${origin}/mcp/server-card): Machine-readable connection metadata`,
    "",
    ...(availableComparisons.length > 0
      ? [
          "## Curated Comparisons",
          "",
          ...availableComparisons.map(
            (entry) =>
              `- [${entry.slugs.join(" vs ")}](${origin}${buildCompareHref(entry.slugs, locale)}): ${entry.guide}`,
          ),
          "",
        ]
      : []),
    ...(collectionItems.length > 0
      ? [
          copy.collectionsHeading,
          "",
          ...collectionItems.map(
            (col) =>
              `- [${col.title} (${copy.unitApps(col.itemCount)})](${origin}${localizePathname(`/collections/${encodeURIComponent(col.slug)}`, locale)}): ${col.subtitle}`,
          ),
          "",
        ]
      : []),
    ...(categories.length > 0
      ? [
          copy.categoriesHeading,
          "",
          ...categories.map(
            (cat) =>
              `- [${getCategoryLabel(cat.name, locale)} (${cat.count})](${buildCatalogUrl(origin, { category: cat.name }, locale)})`,
          ),
          "",
        ]
      : []),
    ...(featured.length > 0
      ? [
          copy.featuredHeading,
          "",
          ...featured.map((item) => {
            const resolvedSummary = resolveLocalizedSummary(
              {
                summary: item.summary,
                description: item.description,
                category: item.category,
                platform: item.platform,
                localizedSummary: item.localizedSummary,
                enSummary: item.enSummary,
              },
              locale,
            );
            const appName = item.displayName?.trim() || item.name;
            return `- [${appName} (${item.version})](${origin}${localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale)}): ${resolvedSummary} (${formatPlatformText(item.platform, locale)} · ${formatLicenseText(item.license, locale)} · ${item.stars.toLocaleString("en-US")} Stars)`;
          }),
          "",
        ]
      : []),
    copy.networkHeading,
    "",
    `- [ljhboard.cn](https://ljhboard.cn/)${langSuffix ? "" : ""}`,
    "- [ljh.notes](https://blog.ljhboard.cn/)",
    "- [Token Paper](https://token.ljhboard.cn/)",
    "",
  ];

  return new Response(lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=86400",
    },
  });
});
