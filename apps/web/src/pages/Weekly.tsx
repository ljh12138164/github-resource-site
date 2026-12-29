import { useEffect, useState } from "react";
import { Calendar, Rss } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import type { SupportedLocale } from "@openpick/shared/i18n";
import { Card } from "../components/ui/card.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { useLocale } from "../lib/locale.tsx";
import { applyWeeklyArchiveSeo } from "../lib/seo.ts";
import type { InferResponseType } from "hono/client";
import { api } from "../lib/api.ts";
import { useInitialData } from "../lib/ssr-data.ts";

type WeeklyArchiveResponse = InferResponseType<(typeof api.api.weekly)["$get"], 200>;

const WEEKLY_COPY: Record<
  SupportedLocale,
  {
    title: string;
    subtitle: string;
    empty: string;
    covered: (days: number) => string;
    items: (count: number) => string;
    trendingLink: string;
    prev: string;
    next: string;
  }
> = {
  zh: {
    title: "开源软件周刊",
    subtitle: "每周汇总上一自然周 GitHub 全球日榜中通过审核且仍公开的软件与新收录。",
    empty: "首期周刊正在积累数据，可通过 RSS / Atom 提前订阅。",
    covered: (d) => `覆盖 ${d}/7 天`,
    items: (n) => `${n} 款软件`,
    trendingLink: "查看今日 GitHub 全球日榜 →",
    prev: "上一页",
    next: "下一页",
  },
  en: {
    title: "Weekly Open-Source Digest",
    subtitle: "Weekly roundup of reviewed, publicly available software from the previous week's GitHub daily boards and new additions.",
    empty: "The first weekly issue is still collecting data. Subscribe via RSS or Atom to be notified.",
    covered: (d) => `${d}/7 days covered`,
    items: (n) => `${n} apps`,
    trendingLink: "View GitHub daily board →",
    prev: "Previous",
    next: "Next",
  },
  ja: {
    title: "オープンソースソフトウェア週報",
    subtitle: "前週の GitHub 日次ランキングから審査済み・公開中のソフトと新規収録をまとめています。",
    empty: "初号はデータ収集中です。RSS / Atom で購読できます。",
    covered: (d) => `${d}/7 日取得`,
    items: (n) => `${n} 件`,
    trendingLink: "本日の GitHub 日次ボード →",
    prev: "前へ",
    next: "次へ",
  },
  ko: {
    title: "오픈소스 소프트웨어 주간 요약",
    subtitle: "지난주 GitHub 일간 보드에서 검토를 통과해 공개 중인 소프트웨어와 신규 등록을 정리합니다.",
    empty: "첫 호 데이터를 수집 중입니다. RSS / Atom으로 미리 구독할 수 있습니다.",
    covered: (d) => `${d}/7일 수집`,
    items: (n) => `${n}개`,
    trendingLink: "GitHub 일간 보드 보기 →",
    prev: "이전",
    next: "다음",
  },
  es: {
    title: "Resumen Semanal Open Source",
    subtitle: "Recopilación semanal de software revisado y publicado procedente de las tendencias diarias de GitHub.",
    empty: "El primer número está recopilando datos. Suscríbete por RSS o Atom.",
    covered: (d) => `${d}/7 días cubiertos`,
    items: (n) => `${n} apps`,
    trendingLink: "Ver tabla diaria de GitHub →",
    prev: "Anterior",
    next: "Siguiente",
  },
  de: {
    title: "Open-Source-Wochenübersicht",
    subtitle: "Wöchentliche Zusammenfassung geprüfter, veröffentlichter Software aus den GitHub-Tagesboards der Vorwoche.",
    empty: "Die erste Ausgabe sammelt noch Daten. Abonniere den RSS- oder Atom-Feed.",
    covered: (d) => `${d}/7 Tage abgedeckt`,
    items: (n) => `${n} Apps`,
    trendingLink: "Zum GitHub-Tagesboard →",
    prev: "Zurück",
    next: "Weiter",
  },
};

export default function Weekly() {
  const { locale, localizePath } = useLocale();
  const [searchParams] = useSearchParams();
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const initialData = useInitialData();
  const matched =
    initialData?.route === "weekly" && initialData.locale === locale && initialData.data.page === page
      ? initialData.data
      : null;
  const [data, setData] = useState<WeeklyArchiveResponse | null>(matched);
  const [loading, setLoading] = useState(!matched);
  const copy = WEEKLY_COPY[locale] ?? WEEKLY_COPY.en;
  const langSuffix = locale === "en" ? "" : `?lang=${locale}`;

  useEffect(() => {
    applyWeeklyArchiveSeo(data?.items ?? [], locale, data?.page ?? page);
  }, [data, locale, page]);

  useEffect(() => {
    if (matched) {
      setData(matched);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    api.api.weekly
      .$get({ query: { page: String(page), lang: locale } }, { init: { signal: controller.signal, cache: "no-store" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!controller.signal.aborted && json) setData(json);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [locale, page, matched]);

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 flex flex-col gap-6">
        <section className="surface-card rounded-2xl p-6 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="detail-title m-0 font-bold text-ink">{copy.title}</h1>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <a href={`/weekly/rss.xml${langSuffix}`} className="inline-flex items-center gap-1 text-signal-hover hover:underline">
                <Rss size={12} aria-hidden="true" /> RSS
              </a>
              <a href={`/weekly/atom.xml${langSuffix}`} className="text-ink-muted hover:text-ink">
                Atom
              </a>
              <Link to={localizePath("/trending")} className="text-ink-muted hover:text-ink">
                {copy.trendingLink}
              </Link>
            </div>
          </div>
          <p className="m-0 text-sm text-ink-muted">{copy.subtitle}</p>
        </section>

        {loading ? (
          <div className="surface-card rounded-2xl p-6 h-36 animate-pulse" />
        ) : !data || data.items.length === 0 ? (
          <Card className="p-6 text-sm text-ink-muted">{copy.empty}</Card>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.items.map((issue) => (
                <Link key={issue.weekStart} to={localizePath(`/weekly/${encodeURIComponent(issue.weekStart)}`)} className="block group">
                  <Card className="p-5 h-full flex flex-col gap-2 hover:border-border-hover transition-colors">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-ink-muted">
                      <span className="inline-flex items-center gap-1">
                        <Calendar size={12} aria-hidden="true" />
                        {issue.weekStart} — {issue.weekEnd}
                      </span>
                      <Badge variant="mono">{copy.covered(issue.coveredCount)}</Badge>
                    </div>
                    <h2 className="m-0 text-base font-bold text-ink group-hover:text-signal-hover transition-colors">
                      {issue.title}
                    </h2>
                    <p className="m-0 text-sm text-ink-muted">{issue.intro}</p>
                    <div className="mt-auto pt-2 text-xs font-mono text-ink-muted">
                      {copy.items(issue.visibleCount)}
                    </div>
                  </Card>
                </Link>
              ))}
            </div>
            {data.totalPages > 1 && (
              <div className="flex items-center justify-center gap-3 text-xs">
                {data.page > 1 && (
                  <Link to={localizePath(data.page === 2 ? "/weekly" : `/weekly?page=${data.page - 1}`)} className="keycap-secondary px-3 py-1.5 rounded-lg">
                    {copy.prev}
                  </Link>
                )}
                <span className="font-mono text-ink-muted">
                  {data.page} / {data.totalPages}
                </span>
                {data.page < data.totalPages && (
                  <Link to={localizePath(`/weekly?page=${data.page + 1}`)} className="keycap-secondary px-3 py-1.5 rounded-lg">
                    {copy.next}
                  </Link>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
