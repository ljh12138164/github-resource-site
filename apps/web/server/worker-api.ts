import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { idParam, type MirrorProvider, type MirrorVersions } from "@openpick/shared/software";
import {
  PACKAGE_SYNC_BATCH_SIZE,
  mirrorCleanupClaimInput,
  mirrorCleanupJobSchema,
  mirrorCleanupScheduleInput,
  workerIngestInput,
  workerSoftwareCreateInput,
  workerSoftwareListQuery,
  workerSoftwarePatchInput,
} from "@openpick/shared/worker";
import { MIRROR_PLATFORMS, selectMirrorPackages } from "@openpick/shared/mirror-packages";
import {
  clearBaiduMirror,
  ensureTagsInDictionary,
  getDictionaryTagNames,
  recordPackageMirror,
  upsertPackagesList,
  verifyBearerToken,
} from "./catalog.ts";
import { mirrorNeedsSync, storeReleasePackages } from "@openpick/server-core/catalog-store";
import { isBaiduSensitiveSoftware } from "@openpick/server-core/baidu";
import { db, pgClient, software, softwarePackages } from "@openpick/server-core/db";
import {
  scheduleMirrorCleanup, hasMirrorCleanupJobs, claimMirrorCleanupJob, isMirrorCleanupCurrent, finishMirrorCleanupJob,
} from "@openpick/server-core/mirror-cleanup";
import { embeddingVersion } from "@openpick/server-core/embedding";
import { pendingEmbeddings, saveEmbedding, pendingWiki, saveWiki } from "@openpick/server-core/wiki";
import { extractReadmeSnapshotUrl, isRedistributableLicense } from "@openpick/server-core/github";
import { resolvePublicOrigin } from "./public-origin.ts";
import {
  getR2MediaConfig,
  getR2PublicOrigin,
  MAX_UPLOAD_IMAGE_BYTES,
  R2StorageQuotaExceededError,
  rehostImageBufferToR2,
} from "./r2-media.ts";
import { invalidateCatalogMetaCache } from "./catalog-queries.ts";
import { notifySearchEnginesAsync } from "./search-push.ts";

// 远程 Worker API 必须显式配置独立的 WORKER_TOKEN，禁止回退接受仅限本地的 ADMIN_TOKEN
const workerAuth = bearerAuth({
  verifyToken: (token) => verifyBearerToken(token, process.env.WORKER_TOKEN?.trim()),
});

const stateQuery = z.object({
  slug: z.string().trim().max(80).optional(),
  summarizeLimit: z.coerce.number().int().min(1).max(20).optional(),
  baiduLimit: z.coerce.number().int().min(1).max(10).optional(),
  pan123Limit: z.coerce.number().int().min(1).max(10).optional(),
  excludeBaiduSlugs: z.string().trim().max(4000).optional(),
  excludePan123Slugs: z.string().trim().max(4000).optional(),
});

function parseExcludedSlugs(raw?: string): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))].slice(0, 100);
}

const packageTargetsQuery = z.object({
  after: z.coerce.number().int().min(1).max(2_147_483_647),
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

export const workerApi = new Hono()
  .use("*", workerAuth)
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
      const { kind, keyHint } = c.req.valid("query");
      const raw = Buffer.from(await c.req.arrayBuffer());
      if (raw.byteLength === 0 || raw.byteLength > MAX_UPLOAD_IMAGE_BYTES) {
        return c.json({ error: "图片大小必须在 1B 到 12MB 之间" }, raw.byteLength > MAX_UPLOAD_IMAGE_BYTES ? 413 : 400);
      }
      try {
        const uploaded = await rehostImageBufferToR2({
          buffer: raw, kind, keyHint, config,
          withObjectLock: process.env.DATABASE_URL ? (key, put) => db().transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${config.accountId}/${config.bucket}/${key}`}, 0))`);
            return put();
          }) : undefined,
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
        const status = msg.startsWith("上传 R2 失败") ? 502 : 400;
        return c.json({ error: msg }, status);
      }
    },
  )
  .get("/package-targets", zValidator("query", packageTargetsQuery), async (c) => {
    const { after } = c.req.valid("query");
    return c.json({ items: await queryPackageTargets(after) }, 200);
  })
  .get("/state", zValidator("query", stateQuery), async (c) => {
    const {
      slug,
      summarizeLimit = 5,
      baiduLimit = 2,
      pan123Limit = 2,
      excludeBaiduSlugs,
      excludePan123Slugs,
    } = c.req.valid("query");
    const excludedBaidu = slug ? [] : parseExcludedSlugs(excludeBaiduSlugs);
    const excludedPan123 = slug ? [] : parseExcludedSlugs(excludePan123Slugs);

    const [allRows, tagPool, syncPackageTargets] = await Promise.all([
      db().select({ slug: software.slug, repositoryUrl: software.repositoryUrl }).from(software),
      getDictionaryTagNames(),
      queryPackageTargets(0, slug),
    ]);

    const missingReadmeCond = eq(software.readme, "");
    const missingReadmeTargets = await db()
      .select({ id: software.id, slug: software.slug, repositoryUrl: software.repositoryUrl })
      .from(software)
      .where(slug ? and(missingReadmeCond, eq(software.slug, slug)) : missingReadmeCond)
      .orderBy(asc(software.id))
      .limit(20);

    const needsSummaryCond = or(
      eq(software.aiSummary, ""),
      sql`cardinality(${software.tags}) = 0`,
      isNull(software.aiSummaryUpdatedAt),
      lt(software.aiSummaryUpdatedAt, software.readmeUpdatedAt),
    );
    const summarizeTargets = await db()
      .select({
        id: software.id,
        slug: software.slug,
        name: software.name,
        summary: software.summary,
        platform: software.platform,
        readme: software.readme,
        readmeUpdatedAt: software.readmeUpdatedAt,
        tags: software.tags,
      })
      .from(software)
      .where(slug ? and(needsSummaryCond, eq(software.slug, slug)) : needsSummaryCond)
      .orderBy(asc(software.id))
      .limit(summarizeLimit);

    const hasCurrentVersionPkg = sql`EXISTS (
      SELECT 1 FROM ${softwarePackages}
      WHERE ${softwarePackages.softwareId} = ${software.id}
        AND ${softwarePackages.version} = ${software.version}
        AND ${inArray(softwarePackages.os, MIRROR_PLATFORMS)}
    )`;

    const queryMirrorTargets = async (
      provider: "baidu" | "pan123",
      limit: number,
      excludedSlugs: string[],
    ) => {
      const isBaidu = provider === "baidu";
      const cond = and(
        eq(software.published, true),
        mirrorNeedsSync(provider),
        ...(excludedSlugs.length > 0 ? [notInArray(software.slug, excludedSlugs)] : []),
        hasCurrentVersionPkg,
      );
      const raw = await db()
        .select({
          id: software.id,
          slug: software.slug,
          name: software.name,
          repositoryUrl: software.repositoryUrl,
          version: software.version,
          license: software.license,
          sha256: software.sha256,
        })
        .from(software)
        .where(slug ? and(cond, eq(software.slug, slug)) : cond)
        .orderBy(asc(software.id))
        .limit(Math.min(50, limit * 4));

      const eligible = raw
        .filter((item) => isRedistributableLicense(item.license) && (!isBaidu || !isBaiduSensitiveSoftware(item)))
        .slice(0, limit);
      const ids = eligible.map((item) => item.id);
      const pkgs = ids.length
        ? await db()
            .select({
              softwareId: softwarePackages.softwareId,
              version: softwarePackages.version,
              os: softwarePackages.os,
              arch: softwarePackages.arch,
              fileName: softwarePackages.fileName,
              sizeLabel: softwarePackages.sizeLabel,
              officialUrl: softwarePackages.officialUrl,
              sha256: softwarePackages.sha256,
            })
            .from(softwarePackages)
            .where(inArray(softwarePackages.softwareId, ids))
            .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName))
        : [];

      return eligible
        .map((item) => ({
          id: item.id,
          slug: item.slug,
          name: item.name,
          repositoryUrl: item.repositoryUrl,
          version: item.version,
          license: item.license,
          sha256: item.sha256,
          packages: selectMirrorPackages(pkgs.filter((p) => p.softwareId === item.id && p.version === item.version)),
        }))
        .filter((item) => item.packages.length > 0);
    };

    const [baiduTargets, pan123Targets] = await Promise.all([
      queryMirrorTargets("baidu", baiduLimit, excludedBaidu),
      queryMirrorTargets("pan123", pan123Limit, excludedPan123),
    ]);

    const r2PublicUrl = getR2PublicOrigin() ?? "";
    const needsMetaCond = or(
      eq(software.stars, 0),
      isNull(software.pushedAt),
      // 已有星标与活跃时间但缺少截图的项目，每 24 小时才重探一次，避免无图仓库每轮死循环重刷
      and(eq(software.previewImageUrl, ""), lt(software.updatedAt, sql`now() - interval '24 hours'`)),
      // 所有已收录软件每 7 天轮转刷新一次最新快照、Star 与最近提交时间
      lt(software.updatedAt, sql`now() - interval '7 days'`),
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
    const metaTargets = await db()
      .select({
        id: software.id,
        slug: software.slug,
        repositoryUrl: software.repositoryUrl,
        stars: software.stars,
        pushedAt: software.pushedAt,
        previewImageUrl: software.previewImageUrl,
        avatarUrl: software.avatarUrl,
        readme: software.readme,
      })
      .from(software)
      .where(slug ? and(needsMetaCond, eq(software.slug, slug)) : needsMetaCond)
      .orderBy(asc(software.updatedAt), asc(software.id))
      .limit(20);

    const needsReleaseNotesCond = and(
      eq(software.published, true),
      ne(software.version, ""),
      ne(software.version, "latest"),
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
    const releaseNotesTargets = await db()
      .select({
        id: software.id,
        slug: software.slug,
        name: software.name,
        repositoryUrl: software.repositoryUrl,
        version: software.version,
        releaseNotes: software.releaseNotes,
        releaseNotesVersion: software.releaseNotesVersion,
      })
      .from(software)
      .where(slug ? and(needsReleaseNotesCond, eq(software.slug, slug)) : needsReleaseNotesCond)
      .orderBy(desc(software.stars), asc(software.id))
      .limit(summarizeLimit);

    return c.json(
      {
        r2PublicUrl,
        existingSlugs: allRows.map((r) => r.slug.toLowerCase()),
        existingRepos: allRows.map((r) => r.repositoryUrl.toLowerCase()),
        tagPool,
        syncPackageTargets,
        missingReadmeTargets,
        summarizeTargets,
        wikiEmbeddingTargets: await pendingEmbeddings(summarizeLimit, slug),
        wikiTargets: await pendingWiki(summarizeLimit, slug),
        releaseNotesTargets,
        baiduTargets,
        pan123Targets,
        metaTargets,
      },
      200,
    );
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
        return saved ? c.json({ ok: true }, 200) : c.json({ error: "Stale embedding target" }, 409);
      }

      if (payload.action === "wiki") {
        const saved = await saveWiki(payload.slug, payload.revision, payload.scenario);
        return saved ? c.json({ ok: true }, 200) : c.json({ error: "软件已修改，请重新生成 Wiki" }, 409);
      }

      if (payload.action === "discover") {
        await ensureTagsInDictionary(payload.tags);
        const snapshotUrl =
          payload.previewImageUrl || extractReadmeSnapshotUrl(payload.readme, payload.repositoryUrl);
        const [inserted] = await db()
          .insert(software)
          .values({
            slug: payload.slug,
            name: payload.name,
            summary: payload.summary,
            description: payload.description,
            category: payload.category,
            tags: payload.tags,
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
            ...(payload.releaseNotes ? { releaseNotes: payload.releaseNotes } : {}),
            ...(payload.releaseNotesSummary ? { releaseNotesSummary: payload.releaseNotesSummary } : {}),
            ...(payload.releaseNotes || payload.releaseNotesSummary
              ? { releaseNotesVersion: payload.version, releaseNotesUpdatedAt: sql`now()` }
              : {}),
            stars: payload.stars ?? 0,
            ...(payload.pushedAt ? { pushedAt: payload.pushedAt } : {}),
            previewImageUrl: snapshotUrl,
            avatarUrl: payload.avatarUrl ?? "",
            published: true,
          })
          .onConflictDoNothing({ target: software.slug })
          .returning();

        if (inserted && payload.packages.length > 0) {
          await upsertPackagesList(inserted.id, payload.version, payload.packages);
        }
        if (inserted) {
          invalidateCatalogMetaCache();
          notifySearchEnginesAsync(resolvePublicOrigin(c.req.raw), [inserted.slug]);
        }
        return c.json({ ok: true, created: Boolean(inserted) }, 200);
      }

      const [existing] = await db().select().from(software).where(eq(software.slug, payload.slug)).limit(1);
      if (!existing) return c.json({ error: "软件记录不存在" }, 404);

      if (payload.action === "meta") {
        const nextPreview = payload.replacePreviewImage
          ? (payload.previewImageUrl ?? "")
          : existing.previewImageUrl || (payload.previewImageUrl ?? "");
        const nextAvatar = payload.replaceAvatarUrl
          ? (payload.avatarUrl ?? "")
          : (payload.avatarUrl || existing.avatarUrl);
        await db()
          .update(software)
          .set({
            stars: payload.stars > 0 ? payload.stars : existing.stars,
            ...(payload.pushedAt ? { pushedAt: payload.pushedAt } : {}),
            ...(nextPreview !== existing.previewImageUrl ? { previewImageUrl: nextPreview } : {}),
            ...(nextAvatar !== existing.avatarUrl ? { avatarUrl: nextAvatar } : {}),
            updatedAt: sql`now()`,
          })
          .where(eq(software.id, existing.id));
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
        }, { releaseChanged, replaceAll: true });
        if (!stored) return c.json({ error: "软件版本已变化，请重新巡检" }, 409);
        if (releaseChanged) {
          invalidateCatalogMetaCache();
          if (existing.published) notifySearchEnginesAsync(resolvePublicOrigin(c.req.raw), [existing.slug]);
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

        const nextTags = payload.tags.length > 0 ? payload.tags : existing.tags;
        await ensureTagsInDictionary(nextTags);
        const [updated] = await db()
          .update(software)
          .set({
            aiSummary: payload.aiSummary,
            tags: nextTags,
            aiSummaryModel: payload.model,
            aiSummaryUpdatedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(and(eq(software.id, existing.id), revisionGuard))
          .returning({ id: software.id });
        if (!updated) {
          return c.json({ error: "README 已更新，旧概要已过期" }, 409);
        }
        invalidateCatalogMetaCache();
        if (existing.published) {
          notifySearchEnginesAsync(resolvePublicOrigin(c.req.raw), [existing.slug]);
        }
        return c.json({ ok: true }, 200);
      }

      if (payload.action === "release-notes") {
        if (existing.version !== payload.version) {
          return c.json({ error: "软件版本已变化，忽略旧版本更新日志" }, 409);
        }
        await db()
          .update(software)
          .set({
            releaseNotes: payload.releaseNotes,
            releaseNotesSummary: payload.releaseNotesSummary,
            releaseNotesVersion: payload.version,
            releaseNotesUpdatedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(eq(software.id, existing.id));
        return c.json({ ok: true }, 200);
      }

      if (payload.action === "baidu-block") {
        await clearBaiduMirror(existing.id, {
          block: true, failedVersion: payload.failedVersion, checkedUrl: payload.checkedUrl,
        });
        invalidateCatalogMetaCache();
        return c.json({ ok: true }, 200);
      }

      const mirror = payload.action === "baidu" ? { baiduUrl: payload.baiduUrl }
        : payload.action === "pan123" ? { pan123Url: payload.pan123Url }
        : { xunleiUrl: payload.xunleiUrl };
      if (!await recordPackageMirror(existing, mirror, payload.packageHashes, { managedFolder: payload.managedFolder })) {
        return c.json({ error: "镜像安装包已过期或分享链接未生成" }, 409);
      }
      invalidateCatalogMetaCache();
      return c.json({ ok: true }, 200);
    },
  )
  .get("/storage-cleanup", async (c) => {
    const config = getR2MediaConfig();
    const client = pgClient();
    const [r2] = config ? await client`
      SELECT last_run_at, last_run FROM r2_media_cleanup_status
      WHERE bucket_id = ${config.accountId + "/" + config.bucket}` : [];
    const mirrorQueue = await client`
      SELECT provider, count(*)::int AS pending FROM retired_mirror_folders GROUP BY provider`;
    const queuedJobs = await client`
      SELECT provider, count(*)::int AS pending FROM mirror_cleanup_jobs GROUP BY provider`;
    const recent = await client`
      SELECT s.slug, h.provider, h.version, h.checked_at FROM mirror_cleanup_history h
      JOIN software s ON s.id = h.software_id ORDER BY h.checked_at DESC LIMIT 20`;
    return c.json({ r2: r2 ?? null, mirrorQueue, queuedJobs, recent, mediaInventoryRunning }, 200);
  })
  .post("/mirror-cleanup/schedule", zValidator("json", mirrorCleanupScheduleInput), async (c) => {
    const { providers, slug } = c.req.valid("json");
    await scheduleMirrorCleanup(providers, slug);
    return c.json({ ok: true }, 200);
  })
  .get("/mirror-cleanup/available", zValidator("query", mirrorCleanupClaimInput), async (c) =>
    c.json({ available: await hasMirrorCleanupJobs(c.req.valid("query").provider) }, 200))
  .post("/mirror-cleanup/claim", zValidator("json", mirrorCleanupClaimInput), async (c) => {
    const { provider, slug } = c.req.valid("json");
    return c.json({ job: await claimMirrorCleanupJob(provider, slug) }, 200);
  })
  .post("/mirror-cleanup/check", zValidator("json", mirrorCleanupJobSchema.pick({
    id: true, lease: true, provider: true, version: true, folder: true, shareUrl: true,
  }).extend({ oldVersion: z.string().min(1).max(80) })), async (c) => {
    const { oldVersion, ...job } = c.req.valid("json");
    return c.json({ current: await isMirrorCleanupCurrent(job, oldVersion) }, 200);
  })
  .post("/mirror-cleanup/finish", zValidator("json", z.object({
    lease: z.uuid(), retiredVersions: z.array(z.string().max(80)).max(20),
  })), async (c) => {
    const { lease, retiredVersions } = c.req.valid("json");
    await finishMirrorCleanupJob(lease, retiredVersions);
    return c.json({ ok: true }, 200);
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
      const { q, published, mirror, hasMirrorPackages, limit } = c.req.valid("query");
      const conds = [];

      if (published === "true") conds.push(eq(software.published, true));
      else if (published === "false") conds.push(eq(software.published, false));

      if (mirror === "missing_baidu") conds.push(mirrorNeedsSync("baidu"));
      else if (mirror === "missing_pan123") conds.push(mirrorNeedsSync("pan123"));
      else if (mirror === "missing_xunlei") conds.push(mirrorNeedsSync("xunlei"));
      else if (mirror === "has_any") {
        conds.push(or(ne(software.baiduUrl, ""), ne(software.pan123Url, ""), ne(software.xunleiUrl, "")));
      }

      if (hasMirrorPackages !== "all") {
        const hasCurrentVersionMirrorPkg = sql`EXISTS (
          SELECT 1 FROM ${softwarePackages}
          WHERE ${softwarePackages.softwareId} = ${software.id}
            AND ${softwarePackages.version} = ${software.version}
            AND ${inArray(softwarePackages.os, MIRROR_PLATFORMS)}
        )`;
        conds.push(hasMirrorPackages === "true" ? hasCurrentVersionMirrorPkg : sql`NOT (${hasCurrentVersionMirrorPkg})`);
      }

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
            baiduUrl: software.baiduUrl,
            baiduBlocked: software.baiduBlocked,
            pan123Url: software.pan123Url,
            xunleiUrl: software.xunleiUrl,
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
            missingBaidu: sql<number>`count(*) filter (where ${mirrorNeedsSync("baidu")})::int`,
            missingPan123: sql<number>`count(*) filter (where ${mirrorNeedsSync("pan123")})::int`,
            missingXunlei: sql<number>`count(*) filter (where ${mirrorNeedsSync("xunlei")})::int`,
          })
          .from(software),
        getDictionaryTagNames(),
      ]);

      const stats = statsRows[0] ?? {
        total: 0,
        published: 0,
        draft: 0,
        missingBaidu: 0,
        missingPan123: 0,
        missingXunlei: 0,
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
      const tags = payload.tags.length > 0 ? payload.tags : [payload.category];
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
            notifySearchEnginesAsync(resolvePublicOrigin(c.req.raw), [created.slug]);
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

      if (patch.tags && patch.tags.length > 0) {
        await ensureTagsInDictionary(patch.tags);
      }

      const nextBaiduUrl = patch.baiduBlocked ? "" : patch.baiduUrl;
      const versions: MirrorVersions = { ...existing.mirrorVersions };
      const folders = { ...existing.mirrorFolders };
      const version = patch.version ?? existing.version;
      const changedLinks: Partial<Pick<typeof software.$inferInsert, "baiduUrl" | "pan123Url" | "xunleiUrl">> = {};
      for (const [provider, url, currentUrl] of [
        ["baidu", nextBaiduUrl, existing.baiduUrl],
        ["pan123", patch.pan123Url, existing.pan123Url],
        ["xunlei", patch.xunleiUrl, existing.xunleiUrl],
      ] as const satisfies ReadonlyArray<readonly [MirrorProvider, string | undefined, string]>) {
        if (url !== undefined && url !== currentUrl) {
          changedLinks[`${provider}Url`] = url;
          delete folders[provider];
          if (url) versions[provider] = version;
          else delete versions[provider];
        } else if (currentUrl) {
          versions[provider] ??= existing.version;
        }
      }
      const updateValues: Record<string, unknown> = {
        ...patch,
        mirrorVersions: versions,
        mirrorFolders: folders,
        ...((patch.baiduBlocked === false && existing.baiduBlocked) || changedLinks.baiduUrl !== undefined
          ? { baiduRejectedVersion: null } : {}),
        ...(nextBaiduUrl !== undefined ? { baiduUrl: nextBaiduUrl } : {}),
        ...(patch.readme !== undefined && patch.readme !== existing.readme ? { readmeUpdatedAt: sql`now()` } : {}),
        ...(patch.aiSummary !== undefined && patch.aiSummary !== existing.aiSummary
          ? { aiSummaryUpdatedAt: sql`now()` }
          : {}),
        updatedAt: sql`now()`,
      };

      try {
        const updated = await db().transaction(async (tx) => {
          const [item] = await tx
            .update(software)
            .set(updateValues)
            .where(and(eq(software.id, id), eq(software.updatedAt, existing.updatedAt)))
            .returning();
          if (item && Object.keys(changedLinks).length > 0) {
            await tx
              .update(softwarePackages)
              .set({ ...changedLinks, updatedAt: sql`now()` })
              .where(and(eq(softwarePackages.softwareId, id), eq(softwarePackages.version, item.version)));
          }
          return item;
        });
        if (!updated) return c.json({ error: "软件记录已变化，请重新加载" }, 409);
        invalidateCatalogMetaCache();

        if (updated.published) {
          notifySearchEnginesAsync(resolvePublicOrigin(c.req.raw), [updated.slug]);
        }
        return c.json({ item: updated }, 200);
      } catch (error) {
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
      const [deleted] = await db()
        .delete(software)
        .where(eq(software.id, id))
        .returning({ id: software.id, slug: software.slug });
      if (!deleted) return c.json({ error: "软件记录不存在" }, 404);
      invalidateCatalogMetaCache();
      return c.json({ ok: true, id: deleted.id, slug: deleted.slug }, 200);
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
      const [deleted] = await db()
        .delete(softwarePackages)
        .where(and(eq(softwarePackages.id, Number(packageId)), eq(softwarePackages.softwareId, Number(id))))
        .returning({ id: softwarePackages.id, fileName: softwarePackages.fileName });
      if (!deleted) return c.json({ error: "指定的安装包不存在" }, 404);
      return c.json({ ok: true, id: deleted.id, fileName: deleted.fileName }, 200);
    },
  );
