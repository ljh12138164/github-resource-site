import { desc, eq, sql } from "drizzle-orm";
import { closeDb, db, software, softwareInstallChannels } from "@openpick/server-core/db";
import {
  buildInstallCommand,
  extractGithubOwnerRepo,
  extractReadmeCandidates,
  isSafePackageId,
  metadataMatchesSoftware,
} from "@openpick/server-core/install-channels";
import type { InstallManager } from "@openpick/shared/software";

const UA = "OpenPick-ChannelVerifier/1.0 (+https://software.ljhboard.cn)";

async function fetchJson<T>(url: string, timeoutMs = 15_000): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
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

async function upsertChannel(row: {
  softwareId: number;
  manager: InstallManager;
  packageId: string;
  bucketOrTap?: string;
  evidenceUrl: string;
}) {
  if (!isSafePackageId(row.packageId)) return;
  const bucket = row.bucketOrTap ?? "";
  const command = buildInstallCommand(row.manager, row.packageId, bucket);
  const now = new Date().toISOString();
  await db()
    .insert(softwareInstallChannels)
    .values({
      softwareId: row.softwareId,
      manager: row.manager,
      packageId: row.packageId,
      bucketOrTap: bucket,
      command,
      verified: true,
      verifyStatus: "verified",
      evidenceUrl: row.evidenceUrl,
      verifiedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [softwareInstallChannels.softwareId, softwareInstallChannels.manager],
      set: {
        packageId: sql`excluded.package_id`,
        bucketOrTap: sql`excluded.bucket_or_tap`,
        command: sql`excluded.command`,
        verified: true,
        verifyStatus: "verified",
        evidenceUrl: sql`excluded.evidence_url`,
        verifiedAt: sql`excluded.verified_at`,
        updatedAt: sql`excluded.updated_at`,
      },
    });
}

async function buildHomebrewRepoIndex(
  kind: "cask" | "formula",
): Promise<Map<string, { id: string; evidenceUrl: string }>> {
  const url =
    kind === "cask"
      ? "https://formulae.brew.sh/api/cask.json"
      : "https://formulae.brew.sh/api/formula.json";
  const raw = await fetchJson<Array<Record<string, unknown>>>(url, 30_000);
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

async function verifyScoopCandidate(
  bucket: string,
  name: string,
  repoUrl: string,
  officialUrl: string,
): Promise<{ bucket: string; name: string; evidenceUrl: string } | null> {
  const bucketsToCheck = bucket === "extras" ? ["Extras", "Main"] : ["Main", "Extras"];
  for (const ghBucket of bucketsToCheck) {
    const rawUrl = `https://raw.githubusercontent.com/ScoopInstaller/${ghBucket}/master/bucket/${encodeURIComponent(name)}.json`;
    const manifest = await fetchJson<Record<string, unknown>>(rawUrl, 8_000);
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

async function verifyWingetId(
  pkgId: string,
  repoUrl: string,
  officialUrl: string,
): Promise<{ id: string; evidenceUrl: string } | null> {
  const dot = pkgId.indexOf(".");
  if (dot <= 0 || dot >= pkgId.length - 1) return null;
  const publisher = pkgId.slice(0, dot);
  const pkgName = pkgId.slice(dot + 1);
  const apiUrl = `https://api.winget.run/v2/packages/${encodeURIComponent(publisher)}/${encodeURIComponent(pkgName)}`;
  const data = await fetchJson<{ Package?: { Id?: string; Latest?: Record<string, unknown> } }>(apiUrl, 8_000);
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

async function searchWingetByName(
  repoUrl: string,
  officialUrl: string,
): Promise<{ id: string; evidenceUrl: string } | null> {
  const ownerRepo = extractGithubOwnerRepo(repoUrl);
  if (!ownerRepo) return null;
  const repoName = ownerRepo.split("/")[1];
  if (!repoName || repoName.length < 2) return null;
  const searchUrl = `https://api.winget.run/v2/packages?query=${encodeURIComponent(repoName)}&take=5`;
  const data = await fetchJson<{
    Packages?: Array<{ Id?: string; Latest?: Record<string, unknown> }>;
  }>(searchUrl, 8_000);
  if (!Array.isArray(data?.Packages)) return null;
  for (const pkg of data.Packages) {
    const id = pkg?.Id?.trim();
    const latest = pkg?.Latest;
    if (!id || !latest || !isSafePackageId(id)) continue;
    const urls: Array<string | null | undefined> = [
      typeof latest.Homepage === "string" ? latest.Homepage : undefined,
      typeof latest.PackageUrl === "string" ? latest.PackageUrl : undefined,
      typeof latest.PublisherUrl === "string" ? latest.PublisherUrl : undefined,
      typeof latest.LicenseUrl === "string" ? latest.LicenseUrl : undefined,
    ];
    if (metadataMatchesSoftware(repoUrl, officialUrl, urls)) {
      const dot = id.indexOf(".");
      const pub = dot > 0 ? id.slice(0, dot) : id;
      const name = dot > 0 ? id.slice(dot + 1) : "";
      return {
        id,
        evidenceUrl: name
          ? `https://winget.run/pkg/${encodeURIComponent(pub)}/${encodeURIComponent(name)}`
          : `https://winget.run/pkg/${encodeURIComponent(id)}`,
      };
    }
  }
  return null;
}

async function verifyDockerImage(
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
    const meta = await fetchJson<{ description?: string; full_description?: string }>(hubUrl, 8_000);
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

async function main() {
  const limit = Number.parseInt(process.env.VERIFY_LIMIT ?? "0", 10) || 0;
  const skipRemoteProbes = process.env.VERIFY_BREW_ONLY === "1";
  const wingetSearchLimit = Number.parseInt(process.env.VERIFY_WINGET_SEARCH_LIMIT ?? "250", 10) || 250;

  const rows = await db()
    .select({
      id: software.id,
      slug: software.slug,
      name: software.name,
      repositoryUrl: software.repositoryUrl,
      officialUrl: software.officialUrl,
      readme: software.readme,
      stars: software.stars,
    })
    .from(software)
    .where(eq(software.published, true))
    .orderBy(desc(software.stars));

  const targetRows = limit > 0 ? rows.slice(0, limit) : rows;
  console.log(`Loaded ${targetRows.length} published software entries.`);

  const counts = { brew_cask: 0, brew_formula: 0, scoop: 0, winget: 0, docker: 0 };

  // 1. Homebrew Cask (sequential to keep peak RAM low)
  const caskIndex = await buildHomebrewRepoIndex("cask");
  console.log(`Indexed ${caskIndex.size} GitHub repos from Homebrew Cask.`);
  for (const row of targetRows) {
    const repo = extractGithubOwnerRepo(row.repositoryUrl);
    const match = repo ? caskIndex.get(repo) : undefined;
    if (match) {
      await upsertChannel({
        softwareId: row.id,
        manager: "brew_cask",
        packageId: match.id,
        evidenceUrl: match.evidenceUrl,
      });
      counts.brew_cask++;
    }
  }
  caskIndex.clear();

  // 2. Homebrew Formula
  const formulaIndex = await buildHomebrewRepoIndex("formula");
  console.log(`Indexed ${formulaIndex.size} GitHub repos from Homebrew Formula.`);
  for (const row of targetRows) {
    const repo = extractGithubOwnerRepo(row.repositoryUrl);
    const match = repo ? formulaIndex.get(repo) : undefined;
    if (match) {
      await upsertChannel({
        softwareId: row.id,
        manager: "brew_formula",
        packageId: match.id,
        evidenceUrl: match.evidenceUrl,
      });
      counts.brew_formula++;
    }
  }
  formulaIndex.clear();

  if (!skipRemoteProbes) {
    // 3. README-discovered Winget, Scoop, and Docker candidates (strictly verified against official registries)
    const wingetMatchedIds = new Set<number>();
    for (const row of targetRows) {
      if (!row.readme) continue;
      const cands = extractReadmeCandidates(row.readme);

      for (const id of cands.wingetIds) {
        const verified = await verifyWingetId(id, row.repositoryUrl, row.officialUrl);
        if (verified) {
          await upsertChannel({
            softwareId: row.id,
            manager: "winget",
            packageId: verified.id,
            evidenceUrl: verified.evidenceUrl,
          });
          wingetMatchedIds.add(row.id);
          counts.winget++;
          break;
        }
      }

      for (const sc of cands.scoopApps) {
        const verified = await verifyScoopCandidate(sc.bucket, sc.name, row.repositoryUrl, row.officialUrl);
        if (verified) {
          await upsertChannel({
            softwareId: row.id,
            manager: "scoop",
            packageId: verified.name,
            bucketOrTap: verified.bucket,
            evidenceUrl: verified.evidenceUrl,
          });
          counts.scoop++;
          break;
        }
      }

      for (const img of cands.dockerImages) {
        const verified = await verifyDockerImage(img, row.repositoryUrl);
        if (verified) {
          await upsertChannel({
            softwareId: row.id,
            manager: "docker",
            packageId: verified.image,
            evidenceUrl: verified.evidenceUrl,
          });
          counts.docker++;
          break;
        }
      }
    }

    // 4. Winget name-search fallback (strictly gated by official metadata repo/host match)
    let searched = 0;
    for (const row of targetRows) {
      if (searched >= wingetSearchLimit) break;
      if (wingetMatchedIds.has(row.id)) continue;
      searched++;
      const verified = await searchWingetByName(row.repositoryUrl, row.officialUrl);
      if (verified) {
        await upsertChannel({
          softwareId: row.id,
          manager: "winget",
          packageId: verified.id,
          evidenceUrl: verified.evidenceUrl,
        });
        wingetMatchedIds.add(row.id);
        counts.winget++;
      }
    }
  }

  console.log("Verification complete:", counts);
}

try {
  await main();
} finally {
  await closeDb();
}
