import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildWideDiscoveryBuckets,
  detectDisqualifiedDiscoveryRepo,
  inspectGithubRepoClues,
  searchGithubRepositories,
  verifyRepoIngestEligibility,
  type DiscoveredGithubSoftware,
  type GithubSearchRepo,
  type IngestVerification,
  type ParsedReleaseAsset,
  type RepoInspectionClues,
} from "@openpick/server-core/github";
import {
  reviewRepoAsSoftwareWithLocalModel,
  type RepoReviewResult,
} from "@openpick/server-core/summarize";

type RepoSoftwareType = RepoReviewResult["softwareType"];
import { workerLogger } from "./logger.ts";
import { workerStatus } from "./status.ts";

const REVIEW_REJECT_TTL_MS = 14 * 24 * 3600_000;
const MAX_SEARCH_PAGE = 10;
const SEARCH_PER_PAGE = 30;

interface DiscoverCursorState {
  bucketIndex: number;
  bucketPages: Record<string, number>;
  updatedAt: string;
}

export interface DiscoverReviewCacheEntry {
  githubRepoId: number;
  fullName: string;
  verdict: RepoReviewResult["verdict"] | "prefilter_reject";
  canRunStandalone: boolean;
  softwareType: RepoSoftwareType;
  confidence: RepoReviewResult["confidence"];
  canIndex: boolean;
  reason: string;
  reviewedAt: string;
}

export function isApprovedSoftwareReview(
  ai: Pick<RepoReviewResult, "verdict" | "canRunStandalone" | "softwareType" | "confidence">,
  ingest: Pick<IngestVerification, "canIndex">,
): boolean {
  if (!ingest.canIndex) return false;
  if (ai.verdict !== "approve" || !ai.canRunStandalone) return false;
  if (ai.confidence === "low") return false;
  return ai.softwareType !== "library" && ai.softwareType !== "non_software";
}

export function resolveDiscoveredPlatform(
  softwareType: RepoSoftwareType,
  packages: ReadonlyArray<Pick<ParsedReleaseAsset, "os">>,
): string {
  const osOrder = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;
  const presentOs = osOrder.filter((osName) => packages.some((p) => p.os === osName));
  if (presentOs.length > 0) return presentOs.join(" / ");

  switch (softwareType) {
    case "cli":
      return "CLI / 跨平台";
    case "self_hosted":
      return "Docker / 自托管";
    case "browser_extension":
      return "浏览器扩展";
    case "web_app":
      return "Web 应用";
    case "mobile":
      return "Android / iOS";
    default:
      return "跨平台";
  }
}

export function resolveDiscoveredOfficialUrl(
  repo: Pick<GithubSearchRepo, "htmlUrl" | "homepage">,
  releaseTag: string,
): string {
  if (releaseTag) {
    return `${repo.htmlUrl}/releases/tag/${encodeURIComponent(releaseTag)}`;
  }
  const homepage = repo.homepage.trim();
  if (/^https?:\/\/\S+/i.test(homepage)) {
    try {
      return new URL(homepage).href;
    } catch {
      // Fall back to repository URL on malformed homepage.
    }
  }
  return repo.htmlUrl;
}

export function normalizeRepoSlug(repoName: string): string {
  return repoName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function formatCluesForAiReview(repo: GithubSearchRepo, clues: RepoInspectionClues): string {
  const parts: string[] = [];
  if (clues.releaseTag) {
    parts.push(
      `最新 Release: ${clues.releaseTag}（识别出客户端安装包 ${clues.releasePackagesCount} 个${clues.releaseFormats.length ? `，格式: ${clues.releaseFormats.join(", ")}` : ""}）`,
    );
  } else {
    parts.push("最新 Release: 无");
  }
  if (clues.rootFiles.length) parts.push(`根目录关键文件: ${clues.rootFiles.join(", ")}`);
  if (clues.hasPackageJsonBin) parts.push("package.json 声明了 bin 可执行命令入口");
  if (clues.hasPyprojectScripts) parts.push("pyproject.toml 声明了 scripts 可执行命令入口");
  if (clues.installClues.packageManagers.length) {
    parts.push(`README 包管理器安装线索: ${clues.installClues.packageManagers.join(", ")}`);
  }
  if (clues.installClues.containerClues.length) {
    parts.push(`README 容器/自托管线索: ${clues.installClues.containerClues.join(", ")}`);
  }
  if (clues.installClues.storeClues.length) {
    parts.push(`README 应用/扩展商店线索: ${clues.installClues.storeClues.join(", ")}`);
  }
  if (repo.homepage) parts.push(`官网链接: ${repo.homepage}`);
  return parts.join("\n");
}

async function loadCursor(cursorPath: string): Promise<DiscoverCursorState> {
  try {
    const raw = await readFile(cursorPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<DiscoverCursorState>;
    return {
      bucketIndex: typeof parsed.bucketIndex === "number" && parsed.bucketIndex >= 0 ? parsed.bucketIndex : 0,
      bucketPages: parsed.bucketPages && typeof parsed.bucketPages === "object" ? parsed.bucketPages : {},
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return { bucketIndex: 0, bucketPages: {}, updatedAt: new Date().toISOString() };
  }
}

async function saveCursor(cursorPath: string, cursor: DiscoverCursorState): Promise<void> {
  await mkdir(path.dirname(cursorPath), { recursive: true });
  await writeFile(cursorPath, `${JSON.stringify({ ...cursor, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
}

async function loadDiscoverReviewCache(cachePath: string): Promise<Map<number, DiscoverReviewCacheEntry>> {
  const map = new Map<number, DiscoverReviewCacheEntry>();
  try {
    const raw = await readFile(cachePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed) as DiscoverReviewCacheEntry;
        if (typeof entry.githubRepoId === "number") {
          map.set(entry.githubRepoId, entry);
        }
      } catch {
        // Ignore corrupted line.
      }
    }
  } catch {
    // First run without cache file.
  }
  return map;
}

async function saveDiscoverReviewCache(cachePath: string, cache: Map<number, DiscoverReviewCacheEntry>): Promise<void> {
  await mkdir(path.dirname(cachePath), { recursive: true });
  const lines = Array.from(cache.values()).map((item) => JSON.stringify(item));
  await writeFile(cachePath, `${lines.join("\n")}${lines.length ? "\n" : ""}`, "utf8");
}

function isCacheRejectionFresh(entry: DiscoverReviewCacheEntry | undefined, now = Date.now()): boolean {
  if (!entry) return false;
  if (entry.verdict === "approve" && entry.canIndex) return false;
  // Existing workers may have cached a rejection based solely on the retired provider's
  // platform/size limit. Re-audit those entries under the normal catalog rules now.
  if (entry.verdict === "prefilter_reject" &&
      /网盘镜像|安装包体积超过 500 MB 上限/.test(entry.reason)) return false;
  const ts = Date.parse(entry.reviewedAt);
  if (!Number.isFinite(ts)) return false;
  return now - ts < REVIEW_REJECT_TTL_MS;
}

/** 在后续总结/入库失败（如安全拒答或非法格式）时将仓库写回持久化拒绝缓存，避免重启后重复捞取 */
export async function recordDiscoverRejection(
  cacheDir: string,
  githubRepoId: number,
  fullName: string,
  reason: string,
): Promise<void> {
  if (!cacheDir || !Number.isFinite(githubRepoId) || githubRepoId <= 0) return;
  const cachePath = path.join(cacheDir, "ai-discover-cache.jsonl");
  const cache = await loadDiscoverReviewCache(cachePath);
  cache.set(githubRepoId, {
    githubRepoId,
    fullName,
    verdict: "reject",
    canRunStandalone: false,
    softwareType: "non_software",
    confidence: "high",
    canIndex: false,
    reason: reason.slice(0, 300),
    reviewedAt: new Date().toISOString(),
  });
  await saveDiscoverReviewCache(cachePath, cache);
}

/**
 * 全站不限 Topic 宽搜 + 本地大模型判定发现器：
 * 1. 按持久化游标轮巡多个宽搜桶并自动翻页（1..10 页），覆盖桌面/移动/CLI/自托管/浏览器扩展等全类型软件；
 * 2. 跳过已收录仓库、冷却中仓库与 14 天内已判定拒绝的 githubRepoId；
 * 3. 先做许可证与发行渠道程序硬核验，通过后再调用本地大模型判定是否为可独立使用的好用开源软件；
 * 4. 评审通过后返回完整线索（含已抓取的 README 与可选 Release 安装包），供主流水线直接生成中文总结并入库。
 */
export async function discoverGithubSoftwareWithAi(options: {
  existingSlugs: Set<string>;
  existingRepos: Set<string>;
  maxResults: number;
  cacheDir: string;
  isStopping: () => boolean;
}): Promise<{ candidates: DiscoveredGithubSoftware[]; rateLimited: boolean; reviewedCount: number }> {
  const { existingSlugs, existingRepos, maxResults, cacheDir, isStopping } = options;
  const buckets = buildWideDiscoveryBuckets();
  const cursorPath = path.join(cacheDir, "discover-cursor.json");
  const cachePath = path.join(cacheDir, "ai-discover-cache.jsonl");

  const cursor = await loadCursor(cursorPath);
  const reviewCache = await loadDiscoverReviewCache(cachePath);
  const results: DiscoveredGithubSoftware[] = [];
  const maxAiReviews = Math.max(8, maxResults * 4);
  const maxSearchPages = 4;
  const hasGithubToken = Boolean(process.env.GITHUB_TOKEN?.trim());

  let aiReviews = 0;
  let pagesFetched = 0;
  let rateLimited = false;
  let cacheDirty = false;
  const seenRepoIds = new Set<number>();

  try {
    while (
      results.length < maxResults &&
      aiReviews < maxAiReviews &&
      pagesFetched < maxSearchPages &&
      !isStopping()
    ) {
      const idx = cursor.bucketIndex % buckets.length;
      const bucket = buckets[idx]!;
      const page = Math.max(1, Math.min(MAX_SEARCH_PAGE, cursor.bucketPages[bucket.id] ?? 1));

      let items: GithubSearchRepo[] = [];
      try {
        workerStatus.setCurrentTask("discover", bucket.id, `GitHub 宽搜：${bucket.label}（第 ${page} 页）`);
        const searchRes = await searchGithubRepositories(bucket.query, {
          perPage: SEARCH_PER_PAGE,
          page,
          bucketId: bucket.id,
        });
        items = searchRes.items;
        pagesFetched++;
        workerLogger.info("discover", `wide search fetched ${bucket.id} page ${page}`, {
          totalCount: searchRes.totalCount,
          items: items.length,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        workerLogger.warn("discover", `wide search failed for ${bucket.id} page ${page}`, { error: msg });
        if (/HTTP 403|HTTP 429|限流/i.test(msg)) {
          rateLimited = true;
          break;
        }
        cursor.bucketIndex = (idx + 1) % buckets.length;
        pagesFetched++;
        continue;
      }

      let exhaustedPage = true;
      for (const repo of items) {
        if (results.length >= maxResults || aiReviews >= maxAiReviews || isStopping()) {
          exhaustedPage = false;
          break;
        }
        if (seenRepoIds.has(repo.id)) continue;
        seenRepoIds.add(repo.id);

        const slug = normalizeRepoSlug(repo.name);
        if (!slug || existingSlugs.has(slug) || existingRepos.has(repo.htmlUrl.toLowerCase())) continue;
        if (repo.archived || repo.disabled || repo.fork || repo.isPrivate || repo.visibility !== "public") continue;
        if (isCacheRejectionFresh(reviewCache.get(repo.id))) continue;

        // 无明确 SPDX 开源许可证的仓库直接缓存跳过，不浪费 README 与模型调用
        const spdx = repo.licenseSpdx.trim();
        if (!spdx || spdx.toUpperCase() === "NOASSERTION") {
          reviewCache.set(repo.id, {
            githubRepoId: repo.id,
            fullName: repo.fullName,
            verdict: "prefilter_reject",
            canRunStandalone: false,
            softwareType: "non_software",
            confidence: "high",
            canIndex: false,
            reason: "缺少明确 SPDX 开源许可证",
            reviewedAt: new Date().toISOString(),
          });
          cacheDirty = true;
          continue;
        }

        // 元数据层硬预过滤：零成本拦截商业引流/破甲/NSFW/评测基准/技能包/脚手架
        const metaDisqualified = detectDisqualifiedDiscoveryRepo({
          fullName: repo.fullName,
          name: repo.name,
          description: repo.description,
          topics: repo.topics,
        });
        if (metaDisqualified) {
          reviewCache.set(repo.id, {
            githubRepoId: repo.id,
            fullName: repo.fullName,
            verdict: "prefilter_reject",
            canRunStandalone: false,
            softwareType: "non_software",
            confidence: "high",
            canIndex: false,
            reason: metaDisqualified,
            reviewedAt: new Date().toISOString(),
          });
          cacheDirty = true;
          workerLogger.info("discover", `prefilter rejected ${repo.fullName}`, { reason: metaDisqualified });
          continue;
        }

        try {
          workerStatus.setCurrentTask("discover", slug, `采集线索并 AI 评审 ${repo.fullName}（★ ${repo.stars}）`);
          const clues = await inspectGithubRepoClues(repo);
          const readmeDisqualified = detectDisqualifiedDiscoveryRepo({
            fullName: repo.fullName,
            name: repo.name,
            description: repo.description,
            topics: repo.topics,
            readme: clues.readme,
          });
          if (readmeDisqualified) {
            reviewCache.set(repo.id, {
              githubRepoId: repo.id,
              fullName: repo.fullName,
              verdict: "prefilter_reject",
              canRunStandalone: false,
              softwareType: "non_software",
              confidence: "high",
              canIndex: false,
              reason: readmeDisqualified,
              reviewedAt: new Date().toISOString(),
            });
            cacheDirty = true;
            workerLogger.info("discover", `prefilter rejected ${repo.fullName} via README`, { reason: readmeDisqualified });
            continue;
          }
          const ingest = verifyRepoIngestEligibility({
            licenseSpdx: spdx,
            homepage: repo.homepage,
            releasePackagesCount: clues.releasePackagesCount,
            rootFiles: clues.rootFiles,
            hasPackageJsonBin: clues.hasPackageJsonBin,
            hasPyprojectScripts: clues.hasPyprojectScripts,
            installClues: clues.installClues,
          });

          if (!ingest.canIndex || clues.readme.trim().length < 80) {
            reviewCache.set(repo.id, {
              githubRepoId: repo.id,
              fullName: repo.fullName,
              verdict: "prefilter_reject",
              canRunStandalone: false,
              softwareType: "non_software",
              confidence: "high",
              canIndex: ingest.canIndex,
              reason: !ingest.canIndex ? ingest.reasons.join("；") : "README 内容过短",
              reviewedAt: new Date().toISOString(),
            });
            cacheDirty = true;
            continue;
          }

          aiReviews++;
          const ai = await reviewRepoAsSoftwareWithLocalModel({
            fullName: repo.fullName,
            stars: repo.stars,
            language: repo.language,
            license: spdx,
            homepage: repo.homepage,
            topics: repo.topics,
            description: repo.description,
            clues: formatCluesForAiReview(repo, clues),
            readme: clues.readme,
          });

          reviewCache.set(repo.id, {
            githubRepoId: repo.id,
            fullName: repo.fullName,
            verdict: ai.verdict,
            canRunStandalone: ai.canRunStandalone,
            softwareType: ai.softwareType,
            confidence: ai.confidence,
            canIndex: ingest.canIndex,
            reason: ai.reason,
            reviewedAt: new Date().toISOString(),
          });
          cacheDirty = true;

          if (!isApprovedSoftwareReview(ai, ingest)) {
            workerLogger.info("discover", `AI filtered out ${repo.fullName}`, {
              verdict: ai.verdict,
              type: ai.softwareType,
              confidence: ai.confidence,
              reason: ai.reason,
            });
            continue;
          }

          const platform = resolveDiscoveredPlatform(ai.softwareType, clues.releasePackages);
          const version = clues.releaseTag || "latest";
          const officialUrl = resolveDiscoveredOfficialUrl(repo, clues.releaseTag);

          results.push({
            githubRepoId: repo.id,
            slug,
            name: repo.name,
            repositoryUrl: repo.htmlUrl,
            description: repo.description || repo.name,
            stars: repo.stars,
            pushedAt: repo.pushedAt || null,
            ogImage: "",
            license: spdx,
            platform,
            version,
            officialUrl,
            packages: clues.releasePackages,
            readme: clues.readme,
            softwareType: ai.softwareType,
            reviewReason: ai.reason,
          });
          existingSlugs.add(slug);
          existingRepos.add(repo.htmlUrl.toLowerCase());
          workerLogger.info("discover", `AI approved software ${repo.fullName}`, {
            slug,
            stars: repo.stars,
            type: ai.softwareType,
            packages: clues.releasePackages.length,
            reason: ai.reason,
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          workerLogger.warn("discover", `inspection/review failed for ${repo.fullName}`, { error: msg });
          if (/HTTP 403|HTTP 429|rate limit/i.test(msg)) {
            rateLimited = true;
            exhaustedPage = false;
            break;
          }
        }
      }

      if (exhaustedPage) {
        const nextPage = items.length < SEARCH_PER_PAGE || page >= MAX_SEARCH_PAGE ? 1 : page + 1;
        cursor.bucketPages[bucket.id] = nextPage;
        cursor.bucketIndex = (idx + 1) % buckets.length;
      }

      if (
        results.length < maxResults &&
        aiReviews < maxAiReviews &&
        pagesFetched < maxSearchPages &&
        !rateLimited &&
        !isStopping()
      ) {
        await new Promise((r) => setTimeout(r, hasGithubToken ? 350 : 2_200));
      }
    }
  } finally {
    workerStatus.clearCurrentTask();
    await saveCursor(cursorPath, cursor).catch(() => {});
    if (cacheDirty) {
      await saveDiscoverReviewCache(cachePath, reviewCache).catch(() => {});
    }
  }

  return { candidates: results, rateLimited, reviewedCount: aiReviews };
}

const SOLE_SIZE_OR_MIRROR_REJECT_RE = /^(?:安装包(?:体积)?超过\s*500\s*MB(?:\s*上限)?|文件体积过大|超出体积上限|无可用镜像|镜像上传失败|镜像限制|网盘镜像.*|size_limit|package_too_large|mirror_limit)$/i;

/** Filter historical `ai-discover-cache.jsonl` strictly for single-reason volume/mirror prefilter rejections. */
export function selectEligibleSizeRecheckEntries(
  entries: readonly DiscoverReviewCacheEntry[],
  limit = 20,
): DiscoverReviewCacheEntry[] {
  const out: DiscoverReviewCacheEntry[] = [];
  for (const entry of entries) {
    if (entry.verdict !== "prefilter_reject") continue;
    const reasons = entry.reason
      .split(/[；;]/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (reasons.length !== 1) continue;
    if (!SOLE_SIZE_OR_MIRROR_REJECT_RE.test(reasons[0]!)) continue;
    out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

export async function loadSizeRecheckBatch(
  cachePath = path.join(".review-cache", "ai-discover-cache.jsonl"),
  limit = 20,
): Promise<DiscoverReviewCacheEntry[]> {
  const cache = await loadDiscoverReviewCache(cachePath);
  return selectEligibleSizeRecheckEntries(Array.from(cache.values()), limit);
}

/**
 * Explicit resumable batch entrypoint for historical single-reason size/mirror prefilter rejections.
 * Persists processed `githubRepoId`s to a progress file so interrupted runs never re-submit completed entries.
 */
export async function runSizeRecheckBatch(options: {
  cachePath?: string;
  progressPath?: string;
  limit?: number;
  enqueue: (entry: DiscoverReviewCacheEntry) => Promise<void>;
  signal?: AbortSignal;
}): Promise<{ queued: number; skippedDone: number; totalEligible: number }> {
  const cachePath = options.cachePath ?? path.join(".review-cache", "ai-discover-cache.jsonl");
  const progressPath = options.progressPath ?? path.join(".review-cache", "size-recheck-progress.json");
  const limit = Math.max(1, Math.min(100, options.limit ?? 20));
  const cache = await loadDiscoverReviewCache(cachePath);
  const eligible = selectEligibleSizeRecheckEntries(Array.from(cache.values()), Number.MAX_SAFE_INTEGER);

  const doneIds = new Set<string>();
  try {
    const raw = await readFile(progressPath, "utf8");
    const parsed = JSON.parse(raw) as { processedIds?: unknown };
    if (Array.isArray(parsed.processedIds)) {
      for (const id of parsed.processedIds) doneIds.add(String(id));
    }
  } catch {
    // First run without progress file.
  }

  let queued = 0;
  let skippedDone = 0;
  const saveProgress = async () => {
    await mkdir(path.dirname(progressPath), { recursive: true });
    await writeFile(progressPath, JSON.stringify({ processedIds: Array.from(doneIds), updatedAt: new Date().toISOString() }, null, 2), "utf8");
  };

  for (const entry of eligible) {
    if (options.signal?.aborted) break;
    const key = String(entry.githubRepoId);
    if (doneIds.has(key)) {
      skippedDone += 1;
      continue;
    }
    if (queued >= limit) break;
    await options.enqueue(entry);
    doneIds.add(key);
    queued += 1;
    await saveProgress();
  }
  return { queued, skippedDone, totalEligible: eligible.length };
}
