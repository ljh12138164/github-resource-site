import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import {
  ensureTagsInDictionary,
  getDictionaryTagNames,
  syncPackagesForSoftware,
} from "@openpick/server-core/catalog-store";
import { db, software, softwareInstallChannels, softwarePackages } from "@openpick/server-core/db";
import {
  buildHomebrewRepoIndex,
  buildInstallCommand,
  isSafePackageId,
  verifySoftwareInstallChannels,
  type HomebrewRepoIndexes,
  type VerifiedChannelDraft,
} from "@openpick/server-core/install-channels";
import {
  extractReadmeSnapshotUrl,
  fetchGithubReadme,
  fetchGithubReleaseNotes,
  fetchGithubReleasePackages,
  fetchGithubRepoApiMetadata,
  fetchGithubRepoHtmlMetadata,
  fetchLatestGithubReleaseTag,
  fetchLatestOfficialRelease,
  parseGithubRepo,
  resolveFreshSoftwareSnapshotUrl,
} from "@openpick/server-core/github";
import {
  generateWikiScenario,
  isLlmConfigured,
  LlmSafetyRefusalError,
  SummaryContentError,
  summarizeReadmeWithLocalModel,
  summarizeReleaseNotesWithLocalModel,
} from "@openpick/server-core/summarize";
import { MAX_README_LENGTH, PACKAGE_SYNC_BATCH_SIZE, SAFE_PACKAGE_FILE_NAME_RE, type WorkerIngestInput } from "@openpick/shared/worker";
import type { SupportedLocale } from "@openpick/shared/i18n";
import type { SoftwareTranslations } from "@openpick/shared/software";
import { embedText, embeddingVersion } from "@openpick/server-core/embedding";
import { pendingEmbeddings, saveEmbedding, pendingWiki, saveWiki, type WikiTarget } from "@openpick/server-core/wiki";
import type { WorkerConfig } from "./config.ts";
import { discoverGithubSoftwareWithAi, recordDiscoverRejection } from "./discover.ts";
import { workerLogger } from "./logger.ts";
import {
  githubOwnerAvatarInfo,
  isHostedOnR2,
  rehostImageUrlViaServer,
  rehostReadmeImagesViaServer,
} from "./media-rehost.ts";
import { fetchSiteWithRetry, isTransientSiteError, shouldPersistDiscoverRejection } from "./remote-http.ts";
import { workerStatus } from "./status.ts";

/** 单轮巡检各流水线阶段的执行统计，用于决定下轮退避间隔 */
export interface SweepMetrics {
  discovered: number;
  packagesSynced: number;
  readmesSynced: number;
  summarized: number;
  llmFailed: number;
}

export const DISCOVER_FAILURE_COOLDOWN_MS = 6 * 3600_000;
export const DISCOVER_TRANSIENT_COOLDOWN_MS = 15 * 60_000;
export const DISCOVER_IDLE_COOLDOWN_MS = 3 * 60_000;
export const DISCOVER_RATE_LIMIT_COOLDOWN_MS = 15 * 60_000;
export const META_SYNC_COOLDOWN_MS = 6 * 3600_000;
export const PACKAGE_NO_RELEASE_COOLDOWN_MS = 12 * 3600_000;
export const PACKAGE_VERSION_CHECK_CONCURRENCY = 8;
export const META_SYNC_CONCURRENCY = 4;

/** 固定并发度异步执行器（任一条目抛错由调用方自行捕获，不阻塞其他并发槽位） */
export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  isStopping: () => boolean,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (!items.length) return;
  const slots = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: slots }, async () => {
      while (!isStopping()) {
        const idx = cursor++;
        if (idx >= items.length) return;
        await worker(items[idx]!);
      }
    }),
  );
}

const discoverSlugCooldown = new Map<string, number>();
const discoverRepoCooldown = new Map<string, number>();
const metaSyncCooldown = new Map<string, number>();
const packageNoReleaseCooldown = new Map<string, number>();
const summaryCooldown = new Map<string, number>();
const embeddingCooldown = new Map<string, number>();
const installChannelCooldown = new Map<string, number>();
const INSTALL_CHANNEL_EMPTY_COOLDOWN_MS = 7 * 24 * 3600_000;
const HOMEBREW_INDEX_TTL_MS = 12 * 3600_000;
let homebrewIndexCache: { indexes: HomebrewRepoIndexes; loadedAt: number } | null = null;
let warnedMissingEmbedUrl = false;
let nextDiscoverAllowedAt = 0;

async function getCachedHomebrewIndexes(): Promise<HomebrewRepoIndexes> {
  if (homebrewIndexCache && Date.now() - homebrewIndexCache.loadedAt < HOMEBREW_INDEX_TTL_MS) {
    return homebrewIndexCache.indexes;
  }
  const cask = await buildHomebrewRepoIndex("cask").catch(() => new Map<string, { id: string; evidenceUrl: string }>());
  const formula = await buildHomebrewRepoIndex("formula").catch(() => new Map<string, { id: string; evidenceUrl: string }>());
  const indexes: HomebrewRepoIndexes = { cask, formula };
  homebrewIndexCache = { indexes, loadedAt: Date.now() };
  return indexes;
}

async function upsertLocalInstallChannels(softwareId: number, channels: readonly VerifiedChannelDraft[]): Promise<number> {
  const now = new Date().toISOString();
  let written = 0;
  for (const ch of channels) {
    if (!isSafePackageId(ch.packageId)) continue;
    const command = buildInstallCommand(ch.manager, ch.packageId, ch.bucketOrTap);
    await db()
      .insert(softwareInstallChannels)
      .values({
        softwareId,
        manager: ch.manager,
        packageId: ch.packageId,
        bucketOrTap: ch.bucketOrTap,
        command,
        verified: true,
        verifyStatus: "verified",
        evidenceUrl: ch.evidenceUrl,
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
    written++;
  }
  return written;
}

export function isInCooldown(map: Map<string, number>, key: string, now = Date.now()): boolean {
  const normalized = key.toLowerCase();
  const expiresAt = map.get(normalized);
  if (expiresAt === undefined) return false;
  if (expiresAt <= now) {
    map.delete(normalized);
    return false;
  }
  return true;
}

export function markCooldown(map: Map<string, number>, key: string, ttlMs: number, now = Date.now()): void {
  map.set(key.toLowerCase(), now + ttlMs);
}

export function collectActiveCooldownKeys(map: Map<string, number>, now = Date.now()): string[] {
  const active: string[] = [];
  for (const [key, expiresAt] of map.entries()) {
    if (expiresAt <= now) {
      map.delete(key);
    } else {
      active.push(key);
    }
  }
  return active;
}

function shouldRunDiscoverStage(config: WorkerConfig, now = Date.now()): boolean {
  if (!config.discover || !isLlmConfigured() || config.targetSlug) return false;
  if (config.once) return true;
  return now >= nextDiscoverAllowedAt;
}

function markDiscoverCandidateFailure(
  slug: string,
  repositoryUrl: string,
  ttlMs = DISCOVER_FAILURE_COOLDOWN_MS,
  now = Date.now(),
): void {
  markCooldown(discoverSlugCooldown, slug, ttlMs, now);
  markCooldown(discoverRepoCooldown, repositoryUrl, ttlMs, now);
}

function mergeTranslationPatchSql(locale: SupportedLocale, patch: Record<string, unknown>) {
  return sql`jsonb_set(
    coalesce(${software.translations}, '{}'::jsonb),
    ARRAY[${locale}]::text[],
    coalesce(${software.translations}->${locale}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb,
    true
  )`;
}

/**
 * 阶段 1：不限 Topic 全站宽搜 + 本地大模型判定是否为可独立使用的好用开源软件（含桌面/移动/CLI/自托管/浏览器扩展等全类型）。
 * 对通过 AI 评审的新项目立即通过 LangChain 提炼中文简介、软件类型标签与 AI 概要并写入数据库。
 */
export async function discoverGithubSoftwareStage(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<number> {
  if (!shouldRunDiscoverStage(config)) return 0;

  const allRows = await db()
    .select({ slug: software.slug, repositoryUrl: software.repositoryUrl })
    .from(software);
  const existingSlugs = new Set([
    ...allRows.map((r) => r.slug.toLowerCase()),
    ...collectActiveCooldownKeys(discoverSlugCooldown),
  ]);
  const existingRepos = new Set([
    ...allRows.map((r) => r.repositoryUrl.toLowerCase()),
    ...collectActiveCooldownKeys(discoverRepoCooldown),
  ]);

  const { candidates, rateLimited } = await discoverGithubSoftwareWithAi({
    existingSlugs,
    existingRepos,
    maxResults: config.discoverLimit,
    cacheDir: config.reviewOutDir,
    isStopping,
  });

  let added = 0;
  for (const cand of candidates) {
    if (isStopping()) break;
    try {
      if (config.dryRun) {
        workerLogger.info("discover", "dry-run matched GitHub candidate", {
          slug: cand.slug,
          stars: cand.stars,
          type: cand.softwareType,
          packages: cand.packages.length,
        });
        continue;
      }

      const readme = cand.readme?.trim() ? cand.readme : (await fetchGithubReadme(cand.repositoryUrl)).readme;
      const existingTags = await getDictionaryTagNames();
      const { aiSummary, oneLineSummary, shortRole, category, tags, model } = await summarizeReadmeWithLocalModel({
        name: cand.name,
        summary: cand.description,
        platform: cand.platform,
        readme,
        existingTags,
        locale: "zh",
      });

      const finalTags = tags.length > 0 ? tags : ["系统工具"];
      await ensureTagsInDictionary(finalTags);

      const nowIso = new Date().toISOString();
      const translations: SoftwareTranslations = {
        zh: {
          summary: (oneLineSummary || cand.description).slice(0, 190),
          ...(shortRole ? { shortRole } : {}),
          aiSummary,
          model,
          updatedAt: nowIso,
        },
      };

      for (const extraLocale of config.summaryLocales) {
        if (extraLocale === "zh" || isStopping()) continue;
        try {
          const localized = await summarizeReadmeWithLocalModel({
            name: cand.name,
            summary: cand.description,
            platform: cand.platform,
            readme,
            existingTags,
            locale: extraLocale,
          });
          translations[extraLocale] = {
            summary: (localized.oneLineSummary || cand.description).slice(0, 190),
            ...(localized.shortRole ? { shortRole: localized.shortRole } : {}),
            aiSummary: localized.aiSummary,
            model: localized.model,
            updatedAt: new Date().toISOString(),
          };
        } catch (locErr) {
          workerLogger.warn("discover", `secondary locale ${extraLocale} summary skipped for ${cand.slug}`, {
            error: locErr instanceof Error ? locErr.message : String(locErr),
          });
        }
      }

      // 主表优先记录 Windows x64 包的 SHA-256，若无则回退至首个带校验值的安装包
      const primarySha =
        cand.packages.find((p) => p.os === "Windows" && p.arch === "x64" && p.sha256)?.sha256 ??
        cand.packages.find((p) => Boolean(p.sha256))?.sha256 ??
        "";

      const snapshotUrl = extractReadmeSnapshotUrl(readme, cand.repositoryUrl) || cand.ogImage || "";

      const [inserted] = await db()
        .insert(software)
        .values({
          slug: cand.slug,
          name: cand.name,
          summary: (oneLineSummary || cand.description).slice(0, 190),
          description: cand.description,
          category,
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
          translations,
          stars: cand.stars,
          ...(cand.pushedAt ? { pushedAt: cand.pushedAt } : {}),
          previewImageUrl: snapshotUrl,
          published: true,
        })
        .onConflictDoNothing({ target: software.slug })
        .returning();

      if (inserted) {
        if (cand.packages.length > 0) {
          // 新项目主表已使用最新 Tag，这里关闭重复检测以减少一次外网重定向请求
          await syncPackagesForSoftware(inserted, { targetTag: cand.version, checkLatest: false });
        } else {
          markCooldown(packageNoReleaseCooldown, cand.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
        }
        const verifiedChannels = await verifySoftwareInstallChannels(
          { repositoryUrl: cand.repositoryUrl, officialUrl: cand.officialUrl, readme },
          { brewIndexes: await getCachedHomebrewIndexes(), allowWingetSearch: true },
        ).catch(() => []);
        if (verifiedChannels.length > 0) {
          await upsertLocalInstallChannels(inserted.id, verifiedChannels).catch(() => {});
        }
        added++;
        workerLogger.info("discover", `auto-published ${inserted.slug}`, {
          stars: cand.stars,
          type: cand.softwareType,
          packages: cand.packages.length,
          tags: finalTags,
          model,
        });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const persistRejection = shouldPersistDiscoverRejection(error);
      const cooldownMs = persistRejection ? DISCOVER_FAILURE_COOLDOWN_MS : DISCOVER_TRANSIENT_COOLDOWN_MS;
      markDiscoverCandidateFailure(cand.slug, cand.repositoryUrl, cooldownMs);
      if (cand.githubRepoId && persistRejection) {
        await recordDiscoverRejection(config.reviewOutDir, cand.githubRepoId, cand.name, `入库总结失败：${msg}`).catch(() => {});
      }
      workerLogger.warn("discover", `candidate skipped: ${cand.slug}`, {
        error: msg,
        transient: !persistRejection,
        cooldownMinutes: Math.round(cooldownMs / 60_000),
      });
    }
  }
  if (!config.once && !isStopping()) {
    if (rateLimited) {
      nextDiscoverAllowedAt = Date.now() + DISCOVER_RATE_LIMIT_COOLDOWN_MS;
    } else if (added === 0) {
      nextDiscoverAllowedAt = Date.now() + DISCOVER_IDLE_COOLDOWN_MS;
    }
  }
  return added;
}

let lastVersionCheckMs = 0;

function shouldCheckReleaseUpdates(config: WorkerConfig): boolean {
  if (config.once || config.targetSlug || config.versionCheckIntervalMs === 0) return true;
  return lastVersionCheckMs === 0 || Date.now() - lastVersionCheckMs >= config.versionCheckIntervalMs;
}

/**
 * 阶段 2：补齐缺失多平台安装包的记录，并按 `versionCheckIntervalMs` 定期探测已收录软件是否发布了新的 GitHub Release。
 * 检测到新版本后直接覆盖为最新版本（清理旧版本安装包记录，不保留历史版本）。
 */
export async function syncPackagesStage(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<number> {
  const { targetSlug } = config;
  const checkUpdates = shouldCheckReleaseUpdates(config);
  const loadPage = (after: number) => db()
    .select()
    .from(software)
    .where(targetSlug ? eq(software.slug, targetSlug) : gt(software.id, after))
    .orderBy(asc(software.id))
    .limit(targetSlug ? 1 : PACKAGE_SYNC_BATCH_SIZE);

  let synced = 0;
  let after = 0;
  while (!isStopping()) {
    const pageItems = await loadPage(after);
    if (!pageItems.length) break;

    await runWithConcurrency(pageItems, PACKAGE_VERSION_CHECK_CONCURRENCY, isStopping, async (item) => {
      if (isStopping()) return;
      const existingPkgs = await db()
        .select({ id: softwarePackages.id })
        .from(softwarePackages)
        .where(eq(softwarePackages.softwareId, item.id))
        .limit(1);

      let hasNewRelease = false;
      if (existingPkgs.length > 0) {
        if (!checkUpdates) return;
        try {
          const latestTag = await fetchLatestGithubReleaseTag(item.repositoryUrl);
          if (latestTag && latestTag !== item.version) {
            hasNewRelease = true;
            workerLogger.info("packages", `new release detected for ${item.slug}`, {
              from: item.version,
              to: latestTag,
            });
          }
        } catch {
          // 单个仓库网络抖动时不阻断其余软件的版本检测
        }
      }

      if (existingPkgs.length === 0 && !config.once && !targetSlug && isInCooldown(packageNoReleaseCooldown, item.slug)) {
        return;
      }

      if (existingPkgs.length > 0 && !hasNewRelease) return;
      if (config.dryRun) {
        workerLogger.info("packages", "dry-run would sync packages", { slug: item.slug });
        return;
      }

      try {
        const pkgs = await syncPackagesForSoftware(item, {
          checkLatest: true,
        });
        if (pkgs.length === 0 && existingPkgs.length === 0) {
          markCooldown(packageNoReleaseCooldown, item.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
          return;
        }
        synced++;
        workerLogger.info("packages", `synced packages for ${item.slug}`, { count: pkgs.length });
      } catch (error) {
        if (existingPkgs.length === 0) {
          markCooldown(packageNoReleaseCooldown, item.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
        }
        workerLogger.warn("packages", `sync failed for ${item.slug}`, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });

    if (pageItems.length < PACKAGE_SYNC_BATCH_SIZE) break;
    after = pageItems[pageItems.length - 1]!.id;
  }
  if (checkUpdates && !config.once && !targetSlug && !isStopping()) {
    lastVersionCheckMs = Date.now();
  }
  return synced;
}

/**
 * 阶段 3：为缺少原版 README 的收录软件补拉文档，供后续 LangChain 总结与前台展示使用。
 */
export async function syncReadmesStage(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<number> {
  const baseCond = eq(software.readme, "");
  const whereClause = config.targetSlug ? and(baseCond, eq(software.slug, config.targetSlug)) : baseCond;
  const pending = await db().select().from(software).where(whereClause).orderBy(asc(software.id)).limit(20);

  let synced = 0;
  for (const item of pending) {
    if (isStopping()) break;
    if (config.dryRun) {
      workerLogger.info("readme", "dry-run would fetch README", { slug: item.slug });
      continue;
    }
    try {
      const { readme } = await fetchGithubReadme(item.repositoryUrl);
      const snapshotUrl = item.previewImageUrl || extractReadmeSnapshotUrl(readme, item.repositoryUrl);
      await db()
        .update(software)
        .set({
          readme,
          ...(snapshotUrl && !item.previewImageUrl ? { previewImageUrl: snapshotUrl } : {}),
          readmeUpdatedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(software.id, item.id));
      synced++;
      workerLogger.info("readme", `fetched README for ${item.slug}`, { chars: readme.length });
    } catch (error) {
      workerLogger.warn("readme", `fetch failed for ${item.slug}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return synced;
}

async function resolveLatestMetaAndSnapshot(item: {
  repositoryUrl: string;
  previewImageUrl: string;
  readme: string;
}) {
  const meta = await fetchGithubRepoHtmlMetadata(item.repositoryUrl);
  let latestReadme = item.readme;
  try {
    const fetched = await fetchGithubReadme(item.repositoryUrl);
    if (fetched.readme.trim()) {
      latestReadme = fetched.readme;
    }
  } catch {
    // 拉取最新 README 偶发失败时回退使用现有 README 提取快照，避免阻断元数据刷新
  }
  const snapshot = await resolveFreshSoftwareSnapshotUrl({
    currentUrl: item.previewImageUrl,
    readme: latestReadme,
    repositoryUrl: item.repositoryUrl,
    ogImage: meta.ogImage,
  });
  return { meta, snapshot };
}

/**
 * 补齐并定期（每 7 天）刷新 GitHub Star 数、最近活跃时间与最新软件界面快照（含失效外链校验与自动升级）。
 */
export async function syncMetaStage(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<number> {
  const needsMeta = or(
    eq(software.stars, 0),
    isNull(software.pushedAt),
    isNull(software.repoCheckedAt),
    lt(software.repoCheckedAt, sql`now() - interval '7 days'`),
    and(eq(software.previewImageUrl, ""), lt(software.updatedAt, sql`now() - interval '24 hours'`)),
  );
  const whereClause = config.targetSlug ? and(needsMeta, eq(software.slug, config.targetSlug)) : needsMeta;
  const pending = await db()
    .select()
    .from(software)
    .where(whereClause)
    .orderBy(sql`${software.repoCheckedAt} NULLS FIRST`, asc(software.id))
    .limit(10);

  let synced = 0;
  await runWithConcurrency(pending, META_SYNC_CONCURRENCY, isStopping, async (item) => {
    if (isStopping() || config.dryRun) return;
    if (!config.once && !config.targetSlug && isInCooldown(metaSyncCooldown, item.slug)) return;
    try {
      const [{ meta, snapshot }, apiMeta, latestRel] = await Promise.all([
        resolveLatestMetaAndSnapshot(item),
        fetchGithubRepoApiMetadata(item.repositoryUrl),
        fetchLatestOfficialRelease(item.repositoryUrl),
      ]);
      const apiOk = apiMeta.ok ? apiMeta.data : null;
      const relPatch = latestRel.ok
        ? latestRel.status === "found"
          ? { releaseTag: latestRel.tagName, releasePublishedAt: latestRel.publishedAt, releaseCheckedAt: latestRel.checkedAt }
          : apiOk
            ? { releaseTag: null, releasePublishedAt: null, releaseCheckedAt: latestRel.checkedAt }
            : {}
        : {};
      await db()
        .update(software)
        .set({
          stars: (apiOk?.stars ?? 0) > 0 ? apiOk!.stars : meta.stars > 0 ? meta.stars : item.stars,
          ...((apiOk?.pushedAt ?? meta.pushedAt) ? { pushedAt: apiOk?.pushedAt ?? meta.pushedAt } : {}),
          ...(apiOk ? { githubArchived: apiOk.archived, repoCheckedAt: apiOk.observedAt } : {}),
          ...(apiOk && !item.githubRepoId ? { githubRepoId: apiOk.repoId } : {}),
          ...relPatch,
          ...(snapshot.changed ? { previewImageUrl: snapshot.url } : {}),
          // Routine metadata refreshes do NOT bump contentModifiedAt.
        })
        .where(eq(software.id, item.id));
      synced++;
      markCooldown(metaSyncCooldown, item.slug, META_SYNC_COOLDOWN_MS);
      workerLogger.info("meta", `synced GitHub meta & snapshot for ${item.slug}`, {
        stars: meta.stars,
        hasSnapshot: Boolean(snapshot.url),
        snapshotUpdated: snapshot.changed,
      });
    } catch (error) {
      workerLogger.warn("meta", `meta sync failed for ${item.slug}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  return synced;
}

function summaryKey(config: WorkerConfig, item: { slug: string; readmeUpdatedAt?: string | null }, locale: SupportedLocale) {
  return JSON.stringify([config.siteUrl, item.slug, item.readmeUpdatedAt, locale]);
}

function summaryFetchLimit(config: WorkerConfig) {
  return config.summarizeLimit + collectActiveCooldownKeys(summaryCooldown).length;
}

function coolDownInvalidSummary(key: string, error: unknown): boolean {
  if (!(error instanceof SummaryContentError || error instanceof LlmSafetyRefusalError ||
    (error instanceof RemoteIngestError && [400, 422].includes(error.status)))) return false;
  markCooldown(summaryCooldown, key, 30 * 60_000);
  return true;
}

/** 串行生成 README 摘要。内容错误只冷却当前语言，服务异常才中止本轮摘要。 */
export async function summarizeWithLangChainStage(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<{ summarized: number; failed: number }> {
  if (!isLlmConfigured()) {
    workerLogger.warn("langchain", "LLM endpoint not configured; skipping summarization stage");
    return { summarized: 0, failed: 0 };
  }

  const nonZhLocales = config.summaryLocales.filter((loc) => loc !== "zh");
  const needsWork = or(
    ...(config.summaryLocales.includes("zh") ? [
      and(
        ne(software.readme, ""),
        or(
          eq(software.aiSummary, ""),
          sql`cardinality(${software.tags}) = 0`,
          isNull(software.aiSummaryUpdatedAt),
          lt(software.aiSummaryUpdatedAt, software.readmeUpdatedAt),
        ),
      ),
    ] : []),
    ...nonZhLocales.map(
      (loc) => sql`(
        coalesce(${software.translations} -> ${loc} ->> 'aiSummary', '') = ''
        OR (${software.translations} -> ${loc} ->> 'updatedAt') IS NULL
        OR (
          ${software.readmeUpdatedAt} IS NOT NULL
          AND (${software.translations} -> ${loc} ->> 'updatedAt') ~ '^[0-9]{4}-'
          AND (${software.translations} -> ${loc} ->> 'updatedAt')::timestamptz < ${software.readmeUpdatedAt}
        )
      )`,
    ),
  );
  const whereClause = config.targetSlug ? and(needsWork, eq(software.slug, config.targetSlug)) : needsWork;

  const pending = await db()
    .select()
    .from(software)
    .where(whereClause)
    .orderBy(asc(software.id))
    .limit(summaryFetchLimit(config));

  let summarized = 0;
  let failed = 0;
  let attempted = 0;

  for (const item of pending) {
    if (isStopping()) break;
    if (!item.readme.trim()) continue;
    if (config.dryRun) {
      workerLogger.info("langchain", "dry-run would summarize & tag", { slug: item.slug });
      continue;
    }

    const readmeMs = item.readmeUpdatedAt ? Date.parse(item.readmeUpdatedAt) : NaN;
    const zhUpdatedMs = item.aiSummaryUpdatedAt ? Date.parse(item.aiSummaryUpdatedAt) : NaN;
    const translations = (item.translations as SoftwareTranslations | null) ?? {};
    const missingLocales = config.summaryLocales.filter((loc) => {
      if (loc === "zh") {
        const stale = Number.isFinite(readmeMs) && (!Number.isFinite(zhUpdatedMs) || zhUpdatedMs < readmeMs);
        return !item.aiSummary || (item.tags ?? []).length === 0 || !item.aiSummaryUpdatedAt || stale;
      }
      const entry = translations[loc];
      const entryMs = entry?.updatedAt ? Date.parse(entry.updatedAt) : NaN;
      const stale = Number.isFinite(readmeMs) && (!Number.isFinite(entryMs) || entryMs < readmeMs);
      return !entry?.aiSummary?.trim() || !entry?.updatedAt || stale;
    });
    const targetLocales = missingLocales.filter((loc) => !isInCooldown(summaryCooldown, summaryKey(config, item, loc)));
    if (!targetLocales.length) continue;
    if (attempted++ >= config.summarizeLimit) break;

    for (const targetLocale of targetLocales) {
      if (isStopping()) break;
      try {
        const existingTags = await getDictionaryTagNames();
        const { aiSummary, oneLineSummary, shortRole, tags, model } = await summarizeReadmeWithLocalModel({
          ...item,
          name: item.displayName?.trim() || item.name,
          existingTags,
          locale: targetLocale,
        });
        const nextTags = tags.length > 0 ? tags : item.tags;
        if (targetLocale === "zh") {
          await ensureTagsInDictionary(nextTags);
        }

        const revisionGuard = item.readmeUpdatedAt
          ? eq(software.readmeUpdatedAt, item.readmeUpdatedAt)
          : isNull(software.readmeUpdatedAt);
        const translationPatch = {
          ...(oneLineSummary ? { summary: oneLineSummary } : {}),
          ...(shortRole ? { shortRole } : {}),
          aiSummary,
          model,
          updatedAt: new Date().toISOString(),
        };
        const mergedSql = mergeTranslationPatchSql(targetLocale, translationPatch);

        const [updated] = await db()
          .update(software)
          .set(
            targetLocale === "zh"
              ? {
                  aiSummary,
                  tags: nextTags,
                  aiSummaryModel: model,
                  aiSummaryUpdatedAt: sql`now()`,
                  translations: mergedSql,
                  updatedAt: sql`now()`,
                }
              : {
                  translations: mergedSql,
                  updatedAt: sql`now()`,
                },
          )
          .where(and(eq(software.id, item.id), revisionGuard))
          .returning({ id: software.id });

        if (!updated) {
          workerLogger.warn("langchain", `skipped stale ${targetLocale} summary for ${item.slug} (README updated concurrently)`);
          break;
        }

        summarized++;
        workerLogger.info("langchain", `summarized & tagged ${item.slug} (${targetLocale})`, {
          model,
          tags: nextTags,
          chars: aiSummary.length,
        });
      } catch (error) {
        workerLogger.warn("langchain", `summarization failed for ${item.slug} (${targetLocale})`, {
          error: error instanceof Error ? error.message : String(error),
        });
        if (coolDownInvalidSummary(summaryKey(config, item, targetLocale), error)) continue;
        failed++;
        return { summarized, failed };
      }
    }
  }

  return { summarized, failed };
}

interface RemoteWorkerState {
  wikiEmbeddingTargets?: WikiTarget[];
  wikiTargets?: WikiTarget[];
  existingSlugs: string[];
  existingRepos: string[];
  tagPool: string[];
  syncPackageTargets: Array<{
    id: number;
    slug: string;
    repositoryUrl: string;
    version: string;
    platform: string;
    officialUrl: string;
    sha256: string;
    hasPackages: boolean;
  }>;
  missingReadmeTargets: Array<{
    id: number;
    slug: string;
    repositoryUrl: string;
  }>;
  summarizeTargets: Array<{
    id: number;
    slug: string;
    name: string;
    summary: string;
    platform: string;
    readme: string;
    readmeUpdatedAt?: string | null;
    tags: string[];
    missingLocales?: SupportedLocale[];
  }>;
  releaseNotesTargets?: Array<{
    id: number;
    slug: string;
    name: string;
    repositoryUrl: string;
    version: string;
    releaseNotes: string;
    releaseNotesVersion: string;
    missingLocales?: SupportedLocale[];
  }>;
  metaTargets?: Array<{
    id: number;
    slug: string;
    repositoryUrl: string;
    stars: number;
    pushedAt?: string | null;
    previewImageUrl: string;
    avatarUrl?: string;
    readme: string;
  }>;
  installChannelTargets?: Array<{
    id: number;
    slug: string;
    name: string;
    repositoryUrl: string;
    officialUrl: string;
    readme: string;
  }>;
  approvedTrendingTargets?: Array<{
    repoId: string;
    fullName: string;
    reviewId: string;
    policyVersion: string;
    evidenceHash: string;
    reasonCodes: string[];
    facts: Record<string, unknown>;
    reviewerKind: "auto" | "human";
  }>;
  r2PublicUrl?: string;
}

export class RetryableWorkerStateError extends Error {}

async function fetchRemoteWorkerJson<T>(config: WorkerConfig, url: URL, retryStateRead = false): Promise<T> {
  if (!config.workerToken) throw new Error("远程模式缺少 WORKER_TOKEN");
  const endpoint = `拉取远程 Worker 数据失败 (${url.pathname})`;
  const handleReadFailure = (cause: unknown): never => {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const message = `${endpoint}: ${detail}`;
    if (retryStateRead && !(cause instanceof SyntaxError)) {
      throw new RetryableWorkerStateError(message, { cause });
    }
    throw new Error(message, { cause });
  };
  const isStateEndpoint = url.pathname.endsWith("/state");
  const res = await fetchSiteWithRetry(
    url,
    {
      headers: { Authorization: `Bearer ${config.workerToken}` },
    },
    {
      label: url.pathname,
      timeoutMs: 25_000,
      // /api/worker/state 已由 runner 层的 RetryableWorkerStateError 负责退避重试；其余分页查询在调用内重试
      maxAttempts: isStateEndpoint ? 1 : 3,
      baseDelayMs: 1_500,
    },
  ).catch(handleReadFailure);
  if (!res.ok) {
    const message = `${endpoint}: HTTP ${res.status}`;
    void res.body?.cancel().catch(() => {});
    if (retryStateRead && (res.status === 408 || res.status === 429 || res.status >= 500)) {
      throw new RetryableWorkerStateError(message);
    }
    throw new Error(message);
  }
  return (await res.json().catch(handleReadFailure)) as T;
}

type WorkerStateScope = "all" | "ai" | "maintenance";

async function fetchRemoteState(
  config: WorkerConfig,
  scope: WorkerStateScope = "all",
): Promise<RemoteWorkerState> {
  const url = new URL(`${config.siteUrl}/api/worker/state`);
  if (scope !== "all") url.searchParams.set("scope", scope);
  const wanted = scope === "maintenance" || config.targetSlug ? config.summarizeLimit : summaryFetchLimit(config);
  const limit = Math.min(20, wanted);
  url.searchParams.set("summarizeLimit", String(limit));
  url.searchParams.set("summaryLocales", config.summaryLocales.join(","));
  if (config.targetSlug) {
    url.searchParams.set("slug", config.targetSlug);
  }
  const state = await fetchRemoteWorkerJson<RemoteWorkerState>(config, url, true);
  // Older servers ignore summaryOffset. Stop if the next page repeats.
  for (let offset = limit; offset < wanted && state.summarizeTargets.length === offset; offset += limit) {
    url.searchParams.set("scope", "ai");
    url.searchParams.set("summaryOffset", String(offset));
    const page = await fetchRemoteWorkerJson<RemoteWorkerState>(config, url, true);
    const seen = new Set(state.summarizeTargets.map((item) => item.slug));
    state.summarizeTargets.push(...page.summarizeTargets.filter((item) => !seen.has(item.slug)));
  }
  if (limit > config.summarizeLimit) {
    state.releaseNotesTargets = state.releaseNotesTargets?.slice(0, config.summarizeLimit);
    state.wikiTargets = state.wikiTargets?.slice(0, config.summarizeLimit);
    state.wikiEmbeddingTargets = state.wikiEmbeddingTargets?.slice(0, config.summarizeLimit);
  }
  return state;
}

class RemoteIngestError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string, message: string) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function fetchRemoteWikiTargets(
  config: WorkerConfig,
  kind: "wiki" | "embedding",
  fallback: WikiTarget[] | undefined,
  mutatedSlugs: ReadonlySet<string>,
): Promise<WikiTarget[]> {
  const safeFallback = () => (fallback ?? []).filter((t) => !mutatedSlugs.has(t.slug));
  if (!config.siteUrl || !config.workerToken) return safeFallback();
  const url = new URL(`${config.siteUrl}/api/worker/wiki-targets`);
  url.searchParams.set("kind", kind);
  url.searchParams.set("limit", String(config.summarizeLimit));
  if (config.targetSlug) url.searchParams.set("slug", config.targetSlug);
  try {
    const res = await fetchSiteWithRetry(
      url,
      { headers: { Authorization: `Bearer ${config.workerToken}` } },
      { label: url.pathname, timeoutMs: 25_000, maxAttempts: 2, baseDelayMs: 1_500 },
    );
    if (res.status === 404) {
      void res.body?.cancel().catch(() => {});
      return safeFallback();
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      workerLogger.warn("wiki", `刷新远程 ${kind} 任务列表失败 (HTTP ${res.status})，回退至本轮快照`);
      return safeFallback();
    }
    const data = (await res.json()) as { items?: WikiTarget[] };
    return Array.isArray(data.items) ? data.items : safeFallback();
  } catch (error) {
    workerLogger.warn("wiki", `刷新远程 ${kind} 任务列表失败，回退至本轮快照`, { error: String(error) });
    return safeFallback();
  }
}

async function postRemoteIngest(config: WorkerConfig, payload: WorkerIngestInput): Promise<void> {
  if (!config.workerToken) throw new Error("远程模式缺少 WORKER_TOKEN 或 ADMIN_TOKEN");
  const res = await fetchSiteWithRetry(
    `${config.siteUrl}/api/worker/ingest`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.workerToken}`,
      },
      body: JSON.stringify(payload),
    },
    {
      label: `/api/worker/ingest (${payload.action}:${payload.slug})`,
      timeoutMs: 25_000,
      maxAttempts: 4,
      baseDelayMs: 2_000,
    },
  );
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new RemoteIngestError(
      res.status,
      errBody,
      `回传远程写入失败 (${payload.action}:${payload.slug}): HTTP ${res.status}${errBody ? ` ${errBody.slice(0, 120)}` : ""}`,
    );
  }
}

async function updateEmbeddingStage(config: WorkerConfig, isStopping: () => boolean, remoteTargets?: WikiTarget[]) {
  const base = process.env.EMBED_URL?.trim();
  if (!base || config.dryRun || isStopping()) {
    if (!base && !config.dryRun && !warnedMissingEmbedUrl) {
      warnedMissingEmbedUrl = true;
      workerLogger.warn("wiki", "未配置 EMBED_URL，跳过向量生成阶段");
    }
    return;
  }
  const targets = config.siteUrl ? remoteTargets ?? [] : await pendingEmbeddings(config.summarizeLimit, config.targetSlug);
  for (const { slug, revision, source } of targets) {
    if (isStopping()) break;
    if (!config.targetSlug && isInCooldown(embeddingCooldown, slug)) continue;
    try {
      const vector = Array.from(await embedText(base, source, 15_000));
      if (isStopping()) break;
      if (config.siteUrl) {
        await postRemoteIngest(config, { action: "wiki-embedding", slug, revision, model: embeddingVersion, vector });
      } else {
        await saveEmbedding(slug, revision, vector);
      }
      embeddingCooldown.delete(slug);
    } catch (error) {
      if (error instanceof RemoteIngestError && error.status === 409 && !error.body.includes("Embedding model mismatch")) {
        workerLogger.info("wiki", `向量版本已变更，跳过 ${slug}`);
        continue;
      }
      markCooldown(embeddingCooldown, slug, 30 * 60_000);
      workerLogger.warn("wiki", `向量更新失败 ${slug}`, { error: String(error) });
    }
  }
}

export async function updateWikiStage(config: WorkerConfig, isStopping: () => boolean, remoteTargets?: WikiTarget[]) {
  const counts = { updated: 0, failed: 0 };
  if (config.dryRun || isStopping() || !isLlmConfigured()) return counts;
  const targets = config.siteUrl ? remoteTargets ?? [] : await pendingWiki(config.summarizeLimit, config.targetSlug);
  for (const { slug, revision, source } of targets) {
    if (isStopping()) break;
    workerStatus.setCurrentTask("summarize", slug, "生成 Wiki 用途");
    try {
      const scenario = await generateWikiScenario(source);
      if (isStopping()) break;
      if (config.siteUrl) {
        await postRemoteIngest(config, { action: "wiki", slug, revision, scenario });
      } else if (!await saveWiki(slug, revision, scenario)) {
        continue;
      }
      counts.updated++;
    } catch (error) {
      if (error instanceof RemoteIngestError && error.status === 409) {
        workerLogger.info("wiki", `知识卡版本已变更或已被其他节点更新，跳过 ${slug}`);
        continue;
      }
      counts.failed++;
      workerLogger.warn("wiki", `知识卡更新失败 ${slug}`, { error: String(error) });
    } finally {
      workerStatus.clearCurrentTask("summarize");
    }
  }
  return counts;
}

async function runRemoteAiStages(
  config: WorkerConfig,
  state: RemoteWorkerState,
  isStopping: () => boolean,
): Promise<{
  discovered: number;
  readmesSynced: number;
  summarized: number;
  llmFailed: number;
}> {
  let discovered = 0;
  let readmesSynced = 0;
  let summarized = 0;
  let llmFailed = 0;
  const mutatedWikiSlugs = new Set<string>();

  workerStatus.setQueue(
    "readmes",
    state.missingReadmeTargets.map((i) => i.slug),
  );
  const targets = state.summarizeTargets.flatMap((item) => {
    const locales: SupportedLocale[] = item.missingLocales?.length ? item.missingLocales : ["zh"];
    const pending = locales.filter((loc) => !isInCooldown(summaryCooldown, summaryKey(config, item, loc)));
    return pending.length ? [{ ...item, locales: pending }] : [];
  }).slice(0, config.summarizeLimit);
  workerStatus.setQueue("summarize", targets.map((i) => i.slug));

  if (shouldRunDiscoverStage(config)) {
    workerStatus.setPhase("discover");
    const existingSlugSet = new Set([
      ...state.existingSlugs,
      ...collectActiveCooldownKeys(discoverSlugCooldown),
    ]);
    const existingRepoSet = new Set([
      ...state.existingRepos,
      ...collectActiveCooldownKeys(discoverRepoCooldown),
    ]);

    type IngestCandidate = Awaited<ReturnType<typeof discoverGithubSoftwareWithAi>>["candidates"][number] & {
      source?: "wide" | "trending";
      review?: {
        repoId: string;
        fullName: string;
        source: "trending";
        policyVersion: string;
        evidenceHash: string;
        decision: "approved";
        reasonCodes: string[];
        facts: Record<string, unknown>;
        reviewerKind: "auto" | "human";
      };
    };

    const trendingCandidates: IngestCandidate[] = [];
    const rawTrending = (state.approvedTrendingTargets ?? []).filter(
      (t) => !existingRepoSet.has(`https://github.com/${t.fullName.toLowerCase()}`),
    );
    const trendingQuota = rawTrending.length > 0 ? Math.max(1, Math.floor(config.discoverLimit / 2)) : 0;
    for (const target of rawTrending.slice(0, trendingQuota)) {
      if (isStopping()) break;
      const repoUrl = `https://github.com/${target.fullName}`;
      const repoName = target.fullName.split("/")[1] ?? target.fullName;
      const slug = repoName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      if (!slug || existingSlugSet.has(slug)) continue;
      const apiMeta = await fetchGithubRepoApiMetadata(repoUrl).catch(() => null);
      if (!apiMeta?.ok || apiMeta.data.archived || apiMeta.data.disabled) continue;
      const rel = await fetchGithubReleasePackages(repoUrl).catch(() => ({ tag: "latest", packages: [] }));
      const version = rel.tag || "latest";
      const officialUrl =
        rel.tag && rel.tag !== "latest"
          ? `${apiMeta.data.htmlUrl}/releases/tag/${encodeURIComponent(rel.tag)}`
          : apiMeta.data.htmlUrl;
      const softwareType = typeof target.facts.softwareType === "string" ? target.facts.softwareType : "desktop";
      trendingCandidates.push({
        slug,
        name: repoName,
        description: apiMeta.data.description || repoName,
        repositoryUrl: apiMeta.data.htmlUrl,
        license: apiMeta.data.licenseSpdx || "Open Source",
        platform: "Cross-platform",
        version,
        officialUrl,
        stars: apiMeta.data.stars,
        pushedAt: apiMeta.data.pushedAt,
        ogImage: "",
        readme: "",
        githubRepoId: Number(target.repoId),
        softwareType: softwareType as IngestCandidate["softwareType"],
        packages: rel.packages,
        source: "trending",
        review: {
          repoId: target.repoId,
          fullName: apiMeta.data.fullName,
          source: "trending",
          policyVersion: target.policyVersion,
          evidenceHash: target.evidenceHash,
          decision: "approved",
          reasonCodes: target.reasonCodes,
          facts: target.facts,
          reviewerKind: target.reviewerKind,
        },
      });
      existingSlugSet.add(slug);
      existingRepoSet.add(apiMeta.data.htmlUrl.toLowerCase());
    }

    const wideLimit = Math.max(0, config.discoverLimit - trendingCandidates.length);
    const { candidates: wideCandidates, rateLimited } =
      wideLimit > 0
        ? await discoverGithubSoftwareWithAi({
            existingSlugs: existingSlugSet,
            existingRepos: existingRepoSet,
            maxResults: wideLimit,
            cacheDir: config.reviewOutDir,
            isStopping,
          })
        : { candidates: [], rateLimited: false };

    const candidates: IngestCandidate[] = [...trendingCandidates, ...wideCandidates];
    workerStatus.setQueue(
      "discover",
      candidates.map((c) => c.slug),
    );
    for (const cand of candidates) {
      if (isStopping()) break;
      if (config.dryRun) {
        workerStatus.upsertQueueItem("discover", cand.slug, "skipped", "dry-run");
        workerLogger.info("discover", "dry-run matched GitHub candidate", {
          slug: cand.slug,
          stars: cand.stars,
          type: cand.softwareType,
          packages: cand.packages.length,
        });
        continue;
      }
      workerStatus.upsertQueueItem("discover", cand.slug, "running", `★ ${cand.stars}`);
      workerStatus.setCurrentTask("discover", cand.slug, `由本地模型总结打标并入库（★ ${cand.stars}）`);
      try {
        const readme = cand.readme?.trim() ? cand.readme : (await fetchGithubReadme(cand.repositoryUrl)).readme;
        const { aiSummary, oneLineSummary, shortRole, category, tags, model } = await summarizeReadmeWithLocalModel({
          name: cand.name,
          summary: cand.description,
          platform: cand.platform,
          readme,
          existingTags: state.tagPool,
          locale: "zh",
        });
        const finalTags = tags.length > 0 ? tags : ["系统工具"];
        const extraTranslations: SoftwareTranslations = {};
        for (const extraLocale of config.summaryLocales) {
          if (extraLocale === "zh" || isStopping()) continue;
          try {
            const localized = await summarizeReadmeWithLocalModel({
              name: cand.name,
              summary: cand.description,
              platform: cand.platform,
              readme,
              existingTags: state.tagPool,
              locale: extraLocale,
            });
            extraTranslations[extraLocale] = {
              summary: (localized.oneLineSummary || cand.description).slice(0, 190),
              ...(localized.shortRole ? { shortRole: localized.shortRole } : {}),
              aiSummary: localized.aiSummary,
              model: localized.model,
              updatedAt: new Date().toISOString(),
            };
          } catch (locErr) {
            workerLogger.warn("discover", `secondary locale ${extraLocale} summary skipped for ${cand.slug}`, {
              error: locErr instanceof Error ? locErr.message : String(locErr),
            });
          }
        }
        const primarySha =
          cand.packages.find((p) => p.os === "Windows" && p.arch === "x64" && p.sha256)?.sha256 ??
          cand.packages.find((p) => Boolean(p.sha256))?.sha256 ??
          "";
        const rawSnapshotUrl = extractReadmeSnapshotUrl(readme, cand.repositoryUrl) || cand.ogImage || "";
        let snapshotUrl = rawSnapshotUrl;
        let avatarUrl = "";
        let hostedReadme = readme;
        if (state.r2PublicUrl && config.siteUrl && config.workerToken) {
          const ownerInfo = githubOwnerAvatarInfo(cand.repositoryUrl);
          const [rehostedSnapshot, rehostedAvatar, readmeRes] = await Promise.all([
            rawSnapshotUrl
              ? rehostImageUrlViaServer({
                  sourceUrl: rawSnapshotUrl,
                  kind: "snapshot",
                  keyHint: cand.slug,
                  siteUrl: config.siteUrl,
                  workerToken: config.workerToken,
                  r2PublicUrl: state.r2PublicUrl,
                })
              : Promise.resolve(null),
            ownerInfo
              ? rehostImageUrlViaServer({
                  sourceUrl: ownerInfo.url,
                  kind: "avatar",
                  keyHint: ownerInfo.owner,
                  siteUrl: config.siteUrl,
                  workerToken: config.workerToken,
                  r2PublicUrl: state.r2PublicUrl,
                })
              : Promise.resolve(null),
            rehostReadmeImagesViaServer({
              readme,
              repositoryUrl: cand.repositoryUrl,
              slug: cand.slug,
              siteUrl: config.siteUrl,
              workerToken: config.workerToken,
              r2PublicUrl: state.r2PublicUrl,
            }),
          ]);
          if (rehostedSnapshot) snapshotUrl = rehostedSnapshot;
          if (rehostedAvatar) avatarUrl = rehostedAvatar;
          hostedReadme = readmeRes.readme;
        }
        hostedReadme = hostedReadme.slice(0, MAX_README_LENGTH);
        const safePackages = cand.packages
          .filter((pkg) => SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName))
          .slice(0, 200);
        const uiModes =
          cand.softwareType === "cli"
            ? (["cli"] as const)
            : cand.softwareType === "web_app"
              ? (["web"] as const)
              : undefined;
        const installChannels = await verifySoftwareInstallChannels(
          {
            repositoryUrl: cand.repositoryUrl,
            officialUrl: cand.officialUrl.startsWith("https://") ? cand.officialUrl : cand.repositoryUrl,
            readme: hostedReadme,
          },
          { brewIndexes: await getCachedHomebrewIndexes(), allowWingetSearch: true },
        ).catch(() => []);
        await postRemoteIngest(config, {
          action: "discover",
          slug: cand.slug,
          name: cand.name.slice(0, 120),
          summary: (oneLineSummary || cand.description).slice(0, 190),
          ...(shortRole ? { shortRole: shortRole.slice(0, 64) } : {}),
          description: cand.description.slice(0, 2000),
          category,
          tags: finalTags,
          repositoryUrl: cand.repositoryUrl.slice(0, 300),
          license: (cand.license || "Open Source").slice(0, 60),
          platform: cand.platform.slice(0, 80),
          version: cand.version.slice(0, 80),
          officialUrl: (cand.officialUrl.startsWith("https://") ? cand.officialUrl : cand.repositoryUrl).slice(0, 500),
          sha256: primarySha,
          readme: hostedReadme,
          aiSummary,
          aiSummaryModel: model,
          ...(Object.keys(extraTranslations).length > 0 ? { translations: extraTranslations } : {}),
          stars: cand.stars,
          pushedAt: cand.pushedAt ?? null,
          ...(cand.githubRepoId ? { githubRepoId: String(cand.githubRepoId) } : {}),
          repoCheckedAt: new Date().toISOString(),
          ...(safePackages.length > 0 ? { packagesComplete: cand.packages.length < 200 } : {}),
          ...(uiModes ? { uiModes: [...uiModes], uiSource: "review" as const } : {}),
          source: cand.source ?? ("wide" as const),
          ...(cand.review ? { review: cand.review } : {}),
          previewImageUrl: snapshotUrl,
          avatarUrl,
          packages: safePackages,
          ...(installChannels.length > 0 ? { installChannels } : {}),
        });
        discovered++;
        if (cand.packages.length === 0) {
          markCooldown(packageNoReleaseCooldown, cand.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
        }
        workerStatus.upsertQueueItem("discover", cand.slug, "done", finalTags.join(" / "));
        workerLogger.info("discover", `remote auto-published ${cand.slug}`, {
          type: cand.softwareType,
          packages: cand.packages.length,
          tags: finalTags,
          model,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const persistRejection = shouldPersistDiscoverRejection(error);
        const cooldownMs = persistRejection ? DISCOVER_FAILURE_COOLDOWN_MS : DISCOVER_TRANSIENT_COOLDOWN_MS;
        markDiscoverCandidateFailure(cand.slug, cand.repositoryUrl, cooldownMs);
        if (cand.githubRepoId && persistRejection) {
          await recordDiscoverRejection(config.reviewOutDir, cand.githubRepoId, cand.name, `入库总结失败：${msg}`).catch(() => {});
        }
        const isServer500 = error instanceof RemoteIngestError && error.status === 500;
        workerStatus.upsertQueueItem(
          "discover",
          cand.slug,
          "failed",
          isServer500
            ? `服务端内部错误 (HTTP 500): ${msg}`
            : isTransientSiteError(error)
              ? `网络/回写临时超时，稍后重试: ${msg}`
              : msg,
        );
        workerLogger.warn("discover", `candidate skipped: ${cand.slug}`, {
          error: msg,
          transient: !persistRejection,
          cooldownMinutes: Math.round(cooldownMs / 60_000),
        });
      } finally {
        workerStatus.clearCurrentTask("discover");
      }
    }
    if (!config.once && !isStopping()) {
      if (rateLimited) {
        nextDiscoverAllowedAt = Date.now() + DISCOVER_RATE_LIMIT_COOLDOWN_MS;
      } else if (discovered === 0) {
        nextDiscoverAllowedAt = Date.now() + DISCOVER_IDLE_COOLDOWN_MS;
      }
    }
  }

  workerStatus.setPhase("readme");
  for (const item of state.missingReadmeTargets) {
    if (isStopping()) break;
    if (config.dryRun) {
      workerStatus.upsertQueueItem("readmes", item.slug, "skipped", "dry-run");
      workerLogger.info("readme", "dry-run would fetch README", { slug: item.slug });
      continue;
    }
    workerStatus.upsertQueueItem("readmes", item.slug, "running", "拉取中");
    workerStatus.setCurrentTask("readme", item.slug, `从 GitHub 拉取 README (${item.repositoryUrl})`);
    try {
      const { readme: fetchedReadme } = await fetchGithubReadme(item.repositoryUrl);
      let finalReadme = fetchedReadme;
      if (state.r2PublicUrl && config.siteUrl && config.workerToken) {
        const res = await rehostReadmeImagesViaServer({
          readme: fetchedReadme,
          repositoryUrl: item.repositoryUrl,
          slug: item.slug,
          siteUrl: config.siteUrl,
          workerToken: config.workerToken,
          r2PublicUrl: state.r2PublicUrl,
        });
        finalReadme = res.readme;
      }
      finalReadme = finalReadme.slice(0, MAX_README_LENGTH);
      await postRemoteIngest(config, { action: "readme", slug: item.slug, readme: finalReadme });
      mutatedWikiSlugs.add(item.slug);
      readmesSynced++;
      workerStatus.upsertQueueItem("readmes", item.slug, "done", `${finalReadme.length} 字`);
      workerLogger.info("readme", `remote fetched README for ${item.slug}`, { chars: finalReadme.length });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      workerStatus.upsertQueueItem("readmes", item.slug, "failed", msg);
      workerLogger.warn("readme", `fetch failed for ${item.slug}`, { error: msg });
    } finally {
      workerStatus.clearCurrentTask("readme");
    }
  }

  let summarizeAborted = false;
  if (isLlmConfigured()) {
    workerStatus.setPhase("summarize");
    for (const item of targets) {
      if (isStopping()) break;
      if (!item.readme.trim()) {
        workerStatus.upsertQueueItem("summarize", item.slug, "skipped", "无 README");
        continue;
      }
      if (config.dryRun) {
        workerStatus.upsertQueueItem("summarize", item.slug, "skipped", "dry-run");
        workerLogger.info("langchain", "dry-run would summarize & tag", { slug: item.slug });
        continue;
      }
      for (const targetLocale of item.locales) {
        if (isStopping()) break;
        workerStatus.upsertQueueItem("summarize", item.slug, "running", `本地模型推理中 (${targetLocale})`, targetLocale);
        workerStatus.setCurrentTask(
          "summarize",
          item.slug,
          `调用本地模型总结 README [${targetLocale}] 并自动打标（${item.readme.length} 字）`,
        );
        try {
          const { aiSummary, oneLineSummary, shortRole, tags, model } = await summarizeReadmeWithLocalModel({
            ...item,
            existingTags: state.tagPool,
            locale: targetLocale,
          });
          await postRemoteIngest(config, {
            action: "summary",
            slug: item.slug,
            locale: targetLocale,
            aiSummary,
            ...(oneLineSummary ? { oneLineSummary } : {}),
            ...(shortRole ? { shortRole } : {}),
            tags,
            model,
            ...(item.readmeUpdatedAt ? { readmeUpdatedAt: item.readmeUpdatedAt } : {}),
          });
          mutatedWikiSlugs.add(item.slug);
          summarized++;
          workerStatus.upsertQueueItem("summarize", item.slug, "done", `${targetLocale} · ${model} · ${tags.join("/")}`, targetLocale);
          workerLogger.info("langchain", `remote summarized & tagged ${item.slug} (${targetLocale})`, { model, tags });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (error instanceof RemoteIngestError && error.status === 409) {
            workerStatus.upsertQueueItem("summarize", item.slug, "skipped", msg, targetLocale);
            break;
          }
          const invalid = coolDownInvalidSummary(summaryKey(config, item, targetLocale), error);
          const reason = invalid ? "内容校验失败，冷却 30 分钟" : "服务异常";
          workerStatus.upsertQueueItem("summarize", item.slug, "failed", `${targetLocale} · ${reason} · ${msg}`, targetLocale);
          workerLogger.warn("langchain", `summarization failed for ${item.slug} (${targetLocale})`, { error: msg });
          if (!invalid) {
            llmFailed += 1;
            summarizeAborted = true;
            break;
          }
          break;
        } finally {
          workerStatus.clearCurrentTask("summarize");
        }
      }
      if (summarizeAborted) break;
    }

    if (!summarizeAborted) {
    for (const item of state.releaseNotesTargets ?? []) {
      if (isStopping()) break;
      if (config.dryRun) continue;
      const targetLocales: readonly SupportedLocale[] =
        item.missingLocales?.length ? item.missingLocales : ["zh"];
      workerStatus.setCurrentTask("summarize", item.slug, `抓取并提炼 ${item.version} 多语言更新日志`);
      try {
        const rawNotes =
          item.releaseNotesVersion === item.version && item.releaseNotes.trim()
            ? item.releaseNotes
            : await fetchGithubReleaseNotes(item.repositoryUrl, item.version);
        if (rawNotes === null) {
          workerLogger.warn("langchain", `release notes fetch failed transiently for ${item.slug}, will retry`);
          continue;
        }
        if (!rawNotes.trim()) {
          await postRemoteIngest(config, {
            action: "release-notes",
            slug: item.slug,
            version: item.version,
            locale: targetLocales[0] ?? "zh",
            releaseNotes: rawNotes,
            releaseNotesSummary: "",
          });
          continue;
        }
        for (const targetLocale of targetLocales) {
          if (isStopping()) break;
          const res = await summarizeReleaseNotesWithLocalModel({
            name: item.name,
            version: item.version,
            releaseNotes: rawNotes,
            locale: targetLocale,
          });
          await postRemoteIngest(config, {
            action: "release-notes",
            slug: item.slug,
            version: item.version,
            locale: targetLocale,
            releaseNotes: rawNotes,
            releaseNotesSummary: res.summary,
          });
          if (res.summary) summarized++;
          workerLogger.info("langchain", `remote release notes synced for ${item.slug} (${targetLocale})`, {
            version: item.version,
            hasSummary: Boolean(res.summary),
          });
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        workerLogger.warn("langchain", `release notes sync failed for ${item.slug}`, { error: msg });
      } finally {
        workerStatus.clearCurrentTask("summarize");
      }
    }
    }
  }

  const wikiTargets = !summarizeAborted && !config.dryRun && !isStopping() && isLlmConfigured()
    ? await fetchRemoteWikiTargets(config, "wiki", state.wikiTargets, mutatedWikiSlugs)
    : [];
  const wiki = summarizeAborted ? { updated: 0, failed: 0 } : await updateWikiStage(config, isStopping, wikiTargets);
  const embeddingTargets = !config.dryRun && !isStopping() && process.env.EMBED_URL
    ? await fetchRemoteWikiTargets(config, "embedding", state.wikiEmbeddingTargets, mutatedWikiSlugs)
    : state.wikiEmbeddingTargets;
  await updateEmbeddingStage(config, isStopping, embeddingTargets);
  return { discovered, readmesSynced, summarized: summarized + wiki.updated, llmFailed: llmFailed + wiki.failed };
}

async function runRemotePackagesAndMetaStages(
  config: WorkerConfig,
  state: RemoteWorkerState,
  isStopping: () => boolean,
  opts?: { forceVersionCheck?: boolean; updatePhase?: boolean },
): Promise<{ packagesSynced: number; metaSynced: number }> {
  const updatePhase = opts?.updatePhase ?? true;
  if (updatePhase) workerStatus.setPhase("packages");
  workerStatus.setQueue(
    "packages",
    state.syncPackageTargets.map((i) => i.slug),
  );

  const checkUpdates = opts?.forceVersionCheck ?? shouldCheckReleaseUpdates(config);
  const loadPackagePage = async (after: number) => {
    if (after === 0) return state.syncPackageTargets;
    const url = new URL(`${config.siteUrl}/api/worker/package-targets`);
    url.searchParams.set("after", String(after));
    const { items } = await fetchRemoteWorkerJson<{ items: RemoteWorkerState["syncPackageTargets"] }>(config, url, true);
    return items;
  };

  let packagesSynced = 0;
  let after = 0;
  while (!isStopping()) {
    const pageItems = await loadPackagePage(after);
    if (!pageItems.length) break;

    await runWithConcurrency(pageItems, PACKAGE_VERSION_CHECK_CONCURRENCY, isStopping, async (item) => {
      if (isStopping()) return;
      if (item.hasPackages && !checkUpdates) {
        workerStatus.upsertQueueItem("packages", item.slug, "skipped", `距上次版本检查未到间隔 (${item.version})`);
        return;
      }
      if (!item.hasPackages && !config.once && !config.targetSlug && isInCooldown(packageNoReleaseCooldown, item.slug)) {
        workerStatus.upsertQueueItem("packages", item.slug, "skipped", "无客户端 Release 安装包（冷却中）");
        return;
      }
      workerStatus.upsertQueueItem("packages", item.slug, "running", `检测 ${item.version}`);
      if (updatePhase) {
        workerStatus.setCurrentTask("packages", item.slug, `探测 GitHub 最新 Release（当前 ${item.version}）`);
      }
      let targetVersion = item.version;
      let isNewLatestRelease = false;
      try {
        const latestTag = await fetchLatestGithubReleaseTag(item.repositoryUrl);
        if (latestTag && latestTag !== item.version) {
          targetVersion = latestTag;
          isNewLatestRelease = true;
        }
      } catch {
        // Keep existing version if tag probe fails.
      }
      if (item.hasPackages && !isNewLatestRelease) {
        workerStatus.upsertQueueItem("packages", item.slug, "skipped", `已是最新 ${item.version}`);
        if (updatePhase) workerStatus.clearCurrentTask("packages");
        return;
      }
      if (!item.hasPackages && !isNewLatestRelease && item.version === "latest") {
        markCooldown(packageNoReleaseCooldown, item.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
        workerStatus.upsertQueueItem("packages", item.slug, "skipped", "无 GitHub Release 安装包");
        if (updatePhase) workerStatus.clearCurrentTask("packages");
        return;
      }
      if (config.dryRun) {
        workerStatus.upsertQueueItem("packages", item.slug, "skipped", "dry-run");
        workerLogger.info("packages", "dry-run would sync packages", { slug: item.slug });
        if (updatePhase) workerStatus.clearCurrentTask("packages");
        return;
      }
      try {
        if (updatePhase) workerStatus.updateCurrentDetail(`同步 ${targetVersion} 多平台安装包`, "packages");
        const { tag, packages } = await fetchGithubReleasePackages(item.repositoryUrl, targetVersion, item.platform);
        if (packages.length === 0) {
          markCooldown(packageNoReleaseCooldown, item.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
          workerStatus.upsertQueueItem("packages", item.slug, "skipped", `${tag} 无客户端安装包`);
          return;
        }
        const primaryPkg =
          packages.find((p) => p.os === "Windows" && p.arch === "x64" && p.sha256) ??
          packages.find((p) => Boolean(p.sha256));
        const parsedRepo = parseGithubRepo(item.repositoryUrl);
        const officialUrl =
          isNewLatestRelease && parsedRepo
            ? `https://github.com/${parsedRepo.owner}/${parsedRepo.repo}/releases/tag/${encodeURIComponent(tag)}`
            : item.officialUrl;
        let readme: string | undefined;
        if (isNewLatestRelease) {
          try {
            const rawReadme = (await fetchGithubReadme(item.repositoryUrl)).readme.slice(0, MAX_README_LENGTH);
            if (state.r2PublicUrl && config.siteUrl && config.workerToken) {
              const res = await rehostReadmeImagesViaServer({
                readme: rawReadme,
                repositoryUrl: item.repositoryUrl,
                slug: item.slug,
                siteUrl: config.siteUrl,
                workerToken: config.workerToken,
                r2PublicUrl: state.r2PublicUrl,
              });
              readme = res.readme.slice(0, MAX_README_LENGTH);
            } else {
              readme = rawReadme;
            }
          } catch {
            // Preserve existing README on transient failure.
          }
        }
        const safePackages = packages.filter((pkg) => SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName)).slice(0, 200);
        if (!safePackages.length) {
          workerStatus.upsertQueueItem("packages", item.slug, "skipped", "无合规安装包文件名");
          return;
        }
        await postRemoteIngest(config, {
          action: "packages",
          slug: item.slug,
          version: tag,
          officialUrl,
          sha256: primaryPkg?.sha256 ?? "",
          readme,
          isNewLatestRelease,
          previousVersion: item.version,
          packagesComplete: packages.length < 200,
          packagesCheckedAt: new Date().toISOString(),
          packages: safePackages,
        });
        packagesSynced++;
        workerStatus.upsertQueueItem("packages", item.slug, "done", `${tag} · ${packages.length} 个包`);
        workerLogger.info("packages", `remote synced packages for ${item.slug}`, { count: packages.length });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (!item.hasPackages) {
          markCooldown(packageNoReleaseCooldown, item.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
        }
        workerStatus.upsertQueueItem("packages", item.slug, "failed", msg);
        workerLogger.warn("packages", `sync failed for ${item.slug}`, { error: msg });
      } finally {
        if (updatePhase) workerStatus.clearCurrentTask("packages");
      }
    });

    if (pageItems.length < PACKAGE_SYNC_BATCH_SIZE) break;
    after = pageItems[pageItems.length - 1]!.id;
  }
  if (checkUpdates && !config.once && !config.targetSlug && !isStopping()) {
    lastVersionCheckMs = Date.now();
  }

  let metaSynced = 0;
  await runWithConcurrency(state.metaTargets ?? [], META_SYNC_CONCURRENCY, isStopping, async (item) => {
    if (isStopping() || config.dryRun) return;
    if (!config.once && !config.targetSlug && isInCooldown(metaSyncCooldown, item.slug)) return;
    try {
      const [{ meta, snapshot }, apiMeta, latestRel] = await Promise.all([
        resolveLatestMetaAndSnapshot(item),
        fetchGithubRepoApiMetadata(item.repositoryUrl),
        fetchLatestOfficialRelease(item.repositoryUrl),
      ]);
      const apiOk = apiMeta.ok ? apiMeta.data : null;
      const relPayload = latestRel.ok
        ? latestRel.status === "found"
          ? { releaseTag: latestRel.tagName, releasePublishedAt: latestRel.publishedAt, releaseCheckedAt: latestRel.checkedAt }
          : apiOk
            ? { releaseTag: null, releasePublishedAt: null, releaseCheckedAt: latestRel.checkedAt }
            : {}
        : {};
      let nextPreviewUrl = snapshot.url;
      let replacePreviewImage = snapshot.replace;
      let nextAvatarUrl: string | undefined;
      let replaceAvatarUrl = false;

      if (state.r2PublicUrl && config.siteUrl && config.workerToken) {
        const currentPreviewOnR2 = isHostedOnR2(item.previewImageUrl, state.r2PublicUrl);
        if (nextPreviewUrl && !isHostedOnR2(nextPreviewUrl, state.r2PublicUrl)) {
          const rehosted = await rehostImageUrlViaServer({
            sourceUrl: nextPreviewUrl,
            kind: "snapshot",
            keyHint: item.slug,
            siteUrl: config.siteUrl,
            workerToken: config.workerToken,
            r2PublicUrl: state.r2PublicUrl,
          });
          if (rehosted) {
            nextPreviewUrl = rehosted;
            replacePreviewImage = rehosted !== item.previewImageUrl;
          } else if (currentPreviewOnR2) {
            // Preserve existing hosted R2 snapshot if candidate rehost fails transiently
            nextPreviewUrl = item.previewImageUrl;
            replacePreviewImage = false;
          }
        }

        if (!isHostedOnR2(item.avatarUrl, state.r2PublicUrl)) {
          const ownerInfo = githubOwnerAvatarInfo(item.repositoryUrl);
          if (ownerInfo) {
            const rehostedAvatar = await rehostImageUrlViaServer({
              sourceUrl: ownerInfo.url,
              kind: "avatar",
              keyHint: ownerInfo.owner,
              siteUrl: config.siteUrl,
              workerToken: config.workerToken,
              r2PublicUrl: state.r2PublicUrl,
            });
            if (rehostedAvatar) {
              nextAvatarUrl = rehostedAvatar;
              replaceAvatarUrl = true;
            }
          }
        }
      }

      await postRemoteIngest(config, {
        action: "meta",
        slug: item.slug,
        stars: (apiOk?.stars ?? 0) > 0 ? apiOk!.stars : meta.stars,
        pushedAt: apiOk?.pushedAt ?? meta.pushedAt ?? null,
        ...(apiOk ? { githubRepoId: apiOk.repoId, githubArchived: apiOk.archived, repoCheckedAt: apiOk.observedAt } : {}),
        ...relPayload,
        previewImageUrl: nextPreviewUrl,
        replacePreviewImage,
        ...(nextAvatarUrl !== undefined ? { avatarUrl: nextAvatarUrl, replaceAvatarUrl } : {}),
      });
      metaSynced++;
      markCooldown(metaSyncCooldown, item.slug, META_SYNC_COOLDOWN_MS);
      workerLogger.info("meta", `remote synced GitHub meta & snapshot for ${item.slug}`, {
        stars: meta.stars,
        hasSnapshot: Boolean(nextPreviewUrl),
        snapshotUpdated: replacePreviewImage,
        avatarUpdated: replaceAvatarUrl,
      });
    } catch (error) {
      workerLogger.warn("meta", `meta sync failed for ${item.slug}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  await syncInstallChannelsStage(config, isStopping, state.installChannelTargets ?? []);

  return { packagesSynced, metaSynced };
}

export async function syncInstallChannelsStage(
  config: WorkerConfig,
  isStopping: () => boolean,
  remoteTargets?: RemoteWorkerState["installChannelTargets"],
): Promise<number> {
  if (config.dryRun || isStopping()) return 0;
  const targets = config.siteUrl
    ? (remoteTargets ?? [])
    : await db()
        .select({
          id: software.id,
          slug: software.slug,
          name: software.name,
          repositoryUrl: software.repositoryUrl,
          officialUrl: software.officialUrl,
          readme: software.readme,
        })
        .from(software)
        .where(
          and(
            eq(software.published, true),
            sql`NOT EXISTS (SELECT 1 FROM ${softwareInstallChannels} c WHERE c.software_id = ${software.id})`,
            ...(config.targetSlug ? [eq(software.slug, config.targetSlug)] : []),
          ),
        )
        .orderBy(desc(software.stars), asc(software.id))
        .limit(25);

  const pending = targets.filter((t) => config.once || config.targetSlug || !isInCooldown(installChannelCooldown, t.slug));
  if (!pending.length) return 0;

  const brewIndexes = await getCachedHomebrewIndexes();
  let synced = 0;

  await runWithConcurrency(pending, 2, isStopping, async (item) => {
    if (isStopping()) return;
    try {
      const channels = await verifySoftwareInstallChannels(
        { repositoryUrl: item.repositoryUrl, officialUrl: item.officialUrl, readme: item.readme },
        { brewIndexes, allowWingetSearch: true },
      );
      if (channels.length === 0) {
        markCooldown(installChannelCooldown, item.slug, INSTALL_CHANNEL_EMPTY_COOLDOWN_MS);
        return;
      }
      if (config.siteUrl) {
        await postRemoteIngest(config, {
          action: "install-channels",
          slug: item.slug,
          channels,
        });
      } else {
        await upsertLocalInstallChannels(item.id, channels);
      }
      synced++;
      workerLogger.info("maintenance", `verified install channels for ${item.slug}`, {
        managers: channels.map((c) => c.manager),
      });
    } catch (error) {
      workerLogger.warn("maintenance", `install channel verification failed for ${item.slug}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  return synced;
}

export async function syncReleaseNotesStage(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<number> {
  if (!isLlmConfigured() || config.dryRun) return 0;

  const nonZhLocales = config.summaryLocales.filter((loc) => loc !== "zh");
  const cond = and(
    eq(software.published, true),
    ne(software.version, ""),
    ne(software.version, "latest"),
    or(
      ne(software.releaseNotesVersion, software.version),
      and(eq(software.releaseNotesSummary, ""), ne(software.releaseNotes, "")),
      ...nonZhLocales.map(
        (loc) => sql`(
          ${software.releaseNotes} <> ''
          AND (
            coalesce(${software.translations} -> ${loc} ->> 'releaseNotesSummary', '') = ''
            OR coalesce(${software.translations} -> ${loc} ->> 'releaseNotesVersion', '') <> ${software.version}
          )
        )`,
      ),
    ),
    or(
      isNull(software.releaseNotesUpdatedAt),
      ne(software.releaseNotesVersion, software.version),
      ...nonZhLocales.map(
        (loc) => sql`coalesce(${software.translations} -> ${loc} ->> 'releaseNotesSummary', '') = ''`,
      ),
      lt(software.releaseNotesUpdatedAt, sql`now() - interval '7 days'`),
    ),
    ...(config.targetSlug ? [eq(software.slug, config.targetSlug)] : []),
  );

  const targets = await db()
    .select({
      id: software.id,
      slug: software.slug,
      name: software.name,
      displayName: software.displayName,
      repositoryUrl: software.repositoryUrl,
      version: software.version,
      releaseNotes: software.releaseNotes,
      releaseNotesSummary: software.releaseNotesSummary,
      releaseNotesVersion: software.releaseNotesVersion,
      translations: software.translations,
    })
    .from(software)
    .where(cond)
    .orderBy(desc(software.stars), asc(software.id))
    .limit(config.summarizeLimit);

  let updated = 0;
  for (const item of targets) {
    if (isStopping()) break;
    workerStatus.setCurrentTask("summarize", item.slug, `抓取并提炼 ${item.version} 多语言更新日志`);
    try {
      const rawNotes =
        item.releaseNotesVersion === item.version && item.releaseNotes.trim()
          ? item.releaseNotes
          : await fetchGithubReleaseNotes(item.repositoryUrl, item.version);
      if (rawNotes === null) {
        workerLogger.warn("langchain", `local release notes fetch failed transiently for ${item.slug}, will retry`);
        continue;
      }

      if (!rawNotes.trim()) {
        await db()
          .update(software)
          .set({
            releaseNotes: rawNotes,
            releaseNotesSummary: "",
            releaseNotesVersion: item.version,
            releaseNotesUpdatedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(and(eq(software.id, item.id), eq(software.version, item.version)));
        continue;
      }

      const existingTranslations = (item.translations as SoftwareTranslations | null) ?? {};
      const missingLocales = config.summaryLocales.filter((loc) => {
        if (loc === "zh") {
          return item.releaseNotesVersion !== item.version || !item.releaseNotesSummary.trim();
        }
        const entry = existingTranslations[loc];
        return entry?.releaseNotesVersion !== item.version || !entry?.releaseNotesSummary?.trim();
      });
      const targetLocales = missingLocales.length > 0 ? missingLocales : config.summaryLocales;

      for (const targetLocale of targetLocales) {
        if (isStopping()) break;
        const res = await summarizeReleaseNotesWithLocalModel({
          name: item.displayName?.trim() || item.name,
          version: item.version,
          releaseNotes: rawNotes,
          locale: targetLocale,
        });
        const mergedSql = mergeTranslationPatchSql(targetLocale, {
          releaseNotesSummary: res.summary,
          releaseNotesVersion: item.version,
          releaseNotesUpdatedAt: new Date().toISOString(),
        });
        await db()
          .update(software)
          .set(
            targetLocale === "zh"
              ? {
                  releaseNotes: rawNotes,
                  releaseNotesSummary: res.summary,
                  releaseNotesVersion: item.version,
                  releaseNotesUpdatedAt: sql`now()`,
                  translations: mergedSql,
                  updatedAt: sql`now()`,
                }
              : {
                  releaseNotes: rawNotes,
                  translations: mergedSql,
                  updatedAt: sql`now()`,
                },
          )
          .where(and(eq(software.id, item.id), eq(software.version, item.version)));
        if (res.summary) updated++;
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      workerLogger.warn("langchain", `local release notes sync failed for ${item.slug}`, { error: msg });
    } finally {
      workerStatus.clearCurrentTask("summarize");
    }
  }
  return updated;
}

/** 仅执行 AI 发现 + README 补全 + LangChain 总结（GPU 流水线，不被版本全库扫描阻塞） */
export async function runAiPipelineSweep(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<{ discovered: number; readmesSynced: number; summarized: number; llmFailed: number }> {
  if (config.siteUrl) {
    const state = await fetchRemoteState(config, "ai");
    const res = await runRemoteAiStages(config, state, isStopping);
    return {
      discovered: res.discovered,
      readmesSynced: res.readmesSynced,
      summarized: res.summarized,
      llmFailed: res.llmFailed,
    };
  }
  const discovered = await discoverGithubSoftwareStage(config, isStopping);
  const readmesSynced = await syncReadmesStage(config, isStopping);
  const { summarized, failed } = await summarizeWithLangChainStage(config, isStopping);
  const notesSummarized = await syncReleaseNotesStage(config, isStopping);
  const wiki = await updateWikiStage(config, isStopping);
  await updateEmbeddingStage(config, isStopping);
  return { discovered, readmesSynced, summarized: summarized + notesSummarized + wiki.updated, llmFailed: failed + wiki.failed };
}

/** 后台非阻塞巡检：8 并发检测全库 GitHub Release 更新 + 4 并发刷新 Star/快照，不阻塞 AI */
export async function runBackgroundMaintenanceOnce(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<{ packagesSynced: number; metaSynced: number }> {
  if (config.siteUrl) {
    const state = await fetchRemoteState(config, "maintenance");
    const result = await runRemotePackagesAndMetaStages(config, state, isStopping, {
      forceVersionCheck: true,
      updatePhase: false,
    });
    return result;
  }
  const packagesSynced = await syncPackagesStage(config, isStopping);
  const metaSynced = await syncMetaStage(config, isStopping);
  await syncInstallChannelsStage(config, isStopping);
  return { packagesSynced, metaSynced };
}

async function runRemoteWorkerSweep(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<SweepMetrics> {
  const state = await fetchRemoteState(config);
  const aiRes = await runRemoteAiStages(config, state, isStopping);
  const { packagesSynced } = await runRemotePackagesAndMetaStages(config, state, isStopping);

  return {
    discovered: aiRes.discovered,
    packagesSynced,
    readmesSynced: aiRes.readmesSynced,
    summarized: aiRes.summarized,
    llmFailed: aiRes.llmFailed,
  };
}

/** 按顺序编排一轮完整的 GitHub 采集、包同步、README 拉取、LangChain AI 打标总结任务 */
export async function runWorkerSweep(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<SweepMetrics> {
  if (config.siteUrl) {
    return runRemoteWorkerSweep(config, isStopping);
  }
  const discovered = await discoverGithubSoftwareStage(config, isStopping);
  const packagesSynced = await syncPackagesStage(config, isStopping);
  const readmesSynced = await syncReadmesStage(config, isStopping);
  await syncMetaStage(config, isStopping);
  const { summarized, failed } = await summarizeWithLangChainStage(config, isStopping);
  const notesSummarized = await syncReleaseNotesStage(config, isStopping);
  const wiki = await updateWikiStage(config, isStopping);
  await updateEmbeddingStage(config, isStopping);

  return {
    discovered,
    packagesSynced,
    readmesSynced,
    summarized: summarized + notesSummarized + wiki.updated,
    llmFailed: failed + wiki.failed,
  };
}
