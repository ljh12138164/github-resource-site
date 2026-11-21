import { useCallback, useEffect, useRef, useState } from "react";
import { Search, SlidersHorizontal } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { PRESET_TAGS, type SoftwareListItem } from "../../shared/software.ts";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { Input } from "../components/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select.tsx";
import { api } from "../lib/api.ts";
import { responseError } from "../lib/errors.ts";
import { applyCatalogSeo } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

const SORT_OPTIONS: Array<{ value: "default" | "clicks" | "updated"; label: string }> = [
  { value: "default", label: "综合排序" },
  { value: "clicks", label: "点击最多" },
  { value: "updated", label: "最近更新" },
];

export default function Catalog() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeQuery = searchParams.get("q") ?? "";
  const category = searchParams.get("category") ?? "";
  const activeTag = searchParams.get("tag") ?? "";
  const rawSort = searchParams.get("sort");
  const sort: "default" | "updated" | "clicks" =
    rawSort === "clicks" || rawSort === "updated" ? rawSort : "default";

  const initialData = useInitialData();
  const matchedInitial =
    initialData?.route === "catalog" &&
    initialData.query.q === activeQuery.trim() &&
    initialData.query.category === category &&
    initialData.query.tag === activeTag &&
    initialData.query.sort === sort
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
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number> | null>(
    () => initialCategoryState?.counts ?? null,
  );
  const [tagList, setTagList] = useState<string[]>(() =>
    matchedInitial?.tags.length ? matchedInitial.tags.map((row) => row.name) : [...PRESET_TAGS],
  );
  const [totalCount, setTotalCount] = useState<number>(() => initialCategoryState?.total ?? 0);
  const [draftQuery, setDraftQuery] = useState(activeQuery);
  const [filtersOpen, setFiltersOpen] = useState(Boolean(category));
  const [loading, setLoading] = useState(!matchedInitial);
  const [error, setError] = useState("");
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
      sort?: "default" | "updated" | "clicks";
    }) => {
      const next = new URLSearchParams();
      const qVal = (patch.q !== undefined ? patch.q : activeQuery).trim();
      const catVal = patch.category !== undefined ? patch.category : category;
      const tagVal = patch.tag !== undefined ? patch.tag : activeTag;
      const sortVal = patch.sort !== undefined ? patch.sort : sort;

      if (qVal) next.set("q", qVal);
      if (catVal) next.set("category", catVal);
      if (tagVal) next.set("tag", tagVal);
      if (sortVal !== "default") next.set("sort", sortVal);
      setSearchParams(next, { replace: true });
    },
    [activeQuery, category, activeTag, sort, setSearchParams],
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
        setTagList(data.items.map((row) => row.name));
      })
      .catch(() => {});

    return () => controller.abort();
  }, []);

  const loadCatalog = useCallback(
    async (
      q: string,
      cat: string,
      tag: string,
      srt: "default" | "updated" | "clicks",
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
              ...(srt !== "default" ? { sort: srt } : {}),
            },
          },
          { init: { signal } },
        );
        if (!response.ok) {
          throw new Error(await responseError(response));
        }
        const data = await response.json();
        setItems(Array.isArray(data.items) ? data.items : []);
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
    void loadCatalog(activeQuery, category, activeTag, sort, controller.signal);
    return () => controller.abort();
  }, [activeQuery, category, activeTag, sort, loadCatalog]);

  useEffect(() => {
    applyCatalogSeo(items, activeTag, category);
  }, [items, activeTag, category]);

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

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    applyFilter({ q: draftQuery });
  };

  const handleClearSearch = () => {
    setDraftQuery("");
    applyFilter({ q: "" });
    searchInputRef.current?.focus();
  };

  const handleResetAll = () => {
    setDraftQuery("");
    setSearchParams(new URLSearchParams(), { replace: true });
  };

  const preferredCats = ["文件传输", "办公效率", "开发工具"];
  const rawCats = categoryCounts
    ? Object.keys(categoryCounts)
    : Array.from(new Set(items.map((item) => item.category)));
  const displayCategories = [
    ...preferredCats.filter((c) => rawCats.includes(c)),
    ...rawCats.filter((c) => !preferredCats.includes(c)),
  ];
  const effectiveTotal = categoryCounts ? totalCount : items.length;
  const activeFilterCount = (category ? 1 : 0) + (activeTag ? 1 : 0);
  const fromSearch = searchParams.toString() ? `?${searchParams.toString()}` : "";

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4">
        <section className="pt-11 pb-7 max-[720px]:pt-7 max-[720px]:pb-5 text-center" aria-label="站点概览与搜索">
          <h1 className="hero-headline m-0 font-bold text-ink">
            精选真正好用的开源桌面与跨端软件
          </h1>

          <form
            className="mt-6 max-w-[780px] mx-auto flex flex-wrap sm:flex-nowrap items-center gap-2.5"
            onSubmit={handleSubmit}
            role="search"
            aria-label="软件搜索"
          >
            <label className="sr-only" htmlFor="catalog-search">
              搜索软件名称、标签或功能
            </label>
            <div className="relative flex-1 min-w-[220px] flex items-center">
              <span className="pointer-events-none absolute left-3.5 text-ink-muted flex items-center" aria-hidden="true">
                <Search size={16} />
              </span>
              <Input
                id="catalog-search"
                ref={searchInputRef}
                className="pl-10 pr-14"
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
                placeholder="搜索软件名称、标签或功能…（按 / 聚焦）"
              />
              {draftQuery && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={handleClearSearch}
                  className="absolute right-2"
                  aria-label="清空搜索词"
                >
                  清空
                </Button>
              )}
            </div>

            <Button
              type="button"
              variant={filtersOpen || category ? "default" : "secondary"}
              size="lg"
              onClick={() => setFiltersOpen((prev) => !prev)}
              aria-expanded={filtersOpen}
            >
              <SlidersHorizontal size={15} />
              <span>分类{category ? " (1)" : ""}</span>
            </Button>

            <Select
              value={sort}
              onValueChange={(val) => applyFilter({ sort: val as "default" | "updated" | "clicks" })}
            >
              <SelectTrigger aria-label="排序方式">
                <SelectValue placeholder="综合排序" />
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

          {/* Preset & AI Tags Pill Bar */}
          <div
            className="mt-4 max-w-[900px] mx-auto flex flex-wrap items-center justify-center gap-2"
            role="group"
            aria-label="按标签筛选"
          >
            <Button
              type="button"
              variant={activeTag === "" && category === "" ? "pillActive" : "pill"}
              size="pill"
              onClick={() => applyFilter({ tag: "", category: "" })}
            >
              全部
            </Button>
            {tagList.map((tag) => {
              const active = activeTag === tag;
              return (
                <Button
                  key={tag}
                  type="button"
                  variant={active ? "pillActive" : "pill"}
                  size="pill"
                  onClick={() => applyFilter({ tag: active ? "" : tag })}
                >
                  {tag}
                </Button>
              );
            })}

            {(activeQuery || activeFilterCount > 0) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleResetAll}
                className="underline underline-offset-4"
              >
                重置 ({items.length}/{effectiveTotal})
              </Button>
            )}
          </div>

          {filtersOpen && (
            <Card className="mt-4 max-w-[780px] mx-auto p-4 text-left flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold tracking-[0.06em] text-ink-muted">按软件分类筛选</span>
                <span className="font-mono text-xs text-ink-muted">
                  当前显示 {items.length} / {effectiveTotal} 款软件
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant={category === "" ? "default" : "outline"}
                  size="sm"
                  onClick={() => applyFilter({ category: "" })}
                >
                  全部分类 ({effectiveTotal})
                </Button>
                {displayCategories.map((cat) => {
                  const active = category === cat;
                  const count = categoryCounts?.[cat] ?? items.filter((i) => i.category === cat).length;
                  return (
                    <Button
                      key={cat}
                      type="button"
                      variant={active ? "default" : "outline"}
                      size="sm"
                      onClick={() => applyFilter({ category: active ? "" : cat })}
                    >
                      {cat} ({count})
                    </Button>
                  );
                })}
              </div>
            </Card>
          )}
        </section>

        <section className="pb-14" aria-label="软件卡片目录">
          {error ? (
            <Card className="flex flex-wrap items-center gap-4 p-6 text-base font-medium text-ink" role="alert">
              <span>目录加载失败：{error}</span>
              <Button
                type="button"
                variant="outline"
                onClick={() => void loadCatalog(activeQuery, category, activeTag, sort)}
              >
                重试
              </Button>
            </Card>
          ) : loading && items.length === 0 ? (
            <Card className="p-8 text-base font-medium text-ink-muted" role="status">
              正在加载软件目录…
            </Card>
          ) : items.length === 0 ? (
            <Card className="flex flex-wrap items-center justify-between gap-4 p-8 text-base font-medium text-ink">
              <span>没有找到匹配当前筛选条件的软件。</span>
              {(activeQuery || activeFilterCount > 0) && (
                <Button type="button" variant="outline" onClick={handleResetAll}>
                  清空筛选
                </Button>
              )}
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {items.map((item) => (
                <SoftwareCard key={item.slug} item={item} fromSearch={fromSearch} />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
