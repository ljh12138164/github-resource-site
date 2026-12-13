import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { zValidator } from "@hono/zod-validator";
import {
  catalogQuery,
  compareQuery,
  downloadParam,
  downloadQuery,
  langQuery,
  slugParam,
} from "@openpick/shared/software";
import {
  clearBaiduMirror,
  ensureTagsInDictionary,
  getDictionaryTagNames,
  recordPackageMirror,
  syncPackagesForSoftware,
  upsertPackagesList,
  verifyBearerToken,
} from "@openpick/server-core/catalog-store";
import { db, software, softwarePackages } from "@openpick/server-core/db";
import {
  queryCatalogStats,
  queryCategoryCounts,
  queryCollectionDetail,
  queryCollections,
  queryCompareSoftware,
  queryPublishedSoftwarePage,
  queryRelatedSoftware,
  querySoftwareDetail,
  queryTagCounts,
  recordDailySoftwareClick,
} from "./catalog-queries.ts";
import { isLocalDirectRequest } from "./local-only.ts";
import { handleMcpRequest } from "./mcp.ts";

export {
  clearBaiduMirror,
  ensureTagsInDictionary,
  getDictionaryTagNames,
  recordPackageMirror,
  syncPackagesForSoftware,
  upsertPackagesList,
  verifyBearerToken,
};

const localAdminOnly = async (c: Context, next: Next) => {
  if (!isLocalDirectRequest(c.req.raw)) return c.json({ error: "接口不存在" }, 404);
  return next();
};

const adminAuth = bearerAuth({
  verifyToken: (token) => verifyBearerToken(token, process.env.ADMIN_TOKEN),
});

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
  .get("/collections", zValidator("query", langQuery), async (c) => {
    const { lang } = c.req.valid("query");
    const items = await queryCollections({ locale: lang ?? "zh" });
    return c.json({ items }, 200);
  })
  .get("/collections/:slug", zValidator("param", slugParam), zValidator("query", langQuery), async (c) => {
    const { slug } = c.req.valid("param");
    const { lang } = c.req.valid("query");
    const collection = await queryCollectionDetail(slug, lang ?? "zh");
    if (!collection) return c.json({ error: "专题合集不存在" }, 404);
    return c.json({ collection }, 200);
  })
  .get("/compare", zValidator("query", compareQuery), async (c) => {
    const { slugs, lang } = c.req.valid("query");
    const items = await queryCompareSoftware(slugs, lang ?? "zh");
    return c.json({ items }, 200);
  })
  .get("/software", zValidator("query", catalogQuery), async (c) => {
    const query = c.req.valid("query");
    const pageData = await queryPublishedSoftwarePage({
      ...query,
      locale: query.lang ?? "zh",
      limit: query.limit ?? (query.page ? undefined : 500),
    });
    return c.json(pageData, 200);
  })
  .get("/software/:slug", zValidator("param", slugParam), zValidator("query", langQuery), async (c) => {
    const { slug } = c.req.valid("param");
    const { lang } = c.req.valid("query");
    const locale = lang ?? "zh";
    const detail = await querySoftwareDetail(slug, locale);
    if (!detail) return c.json({ error: "软件不存在或已下架" }, 404);
    const related = await queryRelatedSoftware(detail.item, 6, locale);
    return c.json({ ...detail, related }, 200);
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
        await recordDailySoftwareClick(item.id);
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
  .use("/mcp", localAdminOnly, adminAuth)
  .all("/mcp", async (c) => (await handleMcpRequest(c)) ?? c.json({ error: "无效的 MCP 请求" }, 400));
