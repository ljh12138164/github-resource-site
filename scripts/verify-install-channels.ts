import { desc, eq, sql } from "drizzle-orm";
import { closeDb, db, software, softwareInstallChannels } from "@openpick/server-core/db";
import {
  buildHomebrewRepoIndex,
  buildInstallCommand,
  extractGithubOwnerRepo,
  extractReadmeCandidates,
  isSafePackageId,
  searchWingetByName,
  verifyDockerImage,
  verifyScoopCandidate,
  verifyWingetId,
} from "@openpick/server-core/install-channels";
import type { InstallManager } from "@openpick/shared/software";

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
