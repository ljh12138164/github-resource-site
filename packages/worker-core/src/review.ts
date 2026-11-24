import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildDefaultReviewBuckets,
  evaluateGithubRepoCandidate,
  inspectGithubRepoClues,
  searchGithubRepositories,
  verifyRepoIngestEligibility,
  type GithubSearchRepo,
  type IngestVerification,
  type RepoInspectionClues,
  type SearchBucketDef,
} from "@openpick/server-core/github";
import {
  isLlmConfigured,
  reviewRepoAsSoftwareWithLocalModel,
  type RepoReviewResult,
} from "@openpick/server-core/summarize";
import type { WorkerConfig } from "./config.ts";
import { workerLogger } from "./logger.ts";

export interface StoredRepoReview {
  githubRepoId: number;
  fullName: string;
  htmlUrl: string;
  stars: number;
  language: string;
  licenseSpdx: string;
  homepage: string;
  topics: string[];
  matchedBuckets: string[];
  readmeHash: string;
  releaseTag: string;
  releasePackagesCount: number;
  rootFiles: string[];
  hasPackageJsonBin: boolean;
  hasPyprojectScripts: boolean;
  installClues: RepoInspectionClues["installClues"];
  oldRule: { eligible: boolean; reason?: string };
  ai: RepoReviewResult;
  ingest: IngestVerification;
  reviewedAt: string;
  durationMs: number;
}

/** 从本地 JSONL 缓存加载历史评审记录，以 GitHub 仓库数值 ID 为主键实现去重与增量复评 */
export async function loadReviewCache(cachePath: string): Promise<Map<number, StoredRepoReview>> {
  const map = new Map<number, StoredRepoReview>();
  try {
    const raw = await readFile(cachePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const record = JSON.parse(trimmed) as StoredRepoReview;
        if (typeof record.githubRepoId === "number") {
          map.set(record.githubRepoId, record);
        }
      } catch {
        // 忽略损坏单行，避免影响其余已落盘记录
      }
    }
  } catch {
    // 首次运行缓存文件不存在
  }
  return map;
}

/** 按 githubRepoId 去重落盘 JSONL，避免中途中断丢失进度 */
async function saveReviewCache(cachePath: string, cache: Map<number, StoredRepoReview>): Promise<void> {
  const lines = Array.from(cache.values())
    .sort((a, b) => b.stars - a.stars)
    .map((item) => JSON.stringify(item));
  await writeFile(cachePath, `${lines.join("\n")}${lines.length ? "\n" : ""}`, "utf8");
}

function formatCluesSummary(repo: GithubSearchRepo, clues: RepoInspectionClues): string {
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

/** 从多个搜索桶均衡抽样候选仓库并按 githubRepoId 去重，记录每个仓库命中的所有桶 */
async function collectBalancedCandidates(
  buckets: SearchBucketDef[],
  totalLimit: number,
  isStopping: () => boolean,
): Promise<{ candidates: GithubSearchRepo[]; bucketCounts: Record<string, number> }> {
  const perBucketFetch = Math.max(8, Math.min(30, Math.ceil((totalLimit / Math.max(1, buckets.length)) * 2.5)));
  const bucketLists: Array<{ bucket: SearchBucketDef; items: GithubSearchRepo[] }> = [];
  const bucketCounts: Record<string, number> = {};
  const hasToken = Boolean(process.env.GITHUB_TOKEN?.trim());

  for (let i = 0; i < buckets.length; i++) {
    if (isStopping()) break;
    const bucket = buckets[i];
    try {
      const { totalCount, items } = await searchGithubRepositories(bucket.query, {
        perPage: perBucketFetch,
        page: 1,
        bucketId: bucket.id,
      });
      bucketCounts[bucket.id] = totalCount;
      bucketLists.push({ bucket, items });
      workerLogger.info("review-search", `bucket fetched: ${bucket.id}`, {
        totalCount,
        sampled: items.length,
        needsSplit: totalCount > 1000,
      });
    } catch (error) {
      workerLogger.warn("review-search", `bucket failed: ${bucket.id}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (i < buckets.length - 1 && !isStopping()) {
      // 无 GITHUB_TOKEN 时 Search API 限制 10 req/min，放慢桶间节奏避免 403
      await new Promise((r) => setTimeout(r, hasToken ? 350 : 2_200));
    }
  }

  // 先合并去重（按仓库数值 ID），再按轮询方式均衡选出 totalLimit 条样本，保证各桶都有覆盖
  const mergedById = new Map<number, GithubSearchRepo>();
  for (const { items } of bucketLists) {
    for (const item of items) {
      const existing = mergedById.get(item.id);
      if (existing) {
        for (const b of item.matchedBuckets) {
          if (!existing.matchedBuckets.includes(b)) existing.matchedBuckets.push(b);
        }
      } else {
        mergedById.set(item.id, { ...item, matchedBuckets: [...item.matchedBuckets] });
      }
    }
  }

  const pickedIds = new Set<number>();
  const picked: GithubSearchRepo[] = [];
  let cursor = 0;
  let progressed = true;
  while (picked.length < totalLimit && progressed) {
    progressed = false;
    for (const { items } of bucketLists) {
      if (picked.length >= totalLimit) break;
      const item = items[cursor];
      if (!item) continue;
      progressed = true;
      if (pickedIds.has(item.id)) continue;
      const merged = mergedById.get(item.id);
      if (!merged) continue;
      pickedIds.add(item.id);
      picked.push(merged);
    }
    cursor++;
  }

  // 按 Star 降序确定处理优先级，先评高价值仓库
  picked.sort((a, b) => b.stars - a.stars);
  return { candidates: picked, bucketCounts };
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

/** 生成面向人工抽查的 Markdown 评估报告：突出「旧规则找回量」与「易混淆对照组误收情况」 */
export function renderReviewMarkdownReport(
  records: StoredRepoReview[],
  bucketCounts: Record<string, number>,
): string {
  const approved = records.filter((r) => r.ai.verdict === "approve");
  const rejected = records.filter((r) => r.ai.verdict === "reject");
  const needsReview = records.filter((r) => r.ai.verdict === "needs_review");
  const recovered = approved.filter((r) => !r.oldRule.eligible);
  const recoveredAndIndexable = recovered.filter((r) => r.ingest.canIndex);
  const controlRecords = records.filter((r) => r.matchedBuckets.includes("confusing_controls"));
  const controlFalsePositives = controlRecords.filter((r) => r.ai.verdict === "approve");

  const lines: string[] = [
    "# ai-worker 软件识别 Dry-Run 评估报告",
    "",
    `> 生成时间：${new Date().toISOString()} ｜ 样本总数：**${records.length}**`,
    "",
    "## 1. 核心统计总览",
    "",
    "| 指标 | 数值 | 说明 |",
    "| --- | ---: | --- |",
    `| 总评审样本 | ${records.length} | 按 GitHub 仓库 ID 去重 |`,
    `| AI 通过 (\`approve\`) | ${approved.length} | 其中程序核验可收录：${approved.filter((r) => r.ingest.canIndex).length}，可站内镜像：${approved.filter((r) => r.ingest.canMirrorPackages).length} |`,
    `| AI 拒绝 (\`reject\`) | ${rejected.length} | 判定为开发库/SDK/教程/模板/非软件 |`,
    `| AI 待核实 (\`needs_review\`) | ${needsReview.length} | 需人工确认或补线索 |`,
    `| **旧规则漏掉但 AI 找回** | **${recovered.length}** | 旧规则拒收、AI 判 \`approve\`（其中通过许可证+渠道核验：${recoveredAndIndexable.length}） |`,
    `| **对照组命中 \`approve\`（疑似误收）** | **${controlFalsePositives.length} / ${controlRecords.length}** | \`confusing_controls\` 桶抽查，请重点复核 |`,
    "",
  ];

  if (Object.keys(bucketCounts).length > 0) {
    lines.push("## 2. 搜索桶命中规模（>1,000 需按时间窗/Star 拆分）", "", "| 桶 ID | GitHub 命中总数 | 需拆分查询 |", "| --- | ---: | --- |");
    for (const [bucketId, count] of Object.entries(bucketCounts)) {
      lines.push(`| \`${bucketId}\` | ${count.toLocaleString()} | ${count > 1000 ? "是" : "否"} |`);
    }
    lines.push("");
  }

  lines.push(
    "## 3. 旧规则漏掉但 AI 找回的项目（重点抽查召回质量）",
    "",
    "| 仓库 (ID) | Star | 来源桶 | AI 类型 | 许可证/渠道核验 | 旧规则拒因 | AI 判定依据 |",
    "| --- | ---: | --- | --- | --- | --- | --- |",
  );
  if (recovered.length === 0) {
    lines.push("| _无_ | - | - | - | - | - | - |");
  } else {
    for (const r of recovered) {
      const checkLabel = `${r.licenseSpdx || "无"} / ${r.ingest.verifiedChannels.join(",") || "无"} (${r.ingest.canIndex ? "可收录" : "缺核验"}${r.ingest.canMirrorPackages ? "+可镜像" : ""})`;
      lines.push(
        `| [${r.fullName}](${r.htmlUrl}) (\`${r.githubRepoId}\`) | ${r.stars} | ${r.matchedBuckets.join(", ")} | \`${r.ai.softwareType}\` | ${escapeCell(checkLabel)} | ${escapeCell(r.oldRule.reason ?? "-")} | ${escapeCell(r.ai.reason)} |`,
      );
    }
  }
  lines.push("");

  lines.push(
    "## 4. 易混淆对照组抽查（库/模板/教程/清单，重点查误收率）",
    "",
    "| 仓库 (ID) | Star | AI 判定 | AI 类型 | 置信度 | AI 判定依据 |",
    "| --- | ---: | --- | --- | --- | --- |",
  );
  if (controlRecords.length === 0) {
    lines.push("| _无对照样本_ | - | - | - | - | - |");
  } else {
    for (const r of controlRecords) {
      lines.push(
        `| [${r.fullName}](${r.htmlUrl}) (\`${r.githubRepoId}\`) | ${r.stars} | **${r.ai.verdict}** | \`${r.ai.softwareType}\` | ${r.ai.confidence} | ${escapeCell(r.ai.reason)} |`,
      );
    }
  }
  lines.push("");

  lines.push(
    "## 5. 全量评审明细",
    "",
    "| 仓库 (ID) | Star | 桶 | 旧规则 | AI 判定 | 类型 | 可收录/可镜像 | AI 依据 |",
    "| --- | ---: | --- | --- | --- | --- | --- | --- |",
  );
  for (const r of records) {
    lines.push(
      `| [${r.fullName}](${r.htmlUrl}) (\`${r.githubRepoId}\`) | ${r.stars} | ${r.matchedBuckets.join(", ")} | ${r.oldRule.eligible ? "通过" : "拒绝"} | **${r.ai.verdict}** | \`${r.ai.softwareType}\` | ${r.ingest.canIndex ? "可收录" : "不可"}${r.ingest.canMirrorPackages ? "/可镜像" : ""} | ${escapeCell(r.ai.reason)} |`,
    );
  }
  lines.push("");

  return lines.join("\n");
}

/**
 * 第一版仅记录判定的 Dry-Run 批审流水线：
 * 1. 按搜索桶拉取多类型仓库并以 GitHub 仓库 ID 去重；
 * 2. 采集清洗后 README、Release、根目录文件与可执行入口线索；
 * 3. 命中本地缓存且 README 哈希与 Release Tag 未变时跳过复评；
 * 4. 串行调用 Mac 本地模型输出结构化判定，并与旧规则、许可证/渠道核验结果一同落盘报告。
 */
export async function runDryRunReview(
  config: WorkerConfig,
  isStopping: () => boolean,
): Promise<{ total: number; reviewed: number; cached: number; failed: number; reportPath: string }> {
  if (!isLlmConfigured()) {
    throw new Error("未配置本地大模型端点（LLM_URL），无法执行 AI 批审 Dry-Run");
  }

  await mkdir(config.reviewOutDir, { recursive: true });
  const cachePath = join(config.reviewOutDir, "reviews.jsonl");
  const reportPath = join(config.reviewOutDir, "review-report.md");

  const cache = await loadReviewCache(cachePath);
  const allBuckets = buildDefaultReviewBuckets();
  const selectedBuckets =
    config.reviewBuckets.length > 0
      ? allBuckets.filter((b) => config.reviewBuckets.includes(b.id))
      : allBuckets;

  if (selectedBuckets.length === 0) {
    throw new Error(`未匹配到任何搜索桶，可选值: ${allBuckets.map((b) => b.id).join(", ")}`);
  }

  workerLogger.info("review", "starting dry-run software review", {
    buckets: selectedBuckets.map((b) => b.id),
    limit: config.reviewLimit,
    cachedRecords: cache.size,
    hasGithubToken: Boolean(process.env.GITHUB_TOKEN?.trim()),
    outDir: config.reviewOutDir,
  });

  const { candidates, bucketCounts } = await collectBalancedCandidates(
    selectedBuckets,
    config.reviewLimit,
    isStopping,
  );

  const sessionRecords: StoredRepoReview[] = [];
  let reviewed = 0;
  let cachedHits = 0;
  let failed = 0;

  for (const repo of candidates) {
    if (isStopping()) break;
    const startedAt = Date.now();
    try {
      const clues = await inspectGithubRepoClues(repo);
      const oldRule = evaluateGithubRepoCandidate({
        name: repo.name,
        description: repo.description,
        topics: repo.topics,
        stars: repo.stars,
        archived: repo.archived,
        disabled: repo.disabled,
        fork: repo.fork,
        licenseSpdx: repo.licenseSpdx || null,
        pushedAt: repo.pushedAt || null,
        packagesCount: clues.releasePackagesCount,
        minStars: 100,
      });

      const ingest = verifyRepoIngestEligibility({
        licenseSpdx: repo.licenseSpdx,
        homepage: repo.homepage,
        releasePackagesCount: clues.releasePackagesCount,
        rootFiles: clues.rootFiles,
        hasPackageJsonBin: clues.hasPackageJsonBin,
        hasPyprojectScripts: clues.hasPyprojectScripts,
        installClues: clues.installClues,
      });

      const prev = cache.get(repo.id);
      if (
        prev &&
        !config.forceRecheck &&
        prev.readmeHash === clues.readmeHash &&
        prev.releaseTag === clues.releaseTag &&
        prev.licenseSpdx === repo.licenseSpdx &&
        prev.releasePackagesCount === clues.releasePackagesCount
      ) {
        const mergedBuckets = Array.from(new Set([...prev.matchedBuckets, ...repo.matchedBuckets]));
        const refreshed: StoredRepoReview = {
          ...prev,
          stars: repo.stars,
          licenseSpdx: repo.licenseSpdx,
          homepage: repo.homepage,
          matchedBuckets: mergedBuckets,
          oldRule,
          ingest,
        };
        cache.set(repo.id, refreshed);
        sessionRecords.push(refreshed);
        cachedHits++;
        workerLogger.info("review", `cache hit (unchanged): ${repo.fullName}`, {
          githubRepoId: repo.id,
          verdict: prev.ai.verdict,
          type: prev.ai.softwareType,
          canIndex: ingest.canIndex,
        });
        continue;
      }

      const ai = await reviewRepoAsSoftwareWithLocalModel({
        fullName: repo.fullName,
        stars: repo.stars,
        language: repo.language,
        license: repo.licenseSpdx,
        homepage: repo.homepage,
        topics: repo.topics,
        description: repo.description,
        clues: formatCluesSummary(repo, clues),
        readme: clues.readme,
      });

      const record: StoredRepoReview = {
        githubRepoId: repo.id,
        fullName: repo.fullName,
        htmlUrl: repo.htmlUrl,
        stars: repo.stars,
        language: repo.language,
        licenseSpdx: repo.licenseSpdx,
        homepage: repo.homepage,
        topics: repo.topics,
        matchedBuckets: repo.matchedBuckets,
        readmeHash: clues.readmeHash,
        releaseTag: clues.releaseTag,
        releasePackagesCount: clues.releasePackagesCount,
        rootFiles: clues.rootFiles,
        hasPackageJsonBin: clues.hasPackageJsonBin,
        hasPyprojectScripts: clues.hasPyprojectScripts,
        installClues: clues.installClues,
        oldRule,
        ai,
        ingest,
        reviewedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
      };

      cache.set(repo.id, record);
      sessionRecords.push(record);
      reviewed++;
      await saveReviewCache(cachePath, cache);

      workerLogger.info("review", `reviewed ${repo.fullName}`, {
        githubRepoId: repo.id,
        stars: repo.stars,
        buckets: repo.matchedBuckets,
        oldEligible: oldRule.eligible,
        verdict: ai.verdict,
        type: ai.softwareType,
        canIndex: ingest.canIndex,
        durationMs: record.durationMs,
      });
    } catch (error) {
      failed++;
      workerLogger.warn("review", `failed to review ${repo.fullName}`, {
        githubRepoId: repo.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  await saveReviewCache(cachePath, cache);
  const report = renderReviewMarkdownReport(sessionRecords, bucketCounts);
  await writeFile(reportPath, report, "utf8");

  workerLogger.info("review", "dry-run review finished", {
    total: sessionRecords.length,
    reviewed,
    cachedHits,
    failed,
    cachePath,
    reportPath,
  });

  return {
    total: sessionRecords.length,
    reviewed,
    cached: cachedHits,
    failed,
    reportPath,
  };
}
