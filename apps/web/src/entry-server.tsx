import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import * as ReactRouterDom from "react-router-dom";
import type { StaticRouterProps } from "react-router-dom";

const StaticRouter =
  ReactRouterDom.StaticRouter ??
  (ReactRouterDom as unknown as { default?: { StaticRouter?: React.ComponentType<StaticRouterProps> } }).default
    ?.StaticRouter!;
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
import { resolvePublicOrigin } from "../server/public-origin.ts";
import { AppShell } from "./App.tsx";
import { CompareProvider, buildCompareHref, parseComparePairParam } from "./lib/compare.tsx";
import {
  SITE_BRAND_NAME,
  SITE_ICON_URL,
  SITE_SUBTITLE,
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

const UMAMI_ANALYTICS_SCRIPT = `<script defer src="/stats/script.js" data-host-url="/stats" data-website-id="699589c0-e567-4b9e-9430-04ce0acc812f"></script>`;

function buildHeadHtml(
  seo: SeoMetadata,
  assetTags: ReturnType<typeof renderAssetTags>,
): string {
  const jsonLdTag = seo.jsonLd.length
    ? `<script id="seo-jsonld" type="application/ld+json">${escapeJsonScript(seo.jsonLd)}</script>`
    : "";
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
    `<meta property="og:locale" content="zh_CN" />`,
    `<meta property="og:site_name" content="${escapeHtml(`${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`)}" />`,
    `<meta property="og:title" content="${escapeHtml(seo.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(seo.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(seo.canonicalUrl)}" />`,
    seo.image ? `<meta property="og:image" content="${escapeHtml(seo.image)}" />` : "",
    `<meta name="twitter:card" content="${seo.image ? "summary_large_image" : "summary"}" />`,
    `<meta name="twitter:title" content="${escapeHtml(seo.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(seo.description)}" />`,
    seo.image ? `<meta name="twitter:image" content="${escapeHtml(seo.image)}" />` : "",
    `<link rel="canonical" href="${escapeHtml(seo.canonicalUrl)}" />`,
    seo.prevUrl ? `<link rel="prev" href="${escapeHtml(seo.prevUrl)}" />` : "",
    seo.nextUrl ? `<link rel="next" href="${escapeHtml(seo.nextUrl)}" />` : "",
    `<link rel="icon" type="image/svg+xml" href="${SITE_ICON_URL}" />`,
    `<link rel="manifest" href="/manifest.webmanifest?v=2" />`,
    `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(`${SITE_BRAND_NAME} · ${SITE_SUBTITLE} RSS`)}" href="/rss.xml" />`,
    `<link rel="alternate" type="application/atom+xml" title="${escapeHtml(`${SITE_BRAND_NAME} · ${SITE_SUBTITLE} Atom`)}" href="/atom.xml" />`,
    `<link rel="preconnect" href="https://avatars.githubusercontent.com" crossorigin />`,
    `<link rel="preconnect" href="https://raw.githubusercontent.com" crossorigin />`,
    `<title>${escapeHtml(seo.title)}</title>`,
    `<script>${THEME_INIT_SCRIPT}</script>`,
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
): string {
  const dataScript = initialData
    ? `<script id="__INITIAL_DATA__" type="application/json">${escapeJsonScript(initialData)}</script>`
    : "";
  return `<!doctype html>
<html lang="zh-CN">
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
    if (/^\/(?:catalog|collections(?:\/[^/]+)?|compare(?:\/[^/]+)?|software\/[^/]+|about)\/$/.test(pathname)) {
      return Response.redirect(`${origin}${pathname.slice(0, -1)}${url.search}`, 301);
    }
    const publicHref = `${origin}${url.pathname}${url.search}`;
    let status = 200;
    let initialData: InitialPageData = { route: "not-found", pathname };
    let seo: SeoMetadata = buildNotFoundSeo(origin, publicHref);

    if (pathname === "/") {
      if (hasLegacyCatalogQuery(url.searchParams)) {
        return Response.redirect(`${origin}/catalog?${url.searchParams.toString()}`, 302);
      }
      const [items, categories, collectionsList, stats] = await Promise.all([
        queryPublishedSoftware({ sort: "default", limit: 30 }),
        queryCategoryCounts(),
        queryCollections(),
        queryCatalogStats(),
      ]);
      initialData = {
        route: "home",
        items,
        categories,
        collections: collectionsList,
        stats,
      };
      seo = buildCatalogSeo(items, "", "", origin, publicHref, { pathname: "/" });
    } else if (pathname === "/catalog") {
      const q = (url.searchParams.get("q") ?? "").trim();
      const category = url.searchParams.get("category") ?? "";
      const tag = url.searchParams.get("tag") ?? "";
      const platform = url.searchParams.get("platform") ?? "";
      const rawMirror = url.searchParams.get("mirror");
      const mirror: CatalogMirror =
        rawMirror === "any" || rawMirror === "baidu" || rawMirror === "xunlei"
          ? rawMirror
          : "";
      const rawSort = url.searchParams.get("sort");
      const sort: CatalogSort =
        rawSort === "stars" || rawSort === "clicks" || rawSort === "updated" || rawSort === "trending"
          ? rawSort
          : "default";
      const rawPage = url.searchParams.get("page") ?? "1";
      const requestedPage = Number(rawPage);

      const [categories, tags] = await Promise.all([queryCategoryCounts(), queryTagCounts()]);
      const legacy = resolveLegacyCatalogFilter(category, categories, tags);
      if (legacy.category !== undefined) {
        const redirectUrl = new URL(url.href);
        redirectUrl.searchParams.delete("page");
        if (legacy.category) redirectUrl.searchParams.set("category", legacy.category);
        else redirectUrl.searchParams.delete("category");
        if (legacy.tag && !tag) redirectUrl.searchParams.set("tag", legacy.tag);
        return new Response(null, {
          status: 301,
          headers: {
            Location: `${origin}/catalog${redirectUrl.search}`,
            "Cache-Control": "public, max-age=3600, s-maxage=86400",
          },
        });
      }

      const [pageResult, stats] = await Promise.all([
        queryPublishedSoftwarePage({
          q,
          category,
          tag,
          platform,
          mirror,
          sort,
          page: Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1,
        }),
        queryCatalogStats(),
      ]);

      const invalidCatalog = !/^\d+$/.test(rawPage) || !Number.isSafeInteger(requestedPage) ||
        requestedPage < 1 || requestedPage > pageResult.totalPages ||
        (category !== "" && !categories.some(({ name }) => name === category)) ||
        (tag !== "" && !tags.some(({ name }) => name === tag)) ||
        (platform !== "" && !stats.platforms.some(({ name }) => name === platform));
      if (invalidCatalog) {
        status = 404;
      } else {
        initialData = {
          route: "catalog",
          items: pageResult.items,
          total: pageResult.total,
          page: pageResult.page,
          pageSize: pageResult.pageSize,
          totalPages: pageResult.totalPages,
          categories,
          tags,
          stats,
          query: { q, category, tag, platform, mirror, sort, page: pageResult.page },
        };
        seo = buildCatalogSeo(pageResult.items, tag, category, origin, publicHref, {
          pathname: "/catalog",
          query: q,
          platform,
          mirror,
          page: pageResult.page,
          totalPages: pageResult.totalPages,
        });
      }
    } else if (pathname === "/collections") {
      const collectionsList = await queryCollections();
      initialData = {
        route: "collections",
        collections: collectionsList,
      };
      seo = buildCollectionsIndexSeo(collectionsList, origin);
    } else if (pathname.startsWith("/collections/")) {
      const colSlug = decodeURIComponent(pathname.slice("/collections/".length)).replace(/\/+$/, "");
      const [col, allCols] = colSlug
        ? await Promise.all([queryCollectionDetail(colSlug), queryCollections()])
        : [null, []];
      if (col) {
        initialData = {
          route: "collection-detail",
          collection: col,
          otherCollections: allCols.filter((c) => c.slug !== col.slug).slice(0, 6),
        };
        seo = buildCollectionDetailSeo(col, origin);
      } else {
        status = 404;
      }
    } else if (pathname === "/compare" || pathname.startsWith("/compare/")) {
      const pairParam = pathname.startsWith("/compare/")
        ? pathname.slice("/compare/".length).replace(/\/+$/, "")
        : "";
      const slugs = parseComparePairParam(pairParam);
      const [entries, suggestions] = await Promise.all([
        slugs.length > 0 ? queryCompareSoftware(slugs) : Promise.resolve([]),
        queryPublishedSoftware({ sort: "default", limit: 24 }),
      ]);
      if (pathname !== "/compare" && (slugs.length < 2 || entries.length !== slugs.length)) {
        status = 404;
      } else {
        const canonicalPath = buildCompareHref(slugs);
        if (pathname !== canonicalPath) return Response.redirect(`${origin}${canonicalPath}${url.search}`, 301);
        initialData = { route: "compare", slugs, entries, suggestions };
        seo = buildCompareSeo(entries, origin, slugs);
      }
    } else if (pathname === "/about") {
      initialData = { route: "about" };
      seo = {
        title: `收录与下载说明 — ${SITE_BRAND_NAME}`,
        description: "了解软架如何收录软件、整理官方安装包与网盘镜像，以及如何反馈资料错误。",
        canonicalUrl: `${origin}/about`,
        jsonLd: [],
      };
    } else if (pathname === "/chat") {
      initialData = { route: "chat" };
      seo = {
        title: `AI 找软件 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`,
        description: "通过自然语言描述使用场景与平台需求，检索并推荐软架 SoftRack 收录的开源软件。",
        canonicalUrl: `${origin}/chat`,
        robots: "noindex, nofollow",
        jsonLd: [],
      };
    } else if (pathname.startsWith("/software/")) {
      const slug = decodeURIComponent(pathname.slice("/software/".length)).replace(/\/+$/, "");
      const detail = slug ? await querySoftwareDetail(slug) : null;
      if (detail) {
        const related = await queryRelatedSoftware(detail.item, 6);
        initialData = {
          route: "detail",
          item: { ...detail.item, readme: "", aiSummary: "", releaseNotes: "", releaseNotesSummary: "" },
          packages: detail.packages,
          related,
          aiSummaryHtml: detail.aiSummaryHtml,
          readmeHtml: detail.readmeHtml,
          releaseNotesSummaryHtml: detail.releaseNotesSummaryHtml,
          releaseNotesHtml: detail.releaseNotesHtml,
        };
        seo = buildDetailSeo(detail.item, detail.packages, origin);
      } else {
        status = 404;
      }
    } else {
      status = 404;
    }

    const initialPage = await loadInitialPage(initialData.route);
    const assetTags = renderAssetTags(initialPage?.route);
    const appHtml = renderToString(
      <StrictMode>
        <InitialDataProvider value={initialData}>
          <CompareProvider>
            <StaticRouter location={url.pathname + url.search}>
              <AppShell initialPage={initialPage} />
            </StaticRouter>
          </CompareProvider>
        </InitialDataProvider>
      </StrictMode>,
    );

    const html = renderHtmlDocument(buildHeadHtml(seo, assetTags), appHtml, initialData, assetTags.entryScript);
    const responseHeaders: Record<string, string> = {
      ...SECURITY_HEADERS,
      "content-type": "text/html; charset=utf-8",
    };
    if (status === 200 && assetTags.earlyHintsLink) {
      responseHeaders.link = assetTags.earlyHintsLink;
    }
    if (status >= 400) {
      responseHeaders["cache-control"] = "no-store";
    }
    if (status === 200 && pathname === "/catalog" && !url.search && !request.headers.has("authorization")) {
      responseHeaders["cloudflare-cdn-cache-control"] = "public, max-age=600, stale-while-revalidate=3600";
    }
    return new Response(html, {
      status,
      headers: responseHeaders,
    });
  },
};
