import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import * as ReactRouterDom from "react-router-dom";
import type { StaticRouterProps } from "react-router-dom";

const StaticRouter =
  ReactRouterDom.StaticRouter ??
  (ReactRouterDom as unknown as { default?: { StaticRouter?: React.ComponentType<StaticRouterProps> } }).default
    ?.StaticRouter!;

import {
  buildHreflangAlternates,
  DEFAULT_LOCALE,
  extractLocaleFromPathname,
  getFeedHref,
  isChineseLocale,
  isSearchOrAiBotUserAgent,
  LOCALE_CONFIGS,
  localizePathname,
  parseAcceptLanguage,
  parseLocaleCookie,
  serializeLocaleCookie,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openpick/shared/i18n";
import { findCategoryBySlug, getCategorySlug } from "@openpick/shared/software";
import { resolveTagFilter } from "@openpick/shared/taxonomy-i18n";
import {
  queryCatalogStats,
  queryCategoryCounts,
  queryCollectionDetail,
  queryCollections,
  queryCompareSoftware,
  queryPublishedSoftware,
  queryPublishedSoftwarePage,
  queryRelatedSoftware,
  querySoftwareDetail,
  queryTagCounts,
  resolveLegacyCatalogFilter,
} from "../server/catalog-queries.ts";
import { prefersMarkdown } from "../server/markdown-accept.ts";
import { resolvePublicOrigin } from "../server/public-origin.ts";
import { AppShell } from "./App.tsx";
import { createSsrI18n } from "./i18n/index.ts";
import { CompareProvider, buildCompareHref, parseComparePairParam } from "./lib/compare.tsx";
import { LocaleProvider } from "./lib/locale.tsx";
import {
  SITE_BRAND_EN,
  SITE_BRAND_NAME,
  SITE_ICON_URL,
  SITE_SUBTITLE,
  SITE_SUBTITLE_EN,
  buildCatalogSeo,
  buildCollectionDetailSeo,
  buildCollectionsIndexSeo,
  buildCompareSeo,
  buildDetailSeo,
  buildNotFoundSeo,
  hasLegacyCatalogQuery,
  type SeoMetadata,
} from "./lib/seo.ts";
import { buildEarlyHintsLinkHeader, SECURITY_HEADERS } from "./lib/early-hints.ts";
import { loadInitialPage, type LoadedPage } from "./lib/page-routes.ts";
import { InitialDataProvider, type CatalogMirror, type CatalogSort, type InitialPageData } from "./lib/ssr-data.ts";
import clientAssets from "./entry-client.tsx?assets=client";
import serverAssets from "./entry-server.tsx?assets=ssr";
import catalogAssets from "./pages/Catalog.tsx?assets=client";
import chatAssets from "./pages/Chat.tsx?assets=client";
import collectionDetailAssets from "./pages/CollectionDetail.tsx?assets=client";
import collectionsAssets from "./pages/Collections.tsx?assets=client";
import compareAssets from "./pages/Compare.tsx?assets=client";
import detailAssets from "./pages/Detail.tsx?assets=client";
import sitePolicyAssets from "./pages/SitePolicy.tsx?assets=client";

const pageAssets = {
  catalog: catalogAssets,
  chat: chatAssets,
  "collection-detail": collectionDetailAssets,
  collections: collectionsAssets,
  compare: compareAssets,
  detail: detailAssets,
  about: sitePolicyAssets,
} satisfies Record<LoadedPage["route"], typeof clientAssets>;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeJsonScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

const DEV_REACT_REFRESH_PREAMBLE = `<script type="module" src="/@vite/client"></script>
    <script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => (type) => type;
      window.__vite_plugin_react_preamble_installed__ = true;
    </script>`;

function renderAssetTags(route?: LoadedPage["route"]) {
  const page = route ? pageAssets[route] : undefined;
  const assets = clientAssets.merge(serverAssets, { js: page?.js ?? [], css: page?.css ?? [] });
  const devCssFallback =
    import.meta.env.DEV && assets.css.length === 0
      ? `<link rel="stylesheet" href="/src/styles.css" />`
      : "";
  const cssHrefs = assets.css.map((attr) => attr.href);
  const jsHrefs = assets.js.map((attr) => attr.href);
  const cssLinks =
    cssHrefs.map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`).join("") ||
    devCssFallback;
  const preloadLinks = jsHrefs
    .map((href) => `<link rel="modulepreload" href="${escapeHtml(href)}" />`)
    .join("");
  const devPreamble = import.meta.env.DEV ? DEV_REACT_REFRESH_PREAMBLE : "";
  const entryScript = assets.entry
    ? `<script type="module" src="${escapeHtml(assets.entry)}"></script>`
    : "";
  const earlyHintsLink = import.meta.env.DEV
    ? ""
    : buildEarlyHintsLinkHeader({
        cssHrefs,
        entryHref: assets.entry,
        preloadJsHrefs: jsHrefs,
      });
  return { cssLinks, preloadLinks, devPreamble, entryScript, earlyHintsLink };
}

const THEME_INIT_SCRIPT = `(function(){try{var m=localStorage.getItem("openpick-theme")||"system";var d=m==="dark"||(m!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light";document.documentElement.style.colorScheme=d?"dark":"light";}catch(e){}})();`;

const NON_DEFAULT_LOCALE_LIST = JSON.stringify(
  SUPPORTED_LOCALES.filter((code) => code !== DEFAULT_LOCALE),
);

const LOCALE_INIT_SCRIPT = `(function(){try{var k="openpick-lang",c="openpick_lang",prefs=${NON_DEFAULT_LOCALE_LIST},p=location.pathname,cur="";for(var i=0;i<prefs.length;i++){var px="/"+prefs[i];if(p===px||p.indexOf(px+"/")===0){cur=prefs[i];break;}}var hasCookie=/(?:^|;\\s*)openpick_lang=/.test(document.cookie),ls=localStorage.getItem(k);if(cur){localStorage.setItem(k,cur);if(!hasCookie)document.cookie=c+"="+cur+"; Path=/; Max-Age=31536000; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");return;}if(!hasCookie&&!ls){var langs=(navigator.languages&&navigator.languages.length)?navigator.languages:[navigator.language||""],raw=String(langs[0]||"").toLowerCase().replace(/_/g,"-"),pri=raw.split("-")[0];if(pri==="jp")pri="ja";var ua=navigator.userAgent||"",bot=/bot|crawl|spider|slurp|lighthouse|oai-searchbot|chatgpt-user|perplexity|claude/i.test(ua);if(!bot&&!navigator.webdriver&&prefs.indexOf(pri)!==-1){localStorage.setItem(k,pri);document.cookie=c+"="+pri+"; Path=/; Max-Age=31536000; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");location.replace("/"+pri+(p==="/"?"":p)+location.search+location.hash);return;}localStorage.setItem(k,"en");document.cookie=c+"=en; Path=/; Max-Age=31536000; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");}}catch(e){}})();`;

const SUMMARY_STREAM_INIT_SCRIPT = `(function(){try{var prefs=${NON_DEFAULT_LOCALE_LIST},p=location.pathname,loc="en",stripped=p;for(var i=0;i<prefs.length;i++){var px="/"+prefs[i];if(p===px||p.indexOf(px+"/")===0){loc=prefs[i];stripped=p.slice(px.length)||"/";break;}}if(stripped.indexOf("/software/")!==0)return;var slug=decodeURIComponent(stripped.slice("/software/".length)).replace(/\\/+$/,"").toLowerCase();if(!slug||navigator.webdriver)return;if(/bot|crawl|spider|slurp|lighthouse|oai-searchbot|chatgpt-user|perplexity|claude/i.test(navigator.userAgent||""))return;if(window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;var raw=localStorage.getItem("openpick:ai-summary-seen:v1"),seen=raw?JSON.parse(raw):[];if(!Array.isArray(seen)||seen.indexOf(slug+":"+loc)===-1){document.documentElement.dataset.summaryStream="pending";setTimeout(function(){delete document.documentElement.dataset.summaryStream;},4000);}}catch(e){}})();`;

const UMAMI_ANALYTICS_SCRIPT = `<script defer src="/stats/script.js" data-host-url="/stats" data-website-id="699589c0-e567-4b9e-9430-04ce0acc812f"></script>`;

const SITE_SUBTITLE_BY_LOCALE: Record<SupportedLocale, string> = {
  zh: `${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
  en: `${SITE_BRAND_EN} · ${SITE_SUBTITLE_EN}`,
  ja: `${SITE_BRAND_EN} · オープンソース厳選ディレクトリ`,
  ko: `${SITE_BRAND_EN} · 오픈소스 소프트웨어 디렉토리`,
  es: `${SITE_BRAND_EN} · Directorio de Software Open Source`,
  de: `${SITE_BRAND_EN} · Open-Source-Software-Verzeichnis`,
};

function buildHeadHtml(
  seo: SeoMetadata,
  assetTags: ReturnType<typeof renderAssetTags>,
  locale: SupportedLocale,
): string {
  const siteName = SITE_SUBTITLE_BY_LOCALE[locale] ?? SITE_SUBTITLE_BY_LOCALE.en;
  const rssHref = getFeedHref("rss", locale);
  const atomHref = getFeedHref("atom", locale);
  const ogAlternateTags = SUPPORTED_LOCALES.filter((code) => code !== locale).map(
    (code) => `<meta property="og:locale:alternate" content="${LOCALE_CONFIGS[code].ogLocale}" />`,
  );

  const jsonLdTag = seo.jsonLd.length
    ? `<script id="seo-jsonld" type="application/ld+json">${escapeJsonScript(seo.jsonLd)}</script>`
    : "";
  const hreflangTags = (seo.alternates ?? []).map(
    (alt) => `<link rel="alternate" hreflang="${escapeHtml(alt.hreflang)}" href="${escapeHtml(alt.href)}" />`,
  );
  const googleVerify = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  const bingVerify = process.env.BING_SITE_VERIFICATION?.trim() || "1D97E9469470F8C3242E298438BF37AD";
  const baiduVerify = process.env.BAIDU_SITE_VERIFICATION?.trim() || "codeva-iemohIq8PX";

  return [
    `<meta charset="utf-8" />`,
    `<meta name="viewport" content="width=device-width, initial-scale=1" />`,
    `<meta name="theme-color" content="#121316" media="(prefers-color-scheme: dark)" />`,
    `<meta name="theme-color" content="#eceae4" media="(prefers-color-scheme: light)" />`,
    googleVerify ? `<meta name="google-site-verification" content="${escapeHtml(googleVerify)}" />` : "",
    bingVerify ? `<meta name="msvalidate.01" content="${escapeHtml(bingVerify)}" />` : "",
    baiduVerify ? `<meta name="baidu-site-verification" content="${escapeHtml(baiduVerify)}" />` : "",
    `<meta name="description" content="${escapeHtml(seo.description)}" />`,
    `<meta name="robots" content="${escapeHtml(seo.robots ?? "index, follow")}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:locale" content="${LOCALE_CONFIGS[locale].ogLocale}" />`,
    ...ogAlternateTags,
    `<meta property="og:site_name" content="${escapeHtml(siteName)}" />`,
    `<meta property="og:title" content="${escapeHtml(seo.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(seo.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(seo.canonicalUrl)}" />`,
    seo.image ? `<meta property="og:image" content="${escapeHtml(seo.image)}" />` : "",
    `<meta name="twitter:card" content="${seo.image ? "summary_large_image" : "summary"}" />`,
    `<meta name="twitter:title" content="${escapeHtml(seo.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(seo.description)}" />`,
    seo.image ? `<meta name="twitter:image" content="${escapeHtml(seo.image)}" />` : "",
    `<link rel="canonical" href="${escapeHtml(seo.canonicalUrl)}" />`,
    ...hreflangTags,
    seo.prevUrl ? `<link rel="prev" href="${escapeHtml(seo.prevUrl)}" />` : "",
    seo.nextUrl ? `<link rel="next" href="${escapeHtml(seo.nextUrl)}" />` : "",
    `<link rel="icon" type="image/svg+xml" href="${SITE_ICON_URL}" />`,
    `<link rel="manifest" href="/manifest.webmanifest?v=2" />`,
    `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(`${siteName} RSS`)}" href="${rssHref}" />`,
    `<link rel="alternate" type="application/atom+xml" title="${escapeHtml(`${siteName} Atom`)}" href="${atomHref}" />`,
    `<link rel="preconnect" href="https://avatars.githubusercontent.com" crossorigin />`,
    `<link rel="preconnect" href="https://raw.githubusercontent.com" crossorigin />`,
    `<title>${escapeHtml(seo.title)}</title>`,
    `<script>${THEME_INIT_SCRIPT}${LOCALE_INIT_SCRIPT}${SUMMARY_STREAM_INIT_SCRIPT}</script>`,
    UMAMI_ANALYTICS_SCRIPT,
    assetTags.devPreamble,
    assetTags.cssLinks,
    assetTags.preloadLinks,
    jsonLdTag,
  ]
    .filter(Boolean)
    .join("\n    ");
}

function renderHtmlDocument(
  headHtml: string,
  appHtml: string,
  initialData: InitialPageData | null,
  entryScript: string,
  locale: SupportedLocale,
): string {
  const dataScript = initialData
    ? `<script id="__INITIAL_DATA__" type="application/json">${escapeJsonScript(initialData)}</script>`
    : "";
  return `<!doctype html>
<html lang="${LOCALE_CONFIGS[locale].htmlLang}">
  <head>
    ${headHtml}
  </head>
  <body>
    <div id="root">${appHtml}</div>
    ${dataScript}
    ${entryScript}
  </body>
</html>`;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const origin = resolvePublicOrigin(request, url);
    if (pathname !== "/" && pathname.endsWith("/")) {
      const candidate = extractLocaleFromPathname(pathname.slice(0, -1));
      const isTrailingSlashKnownRoute =
        (candidate.hasPrefix && candidate.strippedPathname === "/") ||
        /^\/(?:catalog|category\/[^/]+|collections(?:\/[^/]+)?|compare(?:\/[^/]+)?|software\/[^/]+|about|chat)$/.test(
          candidate.strippedPathname,
        );
      if (isTrailingSlashKnownRoute) {
        return Response.redirect(`${origin}${pathname.slice(0, -1)}${url.search}`, 301);
      }
    }

    const { locale, hasPrefix, strippedPathname } = extractLocaleFromPathname(pathname);
    const standalone = pathname.startsWith("/md/") && pathname.endsWith(".md");
    if ((request.method === "GET" || request.method === "HEAD") &&
        (standalone || (strippedPathname.startsWith("/software/") && prefersMarkdown(request.headers.get("accept"))))) {
      const target = extractLocaleFromPathname(standalone ? pathname.slice(3, -3) : pathname);
      const { softwareMarkdown } = await import("../server/software-markdown.ts");
      return softwareMarkdown(request, origin, target.strippedPathname, target.locale, standalone);
    }
    const cookieLocale = parseLocaleCookie(request.headers.get("cookie"));
    const acceptLocale = parseAcceptLanguage(request.headers.get("accept-language"));
    const isBot = isSearchOrAiBotUserAgent(request.headers.get("user-agent"));
    const isHttps = origin.startsWith("https://");

    // First-visit language detection on unprefixed routes for interactive browsers (bots stay indexable in place).
    if (!hasPrefix && !isBot && cookieLocale === null && acceptLocale && acceptLocale !== DEFAULT_LOCALE) {
      const targetPath = localizePathname(pathname, acceptLocale);
      return new Response(null, {
        status: 302,
        headers: {
          location: `${origin}${targetPath}${url.search}`,
          "set-cookie": serializeLocaleCookie(acceptLocale, isHttps),
          vary: "Accept-Language, Cookie",
          "cache-control": "private, no-store",
        },
      });
    }

    const isZh = isChineseLocale(locale);
    const publicHref = `${origin}${url.pathname}${url.search}`;
    let status = 200;
    let initialData: InitialPageData = { route: "not-found", locale, pathname };
    let seo: SeoMetadata = buildNotFoundSeo(origin, publicHref, locale);

    if (strippedPathname === "/") {
      if (hasLegacyCatalogQuery(url.searchParams)) {
        return Response.redirect(
          `${origin}${localizePathname("/catalog", locale)}?${url.searchParams.toString()}`,
          302,
        );
      }
      const [items, categories, collectionsList, stats] = await Promise.all([
        queryPublishedSoftware({ sort: "default", limit: 30, locale }),
        queryCategoryCounts(),
        queryCollections({ locale }),
        queryCatalogStats(),
      ]);
      initialData = {
        route: "home",
        locale,
        items,
        categories,
        collections: collectionsList,
        stats,
      };
      seo = buildCatalogSeo(items, "", "", origin, publicHref, { pathname, locale });
    } else if (strippedPathname === "/catalog" || strippedPathname.startsWith("/category/")) {
      const isCategoryRoute = strippedPathname.startsWith("/category/");
      const categorySlugParam = isCategoryRoute
        ? decodeURIComponent(strippedPathname.slice("/category/".length)).replace(/\/+$/, "")
        : "";
      const mappedCategory = isCategoryRoute ? findCategoryBySlug(categorySlugParam) : undefined;

      const q = (url.searchParams.get("q") ?? "").trim();
      const rawCategory = isCategoryRoute
        ? mappedCategory ?? "__invalid__"
        : (url.searchParams.get("category") ?? "");
      const tag = resolveTagFilter(url.searchParams.get("tag") ?? "");
      const platform = url.searchParams.get("platform") ?? "";
      const rawMirror = isZh ? url.searchParams.get("mirror") : null;
      const mirror: CatalogMirror =
        rawMirror === "any" || rawMirror === "baidu" || rawMirror === "xunlei" ? rawMirror : "";
      const rawSort = url.searchParams.get("sort");
      const sort: CatalogSort =
        rawSort === "stars" || rawSort === "clicks" || rawSort === "updated" || rawSort === "trending"
          ? rawSort
          : "default";
      const rawPage = url.searchParams.get("page") ?? "1";
      const requestedPage = Number(rawPage);

      const [categories, tags] = await Promise.all([queryCategoryCounts(), queryTagCounts()]);

      if (!isCategoryRoute && rawCategory && !q) {
        const legacy = resolveLegacyCatalogFilter(rawCategory, categories, tags);
        const resolvedCat =
          legacy.category !== undefined
            ? legacy.category
            : categories.some((c) => c.name === rawCategory)
              ? rawCategory
              : undefined;
        const resolvedSlug = resolvedCat ? getCategorySlug(resolvedCat) : undefined;
        if (resolvedSlug) {
          const nextUrl = new URL(origin);
          nextUrl.pathname = localizePathname(`/category/${encodeURIComponent(resolvedSlug)}`, locale);
          for (const [k, v] of url.searchParams.entries()) {
            if (k === "category" || (legacy.category !== undefined && k === "page")) continue;
            nextUrl.searchParams.set(k, v);
          }
          if (legacy.tag && !tag) nextUrl.searchParams.set("tag", legacy.tag);
          return Response.redirect(nextUrl.toString(), 301);
        }
        if (legacy.category !== undefined) {
          const redirectUrl = new URL(url.href);
          redirectUrl.searchParams.delete("page");
          if (legacy.category) redirectUrl.searchParams.set("category", legacy.category);
          else redirectUrl.searchParams.delete("category");
          if (legacy.tag && !tag) redirectUrl.searchParams.set("tag", legacy.tag);
          return Response.redirect(`${origin}${pathname}${redirectUrl.search}`, 301);
        }
      }

      if (isCategoryRoute && !mappedCategory) {
        status = 404;
      } else {
        const [pageResult, stats] = await Promise.all([
          queryPublishedSoftwarePage({
            q,
            category: rawCategory,
            tag,
            platform,
            mirror,
            sort,
            page: Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1,
            locale,
          }),
          queryCatalogStats(),
        ]);

        const invalidCatalog =
          !/^\d+$/.test(rawPage) ||
          !Number.isSafeInteger(requestedPage) ||
          requestedPage < 1 ||
          requestedPage > pageResult.totalPages ||
          (rawCategory !== "" && !categories.some(({ name }) => name === rawCategory)) ||
          (tag !== "" && !tags.some(({ name }) => name === tag)) ||
          (platform !== "" && !stats.platforms.some(({ name }) => name === platform));
        if (invalidCatalog) {
          status = 404;
        } else {
          const categoryCount = rawCategory
            ? categories.find(({ name }) => name === rawCategory)?.count ?? pageResult.total
            : undefined;
          initialData = {
            route: "catalog",
            locale,
            categorySlug: categorySlugParam || undefined,
            items: pageResult.items,
            total: pageResult.total,
            page: pageResult.page,
            pageSize: pageResult.pageSize,
            totalPages: pageResult.totalPages,
            categories,
            tags,
            stats,
            query: { q, category: rawCategory, tag, platform, mirror, sort, page: pageResult.page },
          };
          seo = buildCatalogSeo(pageResult.items, tag, rawCategory, origin, publicHref, {
            pathname,
            locale,
            query: q,
            platform,
            mirror,
            page: pageResult.page,
            totalPages: pageResult.totalPages,
            categoryCount,
          });
        }
      }
    } else if (strippedPathname === "/collections") {
      const collectionsList = await queryCollections({ locale });
      initialData = {
        route: "collections",
        locale,
        collections: collectionsList,
      };
      seo = buildCollectionsIndexSeo(collectionsList, origin, locale);
    } else if (strippedPathname.startsWith("/collections/")) {
      const colSlug = decodeURIComponent(strippedPathname.slice("/collections/".length)).replace(/\/+$/, "");
      const [col, allCols] = colSlug
        ? await Promise.all([queryCollectionDetail(colSlug, locale), queryCollections({ locale })])
        : [null, []];
      if (col) {
        initialData = {
          route: "collection-detail",
          locale,
          collection: col,
          otherCollections: allCols.filter((c) => c.slug !== col.slug).slice(0, 6),
        };
        seo = buildCollectionDetailSeo(col, origin, locale);
      } else {
        status = 404;
      }
    } else if (strippedPathname === "/compare" || strippedPathname.startsWith("/compare/")) {
      const pairParam = strippedPathname.startsWith("/compare/")
        ? strippedPathname.slice("/compare/".length).replace(/\/+$/, "")
        : "";
      const slugs = parseComparePairParam(pairParam);
      const [entries, suggestions] = await Promise.all([
        slugs.length > 0 ? queryCompareSoftware(slugs, locale) : Promise.resolve([]),
        queryPublishedSoftware({ sort: "default", limit: 24, locale }),
      ]);
      if (strippedPathname !== "/compare" && (slugs.length < 2 || entries.length !== slugs.length)) {
        status = 404;
      } else {
        const canonicalPath = buildCompareHref(slugs, locale);
        if (pathname !== canonicalPath) return Response.redirect(`${origin}${canonicalPath}${url.search}`, 301);
        initialData = { route: "compare", locale, slugs, entries, suggestions };
        seo = buildCompareSeo(entries, origin, slugs, locale);
      }
    } else if (strippedPathname === "/about") {
      initialData = { route: "about", locale };
      const canonicalUrl = `${origin}${localizePathname("/about", locale)}`;
      const aboutSeoMeta: Record<SupportedLocale, { title: string; description: string }> = {
        zh: {
          title: `收录与下载说明 — ${SITE_BRAND_NAME}`,
          description: "了解软架如何收录开源软件、整理官方安装包与网盘镜像，以及如何反馈资料错误。",
        },
        en: {
          title: `About & Open-Source Statement — ${SITE_BRAND_EN}`,
          description: "Learn how SoftRack indexes open-source GitHub repositories, links to official binaries, and handles maintainer requests.",
        },
        ja: {
          title: `収録方針とダウンロード検証 — ${SITE_BRAND_EN}`,
          description: "SoftRack の収録基準、GitHub 公式バイナリ直リンク、SHA-256 整合性検証の方針をご紹介します。",
        },
        ko: {
          title: `수록 원칙 및 다운로드 검증 안내 — ${SITE_BRAND_EN}`,
          description: "SoftRack의 오픈소스 수록 기준, 공식 GitHub 릴리스 연결 및 SHA-256 무결성 검증 방식을 확인하세요.",
        },
        es: {
          title: `Sobre SoftRack y Verificación — ${SITE_BRAND_EN}`,
          description: "Conoce cómo indexa SoftRack repositorios de GitHub, distribuye lanzamientos oficiales y valida sumas SHA-256.",
        },
        de: {
          title: `Über SoftRack & Download-Prüfung — ${SITE_BRAND_EN}`,
          description: "Erfahre, wie SoftRack GitHub-Repositories kuratiert, offizielle Releases verlinkt und SHA-256-Prüfsummen anzeigt.",
        },
      };
      const aboutMeta = aboutSeoMeta[locale] ?? aboutSeoMeta.en;
      seo = {
        title: aboutMeta.title,
        description: aboutMeta.description,
        canonicalUrl,
        robots: "index, follow",
        locale,
        alternates: buildHreflangAlternates(origin, "/about"),
        jsonLd: [],
      };
    } else if (strippedPathname === "/chat") {
      initialData = { route: "chat", locale };
      const chatSeoMeta: Record<SupportedLocale, { title: string; description: string }> = {
        zh: {
          title: `AI 找软件 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
          description: "通过自然语言描述使用场景与平台需求，检索并推荐软架 SoftRack 收录的开源软件。",
        },
        en: {
          title: `AI Software Match — ${SITE_BRAND_EN} · ${SITE_SUBTITLE_EN}`,
          description: "Describe your workflow or platform needs in plain language to match curated GitHub open-source software.",
        },
        ja: {
          title: `AI ソフト検索 — ${SITE_BRAND_EN}`,
          description: "用途や対応OSを自然言語で入力するだけで、収録中のオープンソースソフトを推薦します。",
        },
        ko: {
          title: `AI 소프트웨어 추천 — ${SITE_BRAND_EN}`,
          description: "원하는 작업 흐름과 운영체제를 입력하면 적합한 오픈소스 앱을 찾아드립니다.",
        },
        es: {
          title: `Asistente IA — ${SITE_BRAND_EN}`,
          description: "Describe tus necesidades y sistema operativo para encontrar software libre compatible.",
        },
        de: {
          title: `KI-Software-Finder — ${SITE_BRAND_EN}`,
          description: "Beschreibe deinen Anwendungsfall, um passende Open-Source-Software aus dem Verzeichnis zu finden.",
        },
      };
      const chatMeta = chatSeoMeta[locale] ?? chatSeoMeta.en;
      seo = {
        title: chatMeta.title,
        description: chatMeta.description,
        canonicalUrl: `${origin}${localizePathname("/chat", locale)}`,
        robots: "noindex, nofollow",
        locale,
        jsonLd: [],
      };
    } else if (strippedPathname.startsWith("/software/")) {
      const slug = decodeURIComponent(strippedPathname.slice("/software/".length)).replace(/\/+$/, "");
      const detail = slug ? await querySoftwareDetail(slug, locale) : null;
      if (detail) {
        const related = await queryRelatedSoftware(detail.item, 6, locale);
        initialData = {
          route: "detail",
          locale,
          item: { ...detail.item, readme: "", aiSummary: "", releaseNotes: "", releaseNotesSummary: "" },
          packages: detail.packages,
          related,
          aiSummaryHtml: detail.aiSummaryHtml,
          readmeHtml: detail.readmeHtml,
          releaseNotesSummaryHtml: detail.releaseNotesSummaryHtml,
          releaseNotesHtml: detail.releaseNotesHtml,
        };
        seo = buildDetailSeo(detail.item, detail.packages, origin, locale);
      } else {
        status = 404;
      }
    } else {
      status = 404;
    }

    const initialPage = await loadInitialPage(initialData.route);
    const assetTags = renderAssetTags(initialPage?.route);
    const ssrI18n = createSsrI18n(locale);
    const appHtml = renderToString(
      <StrictMode>
        <I18nextProvider i18n={ssrI18n}>
          <InitialDataProvider value={initialData}>
            <CompareProvider>
              <StaticRouter location={url.pathname + url.search}>
                <LocaleProvider initialLocale={locale}>
                  <AppShell initialPage={initialPage} />
                </LocaleProvider>
              </StaticRouter>
            </CompareProvider>
          </InitialDataProvider>
        </I18nextProvider>
      </StrictMode>,
    );

    const html = renderHtmlDocument(
      buildHeadHtml(seo, assetTags, locale),
      appHtml,
      initialData,
      assetTags.entryScript,
      locale,
    );
    const responseHeaders: Record<string, string> = {
      ...SECURITY_HEADERS,
      "content-type": "text/html; charset=utf-8",
    };
    if (!hasPrefix) {
      responseHeaders.vary = "Accept-Language, Cookie";
    }
    if (status === 200 && assetTags.earlyHintsLink) {
      responseHeaders.link = assetTags.earlyHintsLink;
    }
    if (status === 200 && initialData.route === "detail") {
      const detailPath = localizePathname("/software/" + encodeURIComponent(initialData.item.slug), locale);
      const alternate = '</md' + detailPath + '.md>; rel="alternate"; type="text/markdown"';
      responseHeaders.link = [responseHeaders.link, alternate].filter(Boolean).join(", ");
      responseHeaders.vary = [responseHeaders.vary, "Accept"].filter(Boolean).join(", ");
    }
    if (status >= 400) {
      responseHeaders["cache-control"] = "no-store";
    } else if (strippedPathname.startsWith("/software/")) {
      responseHeaders["cache-control"] = "public, max-age=0, s-maxage=1800, stale-while-revalidate=86400";
    } else if (
      strippedPathname.startsWith("/collections") ||
      strippedPathname.startsWith("/compare") ||
      strippedPathname === "/about"
    ) {
      responseHeaders["cache-control"] = "public, max-age=0, s-maxage=120, stale-while-revalidate=600";
    } else {
      responseHeaders["cache-control"] = "public, max-age=0, s-maxage=300, stale-while-revalidate=3600";
    }

    if (
      status === 200 &&
      (strippedPathname === "/catalog" || strippedPathname.startsWith("/category/")) &&
      !url.search &&
      !request.headers.has("authorization")
    ) {
      responseHeaders["cloudflare-cdn-cache-control"] = "public, max-age=600, stale-while-revalidate=3600";
    }

    return new Response(html, {
      status,
      headers: responseHeaders,
    });
  },
};
