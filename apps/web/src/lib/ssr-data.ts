import { createContext, useContext } from "react";
import type { InferResponseType } from "hono/client";
import type { SupportedLocale } from "@openpick/shared/i18n";
import type {
  AdvancedCatalogFilters,
  CatalogStats,
  CollectionDetail,
  CollectionKind,
  CollectionSummary,
  CompareSoftwareEntry,
  InstallChannel,
  Software,
  SoftwareListItem,
  SoftwarePackage,
} from "@openpick/shared/software";
import type { api } from "./api.ts";

export type CatalogSort = "default" | "stars" | "updated" | "clicks" | "trending";

type TrendingBoardPayload = InferResponseType<(typeof api.api.trending)["$get"], 200>;
type WeeklyArchivePayload = InferResponseType<(typeof api.api.weekly)["$get"], 200>;
type WeeklyIssuePayload = InferResponseType<(typeof api.api.weekly)[":weekStart"]["$get"], 200>;

export interface CuratedComparisonLink {
  slugs: string[];
  href: string;
  guide: string;
  names?: string[];
}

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
      asOf?: string;
      categories: Array<{ name: string; count: number }>;
      tags: Array<{ name: string; count: number }>;
      stats: CatalogStats;
      query: AdvancedCatalogFilters & {
        q: string;
        category: string;
        tag: string;
        platform: string;
        sort: CatalogSort;
        page: number;
      };
    }
  | {
      route: "detail";
      locale: SupportedLocale;
      item: Software;
      packages: SoftwarePackage[];
      allPackages?: SoftwarePackage[];
      installChannels?: InstallChannel[];
      collections?: Array<{ slug: string; title: string; kind: CollectionKind }>;
      curatedComparisons?: CuratedComparisonLink[];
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
      curatedComparisons?: CuratedComparisonLink[];
      constraints?: AdvancedCatalogFilters;
      diffOnly?: boolean;
      asOf?: string;
    }
  | {
      route: "trending";
      locale: SupportedLocale;
      data: TrendingBoardPayload;
    }
  | {
      route: "weekly";
      locale: SupportedLocale;
      data: WeeklyArchivePayload;
    }
  | {
      route: "weekly-detail";
      locale: SupportedLocale;
      issue: WeeklyIssuePayload;
    }
  | {
      route: "chat" | "about" | "pack";
      locale: SupportedLocale;
    }
  | {
      route: "not-found";
      locale: SupportedLocale;
      pathname: string;
      search?: string;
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
