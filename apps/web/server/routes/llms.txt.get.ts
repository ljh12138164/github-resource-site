import { asc, eq } from "drizzle-orm";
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
        repositoryUrl: software.repositoryUrl,
      })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(asc(software.id));
  } catch {
    // Fallback to header-only llms.txt if DB is unavailable.
  }

  const lines = [
    "# OpenPick · 开源软件精选",
    "",
    "> 精选 GitHub 上持续维护的高质量开源桌面与跨平台软件，提供中文 AI 概要、原版 README、多平台架构安装包直链、官方 SHA-256 校验值与国内网盘备用镜像。",
    "",
    "## 收录软件目录",
    "",
    ...rows.map((item) => {
      const tagsStr = item.tags?.length ? ` [${item.tags.join(" / ")}]` : "";
      return `- [${item.name} (${item.version})](${origin}/software/${encodeURIComponent(item.slug)}): ${item.summary}（系统：${item.platform} · 协议：${item.license}${tagsStr} · GitHub：${item.repositoryUrl}）`;
    }),
    "",
  ];

  return new Response(lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=1800",
    },
  });
});
