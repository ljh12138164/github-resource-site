import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isSearchOrAiBotUserAgent, type SupportedLocale } from "@openpick/shared/i18n";
import { hasSeenSummary, markSummarySeen } from "../lib/summary-seen.ts";

interface TextSegment {
  node: Text;
  chars: string[];
  fullText: string;
  blockEl: HTMLElement | null;
}

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function findBlockParent(node: Node, root: HTMLElement): HTMLElement | null {
  let cur: Node | null = node.parentNode;
  while (cur && cur !== root) {
    if (cur instanceof HTMLElement) {
      const tag = cur.tagName;
      if (
        tag === "P" ||
        tag === "LI" ||
        tag === "H1" ||
        tag === "H2" ||
        tag === "H3" ||
        tag === "H4" ||
        tag === "H5" ||
        tag === "BLOCKQUOTE" ||
        tag === "PRE" ||
        tag === "TR"
      ) {
        return cur;
      }
    }
    cur = cur.parentNode;
  }
  return null;
}

function collectTextSegments(root: HTMLElement): { segments: TextSegment[]; blocks: HTMLElement[]; totalChars: number } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  const blockSet = new Set<HTMLElement>();
  let totalChars = 0;

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const raw = textNode.textContent ?? "";
    if (raw.trim().length > 0) {
      const chars = Array.from(raw);
      const blockEl = findBlockParent(textNode, root);
      if (blockEl) blockSet.add(blockEl);
      segments.push({ node: textNode, chars, fullText: raw, blockEl });
      totalChars += chars.length;
    }
    current = walker.nextNode();
  }

  return { segments, blocks: Array.from(blockSet), totalChars };
}

export function StreamingSummary({
  slug,
  locale,
  html,
  enabled = true,
}: {
  slug: string;
  locale: SupportedLocale;
  html: string;
  enabled?: boolean;
}) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"idle" | "streaming" | "done">("idle");
  const [progressPct, setProgressPct] = useState(0);
  const restoreRef = useRef<(() => void) | null>(null);

  const handleSkip = useCallback(() => {
    restoreRef.current?.();
    restoreRef.current = null;
    markSummarySeen(slug, locale);
    setProgressPct(100);
    setPhase("done");
  }, [locale, slug]);

  useIsomorphicLayoutEffect(() => {
    if (typeof document !== "undefined") {
      delete document.documentElement.dataset.summaryStream;
    }
    const root = rootRef.current;
    if (!root || !enabled || !html) {
      setPhase("done");
      return;
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isBot =
      typeof navigator !== "undefined" &&
      (navigator.webdriver || isSearchOrAiBotUserAgent(navigator.userAgent));

    if (reducedMotion || isBot || hasSeenSummary(slug, locale)) {
      markSummarySeen(slug, locale);
      setPhase("done");
      return;
    }

    const { segments, blocks, totalChars } = collectTextSegments(root);
    if (segments.length === 0 || totalChars < 12) {
      markSummarySeen(slug, locale);
      setPhase("done");
      return;
    }

    // Clear text nodes and hide future blocks before first visible paint to prevent flash.
    for (const seg of segments) {
      seg.node.textContent = "";
    }
    for (const block of blocks) {
      block.classList.add("ai-stream-block-pending");
    }

    const cursorEl = document.createElement("span");
    cursorEl.className = "ai-stream-cursor";
    cursorEl.setAttribute("aria-hidden", "true");

    const restoreAll = () => {
      for (const seg of segments) {
        seg.node.textContent = seg.fullText;
      }
      for (const block of blocks) {
        block.classList.remove("ai-stream-block-pending", "ai-stream-block-active");
      }
      cursorEl.remove();
    };
    restoreRef.current = restoreAll;

    setProgressPct(0);
    setPhase("streaming");

    const durationMs = Math.min(2300, Math.max(1500, totalChars * 3.1));
    const startedAt = performance.now();
    let rafId = 0;
    let settled = false;
    let lastShownCount = -1;

    const finish = () => {
      if (settled) return;
      settled = true;
      restoreAll();
      restoreRef.current = null;
      markSummarySeen(slug, locale);
      setProgressPct(100);
      setPhase("done");
    };

    const tick = (now: number) => {
      if (settled) return;
      const elapsed = now - startedAt;
      const rawRatio = Math.min(1, elapsed / durationMs);
      // Gentle ease-out pacing so the opening feels crisp and endings settle smoothly.
      const eased = 1 - Math.pow(1 - rawRatio, 1.35);
      const targetChars = rawRatio >= 1 ? totalChars : Math.max(1, Math.floor(eased * totalChars));

      if (targetChars !== lastShownCount) {
        lastShownCount = targetChars;
        let remaining = targetChars;
        let activeSegment: TextSegment | null = null;
        const revealedBlocks = new Set<HTMLElement>();

        for (const seg of segments) {
          if (remaining <= 0) {
            if (seg.node.textContent !== "") seg.node.textContent = "";
          } else if (remaining >= seg.chars.length) {
            if (seg.node.textContent !== seg.fullText) seg.node.textContent = seg.fullText;
            if (seg.blockEl) revealedBlocks.add(seg.blockEl);
            remaining -= seg.chars.length;
            activeSegment = seg;
          } else {
            seg.node.textContent = seg.chars.slice(0, remaining).join("");
            if (seg.blockEl) revealedBlocks.add(seg.blockEl);
            remaining = 0;
            activeSegment = seg;
          }
        }

        for (const block of blocks) {
          if (revealedBlocks.has(block)) {
            if (block.classList.contains("ai-stream-block-pending")) {
              block.classList.remove("ai-stream-block-pending");
              block.classList.add("ai-stream-block-active");
            }
          }
        }

        if (activeSegment && activeSegment.node.parentNode) {
          const parent = activeSegment.node.parentNode;
          if (activeSegment.node.nextSibling !== cursorEl) {
            parent.insertBefore(cursorEl, activeSegment.node.nextSibling);
          }
        }

        setProgressPct(Math.round(rawRatio * 100));
      }

      if (rawRatio >= 1) {
        finish();
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      settled = true;
      window.cancelAnimationFrame(rafId);
      restoreAll();
      restoreRef.current = null;
    };
  }, [enabled, html, locale, slug]);

  return (
    <div className="relative">
      {phase === "streaming" ? (
        <div
          className="mb-3 rounded-[4px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
          aria-live="polite"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="led-dot" aria-hidden="true" />
              <div className="flex items-end gap-0.5" aria-hidden="true">
                <span className="rack-eq-bar" />
                <span className="rack-eq-bar" />
                <span className="rack-eq-bar" />
              </div>
              <span className="font-mono text-[11px] font-medium tracking-[0.06em] text-[var(--accent-signal)] uppercase">
                {t("detail.aiStreamingStatus")}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-[var(--text-tertiary)]">
                {progressPct}%
              </span>
            </div>
            <button
              type="button"
              onClick={handleSkip}
              className="rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-signal)] hover:text-[var(--accent-signal)] cursor-pointer"
            >
              {t("common.skip")}
            </button>
          </div>
          <div className="mt-1.5 h-[2px] w-full overflow-hidden rounded-full bg-[var(--border-faint)]">
            <div
              className="ai-stream-sweep h-full rounded-full transition-[width] duration-75"
              style={{ width: `${Math.max(4, progressPct)}%` }}
            />
          </div>
        </div>
      ) : null}

      <div
        ref={rootRef}
        data-streaming-summary="1"
        className="readme-prose text-sm leading-relaxed text-[var(--text-secondary)]"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
