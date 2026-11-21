import { timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, ilike, or, sql } from "drizzle-orm";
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
import { db, software, softwarePackages, tagsTable } from "./db.ts";
import {
  fetchGithubReadme,
  fetchGithubReleasePackages,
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

const adminAuth = bearerAuth({
  verifyToken(token) {
    const expected = process.env.ADMIN_TOKEN;
    if (!expected) return false;
    const actualBytes = Buffer.from(token);
    const expectedBytes = Buffer.from(expected);
    return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
  },
});

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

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
  for (const pkg of packages) {
    await db()
      .insert(softwarePackages)
      .values({
        softwareId: item.id,
        version: tag,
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
        ...(primaryPkg?.sha256 ? { sha256: primaryPkg.sha256 } : {}),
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
    const items = await db()
      .select({ name: software.category, count: sql<number>`count(*)::int` })
      .from(software)
      .where(eq(software.published, true))
      .groupBy(software.category)
      .orderBy(asc(software.category));
    return c.json({ items }, 200);
  })
  .get("/tags", async (c) => {
    const dictRows = await db()
      .select({ name: tagsTable.name, sortOrder: tagsTable.sortOrder })
      .from(tagsTable)
      .orderBy(asc(tagsTable.sortOrder), asc(tagsTable.id));
    const pubRows = await db()
      .select({ tags: software.tags })
      .from(software)
      .where(eq(software.published, true));

    const counts = new Map<string, number>();
    for (const d of dictRows) counts.set(d.name, 0);
    for (const p of PRESET_TAGS) if (!counts.has(p)) counts.set(p, 0);
    for (const row of pubRows) {
      for (const t of row.tags ?? []) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    const items = Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
    return c.json({ items }, 200);
  })
  .get("/software", zValidator("query", catalogQuery), async (c) => {
    const { q = "", category = "", tag = "", platform = "", mirror = "", sort = "default" } = c.req.valid("query");
    const conditions = [eq(software.published, true)];
    if (q) {
      const pattern = `%${escapeLike(q)}%`;
      conditions.push(
        or(
          ilike(software.name, pattern),
          ilike(software.summary, pattern),
          ilike(software.category, pattern),
          ilike(software.platform, pattern),
          sql`array_to_string(${software.tags}, ' ') ILIKE ${pattern}`,
        )!,
      );
    }
    if (category) conditions.push(eq(software.category, category));
    if (tag) conditions.push(sql`${software.tags} @> ARRAY[${tag}]::text[]`);
    if (platform) conditions.push(ilike(software.platform, `%${escapeLike(platform)}%`));
    if (mirror === "baidu") conditions.push(sql`${software.baiduUrl} <> ''`);

    const orderBy =
      sort === "clicks"
        ? [desc(software.clickCount), asc(software.id)]
        : sort === "updated"
          ? [desc(software.updatedAt), asc(software.id)]
          : [asc(software.id)];

    const items = await db()
      .select()
      .from(software)
      .where(and(...conditions))
      .orderBy(...orderBy)
      .limit(100);
    return c.json({ items }, 200);
  })
  .get("/software/:slug", zValidator("param", slugParam), async (c) => {
    const { slug } = c.req.valid("param");
    const [item] = await db()
      .select()
      .from(software)
      .where(and(eq(software.slug, slug), eq(software.published, true)));
    if (!item) return c.json({ error: "软件不存在或已下架" }, 404);
    const packages = await db()
      .select()
      .from(softwarePackages)
      .where(eq(softwarePackages.softwareId, item.id))
      .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));
    return c.json({ item, packages }, 200);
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

      let target = kind === "official" ? item.officialUrl : item.baiduUrl;
      let pkgIdNum: number | null = null;

      if (packageId) {
        pkgIdNum = Number(packageId);
        const [pkg] = await db()
          .select()
          .from(softwarePackages)
          .where(and(eq(softwarePackages.id, pkgIdNum), eq(softwarePackages.softwareId, item.id)));
        if (!pkg) return c.json({ error: "指定的安装包不存在" }, 404);
        target = kind === "official" ? pkg.officialUrl : pkg.baiduUrl || item.baiduUrl;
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
    const [item] = await db()
      .update(software)
      .set({ readme, readmeUpdatedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(software.id, existing.id))
      .returning();
    return c.json({ item: item! }, 200);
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
