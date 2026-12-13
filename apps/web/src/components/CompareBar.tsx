import { ArrowRight, Scale, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router-dom";
import { extractLocaleFromPathname } from "@openpick/shared/i18n";
import { useCompare } from "../lib/compare.tsx";
import { useLocale } from "../lib/locale.tsx";
import { ProjectAvatar } from "./ProjectAvatar.tsx";
import { Button } from "./ui/button.tsx";

export function CompareBar() {
  const { items, maxItems, removeItem, clearAll, compareHref } = useCompare();
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const { localizePath } = useLocale();
  const { strippedPathname } = extractLocaleFromPathname(pathname);

  if (items.length === 0 || strippedPathname.startsWith("/compare")) return null;

  return (
    <div
      className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-40 w-[min(calc(100%-1.5rem),760px)] -translate-x-1/2"
      role="region"
      aria-label={t("compareBar.aria")}
    >
      <div className="surface-card rounded-2xl shadow-lg">
        <div className="flex items-center justify-between gap-2 border-b border-ink-faint px-3 py-2 sm:px-4">
          <div className="inline-flex shrink-0 items-center gap-2 text-xs font-bold text-ink">
            <Scale size={15} className="text-signal-hover" aria-hidden="true" />
            <span>{t("compareBar.title")}</span>
            <span className="font-mono tabular-nums text-ink-muted" aria-live="polite">
              {items.length} / {maxItems}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={clearAll}
              className="size-8 p-0 sm:w-auto sm:px-2"
              aria-label={t("compareBar.clearAria")}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span className="hidden sm:inline">{t("compareBar.clear")}</span>
            </Button>
            {items.length >= 2 ? (
              <Button asChild size="xs" className="h-8">
                <Link to={localizePath(compareHref)}>
                  {t("compareBar.compareNow")}
                  <ArrowRight size={13} aria-hidden="true" />
                </Link>
              </Button>
            ) : (
              <Button asChild variant="secondary" size="xs" className="h-8">
                <Link to={localizePath("/compare")}>{t("compareBar.pickOneMore")}</Link>
              </Button>
            )}
          </div>
        </div>

        <ul className="m-0 grid list-none grid-cols-3 gap-1.5 p-2 sm:gap-2 sm:px-3" aria-label={t("compareBar.selectedAria")}>
          {items.map((item) => (
            <li
              key={item.slug}
              className="flex min-w-0 items-center gap-1.5 rounded-lg border border-ink-faint bg-well p-1 pl-2 text-xs text-ink"
            >
              <ProjectAvatar
                repositoryUrl={item.repositoryUrl}
                avatarUrl={item.avatarUrl}
                avatarProxyUrl={item.avatarProxyUrl}
                name={item.name}
                className="hidden h-5 w-5 shrink-0 rounded-sm p-0.5 sm:block"
              />
              <span className="min-w-0 flex-1 truncate font-medium" title={item.name}>
                {item.name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => removeItem(item.slug)}
                className="size-7 shrink-0 p-0"
                aria-label={t("compareBar.removeItemAria", { name: item.name })}
              >
                <X size={13} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
