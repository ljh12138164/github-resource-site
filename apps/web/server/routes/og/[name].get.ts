import { defineHandler } from "nitro";
import { getRouterParam } from "nitro/h3";
import { isChineseLocale, localizePathname, resolveLocale, type SupportedLocale } from "@openpick/shared/i18n";
import { getCategoryLabel, slugSchema } from "@openpick/shared/software";
import { formatLicenseText, formatPlatformText } from "@openpick/shared/taxonomy-i18n";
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

interface OgCopy {
  siteTitle: string;
  siteSub: string;
  siteBadge: string;
  siteStatus: string;
  siteProjects: string;
  siteReleaseLabel: string;
  siteReleaseVal: string;
  sitePlatforms: string;
  siteFooter: string;
  cmpTitle: string;
  cmpSub: string;
  cmpBadge: string;
  cmpStatus: string;
  cmpDim: string;
  cmpDimVal: string;
  cmpInst: string;
  cmpInstVal: string;
  cmpFooter: string;
  cmpPairSub: (names: string) => string;
  cmpPairBadge: string;
  cmpPairStatus: (n: number) => string;
  cmpPairFooter: string;
  colAltBadge: string;
  colStackBadge: string;
  colAltOf: (name: string) => string;
  colStatus: (n: number) => string;
  colAppsLabel: string;
  colAppsVal: (n: number) => string;
  colFeaturedLabel: string;
  colDistLabel: string;
  colDistVal: string;
  colFooter: string;
  swBadge: string;
  swOfficialStatus: string;
  swPlatforms: string;
  swLicense: string;
  swAssets: string;
  swAssetCount: (n: number) => string;
  swFooter: string;
  openSource: string;
  activeUpdate: string;
}

const OG_COPY: Record<SupportedLocale, OgCopy> = {
  zh: {
    siteTitle: "发现真正好用的开源软件",
    siteSub: "精选持续维护的 GitHub 开源桌面与跨端应用，自动匹配系统架构，提供中文导读与国内网盘高速下载。",
    siteBadge: "开源精选目录",
    siteStatus: "持续自动同步",
    siteProjects: "收录开源软件",
    siteReleaseLabel: "国内网盘加速",
    siteReleaseVal: "网盘 + 官方",
    sitePlatforms: "覆盖主流平台",
    siteFooter: "软架 SoftRack · 开源免费 · 纯净原包无捆绑",
    cmpTitle: "开源软件横向对比工具",
    cmpSub: "并排对比同类 GitHub 开源软件的 Star 热度、更新活跃度、平台支持、开源协议与安装包格式。",
    cmpBadge: "横向对比",
    cmpStatus: "实时数据对比",
    cmpDim: "对比维度",
    cmpDimVal: "Star / 活跃 / 协议",
    cmpInst: "安装包支持",
    cmpInstVal: "多平台架构明细",
    cmpFooter: "软架 SoftRack · 开源软件对比",
    cmpPairSub: (names) => `全方位对比 ${names} 的 GitHub Star、开源协议、多平台支持与安装包格式。`,
    cmpPairBadge: "软件横向对比",
    cmpPairStatus: (n) => `${n} 款开源对比`,
    cmpPairFooter: "软架 SoftRack · 客观数据横向对比",
    colAltBadge: "商业软件平替",
    colStackBadge: "精选装机合集",
    colAltOf: (name) => `替代 ${name}`,
    colStatus: (n) => `收录 ${n} 款开源软件`,
    colAppsLabel: "收录软件数",
    colAppsVal: (n) => `${n} 款`,
    colFeaturedLabel: "代表项目",
    colDistLabel: "下载体验",
    colDistVal: "国内网盘 + 官方源",
    colFooter: "软架 SoftRack · 开源平替与装机合集",
    swBadge: "开源免费",
    swOfficialStatus: "GitHub 官方直链",
    swPlatforms: "适用平台",
    swLicense: "开源协议",
    swAssets: "官方安装包",
    swAssetCount: (n) => `${n} 个版本`,
    swFooter: "软架 SoftRack · 中文导读与原版校验",
    openSource: "开源项目",
    activeUpdate: "持续更新",
  },
  en: {
    siteTitle: "Discover Reliable Open-Source Software",
    siteSub: "Curated GitHub desktop and cross-platform apps with AI capability briefs, CPU architecture specs, and direct official releases.",
    siteBadge: "OPEN-SOURCE DIRECTORY",
    siteStatus: "SYNCED DAILY",
    siteProjects: "Indexed Projects",
    siteReleaseLabel: "Release Coverage",
    siteReleaseVal: "Official GitHub",
    sitePlatforms: "Platforms",
    siteFooter: "SoftRack · Free & Open Source",
    cmpTitle: "Side-by-Side Software Comparison",
    cmpSub: "Compare open-source GitHub tools across stars, release activity, supported platforms, licenses, and installer formats.",
    cmpBadge: "COMPARE MATRIX",
    cmpStatus: "LIVE TELEMETRY",
    cmpDim: "Dimensions",
    cmpDimVal: "Stars / Cadence / License",
    cmpInst: "Installers",
    cmpInstVal: "Multi-Arch Matrix",
    cmpFooter: "SoftRack · Open-Source Comparison",
    cmpPairSub: (names) => `Compare ${names} side by side across GitHub stars, licenses, supported OSes, and installer formats.`,
    cmpPairBadge: "SIDE-BY-SIDE COMPARE",
    cmpPairStatus: (n) => `${n} PROJECTS`,
    cmpPairFooter: "SoftRack · Objective Comparison",
    colAltBadge: "OPEN-SOURCE ALTERNATIVES",
    colStackBadge: "CURATED STACK",
    colAltOf: (name) => `Alternative to ${name}`,
    colStatus: (n) => `${n} CURATED APPS`,
    colAppsLabel: "Included Apps",
    colAppsVal: (n) => `${n} Picks`,
    colFeaturedLabel: "Featured",
    colDistLabel: "Distribution",
    colDistVal: "Official Releases",
    colFooter: "SoftRack · Curated Open-Source Stacks",
    swBadge: "OPEN SOURCE",
    swOfficialStatus: "OFFICIAL RELEASE",
    swPlatforms: "Platforms",
    swLicense: "License",
    swAssets: "Release Assets",
    swAssetCount: (n) => `${n} ${n === 1 ? "build" : "builds"}`,
    swFooter: "SoftRack · AI Briefs & Verified Releases",
    openSource: "Open Source",
    activeUpdate: "Actively Updated",
  },
  ja: {
    siteTitle: "信頼できるオープンソースを発見",
    siteSub: "GitHub で継続保守されているオープンソースアプリを、AI機能解説・対応OS別配布リンク・チェックサム付きで掲載。",
    siteBadge: "OPEN-SOURCE DIRECTORY",
    siteStatus: "DAILY SYNC",
    siteProjects: "掲載アプリ数",
    siteReleaseLabel: "配布ソース",
    siteReleaseVal: "GitHub 公式直リンク",
    sitePlatforms: "対応OS",
    siteFooter: "SoftRack · オープンソース厳選ディレクトリ",
    cmpTitle: "オープンソースソフトウェア並列比較",
    cmpSub: "GitHub Star数、更新頻度、対応OS、ライセンス、配布形式を並べて客観的に比較できます。",
    cmpBadge: "COMPARE MATRIX",
    cmpStatus: "LIVE DATA",
    cmpDim: "比較軸",
    cmpDimVal: "Stars / 更新 / ライセンス",
    cmpInst: "配布形式",
    cmpInstVal: "マルチアーキテクチャ",
    cmpFooter: "SoftRack · 比較マトリクス",
    cmpPairSub: (names) => `${names} の GitHub Star、ライセンス、対応OS、インストーラー形式を比較します。`,
    cmpPairBadge: "COMPARE",
    cmpPairStatus: (n) => `${n} 件を比較`,
    cmpPairFooter: "SoftRack · オープンソース比較",
    colAltBadge: "OSS 代替リスト",
    colStackBadge: "厳選コレクション",
    colAltOf: (name) => `${name} の代替`,
    colStatus: (n) => `厳選 ${n} 本`,
    colAppsLabel: "収録数",
    colAppsVal: (n) => `${n} 本`,
    colFeaturedLabel: "代表ソフト",
    colDistLabel: "配布元",
    colDistVal: "公式リリース",
    colFooter: "SoftRack · オープンソース特集",
    swBadge: "OPEN SOURCE",
    swOfficialStatus: "OFFICIAL RELEASE",
    swPlatforms: "対応OS",
    swLicense: "ライセンス",
    swAssets: "配布ファイル",
    swAssetCount: (n) => `${n} ビルド`,
    swFooter: "SoftRack · AI概要 & 公式リリース確認",
    openSource: "Open Source",
    activeUpdate: "定期更新",
  },
  ko: {
    siteTitle: "검증된 오픈소스 소프트웨어 탐색",
    siteSub: "GitHub에서 활발히 관리되는 데스크톱·크로스 플랫폼 오픈소스 앱의 AI 요약과 공식 릴리스를 제공합니다.",
    siteBadge: "OPEN-SOURCE DIRECTORY",
    siteStatus: "DAILY SYNC",
    siteProjects: "등록된 앱",
    siteReleaseLabel: "배포 소스",
    siteReleaseVal: "공식 GitHub",
    sitePlatforms: "지원 플랫폼",
    siteFooter: "SoftRack · 오픈소스 큐레이션",
    cmpTitle: "오픈소스 소프트웨어 나란히 비교",
    cmpSub: "GitHub Star, 업데이트 주기, 지원 OS, 라이선스 및 설치 패키지를 한눈에 비교해 보세요.",
    cmpBadge: "COMPARE MATRIX",
    cmpStatus: "LIVE DATA",
    cmpDim: "비교 항목",
    cmpDimVal: "Stars / 활성도 / 라이선스",
    cmpInst: "설치 파일",
    cmpInstVal: "멀티 아키텍처",
    cmpFooter: "SoftRack · 소프트웨어 비교",
    cmpPairSub: (names) => `${names}의 GitHub Star, 라이선스, 지원 OS 및 설치 패키지 구성을 비교합니다.`,
    cmpPairBadge: "SIDE-BY-SIDE COMPARE",
    cmpPairStatus: (n) => `${n}개 비교`,
    cmpPairFooter: "SoftRack · 객관적 비교",
    colAltBadge: "오픈소스 대안",
    colStackBadge: "추천 컬렉션",
    colAltOf: (name) => `${name} 대체`,
    colStatus: (n) => `선별 ${n}개`,
    colAppsLabel: "수록 수",
    colAppsVal: (n) => `${n}개`,
    colFeaturedLabel: "대표 앱",
    colDistLabel: "배포 방식",
    colDistVal: "공식 릴리스",
    colFooter: "SoftRack · 오픈소스 컬렉션",
    swBadge: "OPEN SOURCE",
    swOfficialStatus: "OFFICIAL RELEASE",
    swPlatforms: "플랫폼",
    swLicense: "라이선스",
    swAssets: "공식 빌드",
    swAssetCount: (n) => `${n}개 빌드`,
    swFooter: "SoftRack · AI 요약 및 공식 배포",
    openSource: "Open Source",
    activeUpdate: "꾸준히 업데이트됨",
  },
  es: {
    siteTitle: "Descubre Software Open Source Fiable",
    siteSub: "Aplicaciones de escritorio y multiplataforma activas en GitHub con resúmenes IA, arquitectura compatible y enlaces oficiales.",
    siteBadge: "DIRECTORIO OPEN SOURCE",
    siteStatus: "ACTUALIZADO DIARIO",
    siteProjects: "Proyectos",
    siteReleaseLabel: "Distribución",
    siteReleaseVal: "GitHub Oficial",
    sitePlatforms: "Plataformas",
    siteFooter: "SoftRack · Software Libre y Abierto",
    cmpTitle: "Comparativa Técnica de Software",
    cmpSub: "Compara estrellas de GitHub, actividad, plataformas compatibles, licencias e instaladores.",
    cmpBadge: "MATRIZ COMPARATIVA",
    cmpStatus: "DATOS EN VIVO",
    cmpDim: "Métricas",
    cmpDimVal: "Stars / Cadencia / Licencia",
    cmpInst: "Instaladores",
    cmpInstVal: "Multi-Arquitectura",
    cmpFooter: "SoftRack · Comparativa Abierta",
    cmpPairSub: (names) => `Compara ${names} en estrellas de GitHub, licencia, sistemas e instaladores.`,
    cmpPairBadge: "COMPARATIVA",
    cmpPairStatus: (n) => `${n} PROYECTOS`,
    cmpPairFooter: "SoftRack · Comparativa Objetiva",
    colAltBadge: "ALTERNATIVAS ABIERTAS",
    colStackBadge: "SELECCIÓN CURADA",
    colAltOf: (name) => `Alternativa a ${name}`,
    colStatus: (n) => `${n} APPS CURADAS`,
    colAppsLabel: "Incluidas",
    colAppsVal: (n) => `${n} Apps`,
    colFeaturedLabel: "Destacadas",
    colDistLabel: "Origen",
    colDistVal: "Releases Oficiales",
    colFooter: "SoftRack · Colecciones Open Source",
    swBadge: "OPEN SOURCE",
    swOfficialStatus: "LANZAMIENTO OFICIAL",
    swPlatforms: "Plataformas",
    swLicense: "Licencia",
    swAssets: "Instaladores",
    swAssetCount: (n) => `${n} ${n === 1 ? "archivo" : "archivos"}`,
    swFooter: "SoftRack · Resúmenes IA y Releases Oficiales",
    openSource: "Open Source",
    activeUpdate: "Actualizado",
  },
  de: {
    siteTitle: "Verlässliche Open-Source-Software",
    siteSub: "Kuratierte GitHub-Desktop- und Cross-Platform-Apps mit KI-Kurzbeschreibungen, Architekturinfos und offiziellen Releases.",
    siteBadge: "OPEN-SOURCE-VERZEICHNIS",
    siteStatus: "TÄGLICH AKTUELL",
    siteProjects: "Einträge",
    siteReleaseLabel: "Bezugsquelle",
    siteReleaseVal: "Offizielles GitHub",
    sitePlatforms: "Plattformen",
    siteFooter: "SoftRack · Frei & Open Source",
    cmpTitle: "Open-Source-Direktvergleich",
    cmpSub: "Vergleiche GitHub-Stars, Release-Aktivität, unterstützte Systeme, Lizenzen und Paketformate.",
    cmpBadge: "VERGLEICHSMATRIX",
    cmpStatus: "LIVE-DATEN",
    cmpDim: "Kriterien",
    cmpDimVal: "Stars / Aktivität / Lizenz",
    cmpInst: "Pakete",
    cmpInstVal: "Multi-Architektur",
    cmpFooter: "SoftRack · Software-Vergleich",
    cmpPairSub: (names) => `Vergleiche ${names} bei GitHub-Stars, Lizenz, Systemen und Paketformaten.`,
    cmpPairBadge: "DIREKTVERGLEICH",
    cmpPairStatus: (n) => `${n} PROJEKTE`,
    cmpPairFooter: "SoftRack · Objektiver Vergleich",
    colAltBadge: "OPEN-SOURCE-ALTERNATIVEN",
    colStackBadge: "KURATIERTE SAMMLUNG",
    colAltOf: (name) => `Alternative zu ${name}`,
    colStatus: (n) => `${n} KURATIERTE APPS`,
    colAppsLabel: "Enthalten",
    colAppsVal: (n) => `${n} Apps`,
    colFeaturedLabel: "Auswahl",
    colDistLabel: "Download",
    colDistVal: "Offizielle Releases",
    colFooter: "SoftRack · Kuratierte Sammlungen",
    swBadge: "OPEN SOURCE",
    swOfficialStatus: "OFFIZIELLES RELEASE",
    swPlatforms: "Plattformen",
    swLicense: "Lizenz",
    swAssets: "Release-Pakete",
    swAssetCount: (n) => `${n} ${n === 1 ? "Paket" : "Pakete"}`,
    swFooter: "SoftRack · KI-Kurzinfo & Verifizierte Releases",
    openSource: "Open Source",
    activeUpdate: "Aktiv gepflegt",
  },
};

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

  const locale = resolveLocale(event.url.searchParams.get("lang"));
  const isZh = isChineseLocale(locale);
  const copy = OG_COPY[locale] ?? OG_COPY.en;
  const origin = resolvePublicOrigin(event.req, event.url);
  const hostLabel = formatHostLabel(origin);
  let payload: OgCardPayload | null = null;
  let cacheKey = `${locale}:${baseName}`;

  if (baseName === "site") {
    const stats = await queryCatalogStats().catch(() => ({
      totalCount: 0,
      totalStars: 0,
      mirrorCount: 0,
      platforms: [],
    }));
    payload = {
      locale,
      title: copy.siteTitle,
      subtitle: copy.siteSub,
      badge: copy.siteBadge,
      statusText: copy.siteStatus,
      statusVerified: true,
      metrics: [
        {
          label: copy.siteProjects,
          value: isZh ? `${stats.totalCount || "精选"} 款` : `${stats.totalCount || "Curated"}`,
          accent: "signal",
        },
        {
          label: copy.siteReleaseLabel,
          value: isZh ? `${stats.mirrorCount || "多通道"} 款` : copy.siteReleaseVal,
          accent: "verified",
        },
        { label: copy.sitePlatforms, value: "Win / Mac / Linux" },
      ],
      footerLeft: hostLabel,
      footerRight: copy.siteFooter,
    };
  } else if (baseName === "compare") {
    payload = {
      locale,
      title: copy.cmpTitle,
      subtitle: copy.cmpSub,
      badge: copy.cmpBadge,
      statusText: copy.cmpStatus,
      statusVerified: true,
      metrics: [
        { label: copy.cmpDim, value: copy.cmpDimVal, accent: "signal" },
        { label: copy.sitePlatforms, value: "Win / Mac / Linux" },
        { label: copy.cmpInst, value: copy.cmpInstVal, accent: "verified" },
      ],
      footerLeft: `${hostLabel}${localizePathname("/compare", locale)}`,
      footerRight: copy.cmpFooter,
    };
  } else if (baseName.startsWith("compare-")) {
    const pairPart = baseName.slice("compare-".length);
    const slugs = pairPart
      .split("-vs-")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => slugSchema.safeParse(s).success)
      .slice(0, 3);
    if (slugs.length >= 2) {
      const compared = await queryCompareSoftware(slugs, locale);
      if (compared.length >= 2) {
        const names = compared.map((c) => c.item.displayName?.trim() || c.item.name);
        cacheKey = `${locale}:compare:${compared.map((c) => `${c.item.slug}@${c.item.updatedAt}`).join(",")}`;
        payload = {
          locale,
          title: names.join(" vs "),
          subtitle: copy.cmpPairSub(names.join(isZh ? "、" : " vs ")),
          badge: copy.cmpPairBadge,
          statusText: copy.cmpPairStatus(compared.length),
          statusVerified: true,
          metrics: compared.slice(0, 3).map((c) => ({
            label: c.item.displayName?.trim() || c.item.name,
            value: c.item.stars > 0 ? `★ ${formatStarCount(c.item.stars)} · ${c.item.version}` : c.item.version,
            accent: "star" as const,
          })),
          footerLeft: `${hostLabel}${localizePathname(`/compare/${slugs.join("-vs-")}`, locale)}`,
          footerRight: copy.cmpPairFooter,
        };
      }
    }
  } else if (baseName.startsWith("collection-")) {
    const colSlug = baseName.slice("collection-".length);
    if (slugSchema.safeParse(colSlug).success) {
      const col = await queryCollectionDetail(colSlug, locale);
      if (col) {
        cacheKey = `${locale}:col:${col.slug}:${col.updatedAt}:${col.itemCount}`;
        payload = {
          locale,
          title: col.title,
          subtitle: col.subtitle || col.description,
          badge: col.kind === "alternative" ? copy.colAltBadge : copy.colStackBadge,
          category: col.replacesName ? copy.colAltOf(col.replacesName) : undefined,
          statusText: copy.colStatus(col.itemCount),
          statusVerified: true,
          metrics: [
            { label: copy.colAppsLabel, value: copy.colAppsVal(col.itemCount), accent: "signal" },
            {
              label: copy.colFeaturedLabel,
              value:
                col.items
                  .slice(0, 2)
                  .map((i) => i.displayName?.trim() || i.name)
                  .join(" / ") || copy.activeUpdate,
            },
            { label: copy.colDistLabel, value: copy.colDistVal, accent: "verified" },
          ],
          footerLeft: `${hostLabel}${localizePathname(`/collections/${col.slug}`, locale)}`,
          footerRight: copy.colFooter,
        };
      }
    }
  } else if (slugSchema.safeParse(baseName).success) {
    const detail = await querySoftwareDetail(baseName, locale);
    if (detail) {
      const { item, packages } = detail;
      const appName = item.displayName?.trim() || item.name;
      const mirrors = isZh ? getCurrentMirrors(item, locale) : [];
      cacheKey = `${locale}:sw:${item.slug}:${item.version}:${item.stars}:${mirrors.map((m) => m.kind).join(",")}`;
      payload = {
        locale,
        title: appName,
        subtitle: item.summary,
        badge: copy.swBadge,
        version: item.version,
        category: getCategoryLabel(item.category, locale),
        statusText: isZh
          ? mirrors.length > 0
            ? "国内网盘高速下载"
            : "GitHub 官方直链"
          : copy.swOfficialStatus,
        statusVerified: isZh ? mirrors.length > 0 : true,
        metrics: [
          {
            label: "GitHub Stars",
            value: item.stars > 0 ? `★ ${formatStarCount(item.stars)}` : copy.openSource,
            accent: "star",
          },
          {
            label: copy.swPlatforms,
            value: formatPlatformText(item.platform, locale),
          },
          {
            label: copy.swLicense,
            value: formatLicenseText(cleanLicense(item.license, locale), locale),
          },
          isZh
            ? {
                label: mirrors.length > 0 ? "高速网盘" : "官方安装包",
                value:
                  mirrors.length > 0
                    ? mirrors.map((m) => m.shortLabel).join(" / ")
                    : `${packages.length || 1} 个版本`,
                accent: mirrors.length > 0 ? "verified" : "signal",
              }
            : {
                label: copy.swAssets,
                value: copy.swAssetCount(packages.length || 1),
                accent: "verified",
              },
        ],
        footerLeft: `${hostLabel}${localizePathname(`/software/${item.slug}`, locale)}`,
        footerRight: copy.swFooter,
      };
    }
  }

  if (!payload) {
    return new Response("Not Found", { status: 404 });
  }

  try {
    const png = await renderOgCardPng(cacheKey, payload);
    const body = new Uint8Array(png.byteLength);
    body.set(png);
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400",
      },
    });
  } catch {
    return new Response("OG render unavailable", { status: 503 });
  }
});
