import { asc, desc, eq } from "drizzle-orm";
import { defineHandler } from "nitro";
import { db, software } from "@openpick/server-core/db";
import { queryCatalogStats, queryCategoryCounts, queryCollections } from "../catalog-queries.ts";
import { resolvePublicOrigin } from "../public-origin.ts";
import { buildCatalogUrl } from "../../src/lib/seo.ts";

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  let featured: Array<{
    slug: string;
    name: string;
    summary: string;
    platform: string;
    version: string;
    license: string;
    stars: number;
  }> = [];
  let categories: Array<{ name: string; count: number }> = [];
  let collectionItems: Array<{ slug: string; title: string; subtitle: string; itemCount: number }> = [];
  let totalCount = 0;
  let mirrorCount = 0;

  try {
    const [topRows, catRows, stats, cols] = await Promise.all([
      db()
        .select({
          slug: software.slug,
          name: software.name,
          summary: software.summary,
          platform: software.platform,
          version: software.version,
          license: software.license,
          stars: software.stars,
        })
        .from(software)
        .where(eq(software.published, true))
        .orderBy(desc(software.stars), asc(software.id))
        .limit(30),
      queryCategoryCounts(),
      queryCatalogStats(),
      queryCollections(),
    ]);
    featured = topRows;
    categories = [...catRows].sort((a, b) => b.count - a.count);
    totalCount = stats.totalCount;
    mirrorCount = stats.mirrorCount;
    collectionItems = cols.map((c) => ({
      slug: c.slug,
      title: c.title,
      subtitle: c.subtitle,
      itemCount: c.itemCount,
    }));
  } catch {
    // Fallback to static overview if DB is temporarily unavailable.
  }

  const lines = [
    "# 软架 SoftRack · 开源软件精选",
    "",
    "> 软架（SoftRack）精选 GitHub 上持续维护的高质量开源桌面与跨平台软件，提供中文 AI 概要、原版 README、多平台架构安装包直链、官方 SHA-256 校验值与迅雷/百度网盘国内高速镜像。",
    "",
    ...(totalCount > 0
      ? [
          `当前已收录 **${totalCount}** 款开源软件（其中 **${mirrorCount}** 款支持国内高速网盘镜像）。`,
          "",
        ]
      : []),
    "## 核心入口",
    "",
    `- [首页精选](${origin}/): 热门高星开源软件推荐与系统平台导航`,
    `- [全部开源软件目录](${origin}/catalog): 支持按分类、平台、标签筛选的完整软件库`,
    `- [开源平替与装机合集](${origin}/collections): 按商业软件平替与装机场景整理的精选专题`,
    `- [软件横向对比工具](${origin}/compare): 任选 2–3 款开源软件并排对比核心指标`,
    `- [完整目录纯文本（LLMs Full）](${origin}/llms-full.txt): 包含全部已收录开源软件名称、版本、平台、协议与仓库链接的完整清单`,
    `- [RSS 更新订阅](${origin}/rss.xml): 最新收录与版本更新的开源软件 RSS 2.0 订阅源`,
    `- [Atom 更新订阅](${origin}/atom.xml): 最新收录与版本更新的开源软件 Atom 1.0 订阅源`,
    `- [XML Sitemap](${origin}/sitemap.xml): 搜索引擎站点地图`,
    "",
    ...(collectionItems.length > 0
      ? [
          "## 开源平替与装机合集",
          "",
          ...collectionItems.map(
            (col) =>
              `- [${col.title}（${col.itemCount} 款）](${origin}/collections/${encodeURIComponent(col.slug)}): ${col.subtitle}`,
          ),
          "",
        ]
      : []),
    ...(categories.length > 0
      ? [
          "## 主要分类",
          "",
          ...categories.map(
              (cat) => `- [${cat.name}（${cat.count} 款）](${buildCatalogUrl(origin, { category: cat.name })})`,
          ),
          "",
        ]
      : []),
    ...(featured.length > 0
      ? [
          "## 高星代表软件（Top 30）",
          "",
          ...featured.map(
            (item) =>
              `- [${item.name} (${item.version})](${origin}/software/${encodeURIComponent(item.slug)}): ${item.summary}（${item.platform} · ${item.license} · ${item.stars.toLocaleString("en-US")} Stars）`,
          ),
          "",
        ]
      : []),
    "## 关联站点（ljhboard.cn）",
    "",
    "- [ljhboard.cn 主站](https://ljhboard.cn/)",
    "- [今日热点 · AI 与科技日报](https://news.ljhboard.cn/)",
    "- [ljh.notes 技术博客](https://blog.ljhboard.cn/)",
    "- [Token Paper](https://token.ljhboard.cn/)",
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
