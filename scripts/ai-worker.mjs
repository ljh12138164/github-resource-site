import { asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { ensureTagsInDictionary, getDictionaryTagNames, syncPackagesForSoftware } from "../server/catalog.ts";
import { closeDb, db, software, softwarePackages } from "../server/db.ts";
import {
  discoverGithubSoftwareCandidates,
  fetchGithubReadme,
  fetchLatestGithubReleaseTag,
} from "../server/github.ts";
import { isLlmConfigured, summarizeReadmeWithLocalModel } from "../server/summarize.ts";

const once = process.argv.includes("--once");
const enableDiscover = process.argv.includes("--discover") || !once;
const baseIntervalMs = Math.max(5_000, Number(process.env.AI_WORKER_INTERVAL_MS || 30_000));
let stopping = false;
let consecutiveLlmFailures = 0;

async function discoverNewGithubSoftware() {
  if (!enableDiscover || !isLlmConfigured()) return;
  const allRows = await db()
    .select({ slug: software.slug, repositoryUrl: software.repositoryUrl })
    .from(software);
  const existingSlugs = new Set(allRows.map((r) => r.slug.toLowerCase()));
  const existingRepos = new Set(allRows.map((r) => r.repositoryUrl.toLowerCase()));

  const candidates = await discoverGithubSoftwareCandidates({
    minStars: 100,
    existingSlugs,
    existingRepos,
    maxResults: 1,
  });

  for (const cand of candidates) {
    if (stopping) break;
    try {
      const { readme } = await fetchGithubReadme(cand.repositoryUrl);
      const existingTags = await getDictionaryTagNames();
      const { aiSummary, oneLineSummary, tags, model } = await summarizeReadmeWithLocalModel({
        name: cand.name,
        summary: cand.description,
        platform: cand.platform,
        readme,
        existingTags,
      });
      const finalTags = tags.length > 0 ? tags : ["系统工具"];
      await ensureTagsInDictionary(finalTags);

      const primarySha =
        cand.packages.find((p) => p.os === "Windows" && p.arch === "x64" && p.sha256)?.sha256 ??
        cand.packages.find((p) => Boolean(p.sha256))?.sha256 ??
        "";

      const [inserted] = await db()
        .insert(software)
        .values({
          slug: cand.slug,
          name: cand.name,
          summary: (oneLineSummary || cand.description).slice(0, 190),
          description: cand.description,
          category: finalTags[0] || "系统工具",
          tags: finalTags,
          repositoryUrl: cand.repositoryUrl,
          license: cand.license,
          platform: cand.platform,
          version: cand.version,
          officialUrl: cand.officialUrl,
          sha256: primarySha,
          readme,
          readmeUpdatedAt: sql`now()`,
          aiSummary,
          aiSummaryModel: model,
          aiSummaryUpdatedAt: sql`now()`,
          published: true,
        })
        .onConflictDoNothing({ target: software.slug })
        .returning();

      if (inserted) {
        await syncPackagesForSoftware(inserted, { targetTag: cand.version, checkLatest: false });
        console.log(
          `[ai-worker] Auto-discovered & published ${inserted.slug} (★${cand.stars}, ${cand.packages.length} packages, tags: ${finalTags.join(", ")})`,
        );
      }
    } catch (error) {
      console.warn(
        `[ai-worker] Auto-discovery ingest skipped for ${cand.slug}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
}

async function syncMissingOrUpdatedPackages() {
  const allSoftware = await db().select().from(software).orderBy(asc(software.id)).limit(50);
  for (const item of allSoftware) {
    if (stopping) break;
    const existingPkgs = await db()
      .select({ id: softwarePackages.id })
      .from(softwarePackages)
      .where(eq(softwarePackages.softwareId, item.id))
      .limit(1);

    let hasNewRelease = false;
    if (existingPkgs.length > 0) {
      try {
        const latestTag = await fetchLatestGithubReleaseTag(item.repositoryUrl);
        if (latestTag && latestTag !== item.version) {
          hasNewRelease = true;
          console.log(`[ai-worker] Detected new release for ${item.slug}: ${item.version} -> ${latestTag}`);
        }
      } catch {
        // Ignore transient network errors during release version check.
      }
    }

    if (existingPkgs.length > 0 && !hasNewRelease) continue;
    try {
      const pkgs = await syncPackagesForSoftware(item, { checkLatest: true });
      console.log(`[ai-worker] Synced ${pkgs.length} platform packages for ${item.slug}`);
    } catch (error) {
      console.warn(`[ai-worker] Package sync failed for ${item.slug}:`, error instanceof Error ? error.message : error);
    }
  }
}

async function syncMissingReadmes() {
  const pending = await db()
    .select()
    .from(software)
    .where(eq(software.readme, ""))
    .orderBy(asc(software.id))
    .limit(20);

  for (const item of pending) {
    if (stopping) break;
    try {
      const { readme } = await fetchGithubReadme(item.repositoryUrl);
      await db()
        .update(software)
        .set({ readme, readmeUpdatedAt: sql`now()`, updatedAt: sql`now()` })
        .where(eq(software.id, item.id));
      console.log(`[ai-worker] Synced README for ${item.slug} (${readme.length} chars)`);
    } catch (error) {
      console.warn(`[ai-worker] README sync failed for ${item.slug}:`, error instanceof Error ? error.message : error);
    }
  }
}

async function runPendingSummaries() {
  if (!isLlmConfigured()) {
    console.log("[ai-worker] Mac model URL not set yet; skipping AI summarization step.");
    return;
  }

  const pending = await db()
    .select()
    .from(software)
    .where(
      or(
        eq(software.aiSummary, ""),
        sql`cardinality(${software.tags}) = 0`,
        isNull(software.aiSummaryUpdatedAt),
        lt(software.aiSummaryUpdatedAt, software.readmeUpdatedAt),
      ),
    )
    .orderBy(asc(software.id))
    .limit(5);

  // Strictly single-concurrency execution with exponential backoff to protect the Mac local model.
  for (const item of pending) {
    if (stopping) break;
    if (!item.readme.trim()) continue;
    try {
      const existingTags = await getDictionaryTagNames();
      const { aiSummary, tags, model } = await summarizeReadmeWithLocalModel({
        ...item,
        existingTags,
      });
      const nextTags = tags.length > 0 ? tags : item.tags;
      await ensureTagsInDictionary(nextTags);
      await db()
        .update(software)
        .set({
          aiSummary,
          tags: nextTags,
          aiSummaryModel: model,
          aiSummaryUpdatedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(software.id, item.id));
      consecutiveLlmFailures = 0;
      console.log(`[ai-worker] Summarized & tagged ${item.slug} (${nextTags.join(", ")}) using ${model}`);
    } catch (error) {
      consecutiveLlmFailures++;
      console.warn(
        `[ai-worker] Summarize failed for ${item.slug} (streak ${consecutiveLlmFailures}):`,
        error instanceof Error ? error.message : error,
      );
      break;
    }
  }
}

async function runSweep() {
  await discoverNewGithubSoftware();
  await syncMissingOrUpdatedPackages();
  await syncMissingReadmes();
  await runPendingSummaries();
}

const shutdown = async () => {
  stopping = true;
  await closeDb();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  do {
    await runSweep();
    if (once || stopping) break;
    const backoffFactor = Math.min(8, 2 ** consecutiveLlmFailures);
    await new Promise((resolve) => setTimeout(resolve, baseIntervalMs * backoffFactor));
  } while (!stopping);
} finally {
  await closeDb();
}
