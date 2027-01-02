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
