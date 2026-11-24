import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { PACKAGE_SYNC_BATCH_SIZE, workerIngestInput } from "@openpick/shared/worker";
import { MIRROR_PLATFORMS, selectMirrorPackages } from "@openpick/shared/mirror-packages";
import {
  clearBaiduMirror,
  ensureTagsInDictionary,
  getDictionaryTagNames,
  recordPackageMirror,
  upsertPackagesList,
  verifyBearerToken,
} from "./catalog.ts";
import { isBaiduSensitiveSoftware } from "@openpick/server-core/baidu";
import { db, software, softwarePackages } from "@openpick/server-core/db";
import { extractReadmeSnapshotUrl, isRedistributableLicense } from "@openpick/server-core/github";

// 远程 Worker API 必须显式配置独立的 WORKER_TOKEN，禁止回退接受仅限本地的 ADMIN_TOKEN
const workerAuth = bearerAuth({
  verifyToken: (token) => verifyBearerToken(token, process.env.WORKER_TOKEN?.trim()),
});

const stateQuery = z.object({
  slug: z.string().trim().max(80).optional(),
  summarizeLimit: z.coerce.number().int().min(1).max(20).optional(),
  baiduLimit: z.coerce.number().int().min(1).max(10).optional(),
  pan123Limit: z.coerce.number().int().min(1).max(10).optional(),
});

const packageTargetsQuery = z.object({
  after: z.coerce.number().int().min(1).max(2_147_483_647),
});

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

export const workerApi = new Hono()
  .use("*", workerAuth)
  .get("/package-targets", zValidator("query", packageTargetsQuery), async (c) => {
    const { after } = c.req.valid("query");
    return c.json({ items: await queryPackageTargets(after) }, 200);
  })
  .get("/state", zValidator("query", stateQuery), async (c) => {
    const { slug, summarizeLimit = 5, baiduLimit = 2, pan123Limit = 2 } = c.req.valid("query");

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
      urlCol: typeof software.baiduUrl | typeof software.pan123Url,
      limit: number,
      isBaidu: boolean,
    ) => {
      const cond = and(
        eq(software.published, true),
        eq(urlCol, ""),
        ...(isBaidu ? [eq(software.baiduBlocked, false)] : []),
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
      queryMirrorTargets(software.baiduUrl, baiduLimit, true),
      queryMirrorTargets(software.pan123Url, pan123Limit, false),
    ]);

    const needsMetaCond = or(
      eq(software.stars, 0),
      isNull(software.pushedAt),
      // 已有星标与活跃时间但缺少截图的项目，每 24 小时才重探一次，避免无图仓库每轮死循环重刷
      and(eq(software.previewImageUrl, ""), lt(software.updatedAt, sql`now() - interval '24 hours'`)),
    );
    const metaTargets = await db()
      .select({
        id: software.id,
        slug: software.slug,
        repositoryUrl: software.repositoryUrl,
        stars: software.stars,
        pushedAt: software.pushedAt,
        previewImageUrl: software.previewImageUrl,
        readme: software.readme,
      })
      .from(software)
      .where(slug ? and(needsMetaCond, eq(software.slug, slug)) : needsMetaCond)
      .orderBy(asc(software.id))
      .limit(20);

    return c.json(
      {
        existingSlugs: allRows.map((r) => r.slug.toLowerCase()),
        existingRepos: allRows.map((r) => r.repositoryUrl.toLowerCase()),
        tagPool,
        syncPackageTargets,
        missingReadmeTargets,
        summarizeTargets,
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
            stars: payload.stars ?? 0,
            ...(payload.pushedAt ? { pushedAt: payload.pushedAt } : {}),
            previewImageUrl: snapshotUrl,
            published: true,
          })
          .onConflictDoNothing({ target: software.slug })
          .returning();

        if (inserted && payload.packages.length > 0) {
          await upsertPackagesList(inserted.id, payload.version, payload.packages);
        }
        return c.json({ ok: true, created: Boolean(inserted) }, 200);
      }

      const [existing] = await db().select().from(software).where(eq(software.slug, payload.slug)).limit(1);
      if (!existing) return c.json({ error: "软件记录不存在" }, 404);

      if (payload.action === "meta") {
        const nextPreview = existing.previewImageUrl || (payload.previewImageUrl ?? "");
        await db()
          .update(software)
          .set({
            stars: payload.stars > 0 ? payload.stars : existing.stars,
            ...(payload.pushedAt ? { pushedAt: payload.pushedAt } : {}),
            ...(nextPreview !== existing.previewImageUrl ? { previewImageUrl: nextPreview } : {}),
            updatedAt: sql`now()`,
          })
          .where(eq(software.id, existing.id));
        return c.json({ ok: true }, 200);
      }

      if (payload.action === "packages") {
        await upsertPackagesList(existing.id, payload.version, payload.packages, { replaceAll: true });
        if (payload.isNewLatestRelease) {
          // 升版时用新版本校验值覆盖（若无则清空），并清空旧版百度网盘总链以便为新版本重新排队镜像
          await db()
            .update(software)
            .set({
              version: payload.version,
              officialUrl: payload.officialUrl,
              sha256: payload.sha256,
              baiduUrl: "",
              pan123Url: "",
              xunleiUrl: "",
              ...(payload.readme !== undefined ? { readme: payload.readme, readmeUpdatedAt: sql`now()` } : {}),
              updatedAt: sql`now()`,
            })
            .where(eq(software.id, existing.id));
        } else if (!existing.sha256 && payload.sha256) {
          await db()
            .update(software)
            .set({ sha256: payload.sha256, updatedAt: sql`now()` })
            .where(eq(software.id, existing.id));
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
            readmeUpdatedAt: sql`now()`,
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
        return c.json({ ok: true }, 200);
      }

      if (payload.action === "baidu-block") {
        await clearBaiduMirror(existing.id, { block: true });
        return c.json({ ok: true }, 200);
      }

      const mirror = payload.action === "baidu" ? { baiduUrl: payload.baiduUrl }
        : payload.action === "pan123" ? { pan123Url: payload.pan123Url }
        : { xunleiUrl: payload.xunleiUrl };
      await recordPackageMirror(existing, mirror, payload.packageHashes);
      return c.json({ ok: true }, 200);
    },
  );
