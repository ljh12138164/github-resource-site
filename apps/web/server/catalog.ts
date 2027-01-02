import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
  compareQuery,
  downloadQuery,
  langQuery,
  parseCatalogSearchParams,
  slugParam,
} from "@openpick/shared/software";
import {
  mondayIsoDateSchema,
  weeklyListQuery,
  weeklyWeekStartParam,
} from "@openpick/shared/worker";
import {
  queryTrendingBoard,
  queryWeeklyArchive,
  queryWeeklyIssue,
} from "@openpick/server-core/weekly-store";
import {
  ensureTagsInDictionary,
  getDictionaryTagNames,
  verifyBearerToken,
} from "@openpick/server-core/catalog-store";
import { db, software, softwarePackages } from "@openpick/server-core/db";
import {
  queryCatalogStats,
  queryCategoryCounts,
  queryCollectionDetail,
  queryCollections,
  queryCompareSoftware,
  queryInstallPack,
  queryInstallPackPresets,
  queryPublishedSoftwarePage,
  queryRelatedSoftware,
  querySoftwareAlternatives,
  querySoftwareDetail,
  queryTagCounts,
  recordDailySoftwareClick,
} from "./catalog-queries.ts";
import { isLocalDirectRequest } from "./local-only.ts";
import { handleMcpRequest } from "./mcp.ts";

export {
  ensureTagsInDictionary,
  getDictionaryTagNames,
  verifyBearerToken,
};

const localAdminOnly = async (c: Context, next: Next) => {
  if (!isLocalDirectRequest(c.req.raw)) return c.json({ error: "接口不存在" }, 404);
  return next();
};

const adminAuth = bearerAuth({
  verifyToken: (token) => verifyBearerToken(token, process.env.ADMIN_TOKEN),
});

const catalogQueryWire = z.object({
  q: z.union([z.string(), z.array(z.string())]).optional(),
  category: z.union([z.string(), z.array(z.string())]).optional(),
  tag: z.union([z.string(), z.array(z.string())]).optional(),
  platform: z.union([z.string(), z.array(z.string())]).optional(),
  platforms: z.union([z.string(), z.array(z.string())]).optional(),
  minStars: z.union([z.string(), z.array(z.string())]).optional(),
  license: z.union([z.string(), z.array(z.string())]).optional(),
  pushedWithin: z.union([z.string(), z.array(z.string())]).optional(),
  ui: z.union([z.string(), z.array(z.string())]).optional(),
  os: z.union([z.string(), z.array(z.string())]).optional(),
  arch: z.union([z.string(), z.array(z.string())]).optional(),
  formats: z.union([z.string(), z.array(z.string())]).optional(),
  official: z.union([z.string(), z.array(z.string())]).optional(),
  sha256: z.union([z.string(), z.array(z.string())]).optional(),
  manager: z.union([z.string(), z.array(z.string())]).optional(),
  sort: z.union([z.string(), z.array(z.string())]).optional(),
  page: z.union([z.string(), z.array(z.string())]).optional(),
  limit: z.union([z.string(), z.array(z.string())]).optional(),
  lang: z.union([z.string(), z.array(z.string())]).optional(),
});

const alternativesQuery = langQuery.extend({
  locale: langQuery.shape.lang,
  platform: z.enum(["windows", "macos", "linux", "android", "ios"]).optional(),
});

const installPackQuery = z.object({
  slugs: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .default("")
    .transform((raw) =>
      Array.from(
        new Set(
          raw
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        ),
      ).slice(0, 30),
    ),
  manager: z.enum(["winget", "scoop", "brew", "docker"]).optional().default("winget"),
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
  .get("/install-pack/presets", async (c) => {
    const presets = await queryInstallPackPresets();
    return c.json({ presets }, 200);
  })
  .get("/install-pack", zValidator("query", installPackQuery), async (c) => {
    const { slugs, manager } = c.req.valid("query");
    const data = await queryInstallPack(slugs, manager);
    return c.json(data, 200);
  })
  .get("/software", zValidator("query", catalogQueryWire, (result, c) => {
    if (!result.success) return c.json({ error: "Invalid query parameter" }, 400);
    return undefined;
  }), async (c) => {
    const rawWire = c.req.valid("query");
    const params = new URLSearchParams();
    for (const [key, val] of Object.entries(rawWire)) {
      if (Array.isArray(val)) {
        for (const item of val) params.append(key, item);
      } else if (val !== undefined) {
        params.append(key, val);
      }
    }
    const parsed = parseCatalogSearchParams(params);
    if (!parsed.ok) {
      return c.json({ error: parsed.message, field: parsed.field }, 400);
    }
    const query = parsed.value;
    const pageData = await queryPublishedSoftwarePage({
      ...query,
      locale: query.lang ?? "zh",
      limit: query.limit ?? (query.page ? undefined : 500),
    });
    return c.json(pageData, 200);
  })
  .get(
    "/trending",
    zValidator("query", langQuery, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid lang parameter", field: "lang" }, 400);
      return undefined;
    }),
    async (c) => {
      const { lang } = c.req.valid("query");
      const data = await queryTrendingBoard(lang ?? "zh");
      return c.json(data, 200, { "Cache-Control": "no-store" });
    },
  )
  .get(
    "/weekly",
    zValidator("query", weeklyListQuery, (result, c) => {
      if (!result.success) {
        const field = String(result.error.issues[0]?.path[0] ?? "query");
        return c.json({ error: `Invalid ${field} parameter`, field }, 400);
      }
      return undefined;
    }),
    async (c) => {
      const { lang, page: rawPage } = c.req.valid("query");
      const page = rawPage ? Number(rawPage) : 1;
      const data = await queryWeeklyArchive(lang ?? "zh", page, 12);
      return c.json(data, 200, { "Cache-Control": "no-store" });
    },
  )
  .get(
    "/weekly/:weekStart",
    zValidator("param", weeklyWeekStartParam, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid weekStart parameter", field: "weekStart" }, 400);
      return undefined;
    }),
    zValidator("query", langQuery, (result, c) => {
      if (!result.success) return c.json({ error: "Invalid lang parameter", field: "lang" }, 400);
      return undefined;
    }),
    async (c) => {
      const { weekStart } = c.req.valid("param");
      const { lang } = c.req.valid("query");
      if (!mondayIsoDateSchema.safeParse(weekStart).success) {
        return c.json({ error: "Invalid weekStart parameter", field: "weekStart" }, 400);
      }
      const issue = await queryWeeklyIssue(weekStart, lang ?? "zh");
      if (!issue) return c.json({ error: "Weekly issue not found" }, 404, { "Cache-Control": "no-store" });
      return c.json(issue, 200, { "Cache-Control": "no-store" });
    },
  )
  .get("/software/:slug/alternatives", zValidator("param", slugParam), zValidator("query", alternativesQuery), async (c) => {
    const { slug } = c.req.valid("param");
    const { lang, locale: localeParam, platform } = c.req.valid("query");
    const locale = localeParam ?? lang ?? "zh";
    const detail = await querySoftwareDetail(slug, locale);
    if (!detail) return c.json({ error: "软件不存在或已下架" }, 404);
    const result = await querySoftwareAlternatives(detail.item, { limit: 5, locale, platform });
    return c.json(result, 200);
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
    "/software/:slug/download/official",
    zValidator("param", slugParam),
    zValidator("query", downloadQuery),
    async (c) => {
      const { slug } = c.req.valid("param");
      const { packageId } = c.req.valid("query");
      const [item] = await db()
        .select()
        .from(software)
        .where(and(eq(software.slug, slug), eq(software.published, true)));
      if (!item) return c.json({ error: "该下载入口暂不可用" }, 404);

      let target = item.officialUrl;
      let pkgIdNum: number | null = null;

      if (packageId) {
        pkgIdNum = Number(packageId);
        const [pkg] = await db()
          .select()
          .from(softwarePackages)
          .where(and(eq(softwarePackages.id, pkgIdNum), eq(softwarePackages.softwareId, item.id)));
        if (!pkg) return c.json({ error: "指定的安装包不存在" }, 404);
        target = pkg.officialUrl;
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
