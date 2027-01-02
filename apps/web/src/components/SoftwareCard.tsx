import type { MouseEvent } from "react";
import { AppWindow, Check, Package, Scale, Star, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { getCategoryLabel, type SoftwareListItem } from "@openpick/shared/software";
import { useCompare } from "../lib/compare.tsx";
import { useInstallPack } from "../lib/installPackStore.ts";
import {
  cleanLicense,
  detectSoftwareInterface,
  formatRelativeTime,
  formatStarCount,
  parsePlatforms,
  type SoftwareInterfaceType,
} from "../lib/format.ts";
import { useLocale } from "../lib/locale.tsx";
import { ProjectAvatar } from "./ProjectAvatar.tsx";

export function InterfaceBadge({
  type,
  verbose = false,
  className = "",
}: {
  type: SoftwareInterfaceType;
  verbose?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const isCli = type === "cli";
  return (
    <span
      title={isCli ? t("card.cliTitle") : t("card.guiTitle")}
      className={`inline-flex items-center gap-1 rounded-[5px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider uppercase leading-none shrink-0 ${
        isCli
          ? "border-signal/35 bg-signal-bg text-signal-hover"
          : "border-ink-faint bg-well text-ink-muted"
      } ${className}`}
    >
      {isCli ? <Terminal size={10} aria-hidden="true" /> : <AppWindow size={10} aria-hidden="true" />}
      <span>
        {verbose ? (isCli ? t("card.cliShort") : t("card.guiShort")) : isCli ? "CLI" : "GUI"}
      </span>
    </span>
  );
}

interface SoftwareCardProps {
  item: SoftwareListItem;
  fromSearch?: string;
  reason?: string;
  headingAs?: "h2" | "h3";
}

export function SoftwareCard({ item, fromSearch = "", reason, headingAs = "h2" }: SoftwareCardProps) {
  const { t } = useTranslation();
  const { locale, localizePath } = useLocale();
  const displayName = item.displayName?.trim() || item.name;
  const platforms = parsePlatforms(item.platform);
  const licenseLabel = cleanLicense(item.license, locale);
  const pushedLabel = formatRelativeTime(item.pushedAt, locale);
  const interfaceType = detectSoftwareInterface(item);
  const { isSelected, toggleItem } = useCompare();
  const inCompare = isSelected(item.slug);
  const pack = useInstallPack();
  const inPack = pack.has(item.slug);
  const Heading = headingAs;

  const handleMouseMove = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--card-x", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--card-y", `${event.clientY - rect.top}px`);
  };

  const handleToggleCompare = () => {
    toggleItem({
      slug: item.slug,
      name: displayName,
      category: item.category,
      repositoryUrl: item.repositoryUrl,
      avatarUrl: item.avatarUrl,
      avatarProxyUrl: item.avatarProxyUrl,
    });
  };

  return (
    <article
      onMouseMove={handleMouseMove}
      className="spotlight-card group rounded-2xl p-5 flex flex-col justify-between gap-4 text-left h-full"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <ProjectAvatar
            key={item.repositoryUrl}
            repositoryUrl={item.repositoryUrl}
            avatarUrl={item.avatarUrl}
            avatarProxyUrl={item.avatarProxyUrl}
            name={displayName}
            className="shrink-0 w-11 h-11 p-1.5"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <Heading className="m-0 text-[17px] font-bold tracking-[-0.015em] text-ink truncate group-hover:text-signal-hover transition-colors">
                <Link
                  to={localizePath(`/software/${encodeURIComponent(item.slug)}`)}
                  state={{ fromSearch }}
                  className="after:absolute after:inset-0 after:rounded-2xl focus-visible:after:outline-2 focus-visible:after:outline-signal"
                >
                  {displayName}
                </Link>
              </Heading>
              <div className="relative z-10 flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => pack.toggle({ slug: item.slug, name: displayName })}
                  aria-pressed={inPack}
                  aria-label={
                    inPack
                      ? locale === "zh"
                        ? `从装机清单移除 ${displayName}`
                        : `Remove ${displayName} from install pack`
                      : locale === "zh"
                        ? `加入装机清单 ${displayName}`
                        : `Add ${displayName} to install pack`
                  }
                  data-active={inPack}
                  title={
                    inPack
                      ? locale === "zh"
                        ? "已加入装机清单"
                        : "In install pack"
                      : locale === "zh"
                        ? "加入一键装机清单"
                        : "Add to install pack"
                  }
                  className={`shrink-0 border transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] motion-reduce:active:scale-100 touch-manipulation inline-flex items-center justify-center gap-1 min-h-8 min-w-9 px-2 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                    inPack
                      ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                      : "border-transparent bg-transparent text-ink-muted/75 hover:border-ink-faint hover:bg-surface-focus hover:text-ink group-hover:border-ink-faint/80"
                  }`}
                >
                  {inPack ? <Check size={12} aria-hidden="true" /> : <Package size={12} aria-hidden="true" />}
                  <span className="hidden sm:inline">
                    {inPack
                      ? locale === "zh"
                        ? "已加清单"
                        : "Packed"
                      : locale === "zh"
                        ? "装机"
                        : "Pack"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleToggleCompare}
                  aria-pressed={inCompare}
                  aria-label={inCompare ? t("card.removeCompareAria", { name: displayName }) : t("card.addCompareAria", { name: displayName })}
                  data-active={inCompare}
                  title={inCompare ? t("card.removeCompareTitle") : t("card.addCompareTitle")}
                  className={`shrink-0 border transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] motion-reduce:active:scale-100 touch-manipulation inline-flex items-center justify-center gap-1 min-h-8 min-w-11 px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                    inCompare
                      ? "border-signal/55 bg-signal-bg text-signal-hover"
                      : "border-transparent bg-transparent text-ink-muted/75 hover:border-ink-faint hover:bg-surface-focus hover:text-ink group-hover:border-ink-faint/80"
                  }`}
                >
                  {inCompare ? <Check size={12} aria-hidden="true" /> : <Scale size={12} aria-hidden="true" />}
                  <span className="hidden sm:inline">
                    {inCompare ? t("card.addedCompare") : t("card.compare")}
                  </span>
                </button>
              </div>
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 font-mono text-xs text-ink-muted">
              {interfaceType && <InterfaceBadge type={interfaceType} />}
              <span className="font-sans text-ink-muted">{getCategoryLabel(item.category, locale)}</span>
              {platforms.length > 0 && (
                <>
                  <span className="text-ink-faint" aria-hidden="true">·</span>
                  <span>{platforms.map((p) => p.short).join(" / ")}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <p className="m-0 text-[13.5px] leading-[1.65] text-ink-muted line-clamp-2 min-h-[2.95rem]">
          {item.summary}
        </p>
        {reason && (
          <p className="m-0 border-t border-ink-faint pt-2 text-xs leading-relaxed text-ink-muted">
            <span className="font-semibold text-ink">{t("card.whyPick")}</span>{" "}
            {reason}
          </p>
        )}
      </div>

      {/* OpenAlternative-inspired scannable leader-line metadata rows */}
      <dl className="m-0 pt-2 flex flex-col gap-1.5 text-xs">
        <div className="flex items-center">
          <dt className="text-ink-muted shrink-0">Stars</dt>
          <span className="leader-line" aria-hidden="true" />
          <dd className="m-0 inline-flex items-center gap-1 font-mono tabular-nums font-semibold text-ink shrink-0">
            <Star size={12} className="text-star fill-star" aria-hidden="true" />
            <span>{formatStarCount(item.stars)}</span>
          </dd>
        </div>

        <div className="flex items-center">
          <dt className="text-ink-muted shrink-0">
            {pushedLabel ? t("card.updated") : t("card.version")}
          </dt>
          <span className="leader-line" aria-hidden="true" />
          <dd className="m-0 font-mono tabular-nums text-ink-muted shrink-0 truncate max-w-[55%]" suppressHydrationWarning>
            {pushedLabel || item.version}
          </dd>
        </div>

        <div className="flex items-center">
          <dt className="text-ink-muted shrink-0">{t("card.license")}</dt>
          <span className="leader-line" aria-hidden="true" />
          <dd className="m-0 inline-flex max-w-[65%] items-center gap-1.5 font-mono text-ink-muted">
            <span className="truncate">{licenseLabel}</span>
          </dd>
        </div>
      </dl>
    </article>
  );
}
