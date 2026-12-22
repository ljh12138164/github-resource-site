import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, Download, FileText, Link2, Sparkles, Table2, X } from "lucide-react";
import { markdownHref, type SupportedLocale } from "@openpick/shared/i18n";

const ACTIONS_COPY: Record<
  SupportedLocale,
  {
    trigger: string;
    copyMarkdown: string;
    copyForAi: string;
    copyMdLink: string;
    downloadMd: string;
    copyTable: string;
    copied: string;
    loading: string;
    notFound: string;
    failed: string;
    retry: string;
    fallbackTitle: string;
    fallbackHint: string;
    close: string;
    webSource: string;
    mdSource: string;
  }
> = {
  zh: {
    trigger: "Markdown / AI",
    copyMarkdown: "复制 Markdown",
    copyForAi: "复制给 AI",
    copyMdLink: "复制 Markdown 链接",
    downloadMd: "下载 .md",
    copyTable: "复制当前对比表",
    copied: "已复制到剪贴板",
    loading: "正在准备 Markdown…",
    notFound: "该内容已下架或不存在",
    failed: "获取 Markdown 失败，请重试",
    retry: "重试",
    fallbackTitle: "请手动复制",
    fallbackHint: "当前浏览器阻止了自动写入剪贴板，请复制下方文本或直接下载。",
    close: "关闭",
    webSource: "网页",
    mdSource: "资料",
  },
  en: {
    trigger: "Markdown / AI",
    copyMarkdown: "Copy Markdown",
    copyForAi: "Copy for AI",
    copyMdLink: "Copy Markdown link",
    downloadMd: "Download .md",
    copyTable: "Copy current table",
    copied: "Copied to clipboard",
    loading: "Preparing Markdown…",
    notFound: "This page is no longer available",
    failed: "Failed to fetch Markdown",
    retry: "Retry",
    fallbackTitle: "Copy manually",
    fallbackHint: "Clipboard access was blocked. Copy the text below or download the .md file.",
    close: "Close",
    webSource: "Web",
    mdSource: "Source",
  },
  ja: {
    trigger: "Markdown / AI",
    copyMarkdown: "Markdown をコピー",
    copyForAi: "AI 用にコピー",
    copyMdLink: "Markdown リンクをコピー",
    downloadMd: ".md をダウンロード",
    copyTable: "現在の比較表をコピー",
    copied: "クリップボードにコピーしました",
    loading: "Markdown を取得中…",
    notFound: "このページは公開終了または削除されました",
    failed: "Markdown の取得に失敗しました",
    retry: "再試行",
    fallbackTitle: "手動でコピー",
    fallbackHint: "クリップボードへの書き込みが制限されています。下のテキストをコピーしてください。",
    close: "閉じる",
    webSource: "Web",
    mdSource: "資料",
  },
  ko: {
    trigger: "Markdown / AI",
    copyMarkdown: "Markdown 복사",
    copyForAi: "AI용으로 복사",
    copyMdLink: "Markdown 링크 복사",
    downloadMd: ".md 다운로드",
    copyTable: "현재 비교표 복사",
    copied: "클립보드에 복사됨",
    loading: "Markdown 준비 중…",
    notFound: "해당 페이지를 찾을 수 없거나 내려갔습니다",
    failed: "Markdown을 불러오지 못했습니다",
    retry: "다시 시도",
    fallbackTitle: "직접 복사",
    fallbackHint: "클립보드 접근이 차단되었습니다. 아래 텍스트를 직접 복사하거나 다운로드하세요.",
    close: "닫기",
    webSource: "웹",
    mdSource: "자료",
  },
  es: {
    trigger: "Markdown / IA",
    copyMarkdown: "Copiar Markdown",
    copyForAi: "Copiar para IA",
    copyMdLink: "Copiar enlace Markdown",
    downloadMd: "Descargar .md",
    copyTable: "Copiar tabla actual",
    copied: "Copiado al portapapeles",
    loading: "Preparando Markdown…",
    notFound: "Este contenido ya no está disponible",
    failed: "No se pudo obtener el Markdown",
    retry: "Reintentar",
    fallbackTitle: "Copiar manualmente",
    fallbackHint: "El navegador bloqueó el portapapeles. Copia el texto de abajo o descarga el archivo .md.",
    close: "Cerrar",
    webSource: "Web",
    mdSource: "Fuente",
  },
  de: {
    trigger: "Markdown / KI",
    copyMarkdown: "Markdown kopieren",
    copyForAi: "Für KI kopieren",
    copyMdLink: "Markdown-Link kopieren",
    downloadMd: ".md herunterladen",
    copyTable: "Aktuelle Tabelle kopieren",
    copied: "In Zwischenablage kopiert",
    loading: "Markdown wird geladen…",
    notFound: "Dieser Inhalt ist nicht mehr verfügbar",
    failed: "Markdown konnte nicht geladen werden",
    retry: "Erneut versuchen",
    fallbackTitle: "Manuell kopieren",
    fallbackHint: "Zugriff auf die Zwischenablage blockiert. Bitte den Text unten kopieren oder herunterladen.",
    close: "Schließen",
    webSource: "Web",
    mdSource: "Quelle",
  },
};

export interface MarkdownActionsProps {
  locale: SupportedLocale;
  localizedPath: string;
  /** Structured localized prompt body (max 2000 Unicode chars before source URLs). */
  aiPromptBody?: string;
  /** Optional current visible comparison table markdown (2–3 items only). */
  tableMarkdown?: string;
  /** Optional extra identity suffix (e.g. normalized compare query/diff) to isolate table state. */
  identitySuffix?: string;
  disabled?: boolean;
}

import { buildAiClipboardText } from "@openpick/shared/selection";

export function MarkdownActions({
  locale,
  localizedPath,
  aiPromptBody,
  tableMarkdown,
  identitySuffix = "",
  disabled = false,
}: MarkdownActionsProps) {
  const copy = ACTIONS_COPY[locale] ?? ACTIONS_COPY.en;
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<{ kind: "idle" | "loading" | "ok" | "error"; message: string; canRetry?: boolean }>({
    kind: "idle",
    message: "",
  });
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const cacheRef = useRef<{ identity: string; text: string } | null>(null);
  const inflightRef = useRef<{ identity: string; promise: Promise<string> } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const mdRelative = markdownHref(localizedPath);
  const identity = `${locale}:${mdRelative}:${identitySuffix}`;

  const resetOnContextChange = useCallback(() => {
    seqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    inflightRef.current = null;
    cacheRef.current = null;
    setStatus({ kind: "idle", message: "" });
    setFallbackText(null);
  }, []);

  useEffect(() => {
    resetOnContextChange();
  }, [identity, resetOnContextChange]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const fetchMarkdown = useCallback(async (expectedSeq: number): Promise<string> => {
    if (cacheRef.current?.identity === identity) return cacheRef.current.text;
    if (inflightRef.current?.identity === identity) return inflightRef.current.promise;

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const origin = window.location.origin;
    const targetUrl = `${origin}${mdRelative}`;

    const promise = (async () => {
      const res = await fetch(targetUrl, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "text/markdown" },
        signal: ctrl.signal,
      });
      if (res.status === 404) {
        cacheRef.current = null;
        throw Object.assign(new Error(copy.notFound), { code: 404 });
      }
      if (res.status !== 200) {
        throw Object.assign(new Error(copy.failed), { code: res.status });
      }
      const finalUrl = new URL(res.url || targetUrl, origin);
      if (finalUrl.origin !== origin) {
        throw new Error(copy.failed);
      }
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      const cl = (res.headers.get("content-language") ?? "").trim().toLowerCase();
      const loc = (res.headers.get("content-location") ?? "").trim();
      if (!ct.startsWith("text/markdown")) {
        throw new Error(copy.failed);
      }
      if (!cl || !(cl === locale.toLowerCase() || cl.startsWith(`${locale.toLowerCase()}-`))) {
        throw new Error(copy.failed);
      }
      if (!loc) {
        throw new Error(copy.failed);
      }
      let locUrl: URL;
      try {
        locUrl = new URL(loc, origin);
      } catch {
        throw new Error(copy.failed);
      }
      if (locUrl.origin !== origin || locUrl.pathname !== mdRelative) {
        throw new Error(copy.failed);
      }
      const text = await res.text();
      if (!text.trim() || /^\s*<!doctype\s+html/i.test(text)) {
        throw new Error(copy.failed);
      }
      if (seqRef.current === expectedSeq) {
        cacheRef.current = { identity, text };
      }
      return text;
    })();

    inflightRef.current = { identity, promise };
    try {
      return await promise;
    } finally {
      if (inflightRef.current?.promise === promise) inflightRef.current = null;
    }
  }, [copy.failed, copy.notFound, identity, locale, mdRelative]);

  const writeClipboard = useCallback(async (text: string, expectedSeq: number) => {
    if (seqRef.current !== expectedSeq) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no_clipboard");
      await navigator.clipboard.writeText(text);
      if (seqRef.current === expectedSeq) {
        setStatus({ kind: "ok", message: copy.copied });
      }
    } catch {
      if (seqRef.current === expectedSeq) {
        setFallbackText(text);
        setStatus({ kind: "error", message: copy.fallbackHint });
      }
    }
  }, [copy.copied, copy.fallbackHint]);

  const triggerDownload = useCallback((text: string) => {
    const cleanPath = localizedPath.split("?", 1)[0]?.split("#", 1)[0] ?? "page";
    const lastSeg = cleanPath.split("/").filter(Boolean).pop() ?? "page";
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${lastSeg}-${locale}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [locale, localizedPath]);

  const handleCopyMarkdown = async () => {
    const seq = ++seqRef.current;
    // Prefer cached immediate write when available; otherwise fetch with ClipboardItem promise if supported.
    if (cacheRef.current?.identity === identity) {
      await writeClipboard(cacheRef.current.text, seq);
      return;
    }
    setStatus({ kind: "loading", message: copy.loading });
    let verifiedText: string | null = null;
    let pendingFetch: Promise<string> | null = null;
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        const textPromise = fetchMarkdown(seq).then((t) => {
          verifiedText = t;
          return t;
        });
        pendingFetch = textPromise;
        const item = new ClipboardItem({
          "text/plain": textPromise.then((t) => new Blob([t], { type: "text/plain" })),
        });
        await navigator.clipboard.write([item]);
        if (seqRef.current === seq) {
          setStatus({ kind: "ok", message: copy.copied });
        }
        return;
      }
      const text = await fetchMarkdown(seq);
      verifiedText = text;
      await writeClipboard(text, seq);
    } catch (error) {
      if (seqRef.current !== seq) return;
      // If clipboard.write rejected while fetch was still in flight, wait for verified text before showing fallback.
      let fetchError: { code?: number; message?: string } | null = null;
      if (!verifiedText && pendingFetch) {
        try {
          verifiedText = await pendingFetch;
        } catch (fe) {
          fetchError = fe as { code?: number; message?: string };
        }
      }
      if (seqRef.current !== seq) return;
      if (fetchError) {
        setStatus({
          kind: "error",
          message: fetchError.code === 404 ? copy.notFound : fetchError.message || copy.failed,
          canRetry: fetchError.code !== 404,
        });
        return;
      }
      const fallback = verifiedText ?? (cacheRef.current?.identity === identity ? cacheRef.current.text : null);
      if (fallback) {
        setFallbackText(fallback);
        setStatus({ kind: "error", message: copy.fallbackHint });
        return;
      }
      const errObj = error as { code?: number; message?: string };
      if (errObj.code === 404) {
        setStatus({ kind: "error", message: copy.notFound, canRetry: false });
      } else {
        setStatus({ kind: "error", message: errObj.message || copy.failed, canRetry: true });
      }
    }
  };

  const handleDownload = async () => {
    const seq = ++seqRef.current;
    setStatus({ kind: "loading", message: copy.loading });
    try {
      const text = await fetchMarkdown(seq);
      if (seqRef.current !== seq) return;
      triggerDownload(text);
      setStatus({ kind: "idle", message: "" });
    } catch (error) {
      if (seqRef.current !== seq) return;
      const errObj = error as { code?: number; message?: string };
      setStatus({ kind: "error", message: errObj.code === 404 ? copy.notFound : copy.failed, canRetry: errObj.code !== 404 });
    }
  };

  const handleCopyAi = async () => {
    if (!aiPromptBody || typeof window === "undefined") return;
    const seq = ++seqRef.current;
    const origin = window.location.origin;
    const cleanPath = localizedPath.split("#", 1)[0] ?? localizedPath;
    const text = buildAiClipboardText(aiPromptBody, `${origin}${cleanPath}`, `${origin}${mdRelative}`, locale);
    await writeClipboard(text, seq);
  };

  const handleCopyLink = async () => {
    if (typeof window === "undefined") return;
    const seq = ++seqRef.current;
    await writeClipboard(`${window.location.origin}${mdRelative}`, seq);
  };

  const handleCopyTable = async () => {
    if (!tableMarkdown) return;
    const seq = ++seqRef.current;
    await writeClipboard(tableMarkdown, seq);
  };

  const prewarm = () => {
    if (disabled || cacheRef.current?.identity === identity || inflightRef.current?.identity === identity) return;
    const seq = seqRef.current;
    void fetchMarkdown(seq).catch(() => {});
  };

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onFocus={prewarm}
        onClick={() => {
          setOpen((prev) => {
            if (!prev) prewarm();
            return !prev;
          });
        }}
        className="keycap-secondary inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink-muted hover:text-ink cursor-pointer disabled:opacity-50"
      >
        <FileText size={13} aria-hidden="true" />
        <span>{copy.trigger}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>

      <span className="sr-only" aria-live="polite">
        {status.message}
      </span>

      {open && (
        <div
          role="menu"
          className="surface-card absolute right-0 top-full mt-1.5 z-50 min-w-[210px] rounded-xl border border-ink-faint bg-surface-elevated p-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleCopyMarkdown()}
            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-ink hover:bg-surface-focus cursor-pointer text-left"
          >
            <Copy size={13} className="text-ink-muted shrink-0" aria-hidden="true" />
            <span>{copy.copyMarkdown}</span>
          </button>

          {aiPromptBody && (
            <button
              type="button"
              role="menuitem"
              disabled={disabled}
              onClick={() => void handleCopyAi()}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-ink hover:bg-surface-focus cursor-pointer text-left disabled:opacity-50"
            >
              <Sparkles size={13} className="text-signal shrink-0" aria-hidden="true" />
              <span>{copy.copyForAi}</span>
            </button>
          )}

          {tableMarkdown && (
            <button
              type="button"
              role="menuitem"
              disabled={disabled}
              onClick={() => void handleCopyTable()}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-ink hover:bg-surface-focus cursor-pointer text-left disabled:opacity-50"
            >
              <Table2 size={13} className="text-ink-muted shrink-0" aria-hidden="true" />
              <span>{copy.copyTable}</span>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => void handleCopyLink()}
            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-ink hover:bg-surface-focus cursor-pointer text-left"
          >
            <Link2 size={13} className="text-ink-muted shrink-0" aria-hidden="true" />
            <span>{copy.copyMdLink}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => void handleDownload()}
            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-ink hover:bg-surface-focus cursor-pointer text-left"
          >
            <Download size={13} className="text-ink-muted shrink-0" aria-hidden="true" />
            <span>{copy.downloadMd}</span>
          </button>

          {status.kind !== "idle" && (
            <div className="mt-1 border-t border-ink-faint px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2">
              <span className={status.kind === "ok" ? "text-verified-text inline-flex items-center gap-1" : "text-ink-muted"}>
                {status.kind === "ok" && <Check size={12} aria-hidden="true" />}
                {status.message}
              </span>
              {status.canRetry && (
                <button
                  type="button"
                  onClick={() => void handleCopyMarkdown()}
                  className="text-signal-hover underline cursor-pointer shrink-0"
                >
                  {copy.retry}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {fallbackText !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={copy.fallbackTitle}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="surface-card w-full max-w-lg rounded-2xl p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-sm font-bold text-ink">{copy.fallbackTitle}</h2>
              <button
                type="button"
                aria-label={copy.close}
                onClick={() => setFallbackText(null)}
                className="p-1 text-ink-muted hover:text-ink cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>
            <p className="m-0 text-xs text-ink-muted">{copy.fallbackHint}</p>
            <textarea
              readOnly
              value={fallbackText}
              onFocus={(e) => e.currentTarget.select()}
              className="h-56 w-full rounded-xl border border-ink-faint bg-well p-3 font-mono text-xs text-ink"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => triggerDownload(fallbackText)}
                className="keycap-secondary inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs cursor-pointer"
              >
                <Download size={13} />
                <span>{copy.downloadMd}</span>
              </button>
              <button
                type="button"
                onClick={() => void writeClipboard(fallbackText, seqRef.current)}
                className="keycap-primary inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs cursor-pointer"
              >
                <Copy size={13} />
                <span>{copy.copyMarkdown}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
