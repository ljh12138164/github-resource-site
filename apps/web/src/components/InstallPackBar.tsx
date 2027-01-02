import { useEffect, useState } from "react";
import { ArrowRight, Package, X } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { isChineseLocale } from "@openpick/shared/i18n";
import { useCompare } from "../lib/compare.tsx";
import { useInstallPack } from "../lib/installPackStore.ts";
import { useLocale } from "../lib/locale.tsx";
import { Button } from "./ui/button.tsx";

export function InstallPackBar() {
  const { items, clear } = useInstallPack();
  const { items: compareItems } = useCompare();
  const { locale, localizePath } = useLocale();
  const location = useLocation();
  const zh = isChineseLocale(locale);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  useEffect(() => {
    if (items.length === 0) setConfirmClear(false);
  }, [items.length]);

  if (items.length === 0 || /\/pack\/?$/.test(location.pathname)) {
    return null;
  }

  const bottomOffset =
    compareItems.length > 0
      ? "bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4.5rem)]"
      : "bottom-[max(0.75rem,env(safe-area-inset-bottom))]";

  const handleClearClick = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    clear();
  };

  return (
    <div
      className={`fixed ${bottomOffset} right-4 z-40 max-w-[calc(100%-2rem)]`}
      role="region"
      aria-label={zh ? "装机清单" : "Install Pack"}
    >
      <div className="rounded-2xl border border-emerald-500/40 bg-surface-elevated/95 backdrop-blur-md shadow-lg px-3.5 py-2.5 flex items-center gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center justify-center size-7 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0">
            <Package size={15} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-ink whitespace-nowrap">
              {zh ? `装机清单 · 已选 ${items.length} 款` : `Install Pack · ${items.length} selected`}
            </div>
            <div className="text-[11px] text-ink-muted truncate max-w-[180px] sm:max-w-[240px]">
              {items.slice(0, 3).map((x) => x.name).join("、")}
              {items.length > 3 ? ` +${items.length - 3}` : ""}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button asChild size="sm" className="h-8 px-3 text-xs">
            <Link to={localizePath("/pack")}>
              <span>{zh ? "生成命令" : "Generate"}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </Link>
          </Button>
          <button
            type="button"
            onClick={handleClearClick}
            aria-label={confirmClear ? (zh ? "再次点击确认清空装机清单" : "Click again to clear install pack") : zh ? "清空装机清单" : "Clear install pack"}
            title={confirmClear ? (zh ? "再次点击确认清空" : "Click again to confirm") : zh ? "清空装机清单" : "Clear install pack"}
            className={`inline-flex items-center justify-center h-8 rounded-lg border text-xs font-medium cursor-pointer touch-manipulation active:scale-[0.97] transition-[transform,background-color,color,border-color] duration-150 motion-reduce:active:scale-100 ${
              confirmClear
                ? "px-2 border-amber-500/60 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                : "w-8 border-ink-faint text-ink-muted hover:text-ink hover:bg-surface-focus"
            }`}
          >
            {confirmClear ? (
              <span>{zh ? "确认清空?" : "Clear?"}</span>
            ) : (
              <X size={14} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
