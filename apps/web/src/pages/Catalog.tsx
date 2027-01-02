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
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { LOCALE_CONFIGS } from "@openpick/shared/i18n";
import { isChineseLocale, localizePathname, type SupportedLocale } from "@openpick/shared/i18n";
import {
  findCategoryBySlug,
  getCategoryIntro,
  getCategoryLabel,
  getCategorySlug,
  hasAdvancedCatalogFilters,
  PACKAGE_ARCH_FILTER_VALUES,
  PACKAGE_FORMAT_FILTER_VALUES,
  parseCatalogSearchParams,
  PUSHED_WITHIN_VALUES,
  serializeCatalogFilters,
  SUPPORTED_OS_FILTER_VALUES,
  UI_MODE_FILTER_VALUES,
  type AdvancedCatalogFilters,
  type CatalogStats,
  type SoftwareListItem,
  type SupportedOsFilter,
} from "@openpick/shared/software";
import { formatPlatformText, getTagLabel, resolveTagFilter } from "@openpick/shared/taxonomy-i18n";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { Input } from "../components/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select.tsx";
import { api } from "../lib/api.ts";
import { responseError } from "../lib/errors.ts";
import { useLocale } from "../lib/locale.tsx";
import { applyCatalogSeo } from "../lib/seo.ts";
import { type CatalogSort, useInitialData } from "../lib/ssr-data.ts";

const CATALOG_PAGE_SIZE = 48;
const HOT_CATEGORY_LIMIT = 6;
const ADV_FILTER_COPY: Record<
  SupportedLocale,
  {
    toggle: string;
    clearAll: string;
    resetInvalid: string;
    mustSupportOs: string;
    interface: string;
    maintenance: string;
    any: string;
    activePushedWithin: (days: number) => string;
    minStars: string;
    installerOs: string;
    arch: string;
    officialFlags: string;
    officialBuild: string;
    sha256: string;
    formats: string;
  }
> = {
  zh: {
    toggle: "高级筛选",
    clearAll: "清除全部条件",
    resetInvalid: "移除无效条件",
    mustSupportOs: "必须同时支持系统",
    interface: "界面形态",
    maintenance: "维护状态",
    any: "不限",
    activePushedWithin: (d) => `未归档且近 ${d} 天有推送`,
    minStars: "最少 Stars",
    installerOs: "安装包目标系统",
    arch: "安装包架构",
    officialFlags: "官方包选项",
    officialBuild: "当前版官方包",
    sha256: "提供 SHA-256",
    formats: "格式",
  },
  en: {
    toggle: "Advanced Filters",
    clearAll: "Clear all",
    resetInvalid: "Reset invalid",
    mustSupportOs: "Must support OS",
    interface: "Interface",
    maintenance: "Maintenance",
    any: "Any",
    activePushedWithin: (d) => `Active & pushed ≤ ${d}d`,
    minStars: "Min Stars",
    installerOs: "Installer OS",
    arch: "Architecture",
    officialFlags: "Official package flags",
    officialBuild: "Official build",
    sha256: "SHA-256",
    formats: "Formats",
  },
  ja: {
    toggle: "詳細フィルター",
    clearAll: "すべて解除",
    resetInvalid: "無効な条件を解除",
    mustSupportOs: "必須対応 OS",
    interface: "UI 形態",
    maintenance: "メンテナンス状況",
    any: "指定なし",
    activePushedWithin: (d) => `非アーカイブ・${d}日以内に更新`,
    minStars: "最小 Stars",
    installerOs: "インストーラー OS",
    arch: "アーキテクチャ",
    officialFlags: "公式パッケージ条件",
    officialBuild: "現行版公式ビルド",
    sha256: "SHA-256 あり",
    formats: "形式",
  },
  ko: {
    toggle: "고급 필터",
    clearAll: "모두 지우기",
    resetInvalid: "잘못된 조건 초기화",
    mustSupportOs: "필수 지원 OS",
    interface: "UI 형태",
    maintenance: "유지보수 상태",
    any: "전체",
    activePushedWithin: (d) => `비보관 · 최근 ${d}일 내 푸시`,
    minStars: "최소 Stars",
    installerOs: "설치 파일 OS",
    arch: "아키텍처",
    officialFlags: "공식 패키지 옵션",
    officialBuild: "현재 버전 공식 빌드",
    sha256: "SHA-256 제공",
    formats: "형식",
  },
  es: {
    toggle: "Filtros avanzados",
    clearAll: "Limpiar todo",
    resetInvalid: "Restablecer inválidos",
    mustSupportOs: "Debe soportar OS",
    interface: "Interfaz",
    maintenance: "Mantenimiento",
    any: "Cualquiera",
    activePushedWithin: (d) => `Activo y push ≤ ${d}d`,
    minStars: "Mínimo Stars",
    installerOs: "OS del instalador",
    arch: "Arquitectura",
    officialFlags: "Paquetes oficiales",
    officialBuild: "Compilación oficial",
    sha256: "SHA-256",
    formats: "Formatos",
  },
  de: {
    toggle: "Erweiterte Filter",
    clearAll: "Alle löschen",
    resetInvalid: "Ungültige zurücksetzen",
    mustSupportOs: "Muss OS unterstützen",
    interface: "Oberfläche",
    maintenance: "Wartungsstatus",
    any: "Beliebig",
    activePushedWithin: (d) => `Aktiv & Push ≤ ${d}T`,
    minStars: "Min. Stars",
    installerOs: "Installer-OS",
    arch: "Architektur",
    officialFlags: "Offizielle Pakete",
    officialBuild: "Offizielles Build",
    sha256: "SHA-256",
    formats: "Formate",
  },
};

const PLATFORM_OPTIONS = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;

function buildCatalogPageHref(params: AdvancedCatalogFilters & {
  locale: SupportedLocale;
  q: string;
  category: string;
  tag: string;
  platform: string;
  sort: CatalogSort;
  page: number;
}): string {
  const categorySlug = params.category ? getCategorySlug(params.category) : undefined;
  const basePath = categorySlug ? `/category/${encodeURIComponent(categorySlug)}` : "/catalog";
  const next = serializeCatalogFilters({
    q: params.q.trim() || undefined,
    category: !categorySlug && params.category ? params.category : undefined,
    tag: params.tag || undefined,
    platform: params.platform && !params.platforms?.length ? params.platform : undefined,
    platforms: params.platforms,
    minStars: params.minStars,
    license: params.license,
    pushedWithin: params.pushedWithin,
    ui: params.ui,
    os: params.os,
    arch: params.os ? params.arch : undefined,
    formats: params.os ? params.formats : undefined,
    official: params.official,
    sha256: params.sha256,
    manager: params.manager,
    sort: params.sort !== "default" ? params.sort : undefined,
    page: params.page > 1 ? params.page : undefined,
  });
  const qs = next.toString();
  const localizedBase = localizePathname(basePath, params.locale);
  return qs ? `${localizedBase}?${qs}` : localizedBase;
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
  const { categorySlug = "" } = useParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const { locale } = useLocale();

  const parsedQuery = useMemo(() => parseCatalogSearchParams(searchParams), [searchParams]);
  const advFilters: AdvancedCatalogFilters = useMemo(() => {
    if (!parsedQuery.ok) return {};
    const v = parsedQuery.value;
    return {
      ...(v.platforms ? { platforms: v.platforms } : {}),
      ...(v.minStars !== undefined ? { minStars: v.minStars } : {}),
      ...(v.license ? { license: v.license } : {}),
      ...(v.pushedWithin !== undefined ? { pushedWithin: v.pushedWithin } : {}),
      ...(v.ui ? { ui: v.ui } : {}),
      ...(v.os ? { os: v.os } : {}),
      ...(v.arch ? { arch: v.arch } : {}),
      ...(v.formats ? { formats: v.formats } : {}),
      ...(v.official ? { official: v.official } : {}),
      ...(v.sha256 ? { sha256: v.sha256 } : {}),
      ...(v.manager ? { manager: v.manager } : {}),
    };
  }, [parsedQuery]);
  const [draftMinStars, setDraftMinStars] = useState(advFilters.minStars !== undefined ? String(advFilters.minStars) : "");
  const [draftLicense, setDraftLicense] = useState(advFilters.license ?? "");
  useEffect(() => {
    setDraftMinStars(advFilters.minStars !== undefined ? String(advFilters.minStars) : "");
  }, [advFilters.minStars]);
  useEffect(() => {
    setDraftLicense(advFilters.license ?? "");
  }, [advFilters.license]);
  const invalidFilterMsg = !parsedQuery.ok ? `${parsedQuery.field}: ${parsedQuery.message}` : "";
  const hasAdv = hasAdvancedCatalogFilters(advFilters);
  const routeCategory = categorySlug ? findCategoryBySlug(categorySlug) ?? "" : "";
  const activeQuery = parsedQuery.ok ? (parsedQuery.value.q ?? "") : (searchParams.get("q") ?? "");
  const category = routeCategory || (parsedQuery.ok ? (parsedQuery.value.category ?? "") : (searchParams.get("category") ?? ""));
  const activeTag = resolveTagFilter(parsedQuery.ok ? (parsedQuery.value.tag ?? "") : (searchParams.get("tag") ?? ""));
  const platform = parsedQuery.ok ? (parsedQuery.value.platform ?? "") : (searchParams.get("platform") ?? "");
  const sort: CatalogSort = parsedQuery.ok ? (parsedQuery.value.sort ?? "default") : "default";
  const page = parsedQuery.ok ? (parsedQuery.value.page ?? 1) : 1;
  const advKey = serializeCatalogFilters(advFilters).toString();
  const [advOpen, setAdvOpen] = useState(hasAdv);

  const initialData = useInitialData();
  const matchedInitial =
    initialData?.route === "catalog" &&
    initialData.locale === locale &&
    initialData.query.q === activeQuery.trim() &&
    initialData.query.category === category &&
    initialData.query.tag === activeTag &&
    initialData.query.platform === platform &&
    initialData.query.sort === sort &&
    initialData.query.page === page &&
    serializeCatalogFilters(initialData.query).toString() === serializeCatalogFilters({
      ...advFilters,
      q: activeQuery.trim() || undefined,
      category: category || undefined,
      tag: activeTag || undefined,
      platform: platform || undefined,
      sort: sort !== "default" ? sort : undefined,
      page: page > 1 ? page : undefined,
    }).toString()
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
  const hydratedQueryKey = matchedInitial
    ? `${locale}:${activeQuery.trim()}:${category}:${activeTag}:${platform}:${sort}:${page}:${advKey}`
    : "";
  const hydratedListKeyRef = useRef<string>(hydratedQueryKey);

  useEffect(() => {
    setDraftQuery(activeQuery);
  }, [activeQuery]);

  const sortOptions: Array<{ value: CatalogSort; label: string }> = useMemo(
    () => [
      { value: "default", label: t("catalog.sortDefault") },
      { value: "trending", label: t("catalog.sortTrending") },
      { value: "stars", label: t("catalog.sortStars") },
      { value: "updated", label: t("catalog.sortUpdated") },
      { value: "clicks", label: t("catalog.sortClicks") },
    ],
    [t],
  );

  const applyFilter = useCallback(
    (patch: Partial<AdvancedCatalogFilters> & {
      q?: string;
      category?: string;
      tag?: string;
      platform?: string;
      sort?: CatalogSort;
      page?: number;
    }) => {
      const mergedOs = "os" in patch ? patch.os : advFilters.os;
      const mergedPlatforms = "platforms" in patch ? patch.platforms : advFilters.platforms;
      const nextUrl = buildCatalogPageHref({
        locale,
        q: patch.q !== undefined ? patch.q : activeQuery,
        category: patch.category !== undefined ? patch.category : category,
        tag: patch.tag !== undefined ? patch.tag : activeTag,
        platform: mergedPlatforms?.length ? "" : (patch.platform !== undefined ? patch.platform : platform),
        platforms: mergedPlatforms,
        minStars: "minStars" in patch ? patch.minStars : advFilters.minStars,
        license: "license" in patch ? patch.license : advFilters.license,
        pushedWithin: "pushedWithin" in patch ? patch.pushedWithin : advFilters.pushedWithin,
        ui: "ui" in patch ? patch.ui : advFilters.ui,
        os: mergedOs,
        arch: mergedOs ? ("arch" in patch ? patch.arch : advFilters.arch) : undefined,
        formats: mergedOs ? ("formats" in patch ? patch.formats : advFilters.formats) : undefined,
        official: "official" in patch ? patch.official : advFilters.official,
        sha256: "sha256" in patch ? patch.sha256 : advFilters.sha256,
        manager: "manager" in patch ? patch.manager : advFilters.manager,
        sort: patch.sort !== undefined ? patch.sort : sort,
        page: patch.page !== undefined ? patch.page : 1,
      });
      navigate(nextUrl, { replace: true });
    },
    [locale, activeQuery, category, activeTag, platform, sort, advFilters, navigate],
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
      loc: SupportedLocale,
      q: string,
      cat: string,
      tag: string,
      plat: string,
      srt: CatalogSort,
      pg: number,
      adv: AdvancedCatalogFilters,
      signal?: AbortSignal,
    ) => {
      setLoading(true);
      setError("");
      try {
        const serialized = serializeCatalogFilters(adv);
        const queryObj: Record<string, string> = {
          lang: loc,
          ...(q.trim() ? { q: q.trim() } : {}),
          ...(cat ? { category: cat } : {}),
          ...(tag ? { tag } : {}),
          ...(plat && !adv.platforms?.length ? { platform: plat } : {}),
          ...(srt !== "default" ? { sort: srt } : {}),
          page: String(pg),
          limit: String(CATALOG_PAGE_SIZE),
        };
        for (const [k, v] of serialized.entries()) {
          if (!(k in queryObj)) queryObj[k] = v;
        }
        const response = await api.api.software.$get(
          { query: queryObj },
          { init: { signal } },
        );
        if (!response.ok) {
          throw new Error(await responseError(response, loc));
        }
        const data = await response.json();
        const nextItems = Array.isArray(data.items) ? data.items : [];
        setItems(nextItems);
        setMatchedTotal(typeof data.total === "number" ? data.total : nextItems.length);
        setTotalPages(typeof data.totalPages === "number" ? Math.max(1, data.totalPages) : 1);
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setError(
          err instanceof Error
            ? err.message
            : isChineseLocale(loc)
              ? "目录加载失败"
              : "Failed to load catalog",
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const key = `${locale}:${activeQuery.trim()}:${category}:${activeTag}:${platform}:${sort}:${page}:${advKey}`;
    if (hydratedListKeyRef.current === key) {
      hydratedListKeyRef.current = "";
      return;
    }
    hydratedListKeyRef.current = "";
    if (invalidFilterMsg) {
      setItems([]);
      setMatchedTotal(0);
      setLoading(false);
      setError(invalidFilterMsg);
      return;
    }
    const controller = new AbortController();
    void loadCatalog(locale, activeQuery, category, activeTag, platform, sort, page, advFilters, controller.signal);
    return () => controller.abort();
  }, [locale, activeQuery, category, activeTag, platform, sort, page, advKey, advFilters, invalidFilterMsg, loadCatalog]);

  useEffect(() => {
    const categoryCount = category ? categoryCounts?.[category] ?? matchedTotal : undefined;
    applyCatalogSeo(items, activeTag, category, {
      pathname,
      locale,
      query: activeQuery,
      platform,
      page,
      totalPages,
      categoryCount,
      hasAdvancedFilters: hasAdv,
    });
  }, [items, activeTag, category, categoryCounts, matchedTotal, pathname, locale, activeQuery, platform, page, totalPages, hasAdv]);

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
    const target = buildCatalogPageHref({
      locale,
      q: "",
      category: "",
      tag: "",
      platform: "",
      sort,
      page: 1,
    });
    navigate(target, { replace: true });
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
    const filtered = categoriesByCount.filter((cat) => {
      if (!categorySearchTerm) return true;
      return (
        cat.toLowerCase().includes(categorySearchTerm) ||
        getCategoryLabel(cat, "en").toLowerCase().includes(categorySearchTerm)
      );
    });
    if (categorySort === "name") {
      return [...filtered].sort((a, b) =>
        getCategoryLabel(a, locale).localeCompare(getCategoryLabel(b, locale), LOCALE_CONFIGS[locale].htmlLang),
      );
    }
    return filtered;
  }, [categoriesByCount, categorySearchTerm, categorySort, locale]);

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
      label: t("catalog.chipQuery", { query: activeQuery }),
      onClear: () => {
        setDraftQuery("");
        applyFilter({ q: "" });
      },
    });
  }
  if (category) {
    activeChips.push({
      key: "cat",
      label: t("catalog.chipCategory", { value: getCategoryLabel(category, locale) }),
      onClear: () => applyFilter({ category: "" }),
    });
  }
  if (platform) {
    activeChips.push({
      key: "plat",
      label: t("catalog.chipPlatform", { value: formatPlatformText(platform, locale) }),
      onClear: () => applyFilter({ platform: "" }),
    });
  }
  if (activeTag) {
    activeChips.push({
      key: "tag",
      label: t("catalog.chipTag", { value: getTagLabel(activeTag, locale) }),
      onClear: () => applyFilter({ tag: "" }),
    });
  }
  if (advFilters.platforms?.length) {
    activeChips.push({
      key: "platforms",
      label: `OS: ${advFilters.platforms.join(", ")}`,
      onClear: () => applyFilter({ platforms: undefined }),
    });
  }
  if (advFilters.minStars !== undefined) {
    activeChips.push({
      key: "minStars",
      label: `★ >= ${advFilters.minStars}`,
      onClear: () => applyFilter({ minStars: undefined }),
    });
  }
  if (advFilters.license) {
    activeChips.push({
      key: "license",
      label: `SPDX: ${advFilters.license}`,
      onClear: () => applyFilter({ license: undefined }),
    });
  }
  if (advFilters.pushedWithin !== undefined) {
    activeChips.push({
      key: "pushedWithin",
      label: `${advFilters.pushedWithin}d`,
      onClear: () => applyFilter({ pushedWithin: undefined }),
    });
  }
  if (advFilters.ui?.length) {
    activeChips.push({
      key: "ui",
      label: `UI: ${advFilters.ui.join(", ").toUpperCase()}`,
      onClear: () => applyFilter({ ui: undefined }),
    });
  }
  if (advFilters.os) {
    activeChips.push({
      key: "os",
      label: `${advFilters.os}${advFilters.arch ? ` ${advFilters.arch}` : ""}${advFilters.formats?.length ? ` (${advFilters.formats.join(",")})` : ""}`,
      onClear: () => applyFilter({ os: undefined, arch: undefined, formats: undefined }),
    });
  }
  if (advFilters.official) {
    activeChips.push({
      key: "official",
      label: "Official",
      onClear: () => applyFilter({ official: undefined }),
    });
  }
  if (advFilters.sha256) {
    activeChips.push({
      key: "sha256",
      label: "SHA-256",
      onClear: () => applyFilter({ sha256: undefined }),
    });
  }
  if (advFilters.manager) {
    const managerNames: Record<string, string> = {
      any: isChineseLocale(locale) ? "已验证一键安装" : "Verified CLI Install",
      winget: "Winget",
      scoop: "Scoop",
      brew: "Homebrew",
      docker: "Docker",
    };
    activeChips.push({
      key: "manager",
      label: managerNames[advFilters.manager] ?? advFilters.manager,
      onClear: () => applyFilter({ manager: undefined }),
    });
  }

  const categoryTitleLabel = category ? getCategoryLabel(category, locale) : "";
  const tagTitleLabel = activeTag ? `#${getTagLabel(activeTag, locale)}` : "";
  const pageTitle =
    categoryTitleLabel ||
    tagTitleLabel ||
    (platform ? t("catalog.pageTitlePlatform", { platform }) : "") ||
    (sort === "trending"
      ? t("catalog.pageTitleTrending")
      : sort === "stars"
        ? t("catalog.pageTitleStars")
        : sort === "updated"
          ? t("catalog.pageTitleUpdated")
          : t("catalog.pageTitleAll"));

  const categoryIntro = category ? getCategoryIntro(category, locale) : undefined;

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
            {categoryIntro && (
              <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">{categoryIntro}</p>
            )}
          </div>
          <span className="font-mono tabular-nums text-xs text-ink-muted">
            {t("catalog.summaryCount", {
              count: displayMatchedCount,
              totalSuffix: effectiveTotal > displayMatchedCount ? ` / ${effectiveTotal}` : "",
              pageSuffix: totalPages > 1 ? t("catalog.pageSuffix", { page, totalPages }) : "",
            })}
          </span>
        </div>

        {/* 主控制台筛选卡片 */}
        <Card className="p-3 sm:p-4">
          <form
            className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]"
            onSubmit={handleSubmit}
            role="search"
            aria-label={t("catalog.searchAria")}
          >
            <label className="sr-only" htmlFor="catalog-search">
              {t("catalog.searchLabel")}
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
                placeholder={t("catalog.searchPlaceholder")}
              />
              <div className="absolute right-2 flex items-center gap-1">
                {draftQuery ? (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
                    aria-label={t("catalog.clearSearchAria")}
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
                  aria-label={t("catalog.platformAria")}
                  className="min-w-0 gap-1.5 rounded-[10px] px-2.5 text-xs data-[active=true]:border-signal data-[active=true]:bg-signal-bg data-[active=true]:text-signal-hover sm:w-auto sm:min-w-[118px]"
                  data-active={Boolean(platform)}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <Monitor size={14} className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{platform || t("catalog.allPlatforms")}</span>
                  </span>
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="__all__">{t("catalog.allPlatforms")}</SelectItem>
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
                <SelectTrigger
                  aria-label={t("catalog.sortAria")}
                  className="w-full sm:w-auto sm:min-w-[126px] text-xs"
                >
                  <SelectValue placeholder={sortOptions[0]?.label}>
                    {sortOptions.find((opt) => opt.value === sort)?.label ?? sortOptions[0]?.label}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  {sortOptions.map((opt) => (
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
              aria-label={t("catalog.categoryAria")}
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
                  {isCategoryOutsideHot
                    ? getCategoryLabel(category, locale)
                    : t("catalog.allCategoriesLabel")}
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
                  <span>{t("common.all")}</span>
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
                      <span>{getCategoryLabel(cat, locale)}</span>
                      {count !== undefined && (
                        <span className="font-mono text-[10px] text-ink-muted tabular-nums">{count}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </form>

          {/* Advanced Multi-Criteria Evidence Filters */}
          {(() => {
            const advCopy = ADV_FILTER_COPY[locale] ?? ADV_FILTER_COPY.en;
            return (
          <div className="mt-3 pt-3 border-t border-ink-faint flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                aria-expanded={advOpen}
                onClick={() => setAdvOpen((prev) => !prev)}
                className="channel-key inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink cursor-pointer"
              >
                <span>{advCopy.toggle}</span>
                {hasAdv && (
                  <span className="rounded-full bg-signal-bg px-1.5 py-0.5 font-mono text-[10px] text-signal-hover">
                    {Array.from(serializeCatalogFilters(advFilters).keys()).length}
                  </span>
                )}
              </button>
              {hasAdv && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="text-xs text-ink-muted hover:text-ink underline cursor-pointer"
                >
                  {advCopy.clearAll}
                </button>
              )}
            </div>

            {invalidFilterMsg && (
              <div role="alert" className="rounded-lg border border-signal/40 bg-signal-bg/50 px-3 py-2 text-xs text-ink flex items-center justify-between gap-2">
                <span>{invalidFilterMsg}</span>
                <button type="button" onClick={handleResetFilters} className="text-signal-hover underline cursor-pointer">
                  {advCopy.resetInvalid}
                </button>
              </div>
            )}

            {advOpen && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 text-xs">
                <div className="flex flex-col gap-1.5 sm:col-span-2 lg:col-span-5">
                  <span className="font-semibold text-ink-muted">{advCopy.mustSupportOs}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {SUPPORTED_OS_FILTER_VALUES.map((osVal) => {
                      const active = advFilters.platforms?.includes(osVal) ?? false;
                      return (
                        <button
                          key={osVal}
                          type="button"
                          aria-pressed={active}
                          data-active={active}
                          onClick={() => {
                            const next = active
                              ? (advFilters.platforms ?? []).filter((p) => p !== osVal)
                              : [...(advFilters.platforms ?? []), osVal];
                            applyFilter({ platforms: next.length ? next : undefined });
                          }}
                          className="channel-key rounded-md px-2 py-1 text-[11px] font-mono cursor-pointer"
                        >
                          {osVal}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5 lg:col-span-3">
                  <span className="font-semibold text-ink-muted">{advCopy.interface}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {UI_MODE_FILTER_VALUES.map((uiVal) => {
                      const active = advFilters.ui?.includes(uiVal) ?? false;
                      return (
                        <button
                          key={uiVal}
                          type="button"
                          aria-pressed={active}
                          data-active={active}
                          onClick={() => {
                            const next = active
                              ? (advFilters.ui ?? []).filter((u) => u !== uiVal)
                              : [...(advFilters.ui ?? []), uiVal];
                            applyFilter({ ui: next.length ? next : undefined });
                          }}
                          className="channel-key rounded-md px-2 py-1 text-[11px] font-mono uppercase cursor-pointer"
                        >
                          {uiVal}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="flex flex-col gap-1.5 lg:col-span-4">
                  <span className="font-semibold text-ink-muted">{advCopy.maintenance}</span>
                  <select
                    value={advFilters.pushedWithin ? String(advFilters.pushedWithin) : ""}
                    onChange={(e) =>
                      applyFilter({
                        pushedWithin: e.target.value ? (Number(e.target.value) as 30 | 90 | 365) : undefined,
                      })
                    }
                    className="h-8 rounded-lg border border-ink-faint bg-well px-2 text-xs text-ink"
                  >
                    <option value="">{advCopy.any}</option>
                    {PUSHED_WITHIN_VALUES.map((days) => (
                      <option key={days} value={days}>
                        {advCopy.activePushedWithin(days)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1.5 lg:col-span-2">
                  <span className="font-semibold text-ink-muted">{advCopy.minStars}</span>
                  <input
                    type="number"
                    min={0}
                    max={10_000_000}
                    value={draftMinStars}
                    onChange={(e) => setDraftMinStars(e.target.value)}
                    onBlur={() => {
                      const raw = draftMinStars.trim();
                      if (raw === "") {
                        if (advFilters.minStars !== undefined) applyFilter({ minStars: undefined });
                        return;
                      }
                      const parsed = Math.min(10_000_000, Math.max(0, Math.floor(Number(raw))));
                      if (Number.isFinite(parsed) && parsed !== advFilters.minStars) {
                        applyFilter({ minStars: parsed });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                    }}
                    placeholder="0"
                    className="h-8 rounded-lg border border-ink-faint bg-well px-2 font-mono text-xs text-ink"
                  />
                </label>

                <label className="flex flex-col gap-1.5 lg:col-span-3">
                  <span className="font-semibold text-ink-muted">SPDX License</span>
                  <input
                    type="text"
                    value={draftLicense}
                    onChange={(e) => setDraftLicense(e.target.value)}
                    onBlur={() => {
                      const raw = draftLicense.trim();
                      if (!raw) {
                        if (advFilters.license) applyFilter({ license: undefined });
                        return;
                      }
                      if (/^[A-Za-z0-9.+-]{1,40}$/.test(raw) && raw !== advFilters.license) {
                        applyFilter({ license: raw });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                    }}
                    placeholder="MIT / Apache-2.0"
                    className="h-8 rounded-lg border border-ink-faint bg-well px-2 font-mono text-xs text-ink"
                  />
                </label>

                <label className="flex flex-col gap-1.5 lg:col-span-2">
                  <span className="font-semibold text-ink-muted">{advCopy.installerOs}</span>
                  <select
                    value={advFilters.os ?? ""}
                    onChange={(e) =>
                      applyFilter({
                        os: (e.target.value || undefined) as SupportedOsFilter | undefined,
                      })
                    }
                    className="h-8 rounded-lg border border-ink-faint bg-well px-2 text-xs text-ink"
                  >
                    <option value="">{advCopy.any}</option>
                    {SUPPORTED_OS_FILTER_VALUES.map((osVal) => (
                      <option key={osVal} value={osVal}>
                        {osVal}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1.5 lg:col-span-2">
                  <span className="font-semibold text-ink-muted">{advCopy.arch}</span>
                  <select
                    disabled={!advFilters.os}
                    value={advFilters.arch ?? ""}
                    onChange={(e) =>
                      applyFilter({
                        arch: (e.target.value || undefined) as AdvancedCatalogFilters["arch"],
                      })
                    }
                    className="h-8 rounded-lg border border-ink-faint bg-well px-2 text-xs text-ink disabled:opacity-50"
                  >
                    <option value="">{advCopy.any}</option>
                    {PACKAGE_ARCH_FILTER_VALUES.map((archVal) => (
                      <option key={archVal} value={archVal}>
                        {archVal}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="flex flex-col gap-1.5 sm:col-span-2 lg:col-span-3">
                  <span className="font-semibold text-ink-muted">{advCopy.officialFlags}</span>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(advFilters.official)}
                        onChange={(e) => applyFilter({ official: e.target.checked ? true : undefined })}
                      />
                      <span>{advCopy.officialBuild}</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(advFilters.sha256)}
                        onChange={(e) => applyFilter({ sha256: e.target.checked ? true : undefined })}
                      />
                      <span>{advCopy.sha256}</span>
                    </label>
                  </div>
                </div>

                {advFilters.os && (
                  <div className="sm:col-span-2 lg:col-span-12 flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-ink-muted mr-1">{advCopy.formats}:</span>
                    {PACKAGE_FORMAT_FILTER_VALUES.slice(0, 12).map((fmt) => {
                      const active = advFilters.formats?.includes(fmt) ?? false;
                      return (
                        <button
                          key={fmt}
                          type="button"
                          aria-pressed={active}
                          data-active={active}
                          onClick={() => {
                            const next = active
                              ? (advFilters.formats ?? []).filter((f) => f !== fmt)
                              : [...(advFilters.formats ?? []), fmt];
                            applyFilter({ formats: next.length ? next : undefined });
                          }}
                          className="channel-key rounded-md px-2 py-0.5 text-[11px] font-mono cursor-pointer"
                        >
                          {fmt}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="font-semibold text-ink-muted mr-1">
                {isChineseLocale(locale) ? "已验证装机源:" : "Verified CLI:"}
              </span>
              {(
                [
                  ["", isChineseLocale(locale) ? "全部" : "All"],
                  ["any", isChineseLocale(locale) ? "任意官方源" : "Any verified"],
                  ["winget", "Winget"],
                  ["scoop", "Scoop"],
                  ["brew", "Homebrew"],
                  ["docker", "Docker"],
                ] as const
              ).map(([val, label]) => {
                const active = (advFilters.manager ?? "") === val;
                return (
                  <button
                    key={val || "all"}
                    type="button"
                    aria-pressed={active}
                    data-active={active}
                    onClick={() =>
                      applyFilter({
                        manager: (val || undefined) as AdvancedCatalogFilters["manager"],
                      })
                    }
                    className="channel-key rounded-md px-2 py-0.5 text-[11px] font-mono cursor-pointer"
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
            );
          })()}
        </Card>

        {/* SoftRack Category Matrix Dialog */}
        <dialog
          id="catalog-category-picker"
          ref={categoryDialogRef}
          aria-labelledby="catalog-category-title"
          onClose={() => {
            setCategorySearch("");
            setHighlightedIdx(0);
          }}
          onClick={(event) => {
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
          <div
            className="h-[2px] w-full shrink-0 bg-gradient-to-r from-transparent via-signal to-transparent opacity-80"
            aria-hidden="true"
          />

          <div className="shrink-0 px-5 pt-4 pb-3 sm:px-6 sm:pt-5">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="mb-1 flex items-center gap-2 font-mono text-[11px] tabular-nums text-ink-muted">
                  <span className="led-dot !size-1.5" aria-hidden="true" />
                  <span>
                    {t("catalog.categoriesCountBadge", { count: categoriesByCount.length })}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h2 id="catalog-category-title" className="m-0 text-xl font-bold tracking-tight text-ink">
                    {t("catalog.matrixTitle")}
                  </h2>
                  {category ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-signal/40 bg-signal-bg px-2.5 py-0.5 text-xs font-medium text-signal-hover">
                      <span className="h-1.5 w-1.5 rounded-full bg-signal" />
                      {t("catalog.activePrefix")}
                      {getCategoryLabel(category, locale)}
                    </span>
                  ) : (
                    <span className="font-mono text-xs text-ink-muted tabular-nums">
                      {t("catalog.indexedAppsMatrixCount", { count: effectiveTotal })}
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                aria-label={t("catalog.closeDialogAria")}
                onClick={() => categoryDialogRef.current?.close()}
                className="keycap-secondary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs text-ink-muted hover:text-ink"
              >
                <span className="hidden font-mono text-[10px] sm:inline">ESC</span>
                <X size={15} aria-hidden="true" />
              </button>
            </div>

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
                  aria-label={t("catalog.filterCategoriesAria")}
                  placeholder={t("catalog.filterCategoriesPlaceholder")}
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
                      aria-label={t("catalog.clearCategorySearchAria")}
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

              <div
                role="group"
                aria-label={t("catalog.sortCategoriesAria")}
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
                  <span>{t("catalog.sortCount")}</span>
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
                  <span>{t("catalog.sortName")}</span>
                </button>
              </div>
            </div>
          </div>

          <div
            ref={categoryListRef}
            className="rack-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain border-y border-ink-faint bg-paper/45 px-5 py-4 sm:px-6"
          >
            {matchingCategories.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-14 text-center">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-ink-faint bg-surface-elevated text-ink-muted">
                  <Search size={18} />
                </div>
                <p className="m-0 text-sm font-semibold text-ink">
                  {t("catalog.noMatchingCategories", { query: categorySearch })}
                </p>
                <p className="mt-1 mb-4 text-xs text-ink-muted">
                  {t("catalog.noMatchingCategoriesHint", { count: categoriesByCount.length })}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setCategorySearch("");
                    categorySearchRef.current?.focus();
                  }}
                  className="keycap-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                >
                  <RotateCcw size={12} />
                  <span>{t("catalog.resetSearch")}</span>
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                {showHotDeck && (
                  <section aria-label={t("catalog.topCategoriesAria")}>
                    <div className="mb-2.5 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                        <Flame size={12} className="text-signal" aria-hidden="true" />
                        {t("catalog.topChannels")}
                      </span>
                      <span className="font-mono text-[10px] text-ink-muted">
                        {t("catalog.relativeCount")}
                      </span>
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
                              {getCategoryLabel(cat, locale)}
                            </div>

                            <div className="h-1 w-full overflow-hidden rounded-full bg-well">
                              <div
                                className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${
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

                <section aria-label={categorySearchTerm ? t("catalog.matchingCategoriesAria") : t("catalog.moreCategoriesAria")}>
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                      {categorySearchTerm
                        ? t("catalog.matchingHeading", { count: matchingCategories.length })
                        : showHotDeck
                          ? t("catalog.otherHeading", { count: remainingCategories.length })
                          : t("catalog.allHeading", { count: matchingCategories.length })}
                    </span>
                    {matchedSoftwareSum !== null && categorySearchTerm && (
                      <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                        {t("catalog.matchedAppsSum", { count: matchedSoftwareSum })}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3">
                    {remainingCategories.map((cat, localIdx) => {
                      const globalIdx = showHotDeck ? localIdx + HOT_CATEGORY_LIMIT : localIdx;
                      const active = category === cat;
                      const isKeyFocused = highlightedIdx === globalIdx;
                      const count = categoryCounts?.[cat];
                      const displayLabel = getCategoryLabel(cat, locale);
                      return (
                        <button
                          key={cat}
                          type="button"
                          aria-pressed={active}
                          data-cat-idx={globalIdx}
                          data-highlighted={isKeyFocused}
                          onMouseEnter={() => setHighlightedIdx(globalIdx)}
                          onClick={() => selectCategoryFromDialog(cat)}
                          className={`group relative flex min-h-10 cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color,color] data-[highlighted=true]:ring-1 data-[highlighted=true]:ring-signal ${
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
                              <HighlightMatch text={displayLabel} query={categorySearch.trim()} />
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

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 bg-paper-dim px-5 py-3 sm:px-6">
            <div className="hidden items-center gap-3 font-mono text-[11px] text-ink-muted sm:flex">
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded border border-ink-faint bg-surface-elevated px-1.5 py-0.5 text-[10px]">↑↓</kbd>
                <span>{t("catalog.kbdSelect")}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded border border-ink-faint bg-surface-elevated px-1.5 py-0.5 text-[10px]">↵</kbd>
                <span>{t("catalog.kbdOpen")}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded border border-ink-faint bg-surface-elevated px-1.5 py-0.5 text-[10px]">ESC</kbd>
                <span>{t("catalog.kbdClose")}</span>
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
                  <span>{t("catalog.allAppsBtn", { count: effectiveTotal })}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => categoryDialogRef.current?.close()}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg px-3 text-xs font-medium text-ink-muted hover:bg-surface-focus hover:text-ink"
              >
                {t("common.done")}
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
                  title={t("catalog.removeFilterTitle")}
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
              {t("catalog.clearFilters")}
            </button>
          </div>
        )}

        {/* 3-Column Software Card Grid */}
        <div className="mt-6">
          {error ? (
            <Card className="flex flex-wrap items-center justify-between gap-4 p-6 text-sm font-medium text-ink" role="alert">
              <span>{t("catalog.loadFailed", { error })}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  void loadCatalog(locale, activeQuery, category, activeTag, platform, sort, page, advFilters)
                }
              >
                {t("common.retry")}
              </Button>
            </Card>
          ) : loading && items.length === 0 ? (
            <div
              className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5"
              role="status"
              aria-label={t("catalog.loadingAria")}
            >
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
                <div className="font-semibold text-ink">
                  {t("catalog.emptyTitle")}
                </div>
                <div className="text-xs text-ink-muted mt-1">
                  {t("catalog.emptyDesc")}
                </div>
              </div>
              {activeChips.length > 0 && (
                <Button type="button" variant="outline" size="sm" onClick={handleResetFilters}>
                  {t("catalog.clearFilters")}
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

              {totalPages > 1 && (
                <nav
                  className="mt-10 pt-6 border-t border-ink-faint flex flex-wrap items-center justify-center gap-2"
                  aria-label={t("catalog.paginationAria")}
                >
                  {page > 1 ? (
                    <Button asChild variant="outline" size="sm">
                      <Link
                        to={buildCatalogPageHref({
                          ...advFilters,
                          locale,
                          q: activeQuery,
                          category,
                          tag: activeTag,
                          platform,
                          sort,
                          page: page - 1,
                        })}
                        rel="prev"
                      >
                        <ChevronLeft size={14} />
                        <span>{t("common.previous")}</span>
                      </Link>
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" size="sm" disabled>
                      <ChevronLeft size={14} />
                      <span>{t("common.previous")}</span>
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
                            to={buildCatalogPageHref({
                              ...advFilters,
                              locale,
                              q: activeQuery,
                              category,
                              tag: activeTag,
                              platform,
                              sort,
                              page: num,
                            })}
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
                        to={buildCatalogPageHref({
                          ...advFilters,
                          locale,
                          q: activeQuery,
                          category,
                          tag: activeTag,
                          platform,
                          sort,
                          page: page + 1,
                        })}
                        rel="next"
                      >
                        <span>{t("common.next")}</span>
                        <ChevronRight size={14} />
                      </Link>
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" size="sm" disabled>
                      <span>{t("common.next")}</span>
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
