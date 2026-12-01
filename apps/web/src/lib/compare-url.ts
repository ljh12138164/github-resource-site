export const MAX_COMPARE_ITEMS = 3;

export function buildCompareHref(slugs: readonly string[]): string {
  const clean = Array.from(
    new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
  ).slice(0, MAX_COMPARE_ITEMS);
  if (clean.length >= 2) {
    return `/compare/${clean.map((s) => encodeURIComponent(s)).join("-vs-")}`;
  }
  return "/compare";
}

export function parseComparePairParam(pair: string | undefined): string[] {
  if (!pair) return [];
  return Array.from(
    new Set(
      pair
        .split("-vs-")
        .map((s) => decodeURIComponent(s).trim().toLowerCase())
        .filter((s) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)),
    ),
  ).slice(0, MAX_COMPARE_ITEMS);
}
