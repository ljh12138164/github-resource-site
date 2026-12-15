export type DownloadChannelKind = "official";
export type DownloadPlacement = "hero" | "sticky" | "recommend" | "list" | "sidebar" | "header";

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
