import { useEffect, useMemo, useState } from "react";
import { Check, CheckCircle2, Copy, Download, ExternalLink, PackagePlus, Share2, Terminal, Trash2, AlertTriangle } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { isChineseLocale } from "@openpick/shared/i18n";
import { useInstallPack } from "../lib/installPackStore.ts";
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
  const [copiedKey, setCopiedKey] = useState("");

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

  useEffect(() => {
    if (!slugCsv) {
      setPack(null);
      return;
    }
    let active = true;
    setLoading(true);
    fetch(`/api/install-pack?slugs=${encodeURIComponent(slugCsv)}&manager=${encodeURIComponent(manager)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: PackResult | null) => {
        if (active && data) setPack(data);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slugCsv, manager]);

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? "" : cur)), 1800);
    } catch {}
  };

  const downloadScript = () => {
    if (!pack?.script) return;
    const url = URL.createObjectURL(new Blob([pack.script], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = pack.filename || "openpick-install.txt";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const shareUrl = () =>
    `${window.location.origin}${localizePath("/pack")}?manager=${manager}&apps=${encodeURIComponent(slugCsv)}`;

  return (
    <section className="w-full max-w-[1120px] mx-auto px-6 max-[720px]:px-4 py-8 space-y-6">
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
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Package manager">
          {MANAGERS.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={manager === m.id}
              onClick={() => {
                setManager(m.id);
                if (slugCsv) setSearchParams({ manager: m.id, apps: slugCsv }, { replace: true });
              }}
              className={`h-9 px-3.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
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
            <Button type="button" variant="secondary" size="sm" onClick={() => copy("share", shareUrl())}>
              {copiedKey === "share" ? <Check size={14} /> : <Share2 size={14} />}
              <span>{copiedKey === "share" ? (isZh ? "已复制链接" : "Copied") : isZh ? "分享清单" : "Share Pack"}</span>
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={clear}>
              <Trash2 size={14} />
              <span>{isZh ? "清空" : "Clear"}</span>
            </Button>
          </div>
        )}
      </div>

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
                    setManager(preset.manager);
                    setAll(preset.slugs.map((slug) => ({ slug, name: slug })));
                  }}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-ink-faint bg-well text-xs font-medium text-ink hover:border-signal cursor-pointer"
                >
                  <PackagePlus size={13} className="text-signal-hover" />
                  <span>{isZh ? preset.titleZh : preset.titleEn}</span>
                  <span className="font-mono text-[11px] text-ink-muted">({preset.slugs.length})</span>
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
          <div className="surface-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-sm font-bold text-ink">
                <CheckCircle2 size={16} className="text-emerald-600" />
                <span>
                  {isZh
                    ? `已通过 ${manager.toUpperCase()} 官方源前置校验（${pack?.verifiedItems.length ?? 0} 款）`
                    : `Pre-Verified for ${manager.toUpperCase()} (${pack?.verifiedItems.length ?? 0})`}
                </span>
              </div>
              {pack?.oneLiner && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" onClick={() => copy("oneliner", pack.oneLiner)}>
                    {copiedKey === "oneliner" ? <Check size={14} /> : <Copy size={14} />}
                    <span>{copiedKey === "oneliner" ? (isZh ? "已复制命令" : "Copied") : isZh ? "复制一键命令" : "Copy Command"}</span>
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={downloadScript}>
                    <Download size={14} />
                    <span>{isZh ? `下载 ${pack.filename}` : `Download ${pack.filename}`}</span>
                  </Button>
                </div>
              )}
            </div>

            {loading ? (
              <p className="m-0 text-xs text-ink-muted">{isZh ? "正在校验所选软件的安装通道…" : "Verifying install channels..."}</p>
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
                          <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => remove(entry.slug)}
                      className="text-ink-muted hover:text-ink cursor-pointer"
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
                <AlertTriangle size={16} />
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
                          <Download size={12} />
                          <span>{isZh ? "官方直链下载" : "Official Download"}</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => remove(entry.slug)}
                        className="text-ink-muted hover:text-ink cursor-pointer"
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
