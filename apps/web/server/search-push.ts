import { extractLocaleFromPathname, localizePathname, SUPPORTED_LOCALES } from "@openpick/shared/i18n";

export interface SearchPushResult {
  cloudflare?: { ok: boolean; status: number };
  baidu?: { ok: boolean; status: number; quotaExhausted?: boolean };
  indexNow?: { ok: boolean; status: number };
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

function buildLocalizedPurgeUrls(origin: string, urls: readonly string[]): string[] {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const out = new Set<string>(urls);
  for (const u of urls) {
    if (!u.startsWith(cleanOrigin)) continue;
    const rawPath = u.slice(cleanOrigin.length) || "/";
    const { strippedPathname } = extractLocaleFromPathname(rawPath);
    if (strippedPathname.startsWith("/software/")) {
      for (const locale of SUPPORTED_LOCALES) {
        out.add(`${cleanOrigin}${localizePathname(strippedPathname, locale)}`);
      }
    }
  }
  return Array.from(out);
}

async function purgeCloudflareFiles(
  files: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<SearchPushResult["cloudflare"]> {
  const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const cfZoneId = process.env.CLOUDFLARE_ZONE_ID?.trim();
  if (!files.length || !cfToken || !cfZoneId) return;
  try {
    const res = await fetchImpl(
      `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(cfZoneId)}/purge_cache`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ files }),
        signal: AbortSignal.timeout(8_000),
      },
    );
    void res.body?.cancel().catch(() => {});
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

export async function purgeSoftwareDetailCache(origin: string, slug: string): Promise<void> {
  const result = await purgeCloudflareFiles(buildLocalizedPurgeUrls(origin, buildSoftwarePushUrls(origin, [slug])));
  if (result && !result.ok) {
    console.warn("[software-cache-purge] Cloudflare purge failed", { slug, status: result.status });
  }
}

/**
 * 可选清理 Cloudflare 边缘缓存，并向百度搜索资源平台（普通收录 API）与 IndexNow（Bing / Copilot / Yandex / Naver）提交更新 URL。
 */
export async function pushUrlsToSearchEngines(
  urls: readonly string[],
  origin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SearchPushResult> {
  if (!urls.length) return {};

  const result: SearchPushResult = {};
  const cleanOrigin = origin.replace(/\/+$/, "");
  const files = Array.from(new Set([
    ...buildLocalizedPurgeUrls(origin, urls),
    ...SUPPORTED_LOCALES.flatMap((locale) => [
      `${cleanOrigin}${localizePathname("/", locale)}`,
      `${cleanOrigin}${localizePathname("/catalog", locale)}`,
    ]),
    `${cleanOrigin}/sitemap.xml`,
    `${cleanOrigin}/rss.xml`,
    `${cleanOrigin}/llms.txt`,
    `${cleanOrigin}/llms-full.txt`,
  ])).slice(0, 30);
  const cloudflare = await purgeCloudflareFiles(files, fetchImpl);
  if (cloudflare) result.cloudflare = cloudflare;

  const tasks: Promise<void>[] = [];

  const baiduToken = process.env.BAIDU_PUSH_TOKEN?.trim();
  const baiduSite = (process.env.BAIDU_PUSH_SITE?.trim() || cleanOrigin).replace(/\/+$/, "");
  if (baiduToken && baiduSite) {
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
export function notifySearchEnginesAsync(origin: string, slugs: readonly string[]): void {
  const urls = buildSoftwarePushUrls(origin, slugs);
  if (!urls.length) return;
  void pushUrlsToSearchEngines(urls, origin)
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
