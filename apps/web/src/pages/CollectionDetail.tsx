import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronRight, Scale } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import type { CollectionDetail as CollectionDetailType, CollectionSummary } from "@openpick/shared/software";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { api } from "../lib/api.ts";
import { buildCompareHref, MAX_COMPARE_ITEMS } from "../lib/compare-url.ts";
import { detectSoftwareInterface } from "../lib/format.ts";
import { applyCollectionDetailSeo, SITE_DEFAULT_TITLE } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

export default function CollectionDetail() {
  const { slug = "" } = useParams();
  const initialData = useInitialData();
  const matched =
    initialData?.route === "collection-detail" && initialData.collection.slug === slug ? initialData : null;

  const [collection, setCollection] = useState<CollectionDetailType | null>(() => matched?.collection ?? null);
  const [otherCollections, setOtherCollections] = useState<CollectionSummary[]>(
    () => matched?.otherCollections ?? [],
  );
  const [loading, setLoading] = useState(!matched);
  const [error, setError] = useState("");
  const skipInitialRef = useRef(Boolean(matched));

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [slug]);

  useEffect(() => {
    if (skipInitialRef.current) {
      skipInitialRef.current = false;
      if (matched) applyCollectionDetailSeo(matched.collection);
      return () => {
        document.title = SITE_DEFAULT_TITLE;
      };
    }

    let cancelled = false;
    setLoading(true);
    setError("");
    Promise.all([
      api.api.collections[":slug"].$get({ param: { slug } }).then(async (res) => {
        if (!res.ok) throw new Error("专题合集不存在");
        return (await res.json()).collection;
      }),
      api.api.collections.$get({}).then(async (res) => (res.ok ? (await res.json()).items : [])),
    ])
      .then(([col, allCols]) => {
        if (cancelled) return;
        setCollection(col);
        setOtherCollections(allCols.filter((c) => c.slug !== col.slug).slice(0, 6));
        applyCollectionDetailSeo(col);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "加载专题失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      document.title = SITE_DEFAULT_TITLE;
    };
  }, [slug, matched]);

  const featuredCompareItems = collection?.items.slice(0, MAX_COMPARE_ITEMS) ?? [];
  const description = collection?.description || collection?.subtitle;

  const interfaceCounts = useMemo(() => {
    if (!collection) return { gui: 0, cli: 0 };
    let gui = 0;
    let cli = 0;
    for (const entry of collection.items) {
      const type = detectSoftwareInterface(entry);
      if (type === "gui") gui += 1;
      if (type === "cli") cli += 1;
    }
    return { gui, cli };
  }, [collection]);

  const handleCardSpotlight = (event: MouseEvent<HTMLAnchorElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--card-x", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--card-y", `${event.clientY - rect.top}px`);
  };

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 flex flex-col gap-6">
        <nav className="flex items-center gap-1.5 text-xs text-ink-muted" aria-label="面包屑导航">
          <Link to="/collections" className="inline-flex shrink-0 items-center gap-1 font-medium hover:text-ink transition-colors">
            <ArrowLeft size={14} aria-hidden="true" />
            <span>平替与合集</span>
          </Link>
          {collection?.slug === slug && (
            <>
              <ChevronRight size={13} className="shrink-0 opacity-50" aria-hidden="true" />
              <span className="min-w-0 text-ink font-medium" aria-current="page">{collection.title}</span>
            </>
          )}
        </nav>

        {loading ? (
          <div className="surface-card rounded-2xl p-6 h-[180px] animate-pulse" />
        ) : error || !collection ? (
          <Card className="p-8 flex flex-wrap items-center justify-between gap-4">
            <span className="text-sm text-ink">{error || "专题合集不存在"}</span>
            <Button asChild variant="secondary" size="sm">
              <Link to="/collections">返回全部专题</Link>
            </Button>
          </Card>
        ) : (
          <>
            <section className="surface-card flex flex-col gap-4 rounded-2xl p-6 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-ink-muted">
                <Badge>
                  {collection.kind === "alternative"
                    ? collection.replacesName
                      ? `替代 ${collection.replacesName}`
                      : "商业软件开源平替"
                    : "场景装机合集"}
                </Badge>
                <div className="font-mono tabular-nums">
                  {collection.itemCount} 款软件 · GUI {interfaceCounts.gui} · CLI {interfaceCounts.cli}
                </div>
              </div>

              <div className="flex flex-col items-start justify-between gap-4 sm:flex-row">
                <div className="flex flex-col gap-2.5 min-w-0 flex-1">
                  <h1 className="m-0 text-balance text-2xl sm:text-3xl font-bold tracking-tight text-ink">{collection.title}</h1>
                  {description && (
                    <p className="m-0 max-w-[74ch] text-sm sm:text-[15px] leading-[1.75] text-ink-muted">
                      {description}
                    </p>
                  )}
                </div>

                {featuredCompareItems.length >= 2 && (
                  <Link
                    to={buildCompareHref(featuredCompareItems.map((item) => item.slug))}
                    className="keycap-secondary inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3 text-xs font-semibold"
                  >
                    <Scale size={14} aria-hidden="true" />
                    <span>对比前 {featuredCompareItems.length} 款</span>
                  </Link>
                )}
              </div>

              {collection.filterTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-ink-faint">
                  {collection.filterTags.map((tag) => (
                    <Link key={tag} to={`/catalog?tag=${encodeURIComponent(tag)}`}>
                      <Badge variant="mono" className="hover:border-border-hover hover:text-ink">#{tag}</Badge>
                    </Link>
                  ))}
                </div>
              )}
            </section>

            {collection.items.length >= 2 && (
              <section
                className="surface-card overflow-hidden rounded-2xl"
                aria-labelledby="collection-decision-matrix"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-faint px-5 py-3.5">
                  <h2 id="collection-decision-matrix" className="m-0 text-sm font-bold text-ink">
                    选型速览对比
                  </h2>
                  <span className="font-mono text-xs text-ink-muted">
                    展示前 {Math.min(collection.items.length, 8)} 款代表方案
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-ink-faint text-ink-muted">
                        <th scope="col" className="px-5 py-2.5 font-semibold whitespace-nowrap">软件</th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">核心定位</th>
                        <th scope="col" className="px-4 py-2.5 font-semibold whitespace-nowrap">支持平台</th>
                        <th scope="col" className="px-5 py-2.5 font-semibold whitespace-nowrap">开源协议</th>
                      </tr>
                    </thead>
                    <tbody>
                      {collection.items.slice(0, 8).map((item) => (
                        <tr key={item.slug} className="border-b border-ink-faint/60 last:border-b-0">
                          <td className="px-5 py-3 font-semibold whitespace-nowrap">
                            <Link
                              to={`/software/${encodeURIComponent(item.slug)}`}
                              className="text-ink hover:text-signal-hover hover:underline underline-offset-4"
                            >
                              {item.name}
                            </Link>
                          </td>
                          <td className="px-4 py-3 text-ink-muted leading-relaxed min-w-[220px]">
                            {item.summary}
                          </td>
                          <td className="px-4 py-3 font-mono text-ink-muted whitespace-nowrap">
                            {item.platform}
                          </td>
                          <td className="px-5 py-3 font-mono text-ink-muted whitespace-nowrap">
                            {item.license || "开源协议"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {collection.items.length === 0 ? (
              <Card className="p-8 text-sm text-ink-muted">该专题正在持续收录中，欢迎稍后再来查看。</Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {collection.items.map((item) => (
                  <SoftwareCard key={item.slug} item={item} />
                ))}
              </div>
            )}

            {otherCollections.length > 0 && (
              <section className="mt-6 pt-8 border-t border-ink-faint flex flex-col gap-4" aria-labelledby="related-collections">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <h2 id="related-collections" className="m-0 text-lg font-bold text-ink">更多开源平替与合集</h2>
                  <Link
                    to="/collections"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted hover:text-ink hover:underline underline-offset-4"
                  >
                    <span>全部专题</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </Link>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {otherCollections.map((col) => (
                    <Link
                      key={col.slug}
                      to={`/collections/${encodeURIComponent(col.slug)}`}
                      onMouseMove={handleCardSpotlight}
                      className="spotlight-card group rounded-xl p-4 flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-ink-muted">
                          {col.kind === "alternative" ? "开源平替" : "场景合集"}
                        </span>
                        <span className="font-mono tabular-nums text-xs text-ink-muted shrink-0">{col.itemCount} 款</span>
                      </div>
                      <h3 className="m-0 text-sm font-bold text-ink group-hover:text-signal-hover transition-colors line-clamp-2">
                        {col.title}
                      </h3>
                      {col.subtitle && <p className="m-0 text-xs text-ink-muted line-clamp-2">{col.subtitle}</p>}
                    </Link>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
