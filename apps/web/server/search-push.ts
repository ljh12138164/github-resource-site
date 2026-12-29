import {
  extractLocaleFromPathname,
  getLocaleQuerySuffix,
  localizePathname,
  SUPPORTED_LOCALES,
} from "@openpick/shared/i18n";

export const CF_PURGE_BATCH_SIZE = 100;
const CF_PURGE_MAX_ATTEMPTS = 2;
const CF_PURGE_RETRY_DELAY_MS = 150;

export interface CloudflarePurgeExtras {
  categorySlugs?: readonly string[];
  collectionSlugs?: readonly string[];
  comparePairs?: readonly string[];
  weeklyWeekStarts?: readonly string[];
  includeAllWeekly?: boolean;
}

export interface SearchPushResult {
  cloudflare?: {
    ok: boolean;
    status: number;
    batchCount?: number;
    failedBatches?: number;
  };
  baidu?: { ok: boolean; status: number; quotaExhausted?: boolean; skipped?: boolean };
  indexNow?: { ok: boolean; status: number };
}

let baiduQuotaExhaustedDay = "";

function currentBeijingDay(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function resetBaiduQuotaCircuit(): void {
  baiduQuotaExhaustedDay = "";
}

/** 规范化并过滤待推送的公开页面绝对 URL */
export function buildSoftwarePushUrls(origin: string, slugs: readonly string[]): string[] {
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    return [];
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") return [];
  const host = base.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return [];

  const urls = new Set<string>();
  for (const raw of slugs) {
    const slug = raw.trim();
    if (!slug) continue;
    const basePath = `/software/${encodeURIComponent(slug)}`;
    for (const locale of SUPPORTED_LOCALES) {
      urls.add(`${base.origin}${localizePathname(basePath, locale)}`);
    }
  }
  return Array.from(urls);
}

function appendLocalizedOgUrls(out: Set<string>, cleanOrigin: string, baseName: string): void {
  for (const locale of SUPPORTED_LOCALES) {
    out.add(`${cleanOrigin}/og/${baseName}.png${getLocaleQuerySuffix(locale)}`);
  }
}

function appendSitemapUrls(out: Set<string>, cleanOrigin: string): void {
  out.add(`${cleanOrigin}/sitemap.xml`);
  for (const locale of SUPPORTED_LOCALES) {
    out.add(`${cleanOrigin}/sitemap-${locale}.xml`);
  }
}

export function buildCloudflarePurgeUrls(
  origin: string,
  urls: readonly string[],
  extras: CloudflarePurgeExtras = {},
): string[] {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const out = new Set<string>();
  for (const u of urls) {
    out.add(u);
    if (!u.startsWith(cleanOrigin)) continue;
    const rawPath = u.slice(cleanOrigin.length) || "/";
    const { strippedPathname } = extractLocaleFromPathname(rawPath);
    if (strippedPathname.startsWith("/software/")) {
      const encodedSlug = strippedPathname.slice("/software/".length);
      for (const locale of SUPPORTED_LOCALES) {
        out.add(`${cleanOrigin}${localizePathname(strippedPathname, locale)}`);
      }
      if (encodedSlug && !encodedSlug.includes("/")) {
        appendLocalizedOgUrls(out, cleanOrigin, encodedSlug);
      }
    }
  }

  for (const locale of SUPPORTED_LOCALES) {
    out.add(`${cleanOrigin}${localizePathname("/", locale)}`);
    out.add(`${cleanOrigin}${localizePathname("/catalog", locale)}`);
  }
  appendSitemapUrls(out, cleanOrigin);
  out.add(`${cleanOrigin}/rss.xml`);
  out.add(`${cleanOrigin}/atom.xml`);
  out.add(`${cleanOrigin}/llms.txt`);
  out.add(`${cleanOrigin}/llms-full.txt`);

  for (const rawCategorySlug of extras.categorySlugs ?? []) {
    const catSlug = rawCategorySlug.trim();
    if (!catSlug) continue;
    const encoded = encodeURIComponent(catSlug);
    for (const locale of SUPPORTED_LOCALES) {
      out.add(`${cleanOrigin}${localizePathname(`/category/${encoded}`, locale)}`);
    }
  }

  const collectionSlugs = extras.collectionSlugs ?? [];
  if (collectionSlugs.length > 0) {
    for (const locale of SUPPORTED_LOCALES) {
      out.add(`${cleanOrigin}${localizePathname("/collections", locale)}`);
    }
    for (const rawSlug of collectionSlugs) {
      const slug = rawSlug.trim();
      if (!slug) continue;
      const encoded = encodeURIComponent(slug);
      for (const locale of SUPPORTED_LOCALES) {
        out.add(`${cleanOrigin}${localizePathname(`/collections/${encoded}`, locale)}`);
      }
      appendLocalizedOgUrls(out, cleanOrigin, `collection-${encoded}`);
    }
  }

  const comparePairs = extras.comparePairs ?? [];
  if (comparePairs.length > 0) {
    for (const locale of SUPPORTED_LOCALES) {
      out.add(`${cleanOrigin}${localizePathname("/compare", locale)}`);
    }
    for (const rawPair of comparePairs) {
      const pair = rawPair.trim();
      if (!pair) continue;
      for (const locale of SUPPORTED_LOCALES) {
        out.add(`${cleanOrigin}${localizePathname(`/compare/${pair}`, locale)}`);
      }
      appendLocalizedOgUrls(out, cleanOrigin, `compare-${pair}`);
    }
  }

  const weekStarts = extras.weeklyWeekStarts ?? [];
  if (extras.includeAllWeekly || weekStarts.length > 0) {
    for (const locale of SUPPORTED_LOCALES) {
      out.add(`${cleanOrigin}${localizePathname("/weekly", locale)}`);
    }
    for (const rawWeek of weekStarts) {
      const week = rawWeek.trim();
      if (!week) continue;
      const encoded = encodeURIComponent(week);
      for (const locale of SUPPORTED_LOCALES) {
        out.add(`${cleanOrigin}${localizePathname(`/weekly/${encoded}`, locale)}`);
      }
    }
  }

  return Array.from(out);
}

export function buildWeeklyPurgeUrls(origin: string, weekStart?: string): string[] {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const out = new Set<string>();
  appendSitemapUrls(out, cleanOrigin);
  for (const locale of SUPPORTED_LOCALES) {
    out.add(`${cleanOrigin}${localizePathname("/weekly", locale)}`);
    if (weekStart?.trim()) {
      out.add(`${cleanOrigin}${localizePathname(`/weekly/${encodeURIComponent(weekStart.trim())}`, locale)}`);
    }
  }
  return Array.from(out);
}

async function purgeSingleCloudflareBatch(
  endpoint: string,
  cfToken: string,
  batch: readonly string[],
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; status: number; errorSummary?: string }> {
  let lastStatus = 0;
  let lastError = "unknown";

  for (let attempt = 1; attempt <= CF_PURGE_MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ files: batch }),
        signal: AbortSignal.timeout(8_000),
      });
      lastStatus = res.status;
      const bodyText = await res.text().catch(() => "");
      let parsed: { success?: unknown; errors?: Array<{ code?: number; message?: string }> } | null = null;
      try {
        parsed = bodyText ? (JSON.parse(bodyText) as { success?: unknown; errors?: Array<{ code?: number; message?: string }> }) : null;
      } catch {
        parsed = null;
      }
      if (res.ok && parsed?.success === true) {
        return { ok: true, status: res.status };
      }
      const errDetail = Array.isArray(parsed?.errors) && parsed.errors.length > 0
        ? parsed.errors.map((e) => `${e.code ?? "?"}:${e.message ?? "error"}`).join("; ")
        : bodyText.slice(0, 160) || "missing_success_true";
      lastError = `HTTP ${res.status} (${errDetail})`;
      // Retry only transient rate-limit / server failures.
      if (attempt < CF_PURGE_MAX_ATTEMPTS && (res.status === 429 || res.status >= 500)) {
        await new Promise((r) => setTimeout(r, CF_PURGE_RETRY_DELAY_MS));
        continue;
      }
      break;
    } catch (err) {
      lastStatus = 0;
      lastError = err instanceof Error ? err.message : "network_error";
      if (attempt < CF_PURGE_MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, CF_PURGE_RETRY_DELAY_MS));
        continue;
      }
    }
  }

  return { ok: false, status: lastStatus, errorSummary: lastError };
}

export async function purgeCloudflareFiles(
  files: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<SearchPushResult["cloudflare"]> {
  const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const cfZoneId = process.env.CLOUDFLARE_ZONE_ID?.trim();
  if (!files.length || !cfToken || !cfZoneId) return;

  const endpoint = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(cfZoneId)}/purge_cache`;
  let batchCount = 0;
  let failedBatches = 0;
  let lastStatus = 200;

  // Send purge batches sequentially to avoid hitting zone rate limits.
  for (let i = 0; i < files.length; i += CF_PURGE_BATCH_SIZE) {
    batchCount++;
    const batch = files.slice(i, i + CF_PURGE_BATCH_SIZE);
    const outcome = await purgeSingleCloudflareBatch(endpoint, cfToken, batch, fetchImpl);
    lastStatus = outcome.status;
    if (!outcome.ok) {
      failedBatches++;
      console.warn(
        "[search-push] cloudflare purge batch failed",
        JSON.stringify({ batch: batchCount, size: batch.length, error: outcome.errorSummary }),
      );
    }
  }

  return {
    ok: failedBatches === 0,
    status: lastStatus,
    batchCount,
    failedBatches,
  };
}

/**
 * 可选清理 Cloudflare 边缘缓存，并向百度搜索资源平台（普通收录 API）与 IndexNow（Bing / Copilot / Yandex / Naver）提交更新 URL。
 */
export async function pushUrlsToSearchEngines(
  urls: readonly string[],
  origin: string,
  fetchImpl: typeof fetch = fetch,
  extras: CloudflarePurgeExtras = {},
): Promise<SearchPushResult> {
  if (!urls.length) return {};

  const result: SearchPushResult = {};
  const cleanOrigin = origin.replace(/\/+$/, "");
  const files = buildCloudflarePurgeUrls(origin, urls, extras);
  const cloudflare = await purgeCloudflareFiles(files, fetchImpl);
  if (cloudflare) result.cloudflare = cloudflare;

  const tasks: Promise<void>[] = [];

  const baiduToken = process.env.BAIDU_PUSH_TOKEN?.trim();
  const baiduSite = (process.env.BAIDU_PUSH_SITE?.trim() || cleanOrigin).replace(/\/+$/, "");
  if (baiduToken && baiduSite) {
    const today = currentBeijingDay();
    if (baiduQuotaExhaustedDay === today) {
      result.baidu = { ok: false, status: 400, quotaExhausted: true, skipped: true };
    } else {
      tasks.push(
        (async () => {
          try {
            // 百度普通收录接口仅支持 HTTP 且 site 参数需保留原始协议与域名格式
            const endpoint = `http://data.zz.baidu.com/urls?site=${baiduSite}&token=${encodeURIComponent(baiduToken)}`;
            const res = await fetchImpl(endpoint, {
              method: "POST",
              headers: { "Content-Type": "text/plain; charset=utf-8" },
              body: urls.join("\n"),
              signal: AbortSignal.timeout(8_000),
            });
            const bodyText = await res.text().catch(() => "");
            const quotaExhausted = res.status === 400 && /over quota/i.test(bodyText);
            if (quotaExhausted) baiduQuotaExhaustedDay = today;
            result.baidu = {
              ok: res.ok,
              status: res.status,
              ...(quotaExhausted ? { quotaExhausted: true } : {}),
            };
          } catch {
            result.baidu = { ok: false, status: 0 };
          }
        })(),
      );
    }
  }

  const indexNowKey = process.env.INDEXNOW_KEY?.trim() ?? "";
  if (/^[a-zA-Z0-9-]{8,128}$/.test(indexNowKey)) {
    tasks.push(
      (async () => {
        try {
          const host = new URL(cleanOrigin).host;
          const res = await fetchImpl("https://api.indexnow.org/indexnow", {
            method: "POST",
            headers: { "Content-Type": "application/json; charset=utf-8" },
            body: JSON.stringify({
              host,
              key: indexNowKey,
              keyLocation: `${cleanOrigin}/indexnow-key.txt`,
              urlList: urls,
            }),
            signal: AbortSignal.timeout(8_000),
          });
          result.indexNow = { ok: res.ok, status: res.status };
          void res.body?.cancel().catch(() => {});
        } catch {
          result.indexNow = { ok: false, status: 0 };
        }
      })(),
    );
  }

  await Promise.all(tasks);
  return result;
}

/** 异步触发单款/多款软件详情页的缓存清理与搜索引擎推送（fire-and-forget） */
export function notifySearchEnginesAsync(
  origin: string,
  slugs: readonly string[],
  extras: CloudflarePurgeExtras = {},
): void {
  const urls = buildSoftwarePushUrls(origin, slugs);
  if (!urls.length) return;
  void pushUrlsToSearchEngines(urls, origin, fetch, extras)
    .then((res) => {
      if (res.cloudflare || res.baidu || res.indexNow) {
        console.info(
          "[search-push]",
          JSON.stringify({
            count: urls.length,
            cloudflare: res.cloudflare,
            baidu: res.baidu,
            indexNow: res.indexNow,
          }),
        );
      }
    })
    .catch(() => {});
}

/** 仅异步清理 Cloudflare 缓存（用于下架/删除/复审拒绝，避免向百度或 IndexNow 推送失效 URL） */
export function notifyCloudflarePurgeAsync(
  origin: string,
  slugs: readonly string[],
  extras: CloudflarePurgeExtras = {},
): void {
  const urls = buildSoftwarePushUrls(origin, slugs);
  if (!urls.length) return;
  const files = buildCloudflarePurgeUrls(origin, urls, extras);
  void purgeCloudflareFiles(files)
    .then((cloudflare) => {
      if (cloudflare) {
        console.info("[search-push]", JSON.stringify({ mode: "purge-only", count: files.length, cloudflare }));
      }
    })
    .catch(() => {});
}

/** 周刊发布/补发/更新后异步清理 Sitemap 与周刊路由缓存 */
export function notifyWeeklyPurgeAsync(origin: string, weekStart?: string): void {
  const files = buildWeeklyPurgeUrls(origin, weekStart);
  if (!files.length) return;
  void purgeCloudflareFiles(files)
    .then((cloudflare) => {
      if (cloudflare) {
        console.info("[search-push]", JSON.stringify({ mode: "weekly-purge", weekStart, count: files.length, cloudflare }));
      }
    })
    .catch(() => {});
}
