import { useState } from "react";
import { ArrowUpRight, Check, ChevronDown, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SoftwarePackage } from "@openpick/shared/software";
import { matchPackagesForDevice, type DetectedDevice } from "../lib/device.ts";
import { buildDownloadHref, umamiDownloadProps } from "../lib/download.ts";

interface DownloadGuideProps {
  slug: string;
  version: string;
  officialUrl: string;
  packages: SoftwarePackage[];
  device: DetectedDevice | null;
  onDownload: () => void;
  onCopy: (text: string, key: string) => Promise<void>;
  copiedKey: string;
}

function packageLabel(pkg: SoftwarePackage, universalLabel: string): string {
  const arch =
    pkg.os === "macOS" && pkg.arch === "arm64"
      ? "Apple Silicon (arm64)"
      : pkg.os === "macOS" && pkg.arch === "x64"
        ? "Intel (x64)"
        : pkg.arch === "universal"
          ? universalLabel
          : pkg.arch;
  return [[pkg.os, arch].filter(Boolean).join(" "), pkg.format].filter(Boolean).join(" · ");
}

export function DownloadGuide({
  slug,
  version,
  officialUrl,
  packages,
  device,
  onDownload,
  onCopy,
  copiedKey,
}: DownloadGuideProps) {
  const { t } = useTranslation();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const matched = device
    ? matchPackagesForDevice(
        packages.filter((pkg) => pkg.arch === "universal" || (pkg.arch !== "" && pkg.arch === device.arch)),
        device,
      )[0]
    : undefined;
  const selected = packages.find((pkg) => pkg.id === selectedId) ?? matched;
  const selectedVersion = selected?.version || version;
  const sourceUrl = selected && selectedVersion !== version ? selected.officialUrl : officialUrl;
  const releaseAsset = /^(https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/releases)\/download\/([^/?#]+)\/[^/?#]+/i.exec(
    sourceUrl,
  );
  const releaseUrl = releaseAsset ? `${releaseAsset[1]}/tag/${releaseAsset[2]}` : sourceUrl;
  const sourceLabel = /^https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/releases(?:[/?#]|$)/i.test(releaseUrl)
    ? "GitHub Releases"
    : t("downloadGuide.officialSource");
  const copyKey = selected ? `sidebar-sha256-${selected.id}` : "";
  const checksum = selected?.sha256;
  const copied = Boolean(checksum && copiedKey === copyKey);

  return (
    <section
      aria-label={t("downloadGuide.aria")}
      className="flex min-w-0 flex-col gap-2.5 border-t border-ink-faint pt-3 text-xs"
    >
      {packages.length > 0 ? (
        <div className="min-w-0">
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor="sidebar-package" className="font-semibold text-ink">
              {t("downloadGuide.installer")}
            </label>
            {matched && selected?.id === matched.id && (
              <span className="text-verified-text">{t("downloadGuide.matchesDevice")}</span>
            )}
          </div>
          <div className="relative">
            <select
              id="sidebar-package"
              value={selected?.id ?? ""}
              onChange={(event) => setSelectedId(Number(event.target.value))}
              className="block h-9 w-full cursor-pointer appearance-none truncate rounded-md border border-ink-faint bg-well py-1.5 pl-2.5 pr-7 text-ink hover:border-border-hover"
            >
              <option value="" disabled>
                {t("downloadGuide.selectArch")}
              </option>
              {packages.map((pkg) => (
                <option key={pkg.id} value={pkg.id}>
                  {packageLabel(pkg, t("downloadGuide.universal"))}
                </option>
              ))}
            </select>
            <ChevronDown
              size={13}
              aria-hidden="true"
              className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted"
            />
          </div>
          {selected && (
            <a
              href={buildDownloadHref(slug, "official", selected.id)}
              target="_blank"
              rel="nofollow noopener noreferrer"
              onClick={onDownload}
              {...umamiDownloadProps(slug, "official", "sidebar")}
              className="mt-1.5 flex items-start gap-1 break-all font-mono text-ink-muted underline-offset-2 hover:text-ink hover:underline"
              title={t("downloadGuide.downloadTitle")}
            >
              <span>{selected.fileName}</span>
              <ArrowUpRight size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
            </a>
          )}
        </div>
      ) : (
        <p className="m-0 text-ink-muted">
          {t("downloadGuide.noInstallers")}
        </p>
      )}

      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-semibold text-ink">{t("downloadGuide.releaseSource")}</span>
        <a
          href={releaseUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-ink-muted hover:text-ink"
        >
          <span>{[selectedVersion, sourceLabel].filter(Boolean).join(" · ")}</span>
          <ArrowUpRight size={12} aria-hidden="true" className="shrink-0" />
        </a>
      </div>

      {packages.length > 0 && (
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-mono text-[11px] font-semibold text-ink">SHA-256</span>
          {checksum ? (
            <>
              <code
                className="min-w-0 flex-1 truncate rounded-md border border-ink-faint bg-well px-2 py-1 font-mono text-[11px] text-ink-muted"
                title={checksum}
              >
                {checksum}
              </code>
              <button
                type="button"
                onClick={() => void onCopy(checksum, copyKey)}
                aria-label={copied ? t("downloadGuide.shaCopiedAria") : t("downloadGuide.shaCopyAria")}
                className="keycap-secondary inline-flex min-h-7 min-w-16 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-ink"
              >
                {copied ? (
                  <Check size={12} className="text-verified-text" aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
                <span aria-live="polite">{copied ? t("common.copied") : t("common.copy")}</span>
              </button>
            </>
          ) : (
            <span className="ml-auto font-mono text-[11px] text-ink-muted">
              {selected ? t("downloadGuide.noChecksum") : t("downloadGuide.selectBuild")}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
