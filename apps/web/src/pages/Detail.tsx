import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  History,
  Maximize2,
  Package,
  Scale,
  ShieldCheck,
  Star,
  X,
  Zap,
} from "lucide-react";
import { Link, useLocation, useParams } from "react-router-dom";
import type { InferResponseType } from "hono/client";
import type { SoftwareListItem, SoftwarePackage } from "@openpick/shared/software";
import { DownloadGuide } from "../components/DownloadGuide.tsx";
import { imageReferrerPolicy, ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { ReadmeViewer } from "../components/ReadmeViewer.tsx";
import { InterfaceBadge, SoftwareCard } from "../components/SoftwareCard.tsx";
import { getStarTrendRepositoryPath, StarTrend } from "../components/StarTrend.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { api } from "../lib/api.ts";
import { useCompare } from "../lib/compare.tsx";
import {
  detectClientDevice,
  matchPackagesForDevice,
  platformMatchesDevice,
  type DetectedDevice,
} from "../lib/device.ts";
import {
  buildDownloadHref,
  getAvailableMirrors,
  getCurrentMirrors,
  umamiDownloadProps,
  type DownloadChannelKind,
} from "../lib/download.ts";
import { responseError } from "../lib/errors.ts";
import {
  detectSoftwareInterface,
  formatExactNumber,
  formatRelativeTime,
  formatStarCount,
  parsePlatforms,
} from "../lib/format.ts";
import { SITE_DEFAULT_TITLE, applyDetailSeo, buildDetailFaqItems } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

type DetailResponse = InferResponseType<(typeof api.api.software)[":slug"]["$get"], 200>;
type Item = DetailResponse["item"];

function relatedReason(item: Item, entry: SoftwareListItem, platforms: ReturnType<typeof parsePlatforms>) {
  const sharedTags = entry.tags.filter((tag) => item.tags.includes(tag)).slice(0, 2);
  const entryPlatforms = new Set(parsePlatforms(entry.platform).map(({ key }) => key));
  const sharedPlatforms = platforms.filter(({ key }) => entryPlatforms.has(key));
  return [
    sharedTags.length ? `共同标签「${sharedTags.join("、")}」` : `同属「${item.category}」`,
    sharedPlatforms.length ? `均支持 ${sharedPlatforms.map(({ key }) => key).join(" / ")}` : "",
    entry.hasMirror ? "本站有网盘镜像" : "",
  ].filter(Boolean).join(" · ");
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
  const fromSearch =
    location.state &&
    typeof location.state === "object" &&
    "fromSearch" in location.state &&
    typeof location.state.fromSearch === "string"
      ? location.state.fromSearch
      : "";

  const initialData = useInitialData();
  const matchedDetail =
    initialData?.route === "detail" && initialData.item.slug === slug ? initialData : null;
  const matchedNotFound = initialData?.route === "not-found" && initialData.pathname === location.pathname;

  const [item, setItem] = useState<Item | null>(() => (matchedDetail?.item as Item | undefined) ?? null);
  const [packages, setPackages] = useState<SoftwarePackage[]>(() => matchedDetail?.packages ?? []);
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
    if (!matchedDetail) return false;
    return getCurrentMirrors(matchedDetail.item).length === 0;
  });
  const [related, setRelated] = useState<SoftwareListItem[]>(() => matchedDetail?.related ?? []);
  const [device, setDevice] = useState<DetectedDevice | null>(null);
  const [error, setError] = useState(() => (matchedNotFound ? "软件不存在或已下架" : ""));
  const [loading, setLoading] = useState(!matchedDetail && !matchedNotFound);
  const [copiedKey, setCopiedKey] = useState<string>("");
  const [snapshotProxyFailed, setSnapshotProxyFailed] = useState(false);
  const [snapshotBroken, setSnapshotBroken] = useState(false);
  const [stickyBarVisible, setStickyBarVisible] = useState(false);

  const heroCardRef = useRef<HTMLDivElement>(null);
  const downloadsSectionRef = useRef<HTMLDivElement>(null);
  const snapshotDialogRef = useRef<HTMLDialogElement>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  const skipInitialLoadRef = useRef(Boolean(matchedDetail || matchedNotFound));

  // Reset scroll when switching projects while preserving direct section links.
  useEffect(() => {
    snapshotDialogRef.current?.close();
    if (!window.location.hash) window.scrollTo({ top: 0, behavior: "instant" });
    setSnapshotProxyFailed(false);
    setSnapshotBroken(false);
  }, [slug]);

  useEffect(() => {
    let active = true;
    void detectClientDevice().then((detected) => {
      if (active) setDevice(detected);
    });
    return () => {
      active = false;
    };
  }, []);

  // Sticky mini action bar appears once hero header scrolls out of view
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
    if (skipInitialLoadRef.current) {
      skipInitialLoadRef.current = false;
      if (matchedDetail) {
        applyDetailSeo(matchedDetail.item, matchedDetail.packages);
      }
      return () => {
        document.title = SITE_DEFAULT_TITLE;
        window.clearTimeout(copyTimer.current);
      };
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setItem(null);
    setPackages([]);
    setAiSummaryHtml("");
    setReadmeHtml("");
    setReleaseNotesSummaryHtml("");
    setReleaseNotesHtml("");
    setRawReleaseNotesOpen(false);
    setOsTab("all");
    setPackagesOpen(false);
    setRelated([]);
    setCopiedKey("");

    async function load() {
      try {
        const response = await api.api.software[":slug"].$get({ param: { slug } });
        if (!response.ok) throw new Error(await responseError(response));
        const data = await response.json();
        if (!cancelled) {
          setItem(data.item);
          const loadedPkgs = (data.packages ?? []) as SoftwarePackage[];
          setPackages(loadedPkgs);
          setAiSummaryHtml(data.aiSummaryHtml ?? "");
          setReadmeHtml(data.readmeHtml ?? "");
          setReleaseNotesSummaryHtml(data.releaseNotesSummaryHtml ?? "");
          setReleaseNotesHtml(data.releaseNotesHtml ?? "");
          setContentTab(data.aiSummaryHtml ? "summary" : "readme");
          setPackagesOpen(getCurrentMirrors(data.item).length === 0);
          setRelated(data.related ?? []);
          applyDetailSeo(data.item, loadedPkgs);
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "读取失败，请刷新重试。");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
      document.title = SITE_DEFAULT_TITLE;
      window.clearTimeout(copyTimer.current);
    };
  }, [slug]);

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
    if (!item?.version) return packages;
    const exact = packages.filter((p) => p.version === item.version);
    return exact.length > 0 ? exact : packages;
  }, [packages, item]);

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

  const itemMirrors = useMemo(() => getCurrentMirrors(item), [item]);
  const previousMirrors = useMemo(() => getAvailableMirrors(item).flatMap((mirror) => {
    const version = item?.mirrorVersions?.[mirror.kind];
    return version && version !== item?.version ? [{ ...mirror, version }] : [];
  }), [item]);

  /** 首屏/吸顶条/侧边栏主推下载目标：严格按 迅雷网盘 > 百度网盘 优先，有适配包优先带 packageId */
  const primaryMirrorAction = useMemo(() => {
    if (!item) return null;
    for (const pkg of recommendedPackages) {
      const pkgMirrors = getAvailableMirrors(pkg);
      if (pkgMirrors[0]) {
        return {
          channel: pkgMirrors[0].kind as DownloadChannelKind,
          label: `${pkgMirrors[0].label}高速下载`,
          shortLabel: `${pkgMirrors[0].label}下载`,
          href: buildDownloadHref(item.slug, pkgMirrors[0].kind, pkg.id),
          isMirror: true,
        };
      }
    }
    if (itemMirrors[0]) {
      return {
        channel: itemMirrors[0].kind as DownloadChannelKind,
        label: `${itemMirrors[0].label}高速下载`,
        shortLabel: `${itemMirrors[0].label}下载`,
        href: buildDownloadHref(item.slug, itemMirrors[0].kind),
        isMirror: true,
      };
    }
    return null;
  }, [item, recommendedPackages, itemMirrors]);

  const parsedPlatforms = useMemo(() => (item ? parsePlatforms(item.platform) : []), [item]);
  const interfaceType = useMemo(() => (item ? detectSoftwareInterface(item) : null), [item]);
  const starTrendRepositoryPath = item ? getStarTrendRepositoryPath(item.repositoryUrl) : null;
  const pushedLabel = formatRelativeTime(item?.pushedAt);
  const verifiedDate = formatIsoDate(item?.updatedAt);
  const usingSnapshotProxy = Boolean(item?.previewProxyUrl && !snapshotProxyFailed);
  const snapshotSrc = usingSnapshotProxy ? item?.previewProxyUrl : item?.previewImageUrl;
  const hasSnapshot = Boolean(snapshotSrc && !snapshotBroken);
  const primaryRecommendedPkg = recommendedPackages[0] ?? null;

  return (
    <div className="bg-paper">
      {/* Sticky Mini Action Bar when scrolling long docs */}
      {item && (
        <div
          className={`fixed top-[58px] left-0 right-0 z-30 site-header border-b border-ink-faint transition-all duration-200 ${
            stickyBarVisible
              ? "translate-y-0 opacity-100 pointer-events-auto"
              : "-translate-y-2 opacity-0 pointer-events-none"
          }`}
          aria-hidden={!stickyBarVisible}
        >
          <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 h-12 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <ProjectAvatar
                repositoryUrl={item.repositoryUrl}
                avatarUrl={item.avatarUrl}
                avatarProxyUrl={item.avatarProxyUrl}
                name={item.name}
                className="w-7 h-7 p-0.5 rounded-lg shrink-0"
              />
              <span className="font-bold text-sm text-ink truncate">{item.name}</span>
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
              {primaryMirrorAction ? (
                <Button asChild size="xs">
                  <a
                    href={primaryMirrorAction.href}
                    target="_blank"
                    rel="nofollow noopener noreferrer"
                    onClick={recordLocalClick}
                    {...umamiDownloadProps(item.slug, primaryMirrorAction.channel, "sticky")}
                  >
                    <Cloud size={13} />
                    <span>{primaryMirrorAction.shortLabel}</span>
                  </a>
                </Button>
              ) : (
                <Button type="button" size="xs" onClick={jumpToDownloads}>
                  <Download size={13} />
                  <span>{packages.length > 0 ? `前往下载 (${packages.length})` : "前往下载"}</span>
                </Button>
              )}
              <Button type="button" variant="secondary" size="xs" onClick={jumpToDownloads}>
                <span>全部版本</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-6">
        {/* Clean Breadcrumb Navigation */}
        <nav className="flex flex-wrap items-center justify-between gap-3 pb-5" aria-label="面包屑导航">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
            <Link
              to={`/catalog${fromSearch}`}
              className="inline-flex items-center gap-1 font-medium text-ink-muted hover:text-ink transition-colors"
            >
              <ArrowLeft size={14} />
              <span>软件目录</span>
            </Link>
            {item && (
              <>
                <ChevronRight size={13} className="opacity-50" />
                <Link
                  to={`/catalog?category=${encodeURIComponent(item.category)}`}
                  className="hover:text-ink transition-colors"
                >
                  {item.category}
                </Link>
                <ChevronRight size={13} className="opacity-50" />
                <span className="text-ink font-medium">{item.name}</span>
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
                    name: item.name,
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
                <span>{isCompareSelected(item.slug) ? "已加入对比" : "加入对比"}</span>
              </button>
              <button
                type="button"
                onClick={() => void copyText(window.location.href, "page-url")}
                className="keycap-secondary inline-flex h-8 items-center gap-1.5 px-3 rounded-lg text-xs font-medium text-ink-muted hover:text-ink cursor-pointer"
              >
                {copiedKey === "page-url" ? (
                  <>
                    <Check size={13} className="text-verified-text" />
                    <span className="text-verified-text">已复制链接</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} />
                    <span>复制链接</span>
                  </>
                )}
              </button>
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
              <Link to="/catalog">回到软件目录</Link>
            </Button>
          </Card>
        ) : (
          item && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_316px] gap-6 items-start">
                {/* Main Left Column */}
                <div className="flex flex-col gap-5 min-w-0">
                  {/* Primary Header & Netdisk-First Direct Action Housing */}
                  <div ref={heroCardRef}>
                    <section
                      className="instrument-housing rack-ticks rounded-2xl overflow-hidden text-ink"
                      aria-labelledby="detail-heading"
                    >
                      <div
                        className="h-[2px] w-full bg-gradient-to-r from-transparent via-signal to-transparent opacity-80"
                        aria-hidden="true"
                      />
                      <div className="px-5 max-[720px]:px-4 h-10 border-b border-ink-faint bg-well/90 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0 font-mono text-[10px] tracking-[0.13em] text-ink-muted uppercase">
                          <span className="led-dot !h-1.5 !w-1.5 shrink-0" aria-hidden="true" />
                          <span className="shrink-0">SOFTRACK // MODULE SPEC</span>
                          <span className="text-ink-faint hidden sm:inline" aria-hidden="true">·</span>
                          <span className="truncate lowercase hidden sm:inline text-ink">{item.slug}</span>
                        </div>
                        {interfaceType && <InterfaceBadge type={interfaceType} verbose />}
                      </div>

                      <div className="p-6 max-[720px]:p-4 flex flex-col gap-5">
                        <div className="flex items-start gap-4">
                          <ProjectAvatar
                            key={item.repositoryUrl}
                            repositoryUrl={item.repositoryUrl}
                            avatarUrl={item.avatarUrl}
                            avatarProxyUrl={item.avatarProxyUrl}
                            name={item.name}
                            eager
                            className="shrink-0 w-15 h-15 p-2 max-[720px]:w-12 max-[720px]:h-12"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h1 id="detail-heading" className="detail-title m-0 font-bold text-ink [overflow-wrap:anywhere]">
                                {item.name}
                              </h1>
                              <Badge variant="mono">{item.version}</Badge>
                              <Link to={`/catalog?category=${encodeURIComponent(item.category)}`}>
                                <Badge className="hover:border-border-hover hover:text-ink">{item.category}</Badge>
                              </Link>
                            </div>

                            {/* Self-contained citable overview for GEO & users */}
                            <p className="mt-2 mb-0 text-[15px] leading-[1.68] text-ink-muted">
                              {item.summary}
                            </p>

                            {parsedPlatforms.length > 0 && (
                              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                {parsedPlatforms.map((plat) => (
                                  <Link
                                    key={plat.key}
                                    to={`/catalog?platform=${encodeURIComponent(plat.key)}`}
                                    className="px-2 py-0.5 rounded-md border border-ink-faint bg-well font-mono text-[11px] text-ink-muted hover:border-border-hover hover:text-ink transition-colors"
                                  >
                                    {plat.key}
                                  </Link>
                                ))}
                                {verifiedDate && (
                                  <span className="ml-1 inline-flex items-center gap-1 font-mono text-[11px] text-ink-muted">
                                    <ShieldCheck size={12} className="text-verified-text shrink-0" aria-hidden="true" />
                                    <span>资料更新于 {verifiedDate}</span>
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Netdisk-First Direct Action Bar */}
                        <div className="pt-4 border-t border-ink-faint flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2.5">
                            {primaryMirrorAction ? (
                              <>
                                <Button asChild size="sm">
                                  <a
                                    href={primaryMirrorAction.href}
                                    target="_blank"
                                    rel="nofollow noopener noreferrer"
                                    onClick={recordLocalClick}
                                    {...umamiDownloadProps(item.slug, primaryMirrorAction.channel, "hero")}
                                  >
                                    <Cloud size={14} />
                                    <span>{primaryMirrorAction.label}</span>
                                    <ArrowUpRight size={13} />
                                  </a>
                                </Button>
                                <Button type="button" variant="secondary" size="sm" onClick={jumpToDownloads}>
                                  <Download size={13} />
                                  <span>
                                    {itemMirrors.length > 1 ? "其他网盘与全部版本" : "查看全部版本"}
                                  </span>
                                </Button>
                                <a
                                  href={buildDownloadHref(item.slug, "official")}
                                  target="_blank"
                                  rel="nofollow noopener noreferrer"
                                  onClick={recordLocalClick}
                                  {...umamiDownloadProps(item.slug, "official", "hero")}
                                  className="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-ink transition-colors ml-0.5"
                                >
                                  <span>GitHub 官方源</span>
                                  <ExternalLink size={12} />
                                </a>
                              </>
                            ) : (
                              <>
                                <Button type="button" size="sm" onClick={jumpToDownloads}>
                                  <Download size={14} />
                                  <span>前往下载</span>
                                </Button>
                                <Button asChild variant="secondary" size="sm">
                                  <a
                                    href={buildDownloadHref(item.slug, "official")}
                                    target="_blank"
                                    rel="nofollow noopener noreferrer"
                                    onClick={recordLocalClick}
                                    {...umamiDownloadProps(item.slug, "official", "hero")}
                                  >
                                    <span>GitHub Release</span>
                                    <ExternalLink size={13} />
                                  </a>
                                </Button>
                              </>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                            {device && device.os !== "Unknown" && recommendedPackages.length > 0 ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span>已适配</span>
                                <Badge variant="mono" className="text-signal-hover border-signal/35 bg-signal-bg">
                                  {device.label}
                                </Badge>
                              </span>
                            ) : packages.length > 0 ? (
                              <span className="inline-flex items-center gap-1 font-mono">
                                <Package size={13} />
                                <span>{packages.length} 个平台安装包</span>
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </section>
                  </div>

                  {/* Content Card: Both AI Summary & Original README stay in SSR DOM for full SEO/GEO indexing */}
                  <Card className="p-6 max-[720px]:p-4">
                    <div className="pb-4 mb-5 border-b border-ink-faint flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="hidden sm:inline font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                          DOCS //
                        </span>
                        <div
                          className="inline-flex flex-wrap items-center gap-1.5"
                          role="tablist"
                          aria-label="软件介绍内容切换"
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
                            中文介绍与导读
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
                            原版 README
                          </button>
                        </div>
                      </div>

                      <a
                        className="inline-flex items-center gap-1 text-xs font-mono text-ink-muted hover:text-signal-hover transition-colors"
                        href={item.repositoryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <span>GitHub 原文</span>
                        <ArrowUpRight size={13} />
                      </a>
                    </div>

                    <section
                      id="panel-summary"
                      role="tabpanel"
                      className={contentTab === "summary" ? "" : "hidden"}
                    >
                      <h2 className="sr-only">{item.name} 是什么？中文介绍与核心功能</h2>
                      {aiSummaryHtml ? (
                        <div className="max-w-[70ch]">
                          <ReadmeViewer html={aiSummaryHtml} />
                        </div>
                      ) : (
                        <div className="py-6 flex flex-col items-start gap-3 text-sm text-ink-muted">
                          <p className="m-0">
                            中文导读正在整理中，你可以先切换查看「原版 README」或直接滚动至下方下载安装包。
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setContentTab("readme")}
                          >
                            查看原版 README
                          </Button>
                        </div>
                      )}
                    </section>

                    <section
                      id="panel-readme"
                      role="tabpanel"
                      className={contentTab === "readme" ? "" : "hidden"}
                    >
                      <h2 className="sr-only">{item.name} 原版 README 使用文档</h2>
                      <ReadmeViewer html={readmeHtml} />
                    </section>
                  </Card>

                  {starTrendRepositoryPath && (
                    <StarTrend key={item.slug} repoPath={starTrendRepositoryPath} />
                  )}

                  {/* Software UI Snapshot Showcase (Instrument Monitor + Lightbox zoom) */}
                  {hasSnapshot && (
                    <section
                      className="instrument-housing rack-ticks rounded-2xl overflow-hidden text-ink"
                      aria-label="软件界面快照"
                    >
                      <div className="px-4 h-10 border-b border-ink-faint bg-well/90 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 font-mono text-[10px] tracking-[0.13em] text-ink-muted uppercase">
                          <span className="led-dot !h-1.5 !w-1.5 shrink-0" aria-hidden="true" />
                          <span className="shrink-0">MONITOR // 16:10</span>
                          <span className="text-ink-faint" aria-hidden="true">·</span>
                          <span className="truncate font-sans text-xs font-semibold tracking-normal normal-case text-ink">
                            {item.name} · 界面快照
                          </span>
                        </div>
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          onClick={() => snapshotDialogRef.current?.showModal()}
                          className="keycap-secondary inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-ink-muted hover:text-ink cursor-pointer shrink-0"
                        >
                          <Maximize2 size={11} />
                          <span>放大查看</span>
                        </button>
                      </div>
                      <div className="p-3 bg-paper-dim/60">
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          onClick={() => snapshotDialogRef.current?.showModal()}
                          className="instrument-screen group block w-full aspect-[16/10] max-h-[460px] rounded-xl p-2.5 text-left cursor-zoom-in"
                          aria-label={`放大查看 ${item.name} 界面快照`}
                        >
                          <img
                            src={snapshotSrc}
                            alt={`${item.name} 软件界面快照`}
                            loading="eager"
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

                  {/* Release Notes / Changelog Card (AI Chinese Highlights + Optional Original Notes) */}
                  {(releaseNotesSummaryHtml || releaseNotesHtml) && (
                    <Card className="p-6 max-[720px]:p-4 flex flex-col gap-4" aria-label="版本更新日志">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b border-ink-faint">
                        <div>
                          <div className="mb-1 flex items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                            <History size={11} className="text-signal" aria-hidden="true" />
                            <span>CHANGELOG // RELEASE NOTES</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h2 className="m-0 text-base font-bold text-ink">版本更新日志</h2>
                            <Badge variant="mono">{item.releaseNotesVersion || item.version}</Badge>
                            {releaseNotesSummaryHtml && (
                              <Badge className="bg-signal-bg text-signal-hover border-signal/35 text-[11px]">
                                中文亮点摘要
                              </Badge>
                            )}
                          </div>
                        </div>
                        {releaseNotesSummaryHtml && releaseNotesHtml && (
                          <button
                            type="button"
                            onClick={() => setRawReleaseNotesOpen((prev) => !prev)}
                            className="keycap-secondary inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs text-ink-muted hover:text-ink cursor-pointer"
                          >
                            <span>{rawReleaseNotesOpen ? "收起原版日志" : "查看原版 Release Notes"}</span>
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
                          <div className="mb-2 text-xs font-mono text-ink-muted">原版 GitHub Release Notes</div>
                          <ReadmeViewer html={releaseNotesHtml} />
                        </div>
                      )}
                    </Card>
                  )}

                  {/* Dedicated Lower Download Section (Hardware Download Bay) */}
                  <div id="downloads" ref={downloadsSectionRef} className="scroll-mt-[120px]">
                    <section
                      className="instrument-housing rack-ticks rounded-2xl overflow-hidden text-ink"
                      aria-label="下载安装包"
                    >
                      <div
                        className="h-[2px] w-full bg-gradient-to-r from-transparent via-signal to-transparent opacity-80"
                        aria-hidden="true"
                      />
                      <div className="px-5 max-[720px]:px-4 min-h-11 py-2 border-b border-ink-faint bg-well/90 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                        <div className="flex items-center gap-2 min-w-0 max-w-full">
                          <span className="led-dot !h-1.5 !w-1.5 shrink-0" aria-hidden="true" />
                          <span className="hidden sm:inline font-mono text-[10px] tracking-[0.13em] text-ink-muted uppercase shrink-0">
                            DOWNLOAD BAY //
                          </span>
                          <h2 className="m-0 text-sm font-bold text-ink truncate">
                            {item.name} 下载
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

                      <div className="p-6 max-[720px]:p-4 flex flex-col gap-4">
                      {previousMirrors.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-ink-muted">旧版网盘下载</span>
                          {previousMirrors.map((mirror) => (
                            <a
                              key={mirror.kind}
                              href={buildDownloadHref(item.slug, mirror.kind)}
                              target="_blank"
                              rel="nofollow noopener noreferrer"
                              onClick={recordLocalClick}
                              {...umamiDownloadProps(item.slug, mirror.kind, "list")}
                              className="keycap-secondary rounded-md px-2.5 py-1 text-ink hover:text-signal-hover"
                            >
                              {mirror.label} · {mirror.version}
                            </a>
                          ))}
                        </div>
                      )}

                      {itemMirrors.length > 0 ? (
                        <div className="flex flex-col gap-3.5">
                          <div className="instrument-screen rounded-xl px-3.5 py-2.5 flex items-center gap-2 text-xs text-ink-muted leading-relaxed">
                            <Zap size={13} className="text-verified-text shrink-0" aria-hidden="true" />
                            <p className="m-0">
                              {device && device.os !== "Unknown" && primaryRecommendedPkg ? (
                                <>
                                  国内高速网盘 · 已包含适合{" "}
                                  <span className="font-mono font-semibold text-ink">{device.label}</span>{" "}
                                  的安装包，免代理直接下载
                                </>
                              ) : (
                                <>国内高速网盘 · 免代理直接下载，同步自官方发布页无捆绑</>
                              )}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2.5">
                            {itemMirrors.map((mirror, idx) => {
                              const mirrorPkgId =
                                primaryRecommendedPkg &&
                                getAvailableMirrors(primaryRecommendedPkg).some((m) => m.kind === mirror.kind)
                                  ? primaryRecommendedPkg.id
                                  : undefined;
                              return (
                                <Button
                                  key={mirror.kind}
                                  asChild
                                  variant={idx === 0 ? "default" : idx === 1 ? "verified" : "secondary"}
                                  size="default"
                                >
                                  <a
                                    href={buildDownloadHref(item.slug, mirror.kind, mirrorPkgId)}
                                    target="_blank"
                                    rel="nofollow noopener noreferrer"
                                    onClick={recordLocalClick}
                                    {...umamiDownloadProps(item.slug, mirror.kind, "recommend")}
                                  >
                                    <Cloud size={15} />
                                    <span>{idx === 0 ? `${mirror.label}高速下载` : mirror.label}</span>
                                    <ArrowUpRight size={14} />
                                  </a>
                                </Button>
                              );
                            })}
                          </div>

                          {primaryRecommendedPkg && (
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted pt-0.5">
                              <span>推荐文件：</span>
                              <span className="font-mono text-ink break-all">{primaryRecommendedPkg.fileName}</span>
                              {primaryRecommendedPkg.sizeLabel && (
                                <span className="font-mono">{primaryRecommendedPkg.sizeLabel}</span>
                              )}
                              <a
                                href={buildDownloadHref(item.slug, "official", primaryRecommendedPkg.id)}
                                target="_blank"
                                rel="nofollow noopener noreferrer"
                                onClick={recordLocalClick}
                                {...umamiDownloadProps(item.slug, "official", "recommend")}
                                className="hover:text-ink underline underline-offset-2"
                              >
                                GitHub 官方直链
                              </a>
                            </div>
                          )}
                        </div>
                      ) : primaryRecommendedPkg ? (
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
                              <span>官方直链 ({primaryRecommendedPkg.format})</span>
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
                              <span>前往 GitHub 官方下载</span>
                              <ArrowUpRight size={14} />
                            </a>
                          </Button>
                        </div>
                      )}

                      {device &&
                        device.os !== "Unknown" &&
                        platformMatchesDevice(item.platform, device.os) === false &&
                        recommendedPackages.length === 0 && (
                          <div className="px-3.5 py-2.5 rounded-xl border border-signal/30 bg-signal-bg/60 text-xs leading-relaxed text-ink-muted">
                            <strong className="text-ink">系统提示：</strong>当前检测到你正在使用{" "}
                            <span className="font-mono font-semibold text-ink">{device.label}</span>，此软件主要支持{" "}
                            <strong className="text-ink">{item.platform}</strong>。
                          </div>
                        )}

                      {/* Compact Collapsible Official Packages & SHA-256 List (stays in SSR DOM) */}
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
                              <span>全部 {latestVersionPackages.length} 个平台安装包（GitHub 官方直链）</span>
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
                                  全部 ({latestVersionPackages.length})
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
                                          适配当前设备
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
                                          title={`SHA-256 校验值（建议对照发布页核验）: ${pkg.sha256}`}
                                        >
                                          {copiedKey === copyId ? "已复制" : "SHA-256 校验"}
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
                                          官方直链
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
                      </div>
                    </section>
                  </div>

                  {/* Visible FAQ Section synchronized with FAQPage JSON-LD */}
                  {(() => {
                    const faqItems = buildDetailFaqItems(item, packages);
                    return (
                      <section aria-labelledby="detail-faq-heading">
                        <Card className="p-5 sm:p-6 flex flex-col gap-3">
                          <div className="pb-2.5 border-b border-ink-faint">
                            <div className="mb-1 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                              FAQ // 常见问题
                            </div>
                            <h2 id="detail-faq-heading" className="m-0 text-base font-bold tracking-tight text-ink">
                              关于 {item.name} 的常见问题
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

                  {/* Clean Topic Tags Section below main content */}
                  {item.tags && item.tags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="text-xs font-semibold text-ink-muted">相关标签：</span>
                      {item.tags.map((tag) => (
                        <Link key={tag} to={`/catalog?tag=${encodeURIComponent(tag)}`}>
                          <Badge className="hover:border-border-hover hover:text-ink">#{tag}</Badge>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right Sticky Sidebar: Instrument Spec Console */}
                <aside className="flex flex-col gap-5 lg:sticky lg:top-[76px]">
                  <section className="instrument-housing rack-ticks rounded-2xl overflow-hidden text-ink">
                    <div className="px-4 h-9 border-b border-ink-faint bg-well/90 flex items-center font-mono text-[10px] tracking-[0.13em] text-ink-muted uppercase">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="led-dot !h-1.5 !w-1.5" aria-hidden="true" />
                        <span>TELEMETRY // SPECS</span>
                      </span>
                    </div>

                    <div className="p-5 flex flex-col gap-5">
                      {/* Recessed GitHub Stars telemetry screen */}
                      <div className="instrument-screen rounded-xl p-3.5">
                        <div className="flex items-center gap-2">
                          <Star size={19} className="text-star fill-star shrink-0" aria-hidden="true" />
                          <span className="font-mono tabular-nums text-2xl font-bold tracking-tight text-ink leading-none">
                            {item.stars > 0 ? formatExactNumber(item.stars) : "—"}
                          </span>
                        </div>
                        <div className="mt-1.5 font-mono text-[11px] text-ink-muted">
                          GitHub Stars{pushedLabel ? ` · 活跃于 ${pushedLabel}` : ""}
                        </div>
                        {starTrendRepositoryPath && (
                          <a href="#star-trend" className="mt-2 inline-flex items-center gap-1 text-xs text-ink-muted hover:text-signal-hover transition-colors">
                            查看 Star 趋势 <ChevronDown size={13} aria-hidden="true" />
                          </a>
                        )}
                      </div>

                      {/* Leader-line Specs */}
                      <dl className="m-0 flex flex-col gap-2.5 text-xs">
                        {interfaceType && (
                          <div className="flex items-center">
                            <dt className="text-ink-muted shrink-0">界面形态</dt>
                            <span className="leader-line" aria-hidden="true" />
                            <dd className="m-0 shrink-0">
                              <InterfaceBadge type={interfaceType} verbose />
                            </dd>
                          </div>
                        )}
                        <div className="flex items-center">
                          <dt className="text-ink-muted shrink-0">所属分类</dt>
                          <span className="leader-line" aria-hidden="true" />
                          <dd className="m-0 font-semibold text-ink shrink-0">
                            <Link
                              className="hover:text-signal-hover transition-colors"
                              to={`/catalog?category=${encodeURIComponent(item.category)}`}
                            >
                              {item.category}
                            </Link>
                          </dd>
                        </div>
                        <div className="flex items-center">
                          <dt className="text-ink-muted shrink-0">开源协议</dt>
                          <span className="leader-line" aria-hidden="true" />
                          <dd className="m-0 font-mono text-ink shrink-0 max-w-[60%] truncate">{item.license}</dd>
                        </div>
                        <div className="flex items-center">
                          <dt className="text-ink-muted shrink-0">国内镜像</dt>
                          <span className="leader-line" aria-hidden="true" />
                          <dd className="m-0 text-ink text-right">
                            {itemMirrors.map((m) => m.label).join(" / ") || "暂无"}
                          </dd>
                        </div>
                        <div className="flex items-center">
                          <dt className="text-ink-muted shrink-0">本站点击</dt>
                          <span className="leader-line" aria-hidden="true" />
                          <dd className="m-0 font-mono tabular-nums text-ink shrink-0">
                            {formatExactNumber(item.clickCount)} 次
                          </dd>
                        </div>
                      </dl>

                      <DownloadGuide
                        key={item.slug}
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
                        {primaryMirrorAction ? (
                          <Button asChild size="default" className="w-full">
                            <a
                              href={primaryMirrorAction.href}
                              target="_blank"
                              rel="nofollow noopener noreferrer"
                              onClick={recordLocalClick}
                              {...umamiDownloadProps(item.slug, primaryMirrorAction.channel, "sidebar")}
                            >
                              <Cloud size={15} />
                              <span>{primaryMirrorAction.label}</span>
                              <ArrowUpRight size={15} />
                            </a>
                          </Button>
                        ) : (
                          <Button type="button" size="default" className="w-full" onClick={jumpToDownloads}>
                            <Download size={15} />
                            <span>前往下载安装包</span>
                          </Button>
                        )}
                        <Button asChild variant="secondary" size="sm" className="w-full">
                          <a href={item.repositoryUrl} target="_blank" rel="noopener noreferrer">
                            <span>访问 GitHub 仓库</span>
                            <ArrowUpRight size={14} />
                          </a>
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="w-full"
                          onClick={() => void copyText(window.location.href, "sidebar-url")}
                        >
                          {copiedKey === "sidebar-url" ? (
                            <>
                              <Check size={14} className="text-verified-text" />
                              <span>已复制分享链接</span>
                            </>
                          ) : (
                            <>
                              <Copy size={14} />
                              <span>复制本页链接</span>
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                  </section>

                  <Card className="p-4">
                    <div className="mb-1 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                      NOTICE // LICENSE
                    </div>
                    <h2 className="mt-0 mb-1.5 text-xs font-bold text-ink">开源声明</h2>
                    <p className="m-0 text-xs leading-[1.68] text-ink-muted">
                      软件版权与许可归属原开源项目作者。国内网盘镜像均同步自 GitHub 官方发布页，纯净原包无二次捆绑。
                    </p>
                  </Card>
                </aside>
              </div>

              {related.length > 0 && (
                <section className="mt-12 pt-8 pb-8 border-t border-ink-faint" aria-label="同类开源软件推荐">
                  <div className="flex flex-wrap items-end justify-between gap-4 mb-5">
                    <div>
                      <div className="mb-1 flex items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                        <span className="h-1.5 w-1.5 rounded-full bg-signal" aria-hidden="true" />
                        <span>SIMILAR MODULES // {item.category}</span>
                      </div>
                      <h2 className="m-0 text-lg font-bold tracking-tight text-ink">更多同类开源软件</h2>
                    </div>
                    <Link
                      className="text-xs font-semibold text-signal hover:underline underline-offset-4 transition-colors"
                      to={`/catalog?category=${encodeURIComponent(item.category)}`}
                    >
                      查看「{item.category}」全部 →
                    </Link>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {related.map((entry) => (
                      <SoftwareCard
                        key={entry.slug}
                        item={entry}
                        fromSearch={fromSearch}
                        reason={relatedReason(item, entry, parsedPlatforms)}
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
          <div className="px-4 h-10 border-b border-ink-faint bg-well/90 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="led-dot !h-1.5 !w-1.5 shrink-0" aria-hidden="true" />
              <h2 id="snapshot-dialog-title" className="m-0 truncate text-xs font-semibold">
                {item.name} · 界面快照
              </h2>
            </div>
            <button
              type="button"
              onClick={() => snapshotDialogRef.current?.close()}
              className="keycap-secondary inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-ink-muted hover:text-ink cursor-pointer shrink-0"
              aria-label="关闭大图预览"
            >
              <span aria-hidden="true" className="hidden sm:inline font-mono text-[10px]">ESC</span>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div className="p-3 bg-paper-dim/70 min-h-0 flex-1 flex items-center justify-center">
            <img
              src={snapshotSrc}
              alt={`${item.name} 软件界面快照`}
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
