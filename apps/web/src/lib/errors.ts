import type { SupportedLocale } from "@openpick/shared/i18n";

const REQUEST_ERROR_TEMPLATES: Record<SupportedLocale, (status: number) => string> = {
  zh: (status) => `请求失败（${status}），请稍后重试。`,
  en: (status) => `Request failed (${status}). Please try again later.`,
  ja: (status) => `リクエストに失敗しました（${status}）。しばらくしてから再度お試しください。`,
  ko: (status) => `요청에 실패했습니다 (${status}). 잠시 후 다시 시도해 주세요.`,
  es: (status) => `La solicitud falló (${status}). Inténtalo de nuevo más tarde.`,
  de: (status) => `Anfrage fehlgeschlagen (${status}). Bitte versuche es später erneut.`,
};

export async function responseError(response: Response, locale: SupportedLocale = "en") {
  try {
    const data: unknown = await response.json();
    if (data && typeof data === "object" && "error" in data && typeof data.error === "string") return data.error;
  } catch { /* The server may be unavailable before it can return JSON. */ }
  return (REQUEST_ERROR_TEMPLATES[locale] ?? REQUEST_ERROR_TEMPLATES.en)(response.status);
}
