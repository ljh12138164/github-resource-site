import { timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, ne, notInArray, or, sql } from "drizzle-orm";
import { verifyReleasePackageEvidence } from "@openpick/shared/release-packages";
import { extractExplicitSupportedOs } from "@openpick/shared/selection";
import { CANONICAL_TAGS, isCanonicalTag, normalizeTagName } from "@openpick/shared/taxonomy-i18n";
import { db, software, softwarePackages, tagsTable } from "./db.ts";
import {
  classifyReleaseAsset,
  extractReadmeSnapshotUrl,
  fetchGithubReadme,
  fetchGithubReleasePackages,
  fetchLatestGithubReleaseTag,
  parseGithubRepo,
  type ParsedReleaseAsset,
} from "./github.ts";

export function verifyBearerToken(token: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const actualBytes = Buffer.from(token);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export async function getDictionaryTagNames(): Promise<string[]> {
  const rows = await db()
    .select({ name: tagsTable.name })
    .from(tagsTable)
    .orderBy(asc(tagsTable.sortOrder), asc(tagsTable.id));
  const canonicalFromDb = rows.map((r) => r.name).filter((name) => isCanonicalTag(name));
  return Array.from(new Set([...canonicalFromDb, ...CANONICAL_TAGS]));
}

export async function ensureTagsInDictionary(tagNames: string[]) {
  const cleaned = Array.from(
    new Set(tagNames.map((t) => normalizeTagName(t)).filter((t): t is NonNullable<typeof t> => t !== null)),
  );
  if (!cleaned.length) return;
  for (const name of cleaned) {
    const idx = CANONICAL_TAGS.indexOf(name);
    const sortOrder = idx >= 0 ? (idx + 1) * 10 : 900;
    await db()
      .insert(tagsTable)
      .values({ name, sortOrder })
      .onConflictDoNothing({ target: tagsTable.name });
  }
}

type CatalogTransaction = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0];
type CatalogPackage = Pick<ParsedReleaseAsset, "os" | "arch" | "format" | "fileName" | "sizeLabel" | "officialUrl" | "sha256">;

export async function upsertPackagesList(
  softwareId: number,
  version: string,
  packages: CatalogPackage[],
  options?: { replaceAll?: boolean; repositoryUrl?: string },
) {
  if (!packages.length) return;
  await db().transaction((tx) =>
    writePackages(tx, softwareId, version, packages, options?.replaceAll, options?.repositoryUrl),
  );
}

export async function writePackages(
  tx: CatalogTransaction,
  softwareId: number,
  version: string,
  packages: CatalogPackage[],
  replaceAll?: boolean,
  knownRepositoryUrl?: string,
) {
  if (!packages.length) return;
  let repositoryUrl = knownRepositoryUrl;
  if (!repositoryUrl) {
    const [row] = await tx
      .select({ repositoryUrl: software.repositoryUrl })
      .from(software)
      .where(eq(software.id, softwareId))
      .limit(1);
    repositoryUrl = row?.repositoryUrl ?? "";
  }
  for (const pkg of packages) {
    const detectedArch = classifyReleaseAsset(pkg.fileName, pkg.os)?.arch;
    const arch = detectedArch === "arm32" || detectedArch === "x86" ? detectedArch : pkg.arch;
    // Compute verification strictly from DB repositoryUrl; never trust remote client flags.
    const verified = verifyReleasePackageEvidence(repositoryUrl, version, {
      version,
      os: pkg.os,
      arch,
      format: pkg.format,
      fileName: pkg.fileName,
      officialUrl: pkg.officialUrl,
      sha256: pkg.sha256,
    });
    await tx
      .insert(softwarePackages)
      .values({
        softwareId,
        version,
        os: pkg.os,
        arch,
        format: pkg.format,
        fileName: pkg.fileName,
        sizeLabel: pkg.sizeLabel,
        officialUrl: pkg.officialUrl,
        sha256: pkg.sha256,
        verifiedRepoUrl: verified.verifiedRepoUrl,
        verifiedArch: verified.verifiedArch,
      })
      .onConflictDoUpdate({
        target: [softwarePackages.softwareId, softwarePackages.version, softwarePackages.fileName],
        set: {
          os: pkg.os,
          arch,
          format: pkg.format,
          sizeLabel: pkg.sizeLabel,
          officialUrl: pkg.officialUrl,
          verifiedRepoUrl: verified.verifiedRepoUrl,
          verifiedArch: verified.verifiedArch,
          ...(pkg.sha256 ? { sha256: pkg.sha256 } : {}),
          updatedAt: sql`now()`,
        },
      });
  }
  if (replaceAll) {
    const keepFileNames = packages.map((pkg) => pkg.fileName);
    await tx
      .delete(softwarePackages)
      .where(
        and(
          eq(softwarePackages.softwareId, softwareId),
          or(ne(softwarePackages.version, version), notInArray(softwarePackages.fileName, keepFileNames)),
        ),
      );
  }
}

function buildPackageContentSignature(
  repositoryUrl: string,
  version: string,
  rows: ReadonlyArray<{
    os: string;
    arch: string;
    format: string;
    fileName: string;
    sizeLabel: string;
    officialUrl: string;
    sha256: string;
    verifiedRepoUrl: string | null;
    verifiedArch: string | null;
  }>,
): string {
  const norm = rows
    .filter((r) => verifyReleasePackageEvidence(repositoryUrl, version, { version, ...r }).validSource)
    .map((r) =>
      JSON.stringify([
        r.os,
        r.verifiedArch ?? "",
        r.format.toLowerCase(),
        r.fileName,
        r.sizeLabel,
        r.officialUrl,
        r.sha256.trim().toLowerCase(),
      ]),
    )
    .sort();
  return norm.join("\n");
}

export async function storeReleasePackages(
  item: Pick<typeof software.$inferSelect, "id" | "version">,
  version: string,
  packages: CatalogPackage[],
  update: Partial<
    Pick<
      typeof software.$inferInsert,
      "officialUrl" | "sha256" | "readme" | "previewImageUrl" | "releaseNotes" | "releaseNotesSummary" | "releaseNotesVersion"
    >
  >,
  options?: { releaseChanged?: boolean; replaceAll?: boolean; packagesComplete?: boolean; packagesCheckedAt?: string },
): Promise<boolean> {
  if (!packages.length) return false;
  return db().transaction(async (tx) => {
    const [current] = await tx.select().from(software).where(eq(software.id, item.id)).for("update");
    if (!current || current.version !== item.version) return false;
    const prevRows = await tx
      .select({
        os: softwarePackages.os,
        arch: softwarePackages.arch,
        format: softwarePackages.format,
        fileName: softwarePackages.fileName,
        sizeLabel: softwarePackages.sizeLabel,
        officialUrl: softwarePackages.officialUrl,
        sha256: softwarePackages.sha256,
        verifiedRepoUrl: softwarePackages.verifiedRepoUrl,
        verifiedArch: softwarePackages.verifiedArch,
      })
      .from(softwarePackages)
      .where(and(eq(softwarePackages.softwareId, item.id), eq(softwarePackages.version, current.version)));
    const prevSig = buildPackageContentSignature(current.repositoryUrl, current.version, prevRows);

    await writePackages(tx, item.id, version, packages, options?.replaceAll, current.repositoryUrl);

    const nextRows = await tx
      .select({
        os: softwarePackages.os,
        arch: softwarePackages.arch,
        format: softwarePackages.format,
        fileName: softwarePackages.fileName,
        sizeLabel: softwarePackages.sizeLabel,
        officialUrl: softwarePackages.officialUrl,
        sha256: softwarePackages.sha256,
        verifiedRepoUrl: softwarePackages.verifiedRepoUrl,
        verifiedArch: softwarePackages.verifiedArch,
      })
      .from(softwarePackages)
      .where(and(eq(softwarePackages.softwareId, item.id), eq(softwarePackages.version, version)));
    const nextSig = buildPackageContentSignature(current.repositoryUrl, version, nextRows);
    const packagesChanged = prevSig !== nextSig;
    const verifiedOsList = nextRows
      .filter((r) => verifyReleasePackageEvidence(current.repositoryUrl, version, { version, ...r }).validSource)
      .map((r) => r.os);
    const recomputedOs = extractExplicitSupportedOs(current.platform, verifiedOsList);
    const supportedOsPatch = recomputedOs.length > 0 ? { supportedOs: recomputedOs } : {};

    const completePatch =
      options?.packagesComplete === true
        ? {
            packagesCheckedVersion: version,
            packagesCheckedAt: options.packagesCheckedAt ?? new Date().toISOString(),
          }
        : {
            packagesCheckedVersion: null,
            packagesCheckedAt: null,
          };
    if (options?.releaseChanged && version !== current.version) {
      await tx.update(software).set({
        ...update,
        ...completePatch,
        ...supportedOsPatch,
        version,
        contentModifiedAt: sql`now()`,
        ...(update.readme !== undefined ? { readmeUpdatedAt: sql`now()` } : {}),
        ...(update.releaseNotes !== undefined || update.releaseNotesSummary !== undefined
          ? { releaseNotesVersion: version, releaseNotesUpdatedAt: sql`now()` }
          : {}),
        updatedAt: sql`now()`,
      }).where(eq(software.id, item.id));
    } else if (!current.sha256 && update.sha256) {
      await tx.update(software).set({
        sha256: update.sha256,
        ...completePatch,
        ...supportedOsPatch,
        ...(packagesChanged ? { contentModifiedAt: sql`now()` } : {}),
        updatedAt: sql`now()`,
      }).where(eq(software.id, item.id));
    } else {
      await tx
        .update(software)
        .set({
          ...completePatch,
          ...supportedOsPatch,
          ...(packagesChanged ? { contentModifiedAt: sql`now()` } : {}),
        })
        .where(eq(software.id, item.id));
    }
    return true;
  });
}

export async function syncPackagesForSoftware(
  item: typeof software.$inferSelect,
  options?: {
    targetTag?: string;
    checkLatest?: boolean;
    acceptPackages?: (tag: string, packages: ParsedReleaseAsset[]) => boolean;
  },
) {
  let targetVersion = options?.targetTag?.trim() || "";
  let isNewLatestRelease = false;

  if (!targetVersion && options?.checkLatest !== false) {
    try {
      const latestTag = await fetchLatestGithubReleaseTag(item.repositoryUrl);
      targetVersion = latestTag;
      if (latestTag && latestTag !== item.version) {
        isNewLatestRelease = true;
      }
    } catch {
      targetVersion = item.version;
    }
  }
  if (!targetVersion) targetVersion = item.version;

  const { tag, packages } = await fetchGithubReleasePackages(item.repositoryUrl, targetVersion, item.platform);
  if (options?.acceptPackages && !options.acceptPackages(tag, packages)) return [];
  const primaryPkg =
    packages.find((p) => p.os === "Windows" && p.arch === "x64" && p.sha256) ??
    packages.find((p) => Boolean(p.sha256));

  if (isNewLatestRelease) {
    const parsedRepo = parseGithubRepo(item.repositoryUrl);
    const nextOfficialUrl = parsedRepo
      ? `https://github.com/${parsedRepo.owner}/${parsedRepo.repo}/releases/tag/${encodeURIComponent(tag)}`
      : item.officialUrl;
    let nextReadme = item.readme;
    try {
      nextReadme = (await fetchGithubReadme(item.repositoryUrl)).readme;
    } catch {
      // Preserve existing README if transient GitHub error occurs.
    }
    const refreshedSnapshot = extractReadmeSnapshotUrl(nextReadme, item.repositoryUrl);
    const packagesComplete = packages.length < 200;
    await storeReleasePackages(item, tag, packages, {
      officialUrl: nextOfficialUrl,
      sha256: primaryPkg?.sha256 ?? "",
      readme: nextReadme,
      ...(refreshedSnapshot ? { previewImageUrl: refreshedSnapshot } : {}),
    }, { releaseChanged: true, replaceAll: true, packagesComplete });
  } else {
    const packagesComplete = packages.length < 200;
    await storeReleasePackages(item, tag, packages, { sha256: primaryPkg?.sha256 }, { replaceAll: !options?.targetTag, packagesComplete });
  }

  return db()
    .select()
    .from(softwarePackages)
    .where(eq(softwarePackages.softwareId, item.id))
    .orderBy(
      desc(softwarePackages.version),
      asc(softwarePackages.os),
      asc(softwarePackages.arch),
      asc(softwarePackages.fileName),
    );
}
