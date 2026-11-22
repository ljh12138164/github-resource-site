export function formatStarCount(stars?: number | null): string {
  if (!stars || stars <= 0) return "—";
  if (stars >= 1_000_000) return `${(stars / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (stars >= 10_000) return `${(stars / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  if (stars >= 1_000) return `${(stars / 1_000).toFixed(1)}k`;
  return String(stars);
}

export function formatExactNumber(value?: number | null): string {
  if (!value || value <= 0) return "0";
  return new Intl.NumberFormat("zh-CN").format(value);
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  const years = Math.floor(months / 12);
  return `${years} 年前`;
}

const CANONICAL_PLATFORMS = [
  { key: "Windows", match: /windows|win\b/i, short: "Win" },
  { key: "macOS", match: /macos|mac\b|darwin|osx/i, short: "macOS" },
  { key: "Linux", match: /linux|ubuntu|debian|appimage/i, short: "Linux" },
  { key: "Android", match: /android/i, short: "Android" },
  { key: "iOS", match: /\bios\b/i, short: "iOS" },
] as const;

export function parsePlatforms(platform: string): Array<{ key: string; short: string }> {
  if (!platform) return [];
  return CANONICAL_PLATFORMS.filter((entry) => entry.match.test(platform)).map(({ key, short }) => ({
    key,
    short,
  }));
}

export function cleanLicense(license: string): string {
  return license.replace(/[（(].*$/, "").trim() || license;
}
