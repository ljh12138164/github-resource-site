import { useEffect, useState } from "react";
import { ArrowLeft, Calendar, TrendingUp } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { LOCALE_CONFIGS, type SupportedLocale } from "@openpick/shared/i18n";
import { MarkdownActions } from "../components/MarkdownActions.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Card } from "../components/ui/card.tsx";
import { useLocale } from "../lib/locale.tsx";
import type { InferResponseType } from "hono/client";
import { api } from "../lib/api.ts";
import { useInitialData } from "../lib/ssr-data.ts";

type WeeklyIssueResponse = InferResponseType<(typeof api.api.weekly)[":weekStart"]["$get"], 200>;

const DETAIL_COPY: Record<
  SupportedLocale,
  {
    back: string;
    window: string;
    covered: string;
    missing: string;
    board: string;
    newAdditions: string;
    growth: string;
    daysLabel: (n: number) => string;
    notFound: string;
  }
> = {
  zh: {
    back: "返回周刊归档",
    window: "统计窗口",
    covered: "覆盖日期",
    missing: "缺失日期",
    board: "本周上榜软件",
    newAdditions: "本周新收录",
    growth: "7 日 Star 净增",
    daysLabel: (n) => `上榜 ${n} 天`,
    notFound: "该期周刊在当前语言尚未发布或已不可用。",
  },
  en: {
    back: "Back to archive",
    window: "Window",
    covered: "Covered",
    missing: "Missing",
    board: "Featured on board",
    newAdditions: "New additions",
    growth: "7-day star delta",
    daysLabel: (n) => `${n}d on board`,
    notFound: "This weekly issue is not published in this language yet.",
  },
  ja: {
    back: "アーカイブへ戻る",
    window: "集計期間",
    covered: "取得日",
    missing: "欠損日",
    board: "今週の掲載ソフト",
    newAdditions: "新規収録",
    growth: "7日間 Star 増減",
    daysLabel: (n) => `${n}日掲載`,
    notFound: "この号は現在の言語ではまだ公開されていません。",
  },
  ko: {
    back: "목록으로 돌아가기",
    window: "집계 기간",
    covered: "수집일",
    missing: "누락일",
    board: "이번 주 선정 소프트웨어",
    newAdditions: "신규 수록",
    growth: "7일 Star 증감",
    daysLabel: (n) => `${n}일 선정`,
    notFound: "이 호는 현재 언어로 아직 발행되지 않았습니다.",
  },
  es: {
    back: "Volver al archivo",
    window: "Ventana",
    covered: "Cubiertos",
    missing: "Faltantes",
    board: "Destacados",
    newAdditions: "Nuevos ingresos",
    growth: "Variación de estrellas (7d)",
    daysLabel: (n) => `${n}d en tabla`,
    notFound: "Este número aún no está publicado en este idioma.",
  },
  de: {
    back: "Zurück zum Archiv",
    window: "Zeitraum",
    covered: "Abgedeckt",
    missing: "Fehlend",
    board: "Im Trend",
    newAdditions: "Neu aufgenommen",
    growth: "7-Tage-Star-Differenz",
    daysLabel: (n) => `${n}T im Trend`,
    notFound: "Diese Ausgabe ist in dieser Sprache noch nicht veröffentlicht.",
  },
};

export default function WeeklyDetail() {
  const { weekStart = "" } = useParams();
  const { locale, localizePath } = useLocale();
  const initialData = useInitialData();
  const matched =
    initialData?.route === "weekly-detail" &&
    initialData.locale === locale &&
    initialData.issue.weekStart === weekStart
      ? initialData.issue
      : null;
  const [issue, setIssue] = useState<WeeklyIssueResponse | null>(matched);
  const [loading, setLoading] = useState(!matched);
  const copy = DETAIL_COPY[locale] ?? DETAIL_COPY.en;

  useEffect(() => {
    if (matched) {
      setIssue(matched);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    api.api.weekly[":weekStart"]
      .$get({ param: { weekStart }, query: { lang: locale } }, { init: { signal: controller.signal, cache: "no-store" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!controller.signal.aborted) setIssue(json);
      })
      .catch(() => {
        if (!controller.signal.aborted) setIssue(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [locale, weekStart, matched]);

  const localizedPath = localizePath(`/weekly/${encodeURIComponent(weekStart)}`);

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 flex flex-col gap-6">
        <nav className="flex flex-wrap items-center justify-between gap-3 text-xs text-ink-muted">
          <Link to={localizePath("/weekly")} className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{copy.back}</span>
          </Link>
          {issue && (
            <MarkdownActions
              locale={locale}
              localizedPath={localizedPath}
              aiPromptBody={`${issue.title}\n${issue.intro}\n${copy.window}: ${issue.weekStart} — ${issue.weekEnd}`}
            />
          )}
        </nav>

        {loading ? (
          <div className="surface-card rounded-2xl p-6 h-48 animate-pulse" />
        ) : !issue ? (
          <Card className="p-6 text-sm text-ink-muted">{copy.notFound}</Card>
        ) : (
          <>
            <section className="surface-card rounded-2xl p-6 flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-ink-muted">
                <span className="inline-flex items-center gap-1">
                  <Calendar size={12} aria-hidden="true" />
                  {copy.window}: {issue.weekStart} — {issue.weekEnd}
                </span>
                <Badge variant="mono">
                  {copy.covered}: {issue.coveredDays.length}/7
                </Badge>
                {issue.missingDays.length > 0 && (
                  <Badge variant="mono">
                    {copy.missing}: {issue.missingDays.join(", ")}
                  </Badge>
                )}
              </div>
              <h1 className="detail-title m-0 font-bold text-ink">{issue.title}</h1>
              <p className="m-0 text-sm text-ink-muted">{issue.intro}</p>
              {issue.publishedLocales.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-ink-faint text-xs">
                  {issue.publishedLocales.map((loc) => (
                    <Link
                      key={loc}
                      to={localizePath(`/weekly/${encodeURIComponent(issue.weekStart)}`)}
                      onClick={(e) => {
                        if (loc !== locale) {
                          e.preventDefault();
                          window.location.href = `${LOCALE_CONFIGS[loc].pathPrefix}/weekly/${encodeURIComponent(issue.weekStart)}`;
                        }
                      }}
                      className={loc === locale ? "font-semibold text-signal-hover" : "text-ink-muted hover:text-ink"}
                    >
                      {LOCALE_CONFIGS[loc].nativeLabel}
                    </Link>
                  ))}
                </div>
              )}
            </section>

            {issue.boardItems.length > 0 && (
              <section className="flex flex-col gap-3">
                <h2 className="m-0 text-base font-bold text-ink">{copy.board}</h2>
                <div className="flex flex-col gap-3">
                  {issue.boardItems.map((card) => (
                    <Card key={card.softwareId} className="p-5 flex flex-col gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link to={localizePath(`/software/${encodeURIComponent(card.slug)}`)} className="text-base font-bold text-ink hover:text-signal-hover">
                          {card.name}
                        </Link>
                        <Badge variant="mono">{copy.daysLabel(card.daysOnBoard)}</Badge>
                        {card.delta7d !== null && (
                          <Badge variant="mono" className="inline-flex items-center gap-1">
                            <TrendingUp size={11} aria-hidden="true" />
                            {card.delta7d >= 0 ? `+${card.delta7d}` : card.delta7d}
                          </Badge>
                        )}
                      </div>
                      <p className="m-0 text-sm text-ink-muted">{card.summary}</p>
                      <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-ink-muted">
                        <span>{card.platform}</span>
                        {card.pushedAt && (
                          <span>
                            · <time dateTime={card.pushedAt}>{card.pushedAt.slice(0, 10)}</time>
                          </span>
                        )}
                      </div>
                    </Card>
                  ))}
                </div>
              </section>
            )}

            {issue.newItemIds.length > 0 && (
              <section className="surface-card rounded-2xl p-5 flex flex-col gap-2">
                <h2 className="m-0 text-sm font-bold text-ink">{copy.newAdditions}</h2>
                <div className="flex flex-wrap gap-2">
                  {issue.newItemIds.map((id) => {
                    const card = issue.itemsById[id];
                    if (!card) return null;
                    return (
                      <Link key={id} to={localizePath(`/software/${encodeURIComponent(card.slug)}`)} className="channel-key rounded-lg px-2.5 py-1 text-xs font-medium">
                        {card.name}
                      </Link>
                    );
                  })}
                </div>
              </section>
            )}

            {issue.growthItemIds.length > 0 && (
              <section className="surface-card rounded-2xl p-5 flex flex-col gap-2">
                <h2 className="m-0 text-sm font-bold text-ink">{copy.growth}</h2>
                <ol className="m-0 pl-5 flex flex-col gap-1 text-xs">
                  {issue.growthItemIds.map((id) => {
                    const card = issue.itemsById[id];
                    if (!card) return null;
                    return (
                      <li key={id} className="font-mono">
                        <Link to={localizePath(`/software/${encodeURIComponent(card.slug)}`)} className="font-sans font-medium text-ink hover:text-signal-hover">
                          {card.name}
                        </Link>{" "}
                        <span className="text-ink-muted">
                          ({card.delta7d !== null && card.delta7d >= 0 ? `+${card.delta7d}` : card.delta7d})
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
