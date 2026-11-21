import { createContext, useContext } from "react";
import type { Software, SoftwareListItem, SoftwarePackage } from "../../shared/software.ts";

export type CatalogSort = "default" | "updated" | "clicks";

export type InitialPageData =
  | {
      route: "catalog";
      items: SoftwareListItem[];
      categories: Array<{ name: string; count: number }>;
      tags: Array<{ name: string; count: number }>;
      query: { q: string; category: string; tag: string; sort: CatalogSort };
    }
  | {
      route: "detail";
      item: Software;
      packages: SoftwarePackage[];
      related: SoftwareListItem[];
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
