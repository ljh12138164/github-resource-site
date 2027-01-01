import { useTranslation } from "react-i18next";

export function RelatedResources() {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-4">
      <h2 className="m-0 text-lg font-bold text-ink">{t("resources.title")}</h2>
      <div className="grid gap-x-6 gap-y-3 text-sm text-ink-muted sm:grid-cols-2 lg:grid-cols-3">
        {(["tools", "token", "cloud", "price", "status", "news"] as const).map((site) => (
          <a
            key={site}
            href={`https://${site}.ljhboard.cn/`}
            className="underline underline-offset-4 hover:text-ink"
          >
            {t(`resources.${site}`)}
          </a>
        ))}
      </div>
    </section>
  );
}
