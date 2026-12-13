import type { SupportedLocale } from "@openpick/shared/i18n";

export const SUMMARY_SEEN_STORAGE_KEY = "openpick:ai-summary-seen:v1";
export const SUMMARY_SEEN_MAX_ENTRIES = 500;

export function makeSummarySeenKey(slug: string, locale: SupportedLocale): string {
  return `${slug.trim().toLowerCase()}:${locale}`;
}

export function parseSeenSummaryList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string" && entry.includes(":"));
  } catch {
    return [];
  }
}

export function appendSeenSummaryKey(
  existing: readonly string[],
  key: string,
  maxEntries = SUMMARY_SEEN_MAX_ENTRIES,
): string[] {
  const deduped = existing.filter((entry) => entry !== key);
  deduped.push(key);
  if (deduped.length > maxEntries) {
    return deduped.slice(deduped.length - maxEntries);
  }
  return deduped;
}

export function hasSeenSummary(slug: string, locale: SupportedLocale): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(SUMMARY_SEEN_STORAGE_KEY);
    if (!raw) return false;
    const key = makeSummarySeenKey(slug, locale);
    return parseSeenSummaryList(raw).includes(key);
  } catch {
    return false;
  }
}

export function markSummarySeen(slug: string, locale: SupportedLocale): void {
  if (typeof window === "undefined") return;
  try {
    const key = makeSummarySeenKey(slug, locale);
    const current = parseSeenSummaryList(window.localStorage.getItem(SUMMARY_SEEN_STORAGE_KEY));
    const next = appendSeenSummaryKey(current, key, SUMMARY_SEEN_MAX_ENTRIES);
    window.localStorage.setItem(SUMMARY_SEEN_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}
