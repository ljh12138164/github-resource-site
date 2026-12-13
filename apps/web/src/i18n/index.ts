import i18next, { type i18n } from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import { initReactI18next } from "react-i18next";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  resolveLocale,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openpick/shared/i18n";
import { de } from "./de.ts";
import { en } from "./en.ts";
import { es } from "./es.ts";
import { ja } from "./ja.ts";
import { ko } from "./ko.ts";
import { zh } from "./zh.ts";

export const resources = {
  en: { translation: en },
  zh: { translation: zh },
  ja: { translation: ja },
  ko: { translation: ko },
  es: { translation: es },
  de: { translation: de },
} as const;

const COMMON_INIT_OPTIONS = {
  resources,
  supportedLngs: [...SUPPORTED_LOCALES],
  fallbackLng: DEFAULT_LOCALE,
  load: "languageOnly" as const,
  cleanCode: true,
  nonExplicitSupportedLngs: false,
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
};

export function createSsrI18n(locale: SupportedLocale): i18n {
  const instance = i18next.createInstance();
  instance.use(initReactI18next);
  void instance.init({
    ...COMMON_INIT_OPTIONS,
    lng: locale,
    initAsync: false,
  });
  return instance;
}

let clientInstance: i18n | null = null;

export function getClientI18n(initialLocale: SupportedLocale): i18n {
  if (clientInstance) {
    const resolved = resolveLocale(clientInstance.language);
    if (resolved !== initialLocale) {
      void clientInstance.changeLanguage(initialLocale);
    }
    return clientInstance;
  }

  const instance = i18next.createInstance();
  instance.use(LanguageDetector).use(initReactI18next);
  void instance.init({
    ...COMMON_INIT_OPTIONS,
    lng: initialLocale,
    initAsync: false,
    detection: {
      order: ["path", "cookie", "localStorage", "navigator", "htmlTag"],
      lookupFromPathIndex: 0,
      lookupCookie: LOCALE_STORAGE_KEY,
      lookupLocalStorage: LOCALE_STORAGE_KEY,
      caches: ["localStorage", "cookie"],
      cookieOptions: { path: "/", sameSite: "lax" },
    },
  });
  clientInstance = instance;
  return instance;
}
