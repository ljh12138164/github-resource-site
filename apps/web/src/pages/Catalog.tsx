import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  Check,
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
  Flame,
  LayoutGrid,
  Loader2,
  Monitor,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import type { CatalogStats, SoftwareListItem } from "@openpick/shared/software";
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
const HOT_CATEGORY_LIMIT = 6;

const SORT_OPTIONS: Array<{ value: CatalogSort; label: string }> = [
  { value: "default", label: "综合推荐" },
  { value: "trending", label: "本周热门" },
  { value: "stars", label: "Star 最多" },
  { value: "updated", label: "最近活跃" },
  { value: "clicks", label: "累计点击" },
];

const PLATFORM_OPTIONS = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;

const CATEGORY_SELECTION_INTRO: Record<string, string> = {
  文件传输: "选型关注局域网直传、跨端互通与大文件断点续传，优先对比支持免登录配对与开源协议透明的工具。",
  笔记与知识库: "选型关注本地 Markdown 存储、双向链接与离线可用性，避免被单一云服务格式锁定。",
  文件搜索: "选型关注索引速度、全文检索能力与系统资源占用，优先选择持续维护的轻量桌面客户端。",
};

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

function HighlightMatch({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded bg-signal-bg px-0.5 text-signal-hover">{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  );
}

export default function Catalog() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeQuery = searchParams.get("q") ?? "";
  const category = searchParams.get("category") ?? "";
  const activeTag = searchParams.get("tag") ?? "";
  const platform = searchParams.get("platform") ?? "";
  const rawMirror = searchParams.get("mirror");
  const mirror: CatalogMirror =
    rawMirror === "any" || rawMirror === "baidu" || rawMirror === "xunlei" ? rawMirror : "";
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
  const [stats, setStats] = useState<CatalogStats | null>(() => matchedInitial?.stats ?? null);
  const [totalCount, setTotalCount] = useState<number>(() => initialCategoryState?.total ?? 0);
  const [draftQuery, setDraftQuery] = useState(activeQuery);
  const [categorySearch, setCategorySearch] = useState("");
  const [categorySort, setCategorySort] = useState<"count" | "name">("count");
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [loading, setLoading] = useState(!matchedInitial);
  const [error, setError] = useState("");

  const gridRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const categoryDialogRef = useRef<HTMLDialogElement>(null);
  const categorySearchRef = useRef<HTMLInputElement>(null);
  const categoryListRef = useRef<HTMLDivElement>(null);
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
      if (categoryDialogRef.current?.open) return;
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
      slashFocusAtRef.current = Date.now();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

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

  const handleResetFilters = () => {
    setDraftQuery("");
    const next = new URLSearchParams();
    if (sort !== "default") next.set("sort", sort);
    setSearchParams(next, { replace: true });
  };

  const categoriesByCount = useMemo(
    () =>
      categoryCounts
        ? Object.keys(categoryCounts).sort((a, b) => categoryCounts[b] - categoryCounts[a])
        : Array.from(new Set(items.map((item) => item.category))),
    [categoryCounts, items],
  );

  const hotCategories = useMemo(() => categoriesByCount.slice(0, HOT_CATEGORY_LIMIT), [categoriesByCount]);

  const maxCategoryCount = useMemo(() => {
    if (!categoryCounts) return 1;
    let max = 1;
    for (const val of Object.values(categoryCounts)) {
      if (val > max) max = val;
    }
    return max;
  }, [categoryCounts]);

  const categorySearchTerm = categorySearch.trim().toLowerCase();

  const matchingCategories = useMemo(() => {
    const filtered = categoriesByCount.filter((cat) => cat.toLowerCase().includes(categorySearchTerm));
    if (categorySort === "name") {
      return [...filtered].sort((a, b) => a.localeCompare(b, "zh-CN"));
    }
    return filtered;
  }, [categoriesByCount, categorySearchTerm, categorySort]);

  // 弹窗顶部高亮展示的 6 个高频通道（仅在未输入搜索且按热度排序时拆分展示）
  const showHotDeck = !categorySearchTerm && categorySort === "count" && hotCategories.length > 0;
  const remainingCategories = useMemo(
    () => (showHotDeck ? matchingCategories.slice(HOT_CATEGORY_LIMIT) : matchingCategories),
    [showHotDeck, matchingCategories],
  );

  const matchedSoftwareSum = useMemo(() => {
    if (!categoryCounts) return null;
    return matchingCategories.reduce((sum, cat) => sum + (categoryCounts[cat] ?? 0), 0);
  }, [categoryCounts, matchingCategories]);

  useEffect(() => {
    setHighlightedIdx(0);
  }, [categorySearchTerm, categorySort]);

  useEffect(() => {
    if (!categoryDialogRef.current?.open) return;
    categoryListRef.current?.querySelector(`[data-cat-idx="${highlightedIdx}"]`)?.scrollIntoView({ block: "nearest" });
  }, [highlightedIdx]);

  const openCategoryDialog = () => {
    setHighlightedIdx(0);
    categoryDialogRef.current?.showModal();
    categoryListRef.current?.scrollTo(0, 0);
    window.requestAnimationFrame(() => {
      categorySearchRef.current?.focus({ preventScroll: true });
    });
  };

  const selectCategoryFromDialog = (cat: string) => {
    const isSame = category === cat;
    categoryDialogRef.current?.close();
    applyFilter({ category: isSame ? "" : cat, tag: "" });
  };

  const effectiveTotal = stats?.totalCount ?? (categoryCounts ? totalCount : matchedTotal);
  const displayMatchedCount = matchedTotal || items.length;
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

  const isCategoryOutsideHot = Boolean(category) && !hotCategories.includes(category);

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

        {/* 主控制台筛选卡片 */}
        <Card className="p-3 sm:p-4">
          <form
            className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]"
            onSubmit={handleSubmit}
            role="search"
            aria-label="软件搜索"
          >
            <label className="sr-only" htmlFor="catalog-search">
              搜索软件名称、标签或功能
            </label>
            <div className="relative flex min-w-0 items-center">
              <span className="pointer-events-none absolute left-3.5 text-ink-muted flex items-center" aria-hidden="true">
                {loading ? <Loader2 size={16} className="animate-spin text-signal-hover" /> : <Search size={16} />}
              </span>
              <Input
                id="catalog-search"
                ref={searchInputRef}
                className="pl-10 pr-12"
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
                placeholder="搜索软件名称、用途或标签…"
              />
              <div className="absolute right-2 flex items-center gap-1">
                {draftQuery ? (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
                    aria-label="清空搜索词"
                  >
                    <X size={14} />
                  </button>
                ) : (
                  <kbd className="hidden sm:inline-flex h-5 min-w-5 items-center justify-center rounded border border-ink-faint bg-surface-elevated px-1 font-mono text-[10px] text-ink-muted">
                    /
                  </kbd>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
              <Select
                value={platform || "__all__"}
                onValueChange={(value) => applyFilter({ platform: value === "__all__" ? "" : value })}
              >
                <SelectTrigger
                  aria-label="适用平台"
                  className="min-w-0 gap-1.5 rounded-[10px] px-2.5 text-xs data-[active=true]:border-signal data-[active=true]:bg-signal-bg data-[active=true]:text-signal-hover sm:w-auto sm:min-w-[118px]"
                  data-active={Boolean(platform)}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <Monitor size={14} className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{platform || "全部平台"}</span>
                  </span>
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="__all__">全部平台</SelectItem>
                  {PLATFORM_OPTIONS.map((name) => {
                    const count = stats?.platforms.find((entry) => entry.name === name)?.count;
                    return (
                      <SelectItem key={name} value={name} className="min-h-10 sm:min-h-0">
                        <span className="flex items-center justify-between gap-4">
                          <span>{name}</span>
                          {count !== undefined && (
                            <span className="font-mono text-xs text-ink-muted tabular-nums">{count}</span>
                          )}
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>

              <Select value={sort} onValueChange={(val) => applyFilter({ sort: val as CatalogSort })}>
                <SelectTrigger aria-label="排序方式" className="w-full sm:w-auto sm:min-w-[116px] text-xs">
                  <SelectValue placeholder="综合推荐">
                    {SORT_OPTIONS.find((opt) => opt.value === sort)?.label ?? "综合推荐"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  {SORT_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* 硬件频道快捷栏 + 矩阵选择器入口 */}
            <div
              role="group"
              aria-label="软件分类筛选"
              className="sm:col-span-2 flex items-center gap-2 pt-2 border-t border-ink-faint"
            >
              <button
                type="button"
                aria-haspopup="dialog"
                aria-controls="catalog-category-picker"
                onClick={openCategoryDialog}
                data-active={isCategoryOutsideHot}
                className="channel-key shrink-0 inline-flex h-9 cursor-pointer items-center gap-2 rounded-[10px] px-3 text-xs font-semibold text-ink"
              >
                <LayoutGrid
                  size={14}
                  className={category ? "text-signal" : "text-ink-muted"}
                  aria-hidden="true"
                />
                <span className="max-w-[9rem] truncate">
                  {isCategoryOutsideHot ? category : "全部分类"}
                </span>
                <span className="rounded bg-well px-1.5 py-0.5 font-mono text-[10px] text-ink-muted tabular-nums">
                  {categoriesByCount.length || "—"}
                </span>
              </button>

              <div className="h-4 w-px shrink-0 bg-ink-faint" aria-hidden="true" />

              <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5">
                <button
                  type="button"
                  data-active={!category}
                  onClick={() => applyFilter({ category: "", tag: "" })}
                  className="channel-key shrink-0 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink"
                >
                  <span>全部</span>
                  {effectiveTotal > 0 && (
                    <span className="font-mono text-[10px] text-ink-muted tabular-nums">{effectiveTotal}</span>
                  )}
                </button>
                {hotCategories.map((cat) => {
                  const active = category === cat;
                  const count = categoryCounts?.[cat];
                  return (
                    <button
                      key={cat}
                      type="button"
                      data-active={active}
                      onClick={() => applyFilter({ category: active ? "" : cat, tag: "" })}
                      className="channel-key shrink-0 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink"
                    >
                      <span>{cat}</span>
                      {count !== undefined && (
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums">{count}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </form>
        </Card>

        {/* ============================================================
            SoftRack 模块化频道矩阵弹窗 (Category Matrix Dialog)
           ============================================================ */}
        <dialog
          id="catalog-category-picker"
          ref={categoryDialogRef}
          aria-labelledby="catalog-category-title"
          onClose={() => {
            setCategorySearch("");
            setHighlightedIdx(0);
          }}
          onClick={(event) => {
            // 点击外部遮罩直接关闭
            if (event.target === event.currentTarget) {
              event.currentTarget.close();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.close();
            }
          }}
          className="rack-dialog instrument-housing rack-ticks fixed inset-0 m-auto max-h-[min(86dvh,46rem)] w-[calc(100%-1.5rem)] max-w-3xl flex-col overflow-hidden rounded-2xl p-0 text-ink open:flex"
        >
          {/* 顶部装饰信号线 */}
          <div
            className="h-[2px] w-full shrink-0 bg-gradient-to-r from-transparent via-signal to-transparent opacity-80"
            aria-hidden="true"
          />

          {/* 1. 仪表盘顶栏 (Faceplate Header) */}
          <div className="shrink-0 px-5 pt-4 pb-3 sm:px-6 sm:pt-5">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="mb-1 flex items-center gap-2 font-mono text-[11px] tabular-nums text-ink-muted">
                  <span className="led-dot !size-1.5" aria-hidden="true" />
                  <span>{categoriesByCount.length} 个分类</span>
                </div>
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h2 id="catalog-category-title" className="m-0 text-xl font-bold tracking-tight text-ink">
                    软件分类矩阵
                  </h2>
                  {category ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-signal/40 bg-signal-bg px-2.5 py-0.5 text-xs font-medium text-signal-hover">
                      <span className="h-1.5 w-1.5 rounded-full bg-signal" />
                      当前：{category}
                    </span>
                  ) : (
                    <span className="font-mono text-xs text-ink-muted tabular-nums">
                      共收录 {effectiveTotal} 款开源项目
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                aria-label="关闭软件分类"
                onClick={() => categoryDialogRef.current?.close()}
                className="keycap-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs text-ink-muted hover:text-ink"
              >
                <span className="hidden font-mono text-[10px] sm:inline">ESC</span>
                <X size={15} aria-hidden="true" />
              </button>
            </div>

            {/* 2. 凹陷玻璃搜索槽 + 排序拨片开关 */}
            <div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <div className="instrument-screen relative flex min-w-0 flex-1 items-center rounded-xl">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3.5 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  ref={categorySearchRef}
                  type="text"
                  aria-label="搜索分类"
                  placeholder="输入关键词快速过滤，例如「AI」「笔记」「下载」…"
                  value={categorySearch}
                  onChange={(event) => {
                    setCategorySearch(event.target.value);
                    categoryListRef.current?.scrollTo(0, 0);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      setHighlightedIdx((prev) =>
                        matchingCategories.length ? (prev + 1) % matchingCategories.length : 0,
                      );
                    } else if (event.key === "ArrowUp") {
                      event.preventDefault();
                      setHighlightedIdx((prev) =>
                        matchingCategories.length
                          ? (prev - 1 + matchingCategories.length) % matchingCategories.length
                          : 0,
                      );
                    } else if (event.key === "Enter" && matchingCategories.length > 0) {
                      event.preventDefault();
                      const picked = matchingCategories[highlightedIdx] ?? matchingCategories[0];
                      if (picked) selectCategoryFromDialog(picked);
                    }
                  }}
                  className="h-10 w-full bg-transparent pr-24 pl-10 text-sm text-ink placeholder:text-ink-muted/70 focus:outline-none"
                />
                <div className="absolute right-2.5 flex items-center gap-1.5">
                  {categorySearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setCategorySearch("");
                        categorySearchRef.current?.focus();
                      }}
                      className="rounded-md p-1 text-ink-muted hover:bg-surface-focus hover:text-ink cursor-pointer"
                      aria-label="清空分类搜索"
                    >
                      <X size={13} />
                    </button>
                  )}
                  <span
                    role="status"
                    className="rounded-md border border-ink-faint bg-paper-dim/80 px-1.5 py-0.5 font-mono text-[11px] text-ink-muted tabular-nums"
                  >
                    {matchingCategories.length}/{categoriesByCount.length}
                  </span>
                </div>
              </div>

              {/* 硬件双态排序拨片 */}
              <div
                role="group"
                aria-label="分类排序方式"
                className="inline-flex shrink-0 items-center rounded-xl border border-ink-faint bg-well p-1"
              >
                <button
                  type="button"
                  aria-pressed={categorySort === "count"}
                  onClick={() => setCategorySort("count")}
                  className={`inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:flex-none ${
                    categorySort === "count"
                      ? "bg-surface-elevated text-ink shadow-sm ring-1 ring-ink-faint"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  <ArrowDownWideNarrow size={13} aria-hidden="true" />
                  <span>热度</span>
                </button>
                <button
                  type="button"
                  aria-pressed={categorySort === "name"}
                  onClick={() => setCategorySort("name")}
                  className={`inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:flex-none ${
                    categorySort === "name"
                      ? "bg-surface-elevated text-ink shadow-sm ring-1 ring-ink-faint"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  <ArrowDownAZ size={13} aria-hidden="true" />
                  <span>名称</span>
                </button>
              </div>
            </div>
          </div>

          {/* 3. 主内容矩阵区 */}
          <div
            ref={categoryListRef}
            className="rack-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain border-y border-ink-faint bg-paper/45 px-5 py-4 sm:px-6"
          >
            {matchingCategories.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-14 text-center">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-ink-faint bg-surface-elevated text-ink-muted">
                  <Search size={18} />
                </div>
                <p className="m-0 text-sm font-semibold text-ink">未找到「{categorySearch}」相关分类</p>
                <p className="mt-1 mb-4 text-xs text-ink-muted">试试更简短的关键词，或直接浏览全部 {categoriesByCount.length} 个频道</p>
                <button
                  type="button"
                  onClick={() => {
                    setCategorySearch("");
                    categorySearchRef.current?.focus();
                  }}
                  className="keycap-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                >
                  <RotateCcw size={12} />
                  <span>清空搜索词</span>
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                {/* 高频通道区 (Top 6 硬件键帽 + 信号体量条) */}
                {showHotDeck && (
                  <section aria-label="热门高频分类">
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                        <Flame size={12} className="text-signal" aria-hidden="true" />
                        高频精选
                      </span>
                      <span className="font-mono text-[10px] text-ink-muted">相对收录体量</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      {hotCategories.map((cat, globalIdx) => {
                        const active = category === cat;
                        const count = categoryCounts?.[cat] ?? 0;
                        const pct = Math.max(8, Math.round((count / maxCategoryCount) * 100));
                        const channelNo = String(globalIdx + 1).padStart(2, "0");
                        return (
                          <button
                            key={cat}
                            type="button"
                            data-active={active}
                            data-cat-idx={globalIdx}
                            data-highlighted={highlightedIdx === globalIdx}
                            aria-pressed={active}
                            onMouseEnter={() => setHighlightedIdx(globalIdx)}
                            onClick={() => selectCategoryFromDialog(cat)}
                            className="channel-key group flex cursor-pointer flex-col justify-between gap-2.5 rounded-xl p-3 text-left data-[highlighted=true]:ring-1 data-[highlighted=true]:ring-signal"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`font-mono text-[10px] tracking-wider ${
                                  active ? "text-signal" : "text-ink-muted"
                                }`}
                              >
                                CH {channelNo}
                              </span>
                              <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-ink tabular-nums">
                                {active && <Check size={12} className="text-signal" aria-hidden="true" />}
                                {count}
                              </span>
                            </div>

                            <div className="truncate text-sm font-bold text-ink group-hover:text-signal-hover transition-colors">
                              {cat}
                            </div>

                            {/* 微缩 VU 信号条 */}
                            <div className="h-1 w-full overflow-hidden rounded-full bg-well">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${
                                  active ? "bg-signal" : "bg-ink-muted/45 group-hover:bg-signal/75"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* 全部/搜索结果 3 列 Patch-Bay 矩阵 */}
                <section aria-label={categorySearchTerm ? "搜索匹配的分类" : "其余软件分类"}>
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                      {categorySearchTerm
                        ? `找到 ${matchingCategories.length} 个结果`
                        : showHotDeck
                          ? `更多分类 (${remainingCategories.length})`
                          : `全部 ${matchingCategories.length} 个分类`}
                    </span>
                    {matchedSoftwareSum !== null && categorySearchTerm && (
                      <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                        涵盖 {matchedSoftwareSum} 款软件
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3">
                    {remainingCategories.map((cat, localIdx) => {
                      const globalIdx = showHotDeck ? localIdx + HOT_CATEGORY_LIMIT : localIdx;
                      const active = category === cat;
                      const isKeyFocused = highlightedIdx === globalIdx;
                      const count = categoryCounts?.[cat];
                      return (
                        <button
                          key={cat}
                          type="button"
                          aria-pressed={active}
                          data-cat-idx={globalIdx}
                          data-highlighted={isKeyFocused}
                          onMouseEnter={() => setHighlightedIdx(globalIdx)}
                          onClick={() => selectCategoryFromDialog(cat)}
                          className={`group relative flex min-h-10 cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-all data-[highlighted=true]:ring-1 data-[highlighted=true]:ring-signal ${
                            active
                              ? "border-signal/60 bg-signal-bg text-signal-hover shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                              : isKeyFocused
                                ? "border-signal/50 bg-surface-focus text-ink"
                                : "border-ink-faint bg-paper-dim/75 text-ink hover:border-border-hover hover:bg-surface-elevated"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors ${
                                active
                                  ? "bg-signal shadow-[0_0_6px_rgba(255,90,31,0.8)]"
                                  : isKeyFocused
                                    ? "bg-signal/80"
                                    : "bg-ink-muted/35 group-hover:bg-signal/70"
                              }`}
                              aria-hidden="true"
                            />
                            <span className="truncate text-[13px] font-medium">
                              <HighlightMatch text={cat} query={categorySearch.trim()} />
                            </span>
                          </span>

                          <span className="leader-line !mx-1 opacity-50" aria-hidden="true" />

                          <span className="flex shrink-0 items-center gap-1.5">
                            {isKeyFocused && !active && (
                              <CornerDownLeft size={11} className="text-signal" aria-hidden="true" />
                            )}
                            {active && <Check size={13} className="text-signal" aria-hidden="true" />}
                            {count !== undefined && (
                              <span
                                className={`font-mono text-xs tabular-nums ${
                                  active ? "font-semibold text-signal-hover" : "text-ink-muted group-hover:text-ink"
                                }`}
                              >
                                {count}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              </div>
            )}
          </div>

          {/* 4. 底部遥测状态条 (Telemetry Footer) */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 bg-paper-dim px-5 py-3 sm:px-6">
            <div className="hidden items-center gap-3 font-mono text-[11px] text-ink-muted sm:flex">
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded border border-ink-faint bg-surface-elevated px-1.5 py-0.5 text-[10px]">↑↓</kbd>
                <span>定位</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded border border-ink-faint bg-surface-elevated px-1.5 py-0.5 text-[10px]">↵</kbd>
                <span>直达</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded border border-ink-faint bg-surface-elevated px-1.5 py-0.5 text-[10px]">ESC</kbd>
                <span>关闭</span>
              </span>
            </div>

            <div className="ml-auto flex items-center gap-2">
              {category && (
                <button
                  type="button"
                  onClick={() => {
                    categoryDialogRef.current?.close();
                    applyFilter({ category: "", tag: "" });
                  }}
                  className="keycap-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-ink"
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>查看全部软件 ({effectiveTotal})</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => categoryDialogRef.current?.close()}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg px-3 text-xs font-medium text-ink-muted hover:bg-surface-focus hover:text-ink"
              >
                完成
              </button>
            </div>
          </div>
        </dialog>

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

              {/* Crawlable Pagination Bar */}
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
