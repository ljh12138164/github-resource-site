import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Cloud,
  Copy,
  Flame,
  Minus,
  Plus,
  Scale,
  Search,
  Star,
  X,
} from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { CompareSoftwareEntry, SoftwareListItem } from "@openpick/shared/software";
import { ProjectAvatar } from "../components/ProjectAvatar.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { Input } from "../components/ui/input.tsx";
import { api } from "../lib/api.ts";
import { buildCompareHref, parseComparePairParam, useCompare } from "../lib/compare.tsx";
import { buildDownloadHref, getCurrentMirrors } from "../lib/download.ts";
import { cleanLicense, formatExactNumber, formatRelativeTime, formatStarCount, parsePlatforms } from "../lib/format.ts";
import { applyCompareSeo, SITE_DEFAULT_TITLE } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";

const PLATFORM_MATRIX = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;

export default function Compare() {
  const { pair } = useParams();
  const navigate = useNavigate();
  const { items: pinnedItems } = useCompare();
  const initialData = useInitialData();

  const urlSlugs = useMemo(() => parseComparePairParam(pair), [pair]);
  const matchedInitial =
    initialData?.route === "compare" &&
    initialData.slugs.join(",") === urlSlugs.join(",")
      ? initialData
      : null;

  const [selectedSlugs, setSelectedSlugs] = useState<string[]>(() =>
    urlSlugs.length > 0 ? urlSlugs : matchedInitial?.slugs ?? [],
  );
  const [entries, setEntries] = useState<CompareSoftwareEntry[]>(() => matchedInitial?.entries ?? []);
  const [suggestions, setSuggestions] = useState<SoftwareListItem[]>(() => matchedInitial?.suggestions ?? []);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SoftwareListItem[]>([]);
  const [loading, setLoading] = useState(Boolean(urlSlugs.length > 0 && !matchedInitial));
  const [copiedUrl, setCopiedUrl] = useState(false);

  const skipInitialRef = useRef(Boolean(matchedInitial));
  const skipAutoPinRef = useRef(false);

  // Sync URL param changes into state; only auto-adopt pinned items on fresh /compare visit, not after user removes an item.
  useEffect(() => {
    if (urlSlugs.length > 0) {
      skipAutoPinRef.current = false;
      setSelectedSlugs(urlSlugs);
    } else if (skipAutoPinRef.current) {
      skipAutoPinRef.current = false;
    } else if (pinnedItems.length >= 2) {
      navigate(buildCompareHref(pinnedItems.map((i) => i.slug)), { replace: true });
    } else if (pinnedItems.length === 1) {
      setSelectedSlugs([pinnedItems[0]!.slug]);
    } else {
      setSelectedSlugs([]);
    }
  }, [urlSlugs, pinnedItems, navigate]);

  useEffect(() => {
    if (skipInitialRef.current) {
      skipInitialRef.current = false;
      if (matchedInitial) applyCompareSeo(matchedInitial.entries, matchedInitial.slugs);
      return () => {
        document.title = SITE_DEFAULT_TITLE;
      };
    }

    const controller = new AbortController();
    if (selectedSlugs.length === 0) {
      setEntries([]);
      setLoading(false);
      applyCompareSeo([], []);
    } else {
      setLoading(true);
      api.api.compare
        .$get({ query: { slugs: selectedSlugs.join(",") } }, { init: { signal: controller.signal } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (controller.signal.aborted) return;
          const next = Array.isArray(data?.items) ? data.items : [];
          setEntries(next);
          applyCompareSeo(next, selectedSlugs);
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }

    if (suggestions.length === 0) {
      api.api.software
        .$get({ query: { sort: "default", limit: "24" } }, { init: { signal: controller.signal } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!controller.signal.aborted && Array.isArray(data?.items)) {
            setSuggestions(data.items);
          }
        })
        .catch(() => {});
    }

    return () => {
      controller.abort();
      document.title = SITE_DEFAULT_TITLE;
    };
  }, [selectedSlugs, matchedInitial, suggestions.length]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.api.software
        .$get({ query: { q: trimmed, limit: "10" } }, { init: { signal: controller.signal } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!controller.signal.aborted && Array.isArray(data?.items)) {
            setSearchResults(data.items);
          }
        })
        .catch(() => {});
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery]);

  const updateSlugs = (next: string[]) => {
    const unique = Array.from(new Set(next)).slice(0, 3);
    setSelectedSlugs(unique);
    if (unique.length >= 2) {
      navigate(buildCompareHref(unique), { replace: false });
    } else if (pair) {
      skipAutoPinRef.current = true;
      navigate("/compare", { replace: true });
    }
  };

  const addSlug = (slug: string) => {
    if (selectedSlugs.includes(slug)) return;
    if (selectedSlugs.length >= 3) {
      updateSlugs([...selectedSlugs.slice(1), slug]);
    } else {
      updateSlugs([...selectedSlugs, slug]);
    }
    setSearchQuery("");
    setSearchResults([]);
  };

  const removeSlug = (slug: string) => {
    updateSlugs(selectedSlugs.filter((s) => s !== slug));
  };

  const maxStars = useMemo(() => Math.max(0, ...entries.map((e) => e.item.stars)), [entries]);
  const maxWeekly = useMemo(() => Math.max(0, ...entries.map((e) => e.weeklyClicks)), [entries]);

  const presetPairs = useMemo(() => {
    const pairs: Array<[SoftwareListItem, SoftwareListItem]> = [];
    const byCategory = new Map<string, SoftwareListItem[]>();
    for (const item of suggestions) {
      const list = byCategory.get(item.category) ?? [];
      list.push(item);
      byCategory.set(item.category, list);
    }
    for (const list of byCategory.values()) {
      if (list.length >= 2) pairs.push([list[0]!, list[1]!]);
      if (pairs.length >= 4) break;
    }
    if (pairs.length === 0 && suggestions.length >= 2) {
      pairs.push([suggestions[0]!, suggestions[1]!]);
    }
    return pairs;
  }, [suggestions]);

  const candidatePool = searchQuery.trim() ? searchResults : suggestions.slice(0, 9);

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard error.
    }
  };

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 lg:py-10 flex flex-col gap-6">
        <header className="flex flex-wrap items-end justify-between gap-4 pb-5 border-b border-ink-faint">
          <div className="flex flex-col gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-mono text-signal-hover">
              <Scale size={14} aria-hidden="true" />
              <span>SIDE-BY-SIDE COMPARISON</span>
            </span>
            <h1 className="m-0 text-2xl sm:text-3xl font-bold tracking-tight text-ink">
              {entries.length >= 2 ? entries.map((e) => e.item.name).join(" vs ") : "开源软件横向对比"}
            </h1>
            <p className="m-0 text-sm text-ink-muted">
              任选 2–3 款 GitHub 开源软件并排对比核心指标、跨平台支持、开源协议与安装包格式。
            </p>
          </div>

          {entries.length >= 2 && (
            <Button type="button" variant="outline" size="sm" onClick={() => void handleCopyShare()}>
              {copiedUrl ? (
                <>
                  <Check size={14} className="text-verified-text" />
                  <span>已复制对比链接</span>
                </>
              ) : (
                <>
                  <Copy size={14} />
                  <span>分享对比链接</span>
                </>
              )}
            </Button>
          )}
        </header>

        {/* Picker Bar */}
        <Card className="p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-ink">已选软件 ({selectedSlugs.length}/3)：</span>
              {selectedSlugs.length === 0 ? (
                <span className="text-xs text-ink-muted">请在下方搜索或点选至少 2 款软件</span>
              ) : (
                selectedSlugs.map((slug) => {
                  const found = entries.find((e) => e.item.slug === slug)?.item;
                  return (
                    <span
                      key={slug}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-signal/35 bg-signal-bg text-xs font-semibold text-ink"
                    >
                      <span>{found?.name ?? slug}</span>
                      <button
                        type="button"
                        onClick={() => removeSlug(slug)}
                        className="text-ink-muted hover:text-ink cursor-pointer"
                        aria-label={`移除 ${found?.name ?? slug}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  );
                })
              )}
            </div>

            <div className="relative w-full sm:w-[280px]">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted" />
              <Input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索添加软件（最多 3 款）…"
                className="pl-9 h-9 text-xs"
                aria-label="搜索添加要对比的软件"
              />
            </div>
          </div>

          {candidatePool.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-ink-muted mr-1">
                {searchQuery.trim() ? "搜索结果：" : "快速添加："}
              </span>
              {candidatePool.map((item) => {
                const picked = selectedSlugs.includes(item.slug);
                return (
                  <button
                    key={item.slug}
                    type="button"
                    onClick={() => (picked ? removeSlug(item.slug) : addSlug(item.slug))}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs transition-colors cursor-pointer ${
                      picked
                        ? "border-signal/50 bg-signal-bg text-ink font-semibold"
                        : "border-ink-faint bg-well text-ink-muted hover:border-border-hover hover:text-ink"
                    }`}
                  >
                    {picked ? <Check size={12} className="text-signal-hover" /> : <Plus size={12} />}
                    <span>{item.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        {/* Main Comparison Matrix */}
        {loading ? (
          <div className="surface-card rounded-2xl p-8 h-[320px] animate-pulse" />
        ) : entries.length >= 2 ? (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left min-w-[680px]">
                <thead>
                  <tr className="border-b border-ink-faint bg-well">
                    <th className="w-[150px] p-4 text-xs font-bold text-ink-muted align-top">对比维度</th>
                    {entries.map((entry) => {
                      const mirrors = getCurrentMirrors(entry.item);
                      return (
                        <th key={entry.item.slug} className="p-4 align-top border-l border-ink-faint">
                          <div className="flex items-start justify-between gap-2">
                            <Link
                              to={`/software/${encodeURIComponent(entry.item.slug)}`}
                              className="flex items-center gap-2.5 group min-w-0"
                            >
                              <ProjectAvatar
                                repositoryUrl={entry.item.repositoryUrl}
                                avatarUrl={entry.item.avatarUrl}
                                avatarProxyUrl={entry.item.avatarProxyUrl}
                                name={entry.item.name}
                                className="w-10 h-10 p-1 shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="text-base font-bold text-ink group-hover:text-signal-hover transition-colors truncate">
                                  {entry.item.name}
                                </div>
                                <div className="font-mono text-xs text-ink-muted truncate">{entry.item.version}</div>
                              </div>
                            </Link>
                            <button
                              type="button"
                              onClick={() => removeSlug(entry.item.slug)}
                              className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
                              aria-label={`移除 ${entry.item.name}`}
                            >
                              <X size={14} />
                            </button>
                          </div>
                          <p className="mt-2.5 mb-3 text-xs font-normal leading-relaxed text-ink-muted line-clamp-2">
                            {entry.item.summary}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            {mirrors[0] ? (
                              <Button asChild size="xs">
                                <a
                                  href={buildDownloadHref(entry.item.slug, mirrors[0].kind)}
                                  target="_blank"
                                  rel="nofollow noopener noreferrer"
                                >
                                  <Cloud size={12} />
                                  <span>{mirrors[0].shortLabel}下载</span>
                                </a>
                              </Button>
                            ) : (
                              <Button asChild size="xs" variant="secondary">
                                <a
                                  href={buildDownloadHref(entry.item.slug, "official")}
                                  target="_blank"
                                  rel="nofollow noopener noreferrer"
                                >
                                  <span>官方源</span>
                                  <ArrowUpRight size={12} />
                                </a>
                              </Button>
                            )}
                            <Button asChild variant="outline" size="xs">
                              <Link to={`/software/${encodeURIComponent(entry.item.slug)}`}>查看详情</Link>
                            </Button>
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-faint text-sm">
                  <tr>
                    <td className="p-4 text-xs font-semibold text-ink-muted bg-paper-dim/40">GitHub Stars</td>
                    {entries.map((entry) => {
                      const isLeader = maxStars > 0 && entry.item.stars === maxStars;
                      return (
                        <td key={entry.item.slug} className="p-4 border-l border-ink-faint">
                          <div className="inline-flex items-center gap-1.5 font-mono tabular-nums font-bold text-ink">
                            <Star size={14} className="text-star fill-star" />
                            <span>{entry.item.stars > 0 ? formatExactNumber(entry.item.stars) : "—"}</span>
                            {isLeader && (
                              <Badge variant="verified" className="ml-1 text-[10px]">
                                最高
                              </Badge>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <td className="p-4 text-xs font-semibold text-ink-muted bg-paper-dim/40">近 7 天热度 / 累计点击</td>
                    {entries.map((entry) => {
                      const isHot = maxWeekly > 0 && entry.weeklyClicks === maxWeekly;
                      return (
                        <td key={entry.item.slug} className="p-4 border-l border-ink-faint font-mono tabular-nums text-xs">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 font-semibold text-ink">
                              <Flame size={13} className="text-signal-hover" />
                              {formatExactNumber(entry.weeklyClicks)} 次/周
                            </span>
                            <span className="text-ink-muted">· 累计 {formatExactNumber(entry.item.clickCount)}</span>
                            {isHot && (
                              <Badge className="bg-signal-bg text-signal-hover border-signal/35 text-[10px]">
                                热门
                              </Badge>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <td className="p-4 text-xs font-semibold text-ink-muted bg-paper-dim/40">所属分类与标签</td>
                    {entries.map((entry) => (
                      <td key={entry.item.slug} className="p-4 border-l border-ink-faint">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge>{entry.item.category}</Badge>
                          {(entry.item.tags ?? []).slice(0, 4).map((tag) => (
                            <Badge key={tag} variant="mono" className="text-[11px]">
                              #{tag}
                            </Badge>
                          ))}
                        </div>
                      </td>
                    ))}
                  </tr>

                  <tr>
                    <td className="p-4 text-xs font-semibold text-ink-muted bg-paper-dim/40">最近代码活跃</td>
                    {entries.map((entry) => (
                      <td key={entry.item.slug} className="p-4 border-l border-ink-faint font-mono text-xs text-ink">
                        {formatRelativeTime(entry.item.pushedAt) || "持续维护"}
                      </td>
                    ))}
                  </tr>

                  <tr>
                    <td className="p-4 text-xs font-semibold text-ink-muted bg-paper-dim/40">开源协议</td>
                    {entries.map((entry) => (
                      <td key={entry.item.slug} className="p-4 border-l border-ink-faint font-mono text-xs text-ink">
                        {cleanLicense(entry.item.license)}
                      </td>
                    ))}
                  </tr>

                  <tr>
                    <td className="p-4 text-xs font-semibold text-ink-muted bg-paper-dim/40">可用安装包格式</td>
                    {entries.map((entry) => {
                      const formats = Array.from(new Set(entry.packages.map((p) => p.format).filter(Boolean)));
                      return (
                        <td key={entry.item.slug} className="p-4 border-l border-ink-faint font-mono text-xs text-ink">
                          {entry.packages.length > 0 ? (
                            <div className="flex flex-col gap-1">
                              <span>{formats.join(" / ") || "官方发布包"}</span>
                              <span className="text-ink-muted">共 {entry.packages.length} 个架构包</span>
                            </div>
                          ) : (
                            <span className="text-ink-muted">见官方 Release</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>

                  {PLATFORM_MATRIX.map((plat) => (
                    <tr key={plat}>
                      <td className="p-3.5 px-4 text-xs font-mono text-ink-muted bg-paper-dim/40">{plat} 支持</td>
                      {entries.map((entry) => {
                        const supported = parsePlatforms(entry.item.platform).some((p) => p.key === plat);
                        return (
                          <td key={entry.item.slug} className="p-3.5 px-4 border-l border-ink-faint">
                            {supported ? (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-verified-text">
                                <Check size={14} />
                                <span>支持</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs text-ink-muted/60">
                                <Minus size={13} />
                                <span>未标明</span>
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ) : (
          <Card className="p-8 flex flex-col gap-5">
            <div>
              <h2 className="m-0 text-base font-bold text-ink">
                {selectedSlugs.length === 1 ? "再选择至少 1 款软件即可生成对比表" : "选择 2–3 款开源软件开始横向对比"}
              </h2>
              <p className="mt-1.5 mb-0 text-xs text-ink-muted">
                你也可以在任意软件目录卡片或详情页点击「加入对比」按钮，随时将心仪工具加入底部对比栏。
              </p>
            </div>

            {presetPairs.length > 0 && (
              <div className="flex flex-col gap-2.5 pt-2 border-t border-ink-faint">
                <span className="text-xs font-semibold text-ink-muted">热门对比组合：</span>
                <div className="flex flex-wrap gap-2">
                  {presetPairs.map(([a, b]) => (
                    <Button
                      key={`${a.slug}-${b.slug}`}
                      asChild
                      variant="outline"
                      size="sm"
                      className="h-auto max-w-full whitespace-normal text-left py-1.5 flex-wrap"
                    >
                      <Link to={buildCompareHref([a.slug, b.slug])}>
                        <span className="break-words">
                          {a.name} vs {b.name}
                        </span>
                        <span className="font-mono text-[11px] opacity-70 shrink-0">
                          ({formatStarCount(a.stars)} / {formatStarCount(b.stars)})
                        </span>
                      </Link>
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
