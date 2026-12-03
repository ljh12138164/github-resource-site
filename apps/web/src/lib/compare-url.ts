export const MAX_COMPARE_ITEMS = 3;

export function buildCompareHref(slugs: readonly string[]): string {
  const clean = Array.from(
    new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
  ).slice(0, MAX_COMPARE_ITEMS).sort();
  if (clean.length >= 2) {
    return `/compare/${clean.map((s) => encodeURIComponent(s)).join("-vs-")}`;
  }
  return "/compare";
}

export function parseComparePairParam(pair: string | undefined): string[] {
  if (!pair) return [];
  try {
    const slugs = pair.split("-vs-").map((slug) => decodeURIComponent(slug).toLowerCase());
    if (slugs.length < 2 || slugs.length > MAX_COMPARE_ITEMS ||
      new Set(slugs).size !== slugs.length ||
      slugs.some((slug) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))) return [];
    return slugs.sort();
  } catch {
    return [];
  }
}
