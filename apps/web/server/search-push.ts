export interface SearchPushResult {
  baidu?: { ok: boolean; status: number };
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
    urls.add(`${base.origin}/software/${encodeURIComponent(slug)}`);
  }
  return Array.from(urls);
}

/**
 * 向百度搜索资源平台（普通收录 API）与 IndexNow（Bing / Copilot / Yandex / Naver）提交更新 URL。
 * 全部请求均带短超时并吞掉异常，确保绝不阻塞或影响主业务写入。
 */
export async function pushUrlsToSearchEngines(
  urls: readonly string[],
  origin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SearchPushResult> {
  if (!urls.length) return {};

  const result: SearchPushResult = {};
  const tasks: Promise<void>[] = [];

  const baiduToken = process.env.BAIDU_PUSH_TOKEN?.trim();
  const baiduSite = (process.env.BAIDU_PUSH_SITE?.trim() || origin).replace(/\/+$/, "");
  if (baiduToken && baiduSite) {
    tasks.push(
      (async () => {
        try {
          const endpoint = `http://data.zz.baidu.com/urls?site=${encodeURIComponent(baiduSite)}&token=${encodeURIComponent(baiduToken)}`;
          const res = await fetchImpl(endpoint, {
            method: "POST",
            headers: { "Content-Type": "text/plain; charset=utf-8" },
            body: urls.join("\n"),
            signal: AbortSignal.timeout(8_000),
          });
          result.baidu = { ok: res.ok, status: res.status };
          void res.body?.cancel().catch(() => {});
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
          const host = new URL(origin).host;
          const res = await fetchImpl("https://api.indexnow.org/indexnow", {
            method: "POST",
            headers: { "Content-Type": "application/json; charset=utf-8" },
            body: JSON.stringify({
              host,
              key: indexNowKey,
              keyLocation: `${origin.replace(/\/+$/, "")}/indexnow-key.txt`,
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

/** 异步触发单款/多款软件详情页的搜索引擎推送（fire-and-forget） */
export function notifySearchEnginesAsync(origin: string, slugs: readonly string[]): void {
  const urls = buildSoftwarePushUrls(origin, slugs);
  if (!urls.length) return;
  void pushUrlsToSearchEngines(urls, origin).catch(() => {});
}
