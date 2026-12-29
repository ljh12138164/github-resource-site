import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { localizePathname, markdownHref, type SupportedLocale } from "@openpick/shared/i18n";
import { verifyReleasePackageEvidence } from "@openpick/shared/release-packages";
import { formatLicenseText, formatPlatformText } from "@openpick/shared/taxonomy-i18n";
import { db, softwarePackages } from "@openpick/server-core/db";
import { mondayIsoDateSchema } from "@openpick/shared/worker";
import { queryWeeklyIssue } from "@openpick/server-core/weekly-store";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import type { SoftwareListItem } from "@openpick/shared/software";
import {
  queryCollectionDetail,
  queryCollections,
  queryCollectionsForSoftware,
  queryCompareSoftware,
  queryCuratedComparisonsForSoftware,
  queryPublishedSoftware,
  queryPublishedSoftwareItem,
} from "./catalog-queries.ts";
import { createSsrI18n } from "../src/i18n/index.ts";
import { buildCompareHref, comparisonGuide, parseComparePairParam } from "../src/lib/compare-url.ts";
import { resolveGithubAsset } from "./markdown.ts";
import { indexedLicenseName, publicGitHubRepository } from "../src/lib/software-provenance.ts";

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkStringify);
const fragments = new Map<string, string>();

const factsCopy: Record<
  SupportedLocale,
  {
    heading: string;
    version: string;
    platform: string;
    license: string;
    upstream: string;
    readme: string;
    pushed: string;
    release: string;
    details: string;
    downloads: string;
    aiSummary: string;
    releaseNotes: string;
    packagesHeading: string;
    colOs: string;
    colArch: string;
    colFormat: string;
    colSize: string;
    colFile: string;
    colSha: string;
    unknown: string;
    notProvided: string;
    noPackages: string;
    releasesPage: string;
    linksHeading: string;
    collectionsLabel: string;
    comparisonsLabel: string;
    weeklyWindow: string;
    weeklyCovered: string;
    weeklyMissing: string;
    weeklyBoard: string;
    weeklyNew: string;
    weeklyGrowth: string;
  }
> = {
  zh: {
    heading: "技术信息", version: "收录版本", platform: "系统", license: "许可证", upstream: "上游源码", readme: "README 同步日期",
    pushed: "最近推送", release: "最新正式 Release", details: "详情", downloads: "下载", aiSummary: "AI 摘要", releaseNotes: "版本更新",
    packagesHeading: "官方安装包", colOs: "系统", colArch: "架构", colFormat: "格式", colSize: "大小", colFile: "文件", colSha: "SHA-256",
    unknown: "未知", notProvided: "未提供", noPackages: "暂无已核验的当前版本官方安装包记录。", releasesPage: "上游发布页",
    linksHeading: "合集与精选对比", collectionsLabel: "所属合集", comparisonsLabel: "精选对比",
    weeklyWindow: "统计窗口", weeklyCovered: "覆盖日期", weeklyMissing: "缺失日期", weeklyBoard: "本周上榜软件", weeklyNew: "本周新收录", weeklyGrowth: "7 日 Star 净增",
  },
  en: {
    heading: "Technical facts", version: "Indexed version", platform: "Platforms", license: "License", upstream: "Upstream source", readme: "README synchronized",
    pushed: "Last push", release: "Latest official release", details: "Details", downloads: "Downloads", aiSummary: "AI summary", releaseNotes: "Release notes",
    packagesHeading: "Official packages", colOs: "OS", colArch: "Arch", colFormat: "Format", colSize: "Size", colFile: "File", colSha: "SHA-256",
    unknown: "Unknown", notProvided: "Not provided", noPackages: "No verified current-version official packages are recorded yet.", releasesPage: "Upstream releases",
    linksHeading: "Collections & curated comparisons", collectionsLabel: "Collections", comparisonsLabel: "Curated comparisons",
    weeklyWindow: "Window", weeklyCovered: "Covered days", weeklyMissing: "Missing days", weeklyBoard: "Featured on board", weeklyNew: "New additions", weeklyGrowth: "7-day star delta",
  },
  ja: {
    heading: "技術情報", version: "掲載バージョン", platform: "対応 OS", license: "ライセンス", upstream: "上流ソース", readme: "README 同期日",
    pushed: "最終プッシュ", release: "最新正式リリース", details: "詳細", downloads: "ダウンロード", aiSummary: "AI 要約", releaseNotes: "リリースノート",
    packagesHeading: "公式パッケージ", colOs: "OS", colArch: "アーキテクチャ", colFormat: "形式", colSize: "サイズ", colFile: "ファイル", colSha: "SHA-256",
    unknown: "不明", notProvided: "未提供", noPackages: "現在バージョンの検証済み公式パッケージ記録はありません。", releasesPage: "上流リリースページ",
    linksHeading: "コレクションと厳選比較", collectionsLabel: "収録コレクション", comparisonsLabel: "厳選比較",
    weeklyWindow: "集計期間", weeklyCovered: "取得済み日", weeklyMissing: "欠損日", weeklyBoard: "今週の掲載ソフト", weeklyNew: "新規収録", weeklyGrowth: "7日間 Star 増減",
  },
  ko: {
    heading: "기술 정보", version: "수록 버전", platform: "지원 운영체제", license: "라이선스", upstream: "업스트림 소스", readme: "README 동기화",
    pushed: "최근 푸시", release: "최신 정식 릴리스", details: "상세", downloads: "다운로드", aiSummary: "AI 요약", releaseNotes: "릴리스 노트",
    packagesHeading: "공식 설치 패키지", colOs: "OS", colArch: "아키텍처", colFormat: "형식", colSize: "크기", colFile: "파일", colSha: "SHA-256",
    unknown: "알 수 없음", notProvided: "미제공", noPackages: "현재 버전의 검증된 공식 패키지 기록이 없습니다.", releasesPage: "업스트림 릴리스",
    linksHeading: "컬렉션 및 추천 비교", collectionsLabel: "포함 컬렉션", comparisonsLabel: "추천 비교",
    weeklyWindow: "집계 기간", weeklyCovered: "수집 완료일", weeklyMissing: "누락일", weeklyBoard: "이번 주 선정 소프트웨어", weeklyNew: "신규 수록", weeklyGrowth: "7일 Star 증감",
  },
  es: {
    heading: "Datos técnicos", version: "Versión indexada", platform: "Plataformas", license: "Licencia", upstream: "Código original", readme: "Sincronización del README",
    pushed: "Último push", release: "Última versión oficial", details: "Detalles", downloads: "Descargas", aiSummary: "Resumen de IA", releaseNotes: "Notas de la versión",
    packagesHeading: "Paquetes oficiales", colOs: "SO", colArch: "Arq.", colFormat: "Formato", colSize: "Tamaño", colFile: "Archivo", colSha: "SHA-256",
    unknown: "Desconocido", notProvided: "No proporcionado", noPackages: "Todavía no hay paquetes oficiales verificados para la versión actual.", releasesPage: "Lanzamientos oficiales",
    linksHeading: "Colecciones y comparaciones curadas", collectionsLabel: "Colecciones", comparisonsLabel: "Comparaciones curadas",
    weeklyWindow: "Ventana", weeklyCovered: "Días cubiertos", weeklyMissing: "Días faltantes", weeklyBoard: "Destacados en la tabla", weeklyNew: "Nuevos ingresos", weeklyGrowth: "Variación de estrellas (7d)",
  },
  de: {
    heading: "Technische Daten", version: "Erfasste Version", platform: "Plattformen", license: "Lizenz", upstream: "Originalquellcode", readme: "README synchronisiert",
    pushed: "Letzter Push", release: "Neuestes offizielles Release", details: "Details", downloads: "Downloads", aiSummary: "KI-Zusammenfassung", releaseNotes: "Versionshinweise",
    packagesHeading: "Offizielle Pakete", colOs: "OS", colArch: "Arch.", colFormat: "Format", colSize: "Größe", colFile: "Datei", colSha: "SHA-256",
    unknown: "Unbekannt", notProvided: "Nicht angegeben", noPackages: "Für die aktuelle Version sind noch keine geprüften offiziellen Pakete hinterlegt.", releasesPage: "Offizielle Releases",
    linksHeading: "Sammlungen & kuratierte Vergleiche", collectionsLabel: "Sammlungen", comparisonsLabel: "Kuratierte Vergleiche",
    weeklyWindow: "Zeitraum", weeklyCovered: "Abgedeckte Tage", weeklyMissing: "Fehlende Tage", weeklyBoard: "In den Trends", weeklyNew: "Neu aufgenommen", weeklyGrowth: "7-Tage-Star-Differenz",
  },
};

function isoDay(value?: string | null): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : undefined;
}

// Cache only normalized public snippets, never publication state, response headers or host names.
export function publicMarkdown(content: string, repository: string, locale: SupportedLocale) {
  if (!content) return "";
  const key = createHash("sha256").update(JSON.stringify([locale, repository, content])).digest("hex");
  const cached = fragments.get(key);
  if (cached !== undefined) return cached;
  const tree = processor.parse(content);
  visit(tree, (node) => {
    if (node.type === "html") node.value = "";
    if (node.type === "image" || node.type === "link" || node.type === "definition") {
      if (/^[a-z][a-z0-9+.-]*:/i.test(node.url.trim()) && !/^(?:https?:\/\/|mailto:)/i.test(node.url.trim())) {
        node.url = "";
        return;
      }
      const url = resolveGithubAsset(node.url, repository, node.type === "image" ? "raw" : "blob");
      node.url = url && /^(?:https?:\/\/|#|mailto:)/i.test(url) ? url : "";
    }
  });
  const result = processor.stringify(tree).trim();
  if (Buffer.byteLength(result) <= 128 * 1024) {
    if (fragments.size >= 16) fragments.delete(fragments.keys().next().value!);
    fragments.set(key, result);
  }
  return result;
}

function plain(text: string) {
  return text.replace(/\s+/g, " ").replace(/[\\*_\x60[\]<>]/g, "\\$&").trim();
}

function cellEscape(text: string) {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\[/g, "\\[").replace(/\]/g, "\\]").replace(/\r?\n/g, " ").trim();
}

function technicalFacts(item: SoftwareListItem, locale: SupportedLocale) {
  const copy = factsCopy[locale];
  const license = indexedLicenseName(item.license);
  const repository = publicGitHubRepository(item.repositoryUrl);
  const pushedDay = isoDay(item.pushedAt);
  const relDay = isoDay(item.releasePublishedAt);
  return [
    item.version.trim() && `- ${copy.version}: ${plain(item.version)}`,
    item.platform.trim() && `- ${copy.platform}: ${plain(formatPlatformText(item.platform, locale))}`,
    license && `- ${copy.license}: ${plain(formatLicenseText(license, locale))}`,
    repository && `- ${copy.upstream}: <${repository}>`,
    pushedDay && `- ${copy.pushed}: ${pushedDay}`,
    item.releaseTag && `- ${copy.release}: ${plain(item.releaseTag)}${relDay ? ` (${relDay})` : ""}`,
  ].filter(Boolean).join("\n");
}

async function listMarkdown(route: string, slug: string, slugs: string[], origin: string, locale: SupportedLocale) {
  const i18n = createSsrI18n(locale);
  const link = (name: string, target: string) => `[${plain(name)}](${origin}${localizePathname(target, locale)})`;
  const section = (item: SoftwareListItem) => [
    "## " + link(item.displayName || item.name, "/software/" + encodeURIComponent(item.slug)),
    plain(item.summary), [technicalFacts(item, locale), `- ${i18n.t("catalog.sortStars")}: ${item.stars}`].filter(Boolean).join("\n"),
  ].filter(Boolean).join("\n\n");
  if (route === "collections" && !slug) {
    const groups = await queryCollections({ locale });
    return ["# " + i18n.t("collections.pageTitle"), i18n.t("collections.pageSubtitle"),
      ...groups.map((group) => "## " + link(group.title, "/collections/" + encodeURIComponent(group.slug)) +
        "\n\n" + plain(group.subtitle || group.description))];
  }
  if (route === "collections") {
    const group = await queryCollectionDetail(slug, locale);
    if (!group) return null;
    return ["# " + plain(group.title), plain(group.subtitle), plain(group.description),
      group.kind === "alternative" && group.replacesName &&
        plain(i18n.t("collections.replaceTargetBadge", { target: group.replacesName })),
      ...group.items.map(section)];
  }
  if (!slug) {
    const items = await queryPublishedSoftware({ sort: "default", limit: 24, locale });
    return ["# " + i18n.t("compare.heroTitleDefault"), i18n.t("compare.heroDescDefault"), ...items.map(section)];
  }
  if (!slugs.length) return null;
  const entries = await queryCompareSoftware(slugs, locale);
  if (entries.length !== slugs.length) return null;
  return ["# " + entries.map(({ item }) => plain(item.name)).join(" vs "), comparisonGuide(slugs, locale),
    ...entries.map(({ item }) => section(item))];
}

function buildOfficialPackagesSection(
  repositoryUrl: string,
  version: string,
  packages: Array<{
    version: string;
    os: string;
    arch: string;
    format: string;
    fileName: string;
    sizeLabel: string;
    officialUrl: string;
    sha256: string;
  }>,
  locale: SupportedLocale,
): string {
  const copy = factsCopy[locale];
  const verified = packages.flatMap((pkg) => {
    const ev = verifyReleasePackageEvidence(repositoryUrl, version, pkg);
    if (!ev.validSource) return [];
    return [{ pkg, ev }];
  });
  const repo = publicGitHubRepository(repositoryUrl);
  if (!verified.length) {
    return [
      `## ${copy.packagesHeading}`,
      "",
      copy.noPackages + (repo ? ` [${copy.releasesPage}](${repo}/releases)` : ""),
    ].join("\n");
  }
  const lines = [
    `## ${copy.packagesHeading}`,
    "",
    `| ${copy.colOs} | ${copy.colArch} | ${copy.colFormat} | ${copy.colSize} | ${copy.colFile} | ${copy.colSha} |`,
    "| --- | --- | --- | --- | --- | --- |",
    ...verified.map(({ pkg, ev }) => {
      const archLabel = ev.verifiedArch ?? copy.unknown;
      const shaLabel = ev.sha256 ? `\`${ev.sha256}\`` : copy.notProvided;
      return `| ${cellEscape(pkg.os)} | ${cellEscape(archLabel)} | ${cellEscape(ev.format || pkg.format)} | ${cellEscape(pkg.sizeLabel || copy.unknown)} | [${cellEscape(pkg.fileName)}](<${pkg.officialUrl}>) | ${shaLabel} |`;
    }),
  ];
  return lines.join("\n");
}

export async function softwareMarkdown(request: Request, origin: string, path: string, locale: SupportedLocale, standalone: boolean) {
  const headers = new Headers({
    "cache-control": "private, no-store",
    "cloudflare-cdn-cache-control": "no-store",
    "content-type": "text/markdown; charset=utf-8",
    "content-language": locale,
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, follow",
    vary: "Accept",
  });
  const missing = () => new Response(null, { status: 404, headers });
  const match = /^\/(software|collections|compare|weekly)(?:\/([^/]+))?$/.exec(path);
  if (!match) return missing();
  let slug: string;
  try {
    slug = decodeURIComponent(match[2] ?? "");
  } catch {
    return missing();
  }
  if (/[/\\\x00]/.test(slug) || ((match[1] === "software" || match[1] === "weekly") && !slug)) return missing();
  function respond(localized: string, text: string) {
    headers.set("link", `<${origin}${localized}>; rel="canonical"`);
    headers.set("content-location", `${origin}${markdownHref(localized)}`);
    if (!standalone) headers.delete("x-robots-tag");
    return new Response(request.method === "HEAD" ? null : text + "\n", { headers });
  }
  try {
    if (match[1] === "weekly") {
      if (!mondayIsoDateSchema.safeParse(slug).success) return missing();
      const issue = await queryWeeklyIssue(slug, locale);
      if (!issue) return missing();
      const localized = localizePathname(`/weekly/${encodeURIComponent(issue.weekStart)}`, locale);
      const copy = factsCopy[locale];
      const blocks = [
        `# ${plain(issue.title)}`,
        plain(issue.intro),
        [
          `- ${copy.weeklyWindow}: ${issue.weekStart} — ${issue.weekEnd}`,
          `- ${copy.weeklyCovered}: ${issue.coveredDays.join(", ") || copy.unknown}`,
          issue.missingDays.length ? `- ${copy.weeklyMissing}: ${issue.missingDays.join(", ")}` : "",
        ].filter(Boolean).join("\n"),
        issue.boardItems.length
          ? [
              `## ${copy.weeklyBoard}`,
              "",
              ...issue.boardItems.map(
                (card) =>
                  `- [${plain(card.name)}](${origin}${localizePathname(`/software/${encodeURIComponent(card.slug)}`, locale)}): ${plain(card.summary)} (${card.daysOnBoard}d${card.delta7d !== null ? `, Δ7d ${card.delta7d >= 0 ? "+" : ""}${card.delta7d}` : ""})`,
              ),
            ].join("\n")
          : "",
        issue.newItemIds.length
          ? [
              `## ${copy.weeklyNew}`,
              "",
              ...issue.newItemIds
                .map((id) => issue.itemsById[id])
                .filter((c): c is NonNullable<typeof c> => Boolean(c))
                .map((c) => `- [${plain(c.name)}](${origin}${localizePathname(`/software/${encodeURIComponent(c.slug)}`, locale)})`),
            ].join("\n")
          : "",
        issue.growthItemIds.length
          ? [
              `## ${copy.weeklyGrowth}`,
              "",
              ...issue.growthItemIds
                .map((id) => issue.itemsById[id])
                .filter((c): c is NonNullable<typeof c> => Boolean(c))
                .map((c) => `- [${plain(c.name)}](${origin}${localizePathname(`/software/${encodeURIComponent(c.slug)}`, locale)}): ${c.delta7d !== null && c.delta7d >= 0 ? "+" : ""}${c.delta7d}`),
            ].join("\n")
          : "",
      ].filter(Boolean);
      return respond(localized, blocks.join("\n\n"));
    }

    if (match[1] !== "software") {
      const slugs = match[1] === "compare" ? parseComparePairParam(match[2]) : [];
      const blocks = await listMarkdown(match[1]!, slug, slugs, origin, locale);
      if (!blocks) return missing();
      const localized = match[1] === "compare" ? buildCompareHref(slugs, locale)
        : localizePathname(slug ? "/collections/" + encodeURIComponent(slug) : "/collections", locale);
      if (localized !== localizePathname(path, locale)) {
        return Response.redirect(origin + (standalone ? markdownHref(localized) : localized), 301);
      }
      return respond(localized, blocks.filter(Boolean).join("\n\n"));
    }
    const item = await queryPublishedSoftwareItem(slug, locale);
    if (!item) return missing();
    const localized = localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale);
    const canonical = origin + localized;
    if (request.method === "HEAD") return respond(localized, "");
    const [packages, memberCollections, memberComparisons] = await Promise.all([
      db().select().from(softwarePackages).where(eq(softwarePackages.softwareId, item.id)),
      queryCollectionsForSoftware(item.slug, locale),
      queryCuratedComparisonsForSoftware(item.slug, locale),
    ]);
    const format = (value: string) => publicMarkdown(value, item.repositoryUrl, locale);
    const copy = factsCopy[locale];
    const readmeDate = item.readme && isoDay(item.readmeUpdatedAt);
    const facts = [
      technicalFacts(item, locale),
      readmeDate && `- ${copy.readme}: ${readmeDate}`,
    ].filter(Boolean);
    const linkLines: string[] = [];
    if (memberCollections.length) {
      linkLines.push(
        `- ${copy.collectionsLabel}: ` +
          memberCollections
            .map((c) => `[${plain(c.title)}](${origin}${localizePathname(`/collections/${encodeURIComponent(c.slug)}`, locale)})`)
            .join(" · "),
      );
    }
    if (memberComparisons.length) {
      linkLines.push(
        `- ${copy.comparisonsLabel}: ` +
          memberComparisons
            .map((cmp) => `[${plain(cmp.slugs.join(" vs "))}](${origin}${cmp.href})`)
            .join(" · "),
      );
    }
    const text = [
      `# ${plain(item.name)}`,
      plain(item.summary),
      facts.length > 0 && [`## ${copy.heading}`, "", ...facts].join("\n"),
      `[${copy.details}](${canonical}) · [${copy.downloads}](${canonical}#downloads)`,
      item.aiSummary && `## ${copy.aiSummary}`,
      format(item.aiSummary),
      buildOfficialPackagesSection(item.repositoryUrl, item.version, packages, locale),
      linkLines.length > 0 && [`## ${copy.linksHeading}`, "", ...linkLines].join("\n"),
      "## README",
      format(item.readme || item.description),
      (item.releaseNotesSummary || item.releaseNotes) && `## ${copy.releaseNotes}`,
      format(item.releaseNotesSummary),
      format(item.releaseNotes),
    ].filter(Boolean).join("\n\n");
    return respond(localized, text);
  } catch {
    headers.set("x-robots-tag", "noindex");
    headers.set("retry-after", "60");
    return new Response(null, { status: 503, headers });
  }
}
