import type { SupportedLocale } from "@openpick/shared/i18n";
import type { CollectionDetail } from "@openpick/shared/software";
import { getCollectionGuide, hasComparableCollectionItems } from "../collection-guides.ts";
import de from "./de.ts";
import en from "./en.ts";
import es from "./es.ts";
import ja from "./ja.ts";
import ko from "./ko.ts";
import zh from "./zh.ts";

export interface CollectionIntent {
  title: string;
  heading: string;
  intro: string;
  tip: string;
}

const intents = { de, en, es, ja, ko, zh } satisfies Record<
  SupportedLocale,
  Readonly<Record<keyof typeof en, CollectionIntent>>
>;

export function getCollectionIntent(
  collection: Pick<CollectionDetail, "slug" | "items">,
  locale: SupportedLocale,
): CollectionIntent | undefined {
  if (!hasComparableCollectionItems(collection)) return;
  const copy: Readonly<Partial<Record<string, CollectionIntent>>> = intents[locale];
  if (!Object.hasOwn(copy, collection.slug)) return;
  const intent = copy[collection.slug];
  const guide = getCollectionGuide(collection, locale);
  // Retain the existing Chinese product-by-product walkthrough when its members are all published.
  return guide && intent ? { ...intent, title: guide.title, heading: guide.heading, intro: guide.intro } : intent;
}
