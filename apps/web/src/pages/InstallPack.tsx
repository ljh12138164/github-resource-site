import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Copy, Download, ExternalLink, PackagePlus, RotateCcw, Share2, Terminal, Trash2 } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { isChineseLocale } from "@openpick/shared/i18n";
import { useInstallPack, type PackItem } from "../lib/installPackStore.ts";
import { useLocale } from "../lib/locale.tsx";
import { Button } from "../components/ui/button.tsx";

type ManagerGroup = "winget" | "scoop" | "brew" | "docker";

interface VerifiedEntry {
  slug: string;
  name: string;
  manager: string;
  packageId: string;
  bucketOrTap: string;
  command: string;
  evidenceUrl: string;
  verifiedAt: string | null;
}

interface FallbackEntry {
  slug: string;
  name: string;
  reason: "no_verified_channel" | "not_found";
  alternativeManagers: string[];
  officialUrl: string;
  downloadHref: string;
}

interface PackResult {
  manager: ManagerGroup;
  verifiedItems: VerifiedEntry[];
  fallbackItems: FallbackEntry[];
  oneLiner: string;
  script: string;
  filename: string;
}

interface Preset {
  id: string;
  titleZh: string;
  titleEn: string;
  manager: ManagerGroup;
  slugs: string[];
}

const MANAGERS: Array<{ id: ManagerGroup; labelZh: string; labelEn: string }> = [
  { id: "winget", labelZh: "Windows (Winget)", labelEn: "Windows (Winget)" },
  { id: "scoop", labelZh: "Windows (Scoop)", labelEn: "Windows (Scoop)" },
  { id: "brew", labelZh: "macOS (Homebrew)", labelEn: "macOS (Homebrew)" },
  { id: "docker", labelZh: "Docker / 自托管", labelEn: "Docker / Self-Hosted" },
];

export default function InstallPack() {
  const { locale, localizePath } = useLocale();
  const isZh = isChineseLocale(locale);
  const [searchParams, setSearchParams] = useSearchParams();
  const { items, remove, setAll, clear } = useInstallPack();

  const initialManager = (searchParams.get("manager") as ManagerGroup | null) ?? "winget";
  const [manager, setManager] = useState<ManagerGroup>(
    MANAGERS.some((m) => m.id === initialManager) ? initialManager : "winget",
  );
  const [presets, setPresets] = useState<Preset[]>([]);
  const [pack, setPack] = useState<PackResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const [copiedKey, setCopiedKey] = useState("");
  const [liveMsg, setLiveMsg] = useState("");
  const [lastCleared, setLastCleared] = useState<PackItem[] | null>(null);

  const hydratedRef = useRef(false);
  const tabRefs = useRef<Partial<Record<ManagerGroup, HTMLButtonElement | null>>>({});
  const undoTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const appsParam = searchParams.get("apps");
    if (appsParam) {
      const slugs = appsParam
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 30);
      if (slugs.length > 0) {
        setAll(slugs.map((slug) => ({ slug, name: slug })));
      }
    }
    hydratedRef.current = true;
    return () => window.clearTimeout(undoTimerRef.current);
  }, []);

  useEffect(() => {
    fetch("/api/install-pack/presets")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { presets?: Preset[] } | null) => {
        if (data?.presets) setPresets(data.presets);
      })
      .catch(() => {});
  }, []);

  const slugCsv = useMemo(() => items.map((i) => i.slug).join(","), [items]);

  // Sync URL query params with current manager and pack selection
  useEffect(() => {
    if (!hydratedRef.current) return;
    const curManager = searchParams.get("manager") ?? "";
    const curApps = searchParams.get("apps") ?? "";
    if (!slugCsv) {
      if (curManager || curApps) {
        setSearchParams({}, { replace: true });
      }
      return;
    }
    if (curManager !== manager || curApps !== slugCsv) {
      setSearchParams({ manager, apps: slugCsv }, { replace: true });
    }
  }, [manager, slugCsv, searchParams, setSearchParams]);

  useEffect(() => {
    if (!slugCsv) {
      setPack(null);
      setErrorMsg("");
      return;
    }
    let active = true;
    setLoading(true);
    setErrorMsg("");
    fetch(`/api/install-pack?slugs=${encodeURIComponent(slugCsv)}&manager=${encodeURIComponent(manager)}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<PackResult>;
      })
      .then((data) => {
        if (active && data) setPack(data);
      })
      .catch(() => {
        if (active) {
          setErrorMsg(
            isZh
              ? "装机通道校验请求失败，请检查网络后重试。"
              : "Failed to verify install channels. Check your connection and retry.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slugCsv, manager, retryTick, isZh]);

  const copy = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setLiveMsg(label);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? "" : cur)), 1800);
    } catch {
      setLiveMsg(isZh ? "剪贴板复制失败，请手动选中复制" : "Clipboard copy failed. Please copy manually.");
    }
  };

  const downloadScript = () => {
    if (!pack?.script) return;
    const url = URL.createObjectURL(new Blob([pack.script], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = pack.filename || "openpick-install.txt";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setLiveMsg(isZh ? `已下载 ${a.download}` : `Downloaded ${a.download}`);
  };

  const handleClear = () => {
    if (items.length === 0) return;
    setLastCleared(items);
    clear();
    setLiveMsg(isZh ? `已清空 ${items.length} 款软件，可撤销` : `Cleared ${items.length} apps. Undo available.`);
    window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => setLastCleared(null), 8000);
  };

  const handleUndoClear = () => {
    if (!lastCleared?.length) return;
    setAll(lastCleared);
    setLastCleared(null);
    window.clearTimeout(undoTimerRef.current);
    setLiveMsg(isZh ? "已恢复装机清单" : "Install pack restored");
  };

  const shareUrl = () =>
    `${window.location.origin}${localizePath("/pack")}?manager=${manager}&apps=${encodeURIComponent(slugCsv)}`;

  return (
    <section className="w-full max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 space-y-6">
      <div className="sr-only" role="status" aria-live="polite">
        {liveMsg}
      </div>

      <div className="space-y-2 border-b border-ink-faint pb-5">
        <div className="inline-flex items-center gap-2 text-xs font-semibold text-signal-hover">
          <Terminal size={14} aria-hidden="true" />
          <span>{isZh ? "Winstall 风格装机清单 · 官方源前置校验" : "Winstall-Style Pack · Official Registry Pre-Verified"}</span>
        </div>
        <h1 className="m-0 font-display text-2xl sm:text-3xl font-bold text-ink">
          {isZh ? "一键装机命令生成器" : "Batch Install Pack Generator"}
        </h1>
        <p className="m-0 max-w-3xl text-sm text-ink-muted">
          {isZh
            ? "所有生成的 Winget / Scoop / Homebrew / Docker 安装命令均经过官方包仓库前置校验（核对仓库地址一致），未通过校验的软件绝不生成猜测命令，而是单独列出官方直链下载。"
            : "Every generated Winget / Scoop / Homebrew / Docker command is pre-verified against official registries. Unverified apps are never guessed—they are listed separately with official direct download links."}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label={isZh ? "包管理器" : "Package manager"}>
          {MANAGERS.map((m, idx) => (
            <button
              key={m.id}
              ref={(el) => {
                tabRefs.current[m.id] = el;
              }}
              type="button"
              role="tab"
              aria-selected={manager === m.id}
              tabIndex={manager === m.id ? 0 : -1}
              onClick={() => setManager(m.id)}
              onKeyDown={(e) => {
                let nextIdx = -1;
                if (e.key === "ArrowRight") nextIdx = (idx + 1) % MANAGERS.length;
                else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + MANAGERS.length) % MANAGERS.length;
                else if (e.key === "Home") nextIdx = 0;
                else if (e.key === "End") nextIdx = MANAGERS.length - 1;
                if (nextIdx >= 0) {
                  e.preventDefault();
                  const nextMgr = MANAGERS[nextIdx]!.id;
                  setManager(nextMgr);
                  tabRefs.current[nextMgr]?.focus();
                }
              }}
              className={`h-9 px-3.5 rounded-xl border text-xs font-semibold transition-[border-color,background-color,color,transform] duration-150 active:scale-[0.97] motion-reduce:active:scale-100 touch-manipulation cursor-pointer ${
                manager === m.id
                  ? "border-signal bg-signal-bg text-signal-hover"
                  : "border-ink-faint bg-surface text-ink hover:border-border-hover"
              }`}
            >
              {isZh ? m.labelZh : m.labelEn}
            </button>
          ))}
        </div>

        {items.length > 0 && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => copy("share", shareUrl(), isZh ? "已复制装机清单链接" : "Install pack link copied")}
            >
              {copiedKey === "share" ? <Check size={14} aria-hidden="true" /> : <Share2 size={14} aria-hidden="true" />}
              <span>{copiedKey === "share" ? (isZh ? "已复制链接" : "Copied") : isZh ? "分享清单" : "Share Pack"}</span>
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={handleClear}>
              <Trash2 size={14} aria-hidden="true" />
              <span>{isZh ? "清空" : "Clear"}</span>
            </Button>
          </div>
        )}
      </div>

      {lastCleared && lastCleared.length > 0 && (
        <div
          role="status"
          className="surface-card rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs border-amber-500/40"
        >
          <span className="text-ink-muted">
            {isZh ? `已清空 ${lastCleared.length} 款软件。` : `Cleared ${lastCleared.length} apps.`}
          </span>
          <button
            type="button"
            onClick={handleUndoClear}
            className="inline-flex items-center gap-1 font-semibold text-signal-hover hover:underline cursor-pointer"
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{isZh ? "撤销清空" : "Undo Clear"}</span>
          </button>
        </div>
      )}

      {presets.some((p) => p.slugs.length > 0) && (
        <div className="surface-card rounded-2xl p-4 space-y-2.5">
          <div className="text-xs font-bold text-ink">{isZh ? "精选装机包（均已通过官方源校验）" : "Curated Verified Starter Packs"}</div>
          <div className="flex flex-wrap gap-2">
            {presets
              .filter((p) => p.slugs.length > 0)
              .map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setLastCleared(null);
                    setManager(preset.manager);
                    setAll(preset.slugs.map((slug) => ({ slug, name: slug })));
                  }}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-ink-faint bg-well text-xs font-medium text-ink hover:border-signal active:scale-[0.97] transition-[border-color,transform] duration-150 motion-reduce:active:scale-100 touch-manipulation cursor-pointer"
                >
                  <PackagePlus size={13} className="text-signal-hover" aria-hidden="true" />
                  <span>{isZh ? preset.titleZh : preset.titleEn}</span>
                  <span className="font-mono text-[11px] text-ink-muted tabular-nums">({preset.slugs.length})</span>
                </button>
              ))}
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <div className="surface-card rounded-2xl p-8 text-center space-y-3">
          <p className="m-0 text-sm text-ink-muted">
            {isZh
              ? "装机清单还是空的。你可以点击上方精选装机包，或前往软件目录将任意开源软件加入清单。"
              : "Your install pack is empty. Pick a starter pack above or browse the catalog to add apps."}
          </p>
          <Button asChild size="sm">
            <Link to={localizePath("/catalog?manager=any")}>
              {isZh ? "浏览支持一键安装的软件" : "Browse Package-Manager Verified Apps"}
            </Link>
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          {errorMsg && (
            <div
              role="alert"
              className="surface-card rounded-xl px-4 py-3 border-rose-500/40 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-600 dark:text-rose-400"
            >
              <span>{errorMsg}</span>
              <Button type="button" variant="outline" size="xs" onClick={() => setRetryTick((n) => n + 1)}>
                <RotateCcw size={12} aria-hidden="true" />
                <span>{isZh ? "重试校验" : "Retry"}</span>
              </Button>
            </div>
          )}

          <div className="surface-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-sm font-bold text-ink">
                <CheckCircle2 size={16} className="text-emerald-600" aria-hidden="true" />
                <span>
                  {isZh
                    ? `已通过 ${manager.toUpperCase()} 官方源前置校验（${pack?.verifiedItems.length ?? 0} 款）`
                    : `Pre-Verified for ${manager.toUpperCase()} (${pack?.verifiedItems.length ?? 0})`}
                </span>
              </div>
              {pack?.oneLiner && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => copy("oneliner", pack.oneLiner, isZh ? "已复制一键安装命令" : "Install command copied")}
                  >
                    {copiedKey === "oneliner" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    <span>{copiedKey === "oneliner" ? (isZh ? "已复制命令" : "Copied") : isZh ? "复制一键命令" : "Copy Command"}</span>
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={downloadScript}>
                    <Download size={14} aria-hidden="true" />
                    <span>{isZh ? `下载 ${pack.filename}` : `Download ${pack.filename}`}</span>
                  </Button>
                </div>
              )}
            </div>

            {loading ? (
              <p className="m-0 text-xs text-ink-muted">{isZh ? "正在校验所选软件的安装通道…" : "Verifying install channels…"}</p>
            ) : pack?.oneLiner ? (
              <pre className="m-0 overflow-x-auto rounded-xl border border-ink-faint bg-well p-3.5 font-mono text-xs text-ink whitespace-pre-wrap break-all">
                <code>{pack.oneLiner}</code>
              </pre>
            ) : (
              <p className="m-0 text-xs text-ink-muted">
                {isZh
                  ? `当前所选软件暂无通过 ${manager.toUpperCase()} 官方源校验的安装包，请切换其他包管理器或使用下方官方直链。`
                  : `None of the selected apps have a verified ${manager.toUpperCase()} package yet. Try another manager or use the official links below.`}
              </p>
            )}

            {pack && pack.verifiedItems.length > 0 && (
              <ul className="m-0 list-none p-0 divide-y divide-ink-faint">
                {pack.verifiedItems.map((entry) => (
                  <li key={entry.slug} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <Link to={localizePath(`/software/${entry.slug}`)} className="font-semibold text-ink hover:text-signal-hover">
                        {entry.name}
                      </Link>
                      <code className="rounded bg-well px-1.5 py-0.5 font-mono text-[11px] text-ink">{entry.packageId}</code>
                      {entry.evidenceUrl && (
                        <a
                          href={entry.evidenceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-emerald-700 hover:underline"
                        >
                          <span>{isZh ? "官方清单证明" : "Manifest Proof"}</span>
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => remove(entry.slug)}
                      aria-label={isZh ? `从装机清单移除 ${entry.name}` : `Remove ${entry.name} from install pack`}
                      className="min-h-8 px-2 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
                    >
                      {isZh ? "移除" : "Remove"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {pack && pack.fallbackItems.length > 0 && (
            <div className="surface-card rounded-2xl p-5 space-y-3 border-amber-500/30">
              <div className="inline-flex items-center gap-2 text-sm font-bold text-amber-700 dark:text-amber-300">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>
                  {isZh
                    ? `未纳入一键命令（${pack.fallbackItems.length} 款未通过 ${manager.toUpperCase()} 校验，改用官方直链）`
                    : `Excluded from Command (${pack.fallbackItems.length} not verified for ${manager.toUpperCase()})`}
                </span>
              </div>
              <ul className="m-0 list-none p-0 divide-y divide-ink-faint">
                {pack.fallbackItems.map((entry) => (
                  <li key={entry.slug} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={localizePath(`/software/${entry.slug}`)} className="font-semibold text-ink hover:text-signal-hover">
                        {entry.name}
                      </Link>
                      {entry.alternativeManagers.length > 0 && (
                        <span className="text-[11px] text-ink-muted">
                          {isZh ? "已支持：" : "Available via: "}
                          {entry.alternativeManagers.join(", ")}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      {entry.downloadHref && (
                        <a
                          href={entry.downloadHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-semibold text-signal-hover hover:underline"
                        >
                          <Download size={12} aria-hidden="true" />
                          <span>{isZh ? "官方直链下载" : "Official Download"}</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => remove(entry.slug)}
                        aria-label={isZh ? `从装机清单移除 ${entry.name}` : `Remove ${entry.name} from install pack`}
                        className="min-h-8 px-2 rounded-lg text-ink-muted hover:text-ink hover:bg-surface-focus cursor-pointer"
                      >
                        {isZh ? "移除" : "Remove"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
