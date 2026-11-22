interface ReleasePackage {
  version: string;
  os: string;
  arch: string;
  fileName: string;
}

export const MIRROR_PLATFORMS = ["Windows", "macOS"] as const;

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
  return selectPreferredPackages(packages.filter((pkg) => MIRROR_PLATFORMS.some((os) => os === pkg.os)));
}
