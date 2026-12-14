import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { isBaiduSensitiveSoftware, loadBaiduWebCookie } from "@openpick/server-core/baidu";
import {
  clearBaiduMirror,
  ensureTagsInDictionary,
  getDictionaryTagNames,
  mirrorNeedsSync,
  recordPackageMirror,
  syncPackagesForSoftware,
} from "@openpick/server-core/catalog-store";
import { db, software, softwarePackages } from "@openpick/server-core/db";
import {
  extractReadmeSnapshotUrl,
  fetchGithubReadme,
  fetchGithubReleaseNotes,
  fetchGithubReleasePackages,
  fetchGithubRepoHtmlMetadata,
  fetchLatestGithubReleaseTag,
  isRedistributableLicense,
  parseGithubRepo,
  resolveFreshSoftwareSnapshotUrl,
  type ParsedReleaseAsset,
} from "@openpick/server-core/github";
import {
  generateWikiScenario,
  isLlmConfigured,
  summarizeReadmeWithLocalModel,
  summarizeReleaseNotesWithLocalModel,
} from "@openpick/server-core/summarize";
import { MAX_README_LENGTH, PACKAGE_SYNC_BATCH_SIZE, type WorkerIngestInput } from "@openpick/shared/worker";
import type { SupportedLocale } from "@openpick/shared/i18n";
import type { SoftwareTranslations } from "@openpick/shared/software";
import { MIRROR_PLATFORMS, selectMirrorPackages } from "@openpick/shared/mirror-packages";
import {
  BaiduResourceViolationError,
  hasBypyAuth,
  maybeKeepAliveBaiduSession,
  resolveBypyRunner,
  ShareLinkError,
  uploadAndSharePackagesToBaidu,
  type BaiduSyncPackage,
} from "./baidu.ts";
import { embedText, embeddingVersion } from "@openpick/server-core/embedding";
import { pendingEmbeddings, saveEmbedding, pendingWiki, saveWiki, type WikiTarget } from "@openpick/server-core/wiki";
import type { WorkerConfig } from "./config.ts";
import { discoverGithubSoftwareWithAi, recordDiscoverRejection } from "./discover.ts";
import { workerLogger } from "./logger.ts";
import { runSnapshotMirrorCleanup } from "./mirror-cleanup.ts";
import {
  claimMissingPackageRescan,
  clearMissingPackageSource,
  getMissingPackageSource,
  listMissingPackageSlugs,
  recordMissingPackageSource,
} from "./mirror-source.ts";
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
  baiduSynced: number;
  llmFailed: number;
  fatalStopReason?: string;
}

export const DISCOVER_FAILURE_COOLDOWN_MS = 6 * 3600_000;
export const DISCOVER_TRANSIENT_COOLDOWN_MS = 15 * 60_000;
export const DISCOVER_IDLE_COOLDOWN_MS = 3 * 60_000;
export const DISCOVER_RATE_LIMIT_COOLDOWN_MS = 15 * 60_000;
export const META_SYNC_COOLDOWN_MS = 6 * 3600_000;
export const PACKAGE_NO_RELEASE_COOLDOWN_MS = 12 * 3600_000;
export const MIRROR_NOT_FOUND_COOLDOWN_MS = 12 * 3600_000;
export const MIRROR_TRANSIENT_COOLDOWN_MS = 30 * 60_000;
export const PACKAGE_VERSION_CHECK_CONCURRENCY = 8;
export const META_SYNC_CONCURRENCY = 4;

/** 根据网盘镜像失败原因决定单软件冷却时长：404/410/超体积等硬错误冷却 12 小时，瞬时网络/超时失败冷却 30 分钟 */
export function classifyMirrorFailureCooldownMs(errorMessage: string): number {
  if (/(?:\((?:404|410)\)|HTTP\s*(?:404|410)|安装包体积超过|拒绝访问|拒绝保存|不安全的安装包)/i.test(errorMessage)) {
    return MIRROR_NOT_FOUND_COOLDOWN_MS;
  }
  return MIRROR_TRANSIENT_COOLDOWN_MS;
}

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
const baiduFailureCooldown = new Map<string, number>();
let nextDiscoverAllowedAt = 0;

function getPackageSourceForRescan(slug: string, version: string) {
  const source = getMissingPackageSource(slug);
  if (source && source.version !== version) {
    clearMissingPackageSource(slug, source);
    return undefined;
  }
  return source;
}

function hasReplacementPackages(tag: string, packages: ParsedReleaseAsset[], missingUrls: ReadonlySet<string>): boolean {
  return packages.every((pkg) => !missingUrls.has(pkg.officialUrl)) &&
    selectMirrorPackages(packages.map((pkg) => ({ ...pkg, version: tag }))).length > 0;
}

function recordMirrorFailure(
  cooldown: Map<string, number>, item: { slug: string; version: string }, error: unknown, message: string,
): number {
  const sourceCooldown = recordMissingPackageSource(item.slug, item.version, error);
  if (sourceCooldown) return sourceCooldown;
  const cooldownMs = classifyMirrorFailureCooldownMs(message);
  markCooldown(cooldown, item.slug, cooldownMs);
  return cooldownMs;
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
 * 检测到新版本后直接覆盖为最新版本（自动清理旧版本安装包记录并触发新版本网盘同步，不保留历史版本）。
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
      const source = getPackageSourceForRescan(item.slug, item.version);
      const rescan = !config.dryRun && claimMissingPackageRescan(source);
      const existingPkgs = await db()
        .select({ id: softwarePackages.id })
        .from(softwarePackages)
        .where(eq(softwarePackages.softwareId, item.id))
        .limit(1);

      let hasNewRelease = false;
      if (existingPkgs.length > 0 && !rescan) {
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

      if (existingPkgs.length > 0 && !hasNewRelease && !rescan) return;
      if (config.dryRun) {
        workerLogger.info("packages", "dry-run would sync packages", { slug: item.slug });
        return;
      }

      try {
        const pkgs = await syncPackagesForSoftware(item, {
          checkLatest: true,
          ...(source ? { acceptPackages: (tag, packages) => hasReplacementPackages(tag, packages, source.urls) } : {}),
        });
        if (source && pkgs.length === 0) return;
        if (source) clearMissingPackageSource(item.slug, source);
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
    and(eq(software.previewImageUrl, ""), lt(software.updatedAt, sql`now() - interval '24 hours'`)),
    lt(software.updatedAt, sql`now() - interval '7 days'`),
  );
  const whereClause = config.targetSlug ? and(needsMeta, eq(software.slug, config.targetSlug)) : needsMeta;
  const pending = await db()
    .select()
    .from(software)
    .where(whereClause)
    .orderBy(asc(software.updatedAt), asc(software.id))
    .limit(10);

  let synced = 0;
  await runWithConcurrency(pending, META_SYNC_CONCURRENCY, isStopping, async (item) => {
    if (isStopping() || config.dryRun) return;
    if (!config.once && !config.targetSlug && isInCooldown(metaSyncCooldown, item.slug)) return;
    try {
      const { meta, snapshot } = await resolveLatestMetaAndSnapshot(item);
      await db()
        .update(software)
        .set({
          stars: meta.stars > 0 ? meta.stars : item.stars,
          ...(meta.pushedAt ? { pushedAt: meta.pushedAt } : {}),
          ...(snapshot.changed ? { previewImageUrl: snapshot.url } : {}),
          updatedAt: sql`now()`,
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

/**
 * 阶段 4：通过 LangChain 串行调用 Mac 本地模型，为缺少 AI 概要、缺少类型标签或 README 已更新的项目生成总结与标签。
 * 为保护单卡/统一内存的本地模型并发上限（--parallel 1），本阶段严格串行且遇到连续失败立即中止本轮。
 */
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
    eq(software.aiSummary, ""),
    sql`cardinality(${software.tags}) = 0`,
    isNull(software.aiSummaryUpdatedAt),
    lt(software.aiSummaryUpdatedAt, software.readmeUpdatedAt),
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
    .limit(config.summarizeLimit);

  let summarized = 0;
  let failed = 0;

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
    const targetLocales = missingLocales.length > 0 ? missingLocales : config.summaryLocales;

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
        failed++;
        workerLogger.warn("langchain", `summarization failed for ${item.slug} (${targetLocale})`, {
          error: error instanceof Error ? error.message : String(error),
        });
        return { summarized, failed };
      }
    }
  }

  return { summarized, failed };
}

export async function baiduSyncStage(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<number> {
  if (!config.baidu) return 0;
  const runner = resolveBypyRunner();
  const hasWebCookie = Boolean(loadBaiduWebCookie());
  if (!hasWebCookie && (!runner || !hasBypyAuth())) {
    workerLogger.warn("baidu", "neither Baidu web cookie (~/.bypy/cookie.txt) nor authorized bypy found; skipping Baidu stage");
    return 0;
  }
  if (!config.dryRun) {
    await maybeKeepAliveBaiduSession();
  }

  const hasCurrentVersionPkg = sql`EXISTS (
    SELECT 1 FROM ${softwarePackages}
    WHERE ${softwarePackages.softwareId} = ${software.id}
      AND ${softwarePackages.version} = ${software.version}
      AND ${inArray(softwarePackages.os, MIRROR_PLATFORMS)}
  )`;
  const baiduCond = and(
    eq(software.published, true),
    mirrorNeedsSync("baidu"),
    hasCurrentVersionPkg,
  );
  const rawTargets = await db()
    .select({
      id: software.id,
      slug: software.slug,
      name: software.name,
      repositoryUrl: software.repositoryUrl,
      version: software.version,
      license: software.license,
      sha256: software.sha256,
    })
    .from(software)
    .where(config.targetSlug ? and(baiduCond, eq(software.slug, config.targetSlug)) : baiduCond)
    .orderBy(asc(software.id))
    .limit(Math.min(50, config.baiduLimit * 4));

  const targets = rawTargets.filter((item) => {
    if (!config.once && !config.targetSlug && (isInCooldown(baiduFailureCooldown, item.slug) ||
      getMissingPackageSource(item.slug)?.version === item.version)) {
      return false;
    }
    if (!isRedistributableLicense(item.license)) {
      workerLogger.warn("baidu", `skipping non-redistributable license for ${item.slug}`, {
        license: item.license,
      });
      return false;
    }
    if (isBaiduSensitiveSoftware(item)) {
      workerLogger.warn("baidu", `skipping Baidu-sensitive software ${item.slug} (use xunlei/official instead)`);
      return false;
    }
    return true;
  }).slice(0, config.baiduLimit);

  if (!targets.length) return 0;

  const pkgRows = await db()
    .select()
    .from(softwarePackages)
    .where(inArray(softwarePackages.softwareId, targets.map((t) => t.id)))
    .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));

  let synced = 0;
  for (const item of targets) {
    if (isStopping()) break;
    const pkgs = selectMirrorPackages(pkgRows.filter((p) => p.softwareId === item.id && p.version === item.version));
    if (!pkgs.length) continue;
    if (config.dryRun) {
      workerLogger.info("baidu", "dry-run would upload packages & create share link", { slug: item.slug, count: pkgs.length });
      continue;
    }
    try {
      const { baiduUrl, packageHashes, managedFolder } = await uploadAndSharePackagesToBaidu(item.slug, pkgs, runner, isStopping);
      if (!await recordPackageMirror(item, { baiduUrl }, packageHashes, { managedFolder })) continue;
      baiduFailureCooldown.delete(item.slug.toLowerCase());
      synced++;
      workerLogger.info("baidu", `synced Baidu Netdisk for ${item.slug}`, { shared: Boolean(baiduUrl) });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (error instanceof BaiduResourceViolationError) {
        await clearBaiduMirror(item.id, { block: true, failedVersion: item.version });
        workerStatus.upsertQueueItem("baidu", item.slug, "skipped", `已自动跳过百度同步: ${msg}`);
        workerLogger.warn("baidu", `Baidu rejected ${item.slug} ${item.version}`, {
          errno: error.errno,
          error: msg,
        });
        continue;
      }
      workerStatus.upsertQueueItem("baidu", item.slug, "failed", msg);
      if (error instanceof ShareLinkError) {
        workerLogger.error("baidu", `分享链接创建/转存失败，立即停止任务: ${item.slug}`, { error: msg });
        throw error;
      }
      const cooldownMs = recordMirrorFailure(baiduFailureCooldown, item, error, msg);
      workerLogger.warn("baidu", `Baidu sync failed for ${item.slug}`, {
        error: msg,
        cooldownMinutes: Math.round(cooldownMs / 60_000),
      });
    }
  }
  return synced;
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
  baiduTargets?: Array<{
    id: number;
    slug: string;
    name?: string;
    repositoryUrl?: string;
    version: string;
    license?: string;
    sha256: string;
    packages: BaiduSyncPackage[];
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

type WorkerStateScope = "all" | "ai" | "mirror" | "maintenance";

async function fetchRemoteState(
  config: WorkerConfig,
  scope: WorkerStateScope = "all",
): Promise<RemoteWorkerState> {
  const url = new URL(`${config.siteUrl}/api/worker/state`);
  if (scope !== "all") url.searchParams.set("scope", scope);
  url.searchParams.set("summarizeLimit", String(config.summarizeLimit));
  url.searchParams.set("baiduLimit", String(config.baiduLimit));
  url.searchParams.set("summaryLocales", config.summaryLocales.join(","));
  if (config.targetSlug) {
    url.searchParams.set("slug", config.targetSlug);
  } else if (!config.once) {
    const missing = listMissingPackageSlugs();
    const cooledBaidu = [...new Set([...missing, ...collectActiveCooldownKeys(baiduFailureCooldown)])].slice(0, 100);
    if (cooledBaidu.length > 0) url.searchParams.set("excludeBaiduSlugs", cooledBaidu.join(","));
  }
  return fetchRemoteWorkerJson<RemoteWorkerState>(config, url, true);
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
  const base = process.env.EMBED_URL;
  if (!base || config.dryRun || isStopping()) return;
  const targets = config.siteUrl ? remoteTargets ?? [] : await pendingEmbeddings(config.summarizeLimit, config.targetSlug);
  for (const { slug, revision, source } of targets) {
    if (isStopping()) break;
    try {
      const vector = Array.from(await embedText(base, source, 15_000));
      if (isStopping()) break;
      if (config.siteUrl) {
        await postRemoteIngest(config, { action: "wiki-embedding", slug, revision, model: embeddingVersion, vector });
      } else {
        await saveEmbedding(slug, revision, vector);
      }
    } catch (error) {
      if (error instanceof RemoteIngestError && error.status === 409 && !error.body.includes("Embedding model mismatch")) {
        workerLogger.info("wiki", `向量版本已变更，跳过 ${slug}`);
        continue;
      }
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
  hooks?: { onNewMirrorTargets?: () => void },
): Promise<{
  discovered: number;
  readmesSynced: number;
  summarized: number;
  llmFailed: number;
  discoveredBaidu: NonNullable<RemoteWorkerState["baiduTargets"]>;
}> {
  let discovered = 0;
  let readmesSynced = 0;
  let summarized = 0;
  let llmFailed = 0;
  const discoveredBaidu: NonNullable<RemoteWorkerState["baiduTargets"]> = [];
  const mutatedWikiSlugs = new Set<string>();

  workerStatus.setQueue(
    "readmes",
    state.missingReadmeTargets.map((i) => i.slug),
  );
  workerStatus.setQueue(
    "summarize",
    state.summarizeTargets.map((i) => i.slug),
  );

  if (shouldRunDiscoverStage(config)) {
    workerStatus.setPhase("discover");
    const { candidates, rateLimited } = await discoverGithubSoftwareWithAi({
      existingSlugs: new Set([
        ...state.existingSlugs,
        ...collectActiveCooldownKeys(discoverSlugCooldown),
      ]),
      existingRepos: new Set([
        ...state.existingRepos,
        ...collectActiveCooldownKeys(discoverRepoCooldown),
      ]),
      maxResults: config.discoverLimit,
      cacheDir: config.reviewOutDir,
      isStopping,
    });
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
        await postRemoteIngest(config, {
          action: "discover",
          slug: cand.slug,
          name: cand.name,
          summary: (oneLineSummary || cand.description).slice(0, 190),
          ...(shortRole ? { shortRole } : {}),
          description: cand.description,
          category,
          tags: finalTags,
          repositoryUrl: cand.repositoryUrl,
          license: cand.license,
          platform: cand.platform,
          version: cand.version,
          officialUrl: cand.officialUrl,
          sha256: primarySha,
          readme: hostedReadme,
          aiSummary,
          aiSummaryModel: model,
          ...(Object.keys(extraTranslations).length > 0 ? { translations: extraTranslations } : {}),
          stars: cand.stars,
          pushedAt: cand.pushedAt ?? null,
          previewImageUrl: snapshotUrl,
          avatarUrl,
          packages: cand.packages,
        });
        discovered++;
        if (cand.packages.length === 0) {
          markCooldown(packageNoReleaseCooldown, cand.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
        }
        workerStatus.upsertQueueItem("discover", cand.slug, "done", finalTags.join(" / "));
        const mirrorPackages = selectMirrorPackages(cand.packages.map((pkg) => ({ ...pkg, version: cand.version })));
        if (mirrorPackages.length > 0) {
          const mirrorTarget = {
            id: 0,
            slug: cand.slug,
            name: cand.name,
            repositoryUrl: cand.repositoryUrl,
            version: cand.version,
            license: cand.license,
            sha256: primarySha,
            packages: mirrorPackages,
          };
          if (!isBaiduSensitiveSoftware(mirrorTarget)) {
            discoveredBaidu.push(mirrorTarget);
            hooks?.onNewMirrorTargets?.();
          }
        }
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
        workerStatus.upsertQueueItem(
          "discover",
          cand.slug,
          "failed",
          isTransientSiteError(error) ? `网络/回写临时超时，稍后重试: ${msg}` : msg,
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

  if (isLlmConfigured()) {
    workerStatus.setPhase("summarize");
    for (const item of state.summarizeTargets) {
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
      const targetLocales: readonly SupportedLocale[] =
        item.missingLocales?.length ? item.missingLocales : ["zh"];
      let abortedOnLlm = false;
      for (const targetLocale of targetLocales) {
        if (isStopping()) break;
        workerStatus.upsertQueueItem("summarize", item.slug, "running", `本地模型推理中 (${targetLocale})`);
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
          workerStatus.upsertQueueItem("summarize", item.slug, "done", `${targetLocale} · ${model} · ${tags.join("/")}`);
          workerLogger.info("langchain", `remote summarized & tagged ${item.slug} (${targetLocale})`, { model, tags });
        } catch (error) {
          llmFailed++;
          abortedOnLlm = true;
          const msg = error instanceof Error ? error.message : String(error);
          workerStatus.upsertQueueItem("summarize", item.slug, "failed", msg);
          workerLogger.warn("langchain", `summarization failed for ${item.slug} (${targetLocale})`, { error: msg });
          break;
        } finally {
          workerStatus.clearCurrentTask("summarize");
        }
      }
      if (abortedOnLlm) break;
    }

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

  const wikiTargets = !config.dryRun && !isStopping() && isLlmConfigured()
    ? await fetchRemoteWikiTargets(config, "wiki", state.wikiTargets, mutatedWikiSlugs)
    : state.wikiTargets;
  const wiki = await updateWikiStage(config, isStopping, wikiTargets);
  const embeddingTargets = !config.dryRun && !isStopping() && process.env.EMBED_URL
    ? await fetchRemoteWikiTargets(config, "embedding", state.wikiEmbeddingTargets, mutatedWikiSlugs)
    : state.wikiEmbeddingTargets;
  await updateEmbeddingStage(config, isStopping, embeddingTargets);
  return { discovered, readmesSynced, summarized: summarized + wiki.updated, llmFailed: llmFailed + wiki.failed, discoveredBaidu };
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
      const source = getPackageSourceForRescan(item.slug, item.version);
      const rescan = !config.dryRun && claimMissingPackageRescan(source);
      if (item.hasPackages && !checkUpdates && !rescan) {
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
      if (item.hasPackages && !isNewLatestRelease && !rescan) {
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
        if (source && !hasReplacementPackages(tag, packages, source.urls)) {
          workerStatus.upsertQueueItem("packages", item.slug, "skipped", `${tag} 暂无替代安装包，保留下载冷却`);
          return;
        }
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
        await postRemoteIngest(config, {
          action: "packages",
          slug: item.slug,
          version: tag,
          officialUrl,
          sha256: primaryPkg?.sha256 ?? "",
          readme,
          isNewLatestRelease,
          previousVersion: item.version,
          packages,
        });
        if (source) clearMissingPackageSource(item.slug, source);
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
      const { meta, snapshot } = await resolveLatestMetaAndSnapshot(item);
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
        stars: meta.stars,
        pushedAt: meta.pushedAt ?? null,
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

  return { packagesSynced, metaSynced };
}

async function runRemoteBaiduTargets(
  config: WorkerConfig,
  targets: NonNullable<RemoteWorkerState["baiduTargets"]>,
  isStopping: () => boolean,
): Promise<{ synced: number; fatalStopReason?: string }> {
  if (!config.baidu) return { synced: 0 };
  if (!config.dryRun) {
    try {
      await maybeKeepAliveBaiduSession();
    } catch (error) {
      if (error instanceof ShareLinkError) {
        workerLogger.error("baidu", "百度网盘 Cookie 保活失败，立即停止任务", { error: error.message });
        return { synced: 0, fatalStopReason: error.message };
      }
    }
  }
  if (!targets.length) return { synced: 0 };

  const runner = resolveBypyRunner();
  const hasWebCookie = Boolean(loadBaiduWebCookie());
  if (!hasWebCookie && (!runner || !hasBypyAuth())) {
    workerLogger.warn("baidu", "neither Baidu web cookie (~/.bypy/cookie.txt) nor authorized bypy found; skipping Baidu stage");
    return { synced: 0 };
  }

  let synced = 0;
  let fatalStopReason: string | undefined;
  for (const item of targets.slice(0, config.baiduLimit)) {
    if (isStopping() || !item.packages.length) continue;
    if (!config.once && !config.targetSlug && (isInCooldown(baiduFailureCooldown, item.slug) ||
      getMissingPackageSource(item.slug)?.version === item.version)) {
      workerStatus.upsertQueueItem("baidu", item.slug, "skipped", "上次失败冷却中，自动跳过");
      continue;
    }
    if (item.license !== undefined && !isRedistributableLicense(item.license)) {
      workerStatus.upsertQueueItem("baidu", item.slug, "skipped", `不可再分发协议: ${item.license}`);
      workerLogger.warn("baidu", `skipping non-redistributable license for ${item.slug}`, {
        license: item.license,
      });
      continue;
    }
    if (isBaiduSensitiveSoftware(item)) {
      workerStatus.upsertQueueItem("baidu", item.slug, "skipped", "敏感软件跳过百度网盘");
      workerLogger.warn("baidu", `skipping Baidu-sensitive software ${item.slug}`);
      continue;
    }
    if (config.dryRun) {
      workerStatus.upsertQueueItem("baidu", item.slug, "skipped", "dry-run");
      workerLogger.info("baidu", "dry-run would upload packages & create share link", {
        slug: item.slug,
        count: item.packages.length,
      });
      continue;
    }
    workerStatus.upsertQueueItem("baidu", item.slug, "running", `${item.packages.length} 个包`);
    workerStatus.setCurrentTask("baidu", item.slug, `准备上传 ${item.packages.length} 个安装包至百度网盘`);
    try {
      const { baiduUrl, packageHashes, managedFolder } = await uploadAndSharePackagesToBaidu(
        item.slug,
        item.packages,
        runner,
        isStopping,
        (detail) => {
          workerStatus.updateCurrentDetail(detail, "baidu");
          workerStatus.upsertQueueItem("baidu", item.slug, "running", detail);
        },
      );
      await postRemoteIngest(config, {
        action: "baidu",
        slug: item.slug,
        baiduUrl,
        packageHashes,
        managedFolder,
      });
      baiduFailureCooldown.delete(item.slug.toLowerCase());
      synced++;
      workerStatus.upsertQueueItem("baidu", item.slug, "done", baiduUrl ? "已上传并分享" : "已上传（未分享）");
      workerLogger.info("baidu", `remote synced Baidu Netdisk for ${item.slug}`, { shared: Boolean(baiduUrl) });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (error instanceof BaiduResourceViolationError) {
        try {
          await postRemoteIngest(config, { action: "baidu-block", slug: item.slug, reason: msg, failedVersion: item.version });
        } catch (ingestErr) {
          workerLogger.warn("baidu", `failed to report baidu-block for ${item.slug}`, {
            error: ingestErr instanceof Error ? ingestErr.message : String(ingestErr),
          });
        }
        workerStatus.upsertQueueItem("baidu", item.slug, "skipped", `资源违规已自动跳过: ${msg}`);
        workerLogger.warn("baidu", `Baidu rejected ${item.slug} ${item.version}`, {
          errno: error.errno,
          error: msg,
        });
        continue;
      }
      if (error instanceof ShareLinkError) {
        workerStatus.upsertQueueItem("baidu", item.slug, "failed", msg);
        fatalStopReason = msg;
        workerLogger.error("baidu", `分享链接创建/转存失败，立即停止任务: ${item.slug}`, { error: msg });
        break;
      }
      const cooldownMs = recordMirrorFailure(baiduFailureCooldown, item, error, msg);
      const cooldownLabel = cooldownMs >= 3600_000 ? `${Math.round(cooldownMs / 3600_000)} 小时` : `${Math.round(cooldownMs / 60_000)} 分钟`;
      workerStatus.upsertQueueItem("baidu", item.slug, "failed", `${msg}（已冷却 ${cooldownLabel}，继续后续）`);
      workerLogger.warn("baidu", `Baidu sync failed for ${item.slug}`, {
        error: msg,
        cooldownMinutes: Math.round(cooldownMs / 60_000),
      });
    } finally {
      workerStatus.clearCurrentTask("baidu");
    }
  }
  return { synced, fatalStopReason };
}

async function runRemoteMirrorsParallel(
  config: WorkerConfig,
  queuedBaidu: NonNullable<RemoteWorkerState["baiduTargets"]>,
  isStopping: () => boolean,
  updatePhase = false,
): Promise<{ baiduSynced: number; fatalStopReason?: string }> {
  workerStatus.setQueue(
    "baidu",
    queuedBaidu.map((i) => i.slug),
  );
  if (updatePhase && queuedBaidu.length > 0) {
    workerStatus.setPhase("baidu");
  }
  const baiduRes = await runRemoteBaiduTargets(config, queuedBaidu, isStopping);
  return {
    baiduSynced: baiduRes.synced,
    fatalStopReason: baiduRes.fatalStopReason,
  };
}

/** 阶段 4b：为已发布软件拉取最新 Release Notes 并用本地大模型提炼多语种版本更新亮点 */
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
          updatedAt: new Date().toISOString(),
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

/** 仅执行 AI 发现 + README 补全 + LangChain 总结（GPU 流水线，不被网盘上传和版本全库扫描阻塞） */
export async function runAiPipelineSweep(
  config: WorkerConfig,
  isStopping: () => boolean,
  hooks?: { onNewMirrorTargets?: () => void },
): Promise<{ discovered: number; readmesSynced: number; summarized: number; llmFailed: number }> {
  if (config.siteUrl) {
    const state = await fetchRemoteState(config, "ai");
    const res = await runRemoteAiStages(config, state, isStopping, hooks);
    return {
      discovered: res.discovered,
      readmesSynced: res.readmesSynced,
      summarized: res.summarized,
      llmFailed: res.llmFailed,
    };
  }
  const discovered = await discoverGithubSoftwareStage(config, isStopping);
  if (discovered > 0) hooks?.onNewMirrorTargets?.();
  const readmesSynced = await syncReadmesStage(config, isStopping);
  const { summarized, failed } = await summarizeWithLangChainStage(config, isStopping);
  const notesSummarized = await syncReleaseNotesStage(config, isStopping);
  const wiki = await updateWikiStage(config, isStopping);
  await updateEmbeddingStage(config, isStopping);
  return { discovered, readmesSynced, summarized: summarized + notesSummarized + wiki.updated, llmFailed: failed + wiki.failed };
}

/** 独立网盘镜像流水线（网络 IO 密集）：百度网盘上传，与 GPU 发现/总结解耦 */
export async function runMirrorPipelineOnce(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<{ baiduSynced: number; fatalStopReason?: string }> {
  if (!config.baidu) return { baiduSynced: 0 };
  if (config.siteUrl) {
    const state = await fetchRemoteState(config, "mirror");
    const queuedBaidu = (state.baiduTargets ?? [])
      .map((item) => ({ ...item, packages: selectMirrorPackages(item.packages) }))
      .filter((item) => item.packages.length > 0);
    return runRemoteMirrorsParallel(config, queuedBaidu, isStopping, false);
  }
  let baiduSynced = 0;
  let fatalStopReason: string | undefined;
  try {
    baiduSynced = await baiduSyncStage(config, isStopping);
  } catch (error) {
    if (error instanceof ShareLinkError) fatalStopReason = error.message;
    else workerLogger.warn("baidu", `local baidu stage error: ${String(error)}`);
  }

  return { baiduSynced, fatalStopReason };
}

/** 后台非阻塞巡检：8 并发检测全库 GitHub Release 更新 + 4 并发刷新 Star/快照，绝不阻塞 AI 与网盘上传 */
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
    await runSnapshotMirrorCleanup(config, isStopping);
    return result;
  }
  const packagesSynced = await syncPackagesStage(config, isStopping);
  const metaSynced = await syncMetaStage(config, isStopping);
  await runSnapshotMirrorCleanup(config, isStopping);
  return { packagesSynced, metaSynced };
}

async function runRemoteWorkerSweep(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<SweepMetrics> {
  const state = await fetchRemoteState(config);
  const queuedBaidu = (state.baiduTargets ?? [])
    .map((item) => ({ ...item, packages: selectMirrorPackages(item.packages) }))
    .filter((item) => item.packages.length > 0);

  const aiRes = await runRemoteAiStages(config, state, isStopping);
  for (const target of aiRes.discoveredBaidu) {
    if (!queuedBaidu.some((t) => t.slug === target.slug)) queuedBaidu.push(target);
  }

  const { packagesSynced } = await runRemotePackagesAndMetaStages(config, state, isStopping);
  const mirrorRes = await runRemoteMirrorsParallel(config, queuedBaidu, isStopping, true);
  await runSnapshotMirrorCleanup(config, isStopping);

  return {
    discovered: aiRes.discovered,
    packagesSynced,
    readmesSynced: aiRes.readmesSynced,
    summarized: aiRes.summarized,
    baiduSynced: mirrorRes.baiduSynced,
    llmFailed: aiRes.llmFailed,
    ...(mirrorRes.fatalStopReason ? { fatalStopReason: mirrorRes.fatalStopReason } : {}),
  };
}

/** 按顺序编排一轮完整的 GitHub 采集、包同步、README 拉取、LangChain AI 打标总结与百度网盘上传任务 */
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
  const mirrorRes = await runMirrorPipelineOnce(config, isStopping);
  await runSnapshotMirrorCleanup(config, isStopping);

  return {
    discovered,
    packagesSynced,
    readmesSynced,
    summarized: summarized + notesSummarized + wiki.updated,
    baiduSynced: mirrorRes.baiduSynced,
    llmFailed: failed + wiki.failed,
    ...(mirrorRes.fatalStopReason ? { fatalStopReason: mirrorRes.fatalStopReason } : {}),
  };
}
