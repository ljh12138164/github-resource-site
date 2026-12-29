import { getCollectionGuide, hasComparableCollectionItems } from "./collection-guides.ts";
import { comparisonGuide } from "./compare-url.ts";
import { indexedLicenseName, publicGitHubRepository } from "./software-provenance.ts";
import type {
  CollectionDetail,
  CollectionSummary,
  CompareSoftwareEntry,
  Software,
  SoftwareListItem,
  SoftwarePackage,
} from "@openpick/shared/software";
import {
  getCategoryLabel,
  getCategoryRoleLabel,
  getCategorySlug,
} from "@openpick/shared/software";
import {
  buildHreflangAlternates,
  DEFAULT_LOCALE,
  extractLocaleFromPathname,
  getLocaleQuerySuffix,
  isChineseLocale,
  LOCALE_CONFIGS,
  localizePathname,
  type SupportedLocale,
} from "@openpick/shared/i18n";
import { formatLicenseText, formatPlatformText, getTagLabel } from "@openpick/shared/taxonomy-i18n";

export const SITE_BRAND_ZH = "软架";
export const SITE_BRAND_EN = "SoftRack";
export const SITE_BRAND_NAME = `${SITE_BRAND_ZH} ${SITE_BRAND_EN}`;
export const SITE_SUBTITLE = "开源软件精选";
export const SITE_SUBTITLE_EN = "Curated Open-Source Directory";
export const SITE_ICON_URL = "/favicon.svg?v=2";
const PUBLISHER_ENTITY_ID = "https://ljhboard.cn/#publisher";
export const THIN_CATEGORY_THRESHOLD = 5;

export const SITE_DEFAULT_TITLE = `${SITE_BRAND_EN} - Free Open-Source Software Directory`;
const SITE_DEFAULT_TITLE_ZH = `GitHub 开源软件推荐与官方下载 - ${SITE_BRAND_ZH}`;
const SITE_DEFAULT_DESC =
  "SoftRack curates actively maintained open-source desktop and cross-platform software from GitHub, with structured AI capability briefs and direct official releases.";
const SITE_DEFAULT_DESC_ZH =
  "软架 SoftRack 开源软件精选：收录 GitHub 持续维护的高质量开源桌面与跨平台软件，提供中文功能介绍、原版 README 与 GitHub 官方下载入口。";

const SITE_SEO_META: Record<
  SupportedLocale,
  {
    siteName: string;
    defaultTitle: string;
    defaultDesc: string;
    ossShort: string;
    homeLabel: string;
    collectionsLabel: string;
    currency: string;
    notFoundTitle: string;
  }
> = {
  zh: {
    siteName: `${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
    defaultTitle: SITE_DEFAULT_TITLE_ZH,
    defaultDesc: SITE_DEFAULT_DESC_ZH,
    ossShort: "开源版",
    homeLabel: `${SITE_BRAND_NAME} 首页`,
    collectionsLabel: "平替与合集",
    currency: "CNY",
    notFoundTitle: `页面不存在 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
  },
  en: {
    siteName: `${SITE_BRAND_EN} · ${SITE_SUBTITLE_EN}`,
    defaultTitle: SITE_DEFAULT_TITLE,
    defaultDesc: SITE_DEFAULT_DESC,
    ossShort: "OSS",
    homeLabel: `${SITE_BRAND_EN} Home`,
    collectionsLabel: "Collections",
    currency: "USD",
    notFoundTitle: `Page Not Found — ${SITE_BRAND_EN}`,
  },
  ja: {
    siteName: `${SITE_BRAND_EN} · オープンソース厳選ディレクトリ`,
    defaultTitle: `${SITE_BRAND_EN} - 無料オープンソースソフトウェア厳選ディレクトリ`,
    defaultDesc:
      "GitHub で継続保守されている高品質オープンソースソフトのAI解説、対応アーキテクチャ、公式リリースリンクを整理。",
    ossShort: "OSS",
    homeLabel: `${SITE_BRAND_EN} ホーム`,
    collectionsLabel: "特集コレクション",
    currency: "JPY",
    notFoundTitle: `ページが見つかりません — ${SITE_BRAND_EN}`,
  },
  ko: {
    siteName: `${SITE_BRAND_EN} · 오픈소스 소프트웨어 디렉토리`,
    defaultTitle: `${SITE_BRAND_EN} - 무료 오픈소스 소프트웨어 큐레이션 디렉토리`,
    defaultDesc:
      "GitHub에서 활발히 유지보수되는 오픈소스 데스크톱 및 크로스 플랫폼 앱의 AI 요약과 공식 릴리스 링크를 제공합니다.",
    ossShort: "OSS",
    homeLabel: `${SITE_BRAND_EN} 홈`,
    collectionsLabel: "컬렉션",
    currency: "KRW",
    notFoundTitle: `페이지를 찾을 수 없습니다 — ${SITE_BRAND_EN}`,
  },
  es: {
    siteName: `${SITE_BRAND_EN} · Directorio de Software Open Source`,
    defaultTitle: `${SITE_BRAND_EN} - Directorio Gratuito de Software Open Source`,
    defaultDesc:
      "SoftRack recopila software de código abierto activo en GitHub con resúmenes técnicos de IA y enlaces directos a lanzamientos oficiales.",
    ossShort: "OSS",
    homeLabel: `${SITE_BRAND_EN} Inicio`,
    collectionsLabel: "Colecciones",
    currency: "EUR",
    notFoundTitle: `Página no encontrada — ${SITE_BRAND_EN}`,
  },
  de: {
    siteName: `${SITE_BRAND_EN} · Open-Source-Software-Verzeichnis`,
    defaultTitle: `${SITE_BRAND_EN} - Kuratiertes Open-Source-Software-Verzeichnis`,
    defaultDesc:
      "SoftRack sammelt aktiv gepflegte Open-Source-Desktop- und Cross-Platform-Software von GitHub mit KI-Kurzbeschreibungen und offiziellen Releases.",
    ossShort: "OSS",
    homeLabel: `${SITE_BRAND_EN} Start`,
    collectionsLabel: "Sammlungen",
    currency: "EUR",
    notFoundTitle: `Seite nicht gefunden — ${SITE_BRAND_EN}`,
  },
};

export function getSiteDefaultTitle(locale: SupportedLocale = DEFAULT_LOCALE): string {
  return (SITE_SEO_META[locale] ?? SITE_SEO_META.en).defaultTitle;
}

function getSiteDefaultDesc(locale: SupportedLocale = DEFAULT_LOCALE): string {
  return (SITE_SEO_META[locale] ?? SITE_SEO_META.en).defaultDesc;
}

export function halfWidthLength(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    width += code > 0x7f && ch !== "·" && ch !== "—" && ch !== "–" ? 2 : 1;
  }
  return width;
}

function truncateHalfWidth(text: string, maxWidth = 60): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (halfWidthLength(normalized) <= maxWidth) return normalized;

  const ellipsis = "…";
  const budget = Math.max(4, maxWidth - halfWidthLength(ellipsis));
  let width = 0;
  let cutIndex = 0;
  for (const ch of normalized) {
    const chWidth = halfWidthLength(ch);
    if (width + chWidth > budget) break;
    width += chWidth;
    cutIndex += ch.length;
  }

  const candidate = normalized.slice(0, cutIndex).trimEnd();
  const clauseEnd = Math.max(
    candidate.lastIndexOf(" · "),
    candidate.lastIndexOf(" — "),
    candidate.lastIndexOf(" - "),
    candidate.lastIndexOf("："),
    candidate.lastIndexOf(": "),
    candidate.lastIndexOf("，"),
    candidate.lastIndexOf("、"),
    candidate.lastIndexOf(" "),
  );
  const trimmed =
    clauseEnd >= Math.floor(candidate.length * 0.6)
      ? candidate.slice(0, clauseEnd).trimEnd()
      : candidate;
  return `${trimmed}${ellipsis}`;
}

function truncateMetaDescription(text: string, limit = 160): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= limit) return normalized;

  const candidate = normalized.slice(0, limit);
  const sentenceEnd = Math.max(
    candidate.lastIndexOf("。"),
    candidate.lastIndexOf("！"),
    candidate.lastIndexOf("？"),
    candidate.lastIndexOf(". "),
    candidate.lastIndexOf("! "),
    candidate.lastIndexOf("? "),
  );
  if (sentenceEnd >= Math.floor(limit * 0.55)) {
    return candidate.slice(0, sentenceEnd + 1).trimEnd();
  }

  const clauseEnd = Math.max(
    candidate.lastIndexOf("，"),
    candidate.lastIndexOf("、"),
    candidate.lastIndexOf("；"),
    candidate.lastIndexOf(", "),
    candidate.lastIndexOf(" "),
  );
  const end = clauseEnd >= Math.floor(limit * 0.65) ? clauseEnd : limit - 1;
  return `${candidate.slice(0, end).trimEnd()}…`;
}

export function hasLegacyCatalogQuery(params: URLSearchParams): boolean {
  return ["q", "category", "tag", "platform", "mirror", "sort", "page"].some((key) => params.has(key));
}

export const PUBLISHER_SAME_AS = [
  "https://blog.ljhboard.cn/",
  "https://token.ljhboard.cn/",
  "https://cloud.ljhboard.cn/",
  "https://price.ljhboard.cn/",
];

const CATEGORY_SCHEMA_MAP: Record<string, string> = {
  开发工具: "DeveloperApplication",
  终端命令行: "DeveloperApplication",
  文本编辑器: "DeveloperApplication",
  "AI 工具": "DeveloperApplication",
  办公效率: "BusinessApplication",
  笔记与知识库: "BusinessApplication",
  设计工具: "DesignApplication",
  图片工具: "MultimediaApplication",
  视频工具: "MultimediaApplication",
  音频工具: "MultimediaApplication",
  影音媒体: "MultimediaApplication",
  截图与录屏: "MultimediaApplication",
  游戏工具: "GameApplication",
  安全工具: "SecurityApplication",
  安全与密码: "SecurityApplication",
  数据库与分析: "DeveloperApplication",
  后端与运维: "DeveloperApplication",
  阅读与资讯: "ReferenceApplication",
  教育与科学: "EducationalApplication",
  下载管理: "UtilitiesApplication",
  文件管理: "UtilitiesApplication",
  文件传输: "UtilitiesApplication",
  快捷启动: "UtilitiesApplication",
  文件搜索: "UtilitiesApplication",
  浏览器与扩展: "UtilitiesApplication",
  即时通讯: "CommunicationApplication",
  远程控制: "UtilitiesApplication",
  系统工具: "UtilitiesApplication",
  网络工具: "UtilitiesApplication",
};

export interface SeoMetadata {
  title: string;
  description: string;
  canonicalUrl: string;
  prevUrl?: string;
  nextUrl?: string;
  image?: string;
  robots?: string;
  locale?: SupportedLocale;
  alternates?: Array<{ hreflang: string; href: string }>;
  jsonLd: Array<Record<string, unknown>>;
}

export interface CatalogSeoOptions {
  pathname?: string;
  query?: string;
  platform?: string;
  page?: number;
  totalPages?: number;
  locale?: SupportedLocale;
  categoryCount?: number;
  hasAdvancedFilters?: boolean;
}

export interface DetailFaqItem {
  question: string;
  answer: string;
}

function isRasterOgImage(url: string | undefined): url is string {
  if (!url || !url.startsWith("https://")) return false;
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return !pathname.endsWith(".svg") && !pathname.endsWith(".svgz");
  } catch {
    return false;
  }
}

function formatShortPlatforms(raw: string, locale: SupportedLocale): string {
  const lower = raw.toLowerCase();
  const labels: string[] = [];
  if (lower.includes("windows")) labels.push("Win");
  if (lower.includes("macos") || lower.includes("mac")) labels.push("Mac");
  if (lower.includes("linux")) labels.push("Linux");
  if (lower.includes("android")) labels.push("Android");
  if (lower.includes("ios")) labels.push("iOS");
  if (!labels.length) return (SITE_SEO_META[locale] ?? SITE_SEO_META.en).ossShort;
  return labels.slice(0, 3).join("/");
}

export function buildPublisherSchema(origin: string, locale: SupportedLocale): Record<string, unknown> {
  return {
    "@type": "Organization",
    "@id": PUBLISHER_ENTITY_ID,
    name: (SITE_SEO_META[locale] ?? SITE_SEO_META.en).siteName,
    alternateName: [SITE_BRAND_ZH, SITE_BRAND_EN],
    description: getSiteDefaultDesc(locale),
    url: `${origin}${localizePathname("/", locale)}`,
    ...(origin ? { logo: `${origin}${SITE_ICON_URL}` } : {}),
    sameAs: PUBLISHER_SAME_AS,
  };
}

function safeHreflangAlternates(
  origin: string,
  canonicalUrl: string,
  robots: string,
): Array<{ hreflang: string; href: string }> | undefined {
  if (robots.includes("noindex")) return undefined;
  const relative = origin && canonicalUrl.startsWith(origin)
    ? canonicalUrl.slice(origin.length) || "/"
    : canonicalUrl;
  return buildHreflangAlternates(origin, relative);
}

export function buildCatalogUrl(
  origin: string,
  paramsInput: { category?: string; tag?: string; platform?: string; page?: number },
  locale: SupportedLocale = DEFAULT_LOCALE,
): string {
  const params = new URLSearchParams();
  const categorySlug = paramsInput.category ? getCategorySlug(paramsInput.category) : undefined;
  let basePath = "/catalog";

  if (categorySlug) {
    basePath = `/category/${encodeURIComponent(categorySlug)}`;
  } else if (paramsInput.category) {
    params.set("category", paramsInput.category);
  }

  if (paramsInput.tag) params.set("tag", paramsInput.tag);
  if (paramsInput.platform) params.set("platform", paramsInput.platform);
  if (paramsInput.page && paramsInput.page > 1) params.set("page", String(paramsInput.page));

  const localizedBase = localizePathname(basePath, locale);
  const qs = params.toString();
  return qs ? `${origin}${localizedBase}?${qs}` : `${origin}${localizedBase}`;
}

export function buildCatalogSeo(
  items: SoftwareListItem[],
  activeTag = "",
  activeCategory = "",
  origin = "",
  currentUrl = "",
  options: CatalogSeoOptions = {},
): SeoMetadata {
  const rawPathname =
    options.pathname ??
    (currentUrl ? new URL(currentUrl, origin || "https://example.invalid").pathname : "/");
  const pathLocale = extractLocaleFromPathname(rawPathname);
  const locale = options.locale ?? pathLocale.locale;
  const isZh = isChineseLocale(locale);
  const { strippedPathname } = pathLocale;
  const isCategoryPath = strippedPathname.startsWith("/category/");
  const isCatalog = strippedPathname === "/catalog" || isCategoryPath;

  const query = options.query?.trim() ?? "";
  const platform = options.platform?.trim() ?? "";
  const page = Math.max(1, options.page ?? 1);
  const totalPages = Math.max(1, options.totalPages ?? 1);

  const categoryLabel = activeCategory ? getCategoryLabel(activeCategory, locale) : "";
  const tagLabel = activeTag ? getTagLabel(activeTag, locale) : "";
  const platformLabel = platform ? formatPlatformText(platform, locale) : "";
  const filterParts = [categoryLabel, tagLabel, platformLabel].filter(Boolean);
  const rawFilterCount = [activeCategory, activeTag, platform].filter(Boolean).length;
  const isMultiFacet = rawFilterCount > 1 || Boolean(options.hasAdvancedFilters);
  const isSingleCategory = Boolean(activeCategory && !activeTag && !platform && !query);
  const isThinCategory =
    isSingleCategory &&
    options.categoryCount !== undefined &&
    options.categoryCount < THIN_CATEGORY_THRESHOLD;

  const filterLabel = filterParts.join(" · ");
  const pageSuffix =
    page > 1
      ? (
          {
            zh: ` - 第 ${page} 页`,
            en: ` - Page ${page}`,
            ja: ` - ${page}ページ目`,
            ko: ` - ${page}페이지`,
            es: ` - Página ${page}`,
            de: ` - Seite ${page}`,
          } satisfies Record<SupportedLocale, string>
        )[locale]
      : "";
  const homeUrl = `${origin}${localizePathname("/", locale)}`;
  const catalogIndexUrl = `${origin}${localizePathname("/catalog", locale)}`;

  let title = getSiteDefaultTitle(locale);
  let description = getSiteDefaultDesc(locale);
  let canonicalUrl = isCatalog ? catalogIndexUrl : homeUrl;
  let prevUrl: string | undefined;
  let nextUrl: string | undefined;
  let robots = "index, follow";

  const catalogLocaleCopy: Record<
    Exclude<SupportedLocale, "zh">,
    {
      searchTitle: (q: string) => string;
      searchDesc: (q: string) => string;
      filteredTitle: (f: string) => string;
      filteredDesc: string;
      facetTitle: (f: string) => string;
      facetDescSamples: (f: string, samples: string) => string;
      facetDescEmpty: (f: string) => string;
      catalogTitle: string;
      catalogDesc: string;
    }
  > = {
    en: {
      searchTitle: (q) => `Search "${q}" Open-Source Apps - ${SITE_BRAND_EN}`,
      searchDesc: (q) => `Search open-source GitHub software matching "${q}" on ${SITE_BRAND_EN}, with platform filters and official releases.`,
      filteredTitle: (f) => (f ? `Filtered ${f} Open-Source Apps${pageSuffix} - ${SITE_BRAND_EN}` : `Open-Source Software Filter${pageSuffix} - ${SITE_BRAND_EN}`),
      filteredDesc: `Filter ${SITE_BRAND_EN} open-source software by category, platform, and tags to find actively maintained GitHub tools.`,
      facetTitle: (f) => `Open-Source ${f} Software${pageSuffix} - ${SITE_BRAND_EN}`,
      facetDescSamples: (f, s) => `Discover open-source ${f} tools on GitHub including ${s}, with specs, AI summaries, and official multi-platform releases.`,
      facetDescEmpty: (f) => `Explore curated free open-source ${f} software on GitHub with specs, architecture support, and official release packages.`,
      catalogTitle: `Open-Source Software Directory${pageSuffix} - ${SITE_BRAND_EN}`,
      catalogDesc: `Browse every open-source GitHub project on ${SITE_BRAND_EN} by category, tag, and platform across Windows, macOS, Linux, Android, and iOS.`,
    },
    ja: {
      searchTitle: (q) => `「${q}」のオープンソース検索 - ${SITE_BRAND_EN}`,
      searchDesc: (q) => `${SITE_BRAND_EN} で「${q}」に一致する GitHub オープンソースソフトを検索し、対応OSや公式リリースを確認できます。`,
      filteredTitle: (f) => (f ? `${f} 条件付き一覧${pageSuffix} - ${SITE_BRAND_EN}` : `オープンソース絞り込み${pageSuffix} - ${SITE_BRAND_EN}`),
      filteredDesc: `カテゴリ・対応OS・タグを組み合わせて ${SITE_BRAND_EN} の GitHub オープンソースソフトウェアを絞り込めます。`,
      facetTitle: (f) => `オープンソース ${f} おすすめ一覧${pageSuffix} - ${SITE_BRAND_EN}`,
      facetDescSamples: (f, s) => `${s} など「${f}」分野の厳選オープンソースソフトを、機能概要・対応OS・公式配布リンク付きで比較できます。`,
      facetDescEmpty: (f) => `継続保守されているオープンソース ${f} ソフトウェアを仕様と公式リリース情報付きで一覧表示。`,
      catalogTitle: `オープンソースソフトウェア全カタログ${pageSuffix} - ${SITE_BRAND_EN}`,
      catalogDesc: `Windows / macOS / Linux / Android / iOS に対応した ${SITE_BRAND_EN} の GitHub オープンソースソフトをカテゴリ・タグ別に探索。`,
    },
    ko: {
      searchTitle: (q) => `"${q}" 오픈소스 검색 - ${SITE_BRAND_EN}`,
      searchDesc: (q) => `${SITE_BRAND_EN}에서 "${q}"와 관련된 GitHub 오픈소스 앱과 공식 릴리스 패키지를 찾아보세요.`,
      filteredTitle: (f) => (f ? `${f} 오픈소스 필터${pageSuffix} - ${SITE_BRAND_EN}` : `오픈소스 소프트웨어 필터${pageSuffix} - ${SITE_BRAND_EN}`),
      filteredDesc: `카테고리·플랫폼·태그 조합으로 ${SITE_BRAND_EN}의 오픈소스 프로젝트를 빠르게 좁혀 보세요.`,
      facetTitle: (f) => `오픈소스 ${f} 추천 모음${pageSuffix} - ${SITE_BRAND_EN}`,
      facetDescSamples: (f, s) => `${s} 등 '${f}' 분야 GitHub 오픈소스 앱을 AI 요약·지원 OS·공식 릴리스와 함께 비교할 수 있습니다.`,
      facetDescEmpty: (f) => `꾸준히 유지보수되는 무료 오픈소스 ${f} 소프트웨어를 사양 및 공식 빌드 정보와 함께 살펴보세요.`,
      catalogTitle: `오픈소스 소프트웨어 전체 디렉토리${pageSuffix} - ${SITE_BRAND_EN}`,
      catalogDesc: `Windows·macOS·Linux·Android·iOS용 GitHub 오픈소스 프로젝트를 카테고리와 태그별로 탐색하세요.`,
    },
    es: {
      searchTitle: (q) => `Buscar "${q}" en Open Source - ${SITE_BRAND_EN}`,
      searchDesc: (q) => `Busca proyectos de GitHub que coinciden con "${q}" en ${SITE_BRAND_EN}, con filtros de plataforma y lanzamientos oficiales.`,
      filteredTitle: (f) => (f ? `Apps de ${f} filtradas${pageSuffix} - ${SITE_BRAND_EN}` : `Filtro Open Source${pageSuffix} - ${SITE_BRAND_EN}`),
      filteredDesc: `Filtra el catálogo de ${SITE_BRAND_EN} por categoría, sistema y etiquetas para encontrar herramientas activas.`,
      facetTitle: (f) => `Software Open Source de ${f}${pageSuffix} - ${SITE_BRAND_EN}`,
      facetDescSamples: (f, s) => `Descubre herramientas abiertas de ${f} en GitHub como ${s}, con especificaciones, resúmenes IA y descargas oficiales.`,
      facetDescEmpty: (f) => `Explora aplicaciones gratuitas y abiertas de ${f} en GitHub con compatibilidad y paquetes oficiales.`,
      catalogTitle: `Catálogo de Software Open Source${pageSuffix} - ${SITE_BRAND_EN}`,
      catalogDesc: `Explora proyectos de código abierto en ${SITE_BRAND_EN} por categoría, etiqueta y plataforma para Windows, macOS, Linux, Android e iOS.`,
    },
    de: {
      searchTitle: (q) => `Suche „${q}“ (Open Source) - ${SITE_BRAND_EN}`,
      searchDesc: (q) => `Durchsuche GitHub-Open-Source-Projekte nach „${q}“ auf ${SITE_BRAND_EN} mit OS-Filtern und offiziellen Releases.`,
      filteredTitle: (f) => (f ? `Gefilterte ${f}-Apps${pageSuffix} - ${SITE_BRAND_EN}` : `Open-Source-Filter${pageSuffix} - ${SITE_BRAND_EN}`),
      filteredDesc: `Filtere ${SITE_BRAND_EN} nach Kategorie, Plattform und Tags für aktiv gepflegte Open-Source-Software.`,
      facetTitle: (f) => `Open-Source-${f}-Software${pageSuffix} - ${SITE_BRAND_EN}`,
      facetDescSamples: (f, s) => `Entdecke Open-Source-Tools für ${f} auf GitHub wie ${s}, mit Kurzbeschreibung, Plattformdetails und offiziellen Releases.`,
      facetDescEmpty: (f) => `Kuratierte kostenlose Open-Source-Software für ${f} auf GitHub mit Architekturen und Release-Paketen.`,
      catalogTitle: `Open-Source-Software-Katalog${pageSuffix} - ${SITE_BRAND_EN}`,
      catalogDesc: `Durchsuche alle Open-Source-Projekte auf ${SITE_BRAND_EN} nach Kategorie, Tag und Plattform für Windows, macOS, Linux, Android & iOS.`,
    },
  };
  const nonZhCatalog = locale === "zh" ? null : catalogLocaleCopy[locale];

  if (query) {
    title = isZh
      ? truncateHalfWidth(`搜索「${query}」开源软件 - ${SITE_BRAND_NAME}`, 60)
      : truncateHalfWidth(nonZhCatalog!.searchTitle(query), 60);
    description = isZh
      ? truncateMetaDescription(
          `在 ${SITE_BRAND_NAME} 中搜索与「${query}」相关的 GitHub 开源桌面与跨平台软件及其官方下载地址。`,
        )
      : truncateMetaDescription(nonZhCatalog!.searchDesc(query));
    canonicalUrl = catalogIndexUrl;
    robots = "noindex, follow";
  } else if (isMultiFacet) {
    title = isZh
      ? truncateHalfWidth(
          filterLabel
            ? `${filterLabel}开源软件筛选${pageSuffix} - ${SITE_BRAND_NAME}`
            : `开源软件筛选${pageSuffix} - ${SITE_BRAND_NAME}`,
          60,
        )
      : truncateHalfWidth(nonZhCatalog!.filteredTitle(filterLabel), 60);
    description = isZh
      ? `按组合条件筛选 ${SITE_BRAND_NAME} 开源软件目录，快速定位支持对应系统的 GitHub 开源项目。`
      : nonZhCatalog!.filteredDesc;
    canonicalUrl = activeCategory
      ? buildCatalogUrl(origin, { category: activeCategory }, locale)
      : platform
        ? buildCatalogUrl(origin, { platform }, locale)
        : catalogIndexUrl;
    robots = "noindex, follow";
  } else if (filterLabel) {
    const sampleNames = items
      .slice(0, 3)
      .map((entry) => entry.displayName?.trim() || entry.name)
      .filter(Boolean)
      .join(isZh ? "、" : ", ");
    title = isZh
      ? truncateHalfWidth(`${filterLabel}开源软件推荐与下载${pageSuffix} - ${SITE_BRAND_ZH}`, 60)
      : truncateHalfWidth(nonZhCatalog!.facetTitle(filterLabel), 60);
    description = isZh
      ? truncateMetaDescription(
          sampleNames
            ? `精选 ${sampleNames} 等「${filterLabel}」GitHub 开源免费软件，支持 GitHub 官方下载，附中文功能介绍与多平台安装包。`
            : `精选「${filterLabel}」GitHub 开源免费软件，支持 GitHub 官方下载，附中文功能介绍与多平台安装包。`,
        )
      : truncateMetaDescription(
          sampleNames
            ? nonZhCatalog!.facetDescSamples(filterLabel, sampleNames)
            : nonZhCatalog!.facetDescEmpty(filterLabel),
        );
    canonicalUrl = buildCatalogUrl(
      origin,
      {
        category: activeCategory,
        tag: activeTag,
        platform,
        page,
      },
      locale,
    );
    if (isThinCategory) {
      robots = "noindex, follow";
    }
  } else if (isCatalog) {
    title = isZh
      ? truncateHalfWidth(`开源软件目录与下载${pageSuffix} - ${SITE_BRAND_NAME}`, 60)
      : truncateHalfWidth(nonZhCatalog!.catalogTitle, 60);
    description = isZh
      ? `按分类、标签、适用系统（Windows / macOS / Linux / Android / iOS）浏览 ${SITE_BRAND_NAME} 全部 GitHub 开源软件，支持GitHub 官方下载入口与中文功能导读。`
      : nonZhCatalog!.catalogDesc;
    canonicalUrl = buildCatalogUrl(origin, { page }, locale);
  }

  if (isCatalog && !query && !isMultiFacet && totalPages > 1) {
    if (page > 1) {
      prevUrl = buildCatalogUrl(
        origin,
        {
          category: activeCategory,
          tag: activeTag,
          platform,
          page: page - 1,
        },
        locale,
      );
    }
    if (page < totalPages) {
      nextUrl = buildCatalogUrl(
        origin,
        {
          category: activeCategory,
          tag: activeTag,
          platform,
          page: page + 1,
        },
        locale,
      );
    }
  }

  const ogImage = origin ? `${origin}/og/site.png${getLocaleQuerySuffix(locale)}` : undefined;

  return {
    title,
    description,
    canonicalUrl,
    prevUrl,
    nextUrl,
    image: ogImage,
    robots,
    locale,
    alternates: safeHreflangAlternates(origin, canonicalUrl, robots),
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: (SITE_SEO_META[locale] ?? SITE_SEO_META.en).siteName,
        alternateName: [SITE_BRAND_ZH, SITE_BRAND_EN, SITE_BRAND_NAME],
        url: homeUrl,
        description: getSiteDefaultDesc(locale),
        inLanguage: LOCALE_CONFIGS[locale].htmlLang,
        publisher: buildPublisherSchema(origin, locale),
      },
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: (
          {
            zh: filterLabel ? `${filterLabel} — ${SITE_BRAND_NAME} 开源软件目录` : `${SITE_BRAND_NAME} 开源软件目录`,
            en: filterLabel ? `${filterLabel} — ${SITE_BRAND_EN} Open-Source Catalog` : `${SITE_BRAND_EN} Open-Source Catalog`,
            ja: filterLabel ? `${filterLabel} — ${SITE_BRAND_EN} カタログ` : `${SITE_BRAND_EN} カタログ`,
            ko: filterLabel ? `${filterLabel} — ${SITE_BRAND_EN} 카탈로그` : `${SITE_BRAND_EN} 카탈로그`,
            es: filterLabel ? `${filterLabel} — Catálogo ${SITE_BRAND_EN}` : `Catálogo ${SITE_BRAND_EN}`,
            de: filterLabel ? `${filterLabel} — ${SITE_BRAND_EN}-Katalog` : `${SITE_BRAND_EN}-Katalog`,
          } satisfies Record<SupportedLocale, string>
        )[locale],
        numberOfItems: items.length,
        itemListElement: items.slice(0, 48).map((item, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: item.displayName?.trim() || item.name,
          url: `${origin}${localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale)}`,
        })),
      },
    ],
  };
}

export function buildDetailFaqItems(
  item: Software,
  packages: SoftwarePackage[],
  locale: SupportedLocale = DEFAULT_LOCALE,
): DetailFaqItem[] {
  const appName = item.displayName?.trim() || item.name;
  const licenseLabel = formatLicenseText(item.license?.trim() ?? "", locale);
  const archLabels = Array.from(
    new Set(
      packages
        .map((pkg) => [pkg.os, pkg.arch].filter(Boolean).join(" "))
        .filter(Boolean),
    ),
  ).slice(0, 6);
  const hasSha256 = Boolean(item.sha256) || packages.some((pkg) => Boolean(pkg.sha256));
  const updatedDate =
    item.contentModifiedAt && !Number.isNaN(Date.parse(item.contentModifiedAt))
      ? new Date(item.contentModifiedAt).toISOString().slice(0, 10)
      : "";
  const formats = [...new Set(packages.map((pkg) => pkg.format).filter(Boolean))].slice(0, 6);
  const platformText = formatPlatformText(item.platform, locale);

  if (locale !== "zh") {
    const stepLabels: Record<
      Exclude<SupportedLocale, "zh">,
      { exe: string; dmg: string; appimage: string; downloadOfficial: string; sha: string; fallbackVerify: string }
    > = {
      en: {
        exe: "Run EXE or MSI installers directly on Windows",
        dmg: "Open the DMG disk image on macOS and drag to Applications",
        appimage: "Grant executable permission (`chmod +x`) to Linux AppImage builds",
        downloadOfficial: "Download official release packages directly from the project's GitHub Releases section.",
        sha: " Compare the published SHA-256 checksum after downloading to verify file integrity.",
        fallbackVerify: " Verify signatures or checksums provided by the upstream maintainer before installing.",
      },
      ja: {
        exe: "Windows では EXE / MSI インストーラーをそのまま実行できます",
        dmg: "macOS では DMG を開いて Applications フォルダへドラッグします",
        appimage: "Linux の AppImage には実行権限（chmod +x）が必要です",
        downloadOfficial: "プロジェクトの GitHub 公式 Releases から正規バイナリを直接ダウンロードしてください。",
        sha: " ダウンロード後に公開されている SHA-256 ハッシュ値と照合して整合性を確認できます。",
        fallbackVerify: " インストール前に配布元の署名やチェックサム案内をご確認ください。",
      },
      ko: {
        exe: "Windows에서는 EXE 또는 MSI 설치 파일을 바로 실행할 수 있습니다",
        dmg: "macOS에서는 DMG 이미지를 연 뒤 Applications 폴더로 드래그하세요",
        appimage: "Linux AppImage 파일은 실행 권한(chmod +x)을 부여해 실행합니다",
        downloadOfficial: "해당 프로젝트의 공식 GitHub Releases 페이지에서 직접 설치 파일을 내려받으세요.",
        sha: " 다운로드 후 공개된 SHA-256 체크섬과 비교해 파일 무결성을 검증하세요.",
        fallbackVerify: " 설치 전 업스트림 제작자가 제공하는 서명 또는 해시 값을 확인하는 것이 좋습니다.",
      },
      es: {
        exe: "Ejecuta directamente los instaladores EXE o MSI en Windows",
        dmg: "Abre la imagen DMG en macOS y arrástrala a Aplicaciones",
        appimage: "Concede permiso de ejecución (`chmod +x`) al archivo AppImage en Linux",
        downloadOfficial: "Descarga los paquetes oficiales directamente desde la sección GitHub Releases del proyecto.",
        sha: " Compara la suma SHA-256 publicada tras la descarga para verificar la integridad del archivo.",
        fallbackVerify: " Comprueba las firmas o sumas de verificación publicadas por los autores antes de instalar.",
      },
      de: {
        exe: "Führe EXE- oder MSI-Installationsdateien direkt unter Windows aus",
        dmg: "Öffne das DMG-Image unter macOS und ziehe die App in den Programme-Ordner",
        appimage: "Erteile Linux-AppImage-Dateien Ausführungsrechte (`chmod +x`)",
        downloadOfficial: "Lade offizielle Release-Pakete direkt aus den GitHub Releases des Projekts herunter.",
        sha: " Vergleiche anschließend die veröffentlichte SHA-256-Prüfsumme zur Integritätsprüfung.",
        fallbackVerify: " Prüfe vor der Installation vom Projekt veröffentlichte Signaturen oder Prüfsummen.",
      },
    };
    const l = stepLabels[locale];
    const steps: string[] = [];
    if (formats.some((format) => /^\.?(exe|msi)$/i.test(format))) steps.push(l.exe);
    if (formats.some((format) => /^\.?dmg$/i.test(format))) steps.push(l.dmg);
    if (formats.some((format) => /^\.?appimage$/i.test(format))) steps.push(l.appimage);
    const downloadAnswer = `${l.downloadOfficial}${hasSha256 ? l.sha : l.fallbackVerify}`;

    const faqByLocale: Record<Exclude<SupportedLocale, "zh">, () => DetailFaqItem[]> = {
      en: () => [
        {
          question: `What open-source license does ${appName} use?`,
          answer: item.license?.trim()
            ? `${appName} is distributed under the ${licenseLabel} license. Check the upstream repository LICENSE file before commercial redistribution or modification.`
            : `Check the upstream GitHub repository to review the exact LICENSE terms for ${appName}.`,
        },
        {
          question: `Which installer and architecture should I choose for ${appName}?`,
          answer:
            archLabels.length > 0
              ? `${appName} supports ${platformText}. Match your OS and CPU architecture (${archLabels.join(", ")}), then pick a package format${formats.length ? ` (${formats.join(", ")})` : ""}. ${steps.length ? `${steps.join(". ")}.` : "Verify your architecture in system settings if unsure."}`
              : `${appName} targets ${platformText}. Select the matching build from the official release downloads below.`,
        },
        {
          question: `How do I download ${appName} safely and verify the binary?`,
          answer: downloadAnswer,
        },
        {
          question: `What is the latest indexed version of ${appName}?`,
          answer: `SoftRack currently tracks ${appName} ${item.version}${updatedDate ? ` (synced ${updatedDate})` : ""}${item.stars > 0 ? `, with ${item.stars.toLocaleString("en-US")} GitHub stars` : ""}.`,
        },
      ],
      ja: () => [
        {
          question: `${appName} のオープンソースライセンスは何ですか？`,
          answer: item.license?.trim()
            ? `${appName} は ${licenseLabel} ライセンスの下で公開されています。商用利用や再配布を行う場合は、公式リポジトリ内の LICENSE ファイルをご確認ください。`
            : `正確なライセンス条項については ${appName} の GitHub リポジトリでご確認ください。`,
        },
        {
          question: `${appName} のインストーラーと対応アーキテクチャの選び方は？`,
          answer:
            archLabels.length > 0
              ? `${appName} は ${platformText} に対応しています。OSとCPUアーキテクチャ（${archLabels.join("、")}）を確認し、${formats.length ? `形式（${formats.join(" / ")}）` : "配布ファイル"}を選択してください。${steps.length ? `${steps.join("。") }。` : ""}`
              : `${appName} は ${platformText} 向けです。下記の公式リリースリンクから環境に合ったビルドを入手できます。`,
        },
        {
          question: `${appName} を安全にダウンロードしてファイルを検証する方法は？`,
          answer: downloadAnswer,
        },
        {
          question: `現在 SoftRack に収録されている ${appName} の最新バージョンは？`,
          answer: `現在の収録バージョンは ${appName} ${item.version}${updatedDate ? `（同期日 ${updatedDate}）` : ""}${item.stars > 0 ? `、GitHub Stars ${item.stars.toLocaleString("en-US")}` : ""} です。`,
        },
      ],
      ko: () => [
        {
          question: `${appName}은 어떤 오픈소스 라이선스를 사용하나요?`,
          answer: item.license?.trim()
            ? `${appName}은 ${licenseLabel} 라이선스로 배포됩니다. 상업적 재배포 또는 수정 전 공식 GitHub 저장소의 LICENSE 파일을 확인하세요.`
            : `${appName}의 정확한 라이선스 조건은 공식 GitHub 저장소에서 확인할 수 있습니다.`,
        },
        {
          question: `${appName} 설치 파일과 CPU 아키텍처는 어떻게 선택하나요?`,
          answer:
            archLabels.length > 0
              ? `${appName}은 ${platformText}를 지원합니다. 사용 중인 OS와 아키텍처(${archLabels.join(", ")})에 맞춰 ${formats.length ? `포맷(${formats.join(", ")})` : "빌드"}을 고르세요. ${steps.length ? `${steps.join(". ")}.` : ""}`
              : `${appName}은 ${platformText} 환경용으로 제공되며 아래 공식 릴리스 링크에서 내려받을 수 있습니다.`,
        },
        {
          question: `${appName}을 안전하게 다운로드하고 무결성을 검증하려면?`,
          answer: downloadAnswer,
        },
        {
          question: `SoftRack에 등록된 ${appName}의 최신 버전은 무엇인가요?`,
          answer: `현재 등록된 최신 버전은 ${appName} ${item.version}${updatedDate ? ` (${updatedDate} 동기화)` : ""}${item.stars > 0 ? `이며 GitHub Stars는 ${item.stars.toLocaleString("en-US")}개입니다` : ""}.`,
        },
      ],
      es: () => [
        {
          question: `¿Qué licencia de código abierto utiliza ${appName}?`,
          answer: item.license?.trim()
            ? `${appName} se distribuye bajo la licencia ${licenseLabel}. Consulta el archivo LICENSE en el repositorio oficial antes de redistribuirlo.`
            : `Consulta el archivo LICENSE en el repositorio oficial de ${appName} en GitHub.`,
        },
        {
          question: `¿Qué instalador y arquitectura elegir para ${appName}?`,
          answer:
            archLabels.length > 0
              ? `${appName} es compatible con ${platformText}. Elige tu sistema y arquitectura (${archLabels.join(", ")})${formats.length ? ` y formato (${formats.join(", ")})` : ""}. ${steps.length ? `${steps.join(". ")}.` : ""}`
              : `${appName} está disponible para ${platformText} desde la sección de descargas oficiales.`,
        },
        {
          question: `¿Cómo descargar ${appName} de forma segura y comprobar el archivo?`,
          answer: downloadAnswer,
        },
        {
          question: `¿Cuál es la última versión indexada de ${appName}?`,
          answer: `SoftRack sigue actualmente ${appName} ${item.version}${updatedDate ? ` (actualizado ${updatedDate})` : ""}${item.stars > 0 ? ` con ${item.stars.toLocaleString("en-US")} estrellas en GitHub` : ""}.`,
        },
      ],
      de: () => [
        {
          question: `Welche Open-Source-Lizenz verwendet ${appName}?`,
          answer: item.license?.trim()
            ? `${appName} steht unter der Lizenz ${licenseLabel}. Prüfe die LICENSE-Datei im offiziellen Repository vor einer Weiterverbreitung.`
            : `Die genauen Lizenzbedingungen stehen im offiziellen GitHub-Repository von ${appName}.`,
        },
        {
          question: `Welches Paket und welche Architektur passen für ${appName}?`,
          answer:
            archLabels.length > 0
              ? `${appName} unterstützt ${platformText}. Wähle passend zu OS und CPU-Architektur (${archLabels.join(", ")})${formats.length ? ` das Format (${formats.join(", ")})` : ""}. ${steps.length ? `${steps.join(". ")}.` : ""}`
              : `${appName} richtet sich an ${platformText}. Wähle den passenden Build bei den offiziellen Downloads.`,
        },
        {
          question: `Wie lade ich ${appName} sicher herunter und prüfe die Datei?`,
          answer: downloadAnswer,
        },
        {
          question: `Welche Version von ${appName} ist aktuell im Verzeichnis hinterlegt?`,
          answer: `SoftRack führt ${appName} in Version ${item.version}${updatedDate ? ` (synchronisiert ${updatedDate})` : ""}${item.stars > 0 ? ` mit ${item.stars.toLocaleString("en-US")} GitHub-Stars` : ""}.`,
        },
      ],
    };

    return faqByLocale[locale]();
  }

  const steps: string[] = [];
  if (formats.some((format) => /^\.?(exe|msi)$/i.test(format))) steps.push("Windows 的 EXE 或 MSI 安装包可双击运行");
  if (formats.some((format) => /^\.?dmg$/i.test(format))) steps.push("macOS 打开 DMG 后按窗口提示安装");
  if (formats.some((format) => /^\.?appimage$/i.test(format))) steps.push("Linux 的 AppImage 需要执行权限");
  const downloadAnswer = [
    "请到项目官方发布页核对版本和文件名。",
    hasSha256 ? "有 SHA-256 的文件可在下载后比对摘要，若不一致请重新下载。" : "若官方提供签名或校验值，安装前请先核对。",
  ].join("");

  return [
    {
      question: `${appName} 使用什么许可证？`,
      answer: item.license?.trim()
        ? `本站记录的许可证为 ${item.license.trim()}。商用、修改或再分发前，请核对项目仓库中对应版本的许可条款。`
        : `本站尚未确认 ${appName} 的许可证，请在项目仓库中查看对应版本的许可条款。`,
    },
    {
      question: `${appName} 怎么选安装包？支持哪些系统和架构？`,
      answer:
        archLabels.length > 0
          ? `${appName} 适用于 ${item.platform}，下载时先匹配系统和处理器架构（${archLabels.join("、")}），再选择文件格式${formats.length ? "（" + formats.join("、") + "）" : ""}。${steps.length ? steps.join("。") + "。" : "可在设备的系统信息中查看处理器架构。"}`
          : `${appName} 主要支持 ${item.platform}，可直接前往下载区获取对应平台的官方发布版本。`,
    },
    {
      question: `如何下载 ${appName} 并校验文件？`,
      answer: downloadAnswer,
    },
    {
      question: `${appName} 当前收录的最新版本是什么？`,
      answer: `本站当前收录的 ${appName} 版本为 ${item.version}${updatedDate ? `（最近同步于 ${updatedDate}）` : ""}${
        item.stars > 0 ? `，GitHub 累计 ${item.stars.toLocaleString("en-US")} Stars` : ""
      }。`,
    },
  ];
}

const SOFTWARE_ROLE_OVERRIDES_I18N: Record<
  string,
  Partial<Record<SupportedLocale, string>> & { zh: string; en: string }
> = {
  motty: { zh: "桌面 SSH 客户端", en: "Desktop SSH Client" },
  libreget: { zh: "音视频下载管理器", en: "Media Download Manager" },
  songloft: { zh: "自托管音乐服务器", en: "Self-Hosted Music Server" },
  localsend: { zh: "局域网传文件工具", en: "LAN File Transfer Tool" },
  rustdesk: { zh: "开源远程桌面软件", en: "Open-Source Remote Desktop" },
  notepad4: { zh: "轻量代码文本编辑器", en: "Lightweight Code Editor" },
  "clash-verge-rev": { zh: "跨平台代理客户端", en: "Cross-Platform Proxy GUI" },
  openclaw: { zh: "本地开源 AI 助手", en: "Local AI Assistant" },
  opencode: { zh: "开源 AI 编程助手", en: "AI Coding Agent" },
  "yt-dlp": { zh: "开源音视频下载工具", en: "CLI Video Downloader" },
  scrcpy: { zh: "Android 投屏控制工具", en: "Android Screen Mirror" },
  powertoys: { zh: "Windows 系统效率工具箱", en: "Windows Power Utilities" },
  "obs-studio": { zh: "开源录屏直播工具", en: "Streaming & Recording" },
  siyuan: { zh: "本地离线知识库笔记", en: "Local-First Knowledge Base" },
  appflowy: { zh: "开源协作知识库", en: "Open-Source Workspace" },
  trilium: { zh: "树状个人知识库笔记", en: "Hierarchical Notes App" },
  "flow-launcher": { zh: "Windows 快捷启动器", en: "Windows App Launcher" },
  esearch: { zh: "截屏 OCR 与贴图工具", en: "Screenshot & Offline OCR" },
  recordly: { zh: "桌面高清录屏与剪辑", en: "Screen Recorder & Editor" },
  "desktop-app": { zh: "开源桌面工作台", en: "Desktop Workspace App" },
  "bilibili-video-downloader": { zh: "B站视频桌面下载工具", en: "Bilibili Video Downloader" },
  "clipboard-history-manager-windows": { zh: "Win剪贴板历史工具", en: "Windows Clipboard Manager" },
  oink: { zh: "跨设备文件传输工具", en: "Cross-Device File Transfer" },
  yazi: { zh: "终端高速文件管理器", en: "Terminal File Manager" },
  dawnlauncher: { zh: "Windows 桌面启动器", en: "Windows App Launcher" },
  alacritty: { zh: "GPU 加速终端模拟器", en: "GPU Terminal Emulator" },
  tabby: { zh: "现代跨平台终端客户端", en: "Modern Terminal Client" },
  ventoy: { zh: "多镜像启动盘制作工具", en: "Bootable USB Creator" },
  ecopaste: { zh: "本地跨平台剪贴板工具", en: "Cross-Platform Clipboard" },
  syncthing: { zh: "开源多端文件同步工具", en: "P2P File Synchronization" },
  "lx-music-desktop": { zh: "跨平台开源音乐播放器", en: "Desktop Music Player" },
  ragflow: { zh: "开源 RAG 文档知识库", en: "Open-Source RAG Engine" },
  unsloth: { zh: "本地大模型训练部署工具", en: "Local LLM Fine-Tuning" },
  meetily: { zh: "本地 AI 会议纪要工具", en: "Local AI Meeting Notes" },
};

const GENERIC_DETAIL_TAGS = new Set([
  "开源软件",
  "跨平台应用",
  "跨平台工具",
  "桌面应用",
  "桌面工具",
  "系统工具",
  "效率工具",
  "开源工具",
  "后端服务",
  "命令行工具",
  "Electron 应用",
  "Rust 应用",
]);

function inferDetailRole(item: Software, locale: SupportedLocale): string {
  const maxRoleWidth = isChineseLocale(locale) ? 18 : 28;
  if (item.shortRole?.trim()) {
    return halfWidthLength(item.shortRole.trim()) <= maxRoleWidth
      ? item.shortRole.trim()
      : truncateHalfWidth(item.shortRole.trim(), maxRoleWidth);
  }
  const preset = SOFTWARE_ROLE_OVERRIDES_I18N[item.slug]?.[locale];
  if (preset) return preset;

  const specificTag = (item.tags ?? []).find((tag) => {
    const trimmed = tag.trim();
    return Boolean(trimmed) && !GENERIC_DETAIL_TAGS.has(trimmed);
  });
  const candidate = specificTag?.trim()
    ? getTagLabel(specificTag.trim(), locale)
    : getCategoryRoleLabel(item.category, locale);
  return halfWidthLength(candidate) <= maxRoleWidth
    ? candidate
    : truncateHalfWidth(candidate, maxRoleWidth);
}

/**
 * Inverted truncation priority: preserves the functional role keyword even when a repository name is very long,
 * falling back to role-first formatting and clean truncation of the app name within <= 60 half-width units.
 */
function buildDetailTitle(
  displayName: string,
  role: string,
  shortOs: string,
  locale: SupportedLocale,
): string {
  if (locale === "zh") {
    const badge = "开源最新版";
    const candidates = [
      `${displayName} ${role}下载（${shortOs} · ${badge}） - ${SITE_BRAND_ZH}`,
      `${displayName} ${role}下载（${badge}） - ${SITE_BRAND_ZH}`,
      `${displayName} · ${role} - ${SITE_BRAND_ZH}`,
      `${role}（${displayName}） - ${SITE_BRAND_ZH}`,
    ];
    for (const candidate of candidates) {
      if (halfWidthLength(candidate) <= 60) return candidate;
    }
    const fixedWrapper = `${role}（） - ${SITE_BRAND_ZH}`;
    const nameBudget = 60 - halfWidthLength(fixedWrapper);
    if (nameBudget >= 10) {
      return `${role}（${truncateHalfWidth(displayName, nameBudget)}） - ${SITE_BRAND_ZH}`;
    }
    return truncateHalfWidth(`${role} · ${displayName} - ${SITE_BRAND_ZH}`, 60);
  }

  const qualifiedByLocale: Record<Exclude<SupportedLocale, "zh">, string> = {
    en: `${displayName}: Open-Source ${role} (${shortOs}) - ${SITE_BRAND_EN}`,
    ja: `${displayName}: オープンソース${role} (${shortOs}) - ${SITE_BRAND_EN}`,
    ko: `${displayName}: 오픈소스 ${role} (${shortOs}) - ${SITE_BRAND_EN}`,
    es: `${displayName}: ${role} Open Source (${shortOs}) - ${SITE_BRAND_EN}`,
    de: `${displayName}: Open-Source ${role} (${shortOs}) - ${SITE_BRAND_EN}`,
  };
  const candidates = [
    qualifiedByLocale[locale],
    `${displayName}: ${role} - ${SITE_BRAND_EN}`,
    `${role} · ${displayName} - ${SITE_BRAND_EN}`,
  ];
  for (const candidate of candidates) {
    if (halfWidthLength(candidate) <= 60) return candidate;
  }
  const fixedWrapper = `${role} () - ${SITE_BRAND_EN}`;
  const nameBudget = 60 - halfWidthLength(fixedWrapper);
  if (nameBudget >= 10) {
    return `${role} (${truncateHalfWidth(displayName, nameBudget)}) - ${SITE_BRAND_EN}`;
  }
  return truncateHalfWidth(`${role}: ${displayName} - ${SITE_BRAND_EN}`, 60);
}

export function buildDetailSeo(
  item: Software,
  packages: SoftwarePackage[],
  origin = "",
  locale: SupportedLocale = DEFAULT_LOCALE,
): SeoMetadata {
  const appName = item.displayName?.trim() || item.name;
  const canonicalUrl = `${origin}${localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale)}`;
  const shortOs = formatShortPlatforms(item.platform, locale);
  const role = inferDetailRole(item, locale);
  const title = buildDetailTitle(appName, role, shortOs, locale);

  const screenshotImage = isRasterOgImage(item.previewImageUrl) ? item.previewImageUrl : undefined;
  const ogCardImage = origin
    ? `${origin}/og/${encodeURIComponent(item.slug)}.png${getLocaleQuerySuffix(locale)}`
    : screenshotImage;

  const detailDescTemplates: Record<Exclude<SupportedLocale, "zh">, () => string> = {
    en: () =>
      `${appName} (${item.version}) is a free ${formatLicenseText(item.license, locale)} ${role} for ${formatPlatformText(item.platform, locale)}. ${item.summary}`,
    ja: () =>
      `${appName}（${item.version}）は ${formatPlatformText(item.platform, locale)} 対応の無料オープンソース ${role}（${formatLicenseText(item.license, locale)}）です。${item.summary}`,
    ko: () =>
      `${appName}(${item.version})은 ${formatPlatformText(item.platform, locale)}용 무료 오픈소스 ${role}(${formatLicenseText(item.license, locale)})입니다. ${item.summary}`,
    es: () =>
      `${appName} (${item.version}) es una herramienta gratuita ${formatLicenseText(item.license, locale)} (${role}) para ${formatPlatformText(item.platform, locale)}. ${item.summary}`,
    de: () =>
      `${appName} (${item.version}) ist ein kostenloses ${formatLicenseText(item.license, locale)}-${role} für ${formatPlatformText(item.platform, locale)}. ${item.summary}`,
  };
  const description = locale === "zh"
    ? (() => {
        return truncateMetaDescription(
          `${appName}（${item.version}）是支持 ${item.platform} 的${role}，${item.license} 开源免费。提供 GitHub 官方安装包直链，原版纯净无捆绑：${item.summary}`,
          160,
        );
      })()
    : truncateMetaDescription(detailDescTemplates[locale](), 160);
  // Omit unreliable dateModified when contentModifiedAt has not been confirmed by a substantive change.
  const dateModified =
    item.contentModifiedAt && !Number.isNaN(Date.parse(item.contentModifiedAt))
      ? new Date(item.contentModifiedAt).toISOString()
      : undefined;

  const localizedCategory = getCategoryLabel(item.category, locale);
  const appId = `${canonicalUrl}#software-application`;
  const repository = publicGitHubRepository(item.repositoryUrl);
  const sourceId = repository && `${repository}#source-code`;
  const licenseName = indexedLicenseName(item.license);
  const license = licenseName && { "@type": "CreativeWork", name: licenseName };
  const softwareAppSchema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": appId,
    name: appName,
    description: item.summary,
    applicationCategory: CATEGORY_SCHEMA_MAP[item.category] ?? "UtilitiesApplication",
    applicationSubCategory: localizedCategory,
    keywords: (item.tags ?? []).map((tag) => getTagLabel(tag, locale)).join(", "),
    operatingSystem: formatPlatformText(item.platform, locale),
    softwareVersion: item.version,
    ...(license ? { license } : {}),
    isAccessibleForFree: true,
    inLanguage: LOCALE_CONFIGS[locale].htmlLang,
    url: canonicalUrl,
    publisher: buildPublisherSchema(origin, locale),
    ...(repository ? { sameAs: [repository], subjectOf: { "@id": sourceId } } : {}),
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: (SITE_SEO_META[locale] ?? SITE_SEO_META.en).currency,
    },
  };
  if (screenshotImage) {
    softwareAppSchema.image = screenshotImage;
    softwareAppSchema.screenshot = screenshotImage;
  } else if (ogCardImage) {
    softwareAppSchema.image = ogCardImage;
  }
  if (dateModified) {
    softwareAppSchema.dateModified = dateModified;
  }
  const primarySize = packages.find((p) => p.sizeLabel)?.sizeLabel;
  if (primarySize) {
    softwareAppSchema.fileSize = primarySize;
  }

  const faqItems = buildDetailFaqItems(item, packages, locale);
  const robots = "index, follow";

  return {
    title,
    description,
    canonicalUrl,
    image: ogCardImage,
    robots,
    locale,
    alternates: safeHreflangAlternates(origin, canonicalUrl, robots),
    jsonLd: [
      softwareAppSchema,
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: (SITE_SEO_META[locale] ?? SITE_SEO_META.en).homeLabel,
            item: `${origin}${localizePathname("/", locale)}`,
          },
          {
            "@type": "ListItem",
            position: 2,
            name: localizedCategory,
            item: buildCatalogUrl(origin, { category: item.category }, locale),
          },
          {
            "@type": "ListItem",
            position: 3,
            name: appName,
            item: canonicalUrl,
          },
        ],
      },
      {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faqItems.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: faq.answer,
          },
        })),
      },
      ...(repository
        ? [{
            "@context": "https://schema.org",
            "@type": "SoftwareSourceCode",
            "@id": sourceId,
            name: appName,
            url: repository,
            codeRepository: repository,
            targetProduct: { "@id": appId },
            ...(license ? { license } : {}),
          }]
        : []),
    ],
  };
}

export function buildCollectionsIndexSeo(
  collectionsList: CollectionSummary[],
  origin = "",
  locale: SupportedLocale = DEFAULT_LOCALE,
): SeoMetadata {
  const canonicalUrl = `${origin}${localizePathname("/collections", locale)}`;
  const robots = "index, follow";
  const ogImage = origin ? `${origin}/og/site.png${getLocaleQuerySuffix(locale)}` : undefined;
  const meta: Record<SupportedLocale, { title: string; desc: string; pageName: string; listName: string }> = {
    zh: {
      title: `开源平替与装机合集专题 - ${SITE_BRAND_NAME}`,
      desc: "按场景与商业软件平替整理的 GitHub 开源软件专题：涵盖 AirDrop、Notion、Alfred、TeamViewer、OBS 录屏与本地 AI 客户端等开源替代方案及新机装机必备清单。",
      pageName: `${SITE_BRAND_NAME} 开源平替与装机合集`,
      listName: "开源平替与场景合集",
    },
    en: {
      title: `Open-Source Alternatives & Collections - ${SITE_BRAND_EN}`,
      desc: "Curated GitHub open-source alternatives and setup bundles covering AirDrop, Notion, Alfred, TeamViewer, screen recording, and local AI workspaces.",
      pageName: `${SITE_BRAND_EN} Open-Source Collections`,
      listName: "Curated Open-Source Collections",
    },
    ja: {
      title: `商用ソフト代替＆目的別オープンソース特集 - ${SITE_BRAND_EN}`,
      desc: "AirDrop、Notion、Alfred、TeamViewer、録画ツールやローカルAIなど用途別の無料オープンソース代替コレクション一覧。",
      pageName: `${SITE_BRAND_EN} オープンソース特集コレクション`,
      listName: "オープンソース代替・厳選特集",
    },
    ko: {
      title: `오픈소스 대안 및 필수 설치 컬렉션 - ${SITE_BRAND_EN}`,
      desc: "AirDrop, Notion, Alfred, TeamViewer, 화면 녹화 및 로컬 AI 도구를 대체할 무료 오픈소스 소프트웨어 테마 모음입니다.",
      pageName: `${SITE_BRAND_EN} 오픈소스 컬렉션`,
      listName: "선별된 오픈소스 컬렉션",
    },
    es: {
      title: `Alternativas Open Source y Colecciones - ${SITE_BRAND_EN}`,
      desc: "Colecciones y alternativas libres a AirDrop, Notion, Alfred, TeamViewer, grabación de pantalla e IA local.",
      pageName: `Colecciones Open Source de ${SITE_BRAND_EN}`,
      listName: "Colecciones curadas",
    },
    de: {
      title: `Open-Source-Alternativen & Sammlungen - ${SITE_BRAND_EN}`,
      desc: "Kuratierte Open-Source-Alternativen und Starter-Pakete für AirDrop, Notion, Alfred, TeamViewer, Bildschirmaufnahme & lokale KI.",
      pageName: `${SITE_BRAND_EN} Open-Source-Sammlungen`,
      listName: "Kuratierte Sammlungen",
    },
  };
  const copy = meta[locale] ?? meta.en;

  return {
    title: truncateHalfWidth(copy.title, 60),
    description: copy.desc,
    canonicalUrl,
    image: ogImage,
    robots,
    locale,
    alternates: safeHreflangAlternates(origin, canonicalUrl, robots),
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: copy.pageName,
        url: canonicalUrl,
        inLanguage: LOCALE_CONFIGS[locale].htmlLang,
        publisher: buildPublisherSchema(origin, locale),
      },
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: copy.listName,
        numberOfItems: collectionsList.length,
        itemListElement: collectionsList.map((col, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: col.title,
          url: `${origin}${localizePathname(`/collections/${encodeURIComponent(col.slug)}`, locale)}`,
        })),
      },
    ],
  };
}

type CollectionSeoCopy = { title: string; heading: string; intro: string };

export function buildCollectionDetailSeo(
  collection: CollectionDetail,
  origin = "",
  locale: SupportedLocale = DEFAULT_LOCALE,
  editorial?: CollectionSeoCopy,
): SeoMetadata {
  const isZh = isChineseLocale(locale);
  const canonicalUrl = `${origin}${localizePathname(`/collections/${encodeURIComponent(collection.slug)}`, locale)}`;
  const ogImage = origin
    ? `${origin}/og/collection-${encodeURIComponent(collection.slug)}.png${getLocaleQuerySuffix(locale)}`
    : undefined;
  const topNames = collection.items
    .slice(0, 3)
    .map((entry) => entry.displayName?.trim() || entry.name)
    .filter(Boolean);
  const colText: Record<
    SupportedLocale,
    { fallbackDesc: string; featuredPrefix: (names: string) => string; titleWithCount: string }
  > = {
    zh: {
      fallbackDesc: `${collection.title}：精选 ${collection.itemCount} 款 GitHub 开源免费软件，提供中文导读与GitHub 官方下载入口。`,
      featuredPrefix: (n) => `代表方案：${n}。`,
      titleWithCount: `${collection.title}（${collection.itemCount} 款开源推荐） - ${SITE_BRAND_ZH}`,
    },
    en: {
      fallbackDesc: `${collection.title}: ${collection.itemCount} curated free open-source GitHub tools with structured specs and direct releases.`,
      featuredPrefix: (n) => `Featured: ${n}. `,
      titleWithCount: `${collection.title} (${collection.itemCount} Open-Source Picks) - ${SITE_BRAND_EN}`,
    },
    ja: {
      fallbackDesc: `${collection.title}：厳選された ${collection.itemCount} 本のオープンソースソフトを比較・配布リンク付きで紹介。`,
      featuredPrefix: (n) => `注目アプリ：${n}。`,
      titleWithCount: `${collection.title}（${collection.itemCount}選） - ${SITE_BRAND_EN}`,
    },
    ko: {
      fallbackDesc: `${collection.title}: 엄선된 ${collection.itemCount}개의 무료 오픈소스 프로젝트 비교 및 공식 다운로드 안내.`,
      featuredPrefix: (n) => `대표 앱: ${n}. `,
      titleWithCount: `${collection.title} (${collection.itemCount}선) - ${SITE_BRAND_EN}`,
    },
    es: {
      fallbackDesc: `${collection.title}: ${collection.itemCount} herramientas gratuitas de código abierto en GitHub con especificaciones y lanzamientos oficiales.`,
      featuredPrefix: (n) => `Destacadas: ${n}. `,
      titleWithCount: `${collection.title} (${collection.itemCount} opciones) - ${SITE_BRAND_EN}`,
    },
    de: {
      fallbackDesc: `${collection.title}: ${collection.itemCount} kuratierte kostenlose Open-Source-Tools auf GitHub mit Details und offiziellen Releases.`,
      featuredPrefix: (n) => `Auswahl: ${n}. `,
      titleWithCount: `${collection.title} (${collection.itemCount} Empfehlungen) - ${SITE_BRAND_EN}`,
    },
  };
  const ct = colText[locale] ?? colText.en;
  const copy = hasComparableCollectionItems(collection)
    ? editorial ?? getCollectionGuide(collection, locale)
    : undefined;
  const baseDesc = collection.description || collection.subtitle || ct.fallbackDesc;
  const normalizedDesc = baseDesc.toLowerCase();
  const missingNames = topNames.filter((name) => !normalizedDesc.includes(name.toLowerCase()));
  const catalogDesc = missingNames.length > 0
    ? `${ct.featuredPrefix(missingNames.join(isZh ? "、" : ", "))}${baseDesc}`
    : baseDesc;
  const desc = truncateMetaDescription(copy?.intro ?? catalogDesc, 160);
  const title = copy
    ? truncateHalfWidth(`${copy.title} - ${isZh ? SITE_BRAND_ZH : SITE_BRAND_EN}`, 60)
    : halfWidthLength(ct.titleWithCount) <= 60
      ? ct.titleWithCount
      : truncateHalfWidth(`${collection.title} - ${isZh ? SITE_BRAND_ZH : SITE_BRAND_EN}`, 60);

  const robots = hasComparableCollectionItems(collection) ? "index, follow" : "noindex, follow";
  const siteMeta = SITE_SEO_META[locale] ?? SITE_SEO_META.en;

  return {
    title,
    description: desc,
    canonicalUrl,
    image: ogImage,
    robots,
    locale,
    alternates: safeHreflangAlternates(origin, canonicalUrl, robots),
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: copy?.heading ?? collection.title,
        description: desc,
        url: canonicalUrl,
        inLanguage: LOCALE_CONFIGS[locale].htmlLang,
        publisher: buildPublisherSchema(origin, locale),
      },
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: collection.title,
        numberOfItems: collection.items.length,
        itemListElement: collection.items.slice(0, 48).map((item, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: item.displayName?.trim() || item.name,
          url: `${origin}${localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale)}`,
        })),
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: siteMeta.homeLabel,
            item: `${origin}${localizePathname("/", locale)}`,
          },
          {
            "@type": "ListItem",
            position: 2,
            name: siteMeta.collectionsLabel,
            item: `${origin}${localizePathname("/collections", locale)}`,
          },
          {
            "@type": "ListItem",
            position: 3,
            name: collection.title,
            item: canonicalUrl,
          },
        ],
      },
    ],
  };
}

export function buildCompareSeo(
  entries: CompareSoftwareEntry[],
  origin = "",
  slugs: string[] = [],
  locale: SupportedLocale = DEFAULT_LOCALE,
): SeoMetadata {
  const isZh = isChineseLocale(locale);
  const resolvedSlugs = entries.length >= 2 ? entries.map((e) => e.item.slug) : slugs;
  const langSuffix = getLocaleQuerySuffix(locale);
  const cmpMeta: Record<
    SupportedLocale,
    {
      pairTitle: (names: string) => string;
      pairDesc: (names: string) => string;
      pairPage: (names: string) => string;
      pairList: (names: string) => string;
      indexTitle: string;
      indexDesc: string;
      indexPage: string;
    }
  > = {
    zh: {
      pairTitle: (n) => `${n} 开源软件横向对比 — ${SITE_BRAND_NAME}`,
      pairDesc: (n) => `客观对比 ${n} 的 GitHub Star、最近活跃度、支持平台、开源协议与安装包格式。`,
      pairPage: (n) => `${n} 对比`,
      pairList: (n) => `${n} 对比列表`,
      indexTitle: `开源软件横向对比工具 — ${SITE_BRAND_NAME}`,
      indexDesc: "任选 2 至 3 款 GitHub 开源软件并排对比：Star 热度、更新频率、适用平台、开源协议与安装包格式一目了然。",
      indexPage: `${SITE_BRAND_NAME} 开源软件对比`,
    },
    en: {
      pairTitle: (n) => `${n} Comparison — ${SITE_BRAND_EN}`,
      pairDesc: (n) => `Compare ${n} side by side across GitHub stars, recent release cadence, supported platforms, licenses, and installer formats.`,
      pairPage: (n) => `${n} Comparison`,
      pairList: (n) => `${n} Matrix`,
      indexTitle: `Side-by-Side Open-Source Comparison — ${SITE_BRAND_EN}`,
      indexDesc: "Compare 2 to 3 open-source GitHub tools side by side: GitHub stars, release cadence, platforms, licenses, and package formats.",
      indexPage: `${SITE_BRAND_EN} Software Comparison`,
    },
    ja: {
      pairTitle: (n) => `${n} の比較 — ${SITE_BRAND_EN}`,
      pairDesc: (n) => `${n} の GitHub Star、更新頻度、対応OS、ライセンス、配布パッケージ形式を並べて比較します。`,
      pairPage: (n) => `${n} 比較`,
      pairList: (n) => `${n} 比較リスト`,
      indexTitle: `オープンソースソフトウェア並列比較 — ${SITE_BRAND_EN}`,
      indexDesc: "最大3つの GitHub オープンソースソフトを選択して、人気・更新状況・対応OS・ライセンスを並列比較できます。",
      indexPage: `${SITE_BRAND_EN} ソフトウェア比較`,
    },
    ko: {
      pairTitle: (n) => `${n} 비교 — ${SITE_BRAND_EN}`,
      pairDesc: (n) => `${n}의 GitHub Star, 최근 업데이트 주기, 지원 플랫폼, 라이선스 및 설치 파일 형식을 나란히 비교합니다.`,
      pairPage: (n) => `${n} 비교`,
      pairList: (n) => `${n} 비교 매트릭스`,
      indexTitle: `오픈소스 소프트웨어 나란히 비교 — ${SITE_BRAND_EN}`,
      indexDesc: "2~3개의 GitHub 오픈소스 앱을 선택해 Star, 릴리스 주기, 지원 플랫폼, 라이선스, 설치 형식을 한눈에 비교하세요.",
      indexPage: `${SITE_BRAND_EN} 소프트웨어 비교`,
    },
    es: {
      pairTitle: (n) => `Comparativa ${n} — ${SITE_BRAND_EN}`,
      pairDesc: (n) => `Compara ${n} cara a cara: estrellas en GitHub, actividad reciente, sistemas compatibles, licencias e instaladores.`,
      pairPage: (n) => `Comparativa ${n}`,
      pairList: (n) => `Tabla ${n}`,
      indexTitle: `Comparativa Técnica Open Source — ${SITE_BRAND_EN}`,
      indexDesc: "Compara de 2 a 3 herramientas de GitHub lado a lado: estrellas, lanzamientos, plataformas, licencias y paquetes.",
      indexPage: `Comparativa ${SITE_BRAND_EN}`,
    },
    de: {
      pairTitle: (n) => `${n} im Vergleich — ${SITE_BRAND_EN}`,
      pairDesc: (n) => `Vergleiche ${n} direkt anhand von GitHub-Stars, Update-Frequenz, Plattformen, Lizenzen und Paketformaten.`,
      pairPage: (n) => `${n} Vergleich`,
      pairList: (n) => `${n} Matrix`,
      indexTitle: `Open-Source-Direktvergleich — ${SITE_BRAND_EN}`,
      indexDesc: "Vergleiche 2 bis 3 Open-Source-Projekte von GitHub direkt bei Stars, Releases, Plattformen, Lizenzen und Installationsformaten.",
      indexPage: `${SITE_BRAND_EN} Software-Vergleich`,
    },
  };
  const cm = cmpMeta[locale] ?? cmpMeta.en;

  if (entries.length >= 2) {
    const names = entries.map((e) => e.item.displayName?.trim() || e.item.name);
    const joinedTitle = names.join(" vs ");
    const joinedDesc = names.join(isZh ? "、" : " vs ");
    const guide = comparisonGuide(resolvedSlugs, locale);
    const pairSlug = [...resolvedSlugs].sort().join("-vs-");
    const canonicalUrl = `${origin}${localizePathname(`/compare/${encodeURIComponent(pairSlug)}`, locale)}`;
    const robots = guide ? "index, follow" : "noindex, follow";
    return {
      title: truncateHalfWidth(cm.pairTitle(joinedTitle), 60),
      description: guide ?? cm.pairDesc(joinedDesc),
      canonicalUrl,
      image: origin
        ? `${origin}/og/compare-${encodeURIComponent(pairSlug)}.png${langSuffix}`
        : undefined,
      robots,
      locale,
      alternates: safeHreflangAlternates(origin, canonicalUrl, robots),
      jsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "WebPage",
          name: cm.pairPage(joinedTitle),
          url: canonicalUrl,
          inLanguage: LOCALE_CONFIGS[locale].htmlLang,
          publisher: buildPublisherSchema(origin, locale),
        },
        {
          "@context": "https://schema.org",
          "@type": "ItemList",
          name: cm.pairList(joinedTitle),
          numberOfItems: entries.length,
          itemListElement: entries.map((e, idx) => ({
            "@type": "ListItem",
            position: idx + 1,
            name: e.item.displayName?.trim() || e.item.name,
            url: `${origin}${localizePathname(`/software/${encodeURIComponent(e.item.slug)}`, locale)}`,
          })),
        },
      ],
    };
  }
  const canonicalUrl = `${origin}${localizePathname("/compare", locale)}`;
  const robots = "index, follow";
  return {
    title: truncateHalfWidth(cm.indexTitle, 60),
    description: cm.indexDesc,
    canonicalUrl,
    image: origin ? `${origin}/og/compare.png${langSuffix}` : undefined,
    robots,
    locale,
    alternates: safeHreflangAlternates(origin, canonicalUrl, robots),
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebPage",
        name: cm.indexPage,
        url: canonicalUrl,
        inLanguage: LOCALE_CONFIGS[locale].htmlLang,
        publisher: buildPublisherSchema(origin, locale),
      },
    ],
  };
}

export function buildTrendingSeo(origin = "", locale: SupportedLocale = DEFAULT_LOCALE): SeoMetadata {
  const titles: Record<SupportedLocale, string> = {
    zh: `GitHub 全球日榜（已审核软件） — ${SITE_BRAND_NAME}`,
    en: `GitHub Daily Board (Reviewed Software) — ${SITE_BRAND_EN}`,
    ja: `GitHub 日次ランキング（審査済み） — ${SITE_BRAND_EN}`,
    ko: `GitHub 일간 보드 (검토 완료) — ${SITE_BRAND_EN}`,
    es: `Tabla Diaria de GitHub — ${SITE_BRAND_EN}`,
    de: `GitHub-Tagesboard — ${SITE_BRAND_EN}`,
  };
  const descs: Record<SupportedLocale, string> = {
    zh: "展示自建 RSSHub GitHub 全球日榜中通过独立软件与实用性审核且仍公开的项目。",
    en: "Daily GitHub trending repositories that pass standalone software review and remain published.",
    ja: "RSSHub 日次フィードのうち審査を通過し公開中のソフトウェアを掲載しています。",
    ko: "일간 RSSHub 피드 중 독립 소프트웨어 검토를 통과한 공개 프로젝트를 보여줍니다.",
    es: "Proyectos diarios de GitHub revisados y publicados.",
    de: "Tägliche GitHub-Trends mit bestandener Softwareprüfung.",
  };
  return {
    title: titles[locale] ?? titles.en,
    description: descs[locale] ?? descs.en,
    canonicalUrl: `${origin}${localizePathname("/trending", locale)}`,
    robots: "noindex, follow",
    locale,
    jsonLd: [],
  };
}

export function buildWeeklyArchiveSeo(
  entries: ReadonlyArray<{ weekStart: string; title: string }>,
  origin = "",
  locale: SupportedLocale = DEFAULT_LOCALE,
  page = 1,
): SeoMetadata {
  const titles: Record<SupportedLocale, string> = {
    zh: `开源软件周刊 — ${SITE_BRAND_NAME}`,
    en: `Weekly Open-Source Digest — ${SITE_BRAND_EN}`,
    ja: `オープンソースソフトウェア週報 — ${SITE_BRAND_EN}`,
    ko: `오픈소스 소프트웨어 주간 요약 — ${SITE_BRAND_EN}`,
    es: `Resumen Semanal Open Source — ${SITE_BRAND_EN}`,
    de: `Open-Source-Wochenübersicht — ${SITE_BRAND_EN}`,
  };
  const descs: Record<SupportedLocale, string> = {
    zh: "按周汇总上一自然周 GitHub 全球日榜中通过审核且仍公开的软件与新收录。",
    en: "Weekly archive of reviewed open-source software from GitHub daily boards and new additions.",
    ja: "前週の GitHub 日次ランキングから審査済みのソフトウェアをまとめたアーカイブです。",
    ko: "지난주 GitHub 일간 보드에서 검토를 통과한 오픈소스 소프트웨어 주간 아카이브입니다.",
    es: "Archivo semanal de software libre revisado procedente de GitHub.",
    de: "Wöchentliches Archiv geprüfter Open-Source-Software aus den GitHub-Trends.",
  };
  const baseUrl = `${origin}${localizePathname("/weekly", locale)}`;
  const canonicalUrl = page > 1 ? `${baseUrl}?page=${page}` : baseUrl;
  const robots = entries.length > 0 ? "index, follow" : "noindex, follow";
  return {
    title: titles[locale] ?? titles.en,
    description: descs[locale] ?? descs.en,
    canonicalUrl,
    robots,
    locale,
    // Omit archive cross-locale hreflang when per-locale pagination may differ.
    jsonLd: entries.length > 0
      ? [
          {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            name: titles[locale] ?? titles.en,
            url: canonicalUrl,
            inLanguage: LOCALE_CONFIGS[locale].htmlLang,
            publisher: buildPublisherSchema(origin, locale),
          },
          {
            "@context": "https://schema.org",
            "@type": "ItemList",
            numberOfItems: entries.length,
            itemListElement: entries.map((entry, idx) => ({
              "@type": "ListItem",
              position: idx + 1,
              name: entry.title,
              url: `${origin}${localizePathname(`/weekly/${encodeURIComponent(entry.weekStart)}`, locale)}`,
            })),
          },
        ]
      : [],
  };
}

export function buildWeeklyDetailSeo(
  issue: {
    weekStart: string;
    title: string;
    intro: string;
    publishedAt: string;
    publishedLocales: SupportedLocale[];
    boardItems: ReadonlyArray<{ slug: string; name: string }>;
  },
  origin = "",
  locale: SupportedLocale = DEFAULT_LOCALE,
): SeoMetadata {
  const path = `/weekly/${encodeURIComponent(issue.weekStart)}`;
  const canonicalUrl = `${origin}${localizePathname(path, locale)}`;
  const alternates = issue.publishedLocales.map((code) => ({
    hreflang: LOCALE_CONFIGS[code].hreflang,
    href: `${origin}${localizePathname(path, code)}`,
  }));
  if (issue.publishedLocales.includes("en")) {
    alternates.push({
      hreflang: "x-default",
      href: `${origin}${localizePathname(path, "en")}`,
    });
  }
  return {
    title: `${issue.title} — ${isChineseLocale(locale) ? SITE_BRAND_NAME : SITE_BRAND_EN}`,
    description: truncateMetaDescription(issue.intro, 160),
    canonicalUrl,
    robots: "index, follow",
    locale,
    alternates,
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: issue.title,
        description: issue.intro,
        datePublished: issue.publishedAt,
        inLanguage: LOCALE_CONFIGS[locale].htmlLang,
        mainEntityOfPage: canonicalUrl,
        publisher: buildPublisherSchema(origin, locale),
      },
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: issue.title,
        numberOfItems: issue.boardItems.length,
        itemListElement: issue.boardItems.map((card, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: card.name,
          url: `${origin}${localizePathname(`/software/${encodeURIComponent(card.slug)}`, locale)}`,
        })),
      },
    ],
  };
}

export function buildNotFoundSeo(
  origin = "",
  currentUrl = "",
  locale: SupportedLocale = DEFAULT_LOCALE,
): SeoMetadata {
  return {
    title: (SITE_SEO_META[locale] ?? SITE_SEO_META.en).notFoundTitle,
    description: getSiteDefaultDesc(locale),
    canonicalUrl: currentUrl || `${origin}${localizePathname("/", locale)}`,
    robots: "noindex, nofollow",
    locale,
    jsonLd: [],
  };
}

function setMetaTag(attrName: "name" | "property", attrValue: string, content: string) {
  if (typeof document === "undefined") return;
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attrName}="${attrValue}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function setLinkTag(rel: "canonical" | "prev" | "next", href: string | undefined) {
  if (typeof document === "undefined") return;
  const existing = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!href) {
    existing?.remove();
    return;
  }
  const link = existing ?? document.createElement("link");
  if (!existing) {
    link.setAttribute("rel", rel);
    document.head.appendChild(link);
  }
  link.setAttribute("href", href);
}

function setHreflangLinks(alternates: Array<{ hreflang: string; href: string }> | undefined) {
  if (typeof document === "undefined") return;
  document.head.querySelectorAll('link[rel="alternate"][hreflang]').forEach((node) => node.remove());
  for (const alt of alternates ?? []) {
    const link = document.createElement("link");
    link.setAttribute("rel", "alternate");
    link.setAttribute("hreflang", alt.hreflang);
    link.setAttribute("href", alt.href);
    document.head.appendChild(link);
  }
}

function setJsonLd(payload: Array<Record<string, unknown>>) {
  if (typeof document === "undefined") return;
  let script = document.head.querySelector<HTMLScriptElement>('script#seo-jsonld[type="application/ld+json"]');
  if (!script) {
    script = document.createElement("script");
    script.id = "seo-jsonld";
    script.type = "application/ld+json";
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(payload);
}

function removeMetaTag(attrName: "name" | "property", attrValue: string) {
  if (typeof document === "undefined") return;
  document.head.querySelector(`meta[${attrName}="${attrValue}"]`)?.remove();
}

function applySeoMetadata(meta: SeoMetadata) {
  const locale = meta.locale ?? DEFAULT_LOCALE;
  if (typeof document !== "undefined") {
    document.documentElement.lang = LOCALE_CONFIGS[locale].htmlLang;
  }
  document.title = meta.title;
  setMetaTag("name", "description", meta.description);
  setMetaTag("name", "robots", meta.robots ?? "index, follow");
  setMetaTag("property", "og:title", meta.title);
  setMetaTag("property", "og:description", meta.description);
  setMetaTag("property", "og:type", "website");
  setMetaTag("property", "og:url", meta.canonicalUrl);
  setMetaTag("property", "og:locale", LOCALE_CONFIGS[locale].ogLocale);
  setMetaTag(
    "property",
    "og:site_name",
    (SITE_SEO_META[locale] ?? SITE_SEO_META.en).siteName,
  );
  setMetaTag("name", "twitter:card", meta.image ? "summary_large_image" : "summary");
  setMetaTag("name", "twitter:title", meta.title);
  setMetaTag("name", "twitter:description", meta.description);
  if (meta.image) {
    setMetaTag("property", "og:image", meta.image);
    setMetaTag("name", "twitter:image", meta.image);
  } else {
    removeMetaTag("property", "og:image");
    removeMetaTag("name", "twitter:image");
  }
  setLinkTag("canonical", meta.canonicalUrl);
  setLinkTag("prev", meta.prevUrl);
  setLinkTag("next", meta.nextUrl);
  setHreflangLinks(meta.alternates);
  setJsonLd(meta.jsonLd);
}

export function applyCatalogSeo(
  items: SoftwareListItem[],
  activeTag = "",
  activeCategory = "",
  options: CatalogSeoOptions = {},
) {
  if (typeof window === "undefined") return;
  applySeoMetadata(
    buildCatalogSeo(items, activeTag, activeCategory, window.location.origin, window.location.href, {
      pathname: window.location.pathname,
      ...options,
    }),
  );
}

export function applyDetailSeo(
  item: Software,
  packages: SoftwarePackage[],
  locale: SupportedLocale = DEFAULT_LOCALE,
) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildDetailSeo(item, packages, window.location.origin, locale));
}

export function applyCollectionsIndexSeo(
  collectionsList: CollectionSummary[],
  locale: SupportedLocale = DEFAULT_LOCALE,
) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildCollectionsIndexSeo(collectionsList, window.location.origin, locale));
}

export function applyCollectionDetailSeo(
  collection: CollectionDetail,
  locale: SupportedLocale = DEFAULT_LOCALE,
  editorial?: CollectionSeoCopy,
) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildCollectionDetailSeo(collection, window.location.origin, locale, editorial));
}

export function applyCompareSeo(
  entries: CompareSoftwareEntry[],
  slugs: string[] = [],
  locale: SupportedLocale = DEFAULT_LOCALE,
) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildCompareSeo(entries, window.location.origin, slugs, locale));
}

export function applyTrendingSeo(locale: SupportedLocale = DEFAULT_LOCALE) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildTrendingSeo(window.location.origin, locale));
}

export function applyWeeklyArchiveSeo(
  entries: ReadonlyArray<{ weekStart: string; title: string; publishedAt: string }>,
  locale: SupportedLocale = DEFAULT_LOCALE,
  page = 1,
) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildWeeklyArchiveSeo(entries, window.location.origin, locale, page));
}

export function applyWeeklyDetailSeo(
  issue: {
    weekStart: string;
    title: string;
    intro: string;
    publishedAt: string;
    publishedLocales: SupportedLocale[];
    boardItems: ReadonlyArray<{ slug: string; name: string }>;
  },
  locale: SupportedLocale = DEFAULT_LOCALE,
) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildWeeklyDetailSeo(issue, window.location.origin, locale));
}
