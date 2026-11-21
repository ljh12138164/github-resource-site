import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import {
  queryCategoryCounts,
  queryPublishedSoftware,
  queryRelatedSoftware,
  querySoftwareDetail,
  queryTagCounts,
} from "../server/catalog-queries.ts";
import { AppShell } from "./App.tsx";
import {
  SITE_BRAND_NAME,
  SITE_SUBTITLE,
  buildCatalogSeo,
  buildDetailSeo,
  buildNotFoundSeo,
  type SeoMetadata,
} from "./lib/seo.ts";
import { InitialDataProvider, type CatalogSort, type InitialPageData } from "./lib/ssr-data.ts";
import clientAssets from "./entry-client.tsx?assets=client";
import serverAssets from "./entry-server.tsx?assets=ssr";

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

function renderAssetTags() {
  const assets = clientAssets.merge(serverAssets);
  const cssLinks = assets.css
    .map((attr) => `<link rel="stylesheet" href="${escapeHtml(attr.href)}" />`)
    .join("");
  const preloadLinks = assets.js
    .map((attr) => `<link rel="modulepreload" href="${escapeHtml(attr.href)}" />`)
    .join("");
  const entryScript = assets.entry
    ? `<script type="module" src="${escapeHtml(assets.entry)}"></script>`
    : "";
  return { cssLinks, preloadLinks, entryScript };
}

function buildHeadHtml(seo: SeoMetadata, assetTags: ReturnType<typeof renderAssetTags>): string {
  const jsonLdTag = seo.jsonLd.length
    ? `<script id="seo-jsonld" type="application/ld+json">${escapeJsonScript(seo.jsonLd)}</script>`
    : "";
  return [
    `<meta charset="utf-8" />`,
    `<meta name="viewport" content="width=device-width, initial-scale=1" />`,
    `<meta name="theme-color" content="#0b0d10" />`,
    `<meta name="description" content="${escapeHtml(seo.description)}" />`,
    `<meta name="robots" content="${escapeHtml(seo.robots ?? "index, follow")}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:locale" content="zh_CN" />`,
    `<meta property="og:site_name" content="${escapeHtml(`${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`)}" />`,
    `<meta property="og:title" content="${escapeHtml(seo.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(seo.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(seo.canonicalUrl)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${escapeHtml(seo.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(seo.description)}" />`,
    `<link rel="canonical" href="${escapeHtml(seo.canonicalUrl)}" />`,
    `<link rel="icon" type="image/svg+xml" href="/favicon.svg" />`,
    `<title>${escapeHtml(seo.title)}</title>`,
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
    const origin = url.origin;
    const assetTags = renderAssetTags();

    // Keep /admin strictly CSR-only so SSR never needs admin state or risks hydration mismatch.
    if (pathname === "/admin" || pathname.startsWith("/admin/")) {
      const seo = buildNotFoundSeo(origin, url.href);
      seo.title = `管理后台 — ${SITE_BRAND_NAME} · ${SITE_SUBTITLE}`;
      const html = renderHtmlDocument(buildHeadHtml(seo, assetTags), "", null, assetTags.entryScript);
      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    let status = 200;
    let initialData: InitialPageData = { route: "not-found", pathname };
    let seo: SeoMetadata = buildNotFoundSeo(origin, url.href);

    if (pathname === "/") {
      const q = (url.searchParams.get("q") ?? "").trim();
      const category = url.searchParams.get("category") ?? "";
      const tag = url.searchParams.get("tag") ?? "";
      const rawSort = url.searchParams.get("sort");
      const sort: CatalogSort =
        rawSort === "clicks" || rawSort === "updated" ? rawSort : "default";

      const [items, categories, tags] = await Promise.all([
        queryPublishedSoftware({ q, category, tag, sort }),
        queryCategoryCounts(),
        queryTagCounts(),
      ]);

      initialData = {
        route: "catalog",
        items,
        categories,
        tags,
        query: { q, category, tag, sort },
      };
      seo = buildCatalogSeo(items, tag, category, origin, url.href);
    } else if (pathname.startsWith("/software/")) {
      const slug = decodeURIComponent(pathname.slice("/software/".length)).replace(/\/+$/, "");
      const detail = slug ? await querySoftwareDetail(slug) : null;
      if (detail) {
        const related = await queryRelatedSoftware(detail.item, 3);
        initialData = {
          route: "detail",
          item: detail.item,
          packages: detail.packages,
          related,
        };
        seo = buildDetailSeo(detail.item, detail.packages, origin);
      } else {
        status = 404;
      }
    } else {
      status = 404;
    }

    const appHtml = renderToString(
      <StrictMode>
        <InitialDataProvider value={initialData}>
          <StaticRouter location={url.pathname + url.search}>
            <AppShell />
          </StaticRouter>
        </InitialDataProvider>
      </StrictMode>,
    );

    const html = renderHtmlDocument(buildHeadHtml(seo, assetTags), appHtml, initialData, assetTags.entryScript);
    return new Response(html, {
      status,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  },
};
