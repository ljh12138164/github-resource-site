import { useEffect, useRef, useState } from "react";
import { ArrowRight, CornerDownLeft, Flame, Layers, Loader2, Monitor, Search, Sparkles, Star, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { SoftwareListItem } from "@openpick/shared/software";
import { api } from "../lib/api.ts";
import { detectSoftwareInterface, formatStarCount, parsePlatforms } from "../lib/format.ts";
import { ProjectAvatar } from "./ProjectAvatar.tsx";
import { InterfaceBadge, MirrorBadge } from "./SoftwareCard.tsx";

interface CommandSearchProps {
  open: boolean;
  onClose: () => void;
}

const QUICK_LINKS = [
  { label: "AI 按场景找软件", hint: "自然语言检索", to: "/chat", icon: Sparkles },
  { label: "本周热门开源排行", hint: "7日飙升", to: "/catalog?sort=trending", icon: Flame },
  { label: "开源平替与装机合集", hint: "专题推荐", to: "/collections", icon: Layers },
  { label: "按 GitHub Star 排行", hint: "热门精选", to: "/catalog?sort=stars", icon: Flame },
  { label: "Windows / macOS 桌面软件", hint: "平台筛选", to: "/catalog?platform=Windows", icon: Monitor },
] as const;

export function CommandSearch({ open, onClose }: CommandSearchProps) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SoftwareListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    updateQuery("");
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const trimmed = query.trim();
        const res = await api.api.software.$get(
          { query: { ...(trimmed ? { q: trimmed } : {}), sort: "stars" } },
          { init: { signal: controller.signal } },
        );
        if (!res.ok) return;
        const data = await res.json();
        if (!controller.signal.aborted) {
          setResults(Array.isArray(data.items) ? data.items.slice(0, 8) : []);
          setActiveIndex(0);
        }
      } catch {
        // Ignore abort/network errors in quick search.
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, query.trim() ? 140 : 0);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  useEffect(() => {
    if (open) listRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open, results]);

  if (!open) return null;

  const trimmed = query.trim();
  const showQuickLinks = !trimmed;
  const noMatches = Boolean(trimmed) && !loading && results.length === 0;
  const totalSelectable = (showQuickLinks ? QUICK_LINKS.length : 0) + results.length;
  const matchName = trimmed
    ? new RegExp(`(${trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "giu")
    : null;

  function updateQuery(next: string) {
    setQuery(next);
    setResults([]);
    setActiveIndex(0);
    setLoading(true);
  }

  const triggerIndex = (index: number) => {
    if (showQuickLinks && index < QUICK_LINKS.length) {
      navigate(QUICK_LINKS[index]!.to);
      onClose();
      return;
    }
    const itemIdx = showQuickLinks ? index - QUICK_LINKS.length : index;
    const picked = results[itemIdx];
    if (picked) {
      navigate(`/software/${encodeURIComponent(picked.slug)}`);
      onClose();
    } else if (trimmed) {
      navigate(`/catalog?q=${encodeURIComponent(trimmed)}`);
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[min(12dvh,6rem)] px-4 bg-black/65 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="全局快速搜索"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="instrument-housing rack-ticks flex max-h-[85dvh] w-full max-w-[600px] flex-col overflow-hidden rounded-2xl text-ink">
        <div className="h-[2px] w-full shrink-0 bg-gradient-to-r from-transparent via-signal to-transparent" aria-hidden="true" />
        <div className="instrument-screen m-2 flex h-12 shrink-0 items-center gap-3 rounded-xl px-3 focus-within:border-signal/55">
          {loading ? (
            <Loader2 size={17} className="shrink-0 animate-spin text-signal" aria-hidden="true" />
          ) : (
            <Search size={17} className="shrink-0 text-ink-muted" aria-hidden="true" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => updateQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((prev) => (totalSelectable > 0 ? (prev + 1) % totalSelectable : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((prev) => (totalSelectable > 0 ? (prev - 1 + totalSelectable) % totalSelectable : 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                triggerIndex(activeIndex);
              }
            }}
            placeholder="搜索开源软件名称、用途、标签或平台…"
            className="min-w-0 flex-1 bg-transparent border-0 outline-none text-[15px] text-ink placeholder:text-ink-muted"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                updateQuery("");
                inputRef.current?.focus();
              }}
              className="p-1 rounded-md text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
              aria-label="清空输入"
            >
              <X size={15} />
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md border border-ink-faint bg-paper font-mono text-[11px] text-ink-muted">
            ESC
          </kbd>
        </div>

        <div ref={listRef} className="rack-scroll min-h-0 max-h-[60dvh] overflow-y-auto p-2">
          {showQuickLinks && (
            <div className="mb-1">
              <div className="px-2.5 py-1.5 text-[11px] font-semibold text-ink-muted">快捷入口</div>
              {QUICK_LINKS.map((link, idx) => {
                const Icon = link.icon;
                const active = activeIndex === idx;
                return (
                  <button
                    key={link.to}
                    type="button"
                    data-selected={active}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => triggerIndex(idx)}
                    className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl text-left text-sm transition-colors cursor-pointer ${
                      active ? "bg-surface-focus text-ink" : "text-ink-muted hover:bg-surface-focus hover:text-ink"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      <Icon size={15} className="text-signal-hover shrink-0" />
                      <span className="font-medium text-ink truncate">{link.label}</span>
                    </span>
                    <span className="text-xs text-ink-muted shrink-0">{link.hint}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div>
            <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] font-semibold text-ink-muted">
              <span>{trimmed ? "匹配软件" : "热门开源软件"}</span>
              {loading && <span className="font-mono">搜索中…</span>}
            </div>

            {noMatches ? (
              <div className="px-3 py-8 text-center text-sm text-ink-muted">
                没有找到与「{trimmed}」匹配的软件
              </div>
            ) : (
              results.map((item, idx) => {
                const selectableIndex = (showQuickLinks ? QUICK_LINKS.length : 0) + idx;
                const active = activeIndex === selectableIndex;
                const platforms = parsePlatforms(item.platform).slice(0, 3);
                const interfaceType = detectSoftwareInterface(item);
                return (
                  <button
                    key={item.slug}
                    type="button"
                    data-selected={active}
                    onMouseEnter={() => setActiveIndex(selectableIndex)}
                    onClick={() => triggerIndex(selectableIndex)}
                    className={`w-full flex items-center gap-3 px-2.5 py-2.5 rounded-xl text-left transition-colors cursor-pointer ${
                      active ? "bg-surface-focus" : "hover:bg-surface-focus"
                    }`}
                  >
                    <ProjectAvatar
                      repositoryUrl={item.repositoryUrl}
                      avatarUrl={item.avatarUrl}
                      avatarProxyUrl={item.avatarProxyUrl}
                      name={item.name}
                      className="w-9 h-9 p-1 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-ink">
                          {matchName
                            ? item.name.split(matchName).map((part, index) =>
                                index % 2 === 1 ? (
                                  <mark key={index} className="rounded bg-signal-bg px-0.5 text-signal-hover">{part}</mark>
                                ) : part,
                              )
                            : item.name}
                        </span>
                        {interfaceType && <InterfaceBadge type={interfaceType} />}
                        {item.hasMirror && <MirrorBadge />}
                        <span className="hidden shrink-0 sm:inline-flex items-center gap-1 text-[11px] text-ink-muted font-mono">
                          {platforms.map((p) => p.short).join(" · ")}
                        </span>
                      </div>
                      <p className="m-0 text-xs text-ink-muted truncate">{item.summary}</p>
                    </div>
                    <div className="shrink-0 flex items-center gap-2.5">
                      {item.stars > 0 && (
                        <span className="inline-flex items-center gap-1 font-mono tabular-nums text-xs text-ink-muted">
                          <Star size={12} className="text-star fill-star" />
                          {formatStarCount(item.stars)}
                        </span>
                      )}
                      <ArrowRight size={14} className={active ? "text-signal-hover" : "text-ink-muted/40"} />
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-ink-faint bg-paper px-4 py-2.5 text-[11px] text-ink-muted">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft size={11} /> 打开
            </span>
            <span>↑↓ 切换</span>
          </div>
          {trimmed && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button
                type="button"
                onClick={() => {
                  navigate(`/catalog?q=${encodeURIComponent(trimmed)}`);
                  onClose();
                }}
                className="cursor-pointer text-signal-hover hover:underline"
              >
                在完整目录中搜索
              </button>
              {noMatches && (
                <button
                  type="button"
                  onClick={() => {
                    navigate("/chat");
                    onClose();
                  }}
                  className="cursor-pointer text-signal-hover hover:underline"
                >
                  让 AI 按场景帮你找
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
