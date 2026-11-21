import { Suspense, lazy } from "react";
import { BrowserRouter, Link, Route, Routes, useLocation } from "react-router-dom";
import { SITE_BRAND_NAME, SITE_SUBTITLE } from "./lib/seo.ts";
import { InitialDataProvider, type InitialPageData } from "./lib/ssr-data.ts";
import Catalog from "./pages/Catalog.tsx";
import Detail from "./pages/Detail.tsx";

const Admin = lazy(() => import("./pages/Admin.tsx"));

function isLocalBrowserHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function BrandLogo() {
  return (
    <svg
      width="36"
      height="36"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="shrink-0 rounded-xl transition-transform group-hover:scale-[1.03]"
    >
      <rect width="64" height="64" rx="16" fill="#131C31" />
      <rect x="2" y="2" width="60" height="60" rx="14" stroke="#232832" strokeWidth="2" />
      <path
        d="M32 12L50 22.5V41.5L32 52L14 41.5V22.5L32 12Z"
        fill="#131C31"
        stroke="#3B82F6"
        strokeWidth="3.2"
        strokeLinejoin="round"
      />
      <path
        d="M32 12L50 22.5L32 33L14 22.5L32 12Z"
        fill="#2563EB"
        fillOpacity="0.4"
        stroke="#60A5FA"
        strokeWidth="2.6"
        strokeLinejoin="round"
      />
      <path d="M32 33V52" stroke="#3B82F6" strokeWidth="3.2" strokeLinecap="round" />
      <circle cx="32" cy="33" r="4.2" fill="#10B981" />
    </svg>
  );
}

function NotFound() {
  return (
    <section className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-16 flex flex-col items-start gap-4">
      <h1 className="detail-title m-0 font-bold text-ink">页面不存在</h1>
      <p className="m-0 text-base text-ink-muted">没有找到这个页面或对应的软件记录。</p>
      <Link className="btn-outline" to="/">
        回到软件目录
      </Link>
    </section>
  );
}

export function AppShell() {
  const { pathname } = useLocation();
  const isCatalog = pathname === "/" || pathname.startsWith("/software/");
  const allowLocalAdmin = isLocalBrowserHost();

  return (
    <div className="min-h-screen flex flex-col bg-paper text-ink">
      <header className="border-b border-ink-faint bg-paper-dim">
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 min-h-[62px] flex items-center justify-between gap-4">
          <div className="flex items-center gap-7 min-w-0">
            <Link className="flex items-center gap-3 group" to="/">
              <BrandLogo />
              <div className="flex flex-col leading-tight">
                <span className="font-display text-lg font-bold tracking-tight text-ink">{SITE_BRAND_NAME}</span>
                <span className="text-xs text-ink-muted">{SITE_SUBTITLE}</span>
              </div>
            </Link>

            <nav className="flex items-center gap-1" aria-label="主导航">
              <Link
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  isCatalog ? "bg-surface-focus text-ink" : "text-ink-muted hover:text-ink hover:bg-surface-focus"
                }`}
                to="/"
              >
                软件目录
              </Link>
            </nav>
          </div>
        </div>
      </header>

      <main className="flex-1 bg-paper">
        <Routes>
          <Route path="/" element={<Catalog />} />
          <Route path="/software/:slug" element={<Detail />} />
          {allowLocalAdmin && (
            <Route
              path="/admin"
              element={
                <Suspense fallback={<div className="max-w-[1120px] mx-auto px-6 py-8 text-base">正在加载…</div>}>
                  <Admin />
                </Suspense>
              }
            />
          )}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>

      <footer className="border-t border-ink-faint bg-paper-dim">
        <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-5 flex flex-wrap justify-between gap-x-6 gap-y-2 text-sm text-ink-muted">
          <span>
            {SITE_BRAND_NAME} · {SITE_SUBTITLE}
          </span>
        </div>
      </footer>
    </div>
  );
}

export default function App({ initialData = null }: { initialData?: InitialPageData | null }) {
  return (
    <InitialDataProvider value={initialData}>
      <BrowserRouter>
        <AppShell />
      </BrowserRouter>
    </InitialDataProvider>
  );
}
