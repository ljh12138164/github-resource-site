import { LOCALE_CONFIGS, type SupportedLocale } from "@openpick/shared/i18n";
import { detectSoftwareInterfaceShared, type SoftwareInterfaceType } from "@openpick/shared/selection";
import { formatLicenseText } from "@openpick/shared/taxonomy-i18n";

export function formatStarCount(stars?: number | null): string {
  if (!stars || stars <= 0) return "—";
  if (stars >= 1_000_000) return `${(stars / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (stars >= 10_000) return `${(stars / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  if (stars >= 1_000) return `${(stars / 1_000).toFixed(1)}k`;
  return String(stars);
}

export function formatExactNumber(value?: number | null, locale: SupportedLocale = "zh"): string {
  if (!value || value <= 0) return "0";
  return new Intl.NumberFormat(LOCALE_CONFIGS[locale].htmlLang).format(value);
}

const RELATIVE_TIME_UNITS: Record<
  SupportedLocale,
  { min: (n: number) => string; hr: (n: number) => string; day: (n: number) => string; mo: (n: number) => string; yr: (n: number) => string }
> = {
  zh: {
    min: (n) => `${n} 分钟前`,
    hr: (n) => `${n} 小时前`,
    day: (n) => `${n} 天前`,
    mo: (n) => `${n} 个月前`,
    yr: (n) => `${n} 年前`,
  },
  en: {
    min: (n) => `${n}m ago`,
    hr: (n) => `${n}h ago`,
    day: (n) => `${n}d ago`,
    mo: (n) => `${n}mo ago`,
    yr: (n) => `${n}y ago`,
  },
  ja: {
    min: (n) => `${n}分前`,
    hr: (n) => `${n}時間前`,
    day: (n) => `${n}日前`,
    mo: (n) => `${n}ヶ月前`,
    yr: (n) => `${n}年前`,
  },
  ko: {
    min: (n) => `${n}분 전`,
    hr: (n) => `${n}시간 전`,
    day: (n) => `${n}일 전`,
    mo: (n) => `${n}개월 전`,
    yr: (n) => `${n}년 전`,
  },
  es: {
    min: (n) => `hace ${n} min`,
    hr: (n) => `hace ${n} h`,
    day: (n) => `hace ${n} d`,
    mo: (n) => `hace ${n} m`,
    yr: (n) => `hace ${n} a`,
  },
  de: {
    min: (n) => `vor ${n} Min.`,
    hr: (n) => `vor ${n} Std.`,
    day: (n) => `vor ${n} T.`,
    mo: (n) => `vor ${n} Mon.`,
    yr: (n) => `vor ${n} J.`,
  },
};

export function formatRelativeTime(iso?: string | null, locale: SupportedLocale = "zh"): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  const fmt = RELATIVE_TIME_UNITS[locale] ?? RELATIVE_TIME_UNITS.en;
  if (diffSec < 3600) return fmt.min(Math.max(1, Math.floor(diffSec / 60)));
  if (diffSec < 86400) return fmt.hr(Math.floor(diffSec / 3600));
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return fmt.day(days);
  const months = Math.floor(days / 30);
  if (months < 12) return fmt.mo(months);
  return fmt.yr(Math.floor(months / 12));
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

export function cleanLicense(license: string, locale: SupportedLocale = "zh"): string {
  return formatLicenseText(license, locale);
}

export type { SoftwareInterfaceType };

// Reuse shared evidence-first detection so Web SSR, hydration, cards, and compare agree across all locales.
export function detectSoftwareInterface(item: {
  slug?: string;
  name?: string;
  category?: string;
  tags?: readonly string[];
  summary?: string;
  uiModes?: readonly string[] | null;
  uiSource?: string | null;
}): SoftwareInterfaceType | null {
  return detectSoftwareInterfaceShared(item);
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
