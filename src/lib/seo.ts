import type { Software, SoftwareListItem, SoftwarePackage } from "../../shared/software.ts";

export const SITE_BRAND_NAME = "OpenPick";
export const SITE_SUBTITLE = "开源软件精选";
export const SITE_DEFAULT_TITLE = `${SITE_BRAND_NAME} · ${SITE_SUBTITLE} — 发现真正好用的 GitHub 开源桌面与跨端软件`;
export const SITE_DEFAULT_DESC =
  "OpenPick 开源软件精选：收录 GitHub 上持续维护的高质量开源桌面与跨平台软件，提供中文 AI 概要、原版 README、多系统架构安装包直链、SHA-256 校验与国内网盘镜像。";

export interface SeoMetadata {
  title: string;
  description: string;
  canonicalUrl: string;
  robots?: string;
  jsonLd: Array<Record<string, unknown>>;
}

export function buildCatalogSeo(
  items: SoftwareListItem[],
  activeTag = "",
  activeCategory = "",
  origin = "",
  currentUrl = "",
): SeoMetadata {
  const filterLabel = activeTag || activeCategory;
  const title = filterLabel
    ? `${filterLabel}开源软件精选 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`
    : SITE_DEFAULT_TITLE;
  const description = filterLabel
    ? `浏览 ${SITE_BRAND_NAME} 精选的「${filterLabel}」类 GitHub 开源软件，获取多平台官方安装包、SHA-256 校验与中文概要。`
    : SITE_DEFAULT_DESC;
  const canonicalUrl = filterLabel && currentUrl ? currentUrl : `${origin}/`;

  return {
    title,
    description,
    canonicalUrl,
    robots: "index, follow",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: `${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
        alternateName: SITE_BRAND_NAME,
        url: `${origin}/`,
        description: SITE_DEFAULT_DESC,
        inLanguage: "zh-CN",
        potentialAction: {
          "@type": "SearchAction",
          target: `${origin}/?q={search_term_string}`,
          "query-input": "required name=search_term_string",
        },
      },
      {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: `${SITE_BRAND_NAME} 开源软件目录`,
        numberOfItems: items.length,
        itemListElement: items.slice(0, 30).map((item, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: item.name,
          url: `${origin}/software/${encodeURIComponent(item.slug)}`,
        })),
      },
    ],
  };
}

export function buildDetailSeo(item: Software, packages: SoftwarePackage[], origin = ""): SeoMetadata {
  const canonicalUrl = `${origin}/software/${encodeURIComponent(item.slug)}`;
  const tagsSuffix = item.tags?.length ? `（${item.tags.slice(0, 2).join(" / ")}）` : "";
  const title = `${item.name} ${item.version} 下载与中文介绍${tagsSuffix} — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`;
  const description = `${item.name} (${item.version})：${item.summary} 支持 ${item.platform}，开源协议 ${item.license}，提供 GitHub 官方安装包直链、SHA-256 校验值与中文概要。`.slice(
    0,
    160,
  );

  return {
    title,
    description,
    canonicalUrl,
    robots: "index, follow",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: item.name,
        description: item.summary,
        applicationCategory: item.category,
        keywords: (item.tags ?? []).join(", "),
        operatingSystem: item.platform,
        softwareVersion: item.version,
        license: item.license,
        url: canonicalUrl,
        downloadUrl: packages[0]?.officialUrl || item.officialUrl,
        sameAs: [item.repositoryUrl],
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "CNY",
        },
      },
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
            item: `${origin}/?category=${encodeURIComponent(item.category)}`,
          },
          {
            "@type": "ListItem",
            position: 3,
            name: item.name,
            item: canonicalUrl,
          },
        ],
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

function setCanonicalLink(href: string) {
  if (typeof document === "undefined") return;
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement("link");
    link.setAttribute("rel", "canonical");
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

function applySeoMetadata(meta: SeoMetadata) {
  document.title = meta.title;
  setMetaTag("name", "description", meta.description);
  setMetaTag("property", "og:title", meta.title);
  setMetaTag("property", "og:description", meta.description);
  setMetaTag("property", "og:type", "website");
  setMetaTag("property", "og:url", meta.canonicalUrl);
  setMetaTag("property", "og:site_name", `${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`);
  setMetaTag("name", "twitter:card", "summary");
  setMetaTag("name", "twitter:title", meta.title);
  setMetaTag("name", "twitter:description", meta.description);
  setCanonicalLink(meta.canonicalUrl);
  setJsonLd(meta.jsonLd);
}

export function applyCatalogSeo(items: SoftwareListItem[], activeTag = "", activeCategory = "") {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildCatalogSeo(items, activeTag, activeCategory, window.location.origin, window.location.href));
}

export function applyDetailSeo(item: Software, packages: SoftwarePackage[]) {
  if (typeof window === "undefined") return;
  applySeoMetadata(buildDetailSeo(item, packages, window.location.origin));
}
