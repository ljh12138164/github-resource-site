import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { isBaiduSensitiveSoftware } from "@openpick/server-core/baidu";
import {
  clearBaiduMirror,
  ensureTagsInDictionary,
  getDictionaryTagNames,
  recordPackageMirror,
  syncPackagesForSoftware,
} from "@openpick/server-core/catalog-store";
import { db, software, softwarePackages } from "@openpick/server-core/db";
import {
  extractReadmeSnapshotUrl,
  fetchGithubReadme,
  fetchGithubReleasePackages,
  fetchGithubRepoHtmlMetadata,
  fetchLatestGithubReleaseTag,
  isRedistributableLicense,
  parseGithubRepo,
  resolveFreshSoftwareSnapshotUrl,
} from "@openpick/server-core/github";
import { isLlmConfigured, summarizeReadmeWithLocalModel } from "@openpick/server-core/summarize";
import { MAX_README_LENGTH, PACKAGE_SYNC_BATCH_SIZE, type WorkerIngestInput } from "@openpick/shared/worker";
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
import type { WorkerConfig } from "./config.ts";
import { discoverGithubSoftwareWithAi, recordDiscoverRejection } from "./discover.ts";
import { workerLogger } from "./logger.ts";
import { hasPan123Config, uploadAndSharePackagesToPan123 } from "./pan123.ts";
import { workerStatus } from "./status.ts";

/** 单轮巡检各流水线阶段的执行统计，用于决定下轮退避间隔 */
export interface SweepMetrics {
  discovered: number;
  packagesSynced: number;
  readmesSynced: number;
  summarized: number;
  baiduSynced: number;
  pan123Synced: number;
  llmFailed: number;
  fatalStopReason?: string;
}

export const DISCOVER_FAILURE_COOLDOWN_MS = 6 * 3600_000;
export const DISCOVER_IDLE_COOLDOWN_MS = 3 * 60_000;
export const DISCOVER_RATE_LIMIT_COOLDOWN_MS = 15 * 60_000;
export const META_SYNC_COOLDOWN_MS = 6 * 3600_000;
export const PACKAGE_NO_RELEASE_COOLDOWN_MS = 12 * 3600_000;

const discoverSlugCooldown = new Map<string, number>();
const discoverRepoCooldown = new Map<string, number>();
const metaSyncCooldown = new Map<string, number>();
const packageNoReleaseCooldown = new Map<string, number>();
let nextDiscoverAllowedAt = 0;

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

function markDiscoverCandidateFailure(slug: string, repositoryUrl: string, now = Date.now()): void {
  markCooldown(discoverSlugCooldown, slug, DISCOVER_FAILURE_COOLDOWN_MS, now);
  markCooldown(discoverRepoCooldown, repositoryUrl, DISCOVER_FAILURE_COOLDOWN_MS, now);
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
      const { aiSummary, oneLineSummary, tags, model } = await summarizeReadmeWithLocalModel({
        name: cand.name,
        summary: cand.description,
        platform: cand.platform,
        readme,
        existingTags,
      });

      const finalTags = tags.length > 0 ? tags : ["系统工具"];
      await ensureTagsInDictionary(finalTags);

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
      markDiscoverCandidateFailure(cand.slug, cand.repositoryUrl);
      if (cand.githubRepoId) {
        await recordDiscoverRejection(config.reviewOutDir, cand.githubRepoId, cand.name, `入库总结失败：${msg}`).catch(() => {});
      }
      workerLogger.warn("discover", `candidate skipped: ${cand.slug}`, {
        error: msg,
        cooldownHours: DISCOVER_FAILURE_COOLDOWN_MS / 3600_000,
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

async function* packageTargets<T extends { id: number }>(
  loadPage: (after: number) => Promise<T[]>,
  isStopping: () => boolean,
): AsyncGenerator<T> {
  let after = 0;
  while (!isStopping()) {
    const items = await loadPage(after);
    yield* items;
    if (items.length < PACKAGE_SYNC_BATCH_SIZE) return;
    after = items[items.length - 1]!.id;
  }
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
  for await (const item of packageTargets(loadPage, isStopping)) {
    if (isStopping()) break;
    const existingPkgs = await db()
      .select({ id: softwarePackages.id })
      .from(softwarePackages)
      .where(eq(softwarePackages.softwareId, item.id))
      .limit(1);

    let hasNewRelease = false;
    if (existingPkgs.length > 0) {
      if (!checkUpdates) continue;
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
      continue;
    }

    if (existingPkgs.length > 0 && !hasNewRelease) continue;
    if (config.dryRun) {
      workerLogger.info("packages", "dry-run would sync packages", { slug: item.slug });
      continue;
    }

    try {
      const pkgs = await syncPackagesForSoftware(item, { checkLatest: true });
      if (pkgs.length === 0 && existingPkgs.length === 0) {
        markCooldown(packageNoReleaseCooldown, item.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
        continue;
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
  for (const item of pending) {
    if (isStopping()) break;
    if (config.dryRun) continue;
    if (!config.once && !config.targetSlug && isInCooldown(metaSyncCooldown, item.slug)) continue;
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
  }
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

  const needsWork = or(
    eq(software.aiSummary, ""),
    sql`cardinality(${software.tags}) = 0`,
    isNull(software.aiSummaryUpdatedAt),
    lt(software.aiSummaryUpdatedAt, software.readmeUpdatedAt),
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
    try {
      const existingTags = await getDictionaryTagNames();
      const { aiSummary, tags, model } = await summarizeReadmeWithLocalModel({
        ...item,
        existingTags,
      });
      const nextTags = tags.length > 0 ? tags : item.tags;
      await ensureTagsInDictionary(nextTags);

      const revisionGuard = item.readmeUpdatedAt
        ? eq(software.readmeUpdatedAt, item.readmeUpdatedAt)
        : isNull(software.readmeUpdatedAt);
      const [updated] = await db()
        .update(software)
        .set({
          aiSummary,
          tags: nextTags,
          aiSummaryModel: model,
          aiSummaryUpdatedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(software.id, item.id), revisionGuard))
        .returning({ id: software.id });

      if (!updated) {
        workerLogger.warn("langchain", `skipped stale summary for ${item.slug} (README updated concurrently)`);
        continue;
      }

      summarized++;
      workerLogger.info("langchain", `summarized & tagged ${item.slug}`, {
        model,
        tags: nextTags,
        chars: aiSummary.length,
      });
    } catch (error) {
      failed++;
      workerLogger.warn("langchain", `summarization failed for ${item.slug}`, {
        error: error instanceof Error ? error.message : String(error),
      });
      // 模型异常时立刻退出本轮循环，交由外层调度执行指数退避重试
      break;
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
  if (!runner) {
    workerLogger.warn("baidu", "bypy not found; skipping Baidu Netdisk upload stage");
    return 0;
  }
  if (!hasBypyAuth()) {
    workerLogger.warn("baidu", "bypy is not authorized (~/.bypy/bypy.json missing); run `pnpm baidu:auth`");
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
    eq(software.baiduUrl, ""),
    eq(software.baiduBlocked, false),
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
    if (!isRedistributableLicense(item.license)) {
      workerLogger.warn("baidu", `skipping non-redistributable license for ${item.slug}`, {
        license: item.license,
      });
      return false;
    }
    if (isBaiduSensitiveSoftware(item)) {
      workerLogger.warn("baidu", `skipping Baidu-sensitive software ${item.slug} (use 123pan/official instead)`);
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
      const { baiduUrl, packageHashes } = await uploadAndSharePackagesToBaidu(item.slug, pkgs, runner, isStopping);
      await recordPackageMirror(item, { baiduUrl }, packageHashes);
      synced++;
      workerLogger.info("baidu", `synced Baidu Netdisk for ${item.slug}`, { shared: Boolean(baiduUrl) });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (error instanceof BaiduResourceViolationError) {
        await clearBaiduMirror(item.id, { block: true });
        workerStatus.upsertQueueItem("baidu", item.slug, "skipped", `已自动跳过百度同步: ${msg}`);
        workerLogger.warn("baidu", `resource flagged by Baidu, marked baiduBlocked=true: ${item.slug}`, {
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
      workerLogger.warn("baidu", `Baidu sync failed for ${item.slug}`, { error: msg });
    }
  }
  return synced;
}

export async function pan123SyncStage(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<number> {
  if (!config.pan123) return 0;
  if (!hasPan123Config()) {
    workerLogger.warn("pan123", "123云盘未配置凭据（PAN123_CLIENT_ID / PAN123_CLIENT_SECRET 或 PAN123_ACCESS_TOKEN），跳过本阶段");
    return 0;
  }

  const hasCurrentVersionPkg = sql`EXISTS (
    SELECT 1 FROM ${softwarePackages}
    WHERE ${softwarePackages.softwareId} = ${software.id}
      AND ${softwarePackages.version} = ${software.version}
      AND ${inArray(softwarePackages.os, MIRROR_PLATFORMS)}
  )`;
  const pan123Cond = and(eq(software.published, true), eq(software.pan123Url, ""), hasCurrentVersionPkg);
  const rawTargets = await db()
    .select({
      id: software.id,
      slug: software.slug,
      version: software.version,
      license: software.license,
      sha256: software.sha256,
    })
    .from(software)
    .where(config.targetSlug ? and(pan123Cond, eq(software.slug, config.targetSlug)) : pan123Cond)
    .orderBy(asc(software.id))
    .limit(Math.min(50, config.pan123Limit * 4));

  const targets = rawTargets
    .filter((item) => {
      if (!isRedistributableLicense(item.license)) {
        workerLogger.warn("pan123", `skipping non-redistributable license for ${item.slug}`, {
          license: item.license,
        });
        return false;
      }
      return true;
    })
    .slice(0, config.pan123Limit);

  if (!targets.length) return 0;

  const pkgRows = await db()
    .select()
    .from(softwarePackages)
    .where(inArray(softwarePackages.softwareId, targets.map((t) => t.id)))
    .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));

  workerStatus.setPhase("pan123");
  workerStatus.setQueue(
    "pan123",
    targets.map((t) => t.slug),
  );

  let synced = 0;
  for (const item of targets) {
    if (isStopping()) break;
    const pkgs = selectMirrorPackages(pkgRows.filter((p) => p.softwareId === item.id && p.version === item.version));
    if (!pkgs.length) continue;
    if (config.dryRun) {
      workerStatus.upsertQueueItem("pan123", item.slug, "skipped", "dry-run");
      workerLogger.info("pan123", "dry-run would upload packages & create 123pan share link", {
        slug: item.slug,
        count: pkgs.length,
      });
      continue;
    }
    workerStatus.upsertQueueItem("pan123", item.slug, "running", `${pkgs.length} 个包`);
    workerStatus.setCurrentTask("pan123", item.slug, `准备上传 ${pkgs.length} 个安装包至 123云盘`);
    try {
      const { pan123Url, packageHashes } = await uploadAndSharePackagesToPan123(
        item.slug,
        pkgs,
        isStopping,
        (detail) => {
          workerStatus.updateCurrentDetail(detail);
          workerStatus.upsertQueueItem("pan123", item.slug, "running", detail);
        },
      );
      await recordPackageMirror(item, { pan123Url }, packageHashes);
      synced++;
      workerStatus.upsertQueueItem("pan123", item.slug, "done", pan123Url ? "已上传并分享" : "已上传");
      workerLogger.info("pan123", `synced 123pan for ${item.slug}`, { shared: Boolean(pan123Url) });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      workerStatus.upsertQueueItem("pan123", item.slug, "failed", msg);
      if (error instanceof ShareLinkError) {
        workerLogger.error("pan123", `分享链接创建/转存失败，立即停止任务: ${item.slug}`, { error: msg });
        throw error;
      }
      workerLogger.warn("pan123", `123pan sync failed for ${item.slug}`, { error: msg });
    } finally {
      workerStatus.clearCurrentTask();
    }
  }
  return synced;
}

interface RemoteWorkerState {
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
  pan123Targets?: Array<{
    id: number;
    slug: string;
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
    readme: string;
  }>;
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
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${config.workerToken}` },
    signal: AbortSignal.timeout(15_000),
  }).catch(handleReadFailure);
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

async function fetchRemoteState(config: WorkerConfig): Promise<RemoteWorkerState> {
  const url = new URL(`${config.siteUrl}/api/worker/state`);
  url.searchParams.set("summarizeLimit", String(config.summarizeLimit));
  url.searchParams.set("baiduLimit", String(config.baiduLimit));
  url.searchParams.set("pan123Limit", String(config.pan123Limit));
  if (config.targetSlug) url.searchParams.set("slug", config.targetSlug);
  return fetchRemoteWorkerJson<RemoteWorkerState>(config, url, true);
}

async function postRemoteIngest(config: WorkerConfig, payload: WorkerIngestInput): Promise<void> {
  if (!config.workerToken) throw new Error("远程模式缺少 WORKER_TOKEN 或 ADMIN_TOKEN");
  const res = await fetch(`${config.siteUrl}/api/worker/ingest`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.workerToken}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`回传远程写入失败 (${payload.action}:${payload.slug}): HTTP ${res.status}`);
}

async function runRemoteWorkerSweep(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<SweepMetrics> {
  const state = await fetchRemoteState(config);
  let discovered = 0;
  let packagesSynced = 0;
  let readmesSynced = 0;
  let summarized = 0;
  let baiduSynced = 0;
  let pan123Synced = 0;
  let llmFailed = 0;
  let fatalStopReason: string | undefined;
  const queuedBaidu = (state.baiduTargets ?? [])
    .map((item) => ({ ...item, packages: selectMirrorPackages(item.packages) }))
    .filter((item) => item.packages.length > 0);
  const queuedPan123 = (state.pan123Targets ?? [])
    .map((item) => ({ ...item, packages: selectMirrorPackages(item.packages) }))
    .filter((item) => item.packages.length > 0);
  workerStatus.setQueue(
    "packages",
    state.syncPackageTargets.map((i) => i.slug),
  );
  workerStatus.setQueue(
    "readmes",
    state.missingReadmeTargets.map((i) => i.slug),
  );
  workerStatus.setQueue(
    "summarize",
    state.summarizeTargets.map((i) => i.slug),
  );
  workerStatus.setQueue(
    "baidu",
    queuedBaidu.map((i) => i.slug),
  );
  workerStatus.setQueue(
    "pan123",
    queuedPan123.map((i) => i.slug),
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
        const { aiSummary, oneLineSummary, tags, model } = await summarizeReadmeWithLocalModel({
          name: cand.name,
          summary: cand.description,
          platform: cand.platform,
          readme,
          existingTags: state.tagPool,
        });
        const finalTags = tags.length > 0 ? tags : ["系统工具"];
        const primarySha =
          cand.packages.find((p) => p.os === "Windows" && p.arch === "x64" && p.sha256)?.sha256 ??
          cand.packages.find((p) => Boolean(p.sha256))?.sha256 ??
          "";
        const snapshotUrl = extractReadmeSnapshotUrl(readme, cand.repositoryUrl) || cand.ogImage || "";
        await postRemoteIngest(config, {
          action: "discover",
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
          aiSummary,
          aiSummaryModel: model,
          stars: cand.stars,
          pushedAt: cand.pushedAt ?? null,
          previewImageUrl: snapshotUrl,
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
          if (!isBaiduSensitiveSoftware(mirrorTarget) && !queuedBaidu.some((t) => t.slug === cand.slug)) {
            queuedBaidu.push(mirrorTarget);
            workerStatus.upsertQueueItem("baidu", cand.slug, "pending", `${mirrorPackages.length} 个包`);
          }
          if (!queuedPan123.some((t) => t.slug === cand.slug)) {
            queuedPan123.push(mirrorTarget);
            workerStatus.upsertQueueItem("pan123", cand.slug, "pending", `${mirrorPackages.length} 个包`);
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
        markDiscoverCandidateFailure(cand.slug, cand.repositoryUrl);
        if (cand.githubRepoId) {
          await recordDiscoverRejection(config.reviewOutDir, cand.githubRepoId, cand.name, `入库总结失败：${msg}`).catch(() => {});
        }
        workerStatus.upsertQueueItem("discover", cand.slug, "failed", msg);
        workerLogger.warn("discover", `candidate skipped: ${cand.slug}`, {
          error: msg,
          cooldownHours: DISCOVER_FAILURE_COOLDOWN_MS / 3600_000,
        });
      } finally {
        workerStatus.clearCurrentTask();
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

  workerStatus.setPhase("packages");
  const checkUpdates = shouldCheckReleaseUpdates(config);
  const loadPackagePage = async (after: number) => {
    if (after === 0) return state.syncPackageTargets;
    const url = new URL(`${config.siteUrl}/api/worker/package-targets`);
    url.searchParams.set("after", String(after));
    const { items } = await fetchRemoteWorkerJson<{ items: RemoteWorkerState["syncPackageTargets"] }>(config, url, true);
    return items;
  };
  for await (const item of packageTargets(loadPackagePage, isStopping)) {
    if (isStopping()) break;
    if (item.hasPackages && !checkUpdates) {
      workerStatus.upsertQueueItem("packages", item.slug, "skipped", `距上次版本检查未到间隔 (${item.version})`);
      continue;
    }
    if (!item.hasPackages && !config.once && !config.targetSlug && isInCooldown(packageNoReleaseCooldown, item.slug)) {
      workerStatus.upsertQueueItem("packages", item.slug, "skipped", "无客户端 Release 安装包（冷却中）");
      continue;
    }
    workerStatus.upsertQueueItem("packages", item.slug, "running", `检测 ${item.version}`);
    workerStatus.setCurrentTask("packages", item.slug, `探测 GitHub 最新 Release（当前 ${item.version}）`);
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
      workerStatus.clearCurrentTask();
      continue;
    }
    if (!item.hasPackages && !isNewLatestRelease && item.version === "latest") {
      markCooldown(packageNoReleaseCooldown, item.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
      workerStatus.upsertQueueItem("packages", item.slug, "skipped", "无 GitHub Release 安装包");
      workerStatus.clearCurrentTask();
      continue;
    }
    if (config.dryRun) {
      workerStatus.upsertQueueItem("packages", item.slug, "skipped", "dry-run");
      workerLogger.info("packages", "dry-run would sync packages", { slug: item.slug });
      workerStatus.clearCurrentTask();
      continue;
    }
    try {
      workerStatus.updateCurrentDetail(`同步 ${targetVersion} 多平台安装包`);
      const { tag, packages } = await fetchGithubReleasePackages(item.repositoryUrl, targetVersion, item.platform);
      if (packages.length === 0 && !item.hasPackages) {
        markCooldown(packageNoReleaseCooldown, item.slug, PACKAGE_NO_RELEASE_COOLDOWN_MS);
        workerStatus.upsertQueueItem("packages", item.slug, "skipped", `${tag} 无客户端安装包`);
        continue;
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
          readme = (await fetchGithubReadme(item.repositoryUrl)).readme.slice(0, MAX_README_LENGTH);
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
        packages,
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
      workerStatus.clearCurrentTask();
    }
  }
  if (checkUpdates && !config.once && !config.targetSlug && !isStopping()) {
    lastVersionCheckMs = Date.now();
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
      const { readme } = await fetchGithubReadme(item.repositoryUrl);
      await postRemoteIngest(config, { action: "readme", slug: item.slug, readme });
      readmesSynced++;
      workerStatus.upsertQueueItem("readmes", item.slug, "done", `${readme.length} 字`);
      workerLogger.info("readme", `remote fetched README for ${item.slug}`, { chars: readme.length });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      workerStatus.upsertQueueItem("readmes", item.slug, "failed", msg);
      workerLogger.warn("readme", `fetch failed for ${item.slug}`, { error: msg });
    } finally {
      workerStatus.clearCurrentTask();
    }
  }

  for (const item of state.metaTargets ?? []) {
    if (isStopping() || config.dryRun) break;
    if (!config.once && !config.targetSlug && isInCooldown(metaSyncCooldown, item.slug)) continue;
    try {
      const { meta, snapshot } = await resolveLatestMetaAndSnapshot(item);
      await postRemoteIngest(config, {
        action: "meta",
        slug: item.slug,
        stars: meta.stars,
        pushedAt: meta.pushedAt ?? null,
        previewImageUrl: snapshot.url,
        replacePreviewImage: snapshot.replace,
      });
      markCooldown(metaSyncCooldown, item.slug, META_SYNC_COOLDOWN_MS);
      workerLogger.info("meta", `remote synced GitHub meta & snapshot for ${item.slug}`, {
        stars: meta.stars,
        hasSnapshot: Boolean(snapshot.url),
        snapshotUpdated: snapshot.changed,
      });
    } catch (error) {
      workerLogger.warn("meta", `meta sync failed for ${item.slug}`, {
        error: error instanceof Error ? error.message : String(error),
      });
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
      workerStatus.upsertQueueItem("summarize", item.slug, "running", "本地模型推理中");
      workerStatus.setCurrentTask("summarize", item.slug, `调用本地模型总结 README 并自动打标（${item.readme.length} 字）`);
      try {
        const { aiSummary, tags, model } = await summarizeReadmeWithLocalModel({
          ...item,
          existingTags: state.tagPool,
        });
        await postRemoteIngest(config, {
          action: "summary",
          slug: item.slug,
          aiSummary,
          tags,
          model,
          ...(item.readmeUpdatedAt ? { readmeUpdatedAt: item.readmeUpdatedAt } : {}),
        });
        summarized++;
        workerStatus.upsertQueueItem("summarize", item.slug, "done", `${model} · ${tags.join("/")}`);
        workerLogger.info("langchain", `remote summarized & tagged ${item.slug}`, { model, tags });
      } catch (error) {
        llmFailed++;
        const msg = error instanceof Error ? error.message : String(error);
        workerStatus.upsertQueueItem("summarize", item.slug, "failed", msg);
        workerLogger.warn("langchain", `summarization failed for ${item.slug}`, { error: msg });
        break;
      } finally {
        workerStatus.clearCurrentTask();
      }
    }
  }

  if (config.baidu && !config.dryRun) {
    try {
      await maybeKeepAliveBaiduSession();
    } catch (error) {
      if (error instanceof ShareLinkError) {
        fatalStopReason = error.message;
        workerLogger.error("baidu", "百度网盘 Cookie 保活失败，立即停止任务", { error: error.message });
      }
    }
  }

  if (!fatalStopReason && config.baidu && queuedBaidu.length > 0) {
    workerStatus.setPhase("baidu");
    const runner = resolveBypyRunner();
    if (!runner) {
      workerLogger.warn("baidu", "bypy not found; skipping Baidu Netdisk upload stage");
    } else if (!hasBypyAuth()) {
      workerLogger.warn("baidu", "bypy is not authorized (~/.bypy/bypy.json missing); run `pnpm baidu:auth`");
    } else {
      for (const item of queuedBaidu.slice(0, config.baiduLimit)) {
        if (isStopping() || !item.packages.length) continue;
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
          const { baiduUrl, packageHashes } = await uploadAndSharePackagesToBaidu(
            item.slug,
            item.packages,
            runner,
            isStopping,
            (detail) => {
              workerStatus.updateCurrentDetail(detail);
              workerStatus.upsertQueueItem("baidu", item.slug, "running", detail);
            },
          );
          await postRemoteIngest(config, {
            action: "baidu",
            slug: item.slug,
            baiduUrl,
            packageHashes,
          });
          baiduSynced++;
          workerStatus.upsertQueueItem("baidu", item.slug, "done", baiduUrl ? "已上传并分享" : "已上传（未分享）");
          workerLogger.info("baidu", `remote synced Baidu Netdisk for ${item.slug}`, { shared: Boolean(baiduUrl) });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (error instanceof BaiduResourceViolationError) {
            try {
              await postRemoteIngest(config, { action: "baidu-block", slug: item.slug, reason: msg });
            } catch (ingestErr) {
              workerLogger.warn("baidu", `failed to report baidu-block for ${item.slug}`, {
                error: ingestErr instanceof Error ? ingestErr.message : String(ingestErr),
              });
            }
            workerStatus.upsertQueueItem("baidu", item.slug, "skipped", `资源违规已自动跳过: ${msg}`);
            workerLogger.warn("baidu", `resource flagged by Baidu, marked baiduBlocked=true: ${item.slug}`, {
              errno: error.errno,
              error: msg,
            });
            continue;
          }
          workerStatus.upsertQueueItem("baidu", item.slug, "failed", msg);
          if (error instanceof ShareLinkError) {
            fatalStopReason = msg;
            workerLogger.error("baidu", `分享链接创建/转存失败，立即停止任务: ${item.slug}`, { error: msg });
            break;
          }
          workerLogger.warn("baidu", `Baidu sync failed for ${item.slug}`, { error: msg });
        } finally {
          workerStatus.clearCurrentTask();
        }
      }
    }
  }

  if (!fatalStopReason && config.pan123 && queuedPan123.length > 0) {
    workerStatus.setPhase("pan123");
    if (!hasPan123Config()) {
      workerLogger.warn(
        "pan123",
        "123云盘未配置凭据（PAN123_CLIENT_ID / PAN123_CLIENT_SECRET 或 PAN123_ACCESS_TOKEN），跳过本阶段",
      );
    } else {
      for (const item of queuedPan123.slice(0, config.pan123Limit)) {
        if (isStopping() || !item.packages.length) continue;
        if (item.license !== undefined && !isRedistributableLicense(item.license)) {
          workerStatus.upsertQueueItem("pan123", item.slug, "skipped", `不可再分发协议: ${item.license}`);
          workerLogger.warn("pan123", `skipping non-redistributable license for ${item.slug}`, {
            license: item.license,
          });
          continue;
        }
        if (config.dryRun) {
          workerStatus.upsertQueueItem("pan123", item.slug, "skipped", "dry-run");
          workerLogger.info("pan123", "dry-run would upload packages & create 123pan share link", {
            slug: item.slug,
            count: item.packages.length,
          });
          continue;
        }
        workerStatus.upsertQueueItem("pan123", item.slug, "running", `${item.packages.length} 个包`);
        workerStatus.setCurrentTask("pan123", item.slug, `准备上传 ${item.packages.length} 个安装包至 123云盘`);
        try {
          const { pan123Url, packageHashes } = await uploadAndSharePackagesToPan123(
            item.slug,
            item.packages,
            isStopping,
            (detail) => {
              workerStatus.updateCurrentDetail(detail);
              workerStatus.upsertQueueItem("pan123", item.slug, "running", detail);
            },
          );
          await postRemoteIngest(config, {
            action: "pan123",
            slug: item.slug,
            pan123Url,
            packageHashes,
          });
          pan123Synced++;
          workerStatus.upsertQueueItem("pan123", item.slug, "done", pan123Url ? "已上传并分享" : "已上传");
          workerLogger.info("pan123", `remote synced 123pan for ${item.slug}`, { shared: Boolean(pan123Url) });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          workerStatus.upsertQueueItem("pan123", item.slug, "failed", msg);
          if (error instanceof ShareLinkError) {
            fatalStopReason = msg;
            workerLogger.error("pan123", `分享链接创建/转存失败，立即停止任务: ${item.slug}`, { error: msg });
            break;
          }
          workerLogger.warn("pan123", `123pan sync failed for ${item.slug}`, { error: msg });
        } finally {
          workerStatus.clearCurrentTask();
        }
      }
    }
  }

  return {
    discovered,
    packagesSynced,
    readmesSynced,
    summarized,
    baiduSynced,
    pan123Synced,
    llmFailed,
    ...(fatalStopReason ? { fatalStopReason } : {}),
  };
}

/** 按顺序编排一轮完整的 GitHub 采集、包同步、README 拉取、LangChain AI 打标总结、百度网盘与 123云盘上传任务 */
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
  let baiduSynced = 0;
  let pan123Synced = 0;
  let fatalStopReason: string | undefined;
  try {
    baiduSynced = await baiduSyncStage(config, isStopping);
    pan123Synced = await pan123SyncStage(config, isStopping);
  } catch (error) {
    if (error instanceof ShareLinkError) {
      fatalStopReason = error.message;
    } else {
      throw error;
    }
  }

  return {
    discovered,
    packagesSynced,
    readmesSynced,
    summarized,
    baiduSynced,
    pan123Synced,
    llmFailed: failed,
    ...(fatalStopReason ? { fatalStopReason } : {}),
  };
}
