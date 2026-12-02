import { createContext, useContext } from "react";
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
export type CatalogMirror = "" | "any" | "pan123" | "baidu" | "xunlei";

export type InitialPageData =
  | {
      route: "home";
      items: SoftwareListItem[];
      categories: Array<{ name: string; count: number }>;
      collections: CollectionSummary[];
      stats: CatalogStats;
    }
  | {
      route: "catalog";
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
      collections: CollectionSummary[];
    }
  | {
      route: "collection-detail";
      collection: CollectionDetail;
      otherCollections: CollectionSummary[];
    }
  | {
      route: "compare";
      slugs: string[];
      entries: CompareSoftwareEntry[];
      suggestions: SoftwareListItem[];
    }
  | {
      route: "chat";
    }
  | {
      route: "not-found";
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
