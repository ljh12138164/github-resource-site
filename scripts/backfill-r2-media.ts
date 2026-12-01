#!/usr/bin/env bun
/**
 * 一次�?可断点续跑的历史软件图片 R2 回填脚本�? * - 从本机（可稳定访�?GitHub �?Mac/PC）读取线上全部软�? * - 将尚未迁�?R2 的头像（avatarUrl）、界面快照（previewImageUrl）及 README 内非徽章位图
 *   依次下载并上传至 POST /api/worker/media（服务端压缩�?WebP 并存�?Cloudflare R2�? * - 通过 POST /api/worker/ingest 写回数据库（README 回写�?preserveRevision: true，不触发 LLM 重总结�? *
 * 用法�? *   bun --env-file=.env run scripts/backfill-r2-media.ts
 *   bun --env-file=.env run scripts/backfill-r2-media.ts --concurrency=4 --slug=localsend
 *   bun --env-file=.env run scripts/backfill-r2-media.ts --skip-readme --limit=20
 */
import type { WorkerSoftwareDetailResponse, WorkerSoftwareListResponse } from "@openpick/shared/worker";
import { runSnapshotMirrorCleanup } from "@openpick/worker-core/mirror-cleanup";
import {
  githubOwnerAvatarInfo,
  isHostedOnR2,
  rehostImageUrlViaServer,
  rehostReadmeImagesViaServer,
} from "@openpick/worker-core/media-rehost";
import { fetchSiteWithRetry } from "@openpick/worker-core/remote-http";

interface BackfillOptions {
  siteUrl: string;
  workerToken: string;
  r2PublicUrl: string;
  concurrency: number;
  slug?: string;
  limit?: number;
  skipReadme: boolean;
  dryRun: boolean;
}

function parseArgs(argv: string[]): BackfillOptions {
  const siteUrl = (process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");
  const workerToken = (process.env.WORKER_TOKEN ?? "").trim();
  const r2PublicUrl = (process.env.R2_PUBLIC_URL ?? "https://media.ljhboard.cn").trim().replace(/\/+$/, "");
  let concurrency = 2;
  let slug: string | undefined;
  let limit: number | undefined;
  let skipReadme = false;
  let dryRun = false;

  for (const arg of argv) {
    if (arg.startsWith("--concurrency=")) {
      const parsed = Number.parseInt(arg.slice("--concurrency=".length), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 12) concurrency = parsed;
    } else if (arg.startsWith("--slug=")) {
      slug = arg.slice("--slug=".length).trim() || undefined;
    } else if (arg.startsWith("--limit=")) {
      const parsed = Number.parseInt(arg.slice("--limit=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) limit = parsed;
    } else if (arg === "--skip-readme") {
      skipReadme = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    }
  }

  if (!siteUrl || !workerToken) {
    throw new Error("缺少 SITE_URL �?WORKER_TOKEN 环境变量");
  }
  return { siteUrl, workerToken, r2PublicUrl, concurrency, slug, limit, skipReadme, dryRun };
}

async function fetchWorkerJson<T>(opts: BackfillOptions, pathname: string): Promise<T> {
  const res = await fetchSiteWithRetry(
    `${opts.siteUrl}${pathname}`,
    {
      headers: { Authorization: `Bearer ${opts.workerToken}` },
    },
    { label: pathname, timeoutMs: 25_000, maxAttempts: 3, baseDelayMs: 1_500 },
  );
  if (!res.ok) {
    throw new Error(`GET ${pathname} failed: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

async function postIngest(opts: BackfillOptions, payload: Record<string, unknown>): Promise<void> {
  const res = await fetchSiteWithRetry(
    `${opts.siteUrl}/api/worker/ingest`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.workerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
    { label: `/api/worker/ingest (${String(payload.action)}:${String(payload.slug)})`, timeoutMs: 25_000, maxAttempts: 4, baseDelayMs: 1_500 },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`POST /api/worker/ingest failed: HTTP ${res.status} ${text.slice(0, 120)}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const listRes = await fetchWorkerJson<WorkerSoftwareListResponse>(
    opts,
    `/api/worker/software?limit=500&published=all${opts.slug ? `&q=${encodeURIComponent(opts.slug)}` : ""}`,
  );
  let items = listRes.items;
  if (opts.slug) {
    items = items.filter((item) => item.slug === opts.slug);
  }
  if (opts.limit) {
    items = items.slice(0, opts.limit);
  }

  console.log(
    `[backfill-r2] targets=${items.length} concurrency=${opts.concurrency} skipReadme=${opts.skipReadme} dryRun=${opts.dryRun} r2=${opts.r2PublicUrl}`,
  );

  let done = 0;
  let avatarsMigrated = 0;
  let snapshotsMigrated = 0;
  let readmesUpdated = 0;
  let readmeImagesMigrated = 0;
  let failed = 0;
  let cursor = 0;

  await Promise.all(
    Array.from({ length: Math.min(opts.concurrency, Math.max(1, items.length)) }, async () => {
      while (cursor < items.length) {
        const entry = items[cursor++]!;
        try {
          const needAvatar = !isHostedOnR2(entry.avatarUrl, opts.r2PublicUrl);
          const needSnapshot = Boolean(entry.previewImageUrl) && !isHostedOnR2(entry.previewImageUrl, opts.r2PublicUrl);

          let detail: WorkerSoftwareDetailResponse["item"] | null = null;
          if (!opts.skipReadme || needAvatar || needSnapshot) {
            detail = (await fetchWorkerJson<WorkerSoftwareDetailResponse>(opts, `/api/worker/software/${entry.id}`)).item;
          }
          if (!detail) {
            done++;
            continue;
          }

          let nextAvatarUrl: string | null = null;
          let nextPreviewUrl: string | null = null;

          if (needAvatar) {
            const ownerInfo = githubOwnerAvatarInfo(detail.repositoryUrl);
            if (ownerInfo && !opts.dryRun) {
              nextAvatarUrl = await rehostImageUrlViaServer({
                sourceUrl: ownerInfo.url,
                kind: "avatar",
                keyHint: ownerInfo.owner,
                siteUrl: opts.siteUrl,
                workerToken: opts.workerToken,
                r2PublicUrl: opts.r2PublicUrl,
              });
            }
          }

          if (needSnapshot && detail.previewImageUrl && !opts.dryRun) {
            nextPreviewUrl = await rehostImageUrlViaServer({
              sourceUrl: detail.previewImageUrl,
              kind: "snapshot",
              keyHint: detail.slug,
              siteUrl: opts.siteUrl,
              workerToken: opts.workerToken,
              r2PublicUrl: opts.r2PublicUrl,
            });
          }

          if ((nextAvatarUrl || nextPreviewUrl) && !opts.dryRun) {
            await postIngest(opts, {
              action: "meta",
              slug: detail.slug,
              stars: detail.stars,
              pushedAt: detail.pushedAt ?? null,
              ...(nextPreviewUrl ? { previewImageUrl: nextPreviewUrl, replacePreviewImage: true } : {}),
              ...(nextAvatarUrl ? { avatarUrl: nextAvatarUrl, replaceAvatarUrl: true } : {}),
            });
            if (nextAvatarUrl) avatarsMigrated++;
            if (nextPreviewUrl) snapshotsMigrated++;
          }

          let replacedReadmeImgs = 0;
          if (!opts.skipReadme && detail.readme.trim() && !opts.dryRun) {
            const readmeRes = await rehostReadmeImagesViaServer({
              readme: detail.readme,
              repositoryUrl: detail.repositoryUrl,
              slug: detail.slug,
              siteUrl: opts.siteUrl,
              workerToken: opts.workerToken,
              r2PublicUrl: opts.r2PublicUrl,
              concurrency: 1,
            });
            if (readmeRes.replacedCount > 0) {
              await postIngest(opts, {
                action: "readme",
                slug: detail.slug,
                readme: readmeRes.readme,
                preserveRevision: true,
              });
              replacedReadmeImgs = readmeRes.replacedCount;
              readmesUpdated++;
              readmeImagesMigrated += readmeRes.replacedCount;
            }
          }

          done++;
          if (nextAvatarUrl || nextPreviewUrl || replacedReadmeImgs > 0 || done % 25 === 0 || done === items.length) {
            console.log(
              `[${done}/${items.length}] ${detail.slug}: avatar=${nextAvatarUrl ? "migrated" : needAvatar ? "miss" : "ok"} snapshot=${nextPreviewUrl ? "migrated" : needSnapshot ? "miss" : "ok"} readmeImgs=${replacedReadmeImgs}`,
            );
          }
        } catch (error) {
          failed++;
          done++;
          console.warn(
            `[${done}/${items.length}] ${entry.slug}: FAILED (${error instanceof Error ? error.message : String(error)})`,
          );
        }
      }
    }),
  );

  if (!opts.dryRun) {
    const targets = opts.slug || opts.limit ? items.map((item) => item.slug) : [undefined];
    for (const targetSlug of targets) {
      await runSnapshotMirrorCleanup({ siteUrl: opts.siteUrl, workerToken: opts.workerToken,
        targetSlug, dryRun: false, baidu: true, pan123: true }, () => false);
    }
  }

  console.log(
    JSON.stringify({
      total: items.length,
      avatarsMigrated,
      snapshotsMigrated,
      readmesUpdated,
      readmeImagesMigrated,
      failed,
    }),
  );
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
