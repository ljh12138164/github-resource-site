import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPTransport } from "@hono/mcp";
import { and, asc, desc, eq, getTableColumns, ilike, or, sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import { collectionInput, slugSchema, softwareInput, type MirrorProvider } from "@openpick/shared/software";
import { mirrorUrlColumns } from "@openpick/server-core/catalog-store";
import { collections, db, software } from "@openpick/server-core/db";
import { invalidateCatalogMetaCache } from "./catalog-queries.ts";

const bindBaiduInput = z.strictObject({
  slug: slugSchema,
  baiduUrl: softwareInput.shape.baiduUrl,
  sha256: softwareInput.shape.sha256.optional(),
  published: z.boolean().optional(),
});

const getSoftwareInput = z.strictObject({
  slug: slugSchema,
});

const listSoftwareInput = z.strictObject({
  q: z.string().trim().max(100).optional(),
  publishedOnly: z.boolean().optional(),
});

function jsonResult(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function toolError(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

export function createCatalogMcpServer() {
  const server = new McpServer({
    name: "github-resource-site",
    version: "1.0.0",
  });

  server.registerTool(
    "list_software",
    {
      title: "列出软件条目",
      description: "按关键词或发布状态列出软件目录中的记录，便于检索已有 slug、版本和网盘绑定情况。",
      inputSchema: listSoftwareInput,
    },
    async ({ q, publishedOnly }) => {
      const conditions = [];
      if (publishedOnly) conditions.push(eq(software.published, true));
      if (q) {
        const pattern = `%${q.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
        conditions.push(
          or(
            ilike(software.name, pattern),
            ilike(software.slug, pattern),
            ilike(software.summary, pattern),
            ilike(software.category, pattern),
          )!,
        );
      }
      const items = await db()
        .select()
        .from(software)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(software.updatedAt), asc(software.id))
        .limit(200);
      return jsonResult({ items });
    },
  );

  server.registerTool(
    "get_software",
    {
      title: "获取软件详情",
      description: "根据 slug 读取单条软件详情记录（含草稿与未公开条目）。",
      inputSchema: getSoftwareInput,
    },
    async ({ slug }) => {
      const [item] = await db().select().from(software).where(eq(software.slug, slug));
      if (!item) return toolError(`未找到 slug 为 "${slug}" 的软件记录。`);
      return jsonResult({ item });
    },
  );

  server.registerTool(
    "upsert_software",
    {
      title: "新增或更新软件详情页",
      description: "按 slug 新增或完整更新一条开源软件记录（含官方来源、百度网盘链接、SHA-256 校验值与发布状态）。",
      inputSchema: softwareInput,
    },
    async (args) => {
      const mirrorKeys = ["baidu", "xunlei"] as const satisfies readonly MirrorProvider[];
      const versions = mirrorKeys.map((key) => {
        const column = mirrorUrlColumns[key];
        const nextUrl = args[`${key}Url`];
        return sql`${key}::text, CASE
          WHEN ${nextUrl}::text = '' THEN NULL
          WHEN ${column} = ${nextUrl} THEN coalesce(${software.mirrorVersions}->>${key}::text, ${software.version})
          ELSE ${args.version} END`;
      });
      const folders = mirrorKeys.map((key) => sql`${key}::text, CASE
        WHEN ${mirrorUrlColumns[key]} = ${args[`${key}Url`]} AND ${mirrorUrlColumns[key]} <> ''
        THEN ${software.mirrorFolders}->>${key}::text END`);
      const [row] = await db()
        .insert(software)
        .values(args)
        .onConflictDoUpdate({
          target: software.slug,
          set: {
            ...args,
            mirrorVersions: sql`jsonb_strip_nulls(jsonb_build_object(${sql.join(versions, sql`, `)}))`,
            mirrorFolders: sql`jsonb_strip_nulls(jsonb_build_object(${sql.join(folders, sql`, `)}))`,
            baiduRejectedVersion: sql`CASE WHEN ${software.baiduUrl} = ${args.baiduUrl} THEN ${software.baiduRejectedVersion} END`,
            updatedAt: sql`now()`,
          },
        })
        .returning({
          ...getTableColumns(software),
          created: sql<boolean>`(xmax = 0)`,
        });
      const { created, ...item } = row!;
      invalidateCatalogMetaCache();
      return jsonResult({ action: created ? "created" : "updated", item });
    },
  );

  server.registerTool(
    "bind_baidu_link",
    {
      title: "绑定百度网盘镜像链接",
      description: "根据 slug 快速更新软件的百度网盘备用链接与可选 SHA-256 校验值、发布状态，无需重传整条记录。",
      inputSchema: bindBaiduInput,
    },
    async ({ slug, baiduUrl, sha256, published }) => {
      const [item] = await db()
        .update(software)
        .set({
          baiduUrl,
          mirrorVersions: sql`CASE
            WHEN ${software.baiduUrl} = ${baiduUrl} THEN ${software.mirrorVersions}
            WHEN ${baiduUrl}::text = '' THEN ${software.mirrorVersions} - 'baidu'
            ELSE ${software.mirrorVersions} || jsonb_build_object('baidu', ${software.version}) END`,
          mirrorFolders: sql`CASE WHEN ${software.baiduUrl} = ${baiduUrl}
            THEN ${software.mirrorFolders} ELSE ${software.mirrorFolders} - 'baidu' END`,
          baiduRejectedVersion: sql`CASE WHEN ${software.baiduUrl} = ${baiduUrl} THEN ${software.baiduRejectedVersion} END`,
          ...(sha256 !== undefined ? { sha256 } : {}),
          ...(published !== undefined ? { published } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(software.slug, slug))
        .returning();
      if (!item) return toolError(`未找到 slug 为 "${slug}" 的软件记录，请先使用 upsert_software 创建。`);
      invalidateCatalogMetaCache();
      return jsonResult({ item });
    },
  );

  server.registerTool(
    "list_collections",
    {
      title: "列出专题合集与开源平替",
      description: "列出所有专题合集与商业软件开源平替配置（含未发布条目）。",
      inputSchema: z.strictObject({}),
    },
    async () => {
      const items = await db()
        .select()
        .from(collections)
        .orderBy(asc(collections.sortOrder), asc(collections.id));
      return jsonResult({ items });
    },
  );

  server.registerTool(
    "upsert_collection",
    {
      title: "新增或更新专题合集 / 开源平替",
      description: "按 slug 新增或更新一个场景合集或商业软件开源平替专题。",
      inputSchema: collectionInput,
    },
    async (args) => {
      const [row] = await db()
        .insert(collections)
        .values(args)
        .onConflictDoUpdate({
          target: collections.slug,
          set: {
            ...args,
            updatedAt: sql`now()`,
          },
        })
        .returning({
          ...getTableColumns(collections),
          created: sql<boolean>`(xmax = 0)`,
        });
      const { created, ...item } = row!;
      invalidateCatalogMetaCache();
      return jsonResult({ action: created ? "created" : "updated", item });
    },
  );

  return server;
}

export async function handleMcpRequest(c: Context) {
  const server = createCatalogMcpServer();
  const transport = new StreamableHTTPTransport({ enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(c);
}
