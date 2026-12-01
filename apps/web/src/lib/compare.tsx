import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { buildCompareHref, MAX_COMPARE_ITEMS, parseComparePairParam } from "./compare-url.ts";

export { buildCompareHref, MAX_COMPARE_ITEMS, parseComparePairParam };

export interface ComparePinnedItem {
  slug: string;
  name: string;
  category: string;
  repositoryUrl: string;
  avatarUrl?: string;
  avatarProxyUrl?: string;
}

const STORAGE_KEY = "openpick-compare-list";

interface CompareContextValue {
  items: ComparePinnedItem[];
  maxItems: number;
  isSelected: (slug: string) => boolean;
  toggleItem: (item: ComparePinnedItem) => void;
  removeItem: (slug: string) => void;
  clearAll: () => void;
  compareHref: string;
}

const CompareContext = createContext<CompareContextValue | null>(null);

export function CompareProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ComparePinnedItem[]>([]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed
          .filter(
            (x): x is ComparePinnedItem =>
              Boolean(x && typeof x.slug === "string" && typeof x.name === "string" && typeof x.repositoryUrl === "string"),
          )
          .slice(0, MAX_COMPARE_ITEMS);
        setItems(valid);
      }
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const persist = useCallback((next: ComparePinnedItem[]) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors.
    }
  }, []);

  const toggleItem = useCallback(
    (entry: ComparePinnedItem) => {
      setItems((prev) => {
        const exists = prev.some((i) => i.slug === entry.slug);
        let next: ComparePinnedItem[];
        if (exists) {
          next = prev.filter((i) => i.slug !== entry.slug);
        } else if (prev.length >= MAX_COMPARE_ITEMS) {
          next = [...prev.slice(1), entry];
        } else {
          next = [...prev, entry];
        }
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const removeItem = useCallback(
    (slug: string) => {
      setItems((prev) => {
        const next = prev.filter((i) => i.slug !== slug);
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const clearAll = useCallback(() => {
    setItems([]);
    persist([]);
  }, [persist]);

  const isSelected = useCallback((slug: string) => items.some((i) => i.slug === slug), [items]);

  return (
    <CompareContext.Provider
      value={{
        items,
        maxItems: MAX_COMPARE_ITEMS,
        isSelected,
        toggleItem,
        removeItem,
        clearAll,
        compareHref: buildCompareHref(items.map((i) => i.slug)),
      }}
    >
      {children}
    </CompareContext.Provider>
  );
}

export function useCompare(): CompareContextValue {
  const ctx = useContext(CompareContext);
  if (!ctx) {
    return {
      items: [],
      maxItems: MAX_COMPARE_ITEMS,
      isSelected: () => false,
      toggleItem: () => {},
      removeItem: () => {},
      clearAll: () => {},
      compareHref: "/compare",
    };
  }
  return ctx;
}
