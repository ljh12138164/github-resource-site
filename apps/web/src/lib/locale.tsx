import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import {
  DEFAULT_LOCALE,
  extractLocaleFromPathname,
  isChineseLocale,
  LOCALE_CONFIGS,
  LOCALE_STORAGE_KEY,
  localizePathname,
  parseLocaleCookie,
  serializeLocaleCookie,
  type SupportedLocale,
} from "@openpick/shared/i18n";

export interface LocaleContextValue {
  locale: SupportedLocale;
  isZh: boolean;
  localizePath: (pathWithQueryOrHash: string, targetLocale?: SupportedLocale) => string;
  switchLocale: (targetLocale: SupportedLocale) => void;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function persistLocalePreference(locale: SupportedLocale) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
  try {
    document.cookie = serializeLocaleCookie(locale, window.location.protocol === "https:");
  } catch {
    // Ignore restricted cookie contexts.
  }
}

export function hasRecordedLocalePreference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.localStorage.getItem(LOCALE_STORAGE_KEY)) return true;
  } catch {
    // Ignore storage access errors.
  }
  return Boolean(parseLocaleCookie(document.cookie));
}

export function localizeHref(pathWithQueryOrHash: string, targetLocale: SupportedLocale): string {
  const hashIdx = pathWithQueryOrHash.indexOf("#");
  const hash = hashIdx === -1 ? "" : pathWithQueryOrHash.slice(hashIdx);
  const withoutHash = hashIdx === -1 ? pathWithQueryOrHash : pathWithQueryOrHash.slice(0, hashIdx);
  const queryIdx = withoutHash.indexOf("?");
  const query = queryIdx === -1 ? "" : withoutHash.slice(queryIdx);
  const pathname = queryIdx === -1 ? withoutHash : withoutHash.slice(0, queryIdx);
  return `${localizePathname(pathname || "/", targetLocale)}${query}${hash}`;
}

export function LocaleProvider({
  initialLocale: _initialLocale = DEFAULT_LOCALE,
  children,
}: {
  initialLocale?: SupportedLocale;
  children: ReactNode;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { i18n } = useTranslation();

  const pathInfo = extractLocaleFromPathname(location.pathname);
  const locale = pathInfo.locale;
  const isZh = isChineseLocale(locale);

  useEffect(() => {
    if (i18n.language !== locale) {
      void i18n.changeLanguage(locale);
    }
    if (typeof document !== "undefined") {
      document.documentElement.lang = LOCALE_CONFIGS[locale].htmlLang;
    }
    if (!hasRecordedLocalePreference()) {
      persistLocalePreference(locale);
    }
  }, [i18n, locale]);

  const localizePath = useCallback(
    (pathWithQueryOrHash: string, targetLocale: SupportedLocale = locale) =>
      localizeHref(pathWithQueryOrHash, targetLocale),
    [locale],
  );

  const switchLocale = useCallback(
    (targetLocale: SupportedLocale) => {
      persistLocalePreference(targetLocale);
      void i18n.changeLanguage(targetLocale);
      const nextUrl = localizeHref(`${location.pathname}${location.search}${location.hash}`, targetLocale);
      if (nextUrl !== `${location.pathname}${location.search}${location.hash}`) {
        navigate(nextUrl);
      }
    },
    [i18n, location.hash, location.pathname, location.search, navigate],
  );

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      isZh,
      localizePath,
      switchLocale,
    }),
    [locale, isZh, localizePath, switchLocale],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (ctx) return ctx;
  return {
    locale: DEFAULT_LOCALE,
    isZh: false,
    localizePath: (p, target = DEFAULT_LOCALE) => localizeHref(p, target),
    switchLocale: () => {},
  };
}
