import { ArrowLeft, FileCheck2, GitBranch, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useLocale } from "../lib/locale.tsx";

export default function SitePolicy() {
  const { t } = useTranslation();
  const { localizePath } = useLocale();

  return (
    <section className="max-w-[1120px] w-full mx-auto px-6 max-[720px]:px-4 py-12 sm:py-16 flex flex-col gap-8">
      <div className="flex flex-col gap-2 pb-5 border-b border-ink-faint">
        <h1 className="detail-title m-0 font-bold text-ink">
          {t("about.title")}
        </h1>
        <p className="m-0 text-sm text-ink-muted leading-relaxed">
          {t("about.intro")}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4">
        <article className="rounded-2xl border border-ink-faint bg-paper-dim p-5 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-ink">
            <GitBranch size={16} className="text-signal shrink-0" aria-hidden="true" />
            <h2 className="m-0 text-sm font-bold text-ink">
              {t("about.curationTitle")}
            </h2>
          </div>
          <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
            {t("about.curationBody")}
          </p>
        </article>

        <article className="rounded-2xl border border-ink-faint bg-paper-dim p-5 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-ink">
            <ShieldCheck size={16} className="text-verified-text shrink-0" aria-hidden="true" />
            <h2 className="m-0 text-sm font-bold text-ink">
              {t("about.sourcesTitle")}
            </h2>
          </div>
          <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
            {t("about.sourcesBody")}
          </p>
        </article>

        <article className="rounded-2xl border border-ink-faint bg-paper-dim p-5 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-ink">
            <FileCheck2 size={16} className="text-ink shrink-0" aria-hidden="true" />
            <h2 className="m-0 text-sm font-bold text-ink">
              {t("about.freshnessTitle")}
            </h2>
          </div>
          <p className="m-0 text-xs sm:text-sm text-ink-muted leading-relaxed">
            {t("about.freshnessBody")}
          </p>
        </article>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-ink-faint text-xs text-ink-muted">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span>
            <a href="https://ljhboard.cn/about" rel="author" className="underline underline-offset-2 hover:text-ink">
              LJH
            </a>
          </span>
          <a href="https://cloud.ljhboard.cn/" className="underline underline-offset-2 hover:text-ink">CloudTape</a>
          <a href="https://price.ljhboard.cn/" className="underline underline-offset-2 hover:text-ink">PriceTape</a>
          <a href="https://github.com/ljh12138164" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">GitHub</a>
        </div>
        <Link
          to={localizePath("/catalog")}
          className="keycap-secondary inline-flex items-center gap-2 h-10 px-4 rounded-xl text-sm font-semibold text-ink"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{t("about.browseCatalog")}</span>
        </Link>
      </div>
    </section>
  );
}
