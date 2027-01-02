import { pollSubmissionNotices } from "./submission-mail.ts";
import { alternativeReviews } from "./alternative-reviews.ts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { and, asc, desc, eq, gt, ilike, isNull, lt, ne, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { isSupportedLocale, type SupportedLocale } from "@openpick/shared/i18n";
import { getCategorySlug, idParam, resolveCatalogCategory } from "@openpick/shared/software";
import { normalizeSoftwareTags } from "@openpick/shared/taxonomy-i18n";
import {
  MAX_CONCURRENT_MEDIA_UPLOADS,
  PACKAGE_SYNC_BATCH_SIZE,
  weeklyCheckpointInput,
  weeklyClaimInput,
  weeklyFailInput,
  weeklyFreezeInput,
  weeklyHeartbeatInput,
  weeklyMaterialsInput,
  weeklyPublishInput,
  weeklyResultInput,
  workerIngestInput,
  workerSoftwareCreateInput,
  workerSoftwareListQuery,
  workerSoftwarePatchInput,
} from "@openpick/shared/worker";
import { verifyReleasePackageEvidence } from "@openpick/shared/release-packages";
import { extractExplicitSupportedOs } from "@openpick/shared/selection";
import {
  ensureTagsInDictionary,
  getDictionaryTagNames,
  verifyBearerToken,
} from "./catalog.ts";
import { storeReleasePackages, writePackages } from "@openpick/server-core/catalog-store";
import {
  banGithubRepoBeforeChangeWithTx,
  claimWeeklyJob,
  completeReviewJob,
  failWeeklyJob,
  freezeWeeklyIssue,
  getWeeklyFrozenBatchMaterials,
  getWeeklyIssueMaterials,
  heartbeatWeeklyJob,
  normalizeRepoPathKey,
  queryApprovedUncatalogedRepos,
  recordBoardRunResult,
  recordResolveResult,
  recordStarSampleResult,
  saveSoftwareReviewDecisionWithTx,
  saveWeeklyDraftCheckpoint,
  publishWeeklyIssueLocale,
  verifyActiveWeeklyLease,
} from "@openpick/server-core/weekly-store";
import { db, githubPathBans, githubRepositories, pgClient, software, softwareInstallChannels, softwarePackages } from "@openpick/server-core/db";
import { buildInstallCommand, isSafePackageId } from "@openpick/server-core/install-channels";
import type { WorkerInstallChannelInput } from "@openpick/shared/worker";
import { embeddingVersion } from "@openpick/server-core/embedding";
import { pendingEmbeddings, saveEmbedding, pendingWiki, saveWiki } from "@openpick/server-core/wiki";
import { extractReadmeSnapshotUrl } from "@openpick/server-core/github";
import { resolvePublicOrigin } from "./public-origin.ts";
import {
  getR2MediaConfig,
  getR2PublicOrigin,
  MAX_UPLOAD_IMAGE_BYTES,
  R2StorageQuotaExceededError,
  readWorkerMediaBody,
  rehostImageBufferToR2,
  signWorkerMediaUpload,
} from "./r2-media.ts";
import { workerMediaSignInput } from "@openpick/shared/media";
import { invalidateCatalogMetaCache, queryCollectionsMatchingSoftware } from "./catalog-queries.ts";
import {
  notifyCloudflarePurgeAsync,
  notifySearchEnginesAsync,
  notifyWeeklyPurgeAsync,
} from "./search-push.ts";
import { curatedComparisons } from "../src/lib/compare-url.ts";

function affectedComparePairs(slugs: readonly string[]): string[] {
  const slugSet = new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean));
  return curatedComparisons
    .filter((entry) => entry.slugs.some((s) => slugSet.has(s)))
    .map((entry) => [...entry.slugs].sort().join("-vs-"));
}

async function scheduleSoftwarePurge(
  origin: string,
  entries: ReadonlyArray<{ slug: string; category: string; tags: readonly string[] }>,
  options: { pushToSearch?: boolean; includeAllWeekly?: boolean } = {},
): Promise<void> {
  const slugs = Array.from(new Set(entries.map((e) => e.slug).filter(Boolean)));
  if (!slugs.length) return;
  const categorySlugs = Array.from(
    new Set(
      entries
        .map((e) => (e.category ? getCategorySlug(e.category) : ""))
        .filter((s): s is string => Boolean(s)),
    ),
  );
  const collectionSlugs = await queryCollectionsMatchingSoftware(entries).catch(() => []);
  const comparePairs = affectedComparePairs(slugs);
  const extras = { categorySlugs, collectionSlugs, comparePairs, includeAllWeekly: options.includeAllWeekly };
  if (options.pushToSearch) {
    notifySearchEnginesAsync(origin, slugs, extras);
  } else {
    notifyCloudflarePurgeAsync(origin, slugs, extras);
  }
}

// 远程 Worker API 必须显式配置独立的 WORKER_TOKEN，禁止回退接受仅限本地的 ADMIN_TOKEN
const workerAuth = bearerAuth({
  verifyToken: (token) => verifyBearerToken(token, process.env.WORKER_TOKEN?.trim()),
});

const stateQuery = z.object({
  slug: z.string().trim().max(80).optional(),
  scope: z.enum(["all", "ai", "maintenance"]).optional().default("all"),
  summarizeLimit: z.coerce.number().int().min(1).max(20).optional(),
  summaryOffset: z.coerce.number().int().nonnegative().default(0),
  summaryLocales: z.string().trim().max(100).optional(),
});

function parseSummaryLocales(raw?: string): SupportedLocale[] {
  if (!raw) return ["zh"];
  const list = Array.from(
    new Set(
      raw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(isSupportedLocale),
    ),
  );
  return list.length > 0 ? list : ["zh"];
}

const packageTargetsQuery = z.object({
  after: z.coerce.number().int().min(1).max(2_147_483_647),
});

const wikiTargetsQuery = z.object({
  slug: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
  kind: z.enum(["wiki", "embedding"]).optional().default("wiki"),
});

const packageIdParam = idParam.extend({
  packageId: z.string().max(10).regex(/^[1-9]\d*$/).refine((id) => Number(id) <= 2147483647),
});

const mediaUploadQuery = z.object({
  kind: z.enum(["snapshot", "avatar", "readme"]),
  keyHint: z.string().trim().max(80).optional(),
});

function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: string; cause?: { code?: string } };
  return record.code === "23505" || record.cause?.code === "23505";
}

function escapeIlikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

async function upsertWorkerInstallChannels(
  executor: Pick<ReturnType<typeof db>, "insert">,
  softwareId: number,
  channels: readonly WorkerInstallChannelInput[],
): Promise<number> {
  const now = new Date().toISOString();
  let written = 0;
  for (const ch of channels) {
    if (!isSafePackageId(ch.packageId)) continue;
    const bucket = ch.bucketOrTap ?? "";
    const command = buildInstallCommand(ch.manager, ch.packageId, bucket);
    await executor
      .insert(softwareInstallChannels)
      .values({
        softwareId,
        manager: ch.manager,
        packageId: ch.packageId,
        bucketOrTap: bucket,
        command,
        verified: true,
        verifyStatus: "verified",
        evidenceUrl: ch.evidenceUrl ?? "",
        verifiedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [softwareInstallChannels.softwareId, softwareInstallChannels.manager],
        set: {
          packageId: sql`excluded.package_id`,
          bucketOrTap: sql`excluded.bucket_or_tap`,
          command: sql`excluded.command`,
          verified: true,
          verifyStatus: "verified",
          evidenceUrl: sql`excluded.evidence_url`,
          verifiedAt: sql`excluded.verified_at`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
    written++;
  }
  return written;
}

function queryPackageTargets(after: number, slug?: string) {
  const packages = db().select({ one: sql`1` })
    .from(softwarePackages)
    .where(eq(softwarePackages.softwareId, software.id));
  return db()
    .select({
      id: software.id,
      slug: software.slug,
      repositoryUrl: software.repositoryUrl,
      version: software.version,
      platform: software.platform,
      officialUrl: software.officialUrl,
      sha256: software.sha256,
      hasPackages: sql<boolean>`exists (${packages})`,
    })
    .from(software)
    .where(slug ? eq(software.slug, slug) : gt(software.id, after))
    .orderBy(asc(software.id))
    .limit(slug ? 1 : PACKAGE_SYNC_BATCH_SIZE);
}

let mediaInventoryRunning = false;
// Each slot covers body buffering, transcoding and the R2 write.
let activeMediaUploads = 0;

const WORKER_STATE_CACHE_TTL_MS = 15_000;
const WORKER_STATE_CACHE_MAX_ENTRIES = 2;
const workerStateCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();
let workerStateCacheSweepTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleWorkerStateCacheSweep(): void {
  if (workerStateCacheSweepTimer) return;
  workerStateCacheSweepTimer = setTimeout(() => {
    workerStateCacheSweepTimer = null;
    const now = Date.now();
    for (const [key, entry] of workerStateCache) {
      if (entry.expiresAt <= now) workerStateCache.delete(key);
    }
    if (workerStateCache.size > 0) scheduleWorkerStateCacheSweep();
  }, WORKER_STATE_CACHE_TTL_MS);
  workerStateCacheSweepTimer.unref?.();
}

export const workerApi = new Hono()
  .use("*", workerAuth)
  .route("/alternative-reviews", alternativeReviews)
  .use("*", async (c, next) => {
    await next();
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      workerStateCache.clear();
    }
  })
  .post(
    "/media",
    zValidator("query", mediaUploadQuery, (result, c) => {
      if (!result.success) return c.json({ error: "媒体上传参数不正确", issues: result.error.issues }, 400);
      return undefined;
    }),
    async (c) => {
      const config = getR2MediaConfig();
      if (!config) {
        return c.json({ error: "R2 媒体存储未配置" }, 503);
      }
      const contentLength = Number(c.req.header("content-length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_IMAGE_BYTES) {
        return c.json({ error: "图片体积超过 12MB 上限" }, 413);
      }
      const limitConcurrency = process.env.WORKER_MEDIA_LIMIT_CONCURRENCY === "1";
      if (limitConcurrency && activeMediaUploads >= MAX_CONCURRENT_MEDIA_UPLOADS) {
        return c.json({ error: "媒体上传繁忙，请稍后重试" }, 503, { "Retry-After": "2" });
      }

      if (limitConcurrency) activeMediaUploads += 1;
      try {
        // Keep native body assembly for a bounded fixed-length HTTP request.
        // Unknown/chunked bodies are capped while reading, independent of headers.
        const fixedLength = Number.isSafeInteger(contentLength) && contentLength > 0 && !c.req.header("transfer-encoding");
        const raw = fixedLength ? Buffer.from(await c.req.arrayBuffer()) : await readWorkerMediaBody(c.req.raw.body);
        if (!raw || raw.byteLength === 0 || raw.byteLength > MAX_UPLOAD_IMAGE_BYTES) {
          return c.json({ error: "图片大小必须在 1B 到 12MB 之间" }, !raw || raw.byteLength > MAX_UPLOAD_IMAGE_BYTES ? 413 : 400);
        }

        const { kind, keyHint } = c.req.valid("query");
        const uploaded = await rehostImageBufferToR2({
          buffer: raw, kind, keyHint, config,
        });
        return c.json(uploaded, 200);
      } catch (error) {
        if (error instanceof R2StorageQuotaExceededError) {
          return c.json(
            { error: error.message, usedBytes: error.usedBytes, maxBytes: error.maxBytes },
            507,
          );
        }
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.startsWith("上传 R2 失败")) {
          return c.json({ error: msg }, 502);
        }
        if (/^(?:图片|仅支持|不支持|无效|Invalid)/i.test(msg)) {
          return c.json({ error: msg }, 400);
        }
        throw error;
      } finally {
        if (limitConcurrency) activeMediaUploads -= 1;
      }
    },
  )
  .post(
    "/media/sign",
    zValidator("json", workerMediaSignInput, (result, c) => {
      if (!result.success) return c.json({ error: "媒体签名参数不正确", issues: result.error.issues }, 400);
      return undefined;
    }),
    async (c) => {
      const config = getR2MediaConfig();
      if (!config) return c.json({ error: "R2 媒体存储未配置" }, 503);
      try {
        return c.json(await signWorkerMediaUpload({ config, input: c.req.valid("json") }), 200);
      } catch (error) {
        if (error instanceof R2StorageQuotaExceededError) {
          return c.json({ error: error.message, usedBytes: error.usedBytes, maxBytes: error.maxBytes }, 507);
        }
        throw error;
      }
    },
  )
  .get("/package-targets", zValidator("query", packageTargetsQuery), async (c) => {
    const { after } = c.req.valid("query");
    return c.json({ items: await queryPackageTargets(after) }, 200);
  })
  .get("/wiki-targets", zValidator("query", wikiTargetsQuery), async (c) => {
    const { slug, limit = 5, kind } = c.req.valid("query");
    const items = kind === "embedding"
      ? await pendingEmbeddings(limit, slug)
      : await pendingWiki(limit, slug);
    return c.json({ items }, 200);
  })
  .get("/state", zValidator("query", stateQuery), async (c) => {
    const {
      slug,
      scope,
      summarizeLimit = 5,
      summaryOffset,
      summaryLocales: rawSummaryLocales,
    } = c.req.valid("query");
    const requestedSummaryLocales = parseSummaryLocales(rawSummaryLocales);
    const nonZhLocales = requestedSummaryLocales.filter((loc) => loc !== "zh");

    const canUseStateCache = !slug && !summaryOffset && process.env.NODE_ENV !== "test";
    const cacheKey = `${scope}|${summarizeLimit}|${requestedSummaryLocales.join(",")}`;
    if (canUseStateCache) {
      const hit = workerStateCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return c.json(hit.payload, 200);
      }
      if (hit) workerStateCache.delete(cacheKey);
    }

    const includeAi = scope === "all" || scope === "ai";
    const includeMaintenance = scope === "all" || scope === "maintenance";

    const [allRows, tagPool, syncPackageTargets] = await Promise.all([
      includeAi
        ? db().select({ slug: software.slug, repositoryUrl: software.repositoryUrl }).from(software)
        : Promise.resolve([]),
      includeAi ? getDictionaryTagNames() : Promise.resolve([]),
      includeMaintenance ? queryPackageTargets(0, slug) : Promise.resolve([]),
    ]);

    const missingReadmeCond = eq(software.readme, "");
    const missingReadmeTargets = includeAi
      ? await db()
          .select({ id: software.id, slug: software.slug, repositoryUrl: software.repositoryUrl })
          .from(software)
          .where(slug ? and(missingReadmeCond, eq(software.slug, slug)) : missingReadmeCond)
          .orderBy(asc(software.id))
          .limit(20)
      : [];

    const needsZhSummaryCond = and(
      ne(software.readme, ""),
      or(
        eq(software.aiSummary, ""),
        sql`cardinality(${software.tags}) = 0`,
        isNull(software.aiSummaryUpdatedAt),
        lt(software.aiSummaryUpdatedAt, software.readmeUpdatedAt),
      ),
    );
    const nonZhSummaryConds = nonZhLocales.map((loc) =>
      and(
        ne(software.readme, ""),
        or(
          sql`coalesce(${software.translations}->${loc}->>'aiSummary', '') = ''`,
          sql`nullif(${software.translations}->${loc}->>'updatedAt', '') IS NULL`,
          sql`(${software.readmeUpdatedAt} IS NOT NULL AND (${software.translations}->${loc}->>'updatedAt') ~ '^[0-9]{4}-' AND (${software.translations}->${loc}->>'updatedAt')::timestamptz < ${software.readmeUpdatedAt})`,
        ),
      ),
    );
    const needsSummaryCond = or(
      ...(requestedSummaryLocales.includes("zh") ? [needsZhSummaryCond] : []),
      ...nonZhSummaryConds,
    )!;
    const rawSummarizeTargets = includeAi
      ? await db()
          .select({
            id: software.id,
            slug: software.slug,
            name: software.name,
            displayName: software.displayName,
            summary: software.summary,
            platform: software.platform,
            readme: software.readme,
            readmeUpdatedAt: software.readmeUpdatedAt,
            aiSummary: software.aiSummary,
            aiSummaryUpdatedAt: software.aiSummaryUpdatedAt,
            translations: software.translations,
            tags: software.tags,
          })
          .from(software)
          .where(slug ? and(needsSummaryCond, eq(software.slug, slug)) : needsSummaryCond)
          .orderBy(sql`(${software.aiSummary} = '') DESC`, desc(software.stars), asc(software.id))
          .offset(summaryOffset)
          .limit(summarizeLimit)
      : [];

    const summarizeTargets = rawSummarizeTargets.map((row) => {
      const readmeMs = row.readmeUpdatedAt ? Date.parse(row.readmeUpdatedAt) : NaN;
      const zhUpdatedMs = row.aiSummaryUpdatedAt ? Date.parse(row.aiSummaryUpdatedAt) : NaN;
      const missingLocales: SupportedLocale[] = [];
      for (const loc of requestedSummaryLocales) {
        if (loc === "zh") {
          const stale = Number.isFinite(readmeMs) && (!Number.isFinite(zhUpdatedMs) || zhUpdatedMs < readmeMs);
          if (!row.aiSummary || (row.tags ?? []).length === 0 || !row.aiSummaryUpdatedAt || stale) {
            missingLocales.push("zh");
          }
        } else {
          const entry = row.translations?.[loc];
          const entryMs = entry?.updatedAt ? Date.parse(entry.updatedAt) : NaN;
          const stale = Number.isFinite(readmeMs) && (!Number.isFinite(entryMs) || entryMs < readmeMs);
          if (!entry?.aiSummary?.trim() || !entry?.updatedAt || stale) {
            missingLocales.push(loc);
          }
        }
      }
      return {
        id: row.id,
        slug: row.slug,
        name: row.displayName?.trim() || row.name,
        summary: row.summary,
        platform: row.platform,
        readme: row.readme,
        readmeUpdatedAt: row.readmeUpdatedAt,
        tags: row.tags,
        missingLocales: missingLocales.length > 0 ? missingLocales : requestedSummaryLocales,
      };
    });

    const r2PublicUrl = getR2PublicOrigin() ?? "";
    const needsMetaCond = or(
      eq(software.stars, 0),
      isNull(software.pushedAt),
      isNull(software.repoCheckedAt),
      isNull(software.releaseCheckedAt),
      lt(software.repoCheckedAt, sql`now() - interval '7 days'`),
      // 已有星标与活跃时间但缺少截图的项目，每 24 小时才重探一次，避免无图仓库每轮死循环重刷
      and(eq(software.previewImageUrl, ""), sql`coalesce(${software.repoCheckedAt}, ${software.updatedAt}) < now() - interval '24 hours'`),
      // 启用 R2 后，将尚未转存至自有 R2 域名的头像与截图纳入后台迁移队列
      ...(r2PublicUrl
        ? [
            eq(software.avatarUrl, ""),
            and(
              ne(software.previewImageUrl, ""),
              sql`${software.previewImageUrl} NOT LIKE ${`${r2PublicUrl}/%`}`,
            ),
          ]
        : []),
    );
    const metaReadmeExpr = r2PublicUrl
      ? sql<string>`CASE WHEN ${software.previewImageUrl} = '' OR ${software.previewImageUrl} NOT LIKE ${`${r2PublicUrl}/%`} THEN ${software.readme} ELSE '' END`
      : sql<string>`CASE WHEN ${software.previewImageUrl} = '' THEN ${software.readme} ELSE '' END`;
    const metaTargets = includeMaintenance
      ? await db()
          .select({
            id: software.id,
            slug: software.slug,
            repositoryUrl: software.repositoryUrl,
            stars: software.stars,
            pushedAt: software.pushedAt,
            previewImageUrl: software.previewImageUrl,
            avatarUrl: software.avatarUrl,
            readme: metaReadmeExpr,
          })
          .from(software)
          .where(slug ? and(needsMetaCond, eq(software.slug, slug)) : needsMetaCond)
          .orderBy(sql`${software.repoCheckedAt} ASC NULLS FIRST`, asc(software.id))
          .limit(20)
      : [];

    const needsZhReleaseNotesCond = and(
      or(
        ne(software.releaseNotesVersion, software.version),
        and(eq(software.releaseNotesSummary, ""), ne(software.releaseNotes, "")),
      ),
      or(
        isNull(software.releaseNotesUpdatedAt),
        ne(software.releaseNotesVersion, software.version),
        lt(software.releaseNotesUpdatedAt, sql`now() - interval '7 days'`),
      ),
    );
    const nonZhReleaseNotesConds = nonZhLocales.map((loc) =>
      and(
        ne(software.releaseNotes, ""),
        or(
          sql`coalesce(${software.translations}->${loc}->>'releaseNotesVersion', '') <> ${software.version}`,
          sql`coalesce(${software.translations}->${loc}->>'releaseNotesSummary', '') = ''`,
        ),
      ),
    );
    const needsReleaseNotesCond = and(
      eq(software.published, true),
      ne(software.version, ""),
      ne(software.version, "latest"),
      or(
        ...(requestedSummaryLocales.includes("zh") ? [needsZhReleaseNotesCond] : []),
        ...nonZhReleaseNotesConds,
      )!,
    );
    const rawReleaseNotesTargets = includeAi
      ? await db()
          .select({
            id: software.id,
            slug: software.slug,
            name: software.name,
            displayName: software.displayName,
            repositoryUrl: software.repositoryUrl,
            version: software.version,
            releaseNotes: software.releaseNotes,
            releaseNotesSummary: software.releaseNotesSummary,
            releaseNotesVersion: software.releaseNotesVersion,
            translations: software.translations,
          })
          .from(software)
          .where(slug ? and(needsReleaseNotesCond, eq(software.slug, slug)) : needsReleaseNotesCond)
          .orderBy(desc(software.stars), asc(software.id))
          .limit(summarizeLimit)
      : [];

    const releaseNotesTargets = rawReleaseNotesTargets.map((row) => {
      const missingLocales: SupportedLocale[] = [];
      for (const loc of requestedSummaryLocales) {
        if (loc === "zh") {
          if (row.releaseNotesVersion !== row.version || (!row.releaseNotesSummary && row.releaseNotes)) {
            missingLocales.push("zh");
          }
        } else {
          const entry = row.translations?.[loc];
          if (entry?.releaseNotesVersion !== row.version || !entry?.releaseNotesSummary?.trim()) {
            missingLocales.push(loc);
          }
        }
      }
      return {
        id: row.id,
        slug: row.slug,
        name: row.displayName?.trim() || row.name,
        repositoryUrl: row.repositoryUrl,
        version: row.version,
        releaseNotes: row.releaseNotes,
        releaseNotesVersion: row.releaseNotesVersion,
        missingLocales: missingLocales.length > 0 ? missingLocales : requestedSummaryLocales,
      };
    });

    const [wikiEmbeddingTargets, wikiTargets, approvedTrendingTargets] = includeAi
      ? await Promise.all([
          pendingEmbeddings(summarizeLimit, slug),
          pendingWiki(summarizeLimit, slug),
          slug ? Promise.resolve([]) : queryApprovedUncatalogedRepos(4).catch(() => []),
        ])
      : [[], [], []];

    const installChannelTargets = includeMaintenance
      ? await db()
          .select({
            id: software.id,
            slug: software.slug,
            name: software.name,
            repositoryUrl: software.repositoryUrl,
            officialUrl: software.officialUrl,
            readme: software.readme,
          })
          .from(software)
          .where(
            and(
              eq(software.published, true),
              sql`NOT EXISTS (SELECT 1 FROM ${softwareInstallChannels} c WHERE c.software_id = ${software.id})`,
              ...(slug ? [eq(software.slug, slug)] : []),
            ),
          )
          .orderBy(desc(software.stars), asc(software.id))
          .limit(25)
      : [];

    const payload = {
      r2PublicUrl,
      existingSlugs: allRows.map((r) => r.slug.toLowerCase()),
      existingRepos: allRows.map((r) => r.repositoryUrl.toLowerCase()),
      tagPool,
      syncPackageTargets,
      missingReadmeTargets,
      summarizeTargets,
      wikiEmbeddingTargets,
      wikiTargets,
      releaseNotesTargets,
      metaTargets,
      installChannelTargets,
      approvedTrendingTargets,
    };

    if (canUseStateCache) {
      if (workerStateCache.size >= WORKER_STATE_CACHE_MAX_ENTRIES) {
        const oldestKey = workerStateCache.keys().next().value;
        if (oldestKey !== undefined) workerStateCache.delete(oldestKey);
      }
      workerStateCache.set(cacheKey, { expiresAt: Date.now() + WORKER_STATE_CACHE_TTL_MS, payload });
      scheduleWorkerStateCacheSweep();
    }

    return c.json(payload, 200);
  })
  .post(
    "/ingest",
    zValidator("json", workerIngestInput, (result, c) => {
      if (!result.success) return c.json({ error: "提交数据格式不正确", issues: result.error.issues }, 400);
      return undefined;
    }),
    async (c) => {
      const payload = c.req.valid("json");

      if (payload.action === "wiki-embedding") {
        if (payload.model !== embeddingVersion) return c.json({ error: "Embedding model mismatch" }, 409);
        const saved = await saveEmbedding(payload.slug, payload.revision, payload.vector);
        if (saved) invalidateCatalogMetaCache();
        return saved ? c.json({ ok: true }, 200) : c.json({ error: "Stale embedding target" }, 409);
      }

      if (payload.action === "wiki") {
        const saved = await saveWiki(payload.slug, payload.revision, payload.scenario);
        if (saved) invalidateCatalogMetaCache();
        return saved ? c.json({ ok: true }, 200) : c.json({ error: "软件已修改，请重新生成 Wiki" }, 409);
      }

      if (payload.action === "discover") {
        const requiresReview = payload.source === "trending" || payload.source === "size_recheck";
        const normalizedRepoPath = normalizeRepoPathKey(payload.repositoryUrl);
        if (requiresReview && !payload.review) {
          return c.json({ error: "趋势或复审候选必须附带有效审核结果" }, 422);
        }
        if (payload.review) {
          if (payload.githubRepoId && payload.review.repoId !== payload.githubRepoId) {
            return c.json({ error: "审核记录仓库 ID 与入库仓库 ID 不一致" }, 409);
          }
          if (!normalizedRepoPath || payload.review.fullName.trim().toLowerCase() !== normalizedRepoPath) {
            return c.json({ error: "审核记录仓库路径与入库地址不一致" }, 409);
          }
        }

        const resolvedCategory = resolveCatalogCategory(payload.category, payload.tags);
        const normalizedTags = normalizeSoftwareTags(payload.tags, resolvedCategory, 4);
        await ensureTagsInDictionary(normalizedTags);
        const snapshotUrl =
          payload.previewImageUrl || extractReadmeSnapshotUrl(payload.readme, payload.repositoryUrl);
        const nowIso = new Date().toISOString();
        const discoverTranslations = {
          ...(payload.translations ?? {}),
          zh: {
            ...(payload.translations?.zh ?? {}),
            summary: payload.summary,
            ...(payload.shortRole ? { shortRole: payload.shortRole } : {}),
            aiSummary: payload.aiSummary,
            model: payload.aiSummaryModel,
            updatedAt: nowIso,
          },
        };
        const verifiedPackageOses = payload.packages
          .filter((pkg) => verifyReleasePackageEvidence(payload.repositoryUrl, payload.version, { version: payload.version, ...pkg }).validSource)
          .map((pkg) => pkg.os);
        const explicitOs = extractExplicitSupportedOs(payload.platform, verifiedPackageOses);

        const txResult = await db().transaction(async (tx) => {
          // Enforce bans, review verdict, software insert, packages write, and review persistence atomically.
          const effectiveRepoId = payload.review?.repoId ?? payload.githubRepoId;
          const displayRepoPath =
            payload.review?.fullName?.trim() ||
            payload.repositoryUrl.match(/^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i)?.[1] ||
            normalizedRepoPath;
          if (effectiveRepoId && displayRepoPath) {
            await tx
              .insert(githubRepositories)
              .values({
                repoId: effectiveRepoId,
                fullName: displayRepoPath,
                verifiedAt: payload.repoCheckedAt ? payload.repoCheckedAt : sql`now()`,
              })
              .onConflictDoNothing({ target: githubRepositories.repoId });
          }
          let blockedReason = "";
          if (normalizedRepoPath) {
            const [pathBan] = await tx
              .select({ reason: githubPathBans.reason })
              .from(githubPathBans)
              .where(eq(githubPathBans.normalizedPath, normalizedRepoPath))
              .limit(1);
            if (pathBan) blockedReason = pathBan.reason || "path_banned";
          }
          if (!blockedReason && effectiveRepoId) {
            const [repoRow] = await tx
              .select({ autoBlockedAt: githubRepositories.autoBlockedAt, autoBlockReason: githubRepositories.autoBlockReason })
              .from(githubRepositories)
              .where(eq(githubRepositories.repoId, effectiveRepoId))
              .for("update");
            if (repoRow?.autoBlockedAt) blockedReason = repoRow.autoBlockReason || "repo_blocked";
          }

          let reviewId: string | null = null;
          if (payload.review) {
            reviewId = await saveSoftwareReviewDecisionWithTx(tx, {
              repoId: payload.review.repoId,
              fullName: payload.review.fullName,
              policyVersion: payload.review.policyVersion,
              evidenceHash: payload.review.evidenceHash,
              decision: payload.review.decision,
              reasonCodes: payload.review.reasonCodes,
              facts: payload.review.facts,
              reviewerKind: payload.review.reviewerKind,
            });
          }

          if (blockedReason) {
            return { created: false, published: false, softwareId: null, reviewId, blocked: true, decision: "blocked" as const };
          }
          if (payload.review && payload.review.decision !== "approved") {
            return {
              created: false,
              published: false,
              softwareId: null,
              reviewId,
              blocked: false,
              decision: payload.review.decision,
            };
          }

          if (effectiveRepoId) {
            const [existingByRepo] = await tx
              .select({ id: software.id, slug: software.slug, published: software.published })
              .from(software)
              .where(eq(software.githubRepoId, effectiveRepoId))
              .limit(1);
            if (existingByRepo) {
              return {
                created: false,
                published: existingByRepo.published,
                softwareId: existingByRepo.id,
                slug: existingByRepo.slug,
                reviewId,
                blocked: false,
                decision: payload.review?.decision ?? null,
              };
            }
          }

          const [inserted] = await tx
            .insert(software)
            .values({
              slug: payload.slug,
              name: payload.name,
              ...(payload.displayName ? { displayName: payload.displayName } : {}),
              summary: payload.summary,
              description: payload.description,
              category: resolvedCategory,
              tags: normalizedTags,
              repositoryUrl: payload.repositoryUrl,
              license: payload.license,
              platform: payload.platform,
              version: payload.version,
              officialUrl: payload.officialUrl,
              sha256: payload.sha256,
              readme: payload.readme,
              readmeUpdatedAt: sql`now()`,
              aiSummary: payload.aiSummary,
              aiSummaryModel: payload.aiSummaryModel,
              aiSummaryUpdatedAt: sql`now()`,
              translations: discoverTranslations,
              ...(payload.releaseNotes ? { releaseNotes: payload.releaseNotes } : {}),
              ...(payload.releaseNotesSummary ? { releaseNotesSummary: payload.releaseNotesSummary } : {}),
              ...(payload.releaseNotes || payload.releaseNotesSummary
                ? { releaseNotesVersion: payload.version, releaseNotesUpdatedAt: sql`now()` }
                : {}),
              stars: payload.stars ?? 0,
              ...(payload.pushedAt ? { pushedAt: payload.pushedAt } : {}),
              ...(effectiveRepoId ? { githubRepoId: effectiveRepoId } : {}),
              ...(typeof payload.githubArchived === "boolean" ? { githubArchived: payload.githubArchived } : {}),
              ...(payload.repoCheckedAt ? { repoCheckedAt: payload.repoCheckedAt } : {}),
              ...(payload.releaseTag !== undefined ? { releaseTag: payload.releaseTag } : {}),
              ...(payload.releasePublishedAt !== undefined ? { releasePublishedAt: payload.releasePublishedAt } : {}),
              ...(payload.releaseCheckedAt ? { releaseCheckedAt: payload.releaseCheckedAt } : {}),
              ...(payload.packagesComplete ? { packagesCheckedVersion: payload.version, packagesCheckedAt: sql`now()` } : {}),
              ...(explicitOs.length ? { supportedOs: explicitOs } : {}),
              ...(payload.uiModes?.length ? { uiModes: payload.uiModes, uiSource: payload.uiSource ?? "review" } : {}),
              contentModifiedAt: sql`now()`,
              previewImageUrl: snapshotUrl,
              avatarUrl: payload.avatarUrl ?? "",
              published: true,
            })
            .onConflictDoNothing({ target: software.slug })
            .returning({ id: software.id, slug: software.slug, published: software.published });

          if (inserted && payload.packages.length > 0) {
            await writePackages(tx, inserted.id, payload.version, payload.packages, true, payload.repositoryUrl);
          }
          if (inserted && payload.installChannels?.length) {
            await upsertWorkerInstallChannels(tx, inserted.id, payload.installChannels);
          }

          return {
            created: Boolean(inserted),
            published: Boolean(inserted?.published),
            softwareId: inserted?.id ?? null,
            slug: inserted?.slug ?? null,
            reviewId,
            blocked: false,
            decision: payload.review?.decision ?? null,
          };
        });

        if (txResult.created && txResult.published && txResult.slug) {
          invalidateCatalogMetaCache();
          void scheduleSoftwarePurge(
            resolvePublicOrigin(c.req.raw),
            [{ slug: txResult.slug, category: resolvedCategory, tags: normalizedTags }],
            { pushToSearch: true },
          );
        }
        return c.json({ ok: true, ...txResult }, 200);
      }

      const [existing] = await db().select().from(software).where(eq(software.slug, payload.slug)).limit(1);
      if (!existing) return c.json({ error: "软件记录不存在" }, 404);

      if (payload.action === "meta") {
        // Drop stale GitHub observations older than the last recorded repo_checked_at.
        if (payload.repoCheckedAt && existing.repoCheckedAt && Date.parse(payload.repoCheckedAt) < Date.parse(existing.repoCheckedAt)) {
          return c.json({ ok: true, skipped: "stale_observation" }, 200);
        }
        const nextPreview = payload.replacePreviewImage
          ? (payload.previewImageUrl ?? "")
          : existing.previewImageUrl || (payload.previewImageUrl ?? "");
        const nextAvatar = payload.replaceAvatarUrl
          ? (payload.avatarUrl ?? "")
          : (payload.avatarUrl || existing.avatarUrl);
        try {
          await db().transaction(async (tx) => {
            if (payload.githubRepoId && !existing.githubRepoId) {
              const repoPath =
                existing.repositoryUrl.match(/^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i)?.[1] ||
                normalizeRepoPathKey(existing.repositoryUrl);
              if (repoPath) {
                await tx
                  .insert(githubRepositories)
                  .values({
                    repoId: payload.githubRepoId,
                    fullName: repoPath,
                    verifiedAt: payload.repoCheckedAt ? payload.repoCheckedAt : sql`now()`,
                  })
                  .onConflictDoNothing({ target: githubRepositories.repoId });
              }
            }
            await tx
              .update(software)
              .set({
                stars: payload.stars > 0 ? payload.stars : existing.stars,
                ...(payload.pushedAt !== undefined && payload.pushedAt !== null ? { pushedAt: payload.pushedAt } : {}),
                ...(typeof payload.githubArchived === "boolean" ? { githubArchived: payload.githubArchived } : {}),
                ...(payload.repoCheckedAt ? { repoCheckedAt: payload.repoCheckedAt } : {}),
                ...(payload.releaseTag !== undefined ? { releaseTag: payload.releaseTag } : {}),
                ...(payload.releasePublishedAt !== undefined ? { releasePublishedAt: payload.releasePublishedAt } : {}),
                ...(payload.releaseCheckedAt ? { releaseCheckedAt: payload.releaseCheckedAt } : {}),
                ...(payload.githubRepoId && !existing.githubRepoId ? { githubRepoId: payload.githubRepoId } : {}),
                ...(nextPreview !== existing.previewImageUrl ? { previewImageUrl: nextPreview } : {}),
                ...(nextAvatar !== existing.avatarUrl ? { avatarUrl: nextAvatar } : {}),
                // Routine syncs do not bump content_modified_at (SEO/GEO P0).
              })
              .where(eq(software.id, existing.id));
          });
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            return c.json({ ok: true, skipped: "repo_id_conflict" }, 200);
          }
          throw error;
        }
        invalidateCatalogMetaCache();
        return c.json({ ok: true }, 200);
      }

      if (payload.action === "packages") {
        if (payload.previousVersion && existing.version !== payload.previousVersion) {
          if (existing.version === payload.version) return c.json({ ok: true, count: payload.packages.length }, 200);
          return c.json({ error: "软件版本已变化，请重新巡检" }, 409);
        }
        if (!payload.packages.length) return c.json({ error: "发行版本没有可用安装包" }, 422);
        if (!payload.isNewLatestRelease && payload.version !== existing.version) {
          return c.json({ error: "安装包版本已过期" }, 409);
        }
        const releaseChanged = payload.isNewLatestRelease && payload.version !== existing.version;
        const refreshedSnapshot = releaseChanged && payload.readme !== undefined
          ? extractReadmeSnapshotUrl(payload.readme, existing.repositoryUrl)
          : "";
        const stored = await storeReleasePackages(existing, payload.version, payload.packages, {
          officialUrl: payload.officialUrl,
          sha256: payload.sha256,
          ...(payload.readme !== undefined ? { readme: payload.readme } : {}),
          ...(payload.releaseNotes !== undefined ? { releaseNotes: payload.releaseNotes } : {}),
          ...(payload.releaseNotesSummary !== undefined ? { releaseNotesSummary: payload.releaseNotesSummary } : {}),
          ...(refreshedSnapshot ? { previewImageUrl: refreshedSnapshot } : {}),
        }, {
          releaseChanged,
          replaceAll: true,
          packagesComplete: payload.packagesComplete,
          packagesCheckedAt: payload.packagesCheckedAt,
        });
        if (!stored) return c.json({ error: "软件版本已变化，请重新巡检" }, 409);
        invalidateCatalogMetaCache();
        if (existing.published) {
          void scheduleSoftwarePurge(resolvePublicOrigin(c.req.raw), [existing], { pushToSearch: releaseChanged });
        }
        return c.json({ ok: true, count: payload.packages.length }, 200);
      }

      if (payload.action === "readme") {
        const snapshotUrl = existing.previewImageUrl || extractReadmeSnapshotUrl(payload.readme, existing.repositoryUrl);
        await db()
          .update(software)
          .set({
            readme: payload.readme,
            ...(snapshotUrl && !existing.previewImageUrl ? { previewImageUrl: snapshotUrl } : {}),
            ...(payload.preserveRevision ? {} : { readmeUpdatedAt: sql`now()` }),
            updatedAt: sql`now()`,
          })
          .where(eq(software.id, existing.id));
        return c.json({ ok: true }, 200);
      }

      if (payload.action === "summary") {
        if (existing.readmeUpdatedAt !== null && !payload.readmeUpdatedAt) {
          return c.json({ error: "缺少 README 修订时间，拒绝覆盖概要" }, 409);
        }
        if (existing.readmeUpdatedAt === null && payload.readmeUpdatedAt) {
          return c.json({ error: "README 状态已变更，请重新拉取后再生成概要" }, 409);
        }
        const revisionGuard = payload.readmeUpdatedAt
          ? eq(software.readmeUpdatedAt, payload.readmeUpdatedAt)
          : isNull(software.readmeUpdatedAt);

        const locale = payload.locale ?? "zh";
        const nowIso = new Date().toISOString();
        const translationPatch = {
          ...(payload.oneLineSummary ? { summary: payload.oneLineSummary } : {}),
          ...(payload.shortRole ? { shortRole: payload.shortRole } : {}),
          aiSummary: payload.aiSummary,
          model: payload.model,
          updatedAt: nowIso,
        };
        const mergedTranslationSql = sql`jsonb_set(
          coalesce(${software.translations}, '{}'::jsonb),
          ARRAY[${locale}]::text[],
          coalesce(${software.translations}->${locale}, '{}'::jsonb) || ${JSON.stringify(translationPatch)}::jsonb,
          true
        )`;

        const nextTags =
          payload.tags.length > 0 ? normalizeSoftwareTags(payload.tags, existing.category, 4) : existing.tags;
        if (locale === "zh" && nextTags.length > 0) {
          await ensureTagsInDictionary(nextTags);
        }
        const [updated] = await db()
          .update(software)
          .set(
            locale === "zh"
              ? {
                  aiSummary: payload.aiSummary,
                  tags: nextTags,
                  aiSummaryModel: payload.model,
                  aiSummaryUpdatedAt: sql`now()`,
                  translations: mergedTranslationSql,
                  updatedAt: sql`now()`,
                }
              : {
                  translations: mergedTranslationSql,
                  updatedAt: sql`now()`,
                },
          )
          .where(and(eq(software.id, existing.id), revisionGuard))
          .returning({ id: software.id });
        if (!updated) {
          return c.json({ error: "README 已更新，旧概要已过期" }, 409);
        }
        invalidateCatalogMetaCache();
        if (existing.published) {
          void scheduleSoftwarePurge(
            resolvePublicOrigin(c.req.raw),
            locale === "zh" ? [existing, { slug: existing.slug, category: existing.category, tags: nextTags }] : [existing],
            { pushToSearch: true },
          );
        }
        return c.json({ ok: true }, 200);
      }

      if (payload.action === "release-notes") {
        if (existing.version !== payload.version) {
          return c.json({ error: "软件版本已变化，忽略旧版本更新日志" }, 409);
        }
        const locale = payload.locale ?? "zh";
        const nowIso = new Date().toISOString();
        const notePatch = {
          releaseNotesSummary: payload.releaseNotesSummary,
          releaseNotesVersion: payload.version,
          releaseNotesUpdatedAt: nowIso,
        };
        const mergedTranslationSql = sql`jsonb_set(
          coalesce(${software.translations}, '{}'::jsonb),
          ARRAY[${locale}]::text[],
          coalesce(${software.translations}->${locale}, '{}'::jsonb) || ${JSON.stringify(notePatch)}::jsonb,
          true
        )`;

        await db()
          .update(software)
          .set(
            locale === "zh"
              ? {
                  releaseNotes: payload.releaseNotes,
                  releaseNotesSummary: payload.releaseNotesSummary,
                  releaseNotesVersion: payload.version,
                  releaseNotesUpdatedAt: sql`now()`,
                  translations: mergedTranslationSql,
                  updatedAt: sql`now()`,
                }
              : {
                  ...(payload.releaseNotes ? { releaseNotes: payload.releaseNotes } : {}),
                  translations: mergedTranslationSql,
                  updatedAt: sql`now()`,
                },
          )
          .where(eq(software.id, existing.id));
        return c.json({ ok: true }, 200);
      }

      if (payload.action === "install-channels") {
        const count = await upsertWorkerInstallChannels(db(), existing.id, payload.channels);
        if (count > 0) invalidateCatalogMetaCache();
        return c.json({ ok: true, count }, 200);
      }

      return c.json({ error: "不支持的 Worker 动作" }, 400);
    },
  )
  .get("/storage-cleanup", async (c) => {
    const config = getR2MediaConfig();
    const client = pgClient();
    const [r2] = config ? await client`
      SELECT last_run_at, last_run FROM r2_media_cleanup_status
      WHERE bucket_id = ${config.accountId + "/" + config.bucket}` : [];
    return c.json({ r2: r2 ?? null, mediaInventoryRunning }, 200);
  })
  .post("/storage-cleanup/preview", (c) => {
    if (!getR2MediaConfig()) return c.json({ error: "R2 媒体存储未配置" }, 503);
    if (mediaInventoryRunning) return c.json({ error: "R2 盘点正在运行" }, 409);
    const script = resolve("scripts/cleanup-r2-media.js");
    if (!existsSync(script)) return c.json({ error: "R2 盘点脚本未打包" }, 503);

    mediaInventoryRunning = true;
    execFile(process.execPath, [script, "--summary-only"], { timeout: 180_000, maxBuffer: 64 * 1024 }, (error) => {
      mediaInventoryRunning = false;
      if (error) console.error("R2 inventory process exited", error.code ?? error.signal ?? error.name);
    });
    return c.json({ running: true }, 202);
  })
  .get(
    "/software",
    zValidator("query", workerSoftwareListQuery, (result, c) => {
      if (!result.success) return c.json({ error: "查询参数格式不正确", issues: result.error.issues }, 400);
      return undefined;
    }),
    async (c) => {
      const { q, published, limit } = c.req.valid("query");
      const conds = [];

      if (published === "true") conds.push(eq(software.published, true));
      else if (published === "false") conds.push(eq(software.published, false));

      if (q) {
        const pattern = `%${escapeIlikePattern(q)}%`;
        conds.push(
          or(
            ilike(software.name, pattern),
            ilike(software.slug, pattern),
            ilike(software.summary, pattern),
            ilike(software.category, pattern),
            ilike(software.repositoryUrl, pattern),
          ),
        );
      }

      const pkgCountSubquery = sql<number>`(
        SELECT count(*)::int FROM ${softwarePackages}
        WHERE ${softwarePackages.softwareId} = ${software.id}
      )`;

      const [items, statsRows, tagPool] = await Promise.all([
        db()
          .select({
            id: software.id,
            slug: software.slug,
            name: software.name,
            summary: software.summary,
            category: software.category,
            tags: software.tags,
            repositoryUrl: software.repositoryUrl,
            license: software.license,
            platform: software.platform,
            version: software.version,
            officialUrl: software.officialUrl,
            stars: software.stars,
            clickCount: software.clickCount,
            published: software.published,
            previewImageUrl: software.previewImageUrl,
            avatarUrl: software.avatarUrl,
            pushedAt: software.pushedAt,
            updatedAt: software.updatedAt,
            packageCount: pkgCountSubquery,
          })
          .from(software)
          .where(conds.length ? and(...conds) : undefined)
          .orderBy(desc(software.updatedAt), desc(software.id))
          .limit(limit),
        db()
          .select({
            total: sql<number>`count(*)::int`,
            published: sql<number>`count(*) filter (where ${software.published} = true)::int`,
            draft: sql<number>`count(*) filter (where ${software.published} = false)::int`,
          })
          .from(software),
        getDictionaryTagNames(),
      ]);

      const stats = statsRows[0] ?? {
        total: 0,
        published: 0,
        draft: 0,
      };

      return c.json({ items, total: items.length, stats, tagPool }, 200);
    },
  )
  .get(
    "/software/:id",
    zValidator("param", idParam, (result, c) => {
      if (!result.success) return c.json({ error: "软件 ID 格式不正确" }, 400);
      return undefined;
    }),
    async (c) => {
      const id = Number(c.req.valid("param").id);
      const [item] = await db().select().from(software).where(eq(software.id, id)).limit(1);
      if (!item) return c.json({ error: "软件记录不存在" }, 404);
      const packages = await db()
        .select()
        .from(softwarePackages)
        .where(eq(softwarePackages.softwareId, item.id))
        .orderBy(desc(softwarePackages.updatedAt), asc(softwarePackages.os), asc(softwarePackages.arch));
      return c.json({ item, packages }, 200);
    },
  )
  .post(
    "/software",
    zValidator("json", workerSoftwareCreateInput, (result, c) => {
      if (!result.success) return c.json({ error: "提交数据格式不正确", issues: result.error.issues }, 400);
      return undefined;
    }),
    async (c) => {
      const payload = c.req.valid("json");
      const tags = normalizeSoftwareTags(
        payload.tags.length > 0 ? payload.tags : [payload.category],
        payload.category,
        4,
      );
      await ensureTagsInDictionary(tags);
      const snapshotUrl =
        payload.previewImageUrl ||
        (payload.readme ? extractReadmeSnapshotUrl(payload.readme, payload.repositoryUrl) : "");

      try {
        const [created] = await db()
          .insert(software)
          .values({
            ...payload,
            tags,
            previewImageUrl: snapshotUrl,
            ...(payload.readme ? { readmeUpdatedAt: sql`now()` } : {}),
            ...(payload.aiSummary ? { aiSummaryUpdatedAt: sql`now()` } : {}),
          })
          .returning();
        if (created) {
          invalidateCatalogMetaCache();
          if (created.published) {
            void scheduleSoftwarePurge(resolvePublicOrigin(c.req.raw), [created], { pushToSearch: true });
          }
        }
        return c.json({ item: created }, 201);
      } catch (error) {
        if (isPgUniqueViolation(error)) {
          return c.json({ error: `slug "${payload.slug}" 已存在，请更换标识` }, 409);
        }
        throw error;
      }
    },
  )
  .patch(
    "/software/:id",
    zValidator("param", idParam, (result, c) => {
      if (!result.success) return c.json({ error: "软件 ID 格式不正确" }, 400);
      return undefined;
    }),
    zValidator("json", workerSoftwarePatchInput, (result, c) => {
      if (!result.success) return c.json({ error: "更新数据格式不正确", issues: result.error.issues }, 400);
      return undefined;
    }),
    async (c) => {
      const id = Number(c.req.valid("param").id);
      const patch = c.req.valid("json");
      const [existing] = await db().select().from(software).where(eq(software.id, id)).limit(1);
      if (!existing) return c.json({ error: "软件记录不存在" }, 404);

      const normalizedPatchTags =
        patch.tags && patch.tags.length > 0
          ? normalizeSoftwareTags(patch.tags, patch.category ?? existing.category, 4)
          : undefined;
      if (normalizedPatchTags && normalizedPatchTags.length > 0) {
        await ensureTagsInDictionary(normalizedPatchTags);
      }

      const substantiveChanged =
        (patch.summary !== undefined && patch.summary !== existing.summary) ||
        (patch.description !== undefined && patch.description !== existing.description) ||
        (patch.version !== undefined && patch.version !== existing.version) ||
        (patch.license !== undefined && patch.license !== existing.license) ||
        (patch.platform !== undefined && patch.platform !== existing.platform) ||
        (patch.officialUrl !== undefined && patch.officialUrl !== existing.officialUrl);

      const repoReplaced = Boolean(patch.repositoryUrl && patch.repositoryUrl !== existing.repositoryUrl);
      const needsBan = (patch.published === false && existing.published) || repoReplaced;

      const updateValues: Record<string, unknown> = {
        ...patch,
        ...(normalizedPatchTags ? { tags: normalizedPatchTags } : {}),
        ...(repoReplaced
          ? {
              githubRepoId: null,
              repoCheckedAt: null,
              releaseCheckedAt: null,
              packagesCheckedVersion: null,
              packagesCheckedAt: null,
            }
          : {}),
        ...(patch.readme !== undefined && patch.readme !== existing.readme ? { readmeUpdatedAt: sql`now()` } : {}),
        ...(patch.aiSummary !== undefined && patch.aiSummary !== existing.aiSummary
          ? { aiSummaryUpdatedAt: sql`now()` }
          : {}),
        ...(substantiveChanged || repoReplaced ? { contentModifiedAt: sql`now()` } : {}),
        updatedAt: sql`now()`,
      };

      try {
        const updated = await db().transaction(async (tx) => {
          if (needsBan) {
            await banGithubRepoBeforeChangeWithTx(tx, id, patch.published === false ? "manual_unpublish" : "repo_replaced");
          }
          const [row] = await tx
            .update(software)
            .set(updateValues)
            .where(and(eq(software.id, id), eq(software.updatedAt, existing.updatedAt)))
            .returning();
          if (!row) {
            throw new Error("__OPTIMISTIC_CONFLICT__");
          }
          if (repoReplaced) {
            await tx
              .update(softwarePackages)
              .set({ verifiedRepoUrl: null, verifiedArch: null })
              .where(eq(softwarePackages.softwareId, id));
          }
          return row;
        });
        invalidateCatalogMetaCache();

        if (existing.published || updated.published) {
          const isUnpublishing = existing.published && !updated.published;
          void scheduleSoftwarePurge(resolvePublicOrigin(c.req.raw), [existing, updated], {
            pushToSearch: updated.published,
            includeAllWeekly: isUnpublishing,
          });
        }
        return c.json({ item: updated }, 200);
      } catch (error) {
        if (error instanceof Error && error.message === "__OPTIMISTIC_CONFLICT__") {
          return c.json({ error: "软件记录已变化，请重新加载" }, 409);
        }
        if (isPgUniqueViolation(error)) {
          return c.json({ error: `slug "${patch.slug}" 已被其他软件占用` }, 409);
        }
        throw error;
      }
    },
  )
  .delete(
    "/software/:id",
    zValidator("param", idParam, (result, c) => {
      if (!result.success) return c.json({ error: "软件 ID 格式不正确" }, 400);
      return undefined;
    }),
    async (c) => {
      const id = Number(c.req.valid("param").id);
      const [existing] = await db()
        .select({ slug: software.slug, category: software.category, tags: software.tags, published: software.published })
        .from(software)
        .where(eq(software.id, id))
        .limit(1);
      const deleted = await db().transaction(async (tx) => {
        await banGithubRepoBeforeChangeWithTx(tx, id, "manual_delete");
        const [row] = await tx
          .delete(software)
          .where(eq(software.id, id))
          .returning({ id: software.id, slug: software.slug });
        return row;
      });
      if (!deleted) return c.json({ error: "软件记录不存在" }, 404);
      invalidateCatalogMetaCache();
      if (existing?.published) {
        void scheduleSoftwarePurge(resolvePublicOrigin(c.req.raw), [existing], {
          pushToSearch: false,
          includeAllWeekly: true,
        });
      }
      return c.json({ ok: true, id: deleted.id, slug: deleted.slug }, 200);
    },
  )
  .post(
    "/weekly/claim",
    zValidator("json", weeklyClaimInput, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid weekly claim request" }, 400);
      return undefined;
    }),
    async (c) => {
      pollSubmissionNotices();
      const job = await claimWeeklyJob(c.req.valid("json").kinds);
      return c.json({ serverTime: new Date().toISOString(), jobs: job ? [job] : [] }, 200);
    },
  )
  .post(
    "/weekly/heartbeat",
    zValidator("json", weeklyHeartbeatInput, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid heartbeat request" }, 400);
      return undefined;
    }),
    async (c) => {
      const { key, runToken } = c.req.valid("json");
      const leaseUntil = await heartbeatWeeklyJob(key, runToken);
      return leaseUntil ? c.json({ ok: true, leaseUntil }, 200) : c.json({ error: "Lease expired or mismatch" }, 409);
    },
  )
  .post(
    "/weekly/fail",
    zValidator("json", weeklyFailInput, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid fail report" }, 400);
      return undefined;
    }),
    async (c) => {
      const res = await failWeeklyJob(c.req.valid("json"));
      return res.ok ? c.json(res, 200) : c.json({ error: "Lease expired or mismatch" }, 409);
    },
  )
  .post(
    "/weekly/result",
    zValidator("json", weeklyResultInput, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid weekly result payload" }, 400);
      return undefined;
    }),
    async (c) => {
      const payload = c.req.valid("json");
      const res =
        payload.kind === "board"
          ? await recordBoardRunResult(payload)
          : payload.kind === "resolve"
            ? await recordResolveResult(payload)
            : payload.kind === "review"
              ? await completeReviewJob(payload)
              : await recordStarSampleResult(payload);
      if (res.conflict) return c.json({ error: "Conflict or expired lease" }, 409);
      if (res.ok && payload.kind === "review" && payload.decision !== "approved") {
        const [affected] = await db()
          .select({ slug: software.slug, category: software.category, tags: software.tags })
          .from(software)
          .where(and(eq(software.githubRepoId, payload.repoId), eq(software.published, true)))
          .limit(1);
        if (affected) {
          invalidateCatalogMetaCache();
          void scheduleSoftwarePurge(resolvePublicOrigin(c.req.raw), [affected], {
            pushToSearch: false,
            includeAllWeekly: true,
          });
        }
      }
      return res.ok ? c.json(res, 200) : c.json({ error: "Job not found" }, 404);
    },
  )
  .post(
    "/weekly/materials",
    zValidator("json", weeklyMaterialsInput, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid materials request" }, 400);
      return undefined;
    }),
    async (c) => {
      const { key, runToken, weekStart, inputHash, locale, batch } = c.req.valid("json");
      // Write batches MUST read strictly from the frozen snapshot bound to (weekStart, inputHash, locale, batch).
      if (inputHash !== undefined && locale !== undefined && batch !== undefined) {
        const res = await getWeeklyFrozenBatchMaterials({ key, runToken, weekStart, inputHash, locale, batch });
        if (res.conflict) return c.json({ error: "Frozen materials conflict or expired lease" }, 409);
        return res.ok && res.data ? c.json(res.data, 200) : c.json({ error: "Job not found" }, 404);
      }
      const lease = await verifyActiveWeeklyLease(key, runToken, "issue");
      if (lease.conflict) return c.json({ error: "Materials lease expired or mismatch" }, 409);
      if (!lease.ok) return c.json({ error: "Job not found" }, 404);
      return c.json(await getWeeklyIssueMaterials(weekStart), 200);
    },
  )
  .post(
    "/weekly/freeze",
    zValidator("json", weeklyFreezeInput, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid freeze payload" }, 400);
      return undefined;
    }),
    async (c) => {
      const res = await freezeWeeklyIssue(c.req.valid("json"));
      if (res.conflict) return c.json({ error: "Freeze conflict or expired lease" }, 409);
      return res.ok ? c.json(res, 200) : c.json({ error: "Job not found" }, 404);
    },
  )
  .post(
    "/weekly/checkpoint",
    zValidator("json", weeklyCheckpointInput, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid checkpoint payload" }, 400);
      return undefined;
    }),
    async (c) => {
      const res = await saveWeeklyDraftCheckpoint(c.req.valid("json"));
      if (res.conflict) return c.json({ error: "Checkpoint conflict or expired lease" }, 409);
      return res.ok ? c.json(res, 200) : c.json({ error: "Job not found" }, 404);
    },
  )
  .post(
    "/weekly/publish",
    zValidator("json", weeklyPublishInput, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid publish payload" }, 400);
      return undefined;
    }),
    async (c) => {
      const payload = c.req.valid("json");
      const res = await publishWeeklyIssueLocale(payload);
      if (res.conflict) return c.json({ error: "Publish conflict or expired lease" }, 409);
      if (res.ok) {
        invalidateCatalogMetaCache();
        notifyWeeklyPurgeAsync(resolvePublicOrigin(c.req.raw), payload.weekStart);
      }
      return res.ok ? c.json(res, 200) : c.json({ error: "Job not found" }, 404);
    },
  )
  .delete(
    "/software/:id/packages/:packageId",
    zValidator("param", packageIdParam, (result, c) => {
      if (!result.success) return c.json({ error: "软件或安装包 ID 格式不正确" }, 400);
      return undefined;
    }),
    async (c) => {
      const { id, packageId } = c.req.valid("param");
      const swId = Number(id);
      const deleted = await db().transaction(async (tx) => {
        const [row] = await tx
          .delete(softwarePackages)
          .where(and(eq(softwarePackages.id, Number(packageId)), eq(softwarePackages.softwareId, swId)))
          .returning({ id: softwarePackages.id, fileName: softwarePackages.fileName });
        if (!row) return null;
        await tx
          .update(software)
          .set({
            packagesCheckedVersion: null,
            packagesCheckedAt: null,
            contentModifiedAt: sql`now()`,
          })
          .where(eq(software.id, swId));
        return row;
      });
      if (!deleted) return c.json({ error: "指定的安装包不存在" }, 404);
      invalidateCatalogMetaCache();
      const [sw] = await db()
        .select({ slug: software.slug, category: software.category, tags: software.tags, published: software.published })
        .from(software)
        .where(eq(software.id, swId))
        .limit(1);
      if (sw?.published) {
        void scheduleSoftwarePurge(resolvePublicOrigin(c.req.raw), [sw], { pushToSearch: false });
      }
      return c.json({ ok: true, id: deleted.id, fileName: deleted.fileName }, 200);
    },
  );
