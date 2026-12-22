export const VERIFIED_ARCH_VALUES = ["x64", "arm64", "arm32", "x86", "universal"] as const;
export type VerifiedArch = (typeof VERIFIED_ARCH_VALUES)[number];

export const PACKAGE_OS_VALUES = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;
export type PackageOs = (typeof PACKAGE_OS_VALUES)[number];

export const PACKAGE_FORMAT_VALUES = [
  "exe",
  "msi",
  "msix",
  "dmg",
  "pkg",
  "appimage",
  "deb",
  "rpm",
  "apk",
  "ipa",
  "zip",
  "tar.gz",
  "7z",
  "gz",
  "xz",
  "flatpak",
  "snap",
] as const;

interface ReleasePackage {
  version: string;
  os: string;
  arch: string;
  fileName: string;
  sizeLabel?: string;
}

export interface ParsedSizeLabel {
  value: number;
  unit: "B" | "KB" | "MB" | "GB" | "TB" | "KiB" | "MiB" | "GiB" | "TiB";
  base: 1000 | 1024;
  bytes: number;
}

const SIZE_UNITS: Record<ParsedSizeLabel["unit"], { base: 1000 | 1024; factor: number }> = {
  B: { base: 1000, factor: 1 },
  KB: { base: 1000, factor: 1000 },
  MB: { base: 1000, factor: 1000 ** 2 },
  GB: { base: 1000, factor: 1000 ** 3 },
  TB: { base: 1000, factor: 1000 ** 4 },
  KiB: { base: 1024, factor: 1024 },
  MiB: { base: 1024, factor: 1024 ** 2 },
  GiB: { base: 1024, factor: 1024 ** 3 },
  TiB: { base: 1024, factor: 1024 ** 4 },
};

const UNIT_CASE_MAP: Record<string, ParsedSizeLabel["unit"]> = {
  b: "B",
  bytes: "B",
  byte: "B",
  kb: "KB",
  mb: "MB",
  gb: "GB",
  tb: "TB",
  kib: "KiB",
  mib: "MiB",
  gib: "GiB",
  tib: "TiB",
};

/** Parse decimal (KB/MB/GB/TB) and binary (KiB/MiB/GiB/TiB) size labels without conflating bases. */
export function parseSizeLabel(raw: string | null | undefined): ParsedSizeLabel | null {
  if (!raw) return null;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(bytes?|kib|mib|gib|tib|kb|mb|gb|tb|b)\s*$/i.exec(raw);
  if (!match) return null;
  const value = Number.parseFloat(match[1]!);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = UNIT_CASE_MAP[match[2]!.toLowerCase()];
  if (!unit) return null;
  const meta = SIZE_UNITS[unit];
  return { value, unit, base: meta.base, bytes: value * meta.factor };
}

export function isValidSha256(raw: string | null | undefined): boolean {
  return typeof raw === "string" && /^[0-9a-f]{64}$/i.test(raw.trim());
}

export function normalizePackageFormat(raw: string | null | undefined, fileName?: string): string {
  const fromRaw = (raw ?? "").trim().toLowerCase().replace(/^\./, "");
  if (fromRaw) return fromRaw;
  const lowerName = (fileName ?? "").trim().toLowerCase();
  if (lowerName.endsWith(".tar.gz")) return "tar.gz";
  const match = /\.([a-z0-9]+)$/.exec(lowerName);
  return match?.[1] ?? "";
}

function githubCanonicalPath(rawUrl: string): string | null {
  if (!rawUrl || /[\x00-\x1f\x7f\\]/.test(rawUrl)) return null;
  try {
    const url = new URL(rawUrl);
    if (url.origin !== "https://github.com" || url.username || url.password || url.port || url.search || url.hash) {
      return null;
    }
    return url.pathname;
  } catch {
    return null;
  }
}

export function parseCanonicalGithubRepo(rawUrl: string): { owner: string; repo: string; url: string } | null {
  const path = githubCanonicalPath(rawUrl);
  if (!path) return null;
  const match = /^\/([a-z\d](?:[a-z\d-]{0,38}))\/([a-z\d_.-]+)\/?$/i.exec(path);
  if (!match) return null;
  const owner = match[1]!;
  const repo = match[2]!;
  if (repo === "." || repo === "..") return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

export function parseProjectReleaseAsset(
  repositoryUrl: string,
  assetUrl: string,
): { owner: string; repo: string; tag: string; fileName: string; canonicalRepoUrl: string } | null {
  const repo = parseCanonicalGithubRepo(repositoryUrl);
  const path = githubCanonicalPath(assetUrl);
  if (!repo || !path) return null;
  const parts = path.split("/");
  // Expected: "", owner, repo, "releases", "download", tag, fileName
  if (parts.length !== 7) return null;
  const [, owner, name, releases, download, rawTag, rawFile] = parts;
  if (!owner || !name || !rawTag || !rawFile) return null;
  if (owner.toLowerCase() !== repo.owner.toLowerCase() || name.toLowerCase() !== repo.repo.toLowerCase()) {
    return null;
  }
  if (releases !== "releases" || download !== "download") return null;
  try {
    const tag = decodeURIComponent(rawTag);
    const fileName = decodeURIComponent(rawFile);
    if (
      !tag || !fileName ||
      tag === "." || tag === ".." || fileName === "." || fileName === ".." ||
      /[\x00-\x1f\x7f\\/]/.test(tag) || /[\x00-\x1f\x7f\\/]/.test(fileName)
    ) {
      return null;
    }
    return { owner: repo.owner, repo: repo.repo, tag, fileName, canonicalRepoUrl: repo.url };
  } catch {
    return null;
  }
}

export function isProjectReleaseAsset(repositoryUrl: string, assetUrl: string): boolean {
  return parseProjectReleaseAsset(repositoryUrl, assetUrl) !== null;
}

const SPECIFIC_ARCH_TOKEN_RE =
  /(?:^|[-_. ])(x86[-_]64|amd64|x64|win64|aarch[-_]?64|arm[-_]?64|apple[-_]?silicon|arm(?:v[67]|32|hf|el)?|armeabi(?:[-_]v7a)?|x86|i[3-6]86|ia32|win32|riscv64)(?=$|[-_. ])/gi;
const X86_SIMD_TOKEN_RE = /(?:^|[-_. ])(?:avx(?:2|512)?|sse[234](?:[-_.]?[12])?|fma|haswell)(?=$|[-_. ])/i;
const UNIVERSAL_TOKEN_RE = /(?:^|[-_. ])(?:universal2?|all-arch)(?=$|[-_. ])/i;

export function normalizeArchToken(raw: string | null | undefined): VerifiedArch | "" {
  const token = (raw ?? "").trim().toLowerCase();
  if (!token) return "";
  if (token === "amd64" || token === "x86_64" || token === "x86-64" || token === "x64" || token === "win64") return "x64";
  if (
    token === "aarch64" || token === "aarch-64" || token === "aarch_64" ||
    token === "arm64" || token === "arm-64" || token === "arm_64" ||
    token === "apple-silicon" || token === "apple_silicon"
  ) {
    return "arm64";
  }
  if (
    token === "arm" || token === "arm32" || token === "armv6" || token === "armv7" ||
    token === "armhf" || token === "armel" || token === "armeabi" || token === "armeabi-v7a" || token === "armeabi_v7a"
  ) {
    return "arm32";
  }
  if (token === "x86" || token === "i386" || token === "i486" || token === "i586" || token === "i686" || token === "ia32" || token === "win32") {
    return "x86";
  }
  if (token === "universal" || token === "universal2" || token === "all-arch") return "universal";
  return "";
}

export function hasUniversalMarker(fileName: string): boolean {
  return (
    UNIVERSAL_TOKEN_RE.test(fileName) &&
    !X86_SIMD_TOKEN_RE.test(fileName) &&
    !Array.from(fileName.matchAll(SPECIFIC_ARCH_TOKEN_RE)).length
  );
}

export function inferFileNameArch(fileName: string): VerifiedArch | "" | "conflict" {
  const hasUniv = UNIVERSAL_TOKEN_RE.test(fileName);
  const hasX86Simd = X86_SIMD_TOKEN_RE.test(fileName);
  const specific = new Set<string>();
  for (const match of fileName.matchAll(SPECIFIC_ARCH_TOKEN_RE)) {
    const raw = match[1]!.toLowerCase();
    const norm = normalizeArchToken(raw);
    specific.add(norm || raw);
  }
  if (hasUniv && (specific.size > 0 || hasX86Simd)) return "conflict";
  if (hasX86Simd && specific.has("arm64")) return "conflict";
  if (hasUniv) return "universal";
  if (specific.size === 0) return hasX86Simd ? "conflict" : "";
  if (specific.size > 1) return "conflict";
  const only = Array.from(specific)[0]!;
  return (VERIFIED_ARCH_VALUES as readonly string[]).includes(only) ? (only as VerifiedArch) : "";
}

export interface VerifiedPackageEvidence {
  validSource: boolean;
  verifiedRepoUrl: string | null;
  verifiedArch: VerifiedArch | null;
  format: string;
  sha256: string | null;
  hasSha256: boolean;
  architectureEvidence: "verified" | "unknown";
}

function versionsMatchTag(version: string, tag: string): boolean {
  const clean = (v: string) => v.trim().toLowerCase().replace(/^v(?=\d)/, "");
  return version.trim().toLowerCase() === tag.trim().toLowerCase() || (Boolean(version.trim()) && clean(version) === clean(tag));
}

/** Verify a release package strictly against the software's canonical GitHub repo and current version. */
export function verifyReleasePackageEvidence(
  repositoryUrl: string,
  currentVersion: string,
  pkg: {
    version: string;
    os: string;
    arch: string;
    format?: string;
    fileName: string;
    officialUrl: string;
    sha256?: string | null;
  },
): VerifiedPackageEvidence {
  const parsed = parseProjectReleaseAsset(repositoryUrl, pkg.officialUrl);
  const sha = isValidSha256(pkg.sha256) ? pkg.sha256!.trim().toLowerCase() : null;
  const format = normalizePackageFormat(pkg.format, pkg.fileName);

  const validSource = Boolean(
    parsed &&
    pkg.version === currentVersion &&
    versionsMatchTag(currentVersion, parsed.tag) &&
    parsed.fileName === pkg.fileName,
  );

  const rawArch = normalizeArchToken(pkg.arch);
  const fileArch = inferFileNameArch(pkg.fileName);

  let verifiedArch: VerifiedArch | null = null;
  if (validSource && fileArch !== "conflict") {
    if (fileArch) {
      // Explicit filename arch wins only when it agrees with recorded arch (or recorded arch is empty).
      if (!rawArch || rawArch === fileArch) {
        verifiedArch = fileArch;
      }
    } else if (rawArch && rawArch !== "universal") {
      // Plain DMGs or unnamed assets default-tagged "universal" are never architecture evidence.
      verifiedArch = rawArch;
    }
  }

  return {
    validSource,
    verifiedRepoUrl: validSource && parsed ? repositoryUrl : null,
    verifiedArch,
    format,
    sha256: sha,
    hasSha256: sha !== null,
    architectureEvidence: verifiedArch ? "verified" : "unknown",
  };
}

export function archSatisfiesRequest(verifiedArch: string | null | undefined, requestedArch: string): boolean {
  if (!verifiedArch) return false;
  if (verifiedArch === requestedArch) return true;
  return verifiedArch === "universal" && (requestedArch === "x64" || requestedArch === "arm64");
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
