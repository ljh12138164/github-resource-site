import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Flame, Globe, Monitor, Moon, Newspaper, Rss, Search, Sparkles, Sun, TrendingUp } from "lucide-react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { BrowserRouter, Link, Route, Routes, useLocation } from "react-router-dom";
import {
  extractLocaleFromPathname,
  getFeedHref,
  LOCALE_CONFIGS,
  SUPPORTED_LOCALES,
} from "@openpick/shared/i18n";
import { getCategoryLabel } from "@openpick/shared/software";
import { CommandSearch } from "./components/CommandSearch.tsx";
import { CompareBar } from "./components/CompareBar.tsx";
import { InstallPackBar } from "./components/InstallPackBar.tsx";
import { RouteProgressFallback, TopProgressBar } from "./components/TopProgressBar.tsx";
import { getClientI18n } from "./i18n/index.ts";
import { CompareProvider } from "./lib/compare.tsx";
import { LocaleProvider, useLocale } from "./lib/locale.tsx";
import { deferredPages, type LoadedPage } from "./lib/page-routes.ts";
import {
  buildCatalogUrl,
  SITE_BRAND_EN,
  SITE_BRAND_NAME,
  SITE_BRAND_ZH,
  SITE_ICON_URL,
} from "./lib/seo.ts";
import { InitialDataProvider, useInitialData, type InitialPageData } from "./lib/ssr-data.ts";
import { useTheme, type ThemeMode } from "./lib/theme.ts";
import Home from "./pages/Home.tsx";

function BrandLogo() {
  return (
    <img
      src={SITE_ICON_URL}
      width={32}
      height={32}
      alt=""
      className="shrink-0 rounded-[8px] transition-transform group-hover:scale-[1.03]"
    />
  );
}

function ThemeToggle({ mode, setMode }: { mode: ThemeMode; setMode: (next: ThemeMode) => void }) {
  const { t } = useTranslation();
  const options: Array<{ value: ThemeMode; label: string; icon: typeof Sun }> = [
    { value: "light", label: t("nav.themeLight"), icon: Sun },
    { value: "system", label: t("nav.themeSystem"), icon: Monitor },
    { value: "dark", label: t("nav.themeDark"), icon: Moon },
  ];

  return (
    <div
      className="inline-flex items-center rounded-[10px] border border-ink-faint bg-well p-0.5"
      role="group"
      aria-label={t("nav.themeAria")}
    >
      {options.map(({ value, label, icon: Icon }) => {
        const active = mode === value;
        return (
          <button
            key={value}
            type="button"
            onClick={() => setMode(value)}
            title={label}
            aria-label={label}
            aria-pressed={active}
            className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors cursor-pointer ${
              active ? "bg-surface-elevated text-ink ring-1 ring-ink-faint shadow-xs" : "text-ink-muted hover:text-ink"
            }`}
          >
            <Icon size={14} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

function LanguageSwitcher() {
  const { locale, switchLocale } = useLocale();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeCfg = LOCALE_CONFIGS[locale];

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t("nav.langLabel")}: ${activeCfg.shortLabel}`}
        title={activeCfg.nativeLabel}
        className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[10px] border border-ink-faint bg-well text-ink hover:border-border-hover hover:bg-surface-focus transition-colors cursor-pointer whitespace-nowrap"
      >
        <Globe size={13} className="text-ink-muted shrink-0" aria-hidden="true" />
        <span className="font-mono text-[11px] font-semibold leading-none">{activeCfg.shortLabel}</span>
        <ChevronDown
          size={12}
          className={`text-ink-muted shrink-0 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t("nav.langMenuAria")}
          className="surface-card absolute right-0 top-full mt-1.5 z-50 min-w-[164px] rounded-xl border border-ink-faint bg-surface-elevated p-1 shadow-lg"
        >
          {SUPPORTED_LOCALES.map((code) => {
            const active = locale === code;
            const cfg = LOCALE_CONFIGS[code];
            return (
              <button
                key={code}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                lang={cfg.htmlLang}
                aria-label={t("nav.switchLanguage", { language: cfg.nativeLabel })}
                onClick={() => {
                  setOpen(false);
                  if (!active) switchLocale(code);
                }}
                className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                  active
                    ? "bg-signal-bg text-signal-hover font-semibold"
                    : "text-ink hover:bg-surface-focus"
                }`}
              >
                <span className="truncate">{cfg.nativeLabel}</span>
                <span className="inline-flex items-center gap-1.5 shrink-0 font-mono text-[10px] text-ink-muted">
                  <span>{cfg.shortLabel}</span>
                  {active && <Check size={12} className="text-signal-hover" aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function RankingsMenu({
  isTrendingView,
  isGithubBoardView,
  isWeeklyView,
  pathname,
  search,
}: {
  isTrendingView: boolean;
  isGithubBoardView: boolean;
  isWeeklyView: boolean;
  pathname: string;
  search: string;
}) {
  const { t } = useTranslation();
  const { localizePath } = useLocale();
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<{ left: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const active = isTrendingView || isGithubBoardView || isWeeklyView;

  useEffect(() => {
    setOpen(false);
  }, [pathname, search]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuStyle(null);
      return;
    }
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const menuWidth = Math.min(252, Math.max(0, window.innerWidth - 16));
      const minLeft = 8;
      const maxLeft = Math.max(minLeft, window.innerWidth - menuWidth - 8);
      const desiredViewportLeft = Math.min(maxLeft, Math.max(minLeft, rect.left));
      // Offset relative to trigger wrapper so wrapped mobile rows never clip left or right.
      setMenuStyle({ left: desiredViewportLeft - rect.left });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const entries = [
    {
      to: localizePath("/trending"),
      label: t("nav.dailyBoard"),
      desc: t("nav.dailyBoardDesc"),
      selected: isGithubBoardView,
      icon: Flame,
    },
    {
      to: localizePath("/weekly"),
      label: t("nav.weeklyDigest"),
      desc: t("nav.weeklyDigestDesc"),
      selected: isWeeklyView,
      icon: Newspaper,
    },
    {
      to: localizePath("/catalog?sort=trending"),
      label: t("nav.trending"),
      desc: t("nav.trendingDesc"),
      selected: isTrendingView,
      icon: TrendingUp,
    },
  ] as const;

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        data-active={active}
        className="nav-channel inline-flex items-center gap-1 whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg text-sm font-medium cursor-pointer"
      >
        <span>{t("nav.rankings")}</span>
        <ChevronDown
          size={13}
          className={`text-ink-muted shrink-0 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t("nav.rankings")}
          style={menuStyle ? { left: `${menuStyle.left}px`, right: "auto" } : { left: 0 }}
          className="surface-card absolute top-full mt-1.5 z-50 w-[252px] max-w-[calc(100vw-16px)] rounded-xl border border-ink-faint bg-surface-elevated p-1.5 shadow-lg"
        >
          {entries.map(({ to, label, desc, selected, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              role="menuitem"
              aria-current={selected ? "page" : undefined}
              onClick={() => setOpen(false)}
              className={`flex items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors ${
                selected ? "bg-signal-bg text-signal-hover" : "text-ink hover:bg-surface-focus"
              }`}
            >
              <Icon
                size={15}
                className={`mt-0.5 shrink-0 ${selected ? "text-signal-hover" : "text-ink-muted"}`}
                aria-hidden="true"
              />
              <span className="min-w-0 flex flex-col gap-0.5">
                <span className="text-xs font-semibold leading-snug">{label}</span>
                <span className="text-[11px] font-normal leading-snug text-ink-muted">{desc}</span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function NotFound() {
  const { t } = useTranslation();
  const { localizePath } = useLocale();
  return (
    <section className="w-full max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-20">
      <div className="surface-card flex flex-col items-start gap-4 rounded-2xl p-6">
        <h1 className="detail-title m-0 font-bold text-ink">{t("notFound.title")}</h1>
        <p className="m-0 text-base text-ink-muted">{t("notFound.desc")}</p>
        <Link
          className="keycap-primary inline-flex h-10 items-center rounded-xl px-4 text-sm font-semibold"
          to={localizePath("/catalog")}
        >
          {t("home.browseCatalog")}
        </Link>
      </div>
    </section>
  );
}

const FOOTER_CATEGORIES = ["文件传输", "办公效率", "开发工具", "系统工具", "笔记与知识库", "影音媒体"];
const FOOTER_PLATFORMS = ["Windows", "macOS", "Linux", "Android", "iOS"];

function RouteLoadError() {
  const { t } = useTranslation();
  return (
    <div className="w-full max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8" role="alert">
      {t("errorBoundary.loadFailed")}
      <button type="button" className="ml-2 cursor-pointer text-signal-hover underline" onClick={() => window.location.reload()}>
        {t("errorBoundary.reload")}
      </button>
    </div>
  );
}

const lazyPages = deferredPages.map(({ route, path, load }) => ({
  route,
  path,
  Component: lazy(() => load().catch(() => ({ default: RouteLoadError }))),
}));

export function AppShell({ initialPage }: { initialPage?: LoadedPage }) {
  const { pathname, search } = useLocation();
  const initialData = useInitialData();
  const { t } = useTranslation();
  const { locale, isZh, localizePath } = useLocale();
  const isSsrNotFound =
    initialData?.route === "not-found" &&
    pathname === initialData.pathname &&
    (initialData.search === undefined || search === initialData.search);
  const { mode, setMode } = useTheme();
  const [commandOpen, setCommandOpen] = useState(false);
  const [chatAvailable, setChatAvailable] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/software-chat")
      .then((res) => (res.ok ? res.json() : { available: false }))
      .then((data: { available?: boolean }) => {
        if (active) setChatAvailable(Boolean(data?.available));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const params = new URLSearchParams(search);
  const { strippedPathname } = extractLocaleFromPathname(pathname);
  const isHome = strippedPathname === "/";
  const isTrendingView = strippedPathname === "/catalog" && params.get("sort") === "trending";
  const isGithubBoardView = strippedPathname === "/trending";
  const isWeeklyView = strippedPathname === "/weekly" || strippedPathname.startsWith("/weekly/");
  const isStarsView = strippedPathname === "/catalog" && params.get("sort") === "stars";
  const isCollectionsView = strippedPathname === "/collections" || strippedPathname.startsWith("/collections/");
  const isCompareView = strippedPathname === "/compare" || strippedPathname.startsWith("/compare/");
  const isPackView = strippedPathname === "/pack";
  const isChatView = strippedPathname === "/chat";
  const isCatalogMain =
    (strippedPathname === "/catalog" && !isStarsView && !isTrendingView) ||
    strippedPathname.startsWith("/category/");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      if (
        event.key === "/" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        strippedPathname !== "/catalog"
      ) {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [strippedPathname]);

  const rssHref = getFeedHref("rss", locale);
  const atomHref = getFeedHref("atom", locale);
  const llmsHref = getFeedHref("llms", locale);

  const footerLinks = [
    { label: t("footer.rss"), href: rssHref, external: false },
    { label: t("footer.llmsIndex"), href: llmsHref, external: false },
    { label: "MCP", href: "/mcp-guide.html", external: false },
    ...(isZh ? [{ label: "浙ICP备2026067260号-1", href: "https://beian.miit.gov.cn/", external: true }, { label: "浙公网安备33010202006610号", href: "https://beian.mps.gov.cn/#/query/webSearch?code=33010202006610", external: true }] : []),
  ] as const;

  const catalogPageObj = lazyPages.find((p) => p.route === "catalog")!;
  const CatalogPageComponent =
    initialPage?.route === "catalog" ? initialPage.Component : catalogPageObj.Component;

  return (
    <div className="min-h-screen flex flex-col bg-paper text-ink">
      <TopProgressBar locationKey={`${pathname}${search}`} />
      <header className="site-header sticky top-0 z-40 border-b border-ink-faint">
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 min-h-[60px] py-2 lg:py-0 flex flex-wrap lg:flex-nowrap items-center justify-between gap-x-4 gap-y-2">
          <div className="contents lg:flex lg:items-center lg:gap-6 lg:min-w-0">
            <Link
              className="flex items-center gap-2.5 group shrink-0 whitespace-nowrap"
              to={localizePath("/")}
            >
              <BrandLogo />
              {isZh ? (
                <span className="flex items-baseline gap-1.5">
                  <span className="font-display text-lg font-bold tracking-tight text-ink">{SITE_BRAND_ZH}</span>
                  <span className="hidden sm:inline font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                    {SITE_BRAND_EN}
                  </span>
                </span>
              ) : (
                <span className="font-display text-lg font-bold tracking-tight text-ink">{SITE_BRAND_EN}</span>
              )}
            </Link>

            <nav
              className="order-last w-full lg:order-none lg:w-auto flex items-center flex-nowrap overflow-x-auto lg:overflow-visible gap-1 pt-1.5 lg:pt-0 border-t border-ink-faint lg:border-t-0"
              aria-label={t("nav.mainAria")}
            >
              <Link
                className="nav-channel whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg text-sm font-medium"
                data-active={isHome}
                to={localizePath("/")}
              >
                {t("nav.home")}
              </Link>
              <Link
                className="nav-channel whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg text-sm font-medium"
                data-active={isCatalogMain}
                to={localizePath("/catalog")}
              >
                {t("nav.catalog")}
              </Link>
              <Link
                className="nav-channel whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg text-sm font-medium"
                data-active={isCollectionsView}
                to={localizePath("/collections")}
              >
                {t("nav.collections")}
              </Link>
              <RankingsMenu
                isTrendingView={isTrendingView}
                isGithubBoardView={isGithubBoardView}
                isWeeklyView={isWeeklyView}
                pathname={pathname}
                search={search}
              />
              <Link
                className="nav-channel whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg text-sm font-medium"
                data-active={isCompareView}
                to={localizePath("/compare")}
              >
                {t("nav.compare")}
              </Link>
              <Link
                className="nav-channel whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg text-sm font-medium"
                data-active={isPackView}
                to={localizePath("/pack")}
              >
                {isZh ? "装机清单" : "Install Pack"}
              </Link>
              {chatAvailable && (
                <Link
                  className="nav-channel inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-lg text-sm font-medium"
                  data-active={isChatView}
                  to={localizePath("/chat")}
                >
                  <Sparkles size={13} className="text-signal" aria-hidden="true" />
                  {t("nav.chat")}
                </Link>
              )}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="keycap-secondary inline-flex items-center justify-between gap-2 h-8 px-2.5 sm:px-3 min-[1120px]:min-w-[148px] rounded-[9px] text-xs text-ink-muted hover:text-ink cursor-pointer"
              aria-label={`${t("nav.searchShortcut")}… ⌘K`}
            >
              <span className="inline-flex items-center gap-2">
                <Search size={14} aria-hidden="true" />
                <span className="hidden sm:inline">{t("nav.searchShortcut")}…</span>
              </span>
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded border border-ink-faint bg-well font-mono text-[10px] leading-none text-ink-muted">
                ⌘K
              </kbd>
            </button>

            <LanguageSwitcher />
            <ThemeToggle mode={mode} setMode={setMode} />
          </div>
        </div>
      </header>

      <main className="flex-1 flex flex-col bg-paper">
        {isSsrNotFound ? (
          <NotFound />
        ) : (
          <Suspense fallback={<RouteProgressFallback label={t("common.loading")} />}>
            <Routes>
              {SUPPORTED_LOCALES.flatMap((code) => {
                const prefix = LOCALE_CONFIGS[code].pathPrefix;
                return [
                  <Route
                    key={`home-${code}`}
                    path={prefix || "/"}
                    element={<Home onOpenCommandSearch={() => setCommandOpen(true)} />}
                  />,
                  <Route
                    key={`category-${code}`}
                    path={`${prefix}/category/:categorySlug`}
                    element={<CatalogPageComponent />}
                  />,
                  ...lazyPages.map(({ route, path, Component }) => {
                    const Page = initialPage?.route === route ? initialPage.Component : Component;
                    return <Route key={`${route}-${code}`} path={`${prefix}${path}`} element={<Page />} />;
                  }),
                ];
              })}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        )}
      </main>

      <footer className="border-t border-ink-faint bg-paper-dim">
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-10 flex flex-col gap-8">
          <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,0.75fr)_minmax(0,0.85fr)] gap-10">
            <div className="flex flex-col gap-3 max-w-[380px]">
              <Link className="inline-flex items-center gap-2.5 group w-fit" to={localizePath("/")}>
                <BrandLogo />
                <div className="flex items-baseline gap-2">
                  <span className="font-display text-base font-bold tracking-tight text-ink">
                    {isZh ? SITE_BRAND_NAME : SITE_BRAND_EN}
                  </span>
                  <span className="text-xs text-ink-muted">{t("brand.subtitle")}</span>
                </div>
              </Link>
              <p className="m-0 text-xs leading-[1.75] text-ink-muted">{t("brand.tagline")}</p>
              <p className="m-0 inline-flex items-center gap-2 pt-1 text-xs text-ink-muted">
                <span className="led-dot !size-1.5 shrink-0" aria-hidden="true" />
                {t("footer.sourcePill")}
              </p>
              <RepositorySubmission />
            </div>

            <div className="flex flex-col gap-3">
              <span className="text-xs font-bold text-ink">{t("footer.topCategories")}</span>
              <ul className="list-none p-0 m-0 grid grid-cols-2 gap-x-6 gap-y-2 text-xs text-ink-muted">
                {FOOTER_CATEGORIES.map((cat) => (
                  <li key={cat}>
                    <Link
                      to={buildCatalogUrl("", { category: cat }, locale)}
                      className="hover:text-ink transition-colors w-fit inline-block"
                    >
                      {getCategoryLabel(cat, locale)}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-3">
              <span className="text-xs font-bold text-ink">{t("footer.platforms")}</span>
              <ul className="list-none p-0 m-0 grid grid-cols-2 md:grid-cols-1 gap-x-6 gap-y-2 text-xs text-ink-muted">
                {FOOTER_PLATFORMS.map((plat) => (
                  <li key={plat}>
                    <Link
                      to={localizePath(`/catalog?platform=${encodeURIComponent(plat)}`)}
                      className="font-mono hover:text-ink transition-colors w-fit inline-block"
                    >
                      {plat}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-3">
              <span className="text-xs font-bold text-ink">{t("footer.feedsFiling")}</span>
              <ul className="list-none p-0 m-0 flex flex-wrap md:flex-col gap-x-6 gap-y-2 text-xs text-ink-muted">
                {footerLinks.map((entry) => (
                  <li key={entry.href}>
                    <a
                      href={entry.href}
                      target={entry.external ? "_blank" : undefined}
                      rel={entry.external ? "noopener noreferrer" : undefined}
                      className="hover:text-ink transition-colors w-fit inline-block"
                    >
                      {entry.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="pt-5 border-t border-ink-faint flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                {isZh ? `${SITE_BRAND_NAME} · ${t("brand.subtitle")}` : `${SITE_BRAND_EN} · ${t("brand.subtitle")}`}
              </span>
              <Link to={localizePath("/collections")} className="hover:text-ink transition-colors">
                {t("nav.collections")}
              </Link>
              <Link to={localizePath("/compare")} className="hover:text-ink transition-colors">
                {t("nav.compare")}
              </Link>
              <Link to={localizePath("/trending")} className="hover:text-ink transition-colors">
                {t("nav.dailyBoard")}
              </Link>
              <Link to={localizePath("/weekly")} className="hover:text-ink transition-colors">
                {t("nav.weeklyDigest")}
              </Link>
              <Link to={localizePath("/about")} className="hover:text-ink transition-colors">
                {t("footer.about")}
              </Link>
              <a
                href={rssHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-signal-hover transition-colors"
              >
                <Rss size={12} aria-hidden="true" />
                <span>RSS</span>
              </a>
              <a
                href={atomHref}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-signal-hover transition-colors"
              >
                Atom
              </a>
            </div>
            <span>{t("footer.statementShort")}</span>
          </div>
        </div>
      </footer>

      <CompareBar />
      <InstallPackBar />
      <CommandSearch open={commandOpen} onClose={() => setCommandOpen(false)} />
    </div>
  );
}

export default function App({
  initialData = null,
  initialPage,
}: {
  initialData?: InitialPageData | null;
  initialPage?: LoadedPage;
}) {
  const initialLocale =
    initialData?.locale ??
    (typeof window !== "undefined" ? extractLocaleFromPathname(window.location.pathname).locale : "en");
  const i18nInstance = getClientI18n(initialLocale);

  return (
    <I18nextProvider i18n={i18nInstance}>
      <InitialDataProvider value={initialData}>
        <CompareProvider>
          <BrowserRouter>
            <LocaleProvider initialLocale={initialLocale}>
              <AppShell initialPage={initialPage} />
            </LocaleProvider>
          </BrowserRouter>
        </CompareProvider>
      </InitialDataProvider>
    </I18nextProvider>
  );
}

function RepositorySubmission() {
  const { t } = useTranslation();
  const [canNotify, setCanNotify] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  return (
    <form className="flex flex-col gap-2 text-xs" onSubmit={async (event) => {
      event.preventDefault();
      if (sending) return;
      const form = event.currentTarget;
      const fields = new FormData(form);
      const url = fields.get("url");
      const email = String(fields.get("email") ?? "").trim();
      setSending(true);
      setMessage("");
      try {
        const res = await fetch("/api/submissions", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, email }),
        });
        if (res.ok) {
          setMessage(res.status === 202 ? t("footer.queued") : t("footer.existing"));
          form.reset();
        } else if (res.status === 400 || res.status === 422) setMessage(t("footer.invalidRepo"));
        else setMessage(res.status === 429 ? t("footer.busy") : t("footer.submitError"));
      } catch {
        setMessage(t("footer.submitError"));
      } finally {
        setSending(false);
      }
    }}>
      <label className="font-bold text-ink" htmlFor="repo-url">{t("footer.suggest")}</label>
      {canNotify && (
        <label className="flex flex-col gap-1 text-ink-muted">
          {t("footer.noticeEmail")}
          <input name="email" type="email" autoComplete="email" maxLength={254} disabled={sending}
            className="min-w-0 rounded border border-ink-faint bg-paper px-2 py-2 text-ink" />
        </label>
      )}
      <div className="flex gap-2">
        <input onFocus={() => {
          if (!canNotify) void fetch("/api/submissions/options").then(r => r.json())
            .then(data => setCanNotify(data.email === true)).catch(() => {});
        }} id="repo-url" name="url" type="url" required maxLength={170} disabled={sending}
          className="min-w-0 flex-1 rounded border border-ink-faint bg-paper px-2 py-2"
          placeholder="https://github.com/owner/repo" />
        <button type="submit" disabled={sending} className="rounded bg-ink px-3 text-paper disabled:opacity-50">
          {sending ? "…" : t("footer.submit")}
        </button>
      </div>
      <span role="status">{message}</span>
    </form>
  );
}
