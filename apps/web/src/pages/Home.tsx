import { RelatedResources } from "../components/RelatedResources.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  getCategoryLabel,
  type CatalogStats,
  type CollectionSummary,
  type SoftwareListItem,
} from "@openpick/shared/software";
import { imageReferrerPolicy, ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { api } from "../lib/api.ts";
import { cleanLicense, formatExactNumber, formatStarCount, parsePlatforms } from "../lib/format.ts";
import { useLocale } from "../lib/locale.tsx";
import { applyCatalogSeo, buildCatalogUrl, hasLegacyCatalogQuery } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

const SHOWCASE_INTERVAL_MS = 5500;
const HOME_CATEGORY_TILES = 11;

interface HomeProps {
  onOpenCommandSearch?: () => void;
}

export default function Home({ onOpenCommandSearch }: HomeProps) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { locale, localizePath } = useLocale();
  const initialData = useInitialData();
  const matchedHome =
    initialData?.route === "home" && initialData.locale === locale ? initialData : null;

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
  const gsapRef = useRef<typeof import("gsap").default | null>(null);
  const hydratedLocaleRef = useRef<string | null>(matchedHome ? locale : null);

  useEffect(() => {
    if (hasLegacyCatalogQuery(searchParams)) {
      navigate(localizePath(`/catalog?${searchParams.toString()}`), { replace: true });
    }
  }, [localizePath, searchParams, navigate]);

  useEffect(() => {
    if (hydratedLocaleRef.current === locale) {
      hydratedLocaleRef.current = null;
      return;
    }
    hydratedLocaleRef.current = null;
    const controller = new AbortController();

    api.api.software
      .$get(
        { query: { sort: "default", limit: "30", lang: locale } },
        { init: { signal: controller.signal } },
      )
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
      .$get({ query: { lang: locale } }, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.items)) setCollections(data.items);
      })
      .catch(() => {});

    return () => controller.abort();
  }, [locale]);

  useEffect(() => {
    applyCatalogSeo(items, "", "", { pathname: localizePath("/"), locale });
  }, [items, locale, localizePath]);

  const valuePillars = useMemo(
    () =>
      [
        {
          code: "01",
          icon: Cpu,
          title: t("home.pillar1Title"),
          desc: t("home.pillar1Desc"),
        },
        {
          code: "02",
          icon: Sparkles,
          title: t("home.pillar2Title"),
          desc: t("home.pillar2Desc"),
        },
        {
          code: "03",
          icon: FileCheck2,
          title: t("home.pillar3Title"),
          desc: t("home.pillar3Desc"),
        },
      ] as const,
    [t],
  );

  const showcaseItems = useMemo(() => {
    if (!items.length) return [];
    const withSnap = items.filter((item) => Boolean(item.previewImageUrl) && !failedSnapshots[item.slug]);
    const rest = items.filter((item) => !withSnap.includes(item));
    return [...withSnap, ...rest].slice(0, 5);
  }, [failedSnapshots, items]);

  const activeShowcaseIdx = showcaseIndex % Math.max(1, showcaseItems.length);
  const activeShowcase = showcaseItems[activeShowcaseIdx] ?? null;
  const activeShowcaseName = activeShowcase?.displayName?.trim() || activeShowcase?.name || "";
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
    let disposed = false;
    let revert: (() => void) | undefined;
    void Promise.all([import("gsap"), import("gsap/ScrollTrigger")])
      .then(([{ default: gsap }, { ScrollTrigger }]) => {
        if (disposed || !pageRef.current) return;
        gsap.registerPlugin(ScrollTrigger);
        gsapRef.current = gsap;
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
        revert = () => ctx.revert();
      })
      .catch(() => {});
    return () => {
      disposed = true;
      revert?.();
    };
  }, []);

  useEffect(() => {
    const gsap = gsapRef.current;
    if (!gsap || !showcaseContentRef.current || !activeShowcase) return;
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
    const gsap = gsapRef.current;
    if (!gsap || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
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
    const gsap = gsapRef.current;
    const card = showcaseCardRef.current;
    if (!gsap || !card) return;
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
        aria-label={t("home.overviewAria")}
      >
        <div className="hero-dot-grid pointer-events-none absolute inset-0 opacity-75" aria-hidden="true" />
        <div className="hero-ambient pointer-events-none absolute inset-0" aria-hidden="true" />

        <div className="relative max-w-[1120px] mx-auto px-6 max-[720px]:px-4 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.06fr)] items-stretch">
          {/* 左侧主控制面板 */}
          <div className="py-12 lg:py-20 lg:pr-10 lg:border-r border-ink-faint flex flex-col justify-center items-start gap-6">
            <h1 className="hero-headline m-0 font-bold text-ink">
              {t("home.heroTitleBefore")}
              <br />
              <span className="relative inline-block">
                {t("home.heroTitleAccent")}
                <span
                  aria-hidden="true"
                  className="absolute right-0 -bottom-1 left-0 h-[3px] rounded-full bg-gradient-to-r from-signal via-signal/60 to-transparent"
                />
              </span>
            </h1>

            <p className="m-0 max-w-[45ch] text-[15px] leading-[1.75] text-ink-muted">
              {t("home.heroDesc")}
            </p>

            {/* 硬件键帽操作组 */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <Link
                to={localizePath("/catalog")}
                className="keycap-primary inline-flex h-11 items-center gap-2 rounded-xl px-5 text-sm font-semibold"
              >
                <span>{t("home.browseCatalog")}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>

              <Link
                to={localizePath("/chat")}
                className="keycap-secondary inline-flex h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold text-ink"
              >
                <Sparkles size={15} className="text-signal" aria-hidden="true" />
                <span>{t("home.aiMatch")}</span>
              </Link>

              {onOpenCommandSearch && (
                <button
                  type="button"
                  onClick={onOpenCommandSearch}
                  className="hidden sm:inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-ink-faint bg-paper-dim/80 px-3.5 text-xs font-medium text-ink-muted transition-colors hover:border-border-hover hover:text-ink"
                >
                  <Search size={14} aria-hidden="true" />
                  <span>{t("home.quickSearch")}</span>
                  <kbd className="rounded border border-ink-faint bg-well px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                    ⌘K
                  </kbd>
                </button>
              )}
            </div>

            {/* 凹陷玻璃遥测读数条 */}
            <div className="instrument-screen mt-2 w-full rounded-xl">
              <div className="grid grid-cols-3 divide-x divide-ink-faint">
                <div className="px-3.5 py-3 sm:px-4">
                  <div className="font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {formatExactNumber(effectiveTotal)}
                  </div>
                  <div className="mt-1 text-[11px] text-ink-muted">
                    {t("home.statIndexed")}
                  </div>
                </div>

                <div className="px-3.5 py-3 sm:px-4">
                  <div className="font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {formatExactNumber(categories.length || 3)}
                  </div>
                  <div className="mt-1 text-[11px] text-ink-muted">
                    {t("home.statCategories")}
                  </div>
                </div>

                <div className="px-3.5 py-3 sm:px-4">
                  <div className="font-mono tabular-nums text-xl sm:text-2xl font-bold text-ink leading-none">
                    {platformCount}
                  </div>
                  <div className="mt-1 text-[11px] text-ink-muted">
                    {t("home.statPlatforms")}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 右侧实时机架监视器 */}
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
                        {activeShowcaseName}
                        {activeShowcase.version ? ` ${activeShowcase.version}` : ""}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="inline-flex items-center gap-1 rounded-md border border-star/25 bg-star-bg px-2 py-0.5 font-mono tabular-nums text-[11px] font-semibold text-star">
                        <Star size={11} className="fill-star" aria-hidden="true" />
                        {formatStarCount(activeShowcase.stars)}
                      </span>
                    </div>
                  </div>

                  {showcaseItems.length > 1 && (
                    <div className="h-[2px] w-full bg-well overflow-hidden" aria-hidden="true">
                      <div
                        key={`${activeShowcase.slug}-${activeShowcaseIdx}`}
                        className="rack-scan-bar h-full w-full bg-gradient-to-r from-signal/60 via-signal to-signal-hover"
                        style={{ animationPlayState: showcasePaused ? "paused" : "running" }}
                      />
                    </div>
                  )}

                  <div ref={showcaseContentRef}>
                    <Link
                      to={localizePath(`/software/${encodeURIComponent(activeShowcase.slug)}`)}
                      className="block group"
                    >
                      <div className="p-3 bg-paper-dim/60">
                        {activeShowcase.previewImageUrl && !failedSnapshots[activeShowcase.slug] ? (
                          <div className="instrument-screen relative aspect-[16/10] w-full rounded-xl p-2.5 flex items-center justify-center">
                            <img
                              src={activeSnapshotSrc}
                              alt={t("home.snapshotAlt", { name: activeShowcaseName })}
                              width={640}
                              height={400}
                              loading="eager"
                              fetchPriority={activeShowcaseIdx === 0 ? "high" : "auto"}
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
                              className="block w-auto h-auto max-w-full max-h-full object-contain rounded-lg transition-transform duration-300 group-hover:scale-[1.015]"
                            />
                          </div>
                        ) : (
                          <div className="instrument-screen relative aspect-[16/10] w-full rounded-xl p-5 flex flex-col justify-between">
                            <div className="relative flex items-center justify-between gap-3">
                              <ProjectAvatar
                                repositoryUrl={activeShowcase.repositoryUrl}
                                avatarUrl={activeShowcase.avatarUrl}
                                avatarProxyUrl={activeShowcase.avatarProxyUrl}
                                name={activeShowcaseName}
                                eager
                                className="w-14 h-14 p-2"
                              />
                              <span className="px-2.5 py-1 rounded-md border border-ink-faint bg-paper-dim font-mono text-xs text-ink-muted">
                                {cleanLicense(activeShowcase.license, locale)}
                              </span>
                            </div>
                            <div className="relative flex flex-col gap-2">
                              <div className="text-2xl font-bold tracking-tight text-ink">
                                {activeShowcaseName}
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

                      <div className="px-4 py-3.5 border-t border-ink-faint flex items-center justify-between gap-3 bg-paper-dim">
                        <div className="flex items-center gap-3 min-w-0">
                          <ProjectAvatar
                            repositoryUrl={activeShowcase.repositoryUrl}
                            avatarUrl={activeShowcase.avatarUrl}
                            avatarProxyUrl={activeShowcase.avatarProxyUrl}
                            name={activeShowcaseName}
                            eager
                            className="w-9 h-9 p-1 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-bold text-ink truncate group-hover:text-signal transition-colors">
                                {activeShowcaseName}
                              </span>
                              <span className="rounded border border-ink-faint bg-well px-1.5 py-0.5 font-mono text-[10px] text-ink-muted shrink-0">
                                {getCategoryLabel(activeShowcase.category, locale)}
                              </span>
                            </div>
                            <p className="m-0 mt-0.5 text-xs text-ink-muted truncate">{activeShowcase.summary}</p>
                          </div>
                        </div>
                        <span className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-signal/35 bg-signal-bg px-2.5 py-1.5 text-xs font-semibold text-signal-hover transition-colors group-hover:border-signal">
                          <span>{t("home.viewDetails")}</span>
                          <ArrowUpRight
                            size={13}
                            className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                            aria-hidden="true"
                          />
                        </span>
                      </div>
                    </Link>
                  </div>

                  {showcaseItems.length > 1 && (
                    <div className="px-3 py-2.5 border-t border-ink-faint bg-well flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {showcaseItems.map((entry, idx) => {
                        const active = entry.slug === activeShowcase.slug;
                        const num = String(idx + 1).padStart(2, "0");
                        const entryName = entry.displayName?.trim() || entry.name;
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
                              {entryName}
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
          BAND 2: Rack Architecture Modules
         ==================================================================== */}
      <section
        className="home-scroll-section border-b border-ink-faint bg-paper-dim/35"
        aria-label={t("home.whyAria")}
      >
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-12 lg:py-14">
          <h2 className="mt-0 mb-6 text-xl font-bold tracking-tight text-ink">
            {t("home.whyTitle")}
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {valuePillars.map(({ code, icon: Icon, title, desc }) => (
              <div
                key={code}
                onMouseMove={handleSpotlightMove}
                className="spotlight-card rounded-2xl p-6 flex flex-col gap-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="w-10 h-10 rounded-xl border border-signal/35 bg-signal-bg text-signal flex items-center justify-center">
                    <Icon size={18} aria-hidden="true" />
                  </div>
                  <span className="font-mono text-[10px] text-ink-muted" aria-hidden="true">{code}</span>
                </div>
                <h3 className="m-0 text-base font-bold text-ink">{title}</h3>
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
        <section
          className="home-scroll-section border-b border-ink-faint"
          aria-label={t("home.featuredAria")}
        >
          <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-14 flex flex-col gap-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">
                  {t("home.featuredTitle")}
                </h2>
                <p className="mt-1.5 mb-0 text-sm text-ink-muted">
                  {t("home.featuredDesc")}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to={localizePath("/catalog?sort=trending")}
                  className="keycap-secondary inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-xs font-semibold text-ink"
                >
                  <Flame size={13} className="text-signal" aria-hidden="true" />
                  <span>{t("home.trending")}</span>
                </Link>
                <Link
                  to={localizePath("/catalog?sort=stars")}
                  className="keycap-secondary inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-xs font-semibold text-ink"
                >
                  <Star size={13} className="text-star" aria-hidden="true" />
                  <span>{t("home.topStarred")}</span>
                </Link>
                <Link
                  to={localizePath("/catalog")}
                  className="keycap-primary inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3.5 text-xs font-semibold"
                >
                  <span>{t("home.fullCatalog")}</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {featuredItems.map((item) => (
                <SoftwareCard key={item.slug} item={item} headingAs="h3" />
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ====================================================================
          BAND 4: Top Channel Matrix
         ==================================================================== */}
      {topCategories.length > 0 && (
        <section
          className="home-scroll-section border-b border-ink-faint bg-paper-dim/30"
          aria-label={t("home.categoriesAria")}
        >
          <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-14 flex flex-col gap-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">
                  {t("home.categoriesTitle")}
                </h2>
                <p className="mt-1.5 mb-0 text-sm text-ink-muted">
                  {t("home.categoriesDesc")}
                </p>
              </div>

              <Link
                to={localizePath("/catalog")}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-signal hover:underline underline-offset-4"
              >
                <span>
                  {t("home.allCategoriesBtn", { count: categories.length })}
                </span>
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
                    to={buildCatalogUrl("", { category: cat.name }, locale)}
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
                        {getCategoryLabel(cat.name, locale)}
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

              <Link
                to={localizePath("/catalog")}
                className="group flex flex-col justify-between gap-2.5 rounded-xl border border-dashed border-signal/45 bg-signal-bg/60 p-3.5 transition-all hover:border-signal hover:bg-signal-bg"
              >
                <div className="flex items-center justify-between font-mono text-[10px] tracking-wider text-signal-hover">
                  <span>ALL MATRIX</span>
                  <LayoutGrid size={13} aria-hidden="true" />
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-sm font-bold text-ink group-hover:text-signal-hover transition-colors">
                    {t("home.allCategoriesHeading", { count: categories.length })}
                  </span>
                  <ArrowRight
                    size={14}
                    className="shrink-0 text-signal transition-transform group-hover:translate-x-0.5"
                    aria-hidden="true"
                  />
                </div>
                <span className="font-mono text-[10px] text-ink-muted">
                  {t("home.openFullFilters")}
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
        <section
          className="home-scroll-section border-b border-ink-faint"
          aria-label={t("home.collectionsAria")}
        >
          <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-14 flex flex-col gap-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">
                  {t("home.collectionsTitle")}
                </h2>
                <p className="mt-1.5 mb-0 text-sm text-ink-muted">
                  {t("home.collectionsDesc")}
                </p>
              </div>
              <Link
                to={localizePath("/collections")}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-signal hover:underline underline-offset-4"
              >
                <span>{t("home.allCollections")}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {collections.slice(0, 3).map((col) => (
                <Link
                  key={col.slug}
                  to={localizePath(`/collections/${encodeURIComponent(col.slug)}`)}
                  onMouseMove={handleSpotlightMove}
                  className="spotlight-card group rounded-2xl p-5 flex flex-col justify-between gap-5"
                >
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-signal/30 bg-signal-bg px-2 py-0.5 font-mono text-[11px] font-semibold text-signal-hover">
                        {col.kind === "alternative"
                          ? col.replacesName
                            ? t("collections.replaceTargetBadge", { target: col.replacesName })
                            : t("collections.kindAltBadge")
                          : t("collections.kindStackBadge")}
                      </span>
                      <span className="font-mono text-xs text-ink-muted tabular-nums">
                        {t("common.appsCount", { count: col.itemCount })}
                      </span>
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
                      <span>{t("home.exploreCollection")}</span>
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
      <section className="home-scroll-section" aria-label={t("home.ctaAria")}>
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-14">
          <div className="surface-card rounded-2xl p-6 sm:p-8 lg:p-10">
            <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
              <div className="max-w-[560px] flex flex-col gap-2.5">
                <h2 className="m-0 text-xl sm:text-2xl font-bold tracking-tight text-ink">
                  {t("home.ctaTitle")}
                </h2>
                <p className="m-0 text-sm leading-relaxed text-ink-muted">
                  {t("home.ctaDesc")}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <Link
                  to={localizePath("/chat")}
                  className="keycap-primary inline-flex h-11 items-center gap-2 rounded-xl px-5 text-sm font-semibold"
                >
                  <Sparkles size={15} aria-hidden="true" />
                  <span>{t("home.ctaPrimary")}</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </Link>
                <Link
                  to={localizePath("/catalog")}
                  className="keycap-secondary inline-flex h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold text-ink"
                >
                  <span>{t("home.ctaSecondary")}</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 pb-12">
        <RelatedResources />
      </div>
    </div>
  );
}
