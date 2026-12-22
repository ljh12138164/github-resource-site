export const SUPPORTED_LOCALES = ["en", "zh", "ja", "ko", "es", "de"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/** Default processing priority for worker multi-language backfills (`zh` & `en` first). */
export const DEFAULT_WORKER_SUMMARY_LOCALES: readonly SupportedLocale[] = [
  "zh",
  "en",
  "ja",
  "ko",
  "es",
  "de",
];

export const DEFAULT_LOCALE: SupportedLocale = "en";
export const LOCALE_COOKIE_NAME = "openpick_lang";
export const LOCALE_STORAGE_KEY = "openpick-lang";

export interface LocaleConfig {
  code: SupportedLocale;
  pathPrefix: string;
  htmlLang: string;
  hreflang: string;
  ogLocale: string;
  nativeLabel: string;
  shortLabel: string;
  isChinese: boolean;
}

export const LOCALE_CONFIGS: Record<SupportedLocale, LocaleConfig> = {
  en: {
    code: "en",
    pathPrefix: "",
    htmlLang: "en",
    hreflang: "en",
    ogLocale: "en_US",
    nativeLabel: "English",
    shortLabel: "EN",
    isChinese: false,
  },
  zh: {
    code: "zh",
    pathPrefix: "/zh",
    htmlLang: "zh-CN",
    hreflang: "zh-Hans",
    ogLocale: "zh_CN",
    nativeLabel: "简体中文",
    shortLabel: "中文",
    isChinese: true,
  },
  ja: {
    code: "ja",
    pathPrefix: "/ja",
    htmlLang: "ja",
    hreflang: "ja",
    ogLocale: "ja_JP",
    nativeLabel: "日本語",
    shortLabel: "日本語",
    isChinese: false,
  },
  ko: {
    code: "ko",
    pathPrefix: "/ko",
    htmlLang: "ko",
    hreflang: "ko",
    ogLocale: "ko_KR",
    nativeLabel: "한국어",
    shortLabel: "한국어",
    isChinese: false,
  },
  es: {
    code: "es",
    pathPrefix: "/es",
    htmlLang: "es",
    hreflang: "es",
    ogLocale: "es_ES",
    nativeLabel: "Español",
    shortLabel: "ES",
    isChinese: false,
  },
  de: {
    code: "de",
    pathPrefix: "/de",
    htmlLang: "de",
    hreflang: "de",
    ogLocale: "de_DE",
    nativeLabel: "Deutsch",
    shortLabel: "DE",
    isChinese: false,
  },
};

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** Check whether a locale uses the Chinese interface. */
export function isChineseLocale(locale: SupportedLocale): boolean {
  return LOCALE_CONFIGS[locale].isChinese;
}

/** Query string appended to global feed/OG endpoints for non-default locales (`""` for default English). */
export function getLocaleQuerySuffix(locale: SupportedLocale): string {
  return locale === DEFAULT_LOCALE ? "" : `?lang=${locale}`;
}

export function getFeedHref(
  kind: "rss" | "atom" | "llms" | "llms-full",
  locale: SupportedLocale,
): string {
  const base =
    kind === "rss"
      ? "/rss.xml"
      : kind === "atom"
        ? "/atom.xml"
        : kind === "llms"
          ? "/llms.txt"
          : "/llms-full.txt";
  return `${base}${getLocaleQuerySuffix(locale)}`;
}

/** Maps a BCP-47 / HTTP language tag to a supported locale, or null when unsupported. */
export function normalizeLocaleTag(raw: string | null | undefined): SupportedLocale | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replaceAll("_", "-");
  if (!cleaned || cleaned === "*") return null;
  const primary = cleaned.split("-")[0];
  if (primary === "jp") return "ja";
  if (primary && isSupportedLocale(primary)) return primary;
  return isSupportedLocale(cleaned) ? cleaned : null;
}

export function resolveLocale(raw: string | null | undefined): SupportedLocale {
  return normalizeLocaleTag(raw) ?? DEFAULT_LOCALE;
}

/** Parses RFC Accept-Language header respecting q-weights; returns null if none match supported locales. */
export function parseAcceptLanguage(header: string | null | undefined): SupportedLocale | null {
  if (!header || !header.trim()) return null;
  const candidates = header
    .split(",")
    .map((part, index) => {
      const segments = part.trim().split(";");
      const tag = segments[0]?.trim() ?? "";
      let q = 1;
      for (let i = 1; i < segments.length; i++) {
        const match = /^q\s*=\s*([0-9.]+)$/i.exec(segments[i]!.trim());
        if (match) {
          const parsed = Number.parseFloat(match[1]!);
          if (Number.isFinite(parsed)) q = Math.max(0, Math.min(1, parsed));
        }
      }
      return { tag, q, index };
    })
    .filter((entry) => entry.tag && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);

  for (const candidate of candidates) {
    const matched = normalizeLocaleTag(candidate.tag);
    if (matched) return matched;
  }
  return null;
}

export function parseLocaleCookie(cookieHeader: string | null | undefined): SupportedLocale | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key !== LOCALE_COOKIE_NAME) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    try {
      return normalizeLocaleTag(decodeURIComponent(rawVal));
    } catch {
      return normalizeLocaleTag(rawVal);
    }
  }
  return null;
}

export function extractLocaleFromPathname(pathname: string): {
  locale: SupportedLocale;
  hasPrefix: boolean;
  strippedPathname: string;
} {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  for (const code of SUPPORTED_LOCALES) {
    const prefix = LOCALE_CONFIGS[code].pathPrefix;
    if (!prefix) continue;
    if (normalized === prefix) {
      return { locale: code, hasPrefix: true, strippedPathname: "/" };
    }
    if (normalized.startsWith(`${prefix}/`)) {
      return { locale: code, hasPrefix: true, strippedPathname: normalized.slice(prefix.length) || "/" };
    }
  }
  return { locale: DEFAULT_LOCALE, hasPrefix: false, strippedPathname: normalized || "/" };
}

export function localizePathname(pathname: string, locale: SupportedLocale): string {
  const { strippedPathname } = extractLocaleFromPathname(pathname);
  const clean = strippedPathname.startsWith("/") ? strippedPathname : `/${strippedPathname}`;
  const prefix = LOCALE_CONFIGS[locale].pathPrefix;
  if (!prefix) return clean;
  return clean === "/" ? prefix : `${prefix}${clean}`;
}

/** Build the same-origin standalone Markdown path for a localized page path (strips query/hash). */
export function markdownHref(localizedPath: string): string {
  const withoutHash = localizedPath.split("#", 1)[0] ?? "";
  const withoutQuery = withoutHash.split("?", 1)[0] ?? "";
  const normalized = (withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`).replace(/\/+$/, "");
  if (!normalized || normalized === "/") return "/md.md";
  return normalized.startsWith("/md/") ? (normalized.endsWith(".md") ? normalized : `${normalized}.md`) : `/md${normalized}.md`;
}

export function serializeLocaleCookie(locale: SupportedLocale, isHttps: boolean): string {
  const attrs = [
    `${LOCALE_COOKIE_NAME}=${encodeURIComponent(locale)}`,
    "Path=/",
    "Max-Age=31536000",
    "SameSite=Lax",
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

const CRAWLER_UA_RE =
  /googlebot|bingbot|baiduspider|applebot|oai-searchbot|chatgpt-user|perplexitybot|perplexity-user|claude-searchbot|claude-user|claudebot|gptbot|bytespider|sogou|yisouspider|360spider|duckduckbot|yandexbot|slurp|facebookexternalhit|twitterbot|linkedinbot|slackbot|discordbot|telegrambot|whatsapp|lighthouse|chrome-lighthouse|ahrefsbot|semrushbot|mj12bot/i;

export function isSearchOrAiBotUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent) return false;
  return CRAWLER_UA_RE.test(userAgent);
}

export function buildHreflangAlternates(
  origin: string,
  strippedPathWithQuery: string,
): Array<{ hreflang: string; href: string }> {
  const qIdx = strippedPathWithQuery.indexOf("?");
  const rawPath = qIdx === -1 ? strippedPathWithQuery : strippedPathWithQuery.slice(0, qIdx);
  const search = qIdx === -1 ? "" : strippedPathWithQuery.slice(qIdx);
  const { strippedPathname } = extractLocaleFromPathname(rawPath);

  const list = SUPPORTED_LOCALES.map((code) => ({
    hreflang: LOCALE_CONFIGS[code].hreflang,
    href: `${origin}${localizePathname(strippedPathname, code)}${search}`,
  }));
  list.push({
    hreflang: "x-default",
    href: `${origin}${localizePathname(strippedPathname, DEFAULT_LOCALE)}${search}`,
  });
  return list;
}
