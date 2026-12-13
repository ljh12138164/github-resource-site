import { timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { type MirrorProvider, type MirrorVersions } from "@openpick/shared/software";
import { CANONICAL_TAGS, isCanonicalTag, normalizeTagName } from "@openpick/shared/taxonomy-i18n";
import { selectMirrorPackages } from "@openpick/shared/mirror-packages";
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

export const mirrorUrlColumns = {
  baidu: software.baiduUrl,
  xunlei: software.xunleiUrl,
};

export function mirrorNeedsSync(provider: MirrorProvider) {
  const outdated = or(
    eq(mirrorUrlColumns[provider], ""),
    sql`coalesce(${software.mirrorVersions}->>${provider}::text, ${software.version}) <> ${software.version}`,
  );
  if (provider !== "baidu") return outdated;
  return and(
    outdated,
    eq(software.baiduBlocked, false),
    or(isNull(software.baiduRejectedVersion), ne(software.baiduRejectedVersion, software.version)),
  );
}

export function parseManagedMirrorFolder(provider: MirrorProvider, folder: string) {
  const base = provider === "baidu" ? "/apps/bypy/" : "/";
  if (!folder.startsWith(base)) return null;
  const [root, slug, version, extra] = folder.slice(base.length).split("/");
  if (extra !== undefined || !root || !slug || !version ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(root) ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/.test(version) ||
      root !== "oss-index") {
    return null;
  }
  return { root, slug, version };
}

export async function upsertPackagesList(
  softwareId: number,
  version: string,
  packages: CatalogPackage[],
  options?: { replaceAll?: boolean },
) {
  if (!packages.length) return;
  await db().transaction((tx) => writePackages(tx, softwareId, version, packages, options?.replaceAll));
}

async function writePackages(
  tx: CatalogTransaction,
  softwareId: number,
  version: string,
  packages: CatalogPackage[],
  replaceAll?: boolean,
) {
  if (!packages.length) return;
  for (const pkg of packages) {
    const detectedArch = classifyReleaseAsset(pkg.fileName, pkg.os)?.arch;
    const arch = detectedArch === "arm32" || detectedArch === "x86" ? detectedArch : pkg.arch;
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
      })
      .onConflictDoUpdate({
        target: [softwarePackages.softwareId, softwarePackages.version, softwarePackages.fileName],
        set: {
          os: pkg.os,
          arch,
          format: pkg.format,
          sizeLabel: pkg.sizeLabel,
          officialUrl: pkg.officialUrl,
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
  options?: { releaseChanged?: boolean; replaceAll?: boolean },
): Promise<boolean> {
  if (!packages.length) return false;
  return db().transaction(async (tx) => {
    const [current] = await tx.select().from(software).where(eq(software.id, item.id)).for("update");
    if (!current || current.version !== item.version) return false;
    await writePackages(tx, item.id, version, packages, options?.replaceAll);
    if (options?.releaseChanged && version !== current.version) {
      const mirrorVersions: MirrorVersions = { ...current.mirrorVersions };
      if (current.baiduUrl) mirrorVersions.baidu ??= current.version;
      if (current.xunleiUrl) mirrorVersions.xunlei ??= current.version;
      await tx.update(software).set({
        ...update,
        version,
        mirrorVersions,
        ...(update.readme !== undefined ? { readmeUpdatedAt: sql`now()` } : {}),
        ...(update.releaseNotes !== undefined || update.releaseNotesSummary !== undefined
          ? { releaseNotesVersion: version, releaseNotesUpdatedAt: sql`now()` }
          : {}),
        updatedAt: sql`now()`,
      }).where(eq(software.id, item.id));
    } else if (!current.sha256 && update.sha256) {
      await tx.update(software).set({ sha256: update.sha256, updatedAt: sql`now()` }).where(eq(software.id, item.id));
    }
    return true;
  });
}

export async function recordPackageMirror(
  item: Pick<typeof software.$inferSelect, "id" | "version">,
  urls: { baiduUrl?: string; xunleiUrl?: string },
  packages: ReadonlyArray<{ version: string; fileName: string; sha256: string }>,
  options?: { managedFolder?: string; allowHistorical?: boolean },
) {
  const managedFolder = options?.managedFolder;
  const links = {
    ...(urls.baiduUrl ? { baiduUrl: urls.baiduUrl } : {}),
    ...(urls.xunleiUrl ? { xunleiUrl: urls.xunleiUrl } : {}),
  };
  if (Object.keys(links).length === 0 || packages.length === 0 ||
      (!options?.allowHistorical && packages.some((pkg) => pkg.version !== item.version))) {
    return false;
  }
  const mirrorVersions: MirrorVersions = {
    ...(urls.baiduUrl ? { baidu: item.version } : {}),
    ...(urls.xunleiUrl ? { xunlei: item.version } : {}),
  };
  const primaryHash = packages.find((pkg) => pkg.version === item.version && pkg.sha256)?.sha256;
  return db().transaction(async (tx) => {
    const [current] = await tx.select().from(software)
      .where(and(eq(software.id, item.id), eq(software.version, item.version))).for("update");
    if (!current) return false;
    const currentPackages = await tx.select({
      fileName: softwarePackages.fileName, sha256: softwarePackages.sha256, os: softwarePackages.os,
      arch: softwarePackages.arch, version: softwarePackages.version, sizeLabel: softwarePackages.sizeLabel,
    })
      .from(softwarePackages).where(and(eq(softwarePackages.softwareId, item.id),
        inArray(softwarePackages.version, [...new Set(packages.map((pkg) => pkg.version))])));
    const packageHashes = new Map(currentPackages.map((pkg) => [JSON.stringify([pkg.version, pkg.fileName]), pkg.sha256]));
    const uploadedNames = new Set(packages.map((pkg) => pkg.fileName));
    if (packages.some((pkg) => {
      const expected = packageHashes.get(JSON.stringify([pkg.version, pkg.fileName]));
      return expected === undefined || Boolean(expected && expected.toLowerCase() !== pkg.sha256.toLowerCase());
    }) || (managedFolder && selectMirrorPackages(currentPackages).some((pkg) => !uploadedNames.has(pkg.fileName)))) {
      return false;
    }
    const mirrorFolders = { ...current.mirrorFolders };
    for (const [provider, version] of Object.entries(mirrorVersions) as [MirrorProvider, string][]) {
      const folder = managedFolder ? parseManagedMirrorFolder(provider, managedFolder) : null;
      const oldPath = mirrorFolders[provider];
      const oldVersion = current.mirrorVersions[provider];
      if (managedFolder && folder?.slug === current.slug && folder.version === version) {
        if (oldPath && oldVersion && oldVersion !== version && oldPath !== managedFolder) {
          await tx.execute(sql`
            INSERT INTO retired_mirror_folders (software_id, provider, path, version)
            VALUES (${item.id}, ${provider}, ${oldPath}, ${oldVersion})
            ON CONFLICT (provider, path) DO UPDATE SET retired_at = now()
            WHERE retired_mirror_folders.software_id = excluded.software_id
          `);
        }
        await tx.execute(sql`DELETE FROM retired_mirror_folders WHERE software_id = ${item.id}
          AND provider = ${provider} AND path = ${managedFolder}`);
        if (current.published && (oldVersion !== version || oldPath !== managedFolder)) {
          await tx.execute(sql`
            INSERT INTO mirror_cleanup_jobs (software_id, provider)
            VALUES (${item.id}, ${provider})
            ON CONFLICT (software_id, provider) DO NOTHING
          `);
        }
        mirrorFolders[provider] = managedFolder;
      } else if (current.mirrorVersions[provider] !== version) {
        delete mirrorFolders[provider];
      }
    }
    if (packages.some((pkg) => pkg.version === item.version)) {
      await tx.update(software).set({
        ...links,
        ...(links.baiduUrl ? { baiduRejectedVersion: null } : {}),
        mirrorFolders,
        mirrorVersions: sql`${software.mirrorVersions} || ${JSON.stringify(mirrorVersions)}::jsonb`,
        ...(primaryHash ? { sha256: sql`coalesce(nullif(${software.sha256}, ''), ${primaryHash})` } : {}),
        updatedAt: sql`now()`,
      }).where(eq(software.id, item.id));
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
    return true;
  });
}

export async function clearBaiduMirror(
  softwareId: number,
  options?: { block?: boolean; failedVersion?: string; checkedUrl?: string },
) {
  await db().transaction(async (tx) => {
    const [current] = await tx.select().from(software).where(eq(software.id, softwareId)).for("update");
    if (!current || (options?.checkedUrl && options.checkedUrl !== current.baiduUrl)) return;
    if (options?.failedVersion) {
      if (current.version !== options.failedVersion) return;
      if (current.baiduUrl && (current.mirrorVersions.baidu ?? current.version) === current.version) return;
      await tx.update(software).set({ baiduRejectedVersion: options.failedVersion, updatedAt: sql`now()` })
        .where(eq(software.id, softwareId));
      return;
    }
    await tx
      .update(software)
      .set({
        baiduUrl: "",
        mirrorVersions: sql`${software.mirrorVersions} - 'baidu'`,
        mirrorFolders: sql`${software.mirrorFolders} - 'baidu'`,
        ...(options?.block && (current.mirrorVersions.baidu ?? current.version) === current.version
          ? { baiduBlocked: true } : {}),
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
    await storeReleasePackages(item, tag, packages, {
      officialUrl: nextOfficialUrl,
      sha256: primaryPkg?.sha256 ?? "",
      readme: nextReadme,
      ...(refreshedSnapshot ? { previewImageUrl: refreshedSnapshot } : {}),
    }, { releaseChanged: true, replaceAll: true });
  } else {
    await storeReleasePackages(item, tag, packages, { sha256: primaryPkg?.sha256 }, { replaceAll: !options?.targetTag });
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
