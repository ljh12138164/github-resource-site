import { asc, desc, eq } from "drizzle-orm";
import { defineHandler } from "nitro";
import {
  getFeedHref,
  isChineseLocale,
  localizePathname,
  resolveLocale,
  type SupportedLocale,
} from "@openpick/shared/i18n";
import { getCategoryLabel } from "@openpick/shared/software";
import { formatLicenseText, formatPlatformText, getTagLabel } from "@openpick/shared/taxonomy-i18n";
import { db, software } from "@openpick/server-core/db";
import { localizedSummaryProjection, resolveLocalizedSummary } from "../catalog-queries.ts";
import { resolvePublicOrigin } from "../public-origin.ts";

const LLMS_FULL_META: Record<
  SupportedLocale,
  { title: string; heading: string; desc: (count: number, llmsHref: string) => string; cat: string; plat: string; lic: string }
> = {
  zh: {
    title: "# 软架 SoftRack · 开源软件精选（完整目录）",
    heading: "## 全部已收录开源软件",
    desc: (n, h) => `> 软架（SoftRack）收录 GitHub 上持续维护的高质量开源桌面与跨平台软件全量索引（共 ${n} 款），简洁导览见 ${h}。`,
    cat: "分类",
    plat: "系统",
    lic: "协议",
  },
  en: {
    title: "# SoftRack · Open-Source Software Directory (Full Index)",
    heading: "## All Published Open-Source Software",
    desc: (n, h) => `> Complete machine-readable catalog of ${n} curated open-source projects on SoftRack. Summary guide at ${h}.`,
    cat: "Category",
    plat: "Platform",
    lic: "License",
  },
  ja: {
    title: "# SoftRack · オープンソースソフトウェア厳選（完全索引）",
    heading: "## 掲載中すべてのオープンソースソフトウェア",
    desc: (n, h) => `> SoftRack に掲載されている全 ${n} 件のオープンソースプロジェクト一覧。概要ガイドは ${h} を参照してください。`,
    cat: "カテゴリ",
    plat: "対応OS",
    lic: "ライセンス",
  },
  ko: {
    title: "# SoftRack · 오픈소스 소프트웨어 디렉토리 (전체 인덱스)",
    heading: "## 등록된 모든 오픈소스 소프트웨어",
    desc: (n, h) => `> SoftRack에 등록된 ${n}개 오픈소스 프로젝트의 전체 목록입니다. 요약 안내는 ${h}에서 확인하세요.`,
    cat: "카테고리",
    plat: "플랫폼",
    lic: "라이선스",
  },
  es: {
    title: "# SoftRack · Directorio Open Source (Índice Completo)",
    heading: "## Todo el Software Open Source Publicado",
    desc: (n, h) => `> Índice completo de los ${n} proyectos de código abierto publicados en SoftRack. Guía resumida en ${h}.`,
    cat: "Categoría",
    plat: "Plataforma",
    lic: "Licencia",
  },
  de: {
    title: "# SoftRack · Open-Source-Verzeichnis (Vollständiger Index)",
    heading: "## Alle veröffentlichten Open-Source-Programme",
    desc: (n, h) => `> Vollständiger maschinenlesbarer Katalog aller ${n} kuratierten Open-Source-Projekte auf SoftRack. Übersicht unter ${h}.`,
    cat: "Kategorie",
    plat: "Plattform",
    lic: "Lizenz",
  },
};

export default defineHandler(async (event) => {
  const origin = resolvePublicOrigin(event.req, event.url);
  const locale = resolveLocale(event.url.searchParams.get("lang"));
  const isZh = isChineseLocale(locale);
  const meta = LLMS_FULL_META[locale] ?? LLMS_FULL_META.en;

  let rows: Array<{
    slug: string;
    name: string;
    displayName: string;
    summary: string;
    description: string;
    category: string;
    tags: string[];
    platform: string;
    version: string;
    license: string;
    stars: number;
    repositoryUrl: string;
    localizedSummary: string | null;
    enSummary: string | null;
  }> = [];

  try {
    rows = await db()
      .select({
        slug: software.slug,
        name: software.name,
        displayName: software.displayName,
        summary: software.summary,
        description: software.description,
        category: software.category,
        tags: software.tags,
        platform: software.platform,
        version: software.version,
        license: software.license,
        stars: software.stars,
        repositoryUrl: software.repositoryUrl,
        ...localizedSummaryProjection(locale),
      })
      .from(software)
      .where(eq(software.published, true))
      .orderBy(desc(software.stars), asc(software.id));
  } catch {
    return new Response("Service temporarily unavailable", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "60",
      },
    });
  }

  const llmsUrl = `${origin}${getFeedHref("llms", locale)}`;
  const lines = [
    meta.title,
    "",
    "Markdown: /md" + localizePathname("/software/{slug}", locale) + ".md · Accept: text/markdown",
    "Markdown: " + ["/collections", "/collections/{slug}", "/compare", "/compare/{a}-vs-{b}", "/compare/{a}-vs-{b}-vs-{c}", "/weekly/{weekStart}"]
      .map((path) => "/md" + localizePathname(path, locale) + ".md").join(" · "),
    "",
    meta.desc(rows.length, llmsUrl),
    "",
    meta.heading,
    "",
    ...rows.map((item) => {
      const appName = item.displayName?.trim() || item.name;
      const resolvedSummary = resolveLocalizedSummary(
        {
          summary: item.summary,
          description: item.description,
          category: item.category,
          platform: item.platform,
          localizedSummary: item.localizedSummary,
          enSummary: item.enSummary,
        },
        locale,
      );
      const tags = (item.tags ?? []).map((t) => (isZh ? t : getTagLabel(t, locale)));
      const tagsStr = tags.length ? ` [${tags.join(" / ")}]` : "";
      return `- [${appName} (${item.version})](${origin}${localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale)}): ${resolvedSummary} (${meta.cat}: ${getCategoryLabel(item.category, locale)} · ${meta.plat}: ${formatPlatformText(item.platform, locale)} · ${meta.lic}: ${formatLicenseText(item.license, locale)} · Stars: ${item.stars}${tagsStr} · GitHub: ${item.repositoryUrl})`;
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
