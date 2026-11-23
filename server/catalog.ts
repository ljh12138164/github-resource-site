import { timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, ne, notInArray, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { zValidator } from "@hono/zod-validator";
import {
  PRESET_TAGS,
  baiduBackfillInput,
  catalogQuery,
  downloadParam,
  downloadQuery,
  idParam,
  slugParam,
  softwareInput,
} from "../shared/software.ts";
import { parseBaiduShareText } from "./baidu.ts";
import {
  queryCatalogStats,
  queryCategoryCounts,
  queryPublishedSoftware,
  querySoftwareDetail,
  queryTagCounts,
} from "./catalog-queries.ts";
import { db, software, softwarePackages, tagsTable } from "./db.ts";
import {
  extractReadmeSnapshotUrl,
  fetchGithubReadme,
  fetchGithubReleasePackages,
  fetchGithubRepoHtmlMetadata,
  fetchLatestGithubReleaseTag,
  parseGithubRepo,
} from "./github.ts";
import { isLocalDirectRequest } from "./local-only.ts";
import { handleMcpRequest } from "./mcp.ts";
import { summarizeReadmeWithLocalModel } from "./summarize.ts";

const validateSoftware = zValidator("json", softwareInput, (result, c) => {
  if (!result.success) return c.json({ error: "资料格式不正确", issues: result.error.issues }, 400);
  return undefined;
});

const localAdminOnly = async (c: Context, next: Next) => {
  if (!isLocalDirectRequest(c.req.raw)) return c.json({ error: "接口不存在" }, 404);
  return next();
};

export function verifyBearerToken(token: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const actualBytes = Buffer.from(token);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

const adminAuth = bearerAuth({
  verifyToken: (token) => verifyBearerToken(token, process.env.ADMIN_TOKEN),
});

export async function getDictionaryTagNames(): Promise<string[]> {
  const rows = await db()
    .select({ name: tagsTable.name })
    .from(tagsTable)
    .orderBy(asc(tagsTable.sortOrder), asc(tagsTable.id));
  return Array.from(new Set([...rows.map((r) => r.name), ...PRESET_TAGS]));
}

export async function ensureTagsInDictionary(tagNames: string[]) {
  const cleaned = Array.from(new Set(tagNames.map((t) => t.trim()).filter(Boolean)));
  if (!cleaned.length) return;
  for (const name of cleaned) {
    const presetIdx = (PRESET_TAGS as readonly string[]).indexOf(name);
    const sortOrder = presetIdx >= 0 ? (presetIdx + 1) * 10 : 200;
    await db()
      .insert(tagsTable)
      .values({ name, sortOrder })
      .onConflictDoNothing({ target: tagsTable.name });
  }
}

export async function upsertPackagesList(
  softwareId: number,
  version: string,
  packages: Array<{
    os: string;
    arch: string;
    format: string;
    fileName: string;
    sizeLabel: string;
    officialUrl: string;
    sha256: string;
  }>,
  options?: { replaceAll?: boolean },
) {
  if (!packages.length) return;
  await db().transaction(async (tx) => {
    for (const pkg of packages) {
      await tx
        .insert(softwarePackages)
        .values({
          softwareId,
          version,
          os: pkg.os,
          arch: pkg.arch,
          format: pkg.format,
          fileName: pkg.fileName,
          sizeLabel: pkg.sizeLabel,
          officialUrl: pkg.officialUrl,
          sha256: pkg.sha256,
        })
        .onConflictDoUpdate({
          target: [softwarePackages.softwareId, softwarePackages.version, softwarePackages.fileName],
          set: {
            os: pkg.os,
            arch: pkg.arch,
            format: pkg.format,
            sizeLabel: pkg.sizeLabel,
            officialUrl: pkg.officialUrl,
            ...(pkg.sha256 ? { sha256: pkg.sha256 } : {}),
            updatedAt: sql`now()`,
          },
        });
    }
    if (options?.replaceAll) {
      const keepFileNames = packages.map((pkg) => pkg.fileName);
      await tx
        .delete(softwarePackages)
        .where(
          and(
            eq(softwarePackages.softwareId, softwareId),
            or(ne(softwarePackages.version, version), notInArray(softwarePackages.fileName, keepFileNames)),
          ),
        );
    }
  });
}

export async function recordPackageMirror(
  item: Pick<typeof software.$inferSelect, "id" | "version">,
  urls: { baiduUrl?: string; pan123Url?: string; xunleiUrl?: string },
  packages: ReadonlyArray<{ version: string; fileName: string; sha256: string }>,
) {
  const links = {
    ...(urls.baiduUrl ? { baiduUrl: urls.baiduUrl } : {}),
    ...(urls.pan123Url ? { pan123Url: urls.pan123Url } : {}),
    ...(urls.xunleiUrl ? { xunleiUrl: urls.xunleiUrl } : {}),
  };
  const latest = packages.filter((pkg) => pkg.version === item.version);
  const primaryHash = latest.find((pkg) => pkg.sha256)?.sha256;
  await db().transaction(async (tx) => {
    if (latest.length) {
      await tx.update(software)
        .set({
          ...links,
          ...(primaryHash ? { sha256: sql`coalesce(nullif(${software.sha256}, ''), ${primaryHash})` } : {}),
          updatedAt: sql`now()`,
        })
        .where(and(eq(software.id, item.id), eq(software.version, item.version)));
    }
    for (const pkg of packages) {
      await tx.update(softwarePackages)
        .set({ ...links, ...(pkg.sha256 ? { sha256: pkg.sha256 } : {}), updatedAt: sql`now()` })
        .where(and(
          eq(softwarePackages.softwareId, item.id),
          eq(softwarePackages.version, pkg.version),
          eq(softwarePackages.fileName, pkg.fileName),
        ));
    }
  });
}

export async function clearBaiduMirror(softwareId: number, options?: { block?: boolean }) {
  await db().transaction(async (tx) => {
    await tx
      .update(software)
      .set({
        baiduUrl: "",
        ...(options?.block ? { baiduBlocked: true } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(software.id, softwareId));
    await tx
      .update(softwarePackages)
      .set({ baiduUrl: "", updatedAt: sql`now()` })
      .where(eq(softwarePackages.softwareId, softwareId));
  });
}

export async function syncPackagesForSoftware(
  item: typeof software.$inferSelect,
  options?: { targetTag?: string; checkLatest?: boolean },
) {
  let targetVersion = options?.targetTag?.trim() || "";
  let isNewLatestRelease = false;

  if (!targetVersion && options?.checkLatest !== false) {
    try {
      const latestTag = await fetchLatestGithubReleaseTag(item.repositoryUrl);
      targetVersion = latestTag;
      if (latestTag && latestTag !== item.version) {
        isNewLatestRelease = true;
      }
    } catch {
      targetVersion = item.version;
    }
  }
  if (!targetVersion) targetVersion = item.version;

  const { tag, packages } = await fetchGithubReleasePackages(item.repositoryUrl, targetVersion, item.platform);
  await upsertPackagesList(item.id, tag, packages, { replaceAll: !options?.targetTag });

  const primaryPkg =
    packages.find((p) => p.os === "Windows" && p.arch === "x64" && p.sha256) ??
    packages.find((p) => Boolean(p.sha256));

  if (isNewLatestRelease) {
    const parsedRepo = parseGithubRepo(item.repositoryUrl);
    const nextOfficialUrl = parsedRepo
      ? `https://github.com/${parsedRepo.owner}/${parsedRepo.repo}/releases/tag/${encodeURIComponent(tag)}`
      : item.officialUrl;
    let nextReadme = item.readme;
    try {
      nextReadme = (await fetchGithubReadme(item.repositoryUrl)).readme;
    } catch {
      // Preserve existing README if transient GitHub error occurs.
    }
    await db()
      .update(software)
      .set({
        version: tag,
        officialUrl: nextOfficialUrl,
        sha256: primaryPkg?.sha256 ?? "",
        baiduUrl: "",
        pan123Url: "",
        xunleiUrl: "",
        readme: nextReadme,
        readmeUpdatedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(eq(software.id, item.id));
  } else if (!item.sha256 && primaryPkg?.sha256) {
    await db()
      .update(software)
      .set({ sha256: primaryPkg.sha256, updatedAt: sql`now()` })
      .where(eq(software.id, item.id));
  }

  return db()
    .select()
    .from(softwarePackages)
    .where(eq(softwarePackages.softwareId, item.id))
    .orderBy(desc(softwarePackages.version), asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));
}

export const catalog = new Hono()
  .get("/ready", async (c) => {
    try { await db().execute(sql`SELECT 1`); return c.json({ status: "ok" }, 200); }
    catch { return c.json({ error: "数据库暂不可用" }, 503); }
  })
  .get("/categories", async (c) => {
    const items = await queryCategoryCounts();
    return c.json({ items }, 200);
  })
  .get("/tags", async (c) => {
    const items = await queryTagCounts();
    return c.json({ items }, 200);
  })
  .get("/stats", async (c) => {
    const stats = await queryCatalogStats();
    return c.json(stats, 200);
  })
  .get("/software", zValidator("query", catalogQuery), async (c) => {
    const query = c.req.valid("query");
    const items = await queryPublishedSoftware(query);
    return c.json({ items }, 200);
  })
  .get("/software/:slug", zValidator("param", slugParam), async (c) => {
    const { slug } = c.req.valid("param");
    const detail = await querySoftwareDetail(slug);
    if (!detail) return c.json({ error: "软件不存在或已下架" }, 404);
    return c.json(detail, 200);
  })
  .get(
    "/software/:slug/download/:kind",
    zValidator("param", downloadParam),
    zValidator("query", downloadQuery),
    async (c) => {
      const { slug, kind } = c.req.valid("param");
      const { packageId } = c.req.valid("query");
      const [item] = await db()
        .select()
        .from(software)
        .where(and(eq(software.slug, slug), eq(software.published, true)));
      if (!item) return c.json({ error: "该下载入口暂不可用" }, 404);

      const urlFields = {
        official: "officialUrl",
        pan123: "pan123Url",
        baidu: "baiduUrl",
        xunlei: "xunleiUrl",
      } as const;
      const urlField = urlFields[kind];
      let target = item[urlField];
      let pkgIdNum: number | null = null;

      if (packageId) {
        pkgIdNum = Number(packageId);
        const [pkg] = await db()
          .select()
          .from(softwarePackages)
          .where(and(eq(softwarePackages.id, pkgIdNum), eq(softwarePackages.softwareId, item.id)));
        if (!pkg) return c.json({ error: "指定的安装包不存在" }, 404);
        target = pkg[urlField];
      }

      if (!target) return c.json({ error: "该下载入口暂不可用" }, 404);
      if (c.req.method !== "HEAD") {
        await db()
          .update(software)
          .set({ clickCount: sql`${software.clickCount} + 1` })
          .where(eq(software.id, item.id));
        if (pkgIdNum) {
          await db()
            .update(softwarePackages)
            .set({ clickCount: sql`${softwarePackages.clickCount} + 1` })
            .where(eq(softwarePackages.id, pkgIdNum));
        }
      }
      return c.redirect(target, 302);
    },
  )
  .use("/admin/*", localAdminOnly, adminAuth)
  .get("/admin/software", async (c) => {
    const items = await db().select().from(software).orderBy(desc(software.id)).limit(100);
    const packages = await db()
      .select()
      .from(softwarePackages)
      .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));
    return c.json({ items, packages }, 200);
  })
  .post("/admin/software", validateSoftware, async (c) => {
    const input = c.req.valid("json");
    await ensureTagsInDictionary(input.tags);
    const [item] = await db().insert(software).values(input).returning();
    return c.json({ item: item! }, 201);
  })
  .put("/admin/software/:id", zValidator("param", idParam), validateSoftware, async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    await ensureTagsInDictionary(input.tags);
    const [item] = await db()
      .update(software)
      .set({ ...input, updatedAt: sql`now()` })
      .where(eq(software.id, Number(id)))
      .returning();
    if (!item) return c.json({ error: "软件不存在" }, 404);
    return c.json({ item }, 200);
  })
  .post("/admin/software/:id/sync-readme", zValidator("param", idParam), async (c) => {
    const { id } = c.req.valid("param");
    const [existing] = await db().select().from(software).where(eq(software.id, Number(id)));
    if (!existing) return c.json({ error: "软件不存在" }, 404);
    const { readme } = await fetchGithubReadme(existing.repositoryUrl);
    const snapshot = existing.previewImageUrl || extractReadmeSnapshotUrl(readme, existing.repositoryUrl);
    const [item] = await db()
      .update(software)
      .set({
        readme,
        ...(snapshot && !existing.previewImageUrl ? { previewImageUrl: snapshot } : {}),
        readmeUpdatedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(eq(software.id, existing.id))
      .returning();
    return c.json({ item: item! }, 200);
  })
  .post("/admin/software/:id/sync-meta", zValidator("param", idParam), async (c) => {
    const { id } = c.req.valid("param");
    const [existing] = await db().select().from(software).where(eq(software.id, Number(id)));
    if (!existing) return c.json({ error: "软件不存在" }, 404);
    try {
      const meta = await fetchGithubRepoHtmlMetadata(existing.repositoryUrl);
      let readme = existing.readme;
      if (!readme.trim()) {
        try {
          readme = (await fetchGithubReadme(existing.repositoryUrl)).readme;
        } catch {
          // Best-effort README fetch for snapshot extraction.
        }
      }
      const extracted = extractReadmeSnapshotUrl(readme, existing.repositoryUrl) || meta.ogImage || "";
      const nextPreview = existing.previewImageUrl || extracted;
      const [item] = await db()
        .update(software)
        .set({
          stars: meta.stars > 0 ? meta.stars : existing.stars,
          ...(meta.pushedAt ? { pushedAt: meta.pushedAt } : {}),
          ...(nextPreview !== existing.previewImageUrl ? { previewImageUrl: nextPreview } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(software.id, existing.id))
        .returning();
      return c.json({ item: item! }, 200);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "同步 GitHub 元数据失败" }, 400);
    }
  })
  .post("/admin/software/:id/sync-packages", zValidator("param", idParam), async (c) => {
    const { id } = c.req.valid("param");
    const [existing] = await db().select().from(software).where(eq(software.id, Number(id)));
    if (!existing) return c.json({ error: "软件不存在" }, 404);
    try {
      const packages = await syncPackagesForSoftware(existing);
      const [item] = await db().select().from(software).where(eq(software.id, existing.id));
      return c.json({ item: item!, packages }, 200);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "同步安装包失败" }, 400);
    }
  })
  .post(
    "/admin/software/:id/backfill-baidu",
    zValidator("param", idParam),
    zValidator("json", baiduBackfillInput),
    async (c) => {
      const { id } = c.req.valid("param");
      const { text, packageId } = c.req.valid("json");
      const [existing] = await db().select().from(software).where(eq(software.id, Number(id)));
      if (!existing) return c.json({ error: "软件不存在" }, 404);

      const parsedShares = parseBaiduShareText(text);
      if (!parsedShares.length) {
        return c.json({ error: "未能从文本中识别出有效的 https://pan.baidu.com/s/... 分享链接" }, 400);
      }

      const pkgs = await db()
        .select()
        .from(softwarePackages)
        .where(eq(softwarePackages.softwareId, existing.id));

      let boundCount = 0;
      if (packageId) {
        await db()
          .update(softwarePackages)
          .set({ baiduUrl: parsedShares[0].normalizedUrl, updatedAt: sql`now()` })
          .where(and(eq(softwarePackages.id, packageId), eq(softwarePackages.softwareId, existing.id)));
        boundCount = 1;
      } else {
        for (const share of parsedShares) {
          const matchedPkg = share.hintTarget
            ? pkgs.find((p) => p.fileName.toLowerCase() === share.hintTarget.toLowerCase())
            : undefined;
          if (matchedPkg) {
            await db()
              .update(softwarePackages)
              .set({ baiduUrl: share.normalizedUrl, updatedAt: sql`now()` })
              .where(eq(softwarePackages.id, matchedPkg.id));
            boundCount++;
          } else {
            await db()
              .update(software)
              .set({ baiduUrl: share.normalizedUrl, updatedAt: sql`now()` })
              .where(eq(software.id, existing.id));
            boundCount++;
          }
        }
      }

      const [item] = await db().select().from(software).where(eq(software.id, existing.id));
      const packages = await db()
        .select()
        .from(softwarePackages)
        .where(eq(softwarePackages.softwareId, existing.id))
        .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));
      return c.json({ item: item!, packages, boundCount }, 200);
    },
  )
  .post("/admin/software/:id/summarize", zValidator("param", idParam), async (c) => {
    const { id } = c.req.valid("param");
    const [existing] = await db().select().from(software).where(eq(software.id, Number(id)));
    if (!existing) return c.json({ error: "软件不存在" }, 404);
    let readme = existing.readme;
    let readmeUpdatedAt = existing.readmeUpdatedAt;
    if (!readme.trim()) {
      readme = (await fetchGithubReadme(existing.repositoryUrl)).readme;
      readmeUpdatedAt = new Date().toISOString();
    }
    try {
      const existingTags = await getDictionaryTagNames();
      const { aiSummary, tags, model } = await summarizeReadmeWithLocalModel({
        ...existing,
        readme,
        existingTags,
      });
      const nextTags = tags.length > 0 ? tags : existing.tags;
      await ensureTagsInDictionary(nextTags);
      const [item] = await db()
        .update(software)
        .set({
          readme,
          readmeUpdatedAt: readmeUpdatedAt ?? sql`now()`,
          aiSummary,
          tags: nextTags,
          aiSummaryModel: model,
          aiSummaryUpdatedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(software.id, existing.id))
        .returning();
      return c.json({ item: item! }, 200);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "AI 整理失败" }, 400);
    }
  })
  .use("/mcp", localAdminOnly, adminAuth)
  .all("/mcp", async (c) => (await handleMcpRequest(c)) ?? c.json({ error: "无效的 MCP 请求" }, 400));
