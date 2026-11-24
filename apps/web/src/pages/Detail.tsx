import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Maximize2,
  Package,
  Star,
  X,
} from "lucide-react";
import { Link, useLocation, useParams } from "react-router-dom";
import type { InferResponseType } from "hono/client";
import type { SoftwareListItem, SoftwarePackage } from "@openpick/shared/software";
import { ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { ReadmeViewer } from "../components/ReadmeViewer.tsx";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs.tsx";
import { api } from "../lib/api.ts";
import {
  detectClientDevice,
  matchPackagesForDevice,
  platformMatchesDevice,
  type DetectedDevice,
} from "../lib/device.ts";
import { responseError } from "../lib/errors.ts";
import { formatExactNumber, formatRelativeTime, formatStarCount, parsePlatforms } from "../lib/format.ts";
import { SITE_DEFAULT_TITLE, applyDetailSeo } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

type DetailResponse = InferResponseType<(typeof api.api.software)[":slug"]["$get"], 200>;
type Item = DetailResponse["item"];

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
  const [contentTab, setContentTab] = useState<string>(() =>
    matchedDetail?.aiSummaryHtml ? "summary" : "readme",
  );
  const [osTab, setOsTab] = useState<string>("all");
  const [related, setRelated] = useState<SoftwareListItem[]>(() => matchedDetail?.related ?? []);
  const [device, setDevice] = useState<DetectedDevice | null>(null);
  const [error, setError] = useState(() => (matchedNotFound ? "软件不存在或已下架" : ""));
  const [loading, setLoading] = useState(!matchedDetail && !matchedNotFound);
  const [copiedKey, setCopiedKey] = useState<string>("");
  const [snapshotBroken, setSnapshotBroken] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [stickyBarVisible, setStickyBarVisible] = useState(false);

  const heroCardRef = useRef<HTMLDivElement>(null);
  const downloadsSectionRef = useRef<HTMLDivElement>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  const skipInitialLoadRef = useRef(Boolean(matchedDetail || matchedNotFound));

  // Fix UX bug: navigating between related software always returns to the top of the page.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    setSnapshotBroken(false);
    setLightboxOpen(false);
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

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxOpen]);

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
    setOsTab("all");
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
          const nextSummaryHtml = data.aiSummaryHtml ?? "";
          setAiSummaryHtml(nextSummaryHtml);
          setReadmeHtml(data.readmeHtml ?? "");
          setContentTab(nextSummaryHtml ? "summary" : "readme");
          applyDetailSeo(data.item, loadedPkgs);
        }
        const listRes = await api.api.software.$get({ query: { sort: "stars" } });
        if (listRes.ok && !cancelled) {
          const all = (await listRes.json()).items.filter((entry) => entry.slug !== data.item.slug);
          const sameCat = all.filter((entry) => entry.category === data.item.category);
          const others = all.filter((entry) => entry.category !== data.item.category);
          setRelated([...sameCat, ...others].slice(0, 3));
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

  const parsedPlatforms = useMemo(() => (item ? parsePlatforms(item.platform) : []), [item]);
  const pushedLabel = formatRelativeTime(item?.pushedAt);
  const hasSnapshot = Boolean(item?.previewImageUrl && !snapshotBroken);

  return (
    <div className="bg-paper">
      {/* OpenAlternative-inspired Sticky Mini Action Bar when scrolling long READMEs */}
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
                name={item.name}
                className="w-7 h-7 p-0.5 rounded-lg shrink-0"
              />
              <span className="font-bold text-sm text-ink truncate">{item.name}</span>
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
                <span>{packages.length > 0 ? `前往下载 (${packages.length})` : "前往下载"}</span>
              </Button>
              <Button asChild variant="outline" size="xs">
                <a href={item.repositoryUrl} target="_blank" rel="noopener noreferrer">
                  <span>GitHub</span>
                  <ArrowUpRight size={13} />
                </a>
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
            <button
              type="button"
              onClick={() => void copyText(window.location.href, "page-url")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-ink-faint bg-paper-dim text-xs font-medium text-ink-muted hover:border-border-hover hover:text-ink transition-colors cursor-pointer"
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
                  {/* Primary Header & Unified Smart Download Card */}
                  <div ref={heroCardRef}>
                    <Card className="p-6 max-[720px]:p-4 flex flex-col gap-5" aria-labelledby="detail-heading">
                      <div className="flex items-start gap-4">
                        <ProjectAvatar
                          key={item.repositoryUrl}
                          repositoryUrl={item.repositoryUrl}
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

                          <p className="mt-2 mb-0 text-[15px] leading-[1.68] text-ink-muted">
                            {item.summary}
                          </p>

                          {parsedPlatforms.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              {parsedPlatforms.map((plat) => (
                                <Link
                                  key={plat.key}
                                  to={`/catalog?platform=${encodeURIComponent(plat.key)}`}
                                  className="px-2 py-0.5 rounded-md border border-ink-faint bg-paper font-mono text-[11px] text-ink-muted hover:border-border-hover hover:text-ink transition-colors"
                                >
                                  {plat.key}
                                </Link>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Compact Jump-to-Download Action Bar */}
                      <div className="pt-4 border-t border-ink-faint flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <Button type="button" size="sm" onClick={jumpToDownloads}>
                            <Download size={14} />
                            <span>前往下载</span>
                          </Button>
                          <Button asChild variant="outline" size="sm">
                            <a
                              href={`/api/software/${encodeURIComponent(item.slug)}/download/official`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={recordLocalClick}
                            >
                              <span>GitHub Release</span>
                              <ExternalLink size={13} />
                            </a>
                          </Button>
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
                    </Card>
                  </div>

                  {/* Software UI Snapshot Showcase (16:10 framed preview + Lightbox zoom) */}
                  {hasSnapshot && (
                    <Card className="overflow-hidden" aria-label="软件界面快照">
                      <div className="px-4 h-10 border-b border-ink-faint bg-paper flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink-muted">
                          {item.name} · 界面快照
                        </span>
                        <button
                          type="button"
                          onClick={() => setLightboxOpen(true)}
                          className="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-ink transition-colors cursor-pointer"
                        >
                          <Maximize2 size={12} />
                          <span>放大查看</span>
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLightboxOpen(true)}
                        className="block w-full bg-paper text-left cursor-zoom-in"
                        aria-label={`放大查看 ${item.name} 界面快照`}
                      >
                        <img
                          src={item.previewImageUrl}
                          alt={`${item.name} 软件界面快照`}
                          loading="eager"
                          referrerPolicy="no-referrer"
                          onError={() => setSnapshotBroken(true)}
                          className="block w-full max-h-[460px] object-contain bg-paper mx-auto"
                        />
                      </button>
                    </Card>
                  )}

                  {/* Tabbed Content: AI Summary / Original README */}
                  <Card className="p-6 max-[720px]:p-4">
                    <Tabs value={contentTab} onValueChange={setContentTab}>
                      <div className="pb-4 mb-5 border-b border-ink-faint flex flex-wrap items-center justify-between gap-3">
                        <TabsList>
                          <TabsTrigger value="summary">AI 中文概要</TabsTrigger>
                          <TabsTrigger value="readme">原版 README</TabsTrigger>
                        </TabsList>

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

                      <TabsContent value="summary">
                        {aiSummaryHtml ? (
                          <div className="max-w-[70ch]">
                            <ReadmeViewer html={aiSummaryHtml} />
                          </div>
                        ) : (
                          <div className="py-6 flex flex-col items-start gap-3 text-sm text-ink-muted">
                            <p className="m-0">
                              本地模型概要正在排队整理中，你可以先切换查看「原版 README」或直接滚动至下方下载安装包。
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
                      </TabsContent>

                      <TabsContent value="readme">
                        <ReadmeViewer html={readmeHtml} />
                      </TabsContent>
                    </Tabs>
                  </Card>

                  {/* Dedicated Lower Download Section with Auto-Recommended Package */}
                  <div id="downloads" ref={downloadsSectionRef} className="scroll-mt-[120px]">
                    <Card className="p-6 max-[720px]:p-4 flex flex-col gap-5" aria-label="下载安装包">
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-ink-faint">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h2 className="m-0 text-base font-bold text-ink inline-flex items-center gap-2">
                            <Download size={16} className="text-signal-hover" />
                            <span>下载安装包</span>
                          </h2>
                          {item.version && <Badge variant="mono">当前版本 {item.version}</Badge>}
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                          <a
                            href={`/api/software/${encodeURIComponent(item.slug)}/download/official`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={recordLocalClick}
                            className="inline-flex items-center gap-1 hover:text-ink transition-colors"
                          >
                            <span>GitHub Release</span>
                            <ExternalLink size={12} />
                          </a>
                          {item.pan123Url && (
                            <a
                              href={`/api/software/${encodeURIComponent(item.slug)}/download/pan123`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={recordLocalClick}
                              className="inline-flex items-center gap-1 text-verified-text hover:underline"
                            >
                              <span>123云盘总链</span>
                              <ArrowUpRight size={12} />
                            </a>
                          )}
                          {item.baiduUrl && (
                            <a
                              href={`/api/software/${encodeURIComponent(item.slug)}/download/baidu`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={recordLocalClick}
                              className="inline-flex items-center gap-1 text-verified-text hover:underline"
                            >
                              <span>百度网盘总链</span>
                              <ArrowUpRight size={12} />
                            </a>
                          )}
                          {item.xunleiUrl && (
                            <a
                              href={`/api/software/${encodeURIComponent(item.slug)}/download/xunlei`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={recordLocalClick}
                              className="inline-flex items-center gap-1 text-verified-text hover:underline"
                            >
                              <span>迅雷网盘总链</span>
                              <ArrowUpRight size={12} />
                            </a>
                          )}
                        </div>
                      </div>

                      {/* Smart Device-Matched Recommendation Card */}
                      {device && device.os !== "Unknown" && recommendedPackages.length > 0 ? (
                        <div className="rounded-xl border border-signal/35 bg-signal-bg p-4 flex flex-col gap-3">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <span className="text-xs font-bold text-ink">
                              为你当前设备推荐：
                              <span className="font-mono text-signal-hover ml-1">{device.label}</span>
                            </span>
                            {device.ambiguousMacArch && (
                              <span className="text-[11px] text-ink-muted">
                                请按 Apple Silicon (arm64) 或 Intel (x64) 选择
                              </span>
                            )}
                          </div>

                          <div className="flex flex-col divide-y divide-ink-faint">
                            {recommendedPackages.slice(0, 2).map((pkg) => (
                              <div
                                key={pkg.id}
                                className="pt-3 first:pt-1 flex flex-wrap items-center justify-between gap-3"
                              >
                                <div className="min-w-0 flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-[13px] font-semibold text-ink break-all">
                                    {pkg.fileName}
                                  </span>
                                  <Badge variant="mono">
                                    {pkg.os} {pkg.arch || ""} · {pkg.format}
                                  </Badge>
                                  {pkg.sizeLabel && (
                                    <span className="font-mono text-xs text-ink-muted">{pkg.sizeLabel}</span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                  <Button asChild size="sm">
                                    <a
                                      href={`/api/software/${encodeURIComponent(item.slug)}/download/official?packageId=${pkg.id}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={recordLocalClick}
                                    >
                                      <Download size={14} />
                                      <span>官方直链 ({pkg.format})</span>
                                    </a>
                                  </Button>
                                  {pkg.pan123Url && (
                                    <Button asChild variant="verified" size="sm">
                                      <a
                                        href={`/api/software/${encodeURIComponent(item.slug)}/download/pan123?packageId=${pkg.id}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={recordLocalClick}
                                      >
                                        <Cloud size={14} />
                                        <span>123云盘</span>
                                      </a>
                                    </Button>
                                  )}
                                  {pkg.baiduUrl && (
                                    <Button asChild variant={pkg.pan123Url ? "outline" : "verified"} size="sm">
                                      <a
                                        href={`/api/software/${encodeURIComponent(item.slug)}/download/baidu?packageId=${pkg.id}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={recordLocalClick}
                                      >
                                        <Cloud size={14} />
                                        <span>百度网盘</span>
                                      </a>
                                    </Button>
                                  )}
                                  {pkg.xunleiUrl && (
                                    <Button asChild variant="outline" size="sm">
                                      <a
                                        href={`/api/software/${encodeURIComponent(item.slug)}/download/xunlei?packageId=${pkg.id}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={recordLocalClick}
                                      >
                                        <Cloud size={14} />
                                        <span>迅雷网盘</span>
                                      </a>
                                    </Button>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2.5">
                          <Button asChild size="sm">
                            <a
                              href={`/api/software/${encodeURIComponent(item.slug)}/download/official`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={recordLocalClick}
                            >
                              <Download size={14} />
                              <span>前往 GitHub 官方下载</span>
                              <ArrowUpRight size={14} />
                            </a>
                          </Button>
                          {item.pan123Url && (
                            <Button asChild variant="verified" size="sm">
                              <a
                                href={`/api/software/${encodeURIComponent(item.slug)}/download/pan123`}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={recordLocalClick}
                              >
                                <Cloud size={14} />
                                <span>123云盘镜像</span>
                                <ArrowUpRight size={14} />
                              </a>
                            </Button>
                          )}
                          {item.baiduUrl && (
                            <Button asChild variant={item.pan123Url ? "outline" : "verified"} size="sm">
                              <a
                                href={`/api/software/${encodeURIComponent(item.slug)}/download/baidu`}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={recordLocalClick}
                              >
                                <Cloud size={14} />
                                <span>百度网盘</span>
                                <ArrowUpRight size={14} />
                              </a>
                            </Button>
                          )}
                          {item.xunleiUrl && (
                            <Button asChild variant="outline" size="sm">
                              <a
                                href={`/api/software/${encodeURIComponent(item.slug)}/download/xunlei`}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={recordLocalClick}
                              >
                                <Cloud size={14} />
                                <span>迅雷网盘</span>
                                <ArrowUpRight size={14} />
                              </a>
                            </Button>
                          )}
                        </div>
                      )}

                      {device &&
                        device.os !== "Unknown" &&
                        platformMatchesDevice(item.platform, device.os) === false &&
                        recommendedPackages.length === 0 && (
                          <div className="px-3.5 py-2.5 rounded-xl border border-ink-faint bg-surface-focus text-xs leading-relaxed text-ink-muted">
                            <strong className="text-ink">系统提示：</strong>当前检测到你正在使用{" "}
                            <span className="font-mono font-semibold text-ink">{device.label}</span>，此软件主要支持{" "}
                            <strong className="text-ink">{item.platform}</strong>。
                          </div>
                        )}

                      {/* Full Platform Packages List (Auto-Recommended Sorted First & Highlighted) */}
                      {latestVersionPackages.length > 0 && (
                        <div className="flex flex-col gap-3">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                variant={osTab === "all" ? "default" : "outline"}
                                size="xs"
                                onClick={() => setOsTab("all")}
                              >
                                全部 ({latestVersionPackages.length})
                              </Button>
                              {availableOsTabs.map((osName) => (
                                <Button
                                  key={osName}
                                  type="button"
                                  variant={osTab === osName ? "default" : "outline"}
                                  size="xs"
                                  onClick={() => setOsTab(osName)}
                                >
                                  {osName} ({latestVersionPackages.filter((p) => p.os === osName).length})
                                </Button>
                              ))}
                            </div>
                            {device && device.os !== "Unknown" && recommendedPackages.length > 0 && (
                              <span className="text-[11px] text-ink-muted">
                                适合 <span className="font-mono text-signal-hover">{device.label}</span> 的版本已置顶标注
                              </span>
                            )}
                          </div>

                          <div className="flex flex-col divide-y divide-ink-faint max-h-[480px] overflow-y-auto pr-1">
                            {filteredPackages.map((pkg) => {
                              const copyId = `pkg-${pkg.id}`;
                              const isRecommended = recommendedIdSet.has(pkg.id);
                              return (
                                <div
                                  key={pkg.id}
                                  className={`py-3 flex flex-wrap items-center justify-between gap-3 text-sm ${
                                    isRecommended
                                      ? "bg-signal-bg/50 px-3 rounded-xl border border-signal/30 my-1"
                                      : ""
                                  }`}
                                >
                                  <div className="min-w-0 flex flex-wrap items-center gap-2">
                                    {isRecommended && (
                                      <Badge className="bg-signal text-white border-signal text-[11px] font-bold">
                                        推荐
                                      </Badge>
                                    )}
                                    <span className="font-mono text-[13px] font-semibold text-ink break-all">
                                      {pkg.fileName}
                                    </span>
                                    <Badge variant="mono">
                                      {pkg.os} {pkg.arch || ""} · {pkg.format}
                                    </Badge>
                                    {pkg.sizeLabel && (
                                      <span className="font-mono text-xs text-ink-muted">{pkg.sizeLabel}</span>
                                    )}
                                    {pkg.sha256 && (
                                      <button
                                        type="button"
                                        onClick={() => void copyText(pkg.sha256, copyId)}
                                        className="font-mono text-xs text-ink-muted hover:text-ink underline underline-offset-2 cursor-pointer"
                                        title={`SHA-256: ${pkg.sha256}`}
                                      >
                                        {copiedKey === copyId ? "已复制 SHA-256" : "SHA-256"}
                                      </button>
                                    )}
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    <Button asChild variant={isRecommended ? "default" : "outline"} size="xs">
                                      <a
                                        href={`/api/software/${encodeURIComponent(item.slug)}/download/official?packageId=${pkg.id}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={recordLocalClick}
                                      >
                                        直链下载
                                      </a>
                                    </Button>
                                    {pkg.pan123Url && (
                                      <Button asChild variant="verified" size="xs">
                                        <a
                                          href={`/api/software/${encodeURIComponent(item.slug)}/download/pan123?packageId=${pkg.id}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={recordLocalClick}
                                        >
                                          123云盘
                                        </a>
                                      </Button>
                                    )}
                                    {pkg.baiduUrl && (
                                      <Button asChild variant={pkg.pan123Url ? "outline" : "verified"} size="xs">
                                        <a
                                          href={`/api/software/${encodeURIComponent(item.slug)}/download/baidu?packageId=${pkg.id}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={recordLocalClick}
                                        >
                                          百度网盘
                                        </a>
                                      </Button>
                                    )}
                                    {pkg.xunleiUrl && (
                                      <Button asChild variant="outline" size="xs">
                                        <a
                                          href={`/api/software/${encodeURIComponent(item.slug)}/download/xunlei?packageId=${pkg.id}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={recordLocalClick}
                                        >
                                          迅雷网盘
                                        </a>
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </Card>
                  </div>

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

                {/* Right Sticky Sidebar: OpenAlternative-inspired GitHub Stats Card */}
                <aside className="flex flex-col gap-5 lg:sticky lg:top-[76px]">
                  <Card className="p-5 flex flex-col gap-5">
                    {/* Prominent GitHub Stars block */}
                    <div className="flex items-start justify-between gap-3 pb-4 border-b border-ink-faint">
                      <div>
                        <div className="flex items-center gap-2">
                          <Star size={20} className="text-star fill-star shrink-0" aria-hidden="true" />
                          <span className="font-mono tabular-nums text-2xl font-bold tracking-tight text-ink">
                            {item.stars > 0 ? formatExactNumber(item.stars) : "—"}
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-ink-muted">
                          GitHub Stars{pushedLabel ? ` · 活跃于 ${pushedLabel}` : ""}
                        </div>
                      </div>
                      {(item.pan123Url || item.baiduUrl || item.xunleiUrl) && (
                        <Badge variant="verified" className="shrink-0">
                          <Cloud size={11} />
                          网盘可用
                        </Badge>
                      )}
                    </div>

                    {/* Leader-line Specs */}
                    <dl className="m-0 flex flex-col gap-2.5 text-xs">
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
                        <dt className="text-ink-muted shrink-0">最新版本</dt>
                        <span className="leader-line" aria-hidden="true" />
                        <dd className="m-0 font-mono tabular-nums font-semibold text-ink shrink-0">
                          {item.version}
                        </dd>
                      </div>
                      <div className="flex items-center">
                        <dt className="text-ink-muted shrink-0">开源协议</dt>
                        <span className="leader-line" aria-hidden="true" />
                        <dd className="m-0 font-mono text-ink shrink-0 max-w-[60%] truncate">{item.license}</dd>
                      </div>
                      <div className="flex items-center">
                        <dt className="text-ink-muted shrink-0">安装包数</dt>
                        <span className="leader-line" aria-hidden="true" />
                        <dd className="m-0 font-mono tabular-nums text-ink shrink-0">{packages.length} 个</dd>
                      </div>
                      <div className="flex items-center">
                        <dt className="text-ink-muted shrink-0">国内镜像</dt>
                        <span className="leader-line" aria-hidden="true" />
                        <dd className="m-0 text-ink text-right">
                          {[item.pan123Url && "123云盘", item.baiduUrl && "百度网盘", item.xunleiUrl && "迅雷网盘"]
                            .filter(Boolean).join(" / ") || "暂无"}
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

                    <div className="flex flex-col gap-2 pt-1">
                      <Button asChild size="default" className="w-full">
                        <a href={item.repositoryUrl} target="_blank" rel="noopener noreferrer">
                          <span>访问 GitHub 仓库</span>
                          <ArrowUpRight size={15} />
                        </a>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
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
                  </Card>

                  <Card className="p-4">
                    <h2 className="mt-0 mb-1.5 text-xs font-bold text-ink">开源声明</h2>
                    <p className="m-0 text-xs leading-[1.68] text-ink-muted">
                      软件由原开源项目维护。系统兼容范围、更新日志与许可条款以 GitHub 原仓库及官方发布页为准，分发时请保留原始协议声明。
                    </p>
                  </Card>
                </aside>
              </div>

              {related.length > 0 && (
                <section className="mt-12 pt-8 pb-8 border-t border-ink-faint" aria-label="同类开源软件推荐">
                  <div className="flex items-center justify-between gap-4 mb-5">
                    <h2 className="m-0 text-lg font-bold tracking-tight text-ink">更多同类开源软件</h2>
                    <Link
                      className="text-xs font-semibold text-ink-muted hover:text-signal-hover transition-colors"
                      to={`/catalog?category=${encodeURIComponent(item.category)}`}
                    >
                      查看「{item.category}」全部 →
                    </Link>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {related.map((entry) => (
                      <SoftwareCard key={entry.slug} item={entry} fromSearch={fromSearch} />
                    ))}
                  </div>
                </section>
              )}
            </>
          )
        )}
      </div>

      {/* Fullscreen Snapshot Lightbox */}
      {lightboxOpen && item?.previewImageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-8 bg-black/80 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={`${item.name} 界面快照大图`}
          onClick={() => setLightboxOpen(false)}
        >
          <button
            type="button"
            onClick={() => setLightboxOpen(false)}
            className="fixed top-4 right-4 w-10 h-10 rounded-full bg-paper-dim border border-border-hover text-ink flex items-center justify-center hover:bg-surface-focus cursor-pointer"
            aria-label="关闭大图预览"
          >
            <X size={18} />
          </button>
          <img
            src={item.previewImageUrl}
            alt={`${item.name} 软件界面快照`}
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[88vh] rounded-xl border border-border-hover bg-paper object-contain showcase-frame"
          />
        </div>
      )}
    </div>
  );
}
