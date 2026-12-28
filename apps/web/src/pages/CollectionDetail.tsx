import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronRight, Scale } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import type { CollectionDetail as CollectionDetailType, CollectionSummary } from "@openpick/shared/software";
import { formatLicenseText, formatPlatformText, getTagLabel } from "@openpick/shared/taxonomy-i18n";
import { isChineseLocale, localizePathname } from "@openpick/shared/i18n";
import { MarkdownActions } from "../components/MarkdownActions.tsx";
import { SoftwareCard } from "../components/SoftwareCard.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card } from "../components/ui/card.tsx";
import { api } from "../lib/api.ts";
import { getCollectionGuide } from "../lib/collection-guides.ts";
import { getCollectionIntent } from "../lib/collection-intent/index.ts";
import { buildCompareHref, MAX_COMPARE_ITEMS } from "../lib/compare-url.ts";
import { detectSoftwareInterface } from "../lib/format.ts";
import { useLocale } from "../lib/locale.tsx";
import { applyCollectionDetailSeo, getSiteDefaultTitle } from "../lib/seo.ts";
import { useInitialData } from "../lib/ssr-data.ts";
import { publicGitHubRepository } from "../lib/software-provenance.ts";

export default function CollectionDetail() {
  const { slug = "" } = useParams();
  const { t } = useTranslation();
  const { locale, localizePath } = useLocale();
  const initialData = useInitialData();
  const matched =
    initialData?.route === "collection-detail" &&
    initialData.collection.slug === slug &&
    initialData.locale === locale
      ? initialData
      : null;

  const [collection, setCollection] = useState<CollectionDetailType | null>(() => matched?.collection ?? null);
  const [otherCollections, setOtherCollections] = useState<CollectionSummary[]>(
    () => matched?.otherCollections ?? [],
  );
  const [loading, setLoading] = useState(!matched);
  const [error, setError] = useState("");
  const hydratedKeyRef = useRef<string>(matched ? `${slug}:${locale}` : "");

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [slug]);

  useEffect(() => {
    const currentKey = `${slug}:${locale}`;
    if (hydratedKeyRef.current === currentKey && matched) {
      hydratedKeyRef.current = "";
      applyCollectionDetailSeo(matched.collection, locale, getCollectionIntent(matched.collection, locale));
      return () => {
        document.title = getSiteDefaultTitle(locale);
      };
    }
    hydratedKeyRef.current = "";

    let cancelled = false;
    setLoading(true);
    setError("");
    Promise.all([
      api.api.collections[":slug"]
        .$get({ param: { slug }, query: { lang: locale } })
        .then(async (res) => {
          if (!res.ok) throw new Error(t("collections.notFound"));
          return (await res.json()).collection;
        }),
      api.api.collections
        .$get({ query: { lang: locale } })
        .then(async (res) => (res.ok ? (await res.json()).items : [])),
    ])
      .then(([col, allCols]) => {
        if (cancelled) return;
        setCollection(col);
        setOtherCollections(allCols.filter((c) => c.slug !== col.slug).slice(0, 6));
        applyCollectionDetailSeo(col, locale, getCollectionIntent(col, locale));
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : t("collections.loadFailed"),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      document.title = getSiteDefaultTitle(locale);
    };
  }, [slug, matched, locale, t]);

  const featuredCompareItems = collection?.items.slice(0, MAX_COMPARE_ITEMS) ?? [];
  const description = collection?.description || collection?.subtitle;
  const guide = collection && getCollectionGuide(collection, locale);
  const intent = collection && getCollectionIntent(collection, locale);

  const interfaceCounts = useMemo(() => {
    if (!collection) return { gui: 0, cli: 0 };
    let gui = 0;
    let cli = 0;
    for (const entry of collection.items) {
      const type = detectSoftwareInterface(entry);
      if (type === "gui") gui += 1;
      if (type === "cli") cli += 1;
    }
    return { gui, cli };
  }, [collection]);

  const handleCardSpotlight = (event: MouseEvent<HTMLAnchorElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--card-x", `${event.clientX - rect.left}px`);
    event.currentTarget.style.setProperty("--card-y", `${event.clientY - rect.top}px`);
  };

  return (
    <div className="bg-paper">
      <div className="max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 flex flex-col gap-6">
        <nav
          className="flex items-center gap-1.5 text-xs text-ink-muted"
          aria-label={t("collections.breadcrumbAria")}
        >
          <Link
            to={localizePath("/collections")}
            className="inline-flex shrink-0 items-center gap-1 font-medium hover:text-ink transition-colors"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{t("collections.breadcrumbLabel")}</span>
          </Link>
          {collection?.slug === slug && (
            <>
              <ChevronRight size={13} className="shrink-0 opacity-50" aria-hidden="true" />
              <span className="min-w-0 text-ink font-medium" aria-current="page">
                {collection.title}
              </span>
            </>
          )}
        </nav>

        {loading ? (
          <div className="surface-card rounded-2xl p-6 h-[180px] animate-pulse" />
        ) : error || !collection ? (
          <Card className="p-8 flex flex-wrap items-center justify-between gap-4">
            <span className="text-sm text-ink">
              {error || t("collections.notFound")}
            </span>
            <Button asChild variant="secondary" size="sm">
              <Link to={localizePath("/collections")}>
                {t("collections.backToCollections")}
              </Link>
            </Button>
          </Card>
        ) : (
          <>
            <section className="surface-card flex flex-col gap-4 rounded-2xl p-6 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-ink-muted">
                <Badge>
                  {collection.kind === "alternative"
                    ? collection.replacesName
                      ? t("collections.replaceTargetBadge", { target: collection.replacesName })
                      : t("collections.kindAltTitle")
                    : t("collections.kindStackBadge")}
                </Badge>
                <div className="font-mono tabular-nums">
                  {t("collections.detailSummaryStats", {
                    count: collection.itemCount,
                    gui: interfaceCounts.gui,
                    cli: interfaceCounts.cli,
                  })}
                </div>
              </div>

              <div className="flex flex-col items-start justify-between gap-4 sm:flex-row">
                <div className="flex flex-col gap-2.5 min-w-0 flex-1">
                  <h1 className="m-0 text-balance text-2xl sm:text-3xl font-bold tracking-tight text-ink">
                    {intent?.heading ?? collection.title}
                  </h1>
                  {(intent || description) && (
                    <p className="m-0 max-w-[74ch] text-sm sm:text-[15px] leading-[1.75] text-ink-muted">
                      {intent?.intro ?? description}
                    </p>
                  )}
                  {intent && !guide && (
                    <p className="m-0 max-w-[74ch] text-sm leading-relaxed text-ink-muted">
                      {intent.tip}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {featuredCompareItems.length >= 2 && (
                    <Link
                      to={buildCompareHref(
                        featuredCompareItems.map((item) => item.slug),
                        locale,
                      )}
                      className="keycap-secondary inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3 text-xs font-semibold"
                    >
                      <Scale size={14} aria-hidden="true" />
                      <span>
                        {t("collections.compareTop", { count: featuredCompareItems.length })}
                      </span>
                    </Link>
                  )}
                  <MarkdownActions
                    locale={locale}
                    localizedPath={localizePathname(`/collections/${encodeURIComponent(collection.slug)}`, locale)}
                    aiPromptBody={[
                      collection.title,
                      collection.kind === "alternative" && collection.replacesName ? `Replaces: ${collection.replacesName}` : "",
                      description ?? "",
                      ...collection.items.slice(0, 5).map((entry) => `- ${entry.displayName || entry.name}: ${entry.summary}`),
                      collection.itemCount > 5 ? `(${collection.itemCount} total)` : "",
                    ].filter(Boolean).join("\n")}
                  />
                </div>
              </div>

              {collection.filterTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-ink-faint">
                  {collection.filterTags.map((tag) => (
                    <Link key={tag} to={localizePath(`/catalog?tag=${encodeURIComponent(tag)}`)}>
                      <Badge variant="mono" className="hover:border-border-hover hover:text-ink">
                        #{getTagLabel(tag, locale)}
                      </Badge>
                    </Link>
                  ))}
                </div>
              )}
            </section>

            {guide && (
              <section className="surface-card rounded-2xl p-5 sm:p-6" aria-labelledby="collection-workflow-guide">
                <h2 id="collection-workflow-guide" className="m-0 text-lg font-bold text-ink">
                  {isChineseLocale(locale) ? "按使用场景选工具" : "Choose by Workflow"}
                </h2>
                <ul className="m-0 flex list-none flex-col gap-3 p-0">
                  {guide.choices.map(({ slug: softwareSlug, audience, advice }) => {
                    const item = collection.items.find(({ slug }) => slug === softwareSlug);
                    if (!item) return null;
                    return (
                      <li key={softwareSlug} className="border-t border-ink-faint pt-3">
                        <h3 className="m-0 text-sm font-semibold text-ink">{audience}</h3>
                        <p className="my-1 text-sm leading-relaxed text-ink-muted">{advice}</p>
                        <Link
                          className="text-sm font-medium text-ink underline underline-offset-2"
                          to={localizePath(`/software/${encodeURIComponent(item.slug)}`)}
                        >
                          {isChineseLocale(locale)
                            ? `${item.displayName?.trim() || item.name} 的系统要求与下载`
                            : `Requirements & downloads for ${item.displayName?.trim() || item.name}`}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {collection.items.length >= 2 && (
              <section
                className="surface-card overflow-hidden rounded-2xl"
                aria-labelledby="collection-decision-matrix"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-faint px-5 py-3.5">
                  <h2 id="collection-decision-matrix" className="m-0 text-sm font-bold text-ink">
                    {t("collections.matrixTitle")}
                  </h2>
                  <span className="font-mono text-xs text-ink-muted">
                    {t("collections.matrixDesc", { count: Math.min(collection.items.length, 8) })}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-ink-faint text-ink-muted">
                        <th scope="col" className="px-5 py-2.5 font-semibold whitespace-nowrap">
                          {t("collections.colSoftware")}
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold">
                          {t("collections.colSummary")}
                        </th>
                        <th scope="col" className="px-4 py-2.5 font-semibold whitespace-nowrap">
                          {t("collections.colPlatforms")}
                        </th>
                        <th scope="col" className="px-5 py-2.5 font-semibold whitespace-nowrap">
                          {t("collections.colLicense")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {collection.items.slice(0, 8).map((item) => {
                        const displayName = item.displayName?.trim() || item.name;
                        const repository = publicGitHubRepository(item.repositoryUrl);
                        return (
                          <tr key={item.slug} className="border-b border-ink-faint/60 last:border-b-0">
                            <td className="px-5 py-3 font-semibold whitespace-nowrap">
                              <Link
                                to={localizePath(`/software/${encodeURIComponent(item.slug)}`)}
                                className="inline-flex min-h-6 items-center text-ink hover:text-signal-hover hover:underline underline-offset-4"
                              >
                                {displayName}
                              </Link>
                              {repository && (
                                <a
                                  href={repository}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="mt-1 flex min-h-6 w-fit items-center text-[11px] font-normal text-ink-muted underline underline-offset-2 hover:text-signal-hover"
                                >
                                  {t("detail.sourceRepo")}
                                </a>
                              )}
                            </td>
                            <td className="px-4 py-3 text-ink-muted leading-relaxed min-w-[220px]">
                              {item.summary}
                            </td>
                            <td className="px-4 py-3 font-mono text-ink-muted whitespace-nowrap">
                              {formatPlatformText(item.platform, locale)}
                            </td>
                            <td className="px-5 py-3 font-mono text-ink-muted whitespace-nowrap">
                              {formatLicenseText(item.license, locale)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {collection.items.length === 0 ? (
              <Card className="p-8 text-sm text-ink-muted">
                {t("collections.matrixEmpty")}
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {collection.items.map((item) => (
                  <SoftwareCard key={item.slug} item={item} />
                ))}
              </div>
            )}

            {otherCollections.length > 0 && (
              <section
                className="mt-6 pt-8 border-t border-ink-faint flex flex-col gap-4"
                aria-labelledby="related-collections"
              >
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <h2 id="related-collections" className="m-0 text-lg font-bold text-ink">
                    {t("collections.moreTitle")}
                  </h2>
                  <Link
                    to={localizePath("/collections")}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted hover:text-ink hover:underline underline-offset-4"
                  >
                    <span>{t("collections.allCollectionsBtn")}</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </Link>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {otherCollections.map((col) => (
                    <Link
                      key={col.slug}
                      to={localizePath(`/collections/${encodeURIComponent(col.slug)}`)}
                      onMouseMove={handleCardSpotlight}
                      className="spotlight-card group rounded-xl p-4 flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-ink-muted">
                          {col.kind === "alternative"
                            ? t("collections.kindAltBadge")
                            : t("collections.kindStackBadge")}
                        </span>
                        <span className="font-mono tabular-nums text-xs text-ink-muted shrink-0">
                          {t("common.appsCount", { count: col.itemCount })}
                        </span>
                      </div>
                      <h3 className="m-0 text-sm font-bold text-ink group-hover:text-signal-hover transition-colors line-clamp-2">
                        {col.title}
                      </h3>
                      {col.subtitle && <p className="m-0 text-xs text-ink-muted line-clamp-2">{col.subtitle}</p>}
                    </Link>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
