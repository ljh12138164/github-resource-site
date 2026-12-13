import { isChineseLocale, type SupportedLocale } from "@openpick/shared/i18n";
import type { MirrorProvider, MirrorVersions } from "@openpick/shared/software";

export type MirrorChannelKind = MirrorProvider;
export type DownloadChannelKind = MirrorChannelKind | "official";
export type DownloadPlacement = "hero" | "sticky" | "recommend" | "list" | "sidebar" | "header";

export interface MirrorSource {
  xunleiUrl?: string;
  baiduUrl?: string;
}

export interface AvailableMirror {
  kind: MirrorChannelKind;
  label: string;
  shortLabel: string;
  url: string;
}

/** 固定网盘主推优先级：迅雷网盘 > 百度网盘 */
export const MIRROR_PRIORITY: ReadonlyArray<{
  kind: MirrorChannelKind;
  field: keyof MirrorSource;
  label: string;
  shortLabel: string;
}> = [
  { kind: "xunlei", field: "xunleiUrl", label: "迅雷网盘", shortLabel: "迅雷" },
  { kind: "baidu", field: "baiduUrl", label: "百度网盘", shortLabel: "百度" },
];

export function getAvailableMirrors(
  source: MirrorSource | null | undefined,
  locale: SupportedLocale = "zh",
): AvailableMirror[] {
  if (!source || !isChineseLocale(locale)) return [];
  const result: AvailableMirror[] = [];
  for (const entry of MIRROR_PRIORITY) {
    const url = source[entry.field]?.trim();
    if (url) {
      result.push({
        kind: entry.kind,
        label: entry.label,
        shortLabel: entry.shortLabel,
        url,
      });
    }
  }
  return result;
}

export function getCurrentMirrors(
  source: (MirrorSource & { version: string; mirrorVersions?: MirrorVersions }) | null,
  locale: SupportedLocale = "zh",
) {
  return getAvailableMirrors(source, locale).filter(({ kind }) =>
    !source?.mirrorVersions?.[kind] || source.mirrorVersions[kind] === source.version);
}

export function buildDownloadHref(slug: string, kind: DownloadChannelKind, packageId?: number): string {
  const base = `/api/software/${encodeURIComponent(slug)}/download/${kind}`;
  return packageId ? `${base}?packageId=${packageId}` : base;
}

export function umamiDownloadProps(
  slug: string,
  channel: DownloadChannelKind,
  placement: DownloadPlacement,
): Record<string, string> {
  return {
    "data-umami-event": "download",
    "data-umami-event-channel": channel,
    "data-umami-event-slug": slug,
    "data-umami-event-placement": placement,
  };
}
