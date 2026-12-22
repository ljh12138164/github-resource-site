import { useEffect, useRef, useState } from "react";

let suspenseCount = 0;
const suspenseListeners = new Set<() => void>();

function notifySuspense() {
  for (const listener of suspenseListeners) listener();
}

export function RouteProgressFallback({ label }: { label: string }) {
  useEffect(() => {
    suspenseCount += 1;
    notifySuspense();
    return () => {
      suspenseCount = Math.max(0, suspenseCount - 1);
      notifySuspense();
    };
  }, []);

  return (
    <p className="w-full max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 text-sm text-ink-muted" role="status">
      {label}
    </p>
  );
}

function isNavigableLink(event: MouseEvent): boolean {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return false;
  }
  const anchor = (event.target as Element | null)?.closest("a[href]") as HTMLAnchorElement | null;
  if (!anchor) return false;
  if (anchor.hasAttribute("download")) return false;
  const target = anchor.getAttribute("target");
  if (target && target !== "_self") return false;
  let url: URL;
  try {
    url = new URL(anchor.href, window.location.href);
  } catch {
    return false;
  }
  if (url.origin !== window.location.origin) return false;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/feeds/") ||
    url.pathname.startsWith("/md/") ||
    url.pathname === "/mcp-guide.html"
  ) {
    return false;
  }
  if (url.pathname === window.location.pathname && url.search === window.location.search) {
    return false;
  }
  return true;
}

export function TopProgressBar({ locationKey }: { locationKey: string }) {
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);
  const firstRenderRef = useRef(true);
  const activeRef = useRef(false);
  const trickleRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const finishRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const safetyRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = () => {
    if (trickleRef.current) {
      clearInterval(trickleRef.current);
      trickleRef.current = null;
    }
    if (finishRef.current) {
      clearTimeout(finishRef.current);
      finishRef.current = null;
    }
    if (safetyRef.current) {
      clearTimeout(safetyRef.current);
      safetyRef.current = null;
    }
  };

  const reset = () => {
    clearTimers();
    activeRef.current = false;
    setVisible(false);
    setProgress(0);
  };

  const finish = () => {
    if (!activeRef.current) return;
    if (trickleRef.current) {
      clearInterval(trickleRef.current);
      trickleRef.current = null;
    }
    if (safetyRef.current) {
      clearTimeout(safetyRef.current);
      safetyRef.current = null;
    }
    setProgress(1);
    finishRef.current = setTimeout(() => {
      activeRef.current = false;
      setVisible(false);
      setProgress(0);
      finishRef.current = null;
    }, 220);
  };

  const start = () => {
    if (finishRef.current) {
      clearTimeout(finishRef.current);
      finishRef.current = null;
    }
    if (activeRef.current) return;
    activeRef.current = true;
    setVisible(true);
    setProgress(0.22);
    trickleRef.current = setInterval(() => {
      setProgress((prev) => Math.min(0.88, prev + (0.9 - prev) * 0.18));
    }, 150);
    safetyRef.current = setTimeout(reset, 12000);
  };

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (isNavigableLink(event)) start();
    };
    const onSuspenseChange = () => {
      if (suspenseCount > 0) start();
      else finish();
    };

    document.addEventListener("click", onClick);
    window.addEventListener("pageshow", reset);
    suspenseListeners.add(onSuspenseChange);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("pageshow", reset);
      suspenseListeners.delete(onSuspenseChange);
      clearTimers();
    };
  }, []);

  useEffect(() => {
    if (firstRenderRef.current) {
      firstRenderRef.current = false;
      return undefined;
    }
    start();
    if (suspenseCount === 0) {
      const doneTimer = setTimeout(finish, 80);
      return () => clearTimeout(doneTimer);
    }
    return undefined;
  }, [locationKey]);

  if (!visible) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[2px]" aria-hidden="true">
      <div
        className="h-full origin-left transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none"
        style={{
          backgroundColor: "var(--accent-signal)",
          opacity: progress >= 1 ? 0 : 1,
          transform: `scaleX(${progress})`,
        }}
      />
    </div>
  );
}
