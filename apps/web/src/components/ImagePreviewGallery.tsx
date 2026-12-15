import { useCallback, useEffect, useRef, type ReactNode } from "react";
import type PhotoSwipeType from "photoswipe";
import { useTranslation } from "react-i18next";

export interface ImagePreviewGalleryProps {
  children: ReactNode;
  className?: string;
}

export function ImagePreviewGallery({ children, className }: ImagePreviewGalleryProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pswpRef = useRef<PhotoSwipeType | null>(null);
  const openingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pswpRef.current?.destroy();
      pswpRef.current = null;
    };
  }, [t]);

  const handleClick = useCallback(async (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const trigger = target?.closest("button[data-image-preview]") as HTMLButtonElement | null;
    const container = containerRef.current;
    if (!trigger || !container || !container.contains(trigger)) return;
    if (openingRef.current || pswpRef.current) return;

    const triggers = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button[data-image-preview]"),
    );
    const index = triggers.indexOf(trigger);
    if (index === -1) return;

    const needsMeasure = new Set<number>();
    const dataSource = triggers.map((btn, i) => {
      const img = btn.querySelector("img");
      const src = img?.currentSrc || img?.getAttribute("src") || "";
      const attrW = Number(img?.getAttribute("width"));
      const attrH = Number(img?.getAttribute("height"));
      const hasNatural = Boolean(img && img.naturalWidth > 0 && img.naturalHeight > 0);
      const hasAttr = Number.isFinite(attrW) && attrW > 0 && Number.isFinite(attrH) && attrH > 0;
      if (!hasNatural && !hasAttr && src) {
        needsMeasure.add(i);
      }
      return {
        src,
        msrc: src || undefined,
        alt: img?.alt || "",
        width: hasNatural ? img!.naturalWidth : hasAttr ? attrW : 1200,
        height: hasNatural ? img!.naturalHeight : hasAttr ? attrH : 800,
      };
    });

    if (!dataSource[index]?.src) return;

    openingRef.current = true;
    try {
      const [{ default: PhotoSwipe }] = await Promise.all([
        import("photoswipe"),
        import("photoswipe/style.css"),
      ]);
      if (!mountedRef.current) return;

      trigger.focus({ preventScroll: true });

      const pswp = new PhotoSwipe({
        dataSource,
        index,
        wheelToZoom: true,
        closeTitle: t("gallery.closeTitle"),
        zoomTitle: t("gallery.zoomTitle"),
        arrowPrevTitle: t("gallery.arrowPrevTitle"),
        arrowNextTitle: t("gallery.arrowNextTitle"),
        errorMsg: t("gallery.errorMsg"),
      });

      pswp.on("gettingData", ({ index: slideIndex }) => {
        if (!needsMeasure.delete(slideIndex)) return;
        const item = dataSource[slideIndex];
        if (!item?.src) return;
        const probe = new Image();
        probe.onload = () => {
          if (!mountedRef.current || pswpRef.current !== pswp) return;
          if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
            if (probe.naturalWidth !== item.width || probe.naturalHeight !== item.height) {
              item.width = probe.naturalWidth;
              item.height = probe.naturalHeight;
              pswp.refreshSlideContent(slideIndex);
            }
          }
        };
        probe.src = item.src;
      });

      pswp.on("destroy", () => {
        if (pswpRef.current === pswp) {
          pswpRef.current = null;
        }
        if (mountedRef.current && trigger.isConnected) {
          trigger.focus({ preventScroll: true });
        }
      });

      pswpRef.current = pswp;
      pswp.init();
    } finally {
      openingRef.current = false;
    }
  }, [t]);

  return (
    <div ref={containerRef} onClick={(e) => void handleClick(e)} className={className}>
      {children}
    </div>
  );
}
