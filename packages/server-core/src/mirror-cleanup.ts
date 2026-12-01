import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { MirrorProvider } from "@openpick/shared/software";
import type { MirrorCleanupJob } from "@openpick/shared/worker";
import { parseManagedMirrorFolder } from "./catalog-store.ts";
import { db, pgClient, software, softwarePackages } from "./db.ts";

export async function scheduleMirrorCleanup(providers: MirrorProvider[], slug?: string) {
  const client = pgClient();
  for (const provider of providers) {
    await client`
      INSERT INTO mirror_cleanup_jobs (software_id, provider)
      SELECT s.id, ${provider} FROM software s
      WHERE s.published AND s."mirrorVersions"->>${provider}::text = s.version
        AND coalesce(s."mirrorFolders"->>${provider}::text, '') <> ''
        AND (${slug ?? ""} = '' OR s.slug = ${slug ?? ""})
        AND (
          ${slug ?? ""} <> ''
          OR EXISTS (
            SELECT 1 FROM retired_mirror_folders r
            WHERE r.software_id = s.id AND r.provider = ${provider}
          )
          OR NOT EXISTS (
            SELECT 1 FROM mirror_cleanup_checked c
            WHERE c.software_id = s.id AND c.provider = ${provider} AND c.version = s.version
          )
        )
      ON CONFLICT DO NOTHING`;
  }
}

export async function hasMirrorCleanupJobs(provider: MirrorProvider) {
  const client = pgClient();
  const [job] = await client`SELECT 1 FROM mirror_cleanup_jobs WHERE provider = ${provider} AND available_at <= now() LIMIT 1`;
  return Boolean(job);
}

export async function claimMirrorCleanupJob(provider: MirrorProvider, slug?: string): Promise<MirrorCleanupJob | null> {
  const client = pgClient();
  const lease = randomUUID();
  const [claimed] = await client<{ software_id: number }[]>`
    WITH next AS (
      SELECT j.software_id FROM mirror_cleanup_jobs j JOIN software s ON s.id = j.software_id
      WHERE j.provider = ${provider} AND j.available_at <= now() AND (${slug ?? ""} = '' OR s.slug = ${slug ?? ""})
      ORDER BY EXISTS (SELECT 1 FROM retired_mirror_folders r WHERE r.software_id = j.software_id AND r.provider = j.provider) DESC,
        j.available_at, j.software_id
      LIMIT 1 FOR UPDATE OF j SKIP LOCKED
    )
    UPDATE mirror_cleanup_jobs j SET available_at = now() + interval '1 hour', lease_id = ${lease}, version = NULL
    FROM next WHERE j.software_id = next.software_id AND j.provider = ${provider}
    RETURNING j.software_id`;
  if (!claimed) return null;

  const id = claimed.software_id;
  const [item] = await db().select().from(software).where(eq(software.id, id));
  const folder = item?.mirrorFolders[provider] ?? "";
  const managed = parseManagedMirrorFolder(provider, folder);
  const shareUrl = item?.[`${provider}Url`];
  if (!item?.published || !managed || managed.slug !== item.slug || managed.version !== item.version ||
      item.mirrorVersions[provider] !== item.version || !shareUrl) {
    await finishMirrorCleanupJob(lease, []);
    return null;
  }
  const packageLinks = await db()
    .select({ version: softwarePackages.version, fileName: softwarePackages.fileName,
      url: softwarePackages[`${provider}Url`] })
    .from(softwarePackages).where(eq(softwarePackages.softwareId, id));
  const fileNames = packageLinks.filter((pkg) => pkg.version === item.version && pkg.url === shareUrl).map((pkg) => pkg.fileName);
  if (!fileNames.length) {
    await finishMirrorCleanupJob(lease, []);
    return null;
  }
  await client`UPDATE mirror_cleanup_jobs SET version = ${item.version} WHERE lease_id = ${lease}`;
  const retired = await client<{ path: string; version: string }[]>`SELECT path, version FROM retired_mirror_folders
    WHERE software_id = ${id} AND provider = ${provider}`;
  return {
    lease, id, slug: item.slug, provider, version: item.version, folder, root: managed.root, shareUrl, fileNames,
    protectedVersions: [...new Set(packageLinks.filter((pkg) => pkg.url).map((pkg) => pkg.version))],
    retiredVersions: retired.filter((entry) => {
      const path = parseManagedMirrorFolder(provider, entry.path);
      return path?.root === managed.root && path.slug === item.slug && path.version === entry.version;
    }).map((entry) => entry.version),
  };
}

export async function isMirrorCleanupCurrent(job: Pick<MirrorCleanupJob, "lease" | "id" | "provider" | "version" | "folder" | "shareUrl">, oldVersion: string) {
  const client = pgClient();
  const [lease] = await client`SELECT 1 FROM mirror_cleanup_jobs WHERE software_id = ${job.id} AND provider = ${job.provider}
    AND lease_id = ${job.lease} AND available_at > now()`;
  if (!lease || oldVersion === job.version) return false;
  const [active] = await client`SELECT 1 FROM software WHERE id = ${job.id} AND published AND version = ${job.version}
    AND "mirrorVersions"->>${job.provider}::text = ${job.version}
    AND "mirrorFolders"->>${job.provider}::text = ${job.folder}
    AND to_jsonb(software)->>(${job.provider}::text || 'Url') = ${job.shareUrl}
    AND NOT EXISTS (
      SELECT 1 FROM software_packages p WHERE p."softwareId" = software.id AND p.version = ${oldVersion}
        AND coalesce(to_jsonb(p)->>(${job.provider}::text || 'Url'), '') <> ''
    )`;
  return Boolean(active);
}

export async function finishMirrorCleanupJob(lease: string, retiredVersions: string[]) {
  const client = pgClient();
  await client.begin(async (tx) => {
    const [job] = await tx<{ software_id: number; provider: MirrorProvider; version: string | null }[]>`
      DELETE FROM mirror_cleanup_jobs WHERE lease_id = ${lease} RETURNING software_id, provider, version`;
    if (job && retiredVersions.length) {
      await tx`INSERT INTO mirror_cleanup_history (software_id, provider, version)
        SELECT ${job.software_id}, ${job.provider}, unnest(${retiredVersions}::text[])
        ON CONFLICT (software_id, provider, version) DO UPDATE SET checked_at = now()`;
      await tx`DELETE FROM retired_mirror_folders WHERE software_id = ${job.software_id} AND provider = ${job.provider}
        AND version = ANY(${retiredVersions}::text[])`;
    }
    if (job?.version && retiredVersions.length < 20) {
      await tx`INSERT INTO mirror_cleanup_checked (software_id, provider, version)
        VALUES (${job.software_id}, ${job.provider}, ${job.version})
        ON CONFLICT (software_id, provider) DO UPDATE SET version = excluded.version, checked_at = now()`;
    }
  });
}
