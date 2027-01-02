import type { ComponentType } from "react";
import type { InitialPageData } from "./ssr-data.ts";

// The order also sets the priority for background loading from the homepage.
export const deferredPages = [
  { route: "catalog", path: "/catalog", load: () => import("../pages/Catalog.tsx") },
  { route: "detail", path: "/software/:slug", load: () => import("../pages/Detail.tsx") },
  { route: "chat", path: "/chat", load: () => import("../pages/Chat.tsx") },
  { route: "collections", path: "/collections", load: () => import("../pages/Collections.tsx") },
  { route: "collection-detail", path: "/collections/:slug", load: () => import("../pages/CollectionDetail.tsx") },
  { route: "compare", path: "/compare/:pair?", load: () => import("../pages/Compare.tsx") },
  { route: "pack", path: "/pack", load: () => import("../pages/InstallPack.tsx") },
  { route: "trending", path: "/trending", load: () => import("../pages/Trending.tsx") },
  { route: "weekly", path: "/weekly", load: () => import("../pages/Weekly.tsx") },
  { route: "weekly-detail", path: "/weekly/:weekStart", load: () => import("../pages/WeeklyDetail.tsx") },
  { route: "about", path: "/about", load: () => import("../pages/SitePolicy.tsx") },
] as const;

export type LoadedPage = {
  route: (typeof deferredPages)[number]["route"];
  Component: ComponentType;
};

export async function loadInitialPage(route: InitialPageData["route"] | undefined): Promise<LoadedPage | undefined> {
  const page = deferredPages.find((entry) => entry.route === route);
  if (!page) return undefined;
  return { route: page.route, Component: (await page.load()).default };
}
