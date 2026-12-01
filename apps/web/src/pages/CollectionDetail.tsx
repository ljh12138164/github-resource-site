import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronRight, Scale } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import type { CollectionDetail as CollectionDetailType, CollectionSummary } from "@openpick/shared/software";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { api } from "../lib/api.ts";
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

  const comparePairHref =
    collection && collection.items.length >= 2
      ? `/compare/${encodeURIComponent(
          collection.items
            .slice(0, 3)
            .map((i) => i.slug)
            .join("-vs-"),
        )}`
      : "";

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 flex flex-col gap-6">
        <nav className="flex items-center gap-1.5 text-xs text-ink-muted" aria-label="面包屑导航">
          <Link to="/collections" className="inline-flex items-center gap-1 font-medium hover:text-ink transition-colors">
            <ArrowLeft size={14} />
            <span>平替与合集</span>
          </Link>
          {collection && (
            <>
              <ChevronRight size={13} className="opacity-50" />
              <span className="text-ink font-medium">{collection.title}</span>
            </>
          )}
        </nav>

        {loading ? (
          <div className="surface-card rounded-2xl p-6 h-[180px] animate-pulse" />
        ) : error || !collection ? (
          <Card className="p-8 flex flex-wrap items-center justify-between gap-4">
            <span className="text-sm text-ink">{error || "专题合集不存在"}</span>
            <Button asChild variant="outline" size="sm">
              <Link to="/collections">返回全部专题</Link>
            </Button>
          </Card>
        ) : (
          <>
            <Card className="p-6 sm:p-8 flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    className={
                      collection.kind === "alternative"
                        ? "bg-signal-bg text-signal-hover border-signal/35"
                        : ""
                    }
                  >
                    {collection.kind === "alternative"
                      ? collection.replacesName
                        ? `商业平替 · 替代 ${collection.replacesName}`
                        : "商业软件开源平替"
                      : "精选场景合集"}
                  </Badge>
                  <Badge variant="mono">收录 {collection.itemCount} 款</Badge>
                </div>

                {comparePairHref && (
                  <Button asChild variant="secondary" size="sm">
                    <Link to={comparePairHref}>
                      <Scale size={14} />
                      <span>一键对比前 {Math.min(3, collection.items.length)} 款</span>
                    </Link>
                  </Button>
                )}
              </div>

              <h1 className="m-0 text-2xl sm:text-3xl font-bold tracking-tight text-ink">{collection.title}</h1>

              {collection.description ? (
                <p className="m-0 max-w-[74ch] text-sm sm:text-[15px] leading-[1.75] text-ink-muted">
                  {collection.description}
                </p>
              ) : collection.subtitle ? (
                <p className="m-0 max-w-[74ch] text-sm sm:text-[15px] leading-[1.75] text-ink-muted">
                  {collection.subtitle}
                </p>
              ) : null}

              {collection.filterTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {collection.filterTags.map((tag) => (
                    <Link key={tag} to={`/catalog?tag=${encodeURIComponent(tag)}`}>
                      <Badge className="hover:border-border-hover hover:text-ink">#{tag}</Badge>
                    </Link>
                  ))}
                </div>
              )}
            </Card>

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
              <section className="mt-6 pt-8 border-t border-ink-faint flex flex-col gap-4" aria-label="更多开源专题">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="m-0 text-lg font-bold text-ink">更多开源平替与合集</h2>
                  <Link
                    to="/collections"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted hover:text-signal-hover"
                  >
                    <span>全部专题</span>
                    <ArrowRight size={13} />
                  </Link>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {otherCollections.map((col) => (
                    <Link
                      key={col.slug}
                      to={`/collections/${encodeURIComponent(col.slug)}`}
                      className="surface-card rounded-xl p-4 flex flex-col gap-1.5 hover:border-border-hover transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-ink truncate">{col.title}</span>
                        <span className="font-mono text-xs text-ink-muted shrink-0">{col.itemCount} 款</span>
                      </div>
                      <p className="m-0 text-xs text-ink-muted line-clamp-2">{col.subtitle}</p>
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
