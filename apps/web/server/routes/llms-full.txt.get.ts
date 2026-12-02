import { asc, desc, eq } from "drizzle-orm";
import { defineHandler } from "nitro";
import { db, software } from "@openpick/server-core/db";
import { resolvePublicOrigin } from "../public-origin.ts";

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  let rows: Array<{
    slug: string;
    name: string;
    summary: string;
    category: string;
    tags: string[];
    platform: string;
    version: string;
    license: string;
    stars: number;
    repositoryUrl: string;
  }> = [];

  try {
    rows = await db()
      .select({
        slug: software.slug,
        name: software.name,
        summary: software.summary,
        category: software.category,
        tags: software.tags,
        platform: software.platform,
        version: software.version,
        license: software.license,
        stars: software.stars,
        repositoryUrl: software.repositoryUrl,
      })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(desc(software.stars), asc(software.id));
  } catch {
    // Fallback to header-only llms-full.txt if DB is unavailable.
  }

  const lines = [
    "# 软架 SoftRack · 开源软件精选（完整目录）",
    "",
    `> 软架（SoftRack）收录 GitHub 上持续维护的高质量开源桌面与跨平台软件全量索引（共 ${rows.length} 款），简洁导览见 ${origin}/llms.txt。`,
    "",
    "## 全部已收录开源软件",
    "",
    ...rows.map((item) => {
      const tagsStr = item.tags?.length ? ` [${item.tags.join(" / ")}]` : "";
      return `- [${item.name} (${item.version})](${origin}/software/${encodeURIComponent(item.slug)}): ${item.summary}（分类：${item.category} · 系统：${item.platform} · 协议：${item.license} · Stars：${item.stars}${tagsStr} · GitHub：${item.repositoryUrl}）`;
    }),
    "",
  ];

  return new Response(lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=1800, stale-while-revalidate=86400",
    },
  });
});
