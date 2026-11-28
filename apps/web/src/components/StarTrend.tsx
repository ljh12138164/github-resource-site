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
    <Card id="star-trend" className="min-w-0 scroll-mt-28 p-4 sm:p-5" aria-labelledby="star-trend-title" tabIndex={-1}>
      <a href={href} target="_blank" rel="noopener noreferrer" className="group block rounded-lg">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="star-trend-title" className="m-0 text-base font-bold text-ink">Star 趋势</h2>
          <span className="inline-flex items-center gap-1 text-xs text-ink-muted group-hover:text-ink">
            {unavailable ? "查看外部趋势" : "查看大图"} <ArrowUpRight size={12} aria-hidden="true" />
          </span>
        </div>
        {unavailable ? (
          <p role="status" className="m-0 py-5 text-center text-xs text-ink-muted">暂时无法加载中文趋势图</p>
        ) : (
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
        )}
      </a>
    </Card>
  );
}
