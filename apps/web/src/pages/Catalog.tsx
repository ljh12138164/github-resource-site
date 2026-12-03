import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { ChevronLeft, ChevronRight, Filter, Loader2, Search, X } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { PRESET_TAGS, type CatalogStats, type SoftwareListItem } from "@openpick/shared/software";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { Input } from "../components/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select.tsx";
import { api } from "../lib/api.ts";
import { responseError } from "../lib/errors.ts";
import { applyCatalogSeo } from "../lib/seo.ts";
import { type CatalogMirror, type CatalogSort, useInitialData } from "../lib/ssr-data.ts";

const CATALOG_PAGE_SIZE = 48;

const SORT_OPTIONS: Array<{ value: CatalogSort; label: string }> = [
  { value: "default", label: "综合推荐" },
  { value: "trending", label: "本周热门" },
  { value: "stars", label: "Star 最多" },
  { value: "updated", label: "最近活跃" },
  { value: "clicks", label: "累计点击" },
];

const PLATFORM_OPTIONS = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;

function buildCatalogPageHref(params: {
  q: string;
  category: string;
  tag: string;
  platform: string;
  mirror: CatalogMirror;
  sort: CatalogSort;
  page: number;
}): string {
  const next = new URLSearchParams();
  if (params.q.trim()) next.set("q", params.q.trim());
  if (params.category) next.set("category", params.category);
  if (params.tag) next.set("tag", params.tag);
  if (params.platform) next.set("platform", params.platform);
  if (params.mirror) next.set("mirror", params.mirror);
  if (params.sort !== "default") next.set("sort", params.sort);
  if (params.page > 1) next.set("page", String(params.page));
  const qs = next.toString();
  return qs ? `/catalog?${qs}` : "/catalog";
}

export default function Catalog() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeQuery = searchParams.get("q") ?? "";
  const category = searchParams.get("category") ?? "";
  const activeTag = searchParams.get("tag") ?? "";
  const platform = searchParams.get("platform") ?? "";
  const rawMirror = searchParams.get("mirror");
  const mirror: CatalogMirror =
    rawMirror === "any" || rawMirror === "baidu" || rawMirror === "xunlei"
      ? rawMirror
      : "";
  const rawSort = searchParams.get("sort");
  const sort: CatalogSort =
    rawSort === "stars" || rawSort === "clicks" || rawSort === "updated" || rawSort === "trending"
      ? rawSort
      : "default";
  const parsedPage = Number.parseInt(searchParams.get("page") ?? "1", 10);
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;

  const initialData = useInitialData();
  const matchedInitial =
    initialData?.route === "catalog" &&
    initialData.query.q === activeQuery.trim() &&
    initialData.query.category === category &&
    initialData.query.tag === activeTag &&
    initialData.query.platform === platform &&
    initialData.query.mirror === mirror &&
    initialData.query.sort === sort &&
    initialData.query.page === page
      ? initialData
      : null;

  const initialCategoryState = matchedInitial
    ? (() => {
        const counts: Record<string, number> = {};
        let total = 0;
        for (const row of matchedInitial.categories) {
          counts[row.name] = row.count;
          total += row.count;
        }
        return { counts, total };
      })()
    : null;

  const [items, setItems] = useState<SoftwareListItem[]>(() => matchedInitial?.items ?? []);
  const [matchedTotal, setMatchedTotal] = useState<number>(() => matchedInitial?.total ?? 0);
  const [totalPages, setTotalPages] = useState<number>(() => matchedInitial?.totalPages ?? 1);
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number> | null>(
    () => initialCategoryState?.counts ?? null,
  );
  const [tagEntries, setTagEntries] = useState<Array<{ name: string; count: number }>>(() =>
    matchedInitial?.tags.length
      ? matchedInitial.tags
      : PRESET_TAGS.map((name) => ({ name, count: 0 })),
  );
  const [stats, setStats] = useState<CatalogStats | null>(() => matchedInitial?.stats ?? null);
  const [totalCount, setTotalCount] = useState<number>(() => initialCategoryState?.total ?? 0);
  const [draftQuery, setDraftQuery] = useState(activeQuery);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [loading, setLoading] = useState(!matchedInitial);
  const [error, setError] = useState("");

  const gridRef = useRef<HTMLDivElement>(null);
  const filterDrawerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const slashFocusAtRef = useRef<number>(0);
  const skipInitialMetaRef = useRef(Boolean(matchedInitial));
  const skipInitialListRef = useRef(Boolean(matchedInitial));

  useEffect(() => {
    setDraftQuery(activeQuery);
  }, [activeQuery]);

  const applyFilter = useCallback(
    (patch: {
      q?: string;
      category?: string;
      tag?: string;
      platform?: string;
      mirror?: CatalogMirror;
      sort?: CatalogSort;
      page?: number;
    }) => {
      const next = new URLSearchParams();
      const qVal = (patch.q !== undefined ? patch.q : activeQuery).trim();
      const catVal = patch.category !== undefined ? patch.category : category;
      const tagVal = patch.tag !== undefined ? patch.tag : activeTag;
      const platVal = patch.platform !== undefined ? patch.platform : platform;
      const mirrorVal = patch.mirror !== undefined ? patch.mirror : mirror;
      const sortVal = patch.sort !== undefined ? patch.sort : sort;
      const pageVal = patch.page !== undefined ? patch.page : 1;

      if (qVal) next.set("q", qVal);
      if (catVal) next.set("category", catVal);
      if (tagVal) next.set("tag", tagVal);
      if (platVal) next.set("platform", platVal);
      if (mirrorVal) next.set("mirror", mirrorVal);
      if (sortVal !== "default") next.set("sort", sortVal);
      if (pageVal > 1) next.set("page", String(pageVal));
      setSearchParams(next, { replace: true });
    },
    [activeQuery, category, activeTag, platform, mirror, sort, setSearchParams],
  );

  useEffect(() => {
    const trimmed = draftQuery.trim();
    if (trimmed === activeQuery.trim()) return;
    const timer = window.setTimeout(() => {
      applyFilter({ q: trimmed });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [draftQuery, activeQuery, applyFilter]);

  useEffect(() => {
    if (skipInitialMetaRef.current) {
      skipInitialMetaRef.current = false;
      return;
    }
    const controller = new AbortController();
    api.api.categories
      .$get({}, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.items)) return;
        const counts: Record<string, number> = {};
        let total = 0;
        for (const row of data.items) {
          counts[row.name] = row.count;
          total += row.count;
        }
        setCategoryCounts(counts);
        setTotalCount(total);
      })
      .catch(() => {});

    api.api.tags
      .$get({}, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.items) || !data.items.length) return;
        setTagEntries(data.items);
      })
      .catch(() => {});

    api.api.stats
      .$get({}, { init: { signal: controller.signal } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.totalCount === "number") {
          setStats(data);
        }
      })
      .catch(() => {});

    return () => controller.abort();
  }, []);

  const loadCatalog = useCallback(
    async (
      q: string,
      cat: string,
      tag: string,
      plat: string,
      mir: CatalogMirror,
      srt: CatalogSort,
      pg: number,
      signal?: AbortSignal,
    ) => {
      setLoading(true);
      setError("");
      try {
        const response = await api.api.software.$get(
          {
            query: {
              ...(q.trim() ? { q: q.trim() } : {}),
              ...(cat ? { category: cat } : {}),
              ...(tag ? { tag } : {}),
              ...(plat ? { platform: plat } : {}),
              ...(mir ? { mirror: mir } : {}),
              ...(srt !== "default" ? { sort: srt } : {}),
              page: String(pg),
              limit: String(CATALOG_PAGE_SIZE),
            },
          },
          { init: { signal } },
        );
        if (!response.ok) {
          throw new Error(await responseError(response));
        }
        const data = await response.json();
        const nextItems = Array.isArray(data.items) ? data.items : [];
        setItems(nextItems);
        setMatchedTotal(typeof data.total === "number" ? data.total : nextItems.length);
        setTotalPages(typeof data.totalPages === "number" ? Math.max(1, data.totalPages) : 1);
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setError(err instanceof Error ? err.message : "目录加载失败");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (skipInitialListRef.current) {
      skipInitialListRef.current = false;
      return;
    }
    const controller = new AbortController();
    void loadCatalog(activeQuery, category, activeTag, platform, mirror, sort, page, controller.signal);
    return () => controller.abort();
  }, [activeQuery, category, activeTag, platform, mirror, sort, page, loadCatalog]);

  useEffect(() => {
    applyCatalogSeo(items, activeTag, category, { query: activeQuery, platform, mirror, page, totalPages });
  }, [items, activeTag, category, activeQuery, platform, mirror, page, totalPages]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      slashFocusAtRef.current = Date.now();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useEffect(() => {
    if (!filtersOpen || !filterDrawerRef.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const tween = gsap.fromTo(
      filterDrawerRef.current,
      { opacity: 0, y: -6 },
      { opacity: 1, y: 0, duration: 0.22, ease: "power2.out", clearProps: "transform,opacity" },
    );
    return () => {
      tween.kill();
    };
  }, [filtersOpen]);

  useEffect(() => {
    if (!gridRef.current || !items.length) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        ".catalog-card-item",
        { y: 10, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.28,
          stagger: { each: 0.03, amount: 0.18 },
          ease: "power2.out",
          clearProps: "transform,opacity",
        },
      );
    }, gridRef);
    return () => ctx.revert();
  }, [items]);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    applyFilter({ q: draftQuery });
  };

  const handleClearSearch = () => {
    setDraftQuery("");
    applyFilter({ q: "" });
    searchInputRef.current?.focus();
  };

  // 清空筛选留在当前目录页 /catalog，绝不跳回首页
  const handleResetFilters = () => {
    setDraftQuery("");
    const next = new URLSearchParams();
    if (sort !== "default") next.set("sort", sort);
    setSearchParams(next, { replace: true });
  };

  const preferredCats = ["文件传输", "办公效率", "开发工具"];
  const rawCats = categoryCounts
    ? Object.keys(categoryCounts)
    : Array.from(new Set(items.map((item) => item.category)));
  const displayCategories = [
    ...preferredCats.filter((c) => rawCats.includes(c)),
    ...rawCats.filter((c) => !preferredCats.includes(c)),
  ];

  const availableTags = useMemo(() => {
    const withCount = tagEntries.filter((t) => t.count > 0).sort((a, b) => b.count - a.count);
    return withCount.length > 0 ? withCount : tagEntries;
  }, [tagEntries]);

  const effectiveTotal = stats?.totalCount ?? (categoryCounts ? totalCount : matchedTotal);
  const displayMatchedCount = matchedTotal || items.length;
  const activeFacetCount = (category ? 1 : 0) + (activeTag ? 1 : 0) + (platform ? 1 : 0);
  const fromSearch = searchParams.toString() ? `?${searchParams.toString()}` : "";

  const activeChips: Array<{ key: string; label: string; onClear: () => void }> = [];
  if (activeQuery) {
    activeChips.push({
      key: "q",
      label: `关键词: ${activeQuery}`,
      onClear: () => {
        setDraftQuery("");
        applyFilter({ q: "" });
      },
    });
  }
  if (category) activeChips.push({ key: "cat", label: `分类: ${category}`, onClear: () => applyFilter({ category: "" }) });
  if (platform) activeChips.push({ key: "plat", label: `平台: ${platform}`, onClear: () => applyFilter({ platform: "" }) });
  if (activeTag) activeChips.push({ key: "tag", label: `标签: #${activeTag}`, onClear: () => applyFilter({ tag: "" }) });

  const pageTitle =
    category ||
    (activeTag ? `#${activeTag}` : "") ||
    (platform ? `${platform} 开源软件` : "") ||
    (sort === "trending"
      ? "本周热门开源软件"
      : sort === "stars"
        ? "高星开源排行"
        : sort === "updated"
          ? "最近活跃更新"
          : "全部开源软件");

  const pageNumbers = useMemo(() => {
    if (totalPages <= 1) return [];
    const list: number[] = [];
    for (let i = 1; i <= totalPages; i++) {
      if (i === 1 || i === totalPages || Math.abs(i - page) <= 2) {
        list.push(i);
      }
    }
    return list;
  }, [page, totalPages]);

const CATEGORY_SELECTION_INTRO: Record<string, string> = {
  文件传输: "选型关注局域网直传、跨端互通与大文件断点续传，优先对比支持免登录配对与开源协议透明的工具。",
  笔记与知识库: "选型关注本地 Markdown 存储、双向链接与离线可用性，避免被单一云服务格式锁定。",
  文件搜索: "选型关注索引速度、全文检索能力与系统资源占用，优先选择持续维护的轻量桌面客户端。",
};

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 lg:py-10">
        <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex flex-col gap-1.5">
            <h1 className="m-0 text-2xl sm:text-3xl font-bold tracking-tight text-ink">{pageTitle}</h1>
            {category && CATEGORY_SELECTION_INTRO[category] && (
              <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
                {CATEGORY_SELECTION_INTRO[category]}
              </p>
            )}
          </div>
          <span className="font-mono tabular-nums text-xs text-ink-muted">
            共 {displayMatchedCount}
            {effectiveTotal > displayMatchedCount ? ` / ${effectiveTotal}` : ""} 款开源软件
            {totalPages > 1 ? ` · 第 ${page}/${totalPages} 页` : ""}
          </span>
        </div>

        {/* Search + embedded Filter button + Mirror toggle + Sort */}
        <form
          className="flex flex-wrap sm:flex-nowrap items-center gap-2.5"
          onSubmit={handleSubmit}
          role="search"
          aria-label="软件搜索"
        >
          <label className="sr-only" htmlFor="catalog-search">
            搜索软件名称、标签或功能
          </label>
          <div className="relative flex-1 min-w-[240px] flex items-center">
            <span className="pointer-events-none absolute left-3.5 text-ink-muted flex items-center" aria-hidden="true">
              {loading ? <Loader2 size={16} className="animate-spin text-signal-hover" /> : <Search size={16} />}
            </span>
            <Input
              id="catalog-search"
              ref={searchInputRef}
              className="pl-10 pr-28"
              type="text"
              value={draftQuery}
              onChange={(event) => {
                let next = event.target.value;
                if (Date.now() - slashFocusAtRef.current < 120 && draftQuery === "" && next.startsWith("/")) {
                  next = next.slice(1);
                }
                slashFocusAtRef.current = 0;
                setDraftQuery(next);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && draftQuery) {
                  event.preventDefault();
                  handleClearSearch();
                }
              }}
              placeholder="搜索软件名称、用途、平台或标签…（按 / 聚焦）"
            />
            <div className="absolute right-1.5 flex items-center gap-1">
              {draftQuery && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
                  aria-label="清空搜索词"
                >
                  <X size={14} />
                </button>
              )}
              <Button
                type="button"
                variant={filtersOpen || activeFacetCount > 0 ? "default" : "secondary"}
                size="sm"
                onClick={() => setFiltersOpen((prev) => !prev)}
                aria-expanded={filtersOpen}
                className="h-8 px-2.5 text-xs"
              >
                <Filter size={13} />
                <span>筛选{activeFacetCount > 0 ? ` (${activeFacetCount})` : ""}</span>
              </Button>
            </div>
          </div>

          <Select value={sort} onValueChange={(val) => applyFilter({ sort: val as CatalogSort })}>
            <SelectTrigger aria-label="排序方式" className="w-full sm:w-auto">
              <SelectValue placeholder="综合推荐">
                {SORT_OPTIONS.find((opt) => opt.value === sort)?.label ?? "综合推荐"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </form>

        {/* Expandable 3-column Faceted Filter Panel */}
        {filtersOpen && (
          <Card ref={filterDrawerRef} className="mt-3 p-5 flex flex-col gap-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-xs font-bold text-ink">
                  <span>软件分类</span>
                  {category && (
                    <button
                      type="button"
                      onClick={() => applyFilter({ category: "" })}
                      className="text-signal-hover hover:underline cursor-pointer font-medium"
                    >
                      清除
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {displayCategories.map((cat) => {
                    const active = category === cat;
                    const count = categoryCounts?.[cat] ?? 0;
                    return (
                      <Button
                        key={cat}
                        type="button"
                        variant={active ? "default" : "outline"}
                        size="xs"
                        onClick={() => applyFilter({ category: active ? "" : cat, tag: "" })}
                      >
                        <span>{cat}</span>
                        {count > 0 && <span className="font-mono opacity-75">({count})</span>}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-xs font-bold text-ink">
                  <span>适用平台</span>
                  {platform && (
                    <button
                      type="button"
                      onClick={() => applyFilter({ platform: "" })}
                      className="text-signal-hover hover:underline cursor-pointer font-medium"
                    >
                      清除
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {PLATFORM_OPTIONS.map((plat) => {
                    const active = platform === plat;
                    const count = stats?.platforms.find((p) => p.name === plat)?.count;
                    return (
                      <Button
                        key={plat}
                        type="button"
                        variant={active ? "default" : "outline"}
                        size="xs"
                        onClick={() => applyFilter({ platform: active ? "" : plat })}
                      >
                        <span className="font-mono">{plat}</span>
                        {count !== undefined && <span className="font-mono opacity-75">({count})</span>}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between text-xs font-bold text-ink">
                  <span>功能标签</span>
                  {activeTag && (
                    <button
                      type="button"
                      onClick={() => applyFilter({ tag: "" })}
                      className="text-signal-hover hover:underline cursor-pointer font-medium"
                    >
                      清除
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {availableTags.slice(0, 12).map((tag) => {
                    const active = activeTag === tag.name;
                    return (
                      <Button
                        key={tag.name}
                        type="button"
                        variant={active ? "default" : "outline"}
                        size="xs"
                        onClick={() => applyFilter({ tag: active ? "" : tag.name, category: "" })}
                      >
                        <span>{tag.name}</span>
                        {tag.count > 0 && <span className="font-mono opacity-75">({tag.count})</span>}
                      </Button>
                    );
                  })}
                </div>
              </div>
            </div>

            {activeChips.length > 0 && (
              <div className="pt-3 border-t border-ink-faint flex justify-end">
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="text-xs text-ink-muted hover:text-ink underline underline-offset-4 cursor-pointer"
                >
                  清空筛选条件
                </button>
              </div>
            )}
          </Card>
        )}

        {/* Active Filter Chips Bar */}
        {activeChips.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {activeChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={chip.onClear}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-signal-hover/40 bg-signal-bg text-signal-hover hover:border-signal-hover transition-colors cursor-pointer"
                  title="点击移除该筛选"
                >
                  <span>{chip.label}</span>
                  <X size={12} />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleResetFilters}
              className="text-xs font-medium text-ink-muted hover:text-ink underline underline-offset-4 cursor-pointer"
            >
              清空筛选
            </button>
          </div>
        )}

        {/* Contextual Ecosystem Cross-Link for AI & Dev Categories */}
        {(category === "AI 工具" || category === "开发工具") && (
          <div className="mt-4 px-4 py-2.5 rounded-xl border border-ink-faint bg-paper-dim flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-ink-muted">
              关注最新开源大模型发布、AI 编程工具评测与每日科技简报？
            </span>
            <a
              href="https://news.ljhboard.cn/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-signal-hover hover:underline shrink-0"
            >
              前往 今日热点 AI →
            </a>
          </div>
        )}

        {/* 3-Column Software Card Grid */}
        <div className="mt-6">
          {error ? (
            <Card className="flex flex-wrap items-center justify-between gap-4 p-6 text-sm font-medium text-ink" role="alert">
              <span>目录加载失败：{error}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadCatalog(activeQuery, category, activeTag, platform, mirror, sort, page)}
              >
                重试
              </Button>
            </Card>
          ) : loading && items.length === 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5" role="status" aria-label="正在加载软件目录">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="surface-card rounded-2xl p-5 h-[220px] flex flex-col justify-between animate-pulse"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-xl bg-surface-focus" />
                    <div className="flex-1 flex flex-col gap-2">
                      <div className="h-4 w-1/2 rounded bg-surface-focus" />
                      <div className="h-3 w-1/3 rounded bg-surface-focus" />
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    <div className="h-3 w-full rounded bg-surface-focus" />
                    <div className="h-3 w-4/5 rounded bg-surface-focus" />
                  </div>
                  <div className="flex flex-col gap-2 pt-2">
                    <div className="h-2.5 w-full rounded bg-surface-focus" />
                    <div className="h-2.5 w-full rounded bg-surface-focus" />
                  </div>
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <Card className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-8 text-sm">
              <div>
                <div className="font-semibold text-ink">没有找到符合当前筛选条件的开源软件</div>
                <div className="text-xs text-ink-muted mt-1">
                  可以尝试移除部分筛选条件，或更换关键词重新检索。
                </div>
              </div>
              {activeChips.length > 0 && (
                <Button type="button" variant="outline" size="sm" onClick={handleResetFilters}>
                  清空筛选
                </Button>
              )}
            </Card>
          ) : (
            <>
              <div
                ref={gridRef}
                className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 transition-opacity duration-150 ${
                  loading ? "opacity-60" : "opacity-100"
                }`}
              >
                {items.map((item) => (
                  <div key={item.slug} className="catalog-card-item">
                    <SoftwareCard item={item} fromSearch={fromSearch} />
                  </div>
                ))}
              </div>

              {/* Crawlable Pagination Bar (eliminates >100 orphan pages) */}
              {totalPages > 1 && (
                <nav
                  className="mt-10 pt-6 border-t border-ink-faint flex flex-wrap items-center justify-center gap-2"
                  aria-label="目录分页导航"
                >
                  {page > 1 ? (
                    <Button asChild variant="outline" size="sm">
                      <Link
                        to={buildCatalogPageHref({ q: activeQuery, category, tag: activeTag, platform, mirror, sort, page: page - 1 })}
                        rel="prev"
                      >
                        <ChevronLeft size={14} />
                        <span>上一页</span>
                      </Link>
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" size="sm" disabled>
                      <ChevronLeft size={14} />
                      <span>上一页</span>
                    </Button>
                  )}

                  {pageNumbers.map((num, idx) => {
                    const prevNum = pageNumbers[idx - 1];
                    const showEllipsis = prevNum !== undefined && num - prevNum > 1;
                    return (
                      <span key={num} className="inline-flex items-center gap-2">
                        {showEllipsis && <span className="px-1 text-xs text-ink-muted">…</span>}
                        <Button
                          asChild
                          variant={num === page ? "default" : "outline"}
                          size="sm"
                          className="min-w-9 font-mono"
                        >
                          <Link
                            to={buildCatalogPageHref({ q: activeQuery, category, tag: activeTag, platform, mirror, sort, page: num })}
                            aria-current={num === page ? "page" : undefined}
                          >
                            {num}
                          </Link>
                        </Button>
                      </span>
                    );
                  })}

                  {page < totalPages ? (
                    <Button asChild variant="outline" size="sm">
                      <Link
                        to={buildCatalogPageHref({ q: activeQuery, category, tag: activeTag, platform, mirror, sort, page: page + 1 })}
                        rel="next"
                      >
                        <span>下一页</span>
                        <ChevronRight size={14} />
                      </Link>
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" size="sm" disabled>
                      <span>下一页</span>
                      <ChevronRight size={14} />
                    </Button>
                  )}
                </nav>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
