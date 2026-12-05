import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Layers, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";
import type { CollectionSummary } from "@openpick/shared/software";
import { ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { Card } from "../components/ui/card.tsx";
import { api } from "../lib/api.ts";
import { applyCollectionsIndexSeo } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

function CollectionCard({ col }: { col: CollectionSummary }) {
  const isAlt = col.kind === "alternative";
  const handleMouseMove = (event: MouseEvent<HTMLAnchorElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--card-x", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--card-y", `${event.clientY - rect.top}px`);
  };

  return (
    <Link
      to={`/collections/${encodeURIComponent(col.slug)}`}
      onMouseMove={handleMouseMove}
      className="spotlight-card group rounded-2xl p-5 flex flex-col justify-between gap-4 text-left h-full"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold ${
              isAlt
                ? "border-signal/35 bg-signal-bg text-ink"
                : "border-ink-faint bg-well text-ink-muted"
            }`}
          >
            <span className={`size-1.5 shrink-0 rounded-full ${isAlt ? "bg-signal" : "bg-ink-muted"}`} aria-hidden="true" />
            {isAlt ? (col.replacesName ? `替代 ${col.replacesName}` : "开源平替") : "场景合集"}
          </span>
          <span className="shrink-0 font-mono tabular-nums text-xs text-ink-muted">{col.itemCount} 款软件</span>
        </div>

        <div>
          <h3 className="m-0 text-lg font-bold tracking-tight text-ink group-hover:text-signal-hover transition-colors">
            {col.title}
          </h3>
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
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted group-hover:text-signal-hover transition-colors shrink-0">
          <span>进入专题</span>
          <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
        </span>
      </div>
    </Link>
  );
}

export default function Collections() {
  const initialData = useInitialData();
  const matched = initialData?.route === "collections" ? initialData : null;
  const [items, setItems] = useState<CollectionSummary[]>(() => matched?.collections ?? []);
  const [filter, setFilter] = useState<"all" | CollectionSummary["kind"]>("all");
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

  const showAlternatives = filter !== "collection" && alternatives.length > 0;
  const showBundles = filter !== "alternative" && bundles.length > 0;

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 lg:py-10 flex flex-col gap-8">
        <header className="flex flex-col justify-between gap-5 border-b border-ink-faint pb-6 lg:flex-row lg:items-end">
          <div className="flex flex-col gap-2">
            <h1 className="m-0 text-balance text-2xl sm:text-3xl font-bold tracking-tight text-ink">
              开源平替与场景装机合集
            </h1>
            <p className="m-0 max-w-[64ch] text-sm leading-[1.7] text-ink-muted">
              不知道软件名字、只想找商业工具的免费开源替代品？按替代对象与常见装机场景整理，一键直达对比与国内网盘高速下载。
            </p>
          </div>

          <div
            className="flex w-fit shrink-0 flex-wrap items-center gap-1 rounded-xl border border-ink-faint bg-well p-1"
            role="group"
            aria-label="筛选专题类型"
          >
            {([
              ["all", "全部专题", items.length],
              ["alternative", "商业软件平替", alternatives.length],
              ["collection", "场景装机合集", bundles.length],
            ] as const).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                data-active={filter === key}
                onClick={() => setFilter(key)}
                className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-ink-muted transition-colors hover:text-ink aria-pressed:bg-surface-elevated aria-pressed:text-ink aria-pressed:shadow-xs aria-pressed:ring-1 aria-pressed:ring-ink-faint sm:px-3"
              >
                <span>{label}</span>
                <span className="rounded bg-well px-1.5 py-0.5 font-mono text-[10px] text-ink-muted tabular-nums">
                  {count}
                </span>
              </button>
            ))}
          </div>
        </header>

        {loading && items.length === 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="surface-card rounded-2xl p-5 h-[196px] animate-pulse" />
            ))}
          </div>
        ) : !showAlternatives && !showBundles ? (
          <Card className="p-8 text-sm text-ink-muted">
            {items.length === 0 ? "暂无已发布的专题合集。" : "这个类型暂无专题。"}
          </Card>
        ) : (
          <div className="flex flex-col gap-10">
            {showAlternatives && (
              <section className="flex flex-col gap-4" aria-labelledby="software-alternatives">
                <h2 id="software-alternatives" className="m-0 flex items-center gap-2 text-lg font-bold text-ink">
                  <Sparkles size={16} className="text-signal" aria-hidden="true" />
                  商业软件开源平替
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {alternatives.map((col) => (
                    <CollectionCard key={col.slug} col={col} />
                  ))}
                </div>
              </section>
            )}

            {showBundles && (
              <section className="flex flex-col gap-4" aria-labelledby="software-bundles">
                <h2 id="software-bundles" className="m-0 flex items-center gap-2 text-lg font-bold text-ink">
                  <Layers size={16} className="text-signal" aria-hidden="true" />
                  场景装机合集
                </h2>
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
