import type {
  CollectionDetail,
  CollectionSummary,
  CompareSoftwareEntry,
  Software,
  SoftwareListItem,
  SoftwarePackage,
} from "@openpick/shared/software";
import { getAvailableMirrors, getCurrentMirrors } from "./download.ts";

export const SITE_BRAND_ZH = "软架";
export const SITE_BRAND_EN = "SoftRack";
export const SITE_BRAND_NAME = `${SITE_BRAND_ZH} ${SITE_BRAND_EN}`;
export const SITE_SUBTITLE = "开源软件精选";
export const SITE_ICON_URL = "/favicon.svg?v=2";
export const SITE_DEFAULT_TITLE = `${SITE_BRAND_NAME} · ${SITE_SUBTITLE} — GitHub 开源软件中文导读与国内网盘高速下载`;
export const SITE_DEFAULT_DESC =
  "软架 SoftRack 开源软件精选：收录 GitHub 持续维护的高质量开源桌面与跨平台软件，提供中文功能介绍、原版 README 与迅雷/百度/123云盘国内高速下载。";

export const PUBLISHER_SAME_AS = [
  "https://ljhboard.cn",
  "https://news.ljhboard.cn/",
  "https://blog.ljhboard.cn/",
  "https://token.ljhboard.cn/",
  "https://github.com/ljh12138164",
];

const CATEGORY_SCHEMA_MAP: Record<string, string> = {
  开发工具: "DeveloperApplication",
  终端命令行: "DeveloperApplication",
  文本编辑器: "DeveloperApplication",
  "AI 工具": "DeveloperApplication",
  办公效率: "BusinessApplication",
  笔记与知识库: "BusinessApplication",
  影音媒体: "MultimediaApplication",
  截图与录屏: "MultimediaApplication",
  安全与密码: "SecurityApplication",
  文件传输: "UtilitiesApplication",
  快捷启动: "UtilitiesApplication",
  文件搜索: "UtilitiesApplication",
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
  jsonLd: Array<Record<string, unknown>>;
}

export interface CatalogSeoOptions {
  pathname?: string;
  query?: string;
  platform?: string;
  mirror?: string;
  page?: number;
  totalPages?: number;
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

function formatShortPlatforms(raw: string): string {
  const lower = raw.toLowerCase();
  const labels: string[] = [];
  if (lower.includes("windows")) labels.push("Win");
  if (lower.includes("macos") || lower.includes("mac")) labels.push("Mac");
  if (lower.includes("linux")) labels.push("Linux");
  if (lower.includes("android")) labels.push("Android");
  if (lower.includes("ios")) labels.push("iOS");
  if (!labels.length) return "开源版";
  return labels.slice(0, 3).join("/");
}

function buildPublisherSchema(origin: string): Record<string, unknown> {
  return {
    "@type": "Organization",
    name: `${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
    alternateName: [SITE_BRAND_ZH, SITE_BRAND_EN],
    url: `${origin}/`,
    ...(origin ? { logo: `${origin}${SITE_ICON_URL}` } : {}),
    sameAs: PUBLISHER_SAME_AS,
  };
}

function buildCatalogUrl(
  origin: string,
  paramsInput: { category?: string; tag?: string; platform?: string; page?: number },
): string {
  const params = new URLSearchParams();
  if (paramsInput.category) params.set("category", paramsInput.category);
  if (paramsInput.tag) params.set("tag", paramsInput.tag);
  if (paramsInput.platform) params.set("platform", paramsInput.platform);
  if (paramsInput.page && paramsInput.page > 1) params.set("page", String(paramsInput.page));
  const qs = params.toString();
  return qs ? `${origin}/catalog?${qs}` : `${origin}/catalog`;
}

export function buildCatalogSeo(
  items: SoftwareListItem[],
  activeTag = "",
  activeCategory = "",
  origin = "",
  currentUrl = "",
  options: CatalogSeoOptions = {},
): SeoMetadata {
  const pathname =
    options.pathname ?? (currentUrl ? new URL(currentUrl, origin || "https://example.invalid").pathname : "/");
  const isCatalog = pathname === "/catalog";
  const query = options.query?.trim() ?? "";
  const platform = options.platform?.trim() ?? "";
  const mirror = options.mirror?.trim() ?? "";
  const page = Math.max(1, options.page ?? 1);
  const totalPages = Math.max(1, options.totalPages ?? 1);
  const filterParts = [activeCategory, activeTag, platform].filter(Boolean);
  const isMultiFacetOrMirror = filterParts.length > 1 || Boolean(mirror);
  const filterLabel = filterParts.join(" · ");
  const pageSuffix = page > 1 ? ` - 第 ${page} 页` : "";

  let title = SITE_DEFAULT_TITLE;
  let description = SITE_DEFAULT_DESC;
  let canonicalUrl = isCatalog ? `${origin}/catalog` : `${origin}/`;
  let prevUrl: string | undefined;
  let nextUrl: string | undefined;
  let robots = "index, follow";

  if (query) {
    title = `搜索「${query}」开源软件 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`;
    description = `在 ${SITE_BRAND_NAME} 中搜索与「${query}」相关的 GitHub 开源桌面与跨平台软件及国内网盘下载地址。`;
    canonicalUrl = `${origin}/catalog`;
    robots = "noindex, follow";
  } else if (isMultiFacetOrMirror) {
    title = filterLabel
      ? `${filterLabel}开源软件筛选${pageSuffix} — ${SITE_BRAND_NAME}`
      : `国内网盘加速开源软件筛选${pageSuffix} — ${SITE_BRAND_NAME}`;
    description = `按组合条件筛选 ${SITE_BRAND_NAME} 开源软件目录，快速定位支持对应系统与国内高速网盘镜像的 GitHub 开源项目。`;
    canonicalUrl = activeCategory
      ? buildCatalogUrl(origin, { category: activeCategory })
      : platform
        ? buildCatalogUrl(origin, { platform })
        : `${origin}/catalog`;
    robots = "noindex, follow";
  } else if (filterLabel) {
    title = `${filterLabel}开源软件下载与推荐${pageSuffix} — ${SITE_BRAND_NAME}`;
    description = `精选「${filterLabel}」GitHub 开源免费软件，支持迅雷/百度/123云盘国内高速下载，附中文功能介绍与多平台安装包。`;
    canonicalUrl = buildCatalogUrl(origin, {
      category: activeCategory,
      tag: activeTag,
      platform,
      page,
    });
  } else if (isCatalog) {
    title = `开源软件目录与下载${pageSuffix} — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`;
    description = `按分类、标签、适用系统（Windows / macOS / Linux / Android / iOS）浏览 ${SITE_BRAND_NAME} 全部 GitHub 开源软件，支持国内网盘高速下载与中文功能导读。`;
    canonicalUrl = buildCatalogUrl(origin, { page });
  }

  if (isCatalog && !query && !isMultiFacetOrMirror && totalPages > 1) {
    if (page > 1) {
      prevUrl = buildCatalogUrl(origin, {
        category: activeCategory,
        tag: activeTag,
        platform,
        page: page - 1,
      });
    }
    if (page < totalPages) {
      nextUrl = buildCatalogUrl(origin, {
        category: activeCategory,
        tag: activeTag,
        platform,
        page: page + 1,
      });
    }
  }

  return {
    title,
    description,
    canonicalUrl,
    prevUrl,
    nextUrl,
    image: origin ? `${origin}/og/site.png` : undefined,
    robots,
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: `${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
        alternateName: [SITE_BRAND_ZH, SITE_BRAND_EN, SITE_BRAND_NAME],
        url: `${origin}/`,
        description: SITE_DEFAULT_DESC,
        inLanguage: "zh-CN",
        publisher: buildPublisherSchema(origin),
        potentialAction: {
          "@type": "SearchAction",
          target: `${origin}/catalog?q={search_term_string}`,
          "query-input": "required name=search_term_string",
        },
      },
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: filterLabel ? `${filterLabel} — ${SITE_BRAND_NAME} 开源软件目录` : `${SITE_BRAND_NAME} 开源软件目录`,
        numberOfItems: items.length,
        itemListElement: items.slice(0, 48).map((item, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: item.name,
          url: `${origin}/software/${encodeURIComponent(item.slug)}`,
        })),
      },
    ],
  };
}

export function buildDetailFaqItems(item: Software, packages: SoftwarePackage[]): DetailFaqItem[] {
  const mirrors = getAvailableMirrors(
    item.xunleiUrl || item.baiduUrl || item.pan123Url
      ? item
      : {
          xunleiUrl: packages.find((p) => p.xunleiUrl)?.xunleiUrl,
          baiduUrl: packages.find((p) => p.baiduUrl)?.baiduUrl,
          pan123Url: packages.find((p) => p.pan123Url)?.pan123Url,
        },
  );
  const licenseLabel = item.license?.trim() || "开源协议";
  const archLabels = Array.from(
    new Set(
      packages
        .map((pkg) => [pkg.os, pkg.arch].filter(Boolean).join(" "))
        .filter(Boolean),
    ),
  ).slice(0, 6);
  const hasSha256 = Boolean(item.sha256) || packages.some((pkg) => Boolean(pkg.sha256));
  const updatedDate =
    item.updatedAt && !Number.isNaN(Date.parse(item.updatedAt))
      ? new Date(item.updatedAt).toISOString().slice(0, 10)
      : "";

  const downloadAnswer =
    mirrors.length > 0
      ? `${item.name} 当前已提供 ${mirrors.map((m) => m.label).join("、")}国内高速镜像，同时保留 GitHub 官方 Release 直链。${
          hasSha256
            ? "页面同步提供官方安装包 SHA-256 校验值，下载后可核对文件完整性，确保纯净原包无捆绑。"
            : "所有网盘镜像均同步自 GitHub 官方发布页，纯净原包无二次捆绑。"
        }`
      : `${item.name} 提供 GitHub 官方 Release 原版安装包直链。${
          hasSha256
            ? "页面同步提供安装包 SHA-256 校验值，下载后可核对文件完整性，确保纯净无捆绑。"
            : "所有安装包直链均源自项目官方发布页，纯净原包无二次捆绑。"
        }`;

  return [
    {
      question: `${item.name} 是免费开源软件吗？`,
      answer: `是的，${item.name} 是在 GitHub 公开托管的开源项目，采用 ${licenseLabel} 许可协议，可免费下载与使用。`,
    },
    {
      question: `${item.name} 支持哪些操作系统与芯片架构？`,
      answer:
        archLabels.length > 0
          ? `${item.name} 适用于 ${item.platform}，本站已整理 ${packages.length} 个官方安装包（涵盖 ${archLabels.join("、")}），打开页面时会自动推荐适配当前设备的安装包。`
          : `${item.name} 主要支持 ${item.platform}，可直接前往下载区获取对应平台的官方发布版本。`,
    },
    {
      question: `国内如何高速下载 ${item.name}？安装包安全吗？`,
      answer: downloadAnswer,
    },
    {
      question: `${item.name} 当前收录的最新版本是什么？`,
      answer: `本站当前收录的 ${item.name} 版本为 ${item.version}${updatedDate ? `（最近同步于 ${updatedDate}）` : ""}${
        item.stars > 0 ? `，GitHub 累计 ${item.stars.toLocaleString("en-US")} Stars` : ""
      }。`,
    },
  ];
}
export function buildDetailSeo(item: Software, packages: SoftwarePackage[], origin = ""): SeoMetadata {
  const canonicalUrl = `${origin}/software/${encodeURIComponent(item.slug)}`;
  const current = getCurrentMirrors(item);
  const latestPackages = packages.filter((pkg) => pkg.version === item.version);
  const mirrors = current.length ? current : getAvailableMirrors({
    xunleiUrl: latestPackages.find((p) => p.xunleiUrl)?.xunleiUrl,
    baiduUrl: latestPackages.find((p) => p.baiduUrl)?.baiduUrl,
    pan123Url: latestPackages.find((p) => p.pan123Url)?.pan123Url,
  });
  const shortOs = formatShortPlatforms(item.platform);
  const mirrorBadge =
    mirrors.length > 0
      ? `${mirrors
          .slice(0, 2)
          .map((m) => m.shortLabel)
          .join("/")}网盘`
      : "开源最新版";
  const title = `${item.name} 下载与中文介绍（${shortOs} · ${mirrorBadge}） - ${SITE_BRAND_NAME}`;
  const mirrorDesc =
    mirrors.length > 0
      ? `提供${mirrors.map((m) => m.label).join("、")}国内高速下载与官方源，`
      : "提供 GitHub 官方安装包直链，";
  const description = `${item.name}（${item.version}）是什么？${item.summary} 支持 ${item.platform}，${item.license} 开源免费。${mirrorDesc}原版纯净无捆绑，附中文功能介绍与使用说明。`.slice(
    0,
    160,
  );
  const screenshotImage = isRasterOgImage(item.previewImageUrl) ? item.previewImageUrl : undefined;
  const ogCardImage = origin ? `${origin}/og/${encodeURIComponent(item.slug)}.png` : screenshotImage;
  const dateModified =
    item.updatedAt && !Number.isNaN(Date.parse(item.updatedAt))
      ? new Date(item.updatedAt).toISOString()
      : undefined;

  const softwareAppSchema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: item.name,
    description: item.summary,
    applicationCategory: CATEGORY_SCHEMA_MAP[item.category] ?? "UtilitiesApplication",
    applicationSubCategory: item.category,
    keywords: (item.tags ?? []).join(", "),
    operatingSystem: item.platform,
    softwareVersion: item.version,
    license: item.license,
    isAccessibleForFree: true,
    inLanguage: "zh-CN",
    url: canonicalUrl,
    downloadUrl: `${canonicalUrl}#downloads`,
    sameAs: [item.repositoryUrl],
    publisher: buildPublisherSchema(origin),
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "CNY",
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

  const faqItems = buildDetailFaqItems(item, packages);

  return {
    title,
    description,
    canonicalUrl,
    image: ogCardImage,
    robots: "index, follow",
    jsonLd: [
      softwareAppSchema,
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: `${SITE_BRAND_NAME} 首页`,
            item: `${origin}/`,
          },
          {
            "@type": "ListItem",
            position: 2,
            name: item.category,
            item: `${origin}/catalog?category=${encodeURIComponent(item.category)}`,
          },
          {
            "@type": "ListItem",
            position: 3,
            name: item.name,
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
    ],
  };
}

export function buildCollectionsIndexSeo(
  collectionsList: CollectionSummary[],
  origin = "",
): SeoMetadata {
  const canonicalUrl = `${origin}/collections`;
  return {
    title: `开源平替与装机合集专题 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
    description:
      "按场景与商业软件平替整理的 GitHub 开源软件专题：涵盖 AirDrop、Notion、Alfred、TeamViewer、1Password 等开源替代方案与新机装机必备清单。",
    canonicalUrl,
    image: origin ? `${origin}/og/site.png` : undefined,
    robots: "index, follow",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: `${SITE_BRAND_NAME} 开源平替与装机合集`,
        url: canonicalUrl,
        inLanguage: "zh-CN",
        publisher: buildPublisherSchema(origin),
      },
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: "开源平替与场景合集",
        numberOfItems: collectionsList.length,
        itemListElement: collectionsList.map((col, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: col.title,
          url: `${origin}/collections/${encodeURIComponent(col.slug)}`,
        })),
      },
    ],
  };
}

export function buildCollectionDetailSeo(collection: CollectionDetail, origin = ""): SeoMetadata {
  const canonicalUrl = `${origin}/collections/${encodeURIComponent(collection.slug)}`;
  const ogImage = origin ? `${origin}/og/collection-${encodeURIComponent(collection.slug)}.png` : undefined;
  const desc = (
    collection.description ||
    collection.subtitle ||
    `${collection.title}：精选 ${collection.itemCount} 款 GitHub 开源免费软件，提供中文导读与国内网盘高速下载。`
  ).slice(0, 160);
  return {
    title: `${collection.title}（${collection.itemCount} 款开源推荐） — ${SITE_BRAND_NAME}`,
    description: desc,
    canonicalUrl,
    image: ogImage,
    robots: "index, follow",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: collection.title,
        description: desc,
        url: canonicalUrl,
        inLanguage: "zh-CN",
        publisher: buildPublisherSchema(origin),
      },
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: collection.title,
        numberOfItems: collection.items.length,
        itemListElement: collection.items.slice(0, 48).map((item, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: item.name,
          url: `${origin}/software/${encodeURIComponent(item.slug)}`,
        })),
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: `${SITE_BRAND_NAME} 首页`, item: `${origin}/` },
          { "@type": "ListItem", position: 2, name: "平替与合集", item: `${origin}/collections` },
          { "@type": "ListItem", position: 3, name: collection.title, item: canonicalUrl },
        ],
      },
    ],
  };
}

export function buildCompareSeo(entries: CompareSoftwareEntry[], origin = "", slugs: string[] = []): SeoMetadata {
  const resolvedSlugs = entries.length >= 2 ? entries.map((e) => e.item.slug) : slugs;
  if (entries.length >= 2) {
    const names = entries.map((e) => e.item.name);
    const pairSlug = resolvedSlugs.join("-vs-");
    const canonicalUrl = `${origin}/compare/${encodeURIComponent(pairSlug)}`;
    return {
      title: `${names.join(" vs ")} 开源软件横向对比 — ${SITE_BRAND_NAME}`,
      description: `客观对比 ${names.join("、")} 的 GitHub Star、最近活跃度、支持平台、开源协议与安装包格式。`,
      canonicalUrl,
      image: origin ? `${origin}/og/compare-${encodeURIComponent(pairSlug)}.png` : undefined,
      robots: "index, follow",
      jsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "WebPage",
          name: `${names.join(" vs ")} 对比`,
          url: canonicalUrl,
          inLanguage: "zh-CN",
          publisher: buildPublisherSchema(origin),
        },
        {
          "@context": "https://schema.org",
          "@type": "ItemList",
          name: `${names.join(" vs ")} 对比列表`,
          numberOfItems: entries.length,
          itemListElement: entries.map((e, idx) => ({
            "@type": "ListItem",
            position: idx + 1,
            name: e.item.name,
            url: `${origin}/software/${encodeURIComponent(e.item.slug)}`,
          })),
        },
      ],
    };
  }
  return {
    title: `开源软件横向对比工具 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
    description:
      "任选 2 至 3 款 GitHub 开源软件并排对比：Star 热度、更新频率、适用平台、开源协议与安装包格式一目了然。",
    canonicalUrl: `${origin}/compare`,
    image: origin ? `${origin}/og/compare.png` : undefined,
    robots: "index, follow",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebPage",
        name: `${SITE_BRAND_NAME} 开源软件对比`,
        url: `${origin}/compare`,
        inLanguage: "zh-CN",
        publisher: buildPublisherSchema(origin),
      },
    ],
  };
}

export function buildNotFoundSeo(origin = "", currentUrl = ""): SeoMetadata {
  return {
    title: `页面不存在 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
    description: SITE_DEFAULT_DESC,
    canonicalUrl: currentUrl || `${origin}/`,
    robots: "noindex, nofollow",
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
  document.title = meta.title;
  setMetaTag("name", "description", meta.description);
  setMetaTag("name", "robots", meta.robots ?? "index, follow");
  setMetaTag("property", "og:title", meta.title);
  setMetaTag("property", "og:description", meta.description);
  setMetaTag("property", "og:type", "website");
  setMetaTag("property", "og:url", meta.canonicalUrl);
  setMetaTag("property", "og:site_name", `${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`);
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

export function applyDetailSeo(item: Software, packages: SoftwarePackage[]) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildDetailSeo(item, packages, window.location.origin));
}

export function applyCollectionsIndexSeo(collectionsList: CollectionSummary[]) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildCollectionsIndexSeo(collectionsList, window.location.origin));
}

export function applyCollectionDetailSeo(collection: CollectionDetail) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildCollectionDetailSeo(collection, window.location.origin));
}

export function applyCompareSeo(entries: CompareSoftwareEntry[], slugs: string[] = []) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildCompareSeo(entries, window.location.origin, slugs));
}
