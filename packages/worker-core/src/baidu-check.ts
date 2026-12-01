import { eq, sql } from "drizzle-orm";
import { checkBaiduShareLink } from "@openpick/server-core/baidu";
import { clearBaiduMirror } from "@openpick/server-core/catalog-store";
import { db, software } from "@openpick/server-core/db";
import { workerLogger } from "./logger.ts";
import { fetchSiteWithRetry } from "./remote-http.ts";

export interface BaiduCheckInProcessOptions {
  siteUrl?: string;
  workerToken?: string;
  apply: boolean;
  slug?: string;
}

export interface BaiduCheckResult {
  total: number;
  invalid: number;
  unknown: number;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * 进程内百度网盘失效分享链接检测器：
 * 在 Electron 打包应用中无需依赖外部 `pnpm` 或脚本路径即可周期性巡检并自动清理失效链接。
 */
export async function runBaiduCheckInProcess(
  opts: BaiduCheckInProcessOptions,
  signal: AbortSignal,
): Promise<BaiduCheckResult> {
  if (signal.aborted) return { total: 0, invalid: 0, unknown: 0 };

  const siteUrl = opts.siteUrl?.trim().replace(/\/+$/, "") || "";
  const token = opts.workerToken?.trim() || process.env.WORKER_TOKEN?.trim() || "";
  const slugFilter = opts.slug?.trim() || "";

  let targets: Array<{ id: number; slug: string; baiduUrl: string }> = [];
  if (siteUrl) {
    const listRes = await fetchSiteWithRetry(`${siteUrl}/api/software`, {}, {
      label: "/api/software",
      timeoutMs: 20_000,
      maxAttempts: 3,
      signal,
    });
    if (!listRes.ok) throw new Error(`拉取线上目录失败: HTTP ${listRes.status}`);
    const { items } = (await listRes.json()) as {
      items: Array<{ slug: string; hasBaidu?: boolean }>;
    };
    const candidates = items.filter((i) => i.hasBaidu && (!slugFilter || i.slug === slugFilter));
    for (const entry of candidates) {
      if (signal.aborted) break;
      const detailRes = await fetchSiteWithRetry(`${siteUrl}/api/software/${encodeURIComponent(entry.slug)}`, {}, {
        label: `/api/software/${entry.slug}`,
        timeoutMs: 20_000,
        maxAttempts: 3,
        signal,
      }).catch(() => null);
      if (!detailRes?.ok) continue;
      const detail = (await detailRes.json()) as { item?: { id?: number; baiduUrl?: string } };
      if (detail.item?.baiduUrl) {
        targets.push({ id: detail.item.id ?? 0, slug: entry.slug, baiduUrl: detail.item.baiduUrl });
      }
    }
  } else {
    const rows = await db()
      .select({ id: software.id, slug: software.slug, baiduUrl: software.baiduUrl })
      .from(software)
      .where(slugFilter ? eq(software.slug, slugFilter) : sql`${software.baiduUrl} <> ''`);
    targets = rows.filter((r) => Boolean(r.baiduUrl));
  }

  workerLogger.info("baidu-check", `共待检测 ${targets.length} 条百度网盘分享链接`, {
    mode: siteUrl ? "remote" : "local",
    apply: opts.apply,
  });

  let invalid = 0;
  let unknown = 0;
  for (let i = 0; i < targets.length; i++) {
    if (signal.aborted) break;
    const item = targets[i]!;
    const res = await checkBaiduShareLink(item.baiduUrl);
    if (res.status === "invalid") {
      invalid++;
      workerLogger.warn("baidu-check", `[INVALID] ${item.slug} | ${res.reason}`);
      if (opts.apply) {
        if (siteUrl) {
          if (!token) throw new Error("远程模式清理百度失效链接需配置 WORKER_TOKEN");
          const ingestRes = await fetchSiteWithRetry(
            `${siteUrl}/api/worker/ingest`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ action: "baidu-block", slug: item.slug, reason: res.reason, checkedUrl: item.baiduUrl }),
            },
            {
              label: `/api/worker/ingest (baidu-block:${item.slug})`,
              timeoutMs: 25_000,
              maxAttempts: 4,
              signal,
            },
          );
          if (!ingestRes.ok) throw new Error(`远程清理 ${item.slug} 失败: HTTP ${ingestRes.status}`);
        } else {
          await clearBaiduMirror(item.id, { block: true, checkedUrl: item.baiduUrl });
        }
        workerLogger.info("baidu-check", `已清空 ${item.slug} 的百度网盘链接并标记跳过同步`);
      }
    } else if (res.status === "unknown") {
      unknown++;
    }
    if (i < targets.length - 1 && !signal.aborted) {
      await abortableDelay(250, signal);
    }
  }

  workerLogger.info("baidu-check", `百度链接巡检完成：总计 ${targets.length}，失效 ${invalid}，未确定 ${unknown}`);
  return { total: targets.length, invalid, unknown };
}

/** 进程内定时百度分享链接巡检调度器（串行不重叠、收到中止信号后优雅退出） */
export function startInProcessBaiduCheckScheduler(
  opts: BaiduCheckInProcessOptions & { intervalMs: number },
  signal: AbortSignal,
): { stop: () => Promise<void> } {
  const loopPromise = (async () => {
    while (!signal.aborted) {
      try {
        await runBaiduCheckInProcess(opts, signal);
      } catch (error) {
        if (!signal.aborted) {
          workerLogger.warn("baidu-check", "百度链接巡检异常，将在下轮重试", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (signal.aborted) break;
      await abortableDelay(opts.intervalMs, signal);
    }
  })();

  return {
    stop: async () => {
      await loopPromise;
    },
  };
}
