import { defineHandler } from "nitro";
import { getRouterParam } from "nitro/h3";
import { slugSchema } from "@openpick/shared/software";
import {
  queryCatalogStats,
  queryCollectionDetail,
  queryCompareSoftware,
  querySoftwareDetail,
} from "../../catalog-queries.ts";
import { renderOgCardPng, type OgCardPayload } from "../../og-image.ts";
import { resolvePublicOrigin } from "../../public-origin.ts";
import { getCurrentMirrors } from "../../../src/lib/download.ts";
import { cleanLicense, formatStarCount } from "../../../src/lib/format.ts";

function formatHostLabel(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return "SoftRack";
  }
}

export default defineHandler(async (event) => {
  const rawName = (getRouterParam(event, "name") ?? "").trim();
  const baseName = rawName.endsWith(".png") ? rawName.slice(0, -4) : rawName;
  if (!baseName || baseName.length > 220) {
    return new Response("Not Found", { status: 404 });
  }

  const origin = resolvePublicOrigin(event.req, event.url);
  const hostLabel = formatHostLabel(origin);
  let payload: OgCardPayload | null = null;
  let cacheKey = baseName;

  if (baseName === "site") {
    const stats = await queryCatalogStats().catch(() => ({
      totalCount: 0,
      totalStars: 0,
      mirrorCount: 0,
      platforms: [],
    }));
    payload = {
      title: "发现真正好用的开源软件",
      subtitle: "精选持续维护的 GitHub 开源桌面与跨端应用，自动匹配系统架构，提供中文导读与国内网盘高速下载。",
      badge: "开源精选目录",
      statusText: "持续自动同步",
      statusVerified: true,
      metrics: [
        { label: "收录开源软件", value: `${stats.totalCount || "精选"} 款`, accent: "signal" },
        { label: "国内网盘加速", value: `${stats.mirrorCount || "多通道"} 款`, accent: "verified" },
        { label: "覆盖主流平台", value: "Win / Mac / Linux" },
      ],
      footerLeft: hostLabel,
      footerRight: "软架 SoftRack · 开源免费 · 纯净原包无捆绑",
    };
  } else if (baseName === "compare") {
    payload = {
      title: "开源软件横向对比工具",
      subtitle: "并排对比同类 GitHub 开源软件的 Star 热度、更新活跃度、平台支持、开源协议与安装包格式。",
      badge: "横向对比",
      statusText: "实时数据对比",
      statusVerified: true,
      metrics: [
        { label: "对比维度", value: "Star / 活跃 / 协议", accent: "signal" },
        { label: "平台覆盖", value: "Win / Mac / Linux" },
        { label: "安装包支持", value: "多平台架构明细", accent: "verified" },
      ],
      footerLeft: `${hostLabel}/compare`,
      footerRight: "软架 SoftRack · 开源软件对比",
    };
  } else if (baseName.startsWith("compare-")) {
    const pairPart = baseName.slice("compare-".length);
    const slugs = pairPart
      .split("-vs-")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => slugSchema.safeParse(s).success)
      .slice(0, 3);
    if (slugs.length >= 2) {
      const compared = await queryCompareSoftware(slugs);
      if (compared.length >= 2) {
        const names = compared.map((c) => c.item.name);
        cacheKey = `compare:${compared.map((c) => `${c.item.slug}@${c.item.updatedAt}`).join(",")}`;
        payload = {
          title: names.join(" vs "),
          subtitle: `全方位对比 ${names.join("、")} 的 GitHub Star、开源协议、多平台支持与安装包格式。`,
          badge: "软件横向对比",
          statusText: `${compared.length} 款开源对比`,
          statusVerified: true,
          metrics: compared.slice(0, 3).map((c) => ({
            label: c.item.name,
            value: c.item.stars > 0 ? `★ ${formatStarCount(c.item.stars)} · ${c.item.version}` : c.item.version,
            accent: "star" as const,
          })),
          footerLeft: `${hostLabel}/compare/${slugs.join("-vs-")}`,
          footerRight: "软架 SoftRack · 客观数据横向对比",
        };
      }
    }
  } else if (baseName.startsWith("collection-")) {
    const colSlug = baseName.slice("collection-".length);
    if (slugSchema.safeParse(colSlug).success) {
      const col = await queryCollectionDetail(colSlug);
      if (col) {
        cacheKey = `col:${col.slug}:${col.updatedAt}:${col.itemCount}`;
        payload = {
          title: col.title,
          subtitle: col.subtitle || col.description,
          badge: col.kind === "alternative" ? "商业软件平替" : "精选装机合集",
          category: col.replacesName ? `替代 ${col.replacesName}` : undefined,
          statusText: `收录 ${col.itemCount} 款开源软件`,
          statusVerified: true,
          metrics: [
            { label: "收录软件数", value: `${col.itemCount} 款`, accent: "signal" },
            {
              label: "代表项目",
              value: col.items
                .slice(0, 2)
                .map((i) => i.name)
                .join(" / ") || "持续更新",
            },
            { label: "下载体验", value: "国内网盘 + 官方源", accent: "verified" },
          ],
          footerLeft: `${hostLabel}/collections/${col.slug}`,
          footerRight: "软架 SoftRack · 开源平替与装机合集",
        };
      }
    }
  } else if (slugSchema.safeParse(baseName).success) {
    const detail = await querySoftwareDetail(baseName);
    if (detail) {
      const { item, packages } = detail;
      const mirrors = getCurrentMirrors(item);
      cacheKey = `sw:${item.slug}:${item.version}:${item.stars}:${mirrors.map((m) => m.kind).join(",")}`;
      payload = {
        title: item.name,
        subtitle: item.summary,
        badge: "开源免费",
        version: item.version,
        category: item.category,
        statusText: mirrors.length > 0 ? "国内网盘高速下载" : "GitHub 官方直链",
        statusVerified: mirrors.length > 0,
        metrics: [
          {
            label: "GitHub Stars",
            value: item.stars > 0 ? `★ ${formatStarCount(item.stars)}` : "开源项目",
            accent: "star",
          },
          { label: "适用平台", value: item.platform },
          { label: "开源协议", value: cleanLicense(item.license) },
          {
            label: mirrors.length > 0 ? "高速网盘" : "官方安装包",
            value: mirrors.length > 0 ? mirrors.map((m) => m.shortLabel).join(" / ") : `${packages.length || 1} 个版本`,
            accent: mirrors.length > 0 ? "verified" : "signal",
          },
        ],
        footerLeft: `${hostLabel}/software/${item.slug}`,
        footerRight: "软架 SoftRack · 中文导读与原版校验",
      };
    }
  }

  if (!payload) {
    return new Response("Not Found", { status: 404 });
  }

  try {
    const png = await renderOgCardPng(cacheKey, payload);
    return new Response(Buffer.from(png), {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("OG render failed:", error instanceof Error ? error.message : String(error));
    return new Response("OG Image Generation Error", { status: 500 });
  }
});
