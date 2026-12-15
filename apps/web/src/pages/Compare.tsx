import { comparisonGuide } from "../lib/compare-url.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Copy,
  Flame,
  Plus,
  Scale,
  Search,
  Star,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";
import { getCategoryLabel, type CompareSoftwareEntry, type SoftwareListItem } from "@openpick/shared/software";
import { getTagLabel } from "@openpick/shared/taxonomy-i18n";
import { ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { InterfaceBadge } from "../components/SoftwareCard.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { api } from "../lib/api.ts";
import { buildCompareHref, MAX_COMPARE_ITEMS, parseComparePairParam, useCompare } from "../lib/compare.tsx";
import { buildDownloadHref } from "../lib/download.ts";
import {
  cleanLicense,
  detectSoftwareInterface,
  formatExactNumber,
  formatRelativeTime,
  formatStarCount,
  parsePlatforms,
} from "../lib/format.ts";
import { useLocale } from "../lib/locale.tsx";
import { applyCompareSeo, getSiteDefaultTitle } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

const PLATFORM_MATRIX = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;
const ROW_LABEL = "sticky left-0 z-10 bg-paper-dim p-3 text-left text-xs font-semibold text-ink-muted sm:p-4";

export default function Compare() {
  const { pair } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { locale, localizePath } = useLocale();
  const { items: pinnedItems } = useCompare();
  const initialData = useInitialData();

  const urlSlugs = useMemo(() => parseComparePairParam(pair), [pair]);
  const matchedInitial =
    initialData?.route === "compare" &&
    initialData.locale === locale &&
    initialData.slugs.join(",") === urlSlugs.join(",")
      ? initialData
      : null;

  const [selectedSlugs, setSelectedSlugs] = useState<string[]>(() =>
    urlSlugs.length > 0 ? urlSlugs : matchedInitial?.slugs ?? [],
  );
  const [entries, setEntries] = useState<CompareSoftwareEntry[]>(() => matchedInitial?.entries ?? []);
  const [suggestions, setSuggestions] = useState<SoftwareListItem[]>(() => matchedInitial?.suggestions ?? []);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResult, setSearchResult] = useState<{ query: string; items: SoftwareListItem[] } | null>(null);
  const [loading, setLoading] = useState(Boolean(urlSlugs.length > 0 && !matchedInitial));
  const [copiedUrl, setCopiedUrl] = useState(false);

  const hydratedKeyRef = useRef<string>(matchedInitial ? `${urlSlugs.join(",")}:${locale}` : "");
  const lastSuggestionLocaleRef = useRef<string>(matchedInitial ? locale : "");
  const skipAutoPinRef = useRef(false);

  // Sync URL param changes into state; only auto-adopt pinned items on fresh /compare visit, not after user removes an item.
  useEffect(() => {
    if (urlSlugs.length > 0) {
      skipAutoPinRef.current = false;
      setSelectedSlugs(urlSlugs);
    } else if (skipAutoPinRef.current) {
      skipAutoPinRef.current = false;
    } else if (pinnedItems.length >= 2) {
      navigate(
        buildCompareHref(
          pinnedItems.map((i) => i.slug),
          locale,
        ),
        { replace: true },
      );
    } else if (pinnedItems.length === 1) {
      setSelectedSlugs([pinnedItems[0]!.slug]);
    } else {
      setSelectedSlugs([]);
    }
  }, [urlSlugs, pinnedItems, navigate, locale]);

  useEffect(() => {
    const compareKey = `${selectedSlugs.join(",")}:${locale}`;
    if (hydratedKeyRef.current === compareKey && matchedInitial) {
      hydratedKeyRef.current = "";
      applyCompareSeo(matchedInitial.entries, matchedInitial.slugs, locale);
      return () => {
        document.title = getSiteDefaultTitle(locale);
      };
    }
    hydratedKeyRef.current = "";

    const controller = new AbortController();
    if (selectedSlugs.length === 0) {
      setEntries([]);
      setLoading(false);
      applyCompareSeo([], [], locale);
    } else {
      setLoading(true);
      api.api.compare
        .$get({ query: { slugs: selectedSlugs.join(","), lang: locale } }, { init: { signal: controller.signal } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (controller.signal.aborted) return;
          const next = Array.isArray(data?.items) ? data.items : [];
          setEntries(next);
          applyCompareSeo(next, selectedSlugs, locale);
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }

    if (suggestions.length === 0 || lastSuggestionLocaleRef.current !== locale) {
      lastSuggestionLocaleRef.current = locale;
      api.api.software
        .$get({ query: { sort: "default", limit: "24", lang: locale } }, { init: { signal: controller.signal } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!controller.signal.aborted && Array.isArray(data?.items)) {
            setSuggestions(data.items);
          }
        })
        .catch(() => {});
    }

    return () => {
      controller.abort();
      document.title = getSiteDefaultTitle(locale);
    };
  }, [selectedSlugs, matchedInitial, suggestions.length, locale]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.api.software
        .$get({ query: { q: trimmed, limit: "10", lang: locale } }, { init: { signal: controller.signal } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (controller.signal.aborted) return;
          setSearchResult(Array.isArray(data?.items) ? { query: trimmed, items: data.items } : null);
        })
        .catch(() => {});
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, locale]);

  const updateSlugs = (next: string[]) => {
    const unique = Array.from(new Set(next)).slice(0, MAX_COMPARE_ITEMS);
    setSelectedSlugs(unique);
    if (unique.length >= 2) {
      navigate(buildCompareHref(unique, locale), { replace: false });
    } else if (pair) {
      skipAutoPinRef.current = true;
      navigate(localizePath("/compare"), { replace: true });
    }
  };

  const addSlug = (slug: string) => {
    if (selectedSlugs.includes(slug)) return;
    updateSlugs([...selectedSlugs, slug].slice(-MAX_COMPARE_ITEMS));
    setSearchQuery("");
    setSearchResult(null);
  };

  const removeSlug = (slug: string) => {
    updateSlugs(selectedSlugs.filter((s) => s !== slug));
  };

  const maxStars = useMemo(() => Math.max(0, ...entries.map((e) => e.item.stars)), [entries]);
  const maxWeekly = useMemo(() => Math.max(0, ...entries.map((e) => e.weeklyClicks)), [entries]);

  const presetPairs = useMemo(() => {
    const pairs: Array<[SoftwareListItem, SoftwareListItem]> = [];
    const byCategory = new Map<string, SoftwareListItem[]>();
    for (const item of suggestions) {
      const list = byCategory.get(item.category) ?? [];
      list.push(item);
      byCategory.set(item.category, list);
    }
    for (const list of byCategory.values()) {
      if (list.length >= 2) pairs.push([list[0]!, list[1]!]);
      if (pairs.length >= 4) break;
    }
    if (pairs.length === 0 && suggestions.length >= 2) {
      pairs.push([suggestions[0]!, suggestions[1]!]);
    }
    return pairs;
  }, [suggestions]);

  const activeQuery = searchQuery.trim();
  const activeResult = searchResult?.query === activeQuery ? searchResult : null;
  const candidatePool = activeQuery ? activeResult?.items ?? [] : suggestions.slice(0, 9);

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard error.
    }
  };

  const guide = comparisonGuide(
    entries.map(({ item }) => item.slug),
    locale,
  );

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 lg:py-10 flex flex-col gap-6">
        <section className="surface-card rounded-2xl">
          <header className="flex flex-wrap items-end justify-between gap-4 px-4 pt-5 sm:px-6 sm:pt-6">
            <div className="min-w-0">
              <h1 className="detail-title m-0 font-bold text-ink [overflow-wrap:anywhere]">
                {entries.length >= 2
                  ? entries.map(({ item }) => item.displayName?.trim() || item.name).join(" vs ")
                  : t("compare.heroTitleDefault")}
              </h1>
              {guide && <p className="mb-0 mt-2 text-sm text-ink-muted">{guide}</p>}
              {entries.length < 2 && (
                <p className="mb-0 mt-2 text-sm text-ink-muted">
                  {t("compare.heroDescDefault")}
                </p>
              )}
            </div>
            {entries.length >= 2 && (
              <Button type="button" variant="secondary" size="sm" onClick={() => void handleCopyShare()}>
                {copiedUrl ? <Check size={14} className="text-verified-text" /> : <Copy size={14} />}
                <span aria-live="polite">
                  {copiedUrl ? t("compare.copiedLink") : t("compare.copyLink")}
                </span>
              </Button>
            )}
          </header>

          <div className="flex flex-col gap-4 p-4 sm:p-6">
            <div className="instrument-screen rounded-xl">
              <div className="flex items-center justify-between gap-2 border-b border-ink-faint px-3 py-2.5 text-xs text-ink-muted">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <Scale size={14} className="text-signal-hover" aria-hidden="true" />
                  {t("compare.selectedApps")}
                </span>
                <span className="font-mono tabular-nums" aria-live="polite">
                  {selectedSlugs.length} / {MAX_COMPARE_ITEMS}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 p-2 sm:grid-cols-3">
                {Array.from({ length: MAX_COMPARE_ITEMS }, (_, index) => {
                  const slug = selectedSlugs[index];
                  if (!slug) {
                    return (
                      <div
                        key={index}
                        className="hidden min-h-11 items-center gap-2 rounded-lg border border-dashed border-ink-faint px-3 text-xs text-ink-muted sm:flex"
                      >
                        <Plus size={14} aria-hidden="true" /> {t("compare.emptySlot")}
                      </div>
                    );
                  }
                  const found =
                    entries.find(({ item }) => item.slug === slug)?.item ??
                    candidatePool.find((item) => item.slug === slug) ??
                    pinnedItems.find((item) => item.slug === slug);
                  const name =
                    (found && "displayName" in found && typeof found.displayName === "string"
                      ? found.displayName.trim()
                      : undefined) ||
                    found?.name ||
                    slug;
                  return (
                    <div
                      key={slug}
                      className="flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-ink-faint bg-paper-dim p-1.5 pl-3"
                    >
                      {found && <ProjectAvatar {...found} name={name} className="h-6 w-6 shrink-0 rounded p-0.5" />}
                      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink" title={name}>
                        {name}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="size-8 shrink-0 p-0"
                        onClick={() => removeSlug(slug)}
                        aria-label={t("compare.removeAria", { name })}
                      >
                        <X size={14} aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="relative w-full sm:max-w-96">
              <Search
                size={16}
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <Input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("compare.searchPlaceholder")}
                className="pl-10"
                aria-label={t("compare.searchAria")}
              />
            </div>
            {candidatePool.length > 0 && (
              <div
                className="flex flex-wrap items-center gap-2"
                role="group"
                aria-label={activeQuery ? t("compare.searchResultsAria") : t("compare.quickAdd")}
              >
                <span className="mr-1 text-xs text-ink-muted">
                  {activeQuery ? t("compare.matches") : t("compare.quickAdd")}
                </span>
                {candidatePool.map((item) => {
                  const picked = selectedSlugs.includes(item.slug);
                  const name = item.displayName?.trim() || item.name;
                  return (
                    <button
                      key={item.slug}
                      type="button"
                      aria-pressed={picked}
                      data-active={picked}
                      onClick={() => (picked ? removeSlug(item.slug) : addSlug(item.slug))}
                      className="channel-key inline-flex min-h-9 max-w-full cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink"
                    >
                      {picked ? (
                        <Check size={12} className="shrink-0 text-signal-hover" aria-hidden="true" />
                      ) : (
                        <Plus size={12} className="shrink-0 text-ink-muted" aria-hidden="true" />
                      )}
                      <span className="truncate">{name}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {activeResult?.items.length === 0 && (
              <p className="m-0 text-xs text-ink-muted" role="status">
                {t("compare.noMatches")}
              </p>
            )}
          </div>
        </section>

        {/* Main Comparison Matrix */}
        {loading ? (
          <div
            className="surface-card flex min-h-32 items-center justify-center rounded-2xl p-6 text-sm text-ink-muted"
            role="status"
          >
            {t("compare.loading")}
          </div>
        ) : entries.length >= 2 ? (
          <section className="surface-card overflow-hidden rounded-2xl" aria-labelledby="comparison-matrix">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-faint px-4 py-3 sm:px-5">
              <h2 id="comparison-matrix" className="m-0 text-sm font-bold text-ink">
                {t("compare.matrixTitle")}
              </h2>
              <span className="text-xs text-ink-muted md:hidden">
                {t("compare.scrollHint")}
              </span>
            </div>
            <div
              className="relative overflow-x-auto focus-visible:outline-offset-[-2px]"
              role="region"
              aria-labelledby="comparison-matrix"
              tabIndex={0}
            >
              <table className="w-full min-w-[680px] table-fixed border-separate border-spacing-0 text-left">
                <thead>
                  <tr className="bg-well">
                    <th scope="col" className={`${ROW_LABEL} w-28 border-b border-ink-faint align-top sm:w-40`}>
                      {t("compare.metric")}
                    </th>
                    {entries.map((entry) => {
                      const displayName = entry.item.displayName?.trim() || entry.item.name;
                      return (
                        <th scope="col" key={entry.item.slug} className="border-b border-l border-ink-faint p-3 align-top">
                          <div className="flex items-start justify-between gap-2">
                            <Link
                              to={localizePath(`/software/${encodeURIComponent(entry.item.slug)}`)}
                              className="flex items-center gap-2.5 group min-w-0"
                            >
                              <ProjectAvatar
                                repositoryUrl={entry.item.repositoryUrl}
                                avatarUrl={entry.item.avatarUrl}
                                avatarProxyUrl={entry.item.avatarProxyUrl}
                                name={displayName}
                                className="size-9 p-1 shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-base font-bold text-ink group-hover:text-signal-hover transition-colors truncate">
                                  {displayName}
                                </div>
                                <div className="font-mono text-xs text-ink-muted truncate">{entry.item.version}</div>
                              </div>
                            </Link>
                            <button
                              type="button"
                              onClick={() => removeSlug(entry.item.slug)}
                              className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
                              aria-label={t("compare.removeAria", { name: displayName })}
                            >
                              <X size={14} />
                            </button>
                          </div>
                          <p className="mt-2 mb-2 text-xs font-normal text-ink-muted line-clamp-1">
                            {entry.item.summary}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button asChild size="xs">
                              <Link to={localizePath(`/software/${encodeURIComponent(entry.item.slug)}`)}>
                                {t("compare.details")}
                              </Link>
                            </Button>
                            <Button asChild size="xs" variant="secondary">
                              <a
                                href={buildDownloadHref(entry.item.slug, "official")}
                                target="_blank"
                                rel="nofollow noopener noreferrer"
                              >
                                <span>{t("compare.official")}</span>
                                <ArrowUpRight size={12} />
                              </a>
                            </Button>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="bg-paper text-sm [&>tr+tr>*]:border-t [&>tr+tr>*]:border-ink-faint">
                  <tr>
                    <th scope="row" className={ROW_LABEL}>
                      GitHub Stars
                    </th>
                    {entries.map((entry) => {
                      const isLeader = maxStars > 0 && entry.item.stars === maxStars;
                      return (
                        <td key={entry.item.slug} className="p-4 border-l border-ink-faint">
                          <div className="inline-flex items-center gap-1.5 font-mono tabular-nums font-bold text-ink">
                            <Star size={14} className="text-star fill-star" />
                            <span>{entry.item.stars > 0 ? formatExactNumber(entry.item.stars) : "—"}</span>
                            {isLeader && (
                              <Badge variant="verified" className="ml-1 text-[10px]">
                                {t("common.top")}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-well" aria-hidden="true">
                            <div
                              className={`h-full rounded-full ${isLeader ? "bg-star" : "bg-ink-muted/55"}`}
                              style={{ width: `${maxStars > 0 ? (entry.item.stars / maxStars) * 100 : 0}%` }}
                            />
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <th scope="row" className={ROW_LABEL}>
                      {t("compare.trendTitle")}
                    </th>
                    {entries.map((entry) => {
                      const isHot = maxWeekly > 0 && entry.weeklyClicks === maxWeekly;
                      return (
                        <td key={entry.item.slug} className="p-4 border-l border-ink-faint font-mono tabular-nums text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 font-semibold text-ink">
                              <Flame size={13} className="text-signal-hover" />
                              {t("compare.weeklyClicks", { count: formatExactNumber(entry.weeklyClicks) })}
                            </span>
                            <span className="text-ink-muted">
                              · {t("compare.totalClicks", { count: formatExactNumber(entry.item.clickCount) })}
                            </span>
                            {isHot && (
                              <Badge className="bg-signal-bg text-signal-hover border-signal/35 text-[10px]">
                                {t("common.hot")}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-well" aria-hidden="true">
                            <div
                              className={`h-full rounded-full ${isHot ? "bg-signal" : "bg-ink-muted/55"}`}
                              style={{ width: `${maxWeekly > 0 ? (entry.weeklyClicks / maxWeekly) * 100 : 0}%` }}
                            />
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <th scope="row" className={ROW_LABEL}>
                      {t("compare.categoryTags")}
                    </th>
                    {entries.map((entry) => (
                      <td key={entry.item.slug} className="p-4 border-l border-ink-faint">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge>{getCategoryLabel(entry.item.category, locale)}</Badge>
                          {(entry.item.tags ?? []).slice(0, 4).map((tag) => (
                            <Badge key={tag} variant="mono" className="text-[11px]">
                              #{getTagLabel(tag, locale)}
                            </Badge>
                          ))}
                        </div>
                      </td>
                    ))}
                  </tr>

                  <tr>
                    <th scope="row" className={ROW_LABEL}>
                      {t("compare.interface")}
                    </th>
                    {entries.map(({ item }) => {
                      const type = detectSoftwareInterface(item);
                      return (
                        <td key={item.slug} className="border-l border-ink-faint p-4">
                          {type ? (
                            <InterfaceBadge type={type} verbose />
                          ) : (
                            <span className="text-xs text-ink-muted">{t("compare.unspecified")}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <th scope="row" className={ROW_LABEL}>
                      {t("compare.lastPush")}
                    </th>
                    {entries.map((entry) => (
                      <td key={entry.item.slug} className="p-4 border-l border-ink-faint font-mono text-xs text-ink">
                        {formatRelativeTime(entry.item.pushedAt, locale) || t("compare.activelyMaintained")}
                      </td>
                    ))}
                  </tr>

                  <tr>
                    <th scope="row" className={ROW_LABEL}>
                      {t("compare.license")}
                    </th>
                    {entries.map((entry) => (
                      <td key={entry.item.slug} className="p-4 border-l border-ink-faint font-mono text-xs text-ink">
                        {cleanLicense(entry.item.license, locale)}
                      </td>
                    ))}
                  </tr>

                  <tr>
                    <th scope="row" className={ROW_LABEL}>
                      {t("compare.installerFormats")}
                    </th>
                    {entries.map((entry) => {
                      const formats = Array.from(new Set(entry.packages.map((p) => p.format).filter(Boolean)));
                      return (
                        <td key={entry.item.slug} className="p-4 border-l border-ink-faint font-mono text-xs text-ink">
                          {entry.packages.length > 0 ? (
                            <div className="flex flex-col gap-1">
                              <span>{formats.join(" / ") || t("compare.officialBuilds")}</span>
                              <span className="text-ink-muted">
                                {t("compare.platformBuildsCount", { count: entry.packages.length })}
                              </span>
                            </div>
                          ) : (
                            <span className="text-ink-muted">
                              {t("compare.seeGithubReleases")}
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <th scope="row" className={ROW_LABEL}>
                      {t("compare.supportedPlatforms")}
                    </th>
                    {entries.map(({ item }) => {
                      const platforms = parsePlatforms(item.platform);
                      return (
                        <td key={item.slug} className="border-l border-ink-faint p-4">
                          <div className="flex flex-wrap gap-1.5">
                            {PLATFORM_MATRIX.map((platform) => {
                              const supported = platforms.some((p) => p.key === platform);
                              return (
                                <span
                                  key={platform}
                                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${
                                    supported
                                      ? "border-verified/35 bg-verified-bg text-verified-text"
                                      : "border-ink-faint bg-well/60 text-ink-muted/50 line-through"
                                  }`}
                                >
                                  {supported && <Check size={11} aria-hidden="true" />}
                                  <span className="sr-only">
                                    {supported ? t("compare.supportedLabel") : t("compare.notListedLabel")}{" "}
                                  </span>
                                  {platform}
                                </span>
                              );
                            })}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        ) : (
          <section className="surface-card flex flex-col gap-4 rounded-2xl p-4 sm:p-6">
            <div>
              <h2 className="m-0 text-sm font-bold text-ink">
                {selectedSlugs.length === 1
                  ? t("compare.pickOneMoreTitle")
                  : t("compare.suggestedTitle")}
              </h2>
              {presetPairs.length === 0 && (
                <p className="mb-0 mt-1.5 text-xs text-ink-muted">
                  {t("compare.emptyPairsHint")}
                </p>
              )}
            </div>

            {presetPairs.length > 0 && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {presetPairs.map(([a, b]) => (
                  <Link
                    key={`${a.slug}-${b.slug}`}
                    to={buildCompareHref([a.slug, b.slug], locale)}
                    className="channel-key grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-xl p-3"
                  >
                    {[a, b].map((item, index) => {
                      const itemName = item.displayName?.trim() || item.name;
                      return (
                        <div
                          key={item.slug}
                          className={`flex min-w-0 items-center gap-2 ${index === 1 ? "col-start-3 row-start-1" : ""}`}
                        >
                          <ProjectAvatar {...item} name={itemName} className="size-8 shrink-0 p-1" />
                          <div className="min-w-0">
                            <span className="block truncate text-xs font-semibold text-ink" title={itemName}>
                              {itemName}
                            </span>
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-muted">
                              <Star size={11} className="fill-star text-star" aria-hidden="true" />
                              {formatStarCount(item.stars)}
                              <span className="sr-only"> Stars</span>
                            </span>
                          </div>
                        </div>
                      );
                    })}
                    <span className="col-start-2 row-start-1 font-mono text-xs text-ink-muted" aria-hidden="true">
                      vs
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
