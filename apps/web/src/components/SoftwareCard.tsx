import type { MouseEvent } from "react";
import { Star } from "lucide-react";
import { Link } from "react-router-dom";
import type { SoftwareListItem } from "@openpick/shared/software";
import { cleanLicense, formatRelativeTime, formatStarCount, parsePlatforms } from "../lib/format.ts";
import { ProjectAvatar } from "./ProjectAvatar.tsx";

interface SoftwareCardProps {
  item: SoftwareListItem;
  fromSearch?: string;
  reason?: string;
}

export function SoftwareCard({ item, fromSearch = "", reason }: SoftwareCardProps) {
  const platforms = parsePlatforms(item.platform);
  const licenseLabel = cleanLicense(item.license);
  const pushedLabel = formatRelativeTime(item.pushedAt);

  const handleMouseMove = (event: MouseEvent<HTMLAnchorElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--card-x", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--card-y", `${event.clientY - rect.top}px`);
  };

  return (
    <Link
      to={`/software/${encodeURIComponent(item.slug)}`}
      state={{ fromSearch }}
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
                {item.name}
              </h2>
              <span className="shrink-0 text-xs text-ink-muted">{item.category}</span>
            </div>

            {platforms.length > 0 && (
              <div className="mt-1 font-mono text-xs text-ink-muted truncate">
                {platforms.map((p) => p.short).join(" / ")}
              </div>
            )}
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
          <dd className="m-0 font-mono text-ink-muted shrink-0 truncate max-w-[55%]">{licenseLabel}</dd>
        </div>
      </dl>
    </Link>
  );
}
