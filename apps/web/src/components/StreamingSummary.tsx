import { useEffect, useLayoutEffect, useRef } from "react";
import { isSearchOrAiBotUserAgent, type SupportedLocale } from "@openpick/shared/i18n";
import { hasSeenSummary, markSummarySeen } from "../lib/summary-seen.ts";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function StreamingSummary({
  slug,
  locale,
  html,
  enabled = true,
}: {
  slug: string;
  locale: SupportedLocale;
  html: string;
  enabled?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);

  useIsomorphicLayoutEffect(() => {
    delete document.documentElement.dataset.summaryStream;
    const root = rootRef.current;
    if (!root || !enabled || !html || hasSeenSummary(slug, locale)) return;

    if (
      navigator.webdriver ||
      isSearchOrAiBotUserAgent(navigator.userAgent) ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ||
      (root.textContent?.trim().length ?? 0) < 12
    ) {
      markSummarySeen(slug, locale);
      return;
    }

    const finish = () => {
      markSummarySeen(slug, locale);
      cleanup();
    };
    const cleanup = () => {
      root.classList.remove("ai-summary-reveal");
      root.removeEventListener("animationend", finish);
      root.removeEventListener("focusin", onFocus);
    };
    const onFocus = () => {
      if (root.querySelector(":focus-visible")) finish();
    };

    root.classList.add("ai-summary-reveal");
    root.addEventListener("animationend", finish);
    root.addEventListener("focusin", onFocus);
    return cleanup;
  }, [enabled, html, locale, slug]);

  return (
    <div
      ref={rootRef}
      data-streaming-summary="1"
      className="readme-prose text-sm leading-relaxed text-[var(--text-secondary)]"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
