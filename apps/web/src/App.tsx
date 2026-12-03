import { useEffect, useState } from "react";
import { Monitor, Moon, Rss, Search, Sun } from "lucide-react";
import { BrowserRouter, Link, Route, Routes, useLocation } from "react-router-dom";
import { CommandSearch } from "./components/CommandSearch.tsx";
import { CompareBar } from "./components/CompareBar.tsx";
import { CompareProvider } from "./lib/compare.tsx";
import { SITE_BRAND_EN, SITE_BRAND_NAME, SITE_BRAND_ZH, SITE_ICON_URL, SITE_SUBTITLE } from "./lib/seo.ts";
import { InitialDataProvider, useInitialData, type InitialPageData } from "./lib/ssr-data.ts";
import { useTheme, type ThemeMode } from "./lib/theme.ts";
import Catalog from "./pages/Catalog.tsx";
import Chat from "./pages/Chat.tsx";
import CollectionDetail from "./pages/CollectionDetail.tsx";
import Collections from "./pages/Collections.tsx";
import Compare from "./pages/Compare.tsx";
import Detail from "./pages/Detail.tsx";
import Home from "./pages/Home.tsx";
import SitePolicy from "./pages/SitePolicy.tsx";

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
  const options: Array<{ value: ThemeMode; label: string; icon: typeof Sun }> = [
    { value: "light", label: "浅色模式", icon: Sun },
    { value: "system", label: "跟随系统", icon: Monitor },
    { value: "dark", label: "深色模式", icon: Moon },
  ];

  return (
    <div
      className="inline-flex items-center rounded-xl border border-ink-faint bg-paper-dim p-0.5"
      role="group"
      aria-label="切换显示主题"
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
              active ? "bg-surface-focus text-ink shadow-xs" : "text-ink-muted hover:text-ink"
            }`}
          >
            <Icon size={14} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

function NotFound() {
  return (
    <section className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-20 flex flex-col items-start gap-4">
      <h1 className="detail-title m-0 font-bold text-ink">页面不存在</h1>
      <p className="m-0 text-base text-ink-muted">没有找到这个页面或对应的软件记录。</p>
      <Link
        className="inline-flex items-center justify-center h-10 px-4 rounded-xl border border-ink-faint bg-paper-dim text-sm font-semibold text-ink hover:border-border-hover hover:bg-surface-focus transition-colors"
        to="/catalog"
      >
        回到软件目录
      </Link>
    </section>
  );
}

const FOOTER_CATEGORIES = ["文件传输", "办公效率", "开发工具", "系统工具", "笔记与知识库", "影音媒体"];
const FOOTER_PLATFORMS = ["Windows", "macOS", "Linux", "Android", "iOS"];
const FOOTER_ECOSYSTEM_LINKS = [
  { label: "今日热点 AI", href: "https://news.ljhboard.cn/", external: true },
  { label: "ljh.notes 博客", href: "https://blog.ljhboard.cn/", external: true },
  { label: "Token Paper", href: "https://token.ljhboard.cn/", external: true },
  { label: "RSS 更新订阅", href: "/rss.xml", external: false },
  { label: "LLMs 目录索引", href: "/llms.txt", external: false },
] as const;

export function AppShell() {
  const { pathname, search } = useLocation();
  const initialData = useInitialData();
  const isSsrNotFound = initialData?.route === "not-found" && pathname === initialData.pathname;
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
  const isHome = pathname === "/";
  const isTrendingView = pathname === "/catalog" && params.get("sort") === "trending";
  const isStarsView = pathname === "/catalog" && params.get("sort") === "stars";
  const isCollectionsView = pathname === "/collections" || pathname.startsWith("/collections/");
  const isCompareView = pathname === "/compare" || pathname.startsWith("/compare/");
  const isChatView = pathname === "/chat";
  const isCatalogMain = pathname === "/catalog" && !isStarsView && !isTrendingView;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && pathname !== "/catalog") {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pathname]);

  return (
    <div className="min-h-screen flex flex-col bg-paper text-ink">
      <header className="site-header sticky top-0 z-40 border-b border-ink-faint">
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 min-h-[58px] py-2 min-[1120px]:py-0 flex flex-wrap min-[1120px]:flex-nowrap items-center justify-between gap-x-4 gap-y-2">
          <div className="contents min-[1120px]:flex min-[1120px]:items-center min-[1120px]:gap-6 min-[1120px]:min-w-0">
            <Link className="flex items-center gap-2.5 group shrink-0 whitespace-nowrap" to="/">
              <BrandLogo />
              <span className="flex items-baseline gap-1.5">
                <span className="font-display text-lg font-bold tracking-tight text-ink">{SITE_BRAND_ZH}</span>
                <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                  {SITE_BRAND_EN}
                </span>
              </span>
            </Link>

            <nav
              className="order-last w-full min-[1120px]:order-none min-[1120px]:w-auto flex items-center flex-wrap min-[1120px]:flex-nowrap gap-1 pt-1 min-[1120px]:pt-0 border-t border-ink-faint min-[1120px]:border-t-0"
              aria-label="主导航"
            >
              <Link
                className={`whitespace-nowrap shrink-0 px-2.5 sm:px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  isHome ? "bg-surface-focus text-ink" : "text-ink-muted hover:text-ink hover:bg-surface-focus"
                }`}
                to="/"
              >
                首页
              </Link>
              <Link
                className={`whitespace-nowrap shrink-0 px-2.5 sm:px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  isCatalogMain ? "bg-surface-focus text-ink" : "text-ink-muted hover:text-ink hover:bg-surface-focus"
                }`}
                to="/catalog"
              >
                软件目录
              </Link>
              <Link
                className={`whitespace-nowrap shrink-0 px-2.5 sm:px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  isCollectionsView ? "bg-surface-focus text-ink" : "text-ink-muted hover:text-ink hover:bg-surface-focus"
                }`}
                to="/collections"
              >
                平替合集
              </Link>
              <Link
                className={`hidden md:inline-flex whitespace-nowrap shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  isTrendingView ? "bg-surface-focus text-ink" : "text-ink-muted hover:text-ink hover:bg-surface-focus"
                }`}
                to="/catalog?sort=trending"
              >
                本周热门
              </Link>
              <Link
                className={`hidden lg:inline-flex whitespace-nowrap shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  isCompareView ? "bg-surface-focus text-ink" : "text-ink-muted hover:text-ink hover:bg-surface-focus"
                }`}
                to="/compare"
              >
                软件对比
              </Link>
              {chatAvailable && (
                <Link
                  className={`whitespace-nowrap shrink-0 px-2.5 sm:px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                    isChatView ? "bg-surface-focus text-ink" : "text-ink-muted hover:text-ink hover:bg-surface-focus"
                  }`}
                  to="/chat"
                >
                  AI 找软件
                </Link>
              )}
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="keycap-secondary inline-flex items-center gap-2 h-8 px-2.5 sm:px-3 rounded-[9px] text-xs text-ink-muted hover:text-ink cursor-pointer"
              aria-label="打开全局快速搜索"
            >
              <Search size={14} aria-hidden="true" />
              <span className="hidden sm:inline">快速搜索…</span>
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded border border-ink-faint bg-well font-mono text-xs text-ink-muted">
                ⌘K
              </kbd>
            </button>

            <ThemeToggle mode={mode} setMode={setMode} />
          </div>
        </div>
      </header>

      <main className="flex-1 flex flex-col bg-paper">
        {isSsrNotFound ? (
          <NotFound />
        ) : (
          <Routes>
            <Route path="/" element={<Home onOpenCommandSearch={() => setCommandOpen(true)} />} />
            <Route path="/catalog" element={<Catalog />} />
            <Route path="/collections" element={<Collections />} />
            <Route path="/collections/:slug" element={<CollectionDetail />} />
            <Route path="/compare" element={<Compare />} />
            <Route path="/compare/:pair" element={<Compare />} />
            <Route path="/chat" element={<Chat />} />
            <Route path="/about" element={<SitePolicy />} />
            <Route path="/software/:slug" element={<Detail />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        )}
      </main>

      <footer className="border-t border-ink-faint bg-paper-dim">
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-10 flex flex-col gap-8">
          <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,0.75fr)_minmax(0,0.85fr)] gap-10">
            <div className="flex flex-col gap-3 max-w-[380px]">
              <Link className="inline-flex items-center gap-2.5 group w-fit" to="/">
                <BrandLogo />
                <div className="flex items-baseline gap-2">
                  <span className="font-display text-base font-bold tracking-tight text-ink">{SITE_BRAND_NAME}</span>
                  <span className="text-xs text-ink-muted">{SITE_SUBTITLE}</span>
                </div>
              </Link>
              <p className="m-0 text-xs leading-[1.75] text-ink-muted">
                精选持续维护的 GitHub 开源桌面与跨端软件，自动匹配系统架构，提供中文功能导读与国内网盘高速下载。
              </p>
              <div className="pt-1">
                <ThemeToggle mode={mode} setMode={setMode} />
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <span className="text-xs font-bold text-ink">热门分类</span>
              <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs text-ink-muted">
                {FOOTER_CATEGORIES.map((cat) => (
                  <Link
                    key={cat}
                    to={`/catalog?category=${encodeURIComponent(cat)}`}
                    className="hover:text-ink transition-colors w-fit"
                  >
                    {cat}
                  </Link>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <span className="text-xs font-bold text-ink">适用平台</span>
              <div className="grid grid-cols-2 md:grid-cols-1 gap-x-6 gap-y-2 text-xs text-ink-muted">
                {FOOTER_PLATFORMS.map((plat) => (
                  <Link
                    key={plat}
                    to={`/catalog?platform=${encodeURIComponent(plat)}`}
                    className="font-mono hover:text-ink transition-colors w-fit"
                  >
                    {plat}
                  </Link>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <span className="text-xs font-bold text-ink">关联与订阅</span>
              <div className="grid grid-cols-2 md:grid-cols-1 gap-x-6 gap-y-2 text-xs text-ink-muted">
                {FOOTER_ECOSYSTEM_LINKS.map((entry) => (
                  <a
                    key={entry.href}
                    href={entry.href}
                    target={entry.external ? "_blank" : undefined}
                    rel={entry.external ? "noopener noreferrer" : undefined}
                    className="hover:text-ink transition-colors w-fit"
                  >
                    {entry.label}
                  </a>
                ))}
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-ink-faint flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                {SITE_BRAND_NAME} · {SITE_SUBTITLE}
              </span>
              <Link to="/collections" className="hover:text-ink transition-colors">
                平替合集
              </Link>
              <Link to="/compare" className="hover:text-ink transition-colors">
                软件对比
              </Link>
              <Link to="/about" className="hover:text-ink transition-colors">
                关于与说明
              </Link>
              <a
                href="/rss.xml"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-signal-hover transition-colors"
              >
                <Rss size={12} aria-hidden="true" />
                <span>RSS</span>
              </a>
              <a
                href="/atom.xml"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-signal-hover transition-colors"
              >
                Atom
              </a>
            </div>
            <span>软件版权与许可归属各开源项目原作者，安装包直链源自 GitHub Releases</span>
          </div>
        </div>
      </footer>

      <CompareBar />
      <CommandSearch open={commandOpen} onClose={() => setCommandOpen(false)} />
    </div>
  );
}

export default function App({ initialData = null }: { initialData?: InitialPageData | null }) {
  return (
    <InitialDataProvider value={initialData}>
      <CompareProvider>
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      </CompareProvider>
    </InitialDataProvider>
  );
}
