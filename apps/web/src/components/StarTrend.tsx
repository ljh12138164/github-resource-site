import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Card } from "./ui/card.tsx";

export function getStarTrendRepositoryPath(repositoryUrl: string): string | null {
  const repo = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/?(?:[?#].*)?$/i.exec(repositoryUrl);
  return repo ? `${repo[1]}/${repo[2]!.replace(/\.git$/i, "")}` : null;
}

export function StarTrend({ repoPath }: { repoPath: string }) {
  const [theme, setTheme] = useState("light");
  const [failedImage, setFailedImage] = useState("");
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setTheme(root.dataset.theme === "dark" ? "dark" : "light");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  const chart = `https://history.starcat.ink/embed/v1/repos/${repoPath}/star-history.svg?theme=${theme}&locale=zh`;
  const unavailable = failedImage === chart;
  const href = unavailable ? `https://www.star-history.com/${repoPath}` : chart;

  return (
    <Card id="star-trend" className="min-w-0 scroll-mt-28 p-5 max-[720px]:p-4" aria-labelledby="star-trend-title" tabIndex={-1}>
      <a href={href} target="_blank" rel="noopener noreferrer" className="group block rounded-lg">
        <div className="mb-3.5 pb-3 border-b border-ink-faint flex items-center justify-between gap-3">
          <div>
            <div className="mb-1 flex items-center gap-1.5 font-mono text-[10px] tracking-[0.14em] text-ink-muted uppercase">
              <span className="h-1.5 w-1.5 rounded-full bg-star" aria-hidden="true" />
              <span>TELEMETRY // STAR HISTORY</span>
            </div>
            <h2 id="star-trend-title" className="m-0 text-base font-bold text-ink">Star 趋势</h2>
          </div>
          <span className="keycap-secondary inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs text-ink-muted group-hover:text-ink">
            {unavailable ? "查看外部趋势" : "查看大图"} <ArrowUpRight size={12} aria-hidden="true" />
          </span>
        </div>
        {unavailable ? (
          <div className="instrument-screen rounded-xl py-6 text-center">
            <p role="status" className="m-0 font-mono text-xs text-ink-muted">暂时无法加载中文趋势图</p>
          </div>
        ) : (
          <div className="instrument-screen rounded-xl p-2">
            <img
              key={chart}
              src={chart}
              alt="GitHub Star 历史趋势图（简体中文）"
              width={1200}
              height={1060}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setFailedImage(chart)}
              className="block h-auto w-full rounded-lg bg-paper"
            />
          </div>
        )}
      </a>
    </Card>
  );
}
