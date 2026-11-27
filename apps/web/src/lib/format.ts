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

/**
 * 自建 R2 图床（*.ljhboard.cn）与同源路径需要携带站点 Referer 以通过 Cloudflare WAF 反盗链校验；
 * 外部第三方图源继续保持 no-referrer，避免泄露来源路径或触发第三方防盗链。
 */
export function imageReferrerPolicy(
  src: string | null | undefined,
): "strict-origin-when-cross-origin" | "no-referrer" {
  if (!src) return "no-referrer";
  if (src.startsWith("/")) return "strict-origin-when-cross-origin";
  try {
    const { hostname } = new URL(src);
    if (hostname === "ljhboard.cn" || hostname.endsWith(".ljhboard.cn")) {
      return "strict-origin-when-cross-origin";
    }
  } catch {
    // ignore malformed URL
  }
  return "no-referrer";
}
