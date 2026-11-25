import { timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, ne, notInArray, or, sql } from "drizzle-orm";
import { PRESET_TAGS } from "@openpick/shared/software";
import { db, software, softwarePackages, tagsTable } from "./db.ts";
import {
  extractReadmeSnapshotUrl,
  fetchGithubReadme,
  fetchGithubReleasePackages,
  fetchLatestGithubReleaseTag,
  parseGithubRepo,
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
  return Array.from(new Set([...rows.map((r) => r.name), ...PRESET_TAGS]));
}

export async function ensureTagsInDictionary(tagNames: string[]) {
  const cleaned = Array.from(new Set(tagNames.map((t) => t.trim()).filter(Boolean)));
  if (!cleaned.length) return;
  for (const name of cleaned) {
    const presetIdx = (PRESET_TAGS as readonly string[]).indexOf(name);
    const sortOrder = presetIdx >= 0 ? (presetIdx + 1) * 10 : 200;
    await db()
      .insert(tagsTable)
      .values({ name, sortOrder })
      .onConflictDoNothing({ target: tagsTable.name });
  }
}

export async function upsertPackagesList(
  softwareId: number,
  version: string,
  packages: Array<{
    os: string;
    arch: string;
    format: string;
    fileName: string;
    sizeLabel: string;
    officialUrl: string;
    sha256: string;
  }>,
  options?: { replaceAll?: boolean },
) {
  if (!packages.length) return;
  await db().transaction(async (tx) => {
    for (const pkg of packages) {
      await tx
        .insert(softwarePackages)
        .values({
          softwareId,
          version,
          os: pkg.os,
          arch: pkg.arch,
          format: pkg.format,
          fileName: pkg.fileName,
          sizeLabel: pkg.sizeLabel,
          officialUrl: pkg.officialUrl,
          sha256: pkg.sha256,
        })
        .onConflictDoUpdate({
          target: [softwarePackages.softwareId, softwarePackages.version, softwarePackages.fileName],
          set: {
            os: pkg.os,
            arch: pkg.arch,
            format: pkg.format,
            sizeLabel: pkg.sizeLabel,
            officialUrl: pkg.officialUrl,
            ...(pkg.sha256 ? { sha256: pkg.sha256 } : {}),
            updatedAt: sql`now()`,
          },
        });
    }
    if (options?.replaceAll) {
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
  });
}

export async function recordPackageMirror(
  item: Pick<typeof software.$inferSelect, "id" | "version">,
  urls: { baiduUrl?: string; pan123Url?: string; xunleiUrl?: string },
  packages: ReadonlyArray<{ version: string; fileName: string; sha256: string }>,
) {
  const links = {
    ...(urls.baiduUrl ? { baiduUrl: urls.baiduUrl } : {}),
    ...(urls.pan123Url ? { pan123Url: urls.pan123Url } : {}),
    ...(urls.xunleiUrl ? { xunleiUrl: urls.xunleiUrl } : {}),
  };
  const latest = packages.filter((pkg) => pkg.version === item.version);
  const primaryHash = latest.find((pkg) => pkg.sha256)?.sha256;
  await db().transaction(async (tx) => {
    if (latest.length) {
      await tx
        .update(software)
        .set({
          ...links,
          ...(primaryHash ? { sha256: sql`coalesce(nullif(${software.sha256}, ''), ${primaryHash})` } : {}),
          updatedAt: sql`now()`,
        })
        .where(and(eq(software.id, item.id), eq(software.version, item.version)));
    }
    for (const pkg of packages) {
      await tx
        .update(softwarePackages)
        .set({ ...links, ...(pkg.sha256 ? { sha256: pkg.sha256 } : {}), updatedAt: sql`now()` })
        .where(
          and(
            eq(softwarePackages.softwareId, item.id),
            eq(softwarePackages.version, pkg.version),
            eq(softwarePackages.fileName, pkg.fileName),
          ),
        );
    }
  });
}

export async function clearBaiduMirror(softwareId: number, options?: { block?: boolean }) {
  await db().transaction(async (tx) => {
    await tx
      .update(software)
      .set({
        baiduUrl: "",
        ...(options?.block ? { baiduBlocked: true } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(software.id, softwareId));
    await tx
      .update(softwarePackages)
      .set({ baiduUrl: "", updatedAt: sql`now()` })
      .where(eq(softwarePackages.softwareId, softwareId));
  });
}

export async function syncPackagesForSoftware(
  item: typeof software.$inferSelect,
  options?: { targetTag?: string; checkLatest?: boolean },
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
  await upsertPackagesList(item.id, tag, packages, { replaceAll: !options?.targetTag });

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
    await db()
      .update(software)
      .set({
        version: tag,
        officialUrl: nextOfficialUrl,
        sha256: primaryPkg?.sha256 ?? "",
        baiduUrl: "",
        pan123Url: "",
        xunleiUrl: "",
        readme: nextReadme,
        readmeUpdatedAt: sql`now()`,
        ...(refreshedSnapshot ? { previewImageUrl: refreshedSnapshot } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(software.id, item.id));
  } else if (!item.sha256 && primaryPkg?.sha256) {
    await db()
      .update(software)
      .set({ sha256: primaryPkg.sha256, updatedAt: sql`now()` })
      .where(eq(software.id, item.id));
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
