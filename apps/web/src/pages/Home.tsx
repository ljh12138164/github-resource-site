import { useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { ArrowRight, ArrowUpRight, Cpu, FileCheck2, Search, Sparkles, Star } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { CatalogStats, CollectionSummary, SoftwareListItem } from "@openpick/shared/software";
import { imageReferrerPolicy, ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Button } from "../components/ui/button.tsx";
import { api } from "../lib/api.ts";
import { cleanLicense, formatExactNumber, formatStarCount, parsePlatforms } from "../lib/format.ts";
import { applyCatalogSeo } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

if (typeof window !== "undefined") {
  gsap.registerPlugin(ScrollTrigger);
}

const VALUE_PILLARS = [
  {
    code: "01",
    icon: Cpu,
    title: "本机系统与架构自动匹配",
    desc: "自动识别 Windows / macOS (Apple Silicon / Intel) / Linux / Android，直接标出最适合当前设备的安装包。",
  },
  {
    code: "02",
    icon: Sparkles,
    title: "中文 AI 概要与原版 README",
    desc: "既能快速看懂核心功能与适用场景，也完整保留 GitHub 原版 README 与界面快照，信息透明可溯源。",
  },
  {
    code: "03",
    icon: FileCheck2,
    title: "国内网盘高速下载",
    desc: "优先提供迅雷、百度、123云盘国内免代理高速下载，安装包均源自 GitHub 官方发布页，纯净无捆绑。",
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
    if (searchParams.toString()) {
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

  const activeShowcase = showcaseItems[showcaseIndex % Math.max(1, showcaseItems.length)] ?? null;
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
    }, 5500);
    return () => window.clearInterval(timer);
  }, [showcaseItems.length, showcasePaused]);

  useEffect(() => {
    if (!pageRef.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.from(".hero-reveal", {
        y: 20,
        opacity: 0,
        duration: 0.62,
        stagger: 0.08,
        ease: "power3.out",
        clearProps: "transform,opacity",
      });
      gsap.from(".hero-showcase-enter", {
        y: 24,
        opacity: 0,
        scale: 0.985,
        duration: 0.72,
        delay: 0.1,
        ease: "power3.out",
        clearProps: "transform,opacity",
      });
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
      { opacity: 1, y: 0, duration: 0.32, ease: "power2.out", clearProps: "transform,opacity" },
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

  const handleShowcasePointerMove = (event: React.MouseEvent<HTMLDivElement>) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const card = showcaseCardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const relX = (event.clientX - rect.left) / rect.width - 0.5;
    const relY = (event.clientY - rect.top) / rect.height - 0.5;
    gsap.to(card, {
      rotateY: relX * 4,
      rotateX: -relY * 4,
      duration: 0.4,
      ease: "power2.out",
      transformPerspective: 900,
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

  const effectiveTotal = stats?.totalCount ?? items.length;
  const platformCount = stats?.platforms.length || 5;
  const featuredItems = items.slice(0, 3);

  return (
    <div ref={pageRef} className="bg-paper">
      {/* Modular Instrument Rack Hero with 1px center seam */}
      <section
        ref={heroRef}
        onMouseMove={handleHeroPointerMove}
        className="hero-stage border-b border-ink-faint"
        aria-label="软架 SoftRack 首页概览"
      >
        <div className="hero-ambient pointer-events-none absolute inset-0" aria-hidden="true" />

        <div className="relative max-w-[1120px] mx-auto px-6 max-[720px]:px-4 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-stretch">
          {/* Left Chassis Panel */}
          <div className="py-14 lg:py-20 lg:pr-10 lg:border-r border-ink-faint flex flex-col justify-center items-start gap-6">
            <h1 className="hero-reveal hero-headline m-0 font-bold text-ink">
              发现真正好用的
              <br />
              开源桌面与跨端软件
            </h1>

            <p className="hero-reveal m-0 max-w-[46ch] text-[15.5px] leading-[1.72] text-ink-muted">
              精选持续维护的 GitHub 开源应用，自动识别你的操作系统与芯片架构，提供中文功能导读、原版 README 与国内网盘高速下载。
            </p>

            <div className="hero-reveal flex flex-wrap items-center gap-3 pt-1">
              <Button asChild size="lg">
                <Link to="/catalog">
                  <span>浏览软件目录</span>
                  <ArrowRight size={15} />
                </Link>
              </Button>
              <Button asChild variant="secondary" size="lg">
                <Link to="/catalog?sort=stars">
                  <span>高星排行</span>
                </Link>
              </Button>
              {onOpenCommandSearch && (
                <Button
                  type="button"
                  variant="ghost"
                  size="lg"
                  onClick={onOpenCommandSearch}
                  className="hidden sm:inline-flex"
                >
                  <Search size={15} />
                  <span>快捷搜索</span>
                  <kbd className="ml-0.5 px-1.5 py-0.5 rounded border border-ink-faint bg-paper-dim font-mono text-xs">
                    ⌘K
                  </kbd>
                </Button>
              )}
            </div>

            {/* Hardware LED Telemetry Strip (clean, no cumulative stars) */}
            <div className="hero-reveal mt-3 pt-6 border-t border-ink-faint w-full grid grid-cols-3 divide-x divide-ink-faint">
              <div className="pr-4 flex items-center gap-2.5">
                <span className="led-dot shrink-0" aria-hidden="true" />
                <div className="flex flex-col">
                  <span className="font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {formatExactNumber(effectiveTotal)}
                  </span>
                  <span className="text-xs text-ink-muted mt-1.5">收录开源软件</span>
                </div>
              </div>
              <div className="px-4 flex items-center gap-2.5">
                <span className="led-dot shrink-0" aria-hidden="true" />
                <div className="flex flex-col">
                  <span className="font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {formatExactNumber(categories.length || 3)}
                  </span>
                  <span className="text-xs text-ink-muted mt-1.5">软件细分分类</span>
                </div>
              </div>
              <div className="pl-4 flex items-center gap-2.5">
                <span className="led-dot shrink-0" aria-hidden="true" />
                <div className="flex flex-col">
                  <span className="font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {platformCount}
                  </span>
                  <span className="text-xs text-ink-muted mt-1.5">覆盖主流平台</span>
                </div>
              </div>
            </div>
          </div>

          {/* Right Panel — Preserving the exact clean Showcase Card structure */}
          <div className="pb-14 lg:py-16 lg:pl-10 flex items-center">
            {activeShowcase && (
              <div
                className="hero-showcase-enter relative w-full"
                onMouseEnter={() => setShowcasePaused(true)}
                onMouseMove={handleShowcasePointerMove}
                onMouseLeave={handleShowcasePointerLeave}
              >
                <div
                  ref={showcaseCardRef}
                  className="showcase-frame surface-card rounded-2xl overflow-hidden will-change-transform"
                >
                  {/* Clean window top bar */}
                  <div className="px-4 h-10 border-b border-ink-faint bg-well flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5" aria-hidden="true">
                      <span className="w-2.5 h-2.5 rounded-full bg-ink-faint" />
                      <span className="w-2.5 h-2.5 rounded-full bg-ink-faint" />
                      <span className="w-2.5 h-2.5 rounded-full bg-ink-faint" />
                    </div>
                    <span className="font-mono text-xs text-ink-muted truncate">
                      {activeShowcase.name} · {activeShowcase.version}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono tabular-nums text-xs font-semibold text-ink shrink-0">
                      <Star size={12} className="text-star fill-star" />
                      {formatStarCount(activeShowcase.stars)}
                    </span>
                  </div>

                  {/* Showcase Preview Body */}
                  <div ref={showcaseContentRef}>
                    <Link
                      to={`/software/${encodeURIComponent(activeShowcase.slug)}`}
                      className="block group"
                    >
                      {activeShowcase.previewImageUrl && !failedSnapshots[activeShowcase.slug] ? (
                        <div className="relative aspect-[16/10] w-full bg-well overflow-hidden border-b border-ink-faint p-3 flex items-center justify-center">
                          <img
                            src={activeSnapshotSrc}
                            alt={`${activeShowcase.name} 软件界面快照`}
                            loading="eager"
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
                            className="block max-w-full max-h-full object-contain rounded-lg"
                          />
                        </div>
                      ) : (
                        <div className="relative aspect-[16/10] w-full bg-well border-b border-ink-faint p-6 flex flex-col justify-between overflow-hidden">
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

                      <div className="px-4 py-3.5 flex items-center justify-between gap-3 bg-paper-dim">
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
                              <span className="text-xs text-ink-muted shrink-0">{activeShowcase.category}</span>
                            </div>
                            <p className="m-0 text-xs text-ink-muted truncate">{activeShowcase.summary}</p>
                          </div>
                        </div>
                        <span className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold text-signal">
                          查看详情
                          <ArrowUpRight size={14} />
                        </span>
                      </div>
                    </Link>
                  </div>

                  {/* Tactile numbered channel switcher keys */}
                  {showcaseItems.length > 1 && (
                    <div className="px-3 py-2.5 border-t border-ink-faint bg-well flex items-center gap-2 overflow-x-auto no-scrollbar">
                      {showcaseItems.map((entry, idx) => {
                        const active = entry.slug === activeShowcase.slug;
                        const num = String(idx + 1).padStart(2, "0");
                        return (
                          <button
                            key={entry.slug}
                            type="button"
                            data-active={active}
                            onClick={() => setShowcaseIndex(idx)}
                            className="channel-key px-3 py-1.5 rounded-[8px] text-xs font-medium whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <span className={`font-mono text-[11px] ${active ? "text-signal font-bold" : "text-ink-muted"}`}>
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

      {/* Band 2: Horizontal-banded rack capability modules */}
      <section className="home-scroll-section border-b border-ink-faint bg-paper-dim/40" aria-label="站点特性">
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-12 grid grid-cols-1 md:grid-cols-3 gap-6">
          {VALUE_PILLARS.map(({ code, icon: Icon, title, desc }) => (
            <div key={title} className="surface-card rounded-2xl p-6 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="w-9 h-9 rounded-[10px] border border-signal/35 bg-signal-bg text-signal flex items-center justify-center">
                  <Icon size={17} aria-hidden="true" />
                </div>
                <span className="font-mono text-xs text-ink-muted">{code}</span>
              </div>
              <h2 className="m-0 text-base font-bold text-ink">{title}</h2>
              <p className="m-0 text-sm leading-[1.68] text-ink-muted">{desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Band 3: Featured High-Star Software + Category Portals */}
      {featuredItems.length > 0 && (
        <section className="home-scroll-section" aria-label="精选高星软件">
          <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-14 flex flex-col gap-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">高星精选软件</h2>
                <p className="mt-1.5 mb-0 text-sm text-ink-muted">
                  按 GitHub Star 热度挑选的代表性开源桌面与跨端应用
                </p>
              </div>
              <Link
                to="/catalog"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-signal hover:underline underline-offset-4"
              >
                <span>进入完整目录与筛选</span>
                <ArrowRight size={15} />
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {featuredItems.map((item) => (
                <SoftwareCard key={item.slug} item={item} />
              ))}
            </div>

            {categories.length > 0 && (
              <div className="pt-4 flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-ink-muted mr-1">按分类浏览：</span>
                {categories.map((cat) => (
                  <Link
                    key={cat.name}
                    to={`/catalog?category=${encodeURIComponent(cat.name)}`}
                    className="keycap-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-xs font-medium text-ink-muted hover:text-ink"
                  >
                    <span>{cat.name}</span>
                    <span className="font-mono opacity-70">{cat.count}</span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Band 4: Curated Alternatives & Collections */}
      {collections.length > 0 && (
        <section className="home-scroll-section border-t border-ink-faint bg-paper-dim/30" aria-label="开源平替与装机合集">
          <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-14 flex flex-col gap-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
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
                <ArrowRight size={15} />
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {collections.slice(0, 3).map((col) => (
                <Link
                  key={col.slug}
                  to={`/collections/${encodeURIComponent(col.slug)}`}
                  className="surface-card group rounded-2xl p-5 flex flex-col justify-between gap-4 hover:border-border-hover transition-colors"
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-signal-hover font-semibold">
                        {col.kind === "alternative"
                          ? col.replacesName
                            ? `替代 ${col.replacesName}`
                            : "开源平替"
                          : "场景合集"}
                      </span>
                      <span className="font-mono text-ink-muted">{col.itemCount} 款</span>
                    </div>
                    <h3 className="m-0 text-base font-bold text-ink group-hover:text-signal-hover transition-colors">
                      {col.title}
                    </h3>
                    <p className="m-0 text-xs leading-relaxed text-ink-muted line-clamp-2">{col.subtitle}</p>
                  </div>
                  <div className="pt-3 border-t border-ink-faint flex items-center justify-between">
                    <div className="flex items-center -space-x-2">
                      {col.previewItems.slice(0, 3).map((entry) => (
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
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted group-hover:text-signal-hover">
                      <span>进入专题</span>
                      <ArrowRight size={13} />
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
