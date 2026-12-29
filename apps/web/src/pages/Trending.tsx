import { useEffect, useState } from "react";
import { ArrowUpRight, Calendar, Flame, Star } from "lucide-react";
import { Link } from "react-router-dom";
import type { SupportedLocale } from "@openpick/shared/i18n";
import { Badge } from "../components/ui/badge.tsx";
import { Card } from "../components/ui/card.tsx";
import { formatStarCount } from "../lib/format.ts";
import { useLocale } from "../lib/locale.tsx";
import { applyTrendingSeo } from "../lib/seo.ts";
import type { InferResponseType } from "hono/client";
import { api } from "../lib/api.ts";
import { useInitialData } from "../lib/ssr-data.ts";

type TrendingBoardResponse = InferResponseType<(typeof api.api.trending)["$get"], 200>;

const TRENDING_COPY: Record<
  SupportedLocale,
  {
    title: string;
    subtitle: string;
    siteHotLink: string;
    weeklyLink: string;
    boardDay: string;
    fetchedAt: string;
    source: string;
    empty: string;
    unavailable: string;
    details: string;
    compare: string;
  }
> = {
  zh: {
    title: "GitHub 全球日榜（已审核软件）",
    subtitle: "仅展示来自自建 RSSHub 每日榜单、通过独立软件与实用性审核且仍公开的项目。",
    siteHotLink: "查看站内近 7 日热门 →",
    weeklyLink: "查看开源软件周刊 →",
    boardDay: "榜单日期",
    fetchedAt: "抓取时间",
    source: "上游榜单源",
    empty: "今日日榜已成功抓取，暂无符合软件收录标准的条目。",
    unavailable: "暂未采集到有效的 GitHub 全球日榜记录。",
    details: "查看详情",
    compare: "进入对比",
  },
  en: {
    title: "GitHub Global Daily Board (Reviewed Software)",
    subtitle: "Only shows repositories from the daily RSSHub feed that pass standalone software review and remain published.",
    siteHotLink: "View site 7-day popular →",
    weeklyLink: "Open weekly digest →",
    boardDay: "Board date",
    fetchedAt: "Fetched at",
    source: "Feed source",
    empty: "Today's daily board was captured successfully with zero qualifying software entries.",
    unavailable: "No valid GitHub daily trending snapshot is available yet.",
    details: "Details",
    compare: "Compare",
  },
  ja: {
    title: "GitHub グローバル日次ランキング（審査済み）",
    subtitle: "RSSHub 日次フィードのうち、単体ソフトウェア審査を通過し公開中の項目のみ表示します。",
    siteHotLink: "サイト内 7日間人気を見る →",
    weeklyLink: "週報アーカイブを見る →",
    boardDay: "ランキング日",
    fetchedAt: "取得時刻",
    source: "取得元フィード",
    empty: "本日のフィードは取得済みですが、公開条件を満たす項目はありません。",
    unavailable: "有効な GitHub 日次ランキングデータはまだありません。",
    details: "詳細",
    compare: "比較",
  },
  ko: {
    title: "GitHub 글로벌 일간 보드 (검토 완료)",
    subtitle: "일간 RSSHub 피드 중 독립 소프트웨어 검토를 통과하고 공개 중인 항목만 표시합니다.",
    siteHotLink: "사이트 7일 인기 보기 →",
    weeklyLink: "주간 요약 보기 →",
    boardDay: "보드 날짜",
    fetchedAt: "수집 시각",
    source: "피드 출처",
    empty: "오늘 보드를 수집했으나 기준을 충족하는 소프트웨어 항목이 없습니다.",
    unavailable: "아직 유효한 GitHub 일간 트렌딩 기록이 없습니다.",
    details: "상세 보기",
    compare: "비교",
  },
  es: {
    title: "Tabla Diaria Global de GitHub (Revisada)",
    subtitle: "Solo muestra proyectos del feed diario RSSHub que superaron la revisión de software independiente y siguen publicados.",
    siteHotLink: "Ver populares de 7 días →",
    weeklyLink: "Ir al resumen semanal →",
    boardDay: "Fecha",
    fetchedAt: "Obtenido",
    source: "Fuente del feed",
    empty: "La tabla de hoy se obtuvo correctamente, pero ningún elemento cumple los criterios.",
    unavailable: "Aún no hay registros válidos de tendencias diarias de GitHub.",
    details: "Detalles",
    compare: "Comparar",
  },
  de: {
    title: "GitHub-Tagesboard global (Geprüfte Software)",
    subtitle: "Zeigt nur Repositories aus dem täglichen RSSHub-Feed, die die Softwareprüfung bestanden haben und veröffentlicht sind.",
    siteHotLink: "Beliebt in 7 Tagen (Seite) →",
    weeklyLink: "Zur Wochenübersicht →",
    boardDay: "Board-Datum",
    fetchedAt: "Abgerufen",
    source: "Feed-Quelle",
    empty: "Das heutige Board wurde geladen, enthält aber keine qualifizierte Software.",
    unavailable: "Noch keine gültige GitHub-Tagesliste vorhanden.",
    details: "Details",
    compare: "Vergleichen",
  },
};

export default function Trending() {
  const { locale, localizePath } = useLocale();
  const initialData = useInitialData();
  const matched = initialData?.route === "trending" && initialData.locale === locale ? initialData.data : null;
  const [data, setData] = useState<TrendingBoardResponse | null>(matched);
  const [loading, setLoading] = useState(!matched);
  const copy = TRENDING_COPY[locale] ?? TRENDING_COPY.en;

  useEffect(() => {
    applyTrendingSeo(locale);
  }, [locale]);

  useEffect(() => {
    if (matched) {
      setData(matched);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    api.api.trending
      .$get({ query: { lang: locale } }, { init: { signal: controller.signal, cache: "no-store" } })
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
  }, [locale, matched]);

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 flex flex-col gap-6">
        <section className="surface-card rounded-2xl p-6 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="detail-title m-0 font-bold text-ink inline-flex items-center gap-2">
              <Flame size={20} className="text-signal-hover" aria-hidden="true" />
              <span>{copy.title}</span>
            </h1>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <Link to={localizePath("/weekly")} className="text-signal-hover hover:underline">
                {copy.weeklyLink}
              </Link>
              <Link to={localizePath("/catalog?sort=trending")} className="text-ink-muted hover:text-ink">
                {copy.siteHotLink}
              </Link>
            </div>
          </div>
          <p className="m-0 text-sm text-ink-muted">{copy.subtitle}</p>
          {data && (
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-ink-muted">
              {data.boardDay && (
                <span className="inline-flex items-center gap-1">
                  <Calendar size={12} aria-hidden="true" />
                  {copy.boardDay}: {data.boardDay}
                </span>
              )}
              {data.fetchedAt && (
                <span>
                  {copy.fetchedAt}: <time dateTime={data.fetchedAt}>{data.fetchedAt.slice(0, 16).replace("T", " ")} UTC</time>
                </span>
              )}
              <a href={data.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-ink">
                {copy.source}
                <ArrowUpRight size={12} />
              </a>
            </div>
          )}
        </section>

        {loading ? (
          <div className="surface-card rounded-2xl p-6 h-40 animate-pulse" />
        ) : !data || data.status === "unavailable" ? (
          <Card className="p-6 text-sm text-ink-muted">{copy.unavailable}</Card>
        ) : data.items.length === 0 ? (
          <Card className="p-6 text-sm text-ink-muted">{copy.empty}</Card>
        ) : (
          <ol className="list-none p-0 m-0 flex flex-col gap-3">
            {data.items.map((item) => (
              <li key={item.slug}>
                <Card className="p-5 flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="mono">#{item.position}</Badge>
                      <Link to={localizePath(`/software/${encodeURIComponent(item.slug)}`)} className="text-base font-bold text-ink hover:text-signal-hover">
                        {item.name}
                      </Link>
                      {item.version && <Badge variant="mono">{item.version}</Badge>}
                      {item.stars > 0 && (
                        <span className="inline-flex items-center gap-1 font-mono text-xs text-ink-muted">
                          <Star size={12} className="text-star fill-star" />
                          {formatStarCount(item.stars)}
                        </span>
                      )}
                    </div>
                    <p className="m-0 text-sm text-ink-muted">{item.summary}</p>
                    <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-ink-muted">
                      <span>{item.platform}</span>
                      <span>·</span>
                      <span>{item.license}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Link to={localizePath(`/software/${encodeURIComponent(item.slug)}`)} className="keycap-secondary inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium">
                      {copy.details}
                    </Link>
                    <Link to={localizePath("/compare")} className="channel-key inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium">
                      {copy.compare}
                    </Link>
                  </div>
                </Card>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
