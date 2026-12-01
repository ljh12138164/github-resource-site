import { ArrowRight, Scale, Trash2, X } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { useCompare } from "../lib/compare.tsx";
import { ProjectAvatar } from "./ProjectAvatar.tsx";
import { Button } from "./ui/button.tsx";

export function CompareBar() {
  const { items, maxItems, removeItem, clearAll, compareHref } = useCompare();
  const { pathname } = useLocation();

  if (items.length === 0 || pathname.startsWith("/compare")) return null;

  return (
    <div
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[min(94vw,760px)]"
      role="region"
      aria-label="软件对比栏"
    >
      <div className="surface-card showcase-frame rounded-2xl px-4 py-3 border border-border-hover flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-ink shrink-0 mr-1">
            <Scale size={14} className="text-signal-hover" aria-hidden="true" />
            <span>
              对比 ({items.length}/{maxItems})
            </span>
          </span>

          {items.map((item) => (
            <span
              key={item.slug}
              className="inline-flex items-center gap-1.5 pl-1.5 pr-2 py-1 rounded-lg border border-ink-faint bg-well text-xs text-ink max-w-[180px]"
            >
              <ProjectAvatar
                repositoryUrl={item.repositoryUrl}
                avatarUrl={item.avatarUrl}
                avatarProxyUrl={item.avatarProxyUrl}
                name={item.name}
                className="w-4 h-4 p-0 rounded-sm shrink-0"
              />
              <span className="truncate font-medium">{item.name}</span>
              <button
                type="button"
                onClick={() => removeItem(item.slug)}
                className="text-ink-muted hover:text-ink cursor-pointer shrink-0"
                aria-label={`移除 ${item.name}`}
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={clearAll}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-ink-muted hover:text-ink cursor-pointer"
            title="清空对比列表"
          >
            <Trash2 size={12} />
            <span className="hidden sm:inline">清空</span>
          </button>

          {items.length >= 2 ? (
            <Button asChild size="xs">
              <Link to={compareHref}>
                <span>开始对比</span>
                <ArrowRight size={13} />
              </Link>
            </Button>
          ) : (
            <Button asChild variant="secondary" size="xs">
              <Link to="/compare">再选 1 款对比</Link>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
