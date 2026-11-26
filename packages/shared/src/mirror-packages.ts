interface ReleasePackage {
  version: string;
  os: string;
  arch: string;
  fileName: string;
  sizeLabel?: string;
}

export const MIRROR_PLATFORMS = ["Windows", "macOS"] as const;

/** 发现收录与网盘镜像允许的单个安装包体积上限（500 MiB），避免超大包拉垮下载/上传及触发迅雷网页 1GB 限制 */
export const MAX_MIRROR_PACKAGE_BYTES = 500 * 1024 * 1024;

const SIZE_LABEL_RE = /^(\d+(?:\.\d+)?)\s*(bytes?|b|kib|kb|k|mib|mb|m|gib|gb|g|tib|tb|t)$/i;

/** 将 GitHub Release 体积标签（如 "512 MB" / "1.23 GB"）解析为字节数；无法解析返回 null */
export function parsePackageSizeBytes(sizeLabel: string | undefined): number | null {
  const raw = (sizeLabel ?? "").trim();
  if (!raw) return null;
  const match = raw.match(SIZE_LABEL_RE);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = match[2]!.toLowerCase();
  const multiplier =
    unit === "b" || unit === "byte" || unit === "bytes"
      ? 1
      : unit === "k" || unit === "kb" || unit === "kib"
        ? 1024
        : unit === "m" || unit === "mb" || unit === "mib"
          ? 1024 ** 2
          : unit === "g" || unit === "gb" || unit === "gib"
            ? 1024 ** 3
            : 1024 ** 4;
  return Math.round(value * multiplier);
}

export function isPackageOverSizeLimit(
  pkg: { sizeLabel?: string; sizeBytes?: number },
  maxBytes = MAX_MIRROR_PACKAGE_BYTES,
): boolean {
  const bytes =
    typeof pkg.sizeBytes === "number" && Number.isFinite(pkg.sizeBytes) && pkg.sizeBytes > 0
      ? pkg.sizeBytes
      : parsePackageSizeBytes(pkg.sizeLabel);
  return bytes !== null && bytes > maxBytes;
}

export function findOversizedPackage<T extends { fileName: string; sizeLabel?: string; sizeBytes?: number }>(
  packages: readonly T[],
  maxBytes = MAX_MIRROR_PACKAGE_BYTES,
): T | null {
  return packages.find((pkg) => isPackageOverSizeLimit(pkg, maxBytes)) ?? null;
}

function preference(fileName: string): number {
  const name = fileName.toLowerCase();
  const variant = /(?:^|[-_. ])(?:cli|portable|unsigned)(?=[-_. ]|$)/.test(name) ? 20
    : /(?:^|[-_. ])offline(?=[-_. ]|$)/.test(name) ? 10 : 0;
  const format = /\.(?:exe|dmg|apk|ipa|appimage)$/.test(name) ? 0
    : /\.(?:msi|msix|pkg|deb|rpm)$/.test(name) ? 1 : 2;
  return variant + format;
}

export function selectPreferredPackages<T extends ReleasePackage>(packages: readonly T[]): T[] {
  const platforms = new Map<string, T[]>();
  for (const pkg of packages) {
    const key = `${pkg.version}/${pkg.os}`;
    const candidates = platforms.get(key);
    if (candidates) candidates.push(pkg);
    else platforms.set(key, [pkg]);
  }

  return [...platforms.values()].flatMap((candidates) => {
    const preferred = new Map<string, T>();
    for (const pkg of candidates.sort((a, b) =>
      preference(a.fileName) - preference(b.fileName) || a.fileName.localeCompare(b.fileName),
    )) {
      if (!preferred.has(pkg.arch)) preferred.set(pkg.arch, pkg);
    }
    const universal = preferred.get("universal");
    if (universal) return [universal];
    if (preferred.size > 1) preferred.delete("");
    return [...preferred.values()];
  });
}

export function selectMirrorPackages<T extends ReleasePackage>(packages: readonly T[]): T[] {
  return selectPreferredPackages(
    packages.filter((pkg) => MIRROR_PLATFORMS.some((os) => os === pkg.os) && !isPackageOverSizeLimit(pkg)),
  );
}
