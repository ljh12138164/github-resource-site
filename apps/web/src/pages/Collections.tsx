import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Layers, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";
import type { CollectionSummary } from "@openpick/shared/software";
import { ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Card } from "../components/ui/card.tsx";
import { api } from "../lib/api.ts";
import { applyCollectionsIndexSeo } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

function CollectionCard({ col }: { col: CollectionSummary }) {
  const isAlt = col.kind === "alternative";
  return (
    <Link
      to={`/collections/${encodeURIComponent(col.slug)}`}
      className="spotlight-card group rounded-2xl p-5 flex flex-col justify-between gap-4 text-left h-full"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Badge variant={isAlt ? "default" : "mono"} className={isAlt ? "bg-signal-bg text-signal-hover border-signal/35" : ""}>
            {isAlt ? (col.replacesName ? `替代 ${col.replacesName}` : "开源平替") : "场景合集"}
          </Badge>
          <span className="font-mono tabular-nums text-xs text-ink-muted">{col.itemCount} 款软件</span>
        </div>

        <div>
          <h2 className="m-0 text-lg font-bold tracking-tight text-ink group-hover:text-signal-hover transition-colors">
            {col.title}
          </h2>
          {col.subtitle && (
            <p className="mt-1.5 mb-0 text-[13.5px] leading-[1.65] text-ink-muted line-clamp-2">{col.subtitle}</p>
          )}
        </div>
      </div>

      <div className="pt-3 border-t border-ink-faint flex items-center justify-between gap-3">
        <div className="flex items-center -space-x-2 min-w-0">
          {col.previewItems.slice(0, 4).map((item) => (
            <ProjectAvatar
              key={item.slug}
              repositoryUrl={item.repositoryUrl}
              avatarUrl={item.avatarUrl}
              avatarProxyUrl={item.avatarProxyUrl}
              name={item.name}
              className="w-8 h-8 p-1 rounded-lg ring-2 ring-paper-dim shrink-0"
            />
          ))}
        </div>
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-signal-hover shrink-0">
          <span>查看专题</span>
          <ArrowRight size={13} />
        </span>
      </div>
    </Link>
  );
}

export default function Collections() {
  const initialData = useInitialData();
  const matched = initialData?.route === "collections" ? initialData : null;
  const [items, setItems] = useState<CollectionSummary[]>(() => matched?.collections ?? []);
  const [tab, setTab] = useState<"all" | "alternative" | "collection">("all");
  const [loading, setLoading] = useState(!matched);
  const skipInitialRef = useRef(Boolean(matched));

  useEffect(() => {
    if (skipInitialRef.current) {
      skipInitialRef.current = false;
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    api.api.collections
      .$get({}, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.items)) setItems(data.items);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    applyCollectionsIndexSeo(items);
  }, [items]);

  const alternatives = useMemo(() => items.filter((c) => c.kind === "alternative"), [items]);
  const bundles = useMemo(() => items.filter((c) => c.kind === "collection"), [items]);

  const showAlternatives = tab === "all" || tab === "alternative";
  const showBundles = tab === "all" || tab === "collection";

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-10 flex flex-col gap-8">
        <header className="flex flex-col gap-4 pb-6 border-b border-ink-faint">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-col gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-mono text-signal-hover">
                <span className="led-dot" aria-hidden="true" />
                <span>CURATED COLLECTIONS &amp; ALTERNATIVES</span>
              </span>
              <h1 className="m-0 text-2xl sm:text-3xl font-bold tracking-tight text-ink">
                开源平替与场景装机合集
              </h1>
              <p className="m-0 max-w-[64ch] text-sm leading-[1.7] text-ink-muted">
                不知道软件名字、只想找商业工具的免费开源替代品？按替代对象与常见装机场景整理，一键直达对比与国内网盘高速下载。
              </p>
            </div>

            <div
              className="inline-flex items-center gap-1 p-1 rounded-[10px] border border-ink-faint bg-well self-start"
              role="tablist"
              aria-label="筛选专题类型"
            >
              {[
                { key: "all", label: `全部 (${items.length})` },
                { key: "alternative", label: `商业软件平替 (${alternatives.length})` },
                { key: "collection", label: `场景装机合集 (${bundles.length})` },
              ].map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === entry.key}
                  onClick={() => setTab(entry.key as typeof tab)}
                  className={`px-3 py-1.5 rounded-[7px] text-xs font-semibold transition-colors cursor-pointer ${
                    tab === entry.key
                      ? "bg-surface-elevated text-ink border border-border-hover shadow-xs"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </div>
        </header>

        {loading && items.length === 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="surface-card rounded-2xl p-5 h-[196px] animate-pulse" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <Card className="p-8 text-sm text-ink-muted">暂无已发布的专题合集。</Card>
        ) : (
          <div className="flex flex-col gap-10">
            {showAlternatives && alternatives.length > 0 && (
              <section className="flex flex-col gap-4" aria-label="商业软件开源平替">
                <div className="flex items-center gap-2">
                  <Sparkles size={17} className="text-signal-hover" aria-hidden="true" />
                  <h2 className="m-0 text-lg font-bold text-ink">商业软件开源平替</h2>
                  <span className="font-mono text-xs text-ink-muted">({alternatives.length})</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {alternatives.map((col) => (
                    <CollectionCard key={col.slug} col={col} />
                  ))}
                </div>
              </section>
            )}

            {showBundles && bundles.length > 0 && (
              <section className="flex flex-col gap-4" aria-label="场景装机合集">
                <div className="flex items-center gap-2">
                  <Layers size={17} className="text-signal-hover" aria-hidden="true" />
                  <h2 className="m-0 text-lg font-bold text-ink">场景装机合集</h2>
                  <span className="font-mono text-xs text-ink-muted">({bundles.length})</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {bundles.map((col) => (
                    <CollectionCard key={col.slug} col={col} />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
