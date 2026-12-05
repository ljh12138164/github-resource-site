import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import {
  ArrowRight,
  ArrowUpRight,
  Cpu,
  FileCheck2,
  Flame,
  LayoutGrid,
  Pause,
  Search,
  Sparkles,
  Star,
  Terminal,
  Zap,
} from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { CatalogStats, CollectionSummary, SoftwareListItem } from "@openpick/shared/software";
import { imageReferrerPolicy, ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { api } from "../lib/api.ts";
import { cleanLicense, formatExactNumber, formatStarCount, parsePlatforms } from "../lib/format.ts";
import { applyCatalogSeo, hasLegacyCatalogQuery } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

if (typeof window !== "undefined") {
  gsap.registerPlugin(ScrollTrigger);
}

const SHOWCASE_INTERVAL_MS = 5500;
const HOME_CATEGORY_TILES = 11;

const VALUE_PILLARS = [
  {
    code: "MOD 01",
    spec: "AUTO-ARCH",
    icon: Cpu,
    title: "本机系统与架构自动匹配",
    desc: "自动识别 Windows / macOS (Apple Silicon / Intel) / Linux / Android，直接标出最适合当前设备的安装包。",
  },
  {
    code: "MOD 02",
    spec: "AI-DIGEST",
    icon: Sparkles,
    title: "中文 AI 概要与原版 README",
    desc: "既能快速看懂核心功能与适用场景，也完整保留 GitHub 原版 README 与界面快照，信息透明可溯源。",
  },
  {
    code: "MOD 03",
    spec: "CN-MIRROR",
    icon: FileCheck2,
    title: "国内网盘高速下载",
    desc: "优先提供迅雷、百度网盘国内免代理高速下载，安装包均源自 GitHub 官方发布页，纯净无捆绑。",
  },
] as const;

interface HomeProps {
  onOpenCommandSearch?: () => void;
}

export default function Home({ onOpenCommandSearch }: HomeProps) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const initialData = useInitialData();
  const matchedHome = initialData?.route === "home" ? initialData : null;

  const [items, setItems] = useState<SoftwareListItem[]>(() => matchedHome?.items ?? []);
  const [categories, setCategories] = useState<Array<{ name: string; count: number }>>(
    () => matchedHome?.categories ?? [],
  );
  const [collections, setCollections] = useState<CollectionSummary[]>(() => matchedHome?.collections ?? []);
  const [stats, setStats] = useState<CatalogStats | null>(() => matchedHome?.stats ?? null);
  const [showcaseIndex, setShowcaseIndex] = useState(0);
  const [showcasePaused, setShowcasePaused] = useState(false);
  const [failedSnapshotProxies, setFailedSnapshotProxies] = useState<Record<string, boolean>>({});
  const [failedSnapshots, setFailedSnapshots] = useState<Record<string, boolean>>({});

  const pageRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const showcaseCardRef = useRef<HTMLDivElement>(null);
  const showcaseContentRef = useRef<HTMLDivElement>(null);
  const skipInitialFetchRef = useRef(Boolean(matchedHome));

  useEffect(() => {
    if (hasLegacyCatalogQuery(searchParams)) {
      navigate(`/catalog?${searchParams.toString()}`, { replace: true });
    }
  }, [searchParams, navigate]);

  useEffect(() => {
    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false;
      return;
    }
    const controller = new AbortController();
    api.api.software
      .$get({ query: { sort: "default", limit: "30" } }, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.items)) setItems(data.items);
      })
      .catch(() => {});

    api.api.stats
      .$get({}, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.totalCount === "number") setStats(data);
      })
      .catch(() => {});

    api.api.categories
      .$get({}, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.items)) setCategories(data.items);
      })
      .catch(() => {});

    api.api.collections
      .$get({}, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.items)) setCollections(data.items);
      })
      .catch(() => {});

    return () => controller.abort();
  }, []);

  useEffect(() => {
    applyCatalogSeo(items, "", "");
  }, [items]);

  const showcaseItems = useMemo(() => {
    if (!items.length) return [];
    const withMirrorAndSnap = items.filter(
      (item) => item.hasMirror && Boolean(item.previewImageUrl) && !failedSnapshots[item.slug],
    );
    const withSnap = items.filter(
      (item) => !item.hasMirror && Boolean(item.previewImageUrl) && !failedSnapshots[item.slug],
    );
    const rest = items.filter((item) => !withMirrorAndSnap.includes(item) && !withSnap.includes(item));
    return [...withMirrorAndSnap, ...withSnap, ...rest].slice(0, 5);
  }, [items, failedSnapshots]);

  const activeShowcaseIdx = showcaseIndex % Math.max(1, showcaseItems.length);
  const activeShowcase = showcaseItems[activeShowcaseIdx] ?? null;
  const activeSnapshotUsingProxy = Boolean(
    activeShowcase?.previewProxyUrl && !failedSnapshotProxies[activeShowcase.slug],
  );
  const activeSnapshotSrc = activeShowcase
    ? activeSnapshotUsingProxy
      ? activeShowcase.previewProxyUrl
      : activeShowcase.previewImageUrl
    : undefined;

  useEffect(() => {
    if (showcaseItems.length <= 1 || showcasePaused) return;
    const timer = window.setInterval(() => {
      setShowcaseIndex((prev) => (prev + 1) % showcaseItems.length);
    }, SHOWCASE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [showcaseItems.length, showcasePaused]);

  useEffect(() => {
    if (!pageRef.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.utils.toArray<HTMLElement>(".home-scroll-section").forEach((section) => {
        gsap.from(section, {
          y: 22,
          opacity: 0,
          duration: 0.56,
          ease: "power3.out",
          clearProps: "transform,opacity",
          scrollTrigger: {
            trigger: section,
            start: "top 86%",
            once: true,
          },
        });
      });
    }, pageRef);
    return () => ctx.revert();
  }, []);

  useEffect(() => {
    if (!showcaseContentRef.current || !activeShowcase) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const tween = gsap.fromTo(
      showcaseContentRef.current,
      { opacity: 0, y: 8 },
      { opacity: 1, y: 0, duration: 0.3, ease: "power2.out", clearProps: "transform,opacity" },
    );
    return () => {
      tween.kill();
    };
  }, [activeShowcase?.slug]);

  const handleHeroPointerMove = (event: React.MouseEvent<HTMLElement>) => {
    const el = heroRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${event.clientX - rect.left}px`);
    el.style.setProperty("--my", `${event.clientY - rect.top}px`);
  };

  const handleSpotlightMove = useCallback((event: React.MouseEvent<HTMLElement>) => {
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--card-x", `${event.clientX - rect.left}px`);
    el.style.setProperty("--card-y", `${event.clientY - rect.top}px`);
  }, []);

  const handleShowcasePointerMove = (event: React.MouseEvent<HTMLDivElement>) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const card = showcaseCardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const relX = (event.clientX - rect.left) / rect.width - 0.5;
    const relY = (event.clientY - rect.top) / rect.height - 0.5;
    gsap.to(card, {
      rotateY: relX * 3.8,
      rotateX: -relY * 3.8,
      duration: 0.4,
      ease: "power2.out",
      transformPerspective: 920,
    });
  };

  const handleShowcasePointerLeave = () => {
    setShowcasePaused(false);
    const card = showcaseCardRef.current;
    if (!card) return;
    gsap.to(card, {
      rotateY: 0,
      rotateX: 0,
      duration: 0.45,
      ease: "power3.out",
    });
  };

  const sortedCategories = useMemo(
    () => [...categories].sort((a, b) => b.count - a.count),
    [categories],
  );
  const topCategories = useMemo(
    () => sortedCategories.slice(0, HOME_CATEGORY_TILES),
    [sortedCategories],
  );
  const maxCategoryCount = useMemo(
    () => Math.max(1, topCategories[0]?.count ?? 1),
    [topCategories],
  );

  const effectiveTotal = stats?.totalCount ?? items.length;
  const platformCount = stats?.platforms.length || 5;
  const featuredItems = items.slice(0, 6);

  return (
    <div ref={pageRef} className="bg-paper">
      {/* ====================================================================
          BAND 1: Modular Instrument Rack Hero
         ==================================================================== */}
      <section
        ref={heroRef}
        onMouseMove={handleHeroPointerMove}
        className="hero-stage border-b border-ink-faint"
        aria-label="软架 SoftRack 首页概览"
      >
        <div className="hero-dot-grid pointer-events-none absolute inset-0 opacity-75" aria-hidden="true" />
        <div className="hero-ambient pointer-events-none absolute inset-0" aria-hidden="true" />

        <div className="relative max-w-[1140px] mx-auto px-6 max-[720px]:px-4 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.06fr)] items-stretch">
          {/* 左侧主控制面板 */}
          <div className="py-12 lg:py-20 lg:pr-10 lg:border-r border-ink-faint flex flex-col justify-center items-start gap-6">
            {/* 硬件铭牌条 */}
            <div className="inline-flex items-center gap-2 rounded-full border border-ink-faint bg-paper-dim/90 px-3 py-1 font-mono text-[10px] tracking-[0.13em] text-ink-muted uppercase shadow-xs">
              <span className="led-dot !h-1.5 !w-1.5" aria-hidden="true" />
              <span>SOFTRACK // OPEN-SOURCE RACK</span>
              <span className="text-ink-faint">·</span>
              <span className="text-signal-hover font-semibold">MIRROR VERIFIED</span>
            </div>

            <h1 className="hero-headline m-0 font-bold text-ink">
              发现真正好用的
              <br />
              <span className="relative inline-block">
                开源桌面与跨端软件
                <span
                  aria-hidden="true"
                  className="absolute right-0 -bottom-1 left-0 h-[3px] rounded-full bg-gradient-to-r from-signal via-signal/60 to-transparent"
                />
              </span>
            </h1>

            <p className="m-0 max-w-[45ch] text-[15px] leading-[1.75] text-ink-muted">
              精选持续维护的 GitHub 开源应用，自动识别你的操作系统与芯片架构，提供中文功能导读、原版 README 与国内网盘高速下载。
            </p>

            {/* 硬件键帽操作组 */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Link
                to="/catalog"
                className="keycap-primary inline-flex h-11 items-center gap-2 rounded-xl px-5 text-sm font-semibold"
              >
                <span>浏览软件目录</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>

              <Link
                to="/chat"
                className="keycap-secondary inline-flex h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold text-ink"
              >
                <Sparkles size={15} className="text-signal" aria-hidden="true" />
                <span>AI 找软件</span>
              </Link>

              {onOpenCommandSearch && (
                <button
                  type="button"
                  onClick={onOpenCommandSearch}
                  className="hidden sm:inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-ink-faint bg-paper-dim/80 px-3.5 text-xs font-medium text-ink-muted transition-colors hover:border-border-hover hover:text-ink"
                >
                  <Search size={14} aria-hidden="true" />
                  <span>快捷搜索</span>
                  <kbd className="rounded border border-ink-faint bg-well px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                    ⌘K
                  </kbd>
                </button>
              )}
            </div>

            {/* 凹陷玻璃遥测读数条 (Recessed Telemetry Readout) */}
            <div className="instrument-screen mt-2 w-full rounded-xl">
              <div className="grid grid-cols-3 divide-x divide-ink-faint">
                <div className="px-3.5 py-3 sm:px-4">
                  <div className="flex items-center justify-between gap-1 font-mono text-[9px] tracking-wider text-ink-muted uppercase">
                    <span>INDEXED</span>
                    <span className="led-dot !h-1.5 !w-1.5 shrink-0" aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {formatExactNumber(effectiveTotal)}
                  </div>
                  <div className="mt-1 text-[11px] text-ink-muted">收录开源软件</div>
                </div>

                <div className="px-3.5 py-3 sm:px-4">
                  <div className="flex items-center justify-between gap-1 font-mono text-[9px] tracking-wider text-ink-muted uppercase">
                    <span>CHANNELS</span>
                    <span className="h-1.5 w-1.5 rounded-full bg-signal shrink-0" aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {formatExactNumber(categories.length || 3)}
                  </div>
                  <div className="mt-1 text-[11px] text-ink-muted">软件细分分类</div>
                </div>

                <div className="px-3.5 py-3 sm:px-4">
                  <div className="flex items-center justify-between gap-1 font-mono text-[9px] tracking-wider text-ink-muted uppercase">
                    <span>TARGETS</span>
                    <span className="h-1.5 w-1.5 rounded-full bg-star shrink-0" aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {platformCount}
                  </div>
                  <div className="mt-1 text-[11px] text-ink-muted">覆盖主流平台</div>
                </div>
              </div>
            </div>
          </div>

          {/* 右侧实时机架监视器 (Live Showcase Monitor) */}
          <div className="pb-12 lg:py-16 lg:pl-10 flex items-center">
            {activeShowcase && (
              <div
                className="relative w-full"
                onMouseEnter={() => setShowcasePaused(true)}
                onMouseMove={handleShowcasePointerMove}
                onMouseLeave={handleShowcasePointerLeave}
              >
                <div
                  ref={showcaseCardRef}
                  className="instrument-housing rack-ticks rounded-2xl overflow-hidden will-change-transform"
                >
                  {/* 监视器顶栏铭牌 */}
                  <div className="px-4 h-11 border-b border-ink-faint bg-well/90 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      {showcasePaused ? (
                        <Pause size={11} className="shrink-0 text-star" aria-hidden="true" />
                      ) : (
                        <span className="led-dot !h-2 !w-2 shrink-0" aria-hidden="true" />
                      )}
                      <span className="font-mono text-[10px] tracking-[0.12em] text-ink-muted uppercase shrink-0">
                        CH {String(activeShowcaseIdx + 1).padStart(2, "0")}/
                        {String(showcaseItems.length).padStart(2, "0")}
                      </span>
                      <span className="text-ink-faint" aria-hidden="true">·</span>
                      <span className="font-mono text-xs text-ink truncate">
                        {activeShowcase.name}
                        {activeShowcase.version ? ` ${activeShowcase.version}` : ""}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {activeShowcase.hasMirror && (
                        <span className="hidden sm:inline-flex items-center gap-1 rounded-md border border-verified/30 bg-verified-bg px-1.5 py-0.5 font-mono text-[10px] font-medium text-verified-text">
                          <Zap size={10} aria-hidden="true" />
                          <span>国内加速</span>
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 rounded-md border border-star/25 bg-star-bg px-2 py-0.5 font-mono tabular-nums text-[11px] font-semibold text-star">
                        <Star size={11} className="fill-star" aria-hidden="true" />
                        {formatStarCount(activeShowcase.stars)}
                      </span>
                    </div>
                  </div>

                  {/* 自动切频信号进度轨 */}
                  {showcaseItems.length > 1 && (
                    <div className="h-[2px] w-full bg-well overflow-hidden" aria-hidden="true">
                      <div
                        key={`${activeShowcase.slug}-${activeShowcaseIdx}`}
                        className="rack-scan-bar h-full w-full bg-gradient-to-r from-signal/60 via-signal to-signal-hover"
                        style={{ animationPlayState: showcasePaused ? "paused" : "running" }}
                      />
                    </div>
                  )}

                  {/* 监视器主体屏幕 */}
                  <div ref={showcaseContentRef}>
                    <Link
                      to={`/software/${encodeURIComponent(activeShowcase.slug)}`}
                      className="block group"
                    >
                      <div className="p-3 bg-paper-dim/60">
                        {activeShowcase.previewImageUrl && !failedSnapshots[activeShowcase.slug] ? (
                          <div className="instrument-screen relative aspect-[16/10] w-full rounded-xl p-2.5 flex items-center justify-center">
                            <img
                              src={activeSnapshotSrc}
                              alt={`${activeShowcase.name} 软件界面快照`}
                              loading={showcaseIndex === 0 ? "eager" : "lazy"}
                              fetchPriority={showcaseIndex === 0 ? "high" : "auto"}
                              decoding="async"
                              referrerPolicy={imageReferrerPolicy(activeSnapshotSrc)}
                              onError={() => {
                                if (activeSnapshotUsingProxy) {
                                  setFailedSnapshotProxies((prev) => ({
                                    ...prev,
                                    [activeShowcase.slug]: true,
                                  }));
                                } else {
                                  setFailedSnapshots((prev) => ({ ...prev, [activeShowcase.slug]: true }));
                                }
                              }}
                              className="block max-w-full max-h-full object-contain rounded-lg transition-transform duration-300 group-hover:scale-[1.015]"
                            />
                          </div>
                        ) : (
                          <div className="instrument-screen relative aspect-[16/10] w-full rounded-xl p-5 flex flex-col justify-between">
                            <div className="relative flex items-center justify-between gap-3">
                              <ProjectAvatar
                                repositoryUrl={activeShowcase.repositoryUrl}
                                avatarUrl={activeShowcase.avatarUrl}
                                avatarProxyUrl={activeShowcase.avatarProxyUrl}
                                name={activeShowcase.name}
                                eager
                                className="w-14 h-14 p-2"
                              />
                              <span className="px-2.5 py-1 rounded-md border border-ink-faint bg-paper-dim font-mono text-xs text-ink-muted">
                                {cleanLicense(activeShowcase.license)}
                              </span>
                            </div>
                            <div className="relative flex flex-col gap-2">
                              <div className="text-2xl font-bold tracking-tight text-ink">
                                {activeShowcase.name}
                              </div>
                              <p className="m-0 text-sm leading-relaxed text-ink-muted line-clamp-2">
                                {activeShowcase.summary}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                {parsePlatforms(activeShowcase.platform).map((p) => (
                                  <span
                                    key={p.key}
                                    className="px-2 py-0.5 rounded-md border border-ink-faint bg-paper-dim font-mono text-xs text-ink-muted"
                                  >
                                    {p.key}
                                  </span>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* 监视器信息铭牌底栏 */}
                      <div className="px-4 py-3.5 border-t border-ink-faint flex items-center justify-between gap-3 bg-paper-dim">
                        <div className="flex items-center gap-3 min-w-0">
                          <ProjectAvatar
                            repositoryUrl={activeShowcase.repositoryUrl}
                            avatarUrl={activeShowcase.avatarUrl}
                            avatarProxyUrl={activeShowcase.avatarProxyUrl}
                            name={activeShowcase.name}
                            eager
                            className="w-9 h-9 p-1 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-bold text-ink truncate group-hover:text-signal transition-colors">
                                {activeShowcase.name}
                              </span>
                              <span className="rounded border border-ink-faint bg-well px-1.5 py-0.5 font-mono text-[10px] text-ink-muted shrink-0">
                                {activeShowcase.category}
                              </span>
                            </div>
                            <p className="m-0 mt-0.5 text-xs text-ink-muted truncate">{activeShowcase.summary}</p>
                          </div>
                        </div>
                        <span className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-signal/35 bg-signal-bg px-2.5 py-1.5 text-xs font-semibold text-signal-hover transition-colors group-hover:border-signal">
                          <span>详情</span>
                          <ArrowUpRight
                            size={13}
                            className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                            aria-hidden="true"
                          />
                        </span>
                      </div>
                    </Link>
                  </div>

                  {/* 底部硬件频道切频按键 */}
                  {showcaseItems.length > 1 && (
                    <div className="px-3 py-2.5 border-t border-ink-faint bg-well flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {showcaseItems.map((entry, idx) => {
                        const active = entry.slug === activeShowcase.slug;
                        const num = String(idx + 1).padStart(2, "0");
                        return (
                          <button
                            key={entry.slug}
                            type="button"
                            data-active={active}
                            onClick={() => setShowcaseIndex(idx)}
                            className="channel-key px-2.5 py-1.5 rounded-[8px] text-xs font-medium whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <span
                              className={`font-mono text-[10px] ${
                                active ? "text-signal font-bold" : "text-ink-muted"
                              }`}
                            >
                              {num}
                            </span>
                            <span className={active ? "text-ink font-semibold" : "text-ink-muted"}>
                              {entry.name}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ====================================================================
          BAND 2: Rack Architecture Modules (Spotlight 光斑追踪)
         ==================================================================== */}
      <section className="home-scroll-section border-b border-ink-faint bg-paper-dim/35" aria-label="站点特性">
        <div className="max-w-[1140px] mx-auto px-6 max-[720px]:px-4 py-12 lg:py-14">
          <div className="mb-6 flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-semibold tracking-[0.14em] text-ink-muted uppercase">
              CORE MODULES // 为什么使用软架
            </span>
            <span className="hidden sm:inline font-mono text-[10px] text-ink-muted">
              ZERO BUNDLES · GITHUB ORIGIN
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {VALUE_PILLARS.map(({ code, spec, icon: Icon, title, desc }) => (
              <div
                key={code}
                onMouseMove={handleSpotlightMove}
                className="spotlight-card rack-ticks rounded-2xl p-6 flex flex-col gap-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="w-10 h-10 rounded-xl border border-signal/35 bg-signal-bg text-signal flex items-center justify-center">
                    <Icon size={18} aria-hidden="true" />
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[10px] text-ink-muted">
                    <span className="rounded border border-ink-faint bg-well px-1.5 py-0.5">{spec}</span>
                    <span>{code}</span>
                  </div>
                </div>
                <h2 className="m-0 text-base font-bold text-ink">{title}</h2>
                <p className="m-0 text-[13.5px] leading-[1.7] text-ink-muted">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ====================================================================
          BAND 3: Featured High-Star Software
         ==================================================================== */}
      {featuredItems.length > 0 && (
        <section className="home-scroll-section border-b border-ink-faint" aria-label="精选高星软件">
          <div className="max-w-[1140px] mx-auto px-6 max-[720px]:px-4 py-14 flex flex-col gap-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="mb-1.5 flex items-center gap-2 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                  <Star size={11} className="text-star fill-star" aria-hidden="true" />
                  <span>CURATED RACK // FEATURED PICKS</span>
                </div>
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">高星精选软件</h2>
                <p className="mt-1.5 mb-0 text-sm text-ink-muted">
                  按 GitHub 热度与近期维护活跃度精选的代表性开源应用
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to="/catalog?sort=trending"
                  className="keycap-secondary inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-xs font-semibold text-ink"
                >
                  <Flame size={13} className="text-signal" aria-hidden="true" />
                  <span>本周热门</span>
                </Link>
                <Link
                  to="/catalog?sort=stars"
                  className="keycap-secondary inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-xs font-semibold text-ink"
                >
                  <Star size={13} className="text-star" aria-hidden="true" />
                  <span>高星排行</span>
                </Link>
                <Link
                  to="/catalog"
                  className="keycap-primary inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3.5 text-xs font-semibold"
                >
                  <span>全部目录</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {featuredItems.map((item) => (
                <SoftwareCard key={item.slug} item={item} />
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ====================================================================
          BAND 4: Top Channel Matrix (替代原先的 92 个按钮墙)
         ==================================================================== */}
      {topCategories.length > 0 && (
        <section className="home-scroll-section border-b border-ink-faint bg-paper-dim/30" aria-label="按分类频道浏览">
          <div className="max-w-[1140px] mx-auto px-6 max-[720px]:px-4 py-14 flex flex-col gap-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="mb-1.5 flex items-center gap-2 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                  <LayoutGrid size={11} className="text-signal" aria-hidden="true" />
                  <span>CHANNEL PATCH-BAY // {categories.length} CATEGORIES</span>
                </div>
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">高频分类频道</h2>
                <p className="mt-1.5 mb-0 text-sm text-ink-muted">
                  按收录体量排序的热门软件分类，进入目录可打开全部分类矩阵与多维筛选
                </p>
              </div>

              <Link
                to="/catalog"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-signal hover:underline underline-offset-4"
              >
                <span>查看全部 {categories.length} 个分类</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {topCategories.map((cat, idx) => {
                const pct = Math.max(10, Math.round((cat.count / maxCategoryCount) * 100));
                const ch = String(idx + 1).padStart(2, "0");
                return (
                  <Link
                    key={cat.name}
                    to={`/catalog?category=${encodeURIComponent(cat.name)}`}
                    className="channel-key group flex flex-col justify-between gap-2.5 rounded-xl p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] tracking-wider text-ink-muted group-hover:text-signal transition-colors">
                        CH {ch}
                      </span>
                      <span className="font-mono text-xs font-semibold text-ink tabular-nums">
                        {cat.count}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-bold text-ink group-hover:text-signal-hover transition-colors">
                        {cat.name}
                      </span>
                      <ArrowUpRight
                        size={13}
                        className="shrink-0 text-ink-muted opacity-0 transition-all group-hover:opacity-100 group-hover:text-signal"
                        aria-hidden="true"
                      />
                    </div>

                    <div className="h-1 w-full overflow-hidden rounded-full bg-well">
                      <div
                        className="h-full rounded-full bg-ink-muted/40 transition-all duration-300 group-hover:bg-signal"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </Link>
                );
              })}

              {/* 第 12 格：查看全部分类入口卡片 */}
              <Link
                to="/catalog"
                className="group flex flex-col justify-between gap-2.5 rounded-xl border border-dashed border-signal/45 bg-signal-bg/60 p-3.5 transition-all hover:border-signal hover:bg-signal-bg"
              >
                <div className="flex items-center justify-between font-mono text-[10px] tracking-wider text-signal-hover">
                  <span>ALL MATRIX</span>
                  <LayoutGrid size={13} aria-hidden="true" />
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-sm font-bold text-ink group-hover:text-signal-hover transition-colors">
                    全部 {categories.length} 个分类
                  </span>
                  <ArrowRight
                    size={14}
                    className="shrink-0 text-signal transition-transform group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </div>
                <span className="font-mono text-[10px] text-ink-muted">
                  进入目录完整筛选 →
                </span>
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* ====================================================================
          BAND 5: Curated Alternatives & Collections
         ==================================================================== */}
      {collections.length > 0 && (
        <section className="home-scroll-section border-b border-ink-faint" aria-label="开源平替与装机合集">
          <div className="max-w-[1140px] mx-auto px-6 max-[720px]:px-4 py-14 flex flex-col gap-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="mb-1.5 flex items-center gap-2 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                  <span className="h-1.5 w-1.5 rounded-full bg-signal" aria-hidden="true" />
                  <span>COLLECTIONS // ALTERNATIVES & KITS</span>
                </div>
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">开源平替与装机合集</h2>
                <p className="mt-1.5 mb-0 text-sm text-ink-muted">
                  按商业软件平替与高频装机场景整理的主题清单，支持一键横向对比
                </p>
              </div>
              <Link
                to="/collections"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-signal hover:underline underline-offset-4"
              >
                <span>查看全部专题</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {collections.slice(0, 3).map((col) => (
                <Link
                  key={col.slug}
                  to={`/collections/${encodeURIComponent(col.slug)}`}
                  onMouseMove={handleSpotlightMove}
                  className="spotlight-card group rounded-2xl p-5 flex flex-col justify-between gap-5"
                >
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-signal/30 bg-signal-bg px-2 py-0.5 font-mono text-[11px] font-semibold text-signal-hover">
                        {col.kind === "alternative"
                          ? col.replacesName
                            ? `ALT // 替代 ${col.replacesName}`
                            : "ALT // 开源平替"
                          : "KIT // 场景合集"}
                      </span>
                      <span className="font-mono text-xs text-ink-muted tabular-nums">{col.itemCount} 款</span>
                    </div>
                    <h3 className="m-0 text-base font-bold text-ink group-hover:text-signal-hover transition-colors">
                      {col.title}
                    </h3>
                    <p className="m-0 text-xs leading-relaxed text-ink-muted line-clamp-2">{col.subtitle}</p>
                  </div>

                  <div className="pt-3.5 border-t border-ink-faint flex items-center justify-between gap-3">
                    <div className="flex items-center -space-x-2">
                      {col.previewItems.slice(0, 4).map((entry) => (
                        <ProjectAvatar
                          key={entry.slug}
                          repositoryUrl={entry.repositoryUrl}
                          avatarUrl={entry.avatarUrl}
                          avatarProxyUrl={entry.avatarProxyUrl}
                          name={entry.name}
                          className="w-7 h-7 p-0.5 rounded-md ring-2 ring-paper-dim"
                        />
                      ))}
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted group-hover:text-signal-hover transition-colors">
                      <span>进入专题</span>
                      <ArrowRight
                        size={13}
                        className="transition-transform group-hover:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ====================================================================
          BAND 6: AI Signal Terminal Callout
         ==================================================================== */}
      <section className="home-scroll-section" aria-label="AI 找软件入口">
        <div className="max-w-[1140px] mx-auto px-6 max-[720px]:px-4 py-14">
          <div className="instrument-housing rack-ticks relative overflow-hidden rounded-2xl p-6 sm:p-8 lg:p-10">
            <div
              aria-hidden="true"
              className="hero-ambient pointer-events-none absolute inset-0 opacity-90"
            />
            <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-6">
              <div className="max-w-[560px] flex flex-col gap-2.5">
                <div className="inline-flex items-center gap-2 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
                  <Terminal size={12} className="text-signal" aria-hidden="true" />
                  <span>SOFTRACK // AI SIGNAL TERMINAL</span>
                </div>
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">
                  记不住软件名？直接告诉 AI 你的使用场景
                </h2>
                <p className="m-0 text-sm leading-relaxed text-ink-muted">
                  例如「Windows 免费录屏」「类似 Everything 的跨平台检索」「替代 Photoshop 的开源工具」，AI 会优先匹配站内已收录项目并附带详情直达。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <Link
                  to="/chat"
                  className="keycap-primary inline-flex h-11 items-center gap-2 rounded-xl px-5 text-sm font-semibold"
                >
                  <Sparkles size={15} aria-hidden="true" />
                  <span>启动 AI 找软件</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </Link>
                <Link
                  to="/catalog"
                  className="keycap-secondary inline-flex h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold text-ink"
                >
                  <span>浏览完整目录</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}