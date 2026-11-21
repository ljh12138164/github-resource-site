import type { MouseEvent } from "react";
import { Download } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import type { SoftwareListItem } from "../../shared/software.ts";
import { ProjectAvatar } from "./ProjectAvatar.tsx";
import { Badge } from "./ui/badge.tsx";
import { Card, CardFooter } from "./ui/card.tsx";

interface SoftwareCardProps {
  item: SoftwareListItem;
  fromSearch?: string;
}

export function SoftwareCard({ item, fromSearch = "" }: SoftwareCardProps) {
  const navigate = useNavigate();

  const handleCardClick = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest("a, button")) return;
    if (window.getSelection()?.toString()) return;
    navigate(`/software/${encodeURIComponent(item.slug)}`, { state: { fromSearch } });
  };

  const displayTags = (item.tags && item.tags.length > 0 ? item.tags : [item.category]).slice(0, 4);

  return (
    <Card
      className="group p-5 flex flex-col justify-between gap-4 transition-all hover:border-border-hover hover:bg-surface-focus cursor-pointer"
      onClick={handleCardClick}
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex items-start gap-3.5">
          <ProjectAvatar
            key={item.repositoryUrl}
            repositoryUrl={item.repositoryUrl}
            name={item.name}
            className="shrink-0 w-12 h-12 p-1.5"
          />
          <div className="min-w-0 flex-1 flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-lg font-bold tracking-[-0.015em] text-ink truncate">
                <Link
                  className="group-hover:text-signal-hover transition-colors"
                  to={`/software/${encodeURIComponent(item.slug)}`}
                  state={{ fromSearch }}
                >
                  {item.name}
                </Link>
              </h2>
              <Badge className="shrink-0">{item.category}</Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="mono">{item.version}</Badge>
              <Badge variant="mono">{item.license.replace(/[（(].*$/, "").trim()}</Badge>
            </div>
          </div>
        </div>

        <p className="m-0 text-sm leading-[1.65] text-ink-muted line-clamp-2 min-h-[3.2em]">
          {item.summary}
        </p>
      </div>

      <CardFooter>
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {displayTags.map((tag) => (
            <Link
              key={tag}
              to={`/?tag=${encodeURIComponent(tag)}`}
              className="inline-flex"
              title={`按标签「${tag}」筛选`}
            >
              <Badge className="hover:border-signal-hover hover:text-ink">{tag}</Badge>
            </Link>
          ))}
        </div>
        <span
          className="shrink-0 inline-flex items-center gap-1 font-mono tabular-nums text-xs text-ink-muted"
          title="本站下载入口点击次数"
        >
          <Download size={13} aria-hidden="true" />
          <span>{item.clickCount}</span>
        </span>
      </CardFooter>
    </Card>
  );
}
