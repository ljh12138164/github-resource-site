import { getCategoryRoleLabel } from "./catalog-categories.ts";
import type { SupportedLocale } from "./i18n.ts";
import { archSatisfiesRequest, isValidSha256, normalizePackageFormat, parseSizeLabel } from "./release-packages.ts";
import {
  OS_FILTER_TO_DB_NAME,
  PUSHED_WITHIN_VALUES,
  type AdvancedCatalogFilters,
  type CompareSoftwareEntry,
  type PackageFact,
  type PushedWithinDays,
  type SoftwareListItem,
  type SoftwareTranslations,
  type SupportedOsFilter,
  type UiModeFilter,
} from "./software.ts";
import { formatPlatformText } from "./taxonomy-i18n.ts";

export const STALE_CHECK_MS = 14 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

function clipConciseDescription(raw: string, maxLen = 180): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastStop = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf(", "), slice.lastIndexOf(" "));
  const cut = lastStop >= maxLen * 0.55 ? slice.slice(0, lastStop).trimEnd() : slice.trimEnd();
  return /[.!?]$/.test(cut) ? cut : `${cut}…`;
}

const NON_ZH_SUMMARY_FALLBACK: Record<Exclude<SupportedLocale, "zh">, (role: string, plat: string) => string> = {
  en: (role, plat) => (plat ? `Open-source ${role} for ${plat}.` : `Open-source ${role} project on GitHub.`),
  ja: (role, plat) => (plat ? `${plat} 向けのオープンソース ${role}。` : `GitHub で公開されているオープンソース ${role}。`),
  ko: (role, plat) => (plat ? `${plat}용 오픈소스 ${role}.` : `GitHub에서 제공되는 오픈소스 ${role}.`),
  es: (role, plat) => (plat ? `${role} de código abierto para ${plat}.` : `${role} de código abierto en GitHub.`),
  de: (role, plat) => (plat ? `Open-Source-${role} für ${plat}.` : `Open-Source-${role}-Projekt auf GitHub.`),
};

/** Resolve localized summary consistently across Web SSR, API, MCP, and Worker weekly material builders. */
export function resolveLocalizedSummary(
  row: {
    summary: string;
    description?: string;
    category: string;
    platform: string;
    translations?: SoftwareTranslations;
    localizedSummary?: string | null;
    enSummary?: string | null;
  },
  locale: SupportedLocale,
): string {
  const translated = row.localizedSummary?.trim() || row.translations?.[locale]?.summary?.trim();
  if (translated) return translated;
  if (locale === "zh") return row.summary;
  const enFallback = row.enSummary?.trim() || row.translations?.en?.summary?.trim();
  if (enFallback) return enFallback;
  const rawDesc = row.description?.trim() ?? "";
  if (rawDesc && !CJK_CHAR_RE.test(rawDesc)) {
    return clipConciseDescription(rawDesc, 180);
  }
  const rawSummary = row.summary?.trim() ?? "";
  if (rawSummary && !CJK_CHAR_RE.test(rawSummary)) {
    return rawSummary;
  }
  const role = getCategoryRoleLabel(row.category, locale);
  const plat = formatPlatformText(row.platform, locale);
  return NON_ZH_SUMMARY_FALLBACK[locale](role, plat);
}

export type SoftwareInterfaceType = "gui" | "cli";

const CLI_TAG_RE = /^(?:cli|tui|命令行|命令行工具|shell|terminal\s*cli|command[- ]?line)$/i;
const GUI_TAG_RE = /^(?:gui|图形界面|桌面应用|桌面客户端|可视化界面|终端模拟器)$/i;
const CLI_NAME_RE = /(?:^|[-_\s/])(?:cli|tui)(?:$|[-_\s/])/i;
const GUI_NAME_RE = /(?:^|[-_\s/])gui(?:$|[-_\s/])/i;
const GUI_OVERRIDE_SUMMARY_RE =
  /图形界面|可视化(?:界面|操作|客户端|桌面|工具)|桌面(?:端|应用|客户端|图形|代理客户端)|远程桌面软件|终端模拟器|terminal\s+emulator|(?:无需|告别|替代|取代)命令行|(?:提供|带有|内置|支持)\s*gui|gui\s*(?:客户端|工具|界面|应用|封装|桌面)|code\s+editor|代码编辑器/i;
const CLI_SUMMARY_RE =
  /(?<!integrated\s)(?<!built-in\s)\b(?:cli|tui|command[- ]?line(?:\s+(?:tool|utility|interface|client|app|program))?|terminal\s+(?:ui|interface|tool|utility|downloader|client|app))\b|(?<!内置)(?<!附带)(?:纯命令行|命令行(?:工具|程序|客户端|界面|下载器|实用工具))/i;

/** Detect primary UI type before localization, honoring verified `uiModes`/`uiSource` first. */
export function detectSoftwareInterfaceShared(item: {
  slug?: string;
  name?: string;
  category?: string;
  tags?: readonly string[];
  summary?: string;
  uiModes?: readonly string[] | null;
  uiSource?: string | null;
}): SoftwareInterfaceType | null {
  if (item.uiModes && item.uiModes.length > 0 && (item.uiSource === "manual" || item.uiSource === "review")) {
    if (item.uiModes.includes("gui")) return "gui";
    if (item.uiModes.includes("cli")) return "cli";
    return null;
  }

  const tags = item.tags ?? [];
  const nameText = `${item.slug ?? ""} ${item.name ?? ""}`;
  const summary = item.summary ?? "";

  if (
    GUI_NAME_RE.test(nameText) ||
    tags.some((t) => GUI_TAG_RE.test(t.trim())) ||
    GUI_OVERRIDE_SUMMARY_RE.test(summary)
  ) {
    return "gui";
  }

  if (
    CLI_NAME_RE.test(nameText) ||
    tags.some((t) => CLI_TAG_RE.test(t.trim())) ||
    CLI_SUMMARY_RE.test(summary)
  ) {
    return "cli";
  }

  return null;
}

const EXPLICIT_OS_PATTERNS: ReadonlyArray<{ os: "Windows" | "macOS" | "Linux" | "Android" | "iOS"; re: RegExp }> = [
  { os: "Windows", re: /\bwindows\b|\bwin(?:32|64)?\b/i },
  { os: "macOS", re: /\bmacos\b|\bmac\s*os\s*x?\b|\bmac\b|\bdarwin\b|\bosx\b/i },
  { os: "Linux", re: /\blinux\b|\bubuntu\b|\bdebian\b|\bappimage\b/i },
  { os: "Android", re: /\bandroid\b/i },
  { os: "iOS", re: /\bios\b/i },
];

/** Extract explicitly named OSes only. Never expands "跨平台" / "Cross-platform" to all five OSes. */
export function extractExplicitSupportedOs(
  platformField: string | null | undefined,
  verifiedPackageOsList?: readonly string[],
): Array<"Windows" | "macOS" | "Linux" | "Android" | "iOS"> {
  const found = new Set<"Windows" | "macOS" | "Linux" | "Android" | "iOS">();
  const hay = platformField ?? "";
  for (const { os, re } of EXPLICIT_OS_PATTERNS) {
    if (re.test(hay)) found.add(os);
  }
  if (verifiedPackageOsList) {
    const valid = new Set(["Windows", "macOS", "Linux", "Android", "iOS"]);
    for (const raw of verifiedPackageOsList) {
      if (valid.has(raw)) found.add(raw as "Windows" | "macOS" | "Linux" | "Android" | "iOS");
    }
  }
  return ["Windows", "macOS", "Linux", "Android", "iOS"].filter((os) =>
    found.has(os as "Windows" | "macOS" | "Linux" | "Android" | "iOS"),
  ) as Array<"Windows" | "macOS" | "Linux" | "Android" | "iOS">;
}

/** Check whether a raw platform string explicitly names cross-platform/multi-platform without enumerating OSes. */
export function isGenericCrossPlatformLabel(platformField: string | null | undefined): boolean {
  const trimmed = (platformField ?? "").trim().toLowerCase();
  if (!trimmed) return false;
  if (EXPLICIT_OS_PATTERNS.some(({ re }) => re.test(trimmed))) return false;
  return /跨平台|全平台|多平台|cross[- ]?platform|multi[- ]?platform|all\s+platforms/i.test(trimmed);
}

export interface MaintenanceEvaluation {
  status: "active" | "stale_check" | "archived" | "unknown";
  archived: boolean | null;
  pushedAt: string | null;
  repoCheckedAt: string | null;
  releaseTag: string | null;
  releasePublishedAt: string | null;
  releaseCheckedAt: string | null;
  repoFresh: boolean;
  repoStale: boolean;
  releaseFresh: boolean;
  releaseStale: boolean;
  pushedWithin: Record<PushedWithinDays, boolean | null>;
}

function parseTs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function evaluateMaintenance(
  item: {
    pushedAt?: string | null;
    githubArchived?: boolean | null;
    repoCheckedAt?: string | null;
    releaseTag?: string | null;
    releasePublishedAt?: string | null;
    releaseCheckedAt?: string | null;
  },
  asOfIso: string,
): MaintenanceEvaluation {
  const asOfMs = parseTs(asOfIso) ?? Date.now();
  const repoCheckedMs = parseTs(item.repoCheckedAt);
  const releaseCheckedMs = parseTs(item.releaseCheckedAt);
  const pushedMs = parseTs(item.pushedAt);

  const repoFresh = repoCheckedMs !== null && repoCheckedMs <= asOfMs && asOfMs - repoCheckedMs <= STALE_CHECK_MS;
  const repoStale = repoCheckedMs !== null && !repoFresh && repoCheckedMs <= asOfMs;
  const releaseFresh = releaseCheckedMs !== null && releaseCheckedMs <= asOfMs && asOfMs - releaseCheckedMs <= STALE_CHECK_MS;
  const releaseStale = releaseCheckedMs !== null && !releaseFresh && releaseCheckedMs <= asOfMs;

  const archived = typeof item.githubArchived === "boolean" ? item.githubArchived : null;

  const pushedWithin: Record<PushedWithinDays, boolean | null> = { 30: null, 90: null, 365: null };
  for (const days of PUSHED_WITHIN_VALUES) {
    if (archived === true) {
      pushedWithin[days] = false;
    } else if (archived === false && repoFresh && pushedMs !== null && pushedMs <= asOfMs) {
      pushedWithin[days] = asOfMs - pushedMs <= days * DAY_MS;
    } else {
      pushedWithin[days] = null;
    }
  }

  let status: MaintenanceEvaluation["status"] = "unknown";
  if (archived === true) status = "archived";
  else if (repoStale) status = "stale_check";
  else if (archived === false && repoFresh && pushedMs !== null && pushedMs <= asOfMs) status = "active";

  return {
    status,
    archived,
    pushedAt: item.pushedAt ?? null,
    repoCheckedAt: item.repoCheckedAt ?? null,
    releaseTag: item.releaseTag ?? null,
    releasePublishedAt: item.releasePublishedAt ?? null,
    releaseCheckedAt: item.releaseCheckedAt ?? null,
    repoFresh,
    repoStale,
    releaseFresh,
    releaseStale,
    pushedWithin,
  };
}

export function packageFactMatchesFilter(
  fact: {
    os: string;
    arch: string | null;
    format: string;
    hasSha256: boolean;
  },
  filter: Pick<AdvancedCatalogFilters, "os" | "arch" | "formats" | "sha256">,
): boolean {
  if (filter.os && fact.os !== OS_FILTER_TO_DB_NAME[filter.os]) return false;
  if (filter.arch && !archSatisfiesRequest(fact.arch, filter.arch)) return false;
  if (filter.formats?.length) {
    const normalized = normalizePackageFormat(fact.format);
    if (!filter.formats.includes(normalized as (typeof filter.formats)[number])) return false;
  }
  if (filter.sha256 && !fact.hasSha256) return false;
  return true;
}

export type ComparisonVerdict = "match" | "mismatch" | "unknown" | "neutral";

export interface ComparisonCell {
  slug: string;
  value: string;
  sortKey: string;
  verdict: ComparisonVerdict;
  source?: string;
}

export interface ComparisonRow {
  id:
    | "platforms"
    | "ui"
    | "stars"
    | "license"
    | "maintenance"
    | "release"
    | "targetPackage"
    | "sha256"
    | "version"
    | "weeklyClicks";
  isDifferent: boolean;
  allMissing: boolean;
  cells: ComparisonCell[];
}

export interface ComparisonModel {
  asOf: string;
  rows: ComparisonRow[];
  visibleRows: ComparisonRow[];
  diffCount: number;
  hasKnownDifference: boolean;
  allMissing: boolean;
}

export interface ComparisonConstraints {
  platforms?: SupportedOsFilter[];
  minStars?: number;
  license?: string;
  pushedWithin?: PushedWithinDays;
  ui?: UiModeFilter[];
  os?: SupportedOsFilter;
  arch?: AdvancedCatalogFilters["arch"];
  formats?: AdvancedCatalogFilters["formats"];
  official?: boolean;
  sha256?: boolean;
  diffOnly?: boolean;
}

function summarizePackageFacts(entry: CompareSoftwareEntry): PackageFact[] {
  if (entry.packageFacts) return entry.packageFacts;
  const seen = new Set<string>();
  const facts: PackageFact[] = [];
  for (const pkg of entry.packages) {
    if (pkg.version !== entry.item.version) continue;
    if (!pkg.verifiedRepoUrl || pkg.verifiedRepoUrl !== entry.item.repositoryUrl) continue;
    const format = normalizePackageFormat(pkg.format, pkg.fileName);
    const arch = pkg.verifiedArch || null;
    const hasSha256 = isValidSha256(pkg.sha256);
    const key = `${pkg.os}|${arch ?? ""}|${format}|${hasSha256 ? 1 : 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push({ os: pkg.os, arch, format, hasSha256 });
  }
  return facts;
}

function utcDay(iso: string | null | undefined): string {
  const ms = parseTs(iso);
  return ms === null ? "" : new Date(ms).toISOString().slice(0, 10);
}

function computeRowFlags(cells: ComparisonCell[]): { isDifferent: boolean; allMissing: boolean } {
  const known = cells.filter((c) => c.sortKey !== "");
  const allMissing = known.length === 0;
  if (allMissing) return { isDifferent: false, allMissing: true };
  // Known vs unknown stays visible as a difference; only identical known values across all cells collapse.
  const distinctKeys = new Set(cells.map((c) => c.sortKey));
  return { isDifferent: distinctKeys.size > 1, allMissing: false };
}

/** True only when the current-version package manifest is marked complete and checked within STALE_CHECK_MS (14 days). */
export function isPackagesManifestComplete(
  item: { version: string; packagesCheckedVersion?: string | null; packagesCheckedAt?: string | null },
  asOfIso = new Date().toISOString(),
): boolean {
  if (!item.packagesCheckedVersion || item.packagesCheckedVersion !== item.version) return false;
  if (!item.packagesCheckedAt) return false;
  const asOfMs = Date.parse(asOfIso);
  const checkedMs = Date.parse(item.packagesCheckedAt);
  if (!Number.isFinite(asOfMs) || !Number.isFinite(checkedMs)) return false;
  const age = asOfMs - checkedMs;
  return age >= 0 && age <= STALE_CHECK_MS;
}

export function buildComparison(
  entries: readonly CompareSoftwareEntry[],
  constraints: ComparisonConstraints = {},
  asOfIso = new Date().toISOString(),
): ComparisonModel {
  const hasDownloadConstraint = Boolean(
    constraints.os || constraints.arch || constraints.formats?.length || constraints.official || constraints.sha256,
  );

  const platformCells: ComparisonCell[] = entries.map(({ item }) => {
    const verifiedOsList = item.supportedOs?.length ? [...item.supportedOs].sort() : [];
    const displayOsList = verifiedOsList.length ? verifiedOsList : extractExplicitSupportedOs(item.platform);
    const value = displayOsList.length ? displayOsList.join(", ") : "";
    let verdict: ComparisonVerdict = "neutral";
    if (constraints.platforms?.length) {
      if (!verifiedOsList.length) verdict = "unknown";
      else {
        const wanted = constraints.platforms.map((p) => OS_FILTER_TO_DB_NAME[p]);
        const lower = new Set(verifiedOsList.map((o) => o.toLowerCase()));
        verdict = wanted.every((w) => lower.has(w.toLowerCase())) ? "match" : "mismatch";
      }
    }
    return { slug: item.slug, value, sortKey: displayOsList.map((s) => s.toLowerCase()).join(","), verdict, source: item.repositoryUrl };
  });

  const uiCells: ComparisonCell[] = entries.map(({ item }) => {
    const modes = item.uiModes?.length ? [...item.uiModes].sort() : [];
    const fallback = detectSoftwareInterfaceShared(item);
    const displayModes = modes.length ? modes : fallback ? [fallback] : [];
    let verdict: ComparisonVerdict = "neutral";
    if (constraints.ui?.length) {
      if (!modes.length) verdict = "unknown";
      else verdict = constraints.ui.some((u) => modes.includes(u)) ? "match" : "mismatch";
    }
    return {
      slug: item.slug,
      value: displayModes.join(", "),
      sortKey: displayModes.join(","),
      verdict,
      source: item.uiSource ?? (fallback ? "heuristic" : undefined),
    };
  });

  const starsCells: ComparisonCell[] = entries.map(({ item }) => {
    const stars = Number.isFinite(item.stars) ? item.stars : 0;
    let verdict: ComparisonVerdict = "neutral";
    if (constraints.minStars !== undefined) {
      verdict = stars >= constraints.minStars ? "match" : "mismatch";
    }
    return { slug: item.slug, value: String(stars), sortKey: String(stars), verdict, source: item.repositoryUrl };
  });

  const licenseCells: ComparisonCell[] = entries.map(({ item }) => {
    const lic = item.license.trim();
    const isUnknown = !lic || /^(?:unknown|none|other|custom|未注明|未知)$/i.test(lic);
    let verdict: ComparisonVerdict = "neutral";
    if (constraints.license) {
      if (isUnknown) verdict = "unknown";
      else verdict = lic.toLowerCase() === constraints.license.toLowerCase() ? "match" : "mismatch";
    }
    return { slug: item.slug, value: isUnknown ? "" : lic, sortKey: isUnknown ? "" : lic.toLowerCase(), verdict };
  });

  const maintenanceCells: ComparisonCell[] = entries.map(({ item }) => {
    const maint = evaluateMaintenance(item, asOfIso);
    const day = utcDay(maint.pushedAt);
    const value = maint.archived === true
      ? `archived${day ? ` (${day})` : ""}`
      : day
        ? `${day}${maint.repoStale ? " [stale]" : ""}`
        : "";
    let verdict: ComparisonVerdict = "neutral";
    if (constraints.pushedWithin) {
      const check = maint.pushedWithin[constraints.pushedWithin];
      verdict = check === true ? "match" : check === false ? "mismatch" : "unknown";
    }
    const sortKey = maint.archived === true ? `archived:${day}` : day ? `active:${day}` : "";
    return { slug: item.slug, value, sortKey, verdict, source: maint.repoCheckedAt ?? undefined };
  });

  const releaseCells: ComparisonCell[] = entries.map(({ item }) => {
    const tag = item.releaseTag?.trim() ?? "";
    const day = utcDay(item.releasePublishedAt);
    const value = tag ? `${tag}${day ? ` (${day})` : ""}` : "";
    return {
      slug: item.slug,
      value,
      sortKey: tag ? `${tag.toLowerCase()}:${day}` : "",
      verdict: "neutral",
      source: item.releaseCheckedAt ?? undefined,
    };
  });

  const targetPkgCells: ComparisonCell[] = entries.map((entry) => {
    const facts = summarizePackageFacts(entry);
    const complete = Boolean(
      entry.packagesComplete || isPackagesManifestComplete(entry.item, asOfIso),
    );
    const matches = hasDownloadConstraint
      ? facts.filter((f) => packageFactMatchesFilter(f, {
          os: constraints.os,
          arch: constraints.arch,
          formats: constraints.formats,
          sha256: constraints.sha256 ? true : undefined,
        }))
      : facts;

    const describe = (list: PackageFact[]) =>
      list
        .map((f) => `${f.os} ${f.arch ?? "unknown"} ${f.format}${f.hasSha256 ? " (SHA-256)" : ""}`)
        .sort()
        .join("; ");

    let verdict: ComparisonVerdict = "neutral";
    if (hasDownloadConstraint) {
      if (matches.length > 0) verdict = "match";
      else if (complete) verdict = "mismatch";
      else verdict = "unknown";
    }
    const shown = matches.length ? matches : facts;
    return {
      slug: entry.item.slug,
      value: describe(shown),
      sortKey: matches.length
        ? `m:${describe(matches)}`
        : complete
          ? `none:${describe(facts)}`
          : facts.length
            ? `u:${describe(facts)}`
            : "",
      verdict,
      source: complete ? "complete-manifest" : "partial-manifest",
    };
  });

  const shaCells: ComparisonCell[] = entries.map((entry) => {
    const facts = summarizePackageFacts(entry);
    const relevant = constraints.os || constraints.arch || constraints.formats?.length
      ? facts.filter((f) => packageFactMatchesFilter(f, { os: constraints.os, arch: constraints.arch, formats: constraints.formats }))
      : facts;
    const anySha = relevant.some((f) => f.hasSha256);
    const complete = Boolean(entry.packagesComplete || isPackagesManifestComplete(entry.item, asOfIso));
    let verdict: ComparisonVerdict = "neutral";
    if (constraints.sha256) {
      if (anySha) verdict = "match";
      else if (complete) verdict = "mismatch";
      else verdict = "unknown";
    }
    const value = anySha ? "provided" : relevant.length ? "missing" : "";
    return { slug: entry.item.slug, value, sortKey: anySha ? "yes" : relevant.length ? "no" : "", verdict };
  });

  const versionCells: ComparisonCell[] = entries.map(({ item }) => {
    const v = item.version.trim();
    return { slug: item.slug, value: v, sortKey: v.toLowerCase(), verdict: "neutral" };
  });

  const clicksCells: ComparisonCell[] = entries.map(({ item, weeklyClicks }) => ({
    slug: item.slug,
    value: String(weeklyClicks),
    sortKey: String(weeklyClicks),
    verdict: "neutral",
    source: item.slug,
  }));

  const rawRows: Array<{ id: ComparisonRow["id"]; cells: ComparisonCell[] }> = [
    { id: "platforms", cells: platformCells },
    { id: "ui", cells: uiCells },
    { id: "targetPackage", cells: targetPkgCells },
    { id: "sha256", cells: shaCells },
    { id: "maintenance", cells: maintenanceCells },
    { id: "release", cells: releaseCells },
    { id: "license", cells: licenseCells },
    { id: "stars", cells: starsCells },
    { id: "version", cells: versionCells },
    { id: "weeklyClicks", cells: clicksCells },
  ];

  const rows: ComparisonRow[] = rawRows.map(({ id, cells }) => ({
    id,
    cells,
    ...computeRowFlags(cells),
  }));

  const diffCount = rows.filter((r) => r.isDifferent).length;
  const allMissing = rows.every((r) => r.allMissing);
  const visibleRows = constraints.diffOnly ? rows.filter((r) => r.isDifferent) : rows;

  return {
    asOf: asOfIso,
    rows,
    visibleRows,
    diffCount,
    hasKnownDifference: diffCount > 0,
    allMissing,
  };
}

export function escapeMarkdownTableCell(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .trim();
}

export function formatComparisonMarkdownTable(
  model: ComparisonModel,
  entries: readonly CompareSoftwareEntry[],
  opts: {
    dimensionLabel: string;
    rowLabels: Record<ComparisonRow["id"], string>;
    unknownLabel: string;
    asOfLabel: string;
  },
): string {
  const header = [opts.dimensionLabel, ...entries.map((e) => escapeMarkdownTableCell(e.item.displayName || e.item.name))];
  const sep = header.map(() => "---");
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
  ];
  for (const row of model.visibleRows) {
    const label = escapeMarkdownTableCell(opts.rowLabels[row.id]);
    const vals = row.cells.map((cell) => {
      const base = cell.value ? escapeMarkdownTableCell(cell.value) : opts.unknownLabel;
      const badge =
        cell.verdict === "match" ? " ✓" : cell.verdict === "mismatch" ? " ✗" : cell.verdict === "unknown" ? " ?" : "";
      return `${base}${badge}`;
    });
    lines.push(`| ${label} | ${vals.join(" | ")} |`);
  }
  lines.push("");
  lines.push(`${opts.asOfLabel}: ${model.asOf.slice(0, 10)}`);
  return lines.join("\n");
}

export function matchesCatalogFiltersInMemory(
  item: Pick<
    SoftwareListItem,
    "stars" | "license" | "supportedOs" | "platform" | "uiModes" | "uiSource" | "tags" | "name" | "slug" | "summary" | "pushedAt" | "githubArchived" | "repoCheckedAt" | "repositoryUrl"
  > & { version: string; packages: PackageFact[] },
  filters: AdvancedCatalogFilters,
  asOfIso: string,
): boolean {
  if (filters.platforms?.length) {
    const osList = item.supportedOs?.length ? item.supportedOs : [];
    const lower = new Set(osList.map((o) => o.toLowerCase()));
    if (!filters.platforms.every((p) => lower.has(p))) return false;
  }
  if (filters.minStars !== undefined && (item.stars ?? 0) < filters.minStars) return false;
  if (filters.license && item.license.trim().toLowerCase() !== filters.license.toLowerCase()) return false;
  if (filters.pushedWithin) {
    const evalResult = evaluateMaintenance(item, asOfIso);
    if (evalResult.pushedWithin[filters.pushedWithin] !== true) return false;
  }
  if (filters.ui?.length) {
    const modes = item.uiModes ?? [];
    if (!filters.ui.some((u) => modes.includes(u))) return false;
  }
  if (filters.os || filters.arch || filters.formats?.length || filters.official || filters.sha256) {
    if (!item.packages.some((f) => packageFactMatchesFilter(f, filters))) return false;
  }
  return true;
}

const AI_SOURCE_LABELS: Record<SupportedLocale, { web: string; md: string }> = {
  zh: { web: "网页", md: "资料" },
  en: { web: "Web", md: "Source" },
  ja: { web: "Web", md: "資料" },
  ko: { web: "웹", md: "자료" },
  es: { web: "Web", md: "Fuente" },
  de: { web: "Web", md: "Quelle" },
};

const MAX_AI_BODY_CHARS = 2000;

export function buildAiClipboardText(
  body: string,
  canonicalUrl: string,
  markdownUrl: string,
  locale: SupportedLocale,
): string {
  const labels = AI_SOURCE_LABELS[locale] ?? AI_SOURCE_LABELS.en;
  const chars = Array.from(body.trim());
  const trimmedBody =
    chars.length <= MAX_AI_BODY_CHARS
      ? chars.join("")
      : `${chars.slice(0, MAX_AI_BODY_CHARS - 1).join("")}…`;
  return `${trimmedBody}\n\n${labels.web} ${canonicalUrl}\n\n${labels.md} ${markdownUrl}`;
}

export { parseSizeLabel };
