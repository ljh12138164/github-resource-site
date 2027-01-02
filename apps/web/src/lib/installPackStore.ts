import { useEffect, useState } from "react";

const STORAGE_KEY = "openpick-install-pack-v1";
const PACK_EVENT = "openpick:install-pack";
export const MAX_PACK_ITEMS = 30;

export interface PackItem {
  slug: string;
  name: string;
}

export function readInstallPack(): PackItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is PackItem =>
          Boolean(x) && typeof x.slug === "string" && typeof x.name === "string" && x.slug.length > 0,
      )
      .slice(0, MAX_PACK_ITEMS);
  } catch {
    return [];
  }
}

export function writeInstallPack(items: PackItem[]): void {
  if (typeof window === "undefined") return;
  const deduped: PackItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!seen.has(item.slug) && deduped.length < MAX_PACK_ITEMS) {
      seen.add(item.slug);
      deduped.push(item);
    }
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(deduped));
  } catch {}
  window.dispatchEvent(new CustomEvent<PackItem[]>(PACK_EVENT, { detail: deduped }));
}

export function toggleInstallPackItem(item: PackItem): PackItem[] {
  const current = readInstallPack();
  const exists = current.some((x) => x.slug === item.slug);
  const next = exists ? current.filter((x) => x.slug !== item.slug) : [...current, item].slice(0, MAX_PACK_ITEMS);
  writeInstallPack(next);
  return next;
}

export function useInstallPack() {
  const [items, setItems] = useState<PackItem[]>([]);

  useEffect(() => {
    setItems(readInstallPack());
    const onUpdate = (e: Event) => {
      const detail = (e as CustomEvent<PackItem[]>).detail;
      setItems(Array.isArray(detail) ? detail : readInstallPack());
    };
    window.addEventListener(PACK_EVENT, onUpdate);
    window.addEventListener("storage", onUpdate);
    return () => {
      window.removeEventListener(PACK_EVENT, onUpdate);
      window.removeEventListener("storage", onUpdate);
    };
  }, []);

  return {
    items,
    has: (slug: string) => items.some((x) => x.slug === slug),
    toggle: (item: PackItem) => toggleInstallPackItem(item),
    remove: (slug: string) => writeInstallPack(items.filter((x) => x.slug !== slug)),
    setAll: (next: PackItem[]) => writeInstallPack(next),
    clear: () => writeInstallPack([]),
  };
}
