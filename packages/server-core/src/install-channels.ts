import { parseCanonicalGithubRepo } from "@openpick/shared/release-packages";
import type { InstallChannel, InstallManager } from "@openpick/shared/software";

export const SAFE_PACKAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/@:+-]{0,127}$/;

export function isSafePackageId(raw: string): boolean {
  const s = raw.trim();
  return SAFE_PACKAGE_ID_RE.test(s) && !s.includes("..");
}

export function extractGithubOwnerRepo(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  const canonical = parseCanonicalGithubRepo(trimmed);
  if (canonical) return `${canonical.owner}/${canonical.repo}`.toLowerCase();
  const match = /https?:\/\/(?:www\.)?github\.com\/([a-z\d](?:[a-z\d-]{0,38}))\/([a-z\d_.-]+)(?:\/|$|\?|#)/i.exec(
    trimmed,
  );
  if (!match) return null;
  const owner = match[1]!;
  const repo = match[2]!.replace(/\.git$/i, "");
  if (!repo || repo === "." || repo === "..") return null;
  return `${owner}/${repo}`.toLowerCase();
}

export function extractOfficialHost(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Verifies whether candidate registry metadata URLs match the software's canonical GitHub
 * owner/repo (primary) or official non-GitHub domain (secondary).
 */
export function metadataMatchesSoftware(
  softwareRepoUrl: string,
  softwareOfficialUrl: string,
  candidateUrls: Array<string | null | undefined>,
): boolean {
  const targetRepo = extractGithubOwnerRepo(softwareRepoUrl);
  if (!targetRepo) return false;

  const targetHost = extractOfficialHost(softwareOfficialUrl);
  const nonGenericHost =
    targetHost &&
    targetHost !== "github.com" &&
    targetHost !== "github.io" &&
    !targetHost.endsWith(".github.io")
      ? targetHost
      : null;

  for (const raw of candidateUrls) {
    if (!raw) continue;
    const repo = extractGithubOwnerRepo(raw);
    if (repo && repo === targetRepo) return true;
    if (nonGenericHost) {
      const host = extractOfficialHost(raw);
      if (host && host === nonGenericHost) return true;
    }
  }
  return false;
}

export function buildInstallCommand(
  manager: InstallManager,
  packageId: string,
  bucketOrTap = "",
): string {
  const id = packageId.trim();
  if (!isSafePackageId(id)) {
    throw new Error(`Unsafe package id: ${packageId}`);
  }
  switch (manager) {
    case "winget":
      return `winget install -e --id ${id}`;
    case "scoop":
      return bucketOrTap && bucketOrTap !== "main"
        ? `scoop install ${bucketOrTap}/${id}`
        : `scoop install ${id}`;
    case "brew_cask":
      return `brew install --cask ${id}`;
    case "brew_formula":
      return `brew install ${id}`;
    case "docker":
      return `docker pull ${id}`;
  }
}

export interface ReadmeInstallCandidates {
  wingetIds: string[];
  scoopApps: Array<{ bucket: string; name: string }>;
  dockerImages: string[];
}

const WINGET_ID_RE =
  /winget\s+install\b[^\r\n`]*?(?:--id|-e\s+--id|--exact\s+--id)\s+["']?([A-Za-z0-9][A-Za-z0-9._-]+\.[A-Za-z0-9._-]+)["']?/gi;
const WINGET_SIMPLE_RE =
  /winget\s+install\s+(?:(?:-e|--exact)\s+)?["']?([A-Za-z0-9][A-Za-z0-9_-]+\.[A-Za-z0-9._-]+)["']?/gi;
const SCOOP_RE = /scoop\s+install\s+(?:([a-z0-9_-]+)\/)?([a-z0-9][a-z0-9._-]{1,63})/gi;
const DOCKER_PULL_RE = /docker\s+pull\s+([a-z0-9._/-]+(?::[a-z0-9._-]+)?)/gi;
const GHCR_RE = /\b(ghcr\.io\/[a-z0-9_-]+\/[a-z0-9._-]+)\b/gi;

export function extractReadmeCandidates(readme: string): ReadmeInstallCandidates {
  const wingetSet = new Set<string>();
  for (const re of [WINGET_ID_RE, WINGET_SIMPLE_RE]) {
    re.lastIndex = 0;
    for (const m of readme.matchAll(re)) {
      const id = m[1]?.trim();
      if (id && isSafePackageId(id) && !id.startsWith("-")) wingetSet.add(id);
    }
  }

  const scoopMap = new Map<string, { bucket: string; name: string }>();
  SCOOP_RE.lastIndex = 0;
  for (const m of readme.matchAll(SCOOP_RE)) {
    const bucket = (m[1] || "main").toLowerCase();
    const name = (m[2] || "").toLowerCase();
    if (name && isSafePackageId(name) && !["bucket", "update", "install"].includes(name)) {
      scoopMap.set(`${bucket}/${name}`, { bucket, name });
    }
  }

  const dockerSet = new Set<string>();
  for (const re of [DOCKER_PULL_RE, GHCR_RE]) {
    re.lastIndex = 0;
    for (const m of readme.matchAll(re)) {
      const img = m[1]?.trim().toLowerCase().replace(/:latest$/, "");
      if (img && isSafePackageId(img)) dockerSet.add(img);
    }
  }

  return {
    wingetIds: [...wingetSet].slice(0, 5),
    scoopApps: [...scoopMap.values()].slice(0, 5),
    dockerImages: [...dockerSet].slice(0, 5),
  };
}

export type PackManagerGroup = "winget" | "scoop" | "brew" | "docker";

export interface VerifiedPackEntry {
  slug: string;
  name: string;
  manager: InstallManager;
  packageId: string;
  bucketOrTap: string;
  command: string;
  evidenceUrl: string;
  verifiedAt: string | null;
}

export function buildInstallPackScript(
  group: PackManagerGroup,
  items: VerifiedPackEntry[],
): { oneLiner: string; script: string; filename: string } {
  const safe = items.filter((item) => isSafePackageId(item.packageId));
  if (safe.length === 0) {
    return {
      oneLiner: "",
      script: "",
      filename: group === "winget" || group === "scoop" ? "openpick-install.ps1" : "openpick-install.sh",
    };
  }

  switch (group) {
    case "winget": {
      const ids = safe.map((i) => i.packageId);
      const oneLiner = `winget install -e --accept-package-agreements --accept-source-agreements ${ids.map((id) => `--id ${id}`).join(" ; winget install -e --accept-package-agreements --accept-source-agreements ")}`;
      const lines = [
        "# Generated by SoftRack / OpenPick (only official-registry verified packages)",
        "$ErrorActionPreference = 'Continue'",
        "$packages = @(",
        ...safe.map((i) => `  '${i.packageId}' # ${i.name}`),
        ")",
        "foreach ($id in $packages) {",
        '  Write-Host "Installing $id ..." -ForegroundColor Cyan',
        "  winget install -e --id $id --accept-package-agreements --accept-source-agreements",
        "}",
      ];
      return { oneLiner, script: lines.join("\n"), filename: "openpick-winget.ps1" };
    }
    case "scoop": {
      const needsExtras = safe.some((i) => i.bucketOrTap === "extras");
      const targets = safe.map((i) =>
        i.bucketOrTap && i.bucketOrTap !== "main" ? `${i.bucketOrTap}/${i.packageId}` : i.packageId,
      );
      const prefix = needsExtras ? "scoop bucket add extras; " : "";
      const oneLiner = `${prefix}scoop install ${targets.join(" ")}`;
      const lines = [
        "# Generated by SoftRack / OpenPick (only official-registry verified packages)",
        ...(needsExtras ? ["scoop bucket add extras"] : []),
        `scoop install ${targets.join(" ")}`,
      ];
      return { oneLiner, script: lines.join("\n"), filename: "openpick-scoop.ps1" };
    }
    case "brew": {
      const casks = safe.filter((i) => i.manager === "brew_cask").map((i) => i.packageId);
      const formulas = safe.filter((i) => i.manager === "brew_formula").map((i) => i.packageId);
      const cmds: string[] = [];
      if (formulas.length) cmds.push(`brew install ${formulas.join(" ")}`);
      if (casks.length) cmds.push(`brew install --cask ${casks.join(" ")}`);
      const oneLiner = cmds.join(" && ");
      const script = [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        "# Generated by SoftRack / OpenPick (only official-registry verified packages)",
        ...cmds,
      ].join("\n");
      return { oneLiner, script, filename: "openpick-brew.sh" };
    }
    case "docker": {
      const cmds = safe.map((i) => `docker pull ${i.packageId}`);
      const oneLiner = cmds.join(" && ");
      const script = [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        "# Generated by SoftRack / OpenPick (only official-registry verified images)",
        ...cmds,
      ].join("\n");
      return { oneLiner, script, filename: "openpick-docker.sh" };
    }
  }
}

export function channelMatchesGroup(channel: Pick<InstallChannel, "manager">, group: PackManagerGroup): boolean {
  if (group === "brew") return channel.manager === "brew_cask" || channel.manager === "brew_formula";
  return channel.manager === group;
}

export interface VerifiedChannelDraft {
  manager: InstallManager;
  packageId: string;
  bucketOrTap: string;
  evidenceUrl: string;
}

export interface HomebrewRepoIndexes {
  cask: Map<string, { id: string; evidenceUrl: string }>;
  formula: Map<string, { id: string; evidenceUrl: string }>;
}

const CHANNEL_VERIFIER_UA = "OpenPick-ChannelVerifier/1.0 (+https://software.ljhboard.cn)";

async function fetchVerifierJson<T>(url: string, timeoutMs = 15_000): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": CHANNEL_VERIFIER_UA, Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function buildHomebrewRepoIndex(
  kind: "cask" | "formula",
): Promise<Map<string, { id: string; evidenceUrl: string }>> {
  const url =
    kind === "cask"
      ? "https://formulae.brew.sh/api/cask.json"
      : "https://formulae.brew.sh/api/formula.json";
  const raw = await fetchVerifierJson<Array<Record<string, unknown>>>(url, 30_000);
  const map = new Map<string, { id: string; evidenceUrl: string }>();
  if (!Array.isArray(raw)) return map;

  for (const item of raw) {
    const id = String(kind === "cask" ? item.token ?? "" : item.name ?? "").trim();
    if (!id || !isSafePackageId(id)) continue;
    const urls: Array<string | null | undefined> = [
      typeof item.homepage === "string" ? item.homepage : undefined,
      typeof item.url === "string" ? item.url : undefined,
    ];
    if (item.urls && typeof item.urls === "object") {
      const u = item.urls as Record<string, { url?: string } | undefined>;
      urls.push(u.stable?.url, u.head?.url);
    }
    for (const candidate of urls) {
      const repo = extractGithubOwnerRepo(candidate);
      if (repo && !map.has(repo)) {
        map.set(repo, {
          id,
          evidenceUrl: `https://formulae.brew.sh/${kind}/${encodeURIComponent(id)}`,
        });
      }
    }
  }
  return map;
}

export async function verifyScoopCandidate(
  bucket: string,
  name: string,
  repoUrl: string,
  officialUrl: string,
): Promise<{ bucket: string; name: string; evidenceUrl: string } | null> {
  const bucketsToCheck = bucket === "extras" ? ["Extras", "Main"] : ["Main", "Extras"];
  for (const ghBucket of bucketsToCheck) {
    const rawUrl = `https://raw.githubusercontent.com/ScoopInstaller/${ghBucket}/master/bucket/${encodeURIComponent(name)}.json`;
    const manifest = await fetchVerifierJson<Record<string, unknown>>(rawUrl, 8_000);
    if (!manifest) continue;
    const urls: Array<string | null | undefined> = [
      typeof manifest.homepage === "string" ? manifest.homepage : undefined,
      typeof manifest.url === "string" ? manifest.url : undefined,
    ];
    if (manifest.checkver && typeof manifest.checkver === "object") {
      const cv = manifest.checkver as Record<string, unknown>;
      if (typeof cv.github === "string") urls.push(cv.github);
      if (typeof cv.url === "string") urls.push(cv.url);
    }
    if (manifest.architecture && typeof manifest.architecture === "object") {
      for (const archObj of Object.values(manifest.architecture as Record<string, unknown>)) {
        if (archObj && typeof archObj === "object") {
          const u = (archObj as Record<string, unknown>).url;
          if (typeof u === "string") urls.push(u);
          else if (Array.isArray(u)) urls.push(...u.filter((x): x is string => typeof x === "string"));
        }
      }
    }
    if (metadataMatchesSoftware(repoUrl, officialUrl, urls)) {
      return { bucket: ghBucket.toLowerCase(), name, evidenceUrl: rawUrl };
    }
  }
  return null;
}

export async function verifyWingetId(
  pkgId: string,
  repoUrl: string,
  officialUrl: string,
): Promise<{ id: string; evidenceUrl: string } | null> {
  const dot = pkgId.indexOf(".");
  if (dot <= 0 || dot >= pkgId.length - 1) return null;
  const publisher = pkgId.slice(0, dot);
  const pkgName = pkgId.slice(dot + 1);
  const apiUrl = `https://api.winget.run/v2/packages/${encodeURIComponent(publisher)}/${encodeURIComponent(pkgName)}`;
  const data = await fetchVerifierJson<{ Package?: { Id?: string; Latest?: Record<string, unknown> } }>(apiUrl, 8_000);
  const latest = data?.Package?.Latest;
  if (!data?.Package?.Id || !latest) return null;
  const urls: Array<string | null | undefined> = [
    typeof latest.Homepage === "string" ? latest.Homepage : undefined,
    typeof latest.PackageUrl === "string" ? latest.PackageUrl : undefined,
    typeof latest.PublisherUrl === "string" ? latest.PublisherUrl : undefined,
    typeof latest.LicenseUrl === "string" ? latest.LicenseUrl : undefined,
  ];
  if (metadataMatchesSoftware(repoUrl, officialUrl, urls)) {
    return {
      id: data.Package.Id,
      evidenceUrl: `https://winget.run/pkg/${encodeURIComponent(publisher)}/${encodeURIComponent(pkgName)}`,
    };
  }
  return null;
}

export async function searchWingetByName(
  repoUrl: string,
  officialUrl: string,
): Promise<{ id: string; evidenceUrl: string } | null> {
  const targetRepo = extractGithubOwnerRepo(repoUrl);
  if (!targetRepo) return null;
  const repoName = targetRepo.split("/")[1];
  if (!repoName || repoName.length < 2) return null;

  const searchUrl = `https://api.winget.run/v2/packages?query=${encodeURIComponent(repoName)}&take=5`;
  const data = await fetchVerifierJson<{
    Packages?: Array<{ Id?: string; Latest?: Record<string, unknown> }>;
  }>(searchUrl, 8_000);
  if (!Array.isArray(data?.Packages)) return null;

  for (const pkg of data.Packages) {
    const id = pkg.Id?.trim();
    const latest = pkg.Latest;
    if (!id || !latest || !isSafePackageId(id)) continue;
    const urls: Array<string | null | undefined> = [
      typeof latest.Homepage === "string" ? latest.Homepage : undefined,
      typeof latest.PackageUrl === "string" ? latest.PackageUrl : undefined,
      typeof latest.PublisherUrl === "string" ? latest.PublisherUrl : undefined,
      typeof latest.LicenseUrl === "string" ? latest.LicenseUrl : undefined,
    ];
    if (metadataMatchesSoftware(repoUrl, officialUrl, urls)) {
      const dot = id.indexOf(".");
      const pub = dot > 0 ? id.slice(0, dot) : "";
      const name = dot > 0 ? id.slice(dot + 1) : "";
      return {
        id,
        evidenceUrl:
          pub && name
            ? `https://winget.run/pkg/${encodeURIComponent(pub)}/${encodeURIComponent(name)}`
            : `https://winget.run/pkg/${encodeURIComponent(id)}`,
      };
    }
  }
  return null;
}

export async function verifyDockerImage(
  image: string,
  repoUrl: string,
): Promise<{ image: string; evidenceUrl: string } | null> {
  const targetRepo = extractGithubOwnerRepo(repoUrl);
  if (!targetRepo) return null;
  const clean = image.toLowerCase().replace(/:[^/]+$/, "");
  if (clean.startsWith("ghcr.io/")) {
    const ghcrRepo = clean.slice("ghcr.io/".length);
    if (ghcrRepo === targetRepo || ghcrRepo.startsWith(`${targetRepo}/`)) {
      return { image: clean, evidenceUrl: `https://github.com/${targetRepo}` };
    }
    return null;
  }
  if (clean.includes("/") && !clean.includes(".")) {
    const [ns, name] = clean.split("/");
    if (!ns || !name) return null;
    const hubUrl = `https://hub.docker.com/v2/repositories/${encodeURIComponent(ns)}/${encodeURIComponent(name)}/`;
    const meta = await fetchVerifierJson<{ description?: string; full_description?: string }>(hubUrl, 8_000);
    if (!meta) return null;
    const repoName = targetRepo.split("/")[1];
    if (
      name === repoName ||
      (meta.full_description && meta.full_description.toLowerCase().includes(targetRepo))
    ) {
      return { image: clean, evidenceUrl: `https://hub.docker.com/r/${ns}/${name}` };
    }
  }
  return null;
}

export async function verifySoftwareInstallChannels(
  input: { repositoryUrl: string; officialUrl: string; readme: string },
  opts?: {
    brewIndexes?: Partial<HomebrewRepoIndexes>;
    allowWingetSearch?: boolean;
    skipRemoteProbes?: boolean;
  },
): Promise<VerifiedChannelDraft[]> {
  const out = new Map<InstallManager, VerifiedChannelDraft>();
  const add = (draft: VerifiedChannelDraft) => {
    if (!out.has(draft.manager) && isSafePackageId(draft.packageId)) {
      out.set(draft.manager, draft);
    }
  };

  const repo = extractGithubOwnerRepo(input.repositoryUrl);
  if (repo) {
    const cask = opts?.brewIndexes?.cask?.get(repo);
    if (cask) {
      add({ manager: "brew_cask", packageId: cask.id, bucketOrTap: "", evidenceUrl: cask.evidenceUrl });
    }
    const formula = opts?.brewIndexes?.formula?.get(repo);
    if (formula) {
      add({ manager: "brew_formula", packageId: formula.id, bucketOrTap: "", evidenceUrl: formula.evidenceUrl });
    }
  }

  if (opts?.skipRemoteProbes) {
    return Array.from(out.values());
  }

  const cands = input.readme ? extractReadmeCandidates(input.readme) : { wingetIds: [], scoopApps: [], dockerImages: [] };

  for (const id of cands.wingetIds) {
    const verified = await verifyWingetId(id, input.repositoryUrl, input.officialUrl);
    if (verified) {
      add({ manager: "winget", packageId: verified.id, bucketOrTap: "", evidenceUrl: verified.evidenceUrl });
      break;
    }
  }
  if (!out.has("winget") && opts?.allowWingetSearch !== false) {
    const searched = await searchWingetByName(input.repositoryUrl, input.officialUrl);
    if (searched) {
      add({ manager: "winget", packageId: searched.id, bucketOrTap: "", evidenceUrl: searched.evidenceUrl });
    }
  }

  for (const sc of cands.scoopApps) {
    const verified = await verifyScoopCandidate(sc.bucket, sc.name, input.repositoryUrl, input.officialUrl);
    if (verified) {
      add({ manager: "scoop", packageId: verified.name, bucketOrTap: verified.bucket, evidenceUrl: verified.evidenceUrl });
      break;
    }
  }

  for (const img of cands.dockerImages) {
    const verified = await verifyDockerImage(img, input.repositoryUrl);
    if (verified) {
      add({ manager: "docker", packageId: verified.image, bucketOrTap: "", evidenceUrl: verified.evidenceUrl });
      break;
    }
  }

  return Array.from(out.values()).slice(0, 5);
}
