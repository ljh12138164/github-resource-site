import type { MouseEvent } from "react";
import { AppWindow, Check, Scale, Star, Terminal, Zap } from "lucide-react";
import { Link } from "react-router-dom";
import type { SoftwareListItem } from "@openpick/shared/software";
import { useCompare } from "../lib/compare.tsx";
import {
  cleanLicense,
  detectSoftwareInterface,
  formatRelativeTime,
  formatStarCount,
  parsePlatforms,
  type SoftwareInterfaceType,
} from "../lib/format.ts";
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
  const isCli = type === "cli";
  return (
    <span
      title={isCli ? "CLI 命令行 / 终端工具" : "GUI 图形界面"}
      className={`inline-flex items-center gap-1 rounded-[5px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider uppercase leading-none shrink-0 ${
        isCli
          ? "border-signal/35 bg-signal-bg text-signal-hover"
          : "border-ink-faint bg-well text-ink-muted"
      } ${className}`}
    >
      {isCli ? <Terminal size={10} aria-hidden="true" /> : <AppWindow size={10} aria-hidden="true" />}
      <span>{verbose ? (isCli ? "CLI 命令行" : "GUI 图形界面") : isCli ? "CLI" : "GUI"}</span>
    </span>
  );
}

export function MirrorBadge() {
  return (
    <span
      title="支持国内网盘高速下载"
      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-verified/30 bg-verified-bg px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-verified-text"
    >
      <Zap aria-hidden="true" size={9} />
      镜像
    </span>
  );
}

interface SoftwareCardProps {
  item: SoftwareListItem;
  fromSearch?: string;
  reason?: string;
}

export function SoftwareCard({ item, fromSearch = "", reason }: SoftwareCardProps) {
  const platforms = parsePlatforms(item.platform);
  const licenseLabel = cleanLicense(item.license);
  const pushedLabel = formatRelativeTime(item.pushedAt);
  const interfaceType = detectSoftwareInterface(item);
  const { isSelected, toggleItem } = useCompare();
  const inCompare = isSelected(item.slug);

  const handleMouseMove = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--card-x", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--card-y", `${event.clientY - rect.top}px`);
  };

  const handleToggleCompare = () => {
    toggleItem({
      slug: item.slug,
      name: item.name,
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
            name={item.name}
            className="shrink-0 w-11 h-11 p-1.5"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-[17px] font-bold tracking-[-0.015em] text-ink truncate group-hover:text-signal-hover transition-colors">
                <Link
                  to={`/software/${encodeURIComponent(item.slug)}`}
                  state={{ fromSearch }}
                  className="after:absolute after:inset-0 after:rounded-2xl focus-visible:after:outline-2 focus-visible:after:outline-signal"
                >
                  {item.name}
                </Link>
              </h2>
              <button
                type="button"
                onClick={handleToggleCompare}
                aria-pressed={inCompare}
                aria-label={`${inCompare ? "移除对比" : "对比"} ${item.name}`}
                data-active={inCompare}
                title={inCompare ? "从对比列表移除" : "加入横向对比"}
                className={`relative z-10 shrink-0 border transition-colors inline-flex items-center justify-center gap-1 min-h-8 min-w-11 px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                  inCompare
                    ? "border-signal/55 bg-signal-bg text-signal-hover"
                    : "border-transparent bg-transparent text-ink-muted/75 hover:border-ink-faint hover:bg-surface-focus hover:text-ink group-hover:border-ink-faint/80"
                }`}
              >
                {inCompare ? <Check size={12} /> : <Scale size={12} />}
                <span className="hidden sm:inline">{inCompare ? "已选" : "对比"}</span>
              </button>
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 font-mono text-xs text-ink-muted">
              {interfaceType && <InterfaceBadge type={interfaceType} />}
              <span className="font-sans text-ink-muted">{item.category}</span>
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
            <span className="font-semibold text-ink">推荐理由</span>{" "}{reason}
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
          <dt className="text-ink-muted shrink-0">{pushedLabel ? "最近活跃" : "最新版本"}</dt>
          <span className="leader-line" aria-hidden="true" />
          <dd className="m-0 font-mono tabular-nums text-ink-muted shrink-0 truncate max-w-[55%]">
            {pushedLabel || item.version}
          </dd>
        </div>

        <div className="flex items-center">
          <dt className="text-ink-muted shrink-0">开源协议</dt>
          <span className="leader-line" aria-hidden="true" />
          <dd className="m-0 inline-flex max-w-[65%] items-center gap-1.5 font-mono text-ink-muted">
            {item.hasMirror && <MirrorBadge />}
            <span className="truncate">{licenseLabel}</span>
          </dd>
        </div>
      </dl>
    </article>
  );
}
