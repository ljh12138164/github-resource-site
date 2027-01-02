import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Maximize2,
  Package,
  Scale,
  ShieldCheck,
  Star,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Link, useLocation, useParams } from "react-router-dom";
import type { InferResponseType } from "hono/client";
import { isChineseLocale, localizePathname, type SupportedLocale } from "@openpick/shared/i18n";
import { evaluateMaintenance } from "@openpick/shared/selection";
import { getCategoryLabel, type CollectionKind, type InstallChannel, type SoftwareListItem, type SoftwarePackage } from "@openpick/shared/software";
import { formatLicenseText, formatPlatformText, getTagLabel } from "@openpick/shared/taxonomy-i18n";
import { DownloadGuide } from "../components/DownloadGuide.tsx";
import { MarkdownActions } from "../components/MarkdownActions.tsx";
import { imageReferrerPolicy, ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { ReadmeViewer } from "../components/ReadmeViewer.tsx";
import { InterfaceBadge, SoftwareCard } from "../components/SoftwareCard.tsx";
import { getStarTrendRepositoryPath, StarTrend } from "../components/StarTrend.tsx";
import { StreamingSummary } from "../components/StreamingSummary.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { api } from "../lib/api.ts";
import { useCompare } from "../lib/compare.tsx";
import { useInstallPack } from "../lib/installPackStore.ts";
import {
  detectClientDevice,
  matchPackagesForDevice,
  platformMatchesDevice,
  type DetectedDevice,
} from "../lib/device.ts";
import {
  buildDownloadHref,
  umamiDownloadProps,
} from "../lib/download.ts";
import { responseError } from "../lib/errors.ts";
import {
  detectSoftwareInterface,
  formatExactNumber,
  formatRelativeTime,
  formatStarCount,
  parsePlatforms,
} from "../lib/format.ts";
import { useLocale } from "../lib/locale.tsx";
import { applyDetailSeo, buildCatalogUrl, buildDetailFaqItems, getSiteDefaultTitle } from "../lib/seo.ts";
import { useInitialData, type CuratedComparisonLink } from "../lib/ssr-data.ts";
import { indexedLicenseName, publicGitHubRepository } from "../lib/software-provenance.ts";

type DetailResponse = InferResponseType<(typeof api.api.software)[":slug"]["$get"], 200>;
type Item = DetailResponse["item"];

function relatedReason(
  item: Item,
  entry: SoftwareListItem,
  platforms: ReturnType<typeof parsePlatforms>,
  locale: SupportedLocale,
  t: TFunction,
) {
  const isZh = isChineseLocale(locale);
  const sharedTags = entry.tags
    .filter((tag) => item.tags.includes(tag))
    .slice(0, 2)
    .map((tag) => getTagLabel(tag, locale));
  const entryPlatforms = new Set(parsePlatforms(entry.platform).map(({ key }) => key));
  const sharedPlatforms = platforms.filter(({ key }) => entryPlatforms.has(key));
  return [
    sharedTags.length
      ? t("detail.sharedTags", { tags: sharedTags.join(isZh ? "、" : ", ") })
      : t("detail.sameCategory", { category: getCategoryLabel(item.category, locale) }),
    sharedPlatforms.length
      ? t("detail.sharedPlatforms", {
          platforms: sharedPlatforms.map(({ key }) => key).join(" / "),
        })
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function formatIsoDate(value: string | null | undefined): string {
  if (!value) return "";
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

export default function Detail() {
  const { slug = "" } = useParams();
  const location = useLocation();
  const { t } = useTranslation();
  const { locale, localizePath } = useLocale();
  const fromSearch =
    location.state &&
    typeof location.state === "object" &&
    "fromSearch" in location.state &&
    typeof location.state.fromSearch === "string"
      ? location.state.fromSearch
      : "";

  const initialData = useInitialData();
  const matchedDetail =
    initialData?.route === "detail" && initialData.item.slug === slug && initialData.locale === locale
      ? initialData
      : null;
  const matchedNotFound =
    initialData?.route === "not-found" && initialData.pathname === location.pathname && initialData.locale === locale;

  const [item, setItem] = useState<Item | null>(() => (matchedDetail?.item as Item | undefined) ?? null);
  const [packages, setPackages] = useState<SoftwarePackage[]>(() => matchedDetail?.packages ?? []);
  const [allPackages, setAllPackages] = useState<SoftwarePackage[]>(() => matchedDetail?.allPackages ?? matchedDetail?.packages ?? []);
  const [installChannels, setInstallChannels] = useState<InstallChannel[]>(
    () => ((matchedDetail as { installChannels?: InstallChannel[] } | null)?.installChannels ?? []),
  );
  const { has: isInPack, toggle: togglePackItem } = useInstallPack();
  const [memberCollections, setMemberCollections] = useState<Array<{ slug: string; title: string; kind: CollectionKind }>>(() => matchedDetail?.collections ?? []);
  const [memberComparisons, setMemberComparisons] = useState<CuratedComparisonLink[]>(() => matchedDetail?.curatedComparisons ?? []);
  const [aiSummaryHtml, setAiSummaryHtml] = useState<string>(() => matchedDetail?.aiSummaryHtml ?? "");
  const [readmeHtml, setReadmeHtml] = useState<string>(() => matchedDetail?.readmeHtml ?? "");
  const [releaseNotesSummaryHtml, setReleaseNotesSummaryHtml] = useState<string>(
    () => matchedDetail?.releaseNotesSummaryHtml ?? "",
  );
  const [releaseNotesHtml, setReleaseNotesHtml] = useState<string>(() => matchedDetail?.releaseNotesHtml ?? "");
  const [rawReleaseNotesOpen, setRawReleaseNotesOpen] = useState(false);
  const { isSelected: isCompareSelected, toggleItem: toggleCompareItem } = useCompare();
  const [contentTab, setContentTab] = useState<"summary" | "readme">(() =>
    matchedDetail?.aiSummaryHtml ? "summary" : "readme",
  );
  const [osTab, setOsTab] = useState<string>("all");
  const [packagesOpen, setPackagesOpen] = useState<boolean>(() => {
    return true;
  });
  const [related, setRelated] = useState<SoftwareListItem[]>(() => matchedDetail?.related ?? []);
  const [device, setDevice] = useState<DetectedDevice | null>(null);
  const [error, setError] = useState(() =>
    matchedNotFound ? t("detail.notFound") : "",
  );
  const [loading, setLoading] = useState(!matchedDetail && !matchedNotFound);
  const [copiedKey, setCopiedKey] = useState<string>("");
  const [snapshotProxyFailed, setSnapshotProxyFailed] = useState(false);
  const [snapshotBroken, setSnapshotBroken] = useState(false);
  const [stickyBarVisible, setStickyBarVisible] = useState(false);

  const heroCardRef = useRef<HTMLDivElement>(null);
  const downloadsSectionRef = useRef<HTMLDivElement>(null);
  const snapshotDialogRef = useRef<HTMLDialogElement>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  const hydratedKeyRef = useRef<string>(
    matchedDetail || matchedNotFound ? `${slug}:${locale}` : "",
  );

  // Reset scroll when switching projects while preserving direct section links.
  useEffect(() => {
    snapshotDialogRef.current?.close();
    if (!window.location.hash) window.scrollTo({ top: 0, behavior: "instant" });
    setSnapshotProxyFailed(false);
    setSnapshotBroken(false);
  }, [slug]);

  useEffect(() => {
    let active = true;
    void detectClientDevice(locale).then((detected) => {
      if (active) setDevice(detected);
    });
    return () => {
      active = false;
    };
  }, [locale]);

  useEffect(() => {
    setStickyBarVisible(false);
    const el = heroCardRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setStickyBarVisible(!entry.isIntersecting);
      },
      { rootMargin: "-60px 0px 0px 0px", threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [item?.slug, loading]);

  useEffect(() => {
    const loadKey = `${slug}:${locale}`;
    if (hydratedKeyRef.current === loadKey) {
      hydratedKeyRef.current = "";
      if (matchedDetail) {
        applyDetailSeo(matchedDetail.item, matchedDetail.packages, locale);
      }
      return () => {
        document.title = getSiteDefaultTitle(locale);
        window.clearTimeout(copyTimer.current);
      };
    }
    hydratedKeyRef.current = "";

    let cancelled = false;
    setLoading(true);
    setError("");
    setItem(null);
    setPackages([]);
    setAllPackages([]);
    setInstallChannels([]);
    setMemberCollections([]);
    setMemberComparisons([]);
    setAiSummaryHtml("");
    setReadmeHtml("");
    setReleaseNotesSummaryHtml("");
    setReleaseNotesHtml("");
    setRawReleaseNotesOpen(false);
    setOsTab("all");
    setPackagesOpen(true);
    setRelated([]);
    setCopiedKey("");

    async function load() {
      try {
        const response = await api.api.software[":slug"].$get({
          param: { slug },
          query: { lang: locale },
        });
        if (!response.ok) throw new Error(await responseError(response, locale));
        const data = await response.json();
        if (!cancelled) {
          setItem(data.item);
          const loadedPkgs = (data.packages ?? []) as SoftwarePackage[];
          const loadedAllPkgs = ((data as { allPackages?: SoftwarePackage[] }).allPackages ?? loadedPkgs) as SoftwarePackage[];
          setPackages(loadedPkgs);
          setAllPackages(loadedAllPkgs);
          setInstallChannels(((data as { installChannels?: InstallChannel[] }).installChannels ?? []));
          setMemberCollections(((data as { collections?: Array<{ slug: string; title: string; kind: CollectionKind }> }).collections ?? []));
          setMemberComparisons(((data as { curatedComparisons?: CuratedComparisonLink[] }).curatedComparisons ?? []));
          setAiSummaryHtml(data.aiSummaryHtml ?? "");
          setReadmeHtml(data.readmeHtml ?? "");
          setReleaseNotesSummaryHtml(data.releaseNotesSummaryHtml ?? "");
          setReleaseNotesHtml(data.releaseNotesHtml ?? "");
          setContentTab(data.aiSummaryHtml ? "summary" : "readme");
          setPackagesOpen(true);
          setRelated(data.related ?? []);
          applyDetailSeo(data.item, loadedPkgs, locale);
        }
      } catch (reason) {
        if (!cancelled) {
          setError(
            reason instanceof Error
              ? reason.message
              : t("detail.loadFailed"),
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
      document.title = getSiteDefaultTitle(locale);
      window.clearTimeout(copyTimer.current);
    };
  }, [slug, locale, matchedDetail, t]);

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedKey(""), 2000);
    } catch {
      // Ignore clipboard failures on non-HTTPS origins.
    }
  }

  function recordLocalClick() {
    setItem((prev) => (prev ? { ...prev, clickCount: prev.clickCount + 1 } : prev));
  }

  function jumpToDownloads() {
    window.requestAnimationFrame(() => {
      downloadsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  const latestVersionPackages = useMemo(() => {
    const source = allPackages.length > 0 ? allPackages : packages;
    if (!item?.version) return source;
    const exact = source.filter((p) => p.version === item.version);
    return exact.length > 0 ? exact : source;
  }, [allPackages, packages, item]);

  const recommendedPackages = useMemo(
    () => (device ? matchPackagesForDevice(latestVersionPackages, device) : []),
    [latestVersionPackages, device],
  );

  const recommendedIdSet = useMemo(
    () => new Set(recommendedPackages.map((p) => p.id)),
    [recommendedPackages],
  );

  const availableOsTabs = useMemo(() => {
    const set = new Set<string>();
    for (const pkg of latestVersionPackages) set.add(pkg.os);
    const list = Array.from(set);
    if (device && device.os !== "Unknown") {
      list.sort((a, b) => (a === device.os ? -1 : b === device.os ? 1 : 0));
    }
    return list;
  }, [latestVersionPackages, device]);

  const filteredPackages = useMemo(() => {
    const base = osTab === "all" ? latestVersionPackages : latestVersionPackages.filter((p) => p.os === osTab);
    if (recommendedIdSet.size === 0) return base;
    return [...base].sort((a, b) => {
      const aRec = recommendedIdSet.has(a.id) ? 0 : 1;
      const bRec = recommendedIdSet.has(b.id) ? 0 : 1;
      return aRec - bRec;
    });
  }, [latestVersionPackages, osTab, recommendedIdSet]);



  const parsedPlatforms = useMemo(() => (item ? parsePlatforms(item.platform) : []), [item]);
  const interfaceType = useMemo(() => (item ? detectSoftwareInterface(item) : null), [item]);
  const starTrendRepositoryPath = item ? getStarTrendRepositoryPath(item.repositoryUrl) : null;
  const pushedLabel = formatRelativeTime(item?.pushedAt, locale);
  const verifiedDate = formatIsoDate(item?.contentModifiedAt);
  const usingSnapshotProxy = Boolean(item?.previewProxyUrl && !snapshotProxyFailed);
  const snapshotSrc = usingSnapshotProxy ? item?.previewProxyUrl : item?.previewImageUrl;
  const hasSnapshot = Boolean(snapshotSrc && !snapshotBroken);
  const primaryRecommendedPkg = recommendedPackages[0] ?? null;
  const displayName = item?.displayName?.trim() || item?.name || "";
  const license = item && indexedLicenseName(item.license);
  const repository = item && publicGitHubRepository(item.repositoryUrl);

  return (
    <div className="bg-paper">
      {/* Sticky Mini Action Bar */}
      {item && (
        <div
          className={`fixed top-[58px] left-0 right-0 z-30 site-header border-b border-ink-faint transition-[transform,opacity] duration-200 motion-reduce:transition-none ${
            stickyBarVisible
              ? "translate-y-0 opacity-100 pointer-events-auto"
              : "-translate-y-2 opacity-0 pointer-events-none"
          }`}
          aria-hidden={!stickyBarVisible}
          inert={!stickyBarVisible}
        >
          <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 h-12 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <ProjectAvatar
                repositoryUrl={item.repositoryUrl}
                avatarUrl={item.avatarUrl}
                avatarProxyUrl={item.avatarProxyUrl}
                name={displayName}
                className="w-7 h-7 p-0.5 rounded-lg shrink-0"
              />
              <span className="font-bold text-sm text-ink truncate">{displayName}</span>
              {interfaceType && <InterfaceBadge type={interfaceType} className="hidden sm:inline-flex" />}
              <Badge variant="mono" className="hidden sm:inline-flex">
                {item.version}
              </Badge>
              {item.stars > 0 && (
                <span className="hidden md:inline-flex items-center gap-1 font-mono tabular-nums text-xs text-ink-muted">
                  <Star size={12} className="text-star fill-star" />
                  {formatStarCount(item.stars)}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button type="button" size="xs" onClick={jumpToDownloads}>
                <Download size={13} />
                <span>
                  {packages.length > 0
                    ? t("detail.stickyDownloadsCount", { count: packages.length })
                    : t("detail.stickyDownload")}
                </span>
              </Button>
              <Button type="button" variant="secondary" size="xs" onClick={jumpToDownloads}>
                <span>{t("detail.allBuilds")}</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-6">
        {/* Clean Breadcrumb Navigation */}
        <nav
          className="flex flex-wrap items-center justify-between gap-3 pb-5"
          aria-label={t("detail.breadcrumbAria")}
        >
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
            <Link
              to={localizePath(`/catalog${fromSearch}`)}
              className="inline-flex items-center gap-1 font-medium text-ink-muted hover:text-ink transition-colors"
            >
              <ArrowLeft size={14} />
              <span>{t("detail.catalogLink")}</span>
            </Link>
            {item && (
              <>
                <ChevronRight size={13} className="opacity-50" />
                <Link
                  to={buildCatalogUrl("", { category: item.category }, locale)}
                  className="hover:text-ink transition-colors"
                >
                  {getCategoryLabel(item.category, locale)}
                </Link>
                <ChevronRight size={13} className="opacity-50" />
                <span className="text-ink font-medium">{displayName}</span>
              </>
            )}
          </div>

          {item && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  toggleCompareItem({
                    slug: item.slug,
                    name: displayName,
                    category: item.category,
                    repositoryUrl: item.repositoryUrl,
                    avatarUrl: item.avatarUrl,
                    avatarProxyUrl: item.avatarProxyUrl,
                  })
                }
                aria-pressed={isCompareSelected(item.slug)}
                data-active={isCompareSelected(item.slug)}
                className={`channel-key inline-flex h-8 items-center gap-1.5 px-3 rounded-lg text-xs font-medium cursor-pointer ${
                  isCompareSelected(item.slug) ? "text-signal-hover" : "text-ink-muted hover:text-ink"
                }`}
              >
                {isCompareSelected(item.slug) ? <Check size={13} /> : <Scale size={13} />}
                <span>
                  {isCompareSelected(item.slug)
                    ? t("detail.inCompare")
                    : t("detail.compare")}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void copyText(window.location.href, "page-url")}
                className="keycap-secondary inline-flex h-8 items-center gap-1.5 px-3 rounded-lg text-xs font-medium text-ink-muted hover:text-ink cursor-pointer"
              >
                {copiedKey === "page-url" ? (
                  <>
                    <Check size={13} className="text-verified-text" />
                    <span className="text-verified-text">{t("detail.copiedLink")}</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} />
                    <span>{t("detail.copyLink")}</span>
                  </>
                )}
              </button>
              <MarkdownActions
                locale={locale}
                localizedPath={localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale)}
                aiPromptBody={`${displayName} (${item.version})\n${item.summary}\n${formatPlatformText(item.platform, locale)} · ${formatLicenseText(item.license, locale)}\n${item.repositoryUrl}`}
              />
            </div>
          )}
        </nav>

        {loading ? (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6" role="status">
            <div className="surface-card rounded-2xl p-6 h-[280px] animate-pulse" />
            <div className="surface-card rounded-2xl p-5 h-[280px] animate-pulse" />
          </div>
        ) : error ? (
          <Card className="flex flex-wrap items-center justify-between gap-4 p-6 text-sm font-medium text-ink" role="alert">
            <span>{error}</span>
            <Button asChild variant="outline" size="sm">
              <Link to={localizePath("/catalog")}>
                {t("detail.backToCatalog")}
              </Link>
            </Button>
          </Card>
        ) : (
          item && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_316px] gap-6 items-start">
                {/* Main Left Column */}
                <div className="flex flex-col gap-5 min-w-0">
                  <div ref={heroCardRef}>
                    <section
                      className="surface-card rounded-2xl p-6 max-[720px]:p-4 flex flex-col gap-5"
                      aria-labelledby="detail-heading"
                    >
                      <div className="flex items-start gap-4">
                        <ProjectAvatar
                          key={item.repositoryUrl}
                          repositoryUrl={item.repositoryUrl}
                          avatarUrl={item.avatarUrl}
                          avatarProxyUrl={item.avatarProxyUrl}
                          name={displayName}
                          eager
                          className="shrink-0 w-15 h-15 p-2 max-[720px]:w-12 max-[720px]:h-12"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h1 id="detail-heading" className="detail-title m-0 font-bold text-ink [overflow-wrap:anywhere]">
                              {displayName}
                            </h1>
                            {interfaceType && <InterfaceBadge type={interfaceType} verbose />}
                            <Badge variant="mono">{item.version}</Badge>
                            <Link to={buildCatalogUrl("", { category: item.category }, locale)}>
                              <Badge className="hover:border-border-hover hover:text-ink">
                                {getCategoryLabel(item.category, locale)}
                              </Badge>
                            </Link>
                          </div>

                          <p className="mt-2 mb-0 text-[15px] leading-[1.68] text-ink-muted">
                            {item.summary}
                          </p>

                          {(parsedPlatforms.length > 0 || license || repository || verifiedDate) && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              {parsedPlatforms.map((plat) => (
                                <Link
                                  key={plat.key}
                                  to={localizePath(`/catalog?platform=${encodeURIComponent(plat.key)}`)}
                                  className="px-2 py-0.5 rounded-md border border-ink-faint bg-well font-mono text-[11px] text-ink-muted hover:border-border-hover hover:text-ink transition-colors"
                                >
                                  {plat.key}
                                </Link>
                              ))}
                              {license && (
                                <span className="px-2 py-0.5 rounded-md border border-ink-faint bg-well font-mono text-[11px] text-ink-muted">
                                  {formatLicenseText(license, locale)}
                                </span>
                              )}
                              {repository && (
                                <a
                                  href={repository}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[11px] text-ink-muted hover:text-signal-hover"
                                >
                                  {t("detail.sourceRepo")}
                                  <ArrowUpRight size={12} aria-hidden="true" />
                                </a>
                              )}
                              {verifiedDate && (
                                <span className="ml-1 inline-flex items-center gap-1 font-mono text-[11px] text-ink-muted">
                                  <ShieldCheck size={12} className="text-verified-text shrink-0" aria-hidden="true" />
                                  <span>
                                    {t("detail.syncedDate", { date: verifiedDate })}
                                  </span>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Primary Action Bar */}
                      <div className="pt-4 border-t border-ink-faint flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <>
                            <Button type="button" size="sm" onClick={jumpToDownloads}>
                              <Download size={14} />
                              <span>{t("detail.downloadReleases")}</span>
                            </Button>
                            <Button asChild variant="secondary" size="sm">
                              <a
                                href={buildDownloadHref(item.slug, "official")}
                                target="_blank"
                                rel="nofollow noopener noreferrer"
                                onClick={recordLocalClick}
                                {...umamiDownloadProps(item.slug, "official", "hero")}
                              >
                                <span>{t("common.githubRelease")}</span>
                                <ExternalLink size={13} />
                              </a>
                            </Button>
                            <Button
                              type="button"
                              variant={isInPack(item.slug) ? "default" : "secondary"}
                              size="sm"
                              aria-pressed={isInPack(item.slug)}
                              onClick={() => togglePackItem({ slug: item.slug, name: displayName })}
                            >
                              {isInPack(item.slug) ? <Check size={14} aria-hidden="true" /> : <Package size={14} aria-hidden="true" />}
                              <span>
                                {isInPack(item.slug)
                                  ? isChineseLocale(locale)
                                    ? "已在装机清单"
                                    : "In Install Pack"
                                  : isChineseLocale(locale)
                                    ? "加入装机清单"
                                    : "Add to Pack"}
                              </span>
                            </Button>
                          </>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                          {device && device.os !== "Unknown" && recommendedPackages.length > 0 ? (
                            <span className="inline-flex items-center gap-1.5">
                              <span>{t("detail.detected")}</span>
                              <Badge variant="mono" className="text-signal-hover border-signal/35 bg-signal-bg">
                                {device.label}
                              </Badge>
                            </span>
                          ) : packages.length > 0 ? (
                            <span className="inline-flex items-center gap-1 font-mono">
                              <Package size={13} />
                              <span>
                                {packages.length === 1
                                  ? t("detail.packageCountSingular", { count: packages.length })
                                  : t("detail.packageCountPlural", { count: packages.length })}
                              </span>
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {installChannels.length > 0 && (
                        <div className="mt-3 pt-3 border-t border-ink-faint space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                              <ShieldCheck size={13} aria-hidden="true" />
                              <span>
                                {isChineseLocale(locale)
                                  ? "官方源已校验一键安装命令"
                                  : "Official-Registry Verified Install Commands"}
                              </span>
                            </span>
                            <Link
                              to={localizePath(`/pack?apps=${encodeURIComponent(item.slug)}`)}
                              className="text-signal-hover hover:underline"
                            >
                              {isChineseLocale(locale) ? "打开装机清单 →" : "Open Pack →"}
                            </Link>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {installChannels.map((ch) => (
                              <div
                                key={ch.manager}
                                className="flex items-center justify-between gap-2 rounded-xl border border-ink-faint bg-well px-3 py-2 text-xs"
                              >
                                <code className="truncate font-mono text-ink" title={ch.command}>
                                  {ch.command}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => void copyText(ch.command, `ch:${ch.manager}`)}
                                  className="shrink-0 min-h-8 min-w-8 inline-flex items-center justify-center rounded-md text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
                                  aria-label={`Copy ${ch.command}`}
                                >
                                  {copiedKey === `ch:${ch.manager}` ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                                </button>
                              </div>
                            ))}
                          </div>
                          <span className="sr-only" role="status" aria-live="polite">
                            {copiedKey.startsWith("ch:") ? (isChineseLocale(locale) ? "已复制安装命令" : "Install command copied") : ""}
                          </span>
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Content Card: AI Summary (Streaming on 1st visit per slug+locale) & Original README */}
                  <Card className="p-6 max-[720px]:p-4">
                    <div className="pb-4 mb-5 border-b border-ink-faint flex flex-wrap items-center justify-between gap-3">
                      <div
                        className="inline-flex flex-wrap items-center gap-1.5"
                        role="tablist"
                        aria-label={t("detail.overviewTabsAria")}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={contentTab === "summary"}
                          aria-controls="panel-summary"
                          data-active={contentTab === "summary"}
                          onClick={() => setContentTab("summary")}
                          className={`channel-key h-8 px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                            contentTab === "summary" ? "text-ink" : "text-ink-muted hover:text-ink"
                          }`}
                        >
                          {t("detail.tabSummary")}
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={contentTab === "readme"}
                          aria-controls="panel-readme"
                          data-active={contentTab === "readme"}
                          onClick={() => setContentTab("readme")}
                          className={`channel-key h-8 px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                            contentTab === "readme" ? "text-ink" : "text-ink-muted hover:text-ink"
                          }`}
                        >
                          {t("detail.tabReadme")}
                        </button>
                      </div>

                      <a
                        className="inline-flex items-center gap-1 text-xs font-mono text-ink-muted hover:text-signal-hover transition-colors"
                        href={item.repositoryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span>{t("detail.sourceRepo")}</span>
                        <ArrowUpRight size={13} />
                      </a>
                    </div>

                    <section
                      id="panel-summary"
                      role="tabpanel"
                      className={contentTab === "summary" ? "" : "hidden"}
                    >
                      <h2 className="sr-only">
                        {t("detail.summaryHeading", { name: displayName })}
                      </h2>
                      {aiSummaryHtml ? (
                        <div className="max-w-[70ch]">
                          <StreamingSummary
                            key={`${item.slug}:${locale}`}
                            slug={item.slug}
                            locale={locale}
                            html={aiSummaryHtml}
                            enabled={contentTab === "summary"}
                          />
                        </div>
                      ) : (
                        <div className="py-6 flex flex-col items-start gap-3 text-sm text-ink-muted">
                          <p className="m-0">
                            {t("detail.summaryPending")}
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setContentTab("readme")}
                          >
                            {t("detail.viewOriginalReadme")}
                          </Button>
                        </div>
                      )}
                    </section>

                    <section
                      id="panel-readme"
                      role="tabpanel"
                      className={contentTab === "readme" ? "" : "hidden"}
                    >
                      <h2 className="sr-only">
                        {t("detail.readmeHeading", { name: displayName })}
                      </h2>
                      <ReadmeViewer html={readmeHtml} />
                    </section>
                  </Card>

                  {starTrendRepositoryPath && (
                    <StarTrend key={`${item.slug}:${locale}`} repoPath={starTrendRepositoryPath} />
                  )}

                  {/* Software UI Snapshot Showcase */}
                  {hasSnapshot && (
                    <section
                      className="instrument-housing rack-ticks rounded-2xl overflow-hidden text-ink"
                      aria-label={t("detail.snapshotAria")}
                    >
                      <div
                        className="h-[2px] w-full shrink-0 bg-gradient-to-r from-transparent via-signal to-transparent opacity-80"
                        aria-hidden="true"
                      />
                      <div className="px-4 h-10 border-b border-ink-faint bg-well/90 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="led-dot !size-1.5 shrink-0" aria-hidden="true" />
                          <span className="truncate text-xs font-semibold text-ink">
                            {displayName} · {t("detail.previewLabel")}
                          </span>
                        </div>
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          onClick={() => snapshotDialogRef.current?.showModal()}
                          className="keycap-secondary inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-ink-muted hover:text-ink cursor-pointer shrink-0"
                        >
                          <Maximize2 size={11} />
                          <span>{t("detail.zoom")}</span>
                        </button>
                      </div>
                      <div className="p-3 bg-paper-dim/60">
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          onClick={() => snapshotDialogRef.current?.showModal()}
                          className="instrument-screen group block w-full aspect-[16/10] max-h-[460px] rounded-xl p-2.5 text-left cursor-zoom-in"
                          aria-label={t("detail.expandSnapshotAria", { name: displayName })}
                        >
                          <img
                            src={snapshotSrc}
                            alt={t("detail.snapshotAlt", { name: displayName })}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy={imageReferrerPolicy(snapshotSrc)}
                            onError={() => {
                              if (usingSnapshotProxy) {
                                setSnapshotProxyFailed(true);
                              } else {
                                setSnapshotBroken(true);
                              }
                            }}
                            className="block w-full h-full object-contain rounded-lg mx-auto transition-transform duration-300 group-hover:scale-[1.01]"
                          />
                        </button>
                      </div>
                    </section>
                  )}

                  {/* Release Notes / Changelog Card */}
                  {(releaseNotesSummaryHtml || releaseNotesHtml) && (
                    <Card
                      className="p-6 max-[720px]:p-4 flex flex-col gap-4"
                      aria-label={t("detail.releaseNotesAria")}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b border-ink-faint">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="m-0 text-base font-bold text-ink">
                            {t("detail.releaseHighlights")}
                          </h2>
                          <Badge variant="mono">{item.releaseNotesVersion || item.version}</Badge>
                          {releaseNotesSummaryHtml && (
                            <Badge className="bg-signal-bg text-signal-hover border-signal/35 text-[11px]">
                              {t("detail.aiHighlights")}
                            </Badge>
                          )}
                        </div>
                        {releaseNotesSummaryHtml && releaseNotesHtml && (
                          <button
                            type="button"
                            onClick={() => setRawReleaseNotesOpen((prev) => !prev)}
                            className="keycap-secondary inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs text-ink-muted hover:text-ink cursor-pointer"
                          >
                            <span>
                              {rawReleaseNotesOpen
                                ? t("detail.hideUpstreamNotes")
                                : t("detail.viewRawReleaseNotes")}
                            </span>
                            <ChevronDown
                              size={14}
                              className={`transition-transform duration-150 ${rawReleaseNotesOpen ? "rotate-180" : ""}`}
                            />
                          </button>
                        )}
                      </div>

                      {releaseNotesSummaryHtml ? (
                        <div className="max-w-[70ch]">
                          <ReadmeViewer html={releaseNotesSummaryHtml} />
                        </div>
                      ) : (
                        <div className="max-w-[70ch]">
                          <ReadmeViewer html={releaseNotesHtml} />
                        </div>
                      )}

                      {releaseNotesSummaryHtml && releaseNotesHtml && rawReleaseNotesOpen && (
                        <div className="pt-4 border-t border-ink-faint max-w-[70ch]">
                          <div className="mb-2 text-xs font-mono text-ink-muted">
                            {t("detail.upstreamReleaseNotes")}
                          </div>
                          <ReadmeViewer html={releaseNotesHtml} />
                        </div>
                      )}
                    </Card>
                  )}

                  {/* Lower Download Section */}
                  <div id="downloads" ref={downloadsSectionRef} className="scroll-mt-[120px]">
                    <section
                      className="surface-card rounded-2xl p-6 max-[720px]:p-4 flex flex-col gap-4"
                      aria-label={t("detail.downloadsAria")}
                    >
                      <div className="pb-3.5 border-b border-ink-faint flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                        <div className="flex items-center gap-2 min-w-0 max-w-full">
                          <h2 className="m-0 text-sm font-bold text-ink truncate">
                            {t("detail.downloadSectionTitle", { name: displayName })}
                          </h2>
                          {item.version && (
                            <Badge variant="mono" className="inline-block max-w-[40%] truncate" title={item.version}>
                              {item.version}
                            </Badge>
                          )}
                        </div>
                        <a
                          href={buildDownloadHref(item.slug, "official")}
                          target="_blank"
                          rel="nofollow noopener noreferrer"
                          onClick={recordLocalClick}
                          {...umamiDownloadProps(item.slug, "official", "header")}
                          className="inline-flex items-center gap-1 font-mono text-xs text-ink-muted hover:text-ink transition-colors shrink-0"
                        >
                          <span>GitHub Release</span>
                          <ExternalLink size={12} />
                        </a>
                      </div>

                      {primaryRecommendedPkg ? (
                        <div className="instrument-screen rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[13px] font-semibold text-ink break-all">
                              {primaryRecommendedPkg.fileName}
                            </span>
                            <Badge variant="mono">
                              {primaryRecommendedPkg.os} {primaryRecommendedPkg.arch || ""} · {primaryRecommendedPkg.format}
                            </Badge>
                            {primaryRecommendedPkg.sizeLabel && (
                              <span className="font-mono text-xs text-ink-muted">{primaryRecommendedPkg.sizeLabel}</span>
                            )}
                          </div>
                          <Button asChild size="sm">
                            <a
                              href={buildDownloadHref(item.slug, "official", primaryRecommendedPkg.id)}
                              target="_blank"
                              rel="nofollow noopener noreferrer"
                              onClick={recordLocalClick}
                              {...umamiDownloadProps(item.slug, "official", "recommend")}
                            >
                              <Download size={14} />
                              <span>
                                {t("detail.officialDownloadFormat", { format: primaryRecommendedPkg.format })}
                              </span>
                            </a>
                          </Button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2.5">
                          <Button asChild size="sm">
                            <a
                              href={buildDownloadHref(item.slug, "official")}
                              target="_blank"
                              rel="nofollow noopener noreferrer"
                              onClick={recordLocalClick}
                              {...umamiDownloadProps(item.slug, "official", "recommend")}
                            >
                              <Download size={14} />
                              <span>{t("detail.downloadOnGithub")}</span>
                              <ArrowUpRight size={14} />
                            </a>
                          </Button>
                        </div>
                      )}

                      {device &&
                        device.os !== "Unknown" &&
                        platformMatchesDevice(item.platform, device.os, item.supportedOs) === false &&
                        recommendedPackages.length === 0 && (
                          <div className="px-3.5 py-2.5 rounded-xl border border-signal/30 bg-signal-bg/60 text-xs leading-relaxed text-ink-muted">
                            <strong className="text-ink">{t("detail.platformNoteLabel")} </strong>
                            {t("detail.platformNoteFull", {
                              device: device.label,
                              name: displayName,
                              platform: formatPlatformText(item.platform, locale),
                            })}
                          </div>
                        )}

                      {/* Official Packages & SHA-256 List */}
                      {latestVersionPackages.length > 0 && (
                        <div className="pt-3 border-t border-ink-faint flex flex-col gap-3">
                          <button
                            type="button"
                            onClick={() => setPackagesOpen((prev) => !prev)}
                            aria-expanded={packagesOpen}
                            className="w-full flex items-center justify-between gap-2 text-left text-xs font-medium text-ink-muted hover:text-ink transition-colors cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Package size={13} className="text-signal shrink-0" aria-hidden="true" />
                              <span>
                                {t("detail.allOfficialBuilds", { count: latestVersionPackages.length })}
                              </span>
                            </span>
                            <ChevronDown
                              size={15}
                              className={`shrink-0 transition-transform duration-150 ${packagesOpen ? "rotate-180" : ""}`}
                              aria-hidden="true"
                            />
                          </button>

                          <div className={packagesOpen ? "flex flex-col gap-3" : "hidden"}>
                            {availableOsTabs.length > 1 && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  data-active={osTab === "all"}
                                  onClick={() => setOsTab("all")}
                                  className={`channel-key h-7 px-2.5 rounded-lg text-xs font-medium cursor-pointer ${
                                    osTab === "all" ? "text-ink font-semibold" : "text-ink-muted hover:text-ink"
                                  }`}
                                >
                                  {t("common.all")} ({latestVersionPackages.length})
                                </button>
                                {availableOsTabs.map((osName) => (
                                  <button
                                    key={osName}
                                    type="button"
                                    data-active={osTab === osName}
                                    onClick={() => setOsTab(osName)}
                                    className={`channel-key h-7 px-2.5 rounded-lg text-xs font-medium cursor-pointer ${
                                      osTab === osName ? "text-ink font-semibold" : "text-ink-muted hover:text-ink"
                                    }`}
                                  >
                                    {osName} ({latestVersionPackages.filter((p) => p.os === osName).length})
                                  </button>
                                ))}
                              </div>
                            )}

                            <div className="rack-scroll flex flex-col divide-y divide-ink-faint max-h-[420px] overflow-y-auto pr-1.5">
                              {filteredPackages.map((pkg) => {
                                const copyId = `pkg-${pkg.id}`;
                                const isRecommended = recommendedIdSet.has(pkg.id);
                                return (
                                  <div
                                    key={pkg.id}
                                    className="py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-sm"
                                  >
                                    <div className="min-w-0 flex flex-wrap items-center gap-2">
                                      {isRecommended && (
                                        <Badge className="bg-signal/15 text-signal-hover border-signal/35 text-[11px]">
                                          {t("detail.recommended")}
                                        </Badge>
                                      )}
                                      <span className="font-mono text-[13px] font-medium text-ink break-all">
                                        {pkg.fileName}
                                      </span>
                                      <span className="font-mono text-xs text-ink-muted">
                                        {pkg.os} {pkg.arch || ""} · {pkg.format}
                                        {pkg.sizeLabel ? ` · ${pkg.sizeLabel}` : ""}
                                      </span>
                                    </div>

                                    <div className="flex items-center gap-2.5 shrink-0 text-xs">
                                      {pkg.sha256 && (
                                        <button
                                          type="button"
                                          onClick={() => void copyText(pkg.sha256, copyId)}
                                          className="font-mono text-ink-muted hover:text-ink underline underline-offset-2 cursor-pointer"
                                          title={t("detail.copyShaTitle", { sha: pkg.sha256 })}
                                        >
                                          {copiedKey === copyId ? t("common.copied") : t("detail.shaButton")}
                                        </button>
                                      )}
                                      <Button asChild variant="secondary" size="xs">
                                        <a
                                          href={buildDownloadHref(item.slug, "official", pkg.id)}
                                          target="_blank"
                                          rel="nofollow noopener noreferrer"
                                          onClick={recordLocalClick}
                                          {...umamiDownloadProps(item.slug, "official", "list")}
                                        >
                                          {t("detail.downloadBtn")}
                                        </a>
                                      </Button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Visible FAQ Section synchronized with FAQPage JSON-LD */}
                  {(() => {
                    const faqItems = buildDetailFaqItems(item, packages, locale);
                    return (
                      <section aria-labelledby="detail-faq-heading">
                        <Card className="p-5 sm:p-6 flex flex-col gap-3">
                          <div className="pb-2.5 border-b border-ink-faint">
                            <h2 id="detail-faq-heading" className="m-0 text-base font-bold tracking-tight text-ink">
                              {t("detail.faqHeading", { name: displayName })}
                            </h2>
                          </div>
                          <dl className="m-0 divide-y divide-ink-faint">
                            {faqItems.map((faq) => (
                              <div key={faq.question} className="py-3 first:pt-1 last:pb-0 flex flex-col gap-1">
                                <dt className="text-sm font-semibold text-ink">{faq.question}</dt>
                                <dd className="m-0 text-xs leading-[1.7] text-ink-muted">{faq.answer}</dd>
                              </div>
                            ))}
                          </dl>
                        </Card>
                      </section>
                    );
                  })()}

                  {/* Crawlable backlinks to parent collections and curated comparisons */}
                  {(memberCollections.length > 0 || memberComparisons.length > 0) && (
                    <Card className="p-5 sm:p-6 flex flex-col gap-3">
                      {memberCollections.length > 0 && (
                        <div className="flex flex-col gap-2">
                          <h2 className="m-0 text-sm font-bold text-ink">
                            {isChineseLocale(locale) ? "所属专题与替代合集" : "Collections & Alternatives"}
                          </h2>
                          <div className="flex flex-wrap gap-2">
                            {memberCollections.map((col) => (
                              <Link
                                key={col.slug}
                                to={localizePath(`/collections/${encodeURIComponent(col.slug)}`)}
                                className="channel-key rounded-lg px-2.5 py-1.5 text-xs font-medium text-ink hover:text-signal-hover"
                              >
                                {col.title}
                              </Link>
                            ))}
                          </div>
                        </div>
                      )}
                      {memberComparisons.length > 0 && (
                        <div className="flex flex-col gap-2 pt-2 border-t border-ink-faint">
                          <h2 className="m-0 text-sm font-bold text-ink">
                            {isChineseLocale(locale) ? "精选横向对比" : "Curated Comparisons"}
                          </h2>
                          <div className="flex flex-col gap-2">
                            {memberComparisons.map((cmp) => (
                              <Link
                                key={cmp.href}
                                to={cmp.href}
                                className="channel-key rounded-lg px-3 py-2 text-xs text-ink hover:text-signal-hover flex flex-col gap-0.5"
                              >
                                <span className="font-semibold">{cmp.slugs.join(" vs ")}</span>
                                <span className="text-ink-muted">{cmp.guide}</span>
                              </Link>
                            ))}
                          </div>
                        </div>
                      )}
                    </Card>
                  )}

                  {/* Clean Topic Tags Section */}
                  {item.tags && item.tags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="text-xs font-semibold text-ink-muted">
                        {t("detail.topicsLabel")}
                      </span>
                      {item.tags.map((tag) => (
                        <Link key={tag} to={localizePath(`/catalog?tag=${encodeURIComponent(tag)}`)}>
                          <Badge className="hover:border-border-hover hover:text-ink">
                            #{getTagLabel(tag, locale)}
                          </Badge>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right Sticky Sidebar */}
                <aside className="flex flex-col gap-5 lg:sticky lg:top-[76px]">
                  <section className="surface-card rounded-2xl p-5 flex flex-col gap-5">
                    <div className="instrument-screen rounded-xl p-3.5">
                      <div className="flex items-center gap-2">
                        <Star size={19} className="text-star fill-star shrink-0" aria-hidden="true" />
                        <span className="font-mono tabular-nums text-2xl font-bold tracking-tight text-ink leading-none">
                          {item.stars > 0 ? formatExactNumber(item.stars) : "—"}
                        </span>
                      </div>
                      <div className="mt-1.5 font-mono text-[11px] text-ink-muted" suppressHydrationWarning>
                        GitHub Stars{pushedLabel ? ` · ${t("detail.activeAt", { date: pushedLabel })}` : ""}
                      </div>
                      {starTrendRepositoryPath && (
                        <a
                          href="#star-trend"
                          className="mt-2 inline-flex items-center gap-1 text-xs text-ink-muted hover:text-signal-hover transition-colors"
                        >
                          {t("detail.viewStarHistory")}{" "}
                          <ChevronDown size={13} aria-hidden="true" />
                        </a>
                      )}
                    </div>

                    <dl className="m-0 flex flex-col gap-2.5 text-xs">
                      {interfaceType && (
                        <div className="flex items-center">
                          <dt className="text-ink-muted shrink-0">{t("detail.metaInterface")}</dt>
                          <span className="leader-line" aria-hidden="true" />
                          <dd className="m-0 shrink-0">
                            <InterfaceBadge type={interfaceType} verbose />
                          </dd>
                        </div>
                      )}
                      <div className="flex items-center">
                        <dt className="text-ink-muted shrink-0">{t("detail.metaCategory")}</dt>
                        <span className="leader-line" aria-hidden="true" />
                        <dd className="m-0 font-semibold text-ink shrink-0">
                          <Link
                            className="hover:text-signal-hover transition-colors"
                            to={buildCatalogUrl("", { category: item.category }, locale)}
                          >
                            {getCategoryLabel(item.category, locale)}
                          </Link>
                        </dd>
                      </div>
                      <div className="flex items-center">
                        <dt className="text-ink-muted shrink-0">{t("detail.metaLicense")}</dt>
                        <span className="leader-line" aria-hidden="true" />
                        <dd className="m-0 font-mono text-ink shrink-0 max-w-[60%] truncate">
                          {formatLicenseText(item.license, locale)}
                        </dd>
                      </div>
                      {(() => {
                        const maint = evaluateMaintenance(item, item.asOf ?? new Date().toISOString());
                        return (
                          <>
                            {maint.archived === true && (
                              <div className="flex items-center">
                                <dt className="text-ink-muted shrink-0">{isChineseLocale(locale) ? "仓库状态" : "Repo status"}</dt>
                                <span className="leader-line" aria-hidden="true" />
                                <dd className="m-0 font-semibold text-signal-hover shrink-0">
                                  {isChineseLocale(locale) ? "已归档" : "Archived"}
                                </dd>
                              </div>
                            )}
                            {maint.pushedAt && (
                              <div className="flex items-center">
                                <dt className="text-ink-muted shrink-0">{isChineseLocale(locale) ? "最近推送" : "Last push"}</dt>
                                <span className="leader-line" aria-hidden="true" />
                                <dd className="m-0 font-mono text-ink shrink-0">
                                  <time dateTime={maint.pushedAt}>{maint.pushedAt.slice(0, 10)}</time>
                                  {maint.repoStale ? (isChineseLocale(locale) ? " (待复核)" : " (stale)") : ""}
                                </dd>
                              </div>
                            )}
                            {maint.releaseTag && (
                              <div className="flex items-center">
                                <dt className="text-ink-muted shrink-0">{isChineseLocale(locale) ? "最新正式版" : "Latest release"}</dt>
                                <span className="leader-line" aria-hidden="true" />
                                <dd className="m-0 font-mono text-ink shrink-0 max-w-[60%] truncate">
                                  {maint.releaseTag}
                                  {maint.releasePublishedAt ? (
                                    <> · <time dateTime={maint.releasePublishedAt}>{maint.releasePublishedAt.slice(0, 10)}</time></>
                                  ) : null}
                                </dd>
                              </div>
                            )}
                          </>
                        );
                      })()}
                      <div className="flex items-center">
                        <dt className="text-ink-muted shrink-0">{t("detail.metaClicks")}</dt>
                        <span className="leader-line" aria-hidden="true" />
                        <dd className="m-0 font-mono tabular-nums text-ink shrink-0">
                          {t("detail.clicksValue", { count: formatExactNumber(item.clickCount) })}
                        </dd>
                      </div>
                    </dl>

                    <DownloadGuide
                      key={`${item.slug}:${locale}`}
                      slug={item.slug}
                      version={item.version}
                      officialUrl={item.officialUrl}
                      packages={latestVersionPackages}
                      device={device}
                      onDownload={recordLocalClick}
                      onCopy={copyText}
                      copiedKey={copiedKey}
                    />

                    <div className="flex flex-col gap-2 pt-1">
                      <Button type="button" size="default" className="w-full" onClick={jumpToDownloads}>
                        <Download size={15} />
                        <span>{t("detail.goToDownloads")}</span>
                      </Button>
                      <Button asChild variant="secondary" size="sm" className="w-full">
                        <a href={item.repositoryUrl} target="_blank" rel="noopener noreferrer">
                          <span>{t("detail.viewGithubRepo")}</span>
                          <ArrowUpRight size={14} />
                        </a>
                      </Button>
                    </div>
                    <p className="m-0 pt-3 border-t border-ink-faint text-[11px] leading-relaxed text-ink-muted">
                      {t("detail.footerDisclaimer")}
                    </p>
                  </section>
                </aside>
              </div>

              {related.length > 0 && (
                <section
                  className="mt-12 pt-8 pb-8 border-t border-ink-faint"
                  aria-label={t("detail.similarAria")}
                >
                  <div className="flex flex-wrap items-end justify-between gap-4 mb-5">
                    <h2 className="m-0 text-lg font-bold tracking-tight text-ink">
                      {t("detail.similarTitle")}
                    </h2>
                    <Link
                      className="text-xs font-semibold text-signal hover:underline underline-offset-4 transition-colors"
                      to={buildCatalogUrl("", { category: item.category }, locale)}
                    >
                      {t("detail.browseAllCategory", { category: getCategoryLabel(item.category, locale) })}
                    </Link>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {related.map((entry) => (
                      <SoftwareCard
                        key={entry.slug}
                        item={entry}
                        fromSearch={fromSearch}
                        headingAs="h3"
                        reason={relatedReason(item, entry, parsedPlatforms, locale, t)}
                      />
                    ))}
                  </div>
                </section>
              )}
            </>
          )
        )}
      </div>

      {item && hasSnapshot && (
        <dialog
          ref={snapshotDialogRef}
          aria-labelledby="snapshot-dialog-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) event.currentTarget.close();
          }}
          className="rack-dialog instrument-housing rack-ticks fixed inset-0 m-auto max-h-[90dvh] max-w-[92vw] flex-col overflow-hidden rounded-2xl p-0 text-ink open:flex"
        >
          <div
            className="h-[2px] w-full shrink-0 bg-gradient-to-r from-transparent via-signal to-transparent opacity-80"
            aria-hidden="true"
          />
          <div className="px-4 h-10 border-b border-ink-faint bg-well/90 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="led-dot !h-1.5 !w-1.5 shrink-0" aria-hidden="true" />
              <h2 id="snapshot-dialog-title" className="m-0 truncate text-xs font-semibold">
                {displayName} · {t("detail.previewLabel")}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => snapshotDialogRef.current?.close()}
              className="keycap-secondary inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-ink-muted hover:text-ink cursor-pointer shrink-0"
              aria-label={t("detail.closePreviewAria")}
            >
              <span aria-hidden="true" className="hidden sm:inline font-mono text-[10px]">
                ESC
              </span>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div className="p-3 bg-paper-dim/70 min-h-0 flex-1 flex items-center justify-center">
            <img
              src={snapshotSrc}
              alt={t("detail.snapshotAlt", { name: displayName })}
              loading="lazy"
              referrerPolicy={imageReferrerPolicy(snapshotSrc)}
              className="max-w-full max-h-[calc(90dvh-4.125rem)] rounded-xl border border-ink-faint bg-well object-contain"
            />
          </div>
        </dialog>
      )}
    </div>
  );
}
