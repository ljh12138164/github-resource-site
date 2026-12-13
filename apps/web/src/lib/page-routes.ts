import type { ComponentType } from "react";
import { extractLocaleFromPathname } from "@openpick/shared/i18n";
import type { InitialPageData } from "./ssr-data.ts";

// The order also sets the priority for background loading from the homepage.
export const deferredPages = [
  { route: "catalog", path: "/catalog", load: () => import("../pages/Catalog.tsx") },
  { route: "detail", path: "/software/:slug", load: () => import("../pages/Detail.tsx") },
  { route: "chat", path: "/chat", load: () => import("../pages/Chat.tsx") },
  { route: "collections", path: "/collections", load: () => import("../pages/Collections.tsx") },
  { route: "collection-detail", path: "/collections/:slug", load: () => import("../pages/CollectionDetail.tsx") },
  { route: "compare", path: "/compare/:pair?", load: () => import("../pages/Compare.tsx") },
  { route: "about", path: "/about", load: () => import("../pages/SitePolicy.tsx") },
] as const;

export type LoadedPage = {
  route: (typeof deferredPages)[number]["route"];
  Component: ComponentType;
};

export function inferRouteFromPathname(pathname: string): InitialPageData["route"] {
  const { strippedPathname } = extractLocaleFromPathname(pathname);
  if (strippedPathname === "/") return "home";
  if (strippedPathname === "/catalog" || strippedPathname.startsWith("/category/")) return "catalog";
  if (strippedPathname.startsWith("/software/")) return "detail";
  if (strippedPathname === "/collections") return "collections";
  if (strippedPathname.startsWith("/collections/")) return "collection-detail";
  if (strippedPathname === "/compare" || strippedPathname.startsWith("/compare/")) return "compare";
  if (strippedPathname === "/chat") return "chat";
  if (strippedPathname === "/about") return "about";
  return "not-found";
}

export async function loadInitialPage(route: InitialPageData["route"] | undefined): Promise<LoadedPage | undefined> {
  const page = deferredPages.find((entry) => entry.route === route);
  if (!page) return undefined;
  return { route: page.route, Component: (await page.load()).default };
}

export function warmDeferredPages(): () => void {
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  if (connection?.saveData || connection?.effectiveType?.endsWith("2g")) return () => {};

  let stopped = false;
  let index = 0;
  let cancelScheduledLoad: (() => void) | undefined;
  const scheduleNext = () => {
    const page = deferredPages[index++];
    if (stopped || !page) return;

    const load = async () => {
      try {
        await page.load();
      } catch {
        // Navigation still attempts to load the route if warming it failed.
      }
      scheduleNext();
    };

    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(load);
      cancelScheduledLoad = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(load, 500);
      cancelScheduledLoad = () => window.clearTimeout(id);
    }
  };

  if (document.readyState === "complete") scheduleNext();
  else window.addEventListener("load", scheduleNext, { once: true });

  return () => {
    stopped = true;
    window.removeEventListener("load", scheduleNext);
    cancelScheduledLoad?.();
  };
}
