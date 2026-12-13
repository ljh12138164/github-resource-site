import { createContext, useContext } from "react";
import type { SupportedLocale } from "@openpick/shared/i18n";
import type {
  CatalogStats,
  CollectionDetail,
  CollectionSummary,
  CompareSoftwareEntry,
  Software,
  SoftwareListItem,
  SoftwarePackage,
} from "@openpick/shared/software";

export type CatalogSort = "default" | "stars" | "updated" | "clicks" | "trending";
export type CatalogMirror = "" | "any" | "baidu" | "xunlei";

export type InitialPageData =
  | {
      route: "home";
      locale: SupportedLocale;
      items: SoftwareListItem[];
      categories: Array<{ name: string; count: number }>;
      collections: CollectionSummary[];
      stats: CatalogStats;
    }
  | {
      route: "catalog";
      locale: SupportedLocale;
      categorySlug?: string;
      items: SoftwareListItem[];
      total: number;
      page: number;
      pageSize: number;
      totalPages: number;
      categories: Array<{ name: string; count: number }>;
      tags: Array<{ name: string; count: number }>;
      stats: CatalogStats;
      query: { q: string; category: string; tag: string; platform: string; mirror: CatalogMirror; sort: CatalogSort; page: number };
    }
  | {
      route: "detail";
      locale: SupportedLocale;
      item: Software;
      packages: SoftwarePackage[];
      related: SoftwareListItem[];
      aiSummaryHtml: string;
      readmeHtml: string;
      releaseNotesSummaryHtml: string;
      releaseNotesHtml: string;
    }
  | {
      route: "collections";
      locale: SupportedLocale;
      collections: CollectionSummary[];
    }
  | {
      route: "collection-detail";
      locale: SupportedLocale;
      collection: CollectionDetail;
      otherCollections: CollectionSummary[];
    }
  | {
      route: "compare";
      locale: SupportedLocale;
      slugs: string[];
      entries: CompareSoftwareEntry[];
      suggestions: SoftwareListItem[];
    }
  | {
      route: "chat" | "about";
      locale: SupportedLocale;
    }
  | {
      route: "not-found";
      locale: SupportedLocale;
      pathname: string;
    };

const InitialDataContext = createContext<InitialPageData | null>(null);

export const InitialDataProvider = InitialDataContext.Provider;

export function useInitialData(): InitialPageData | null {
  return useContext(InitialDataContext);
}

/** Reads and removes the SSR-embedded initial data script once on client boot. */
export function readClientInitialData(): InitialPageData | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("__INITIAL_DATA__");
  if (!el?.textContent) return null;
  try {
    const parsed = JSON.parse(el.textContent) as InitialPageData;
    el.remove();
    return parsed;
  } catch {
    return null;
  }
}
