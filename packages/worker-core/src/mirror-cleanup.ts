import path from "node:path";
import { checkBaiduShareLink, openBaiduCleanupSession, loadBaiduWebCookie } from "@openpick/server-core/baidu";
import { claimMirrorCleanupJob, finishMirrorCleanupJob, isMirrorCleanupCurrent, scheduleMirrorCleanup } from "@openpick/server-core/mirror-cleanup";
import type { MirrorProvider } from "@openpick/shared/software";
import { mirrorCleanupJobSchema, type MirrorCleanupJob } from "@openpick/shared/worker";
import type { WorkerConfig } from "./config.ts";
import { workerLogger } from "./logger.ts";
import { hasPan123Config, listPan123CleanupFolders, trashRetiredPan123Folder } from "./pan123.ts";

type Connection = Pick<WorkerConfig, "siteUrl" | "workerToken">;
type RunProviderCleanup = (job: MirrorCleanupJob, checkCurrent: (oldVersion: string) => Promise<boolean>) => Promise<string[]>;

async function request<T>(config: Connection, route: string, data?: object): Promise<T> {
  if (!config.siteUrl || !config.workerToken) throw new Error("网盘清理缺少 Worker 连接配置");
  const response = await fetch(new URL(`/api/worker/mirror-cleanup/${route}`, config.siteUrl), {
    headers: { Authorization: `Bearer ${config.workerToken}`, "Content-Type": "application/json" },
    ...(data ? { method: "POST", body: JSON.stringify(data) } : { cache: "no-store" }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`网盘清理接口 ${route} 返回 HTTP ${response.status}`);
  return await response.json() as T;
}

export async function enqueueMirrorCleanup(config: Connection, providers: MirrorProvider[], slug?: string) {
  if (!providers.length) return;
  if (config.siteUrl) await request(config, "schedule", { providers, slug });
  else await scheduleMirrorCleanup(providers, slug);
}

export async function hasRemoteXunleiCleanup(config: Connection) {
  const response = await request<{ available: boolean }>(config, "available?provider=xunlei");
  return response.available;
}

export async function runMirrorCleanupJobs(
  config: Connection, provider: MirrorProvider, run: RunProviderCleanup, isStopping: () => boolean, slug?: string,
) {
  for (let batch = 0; batch < 20 && !isStopping(); batch++) {
    const payload = config.siteUrl
      ? (await request<{ job: unknown }>(config, "claim", { provider, slug })).job
      : await claimMirrorCleanupJob(provider, slug);
    if (!payload) break;
    const job = mirrorCleanupJobSchema.parse(payload);
    const checkCurrent = async (oldVersion: string) => !isStopping() && (config.siteUrl
      ? (await request<{ current: boolean }>(config, "check", { ...job, oldVersion })).current
      : await isMirrorCleanupCurrent(job, oldVersion));
    try {
      const retiredVersions = await run(job, checkCurrent);
      if (config.siteUrl) await request(config, "finish", { lease: job.lease, retiredVersions });
      else await finishMirrorCleanupJob(job.lease, retiredVersions);
      if (retiredVersions.length) {
        workerLogger.info("mirror-cleanup", `${job.provider} 已回收 ${job.slug} 旧版本`, { versions: retiredVersions });
      }
    } catch (error) {
      workerLogger.warn("mirror-cleanup", `${job.provider} 清理 ${job.slug} 失败，下轮重试`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

const STABLE_VERSION = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/i;

export function selectRetiredMirrorVersions(job: MirrorCleanupJob, existingFolders: string[]) {
  const current = STABLE_VERSION.exec(job.version);
  return [...new Set(existingFolders)].filter((name) => {
    if (name === job.version || job.protectedVersions.includes(name)) return false;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$/.test(name)) return false;
    const old = STABLE_VERSION.exec(name);
    if (current && old) {
      for (let part = 1; part <= 3; part++) {
        const order = Number(old[part]) - Number(current[part]);
        if (order !== 0) return order < 0;
      }
      return false;
    }
    return job.retiredVersions.includes(name);
  }).slice(0, 20);
}

async function cleanupBaidu(job: MirrorCleanupJob, checkCurrent: (oldVersion: string) => Promise<boolean>) {
  if ((await checkBaiduShareLink(job.shareUrl)).status !== "ok") throw new Error("百度当前分享未通过验证");
  const { list, trash } = await openBaiduCleanupSession();
  const currentFiles = (await list(job.folder)).filter((entry) => entry.isdir === 0).map((entry) => path.posix.basename(entry.path ?? ""));
  if (!job.fileNames.every((name) => currentFiles.includes(name))) throw new Error("百度当前版本目录缺少安装包");
  const parent = path.posix.dirname(job.folder);
  const folders = (await list(parent)).filter((entry) => entry.isdir === 1 && entry.path &&
    path.posix.dirname(entry.path) === parent).map((entry) => path.posix.basename(entry.path!));
  const retired: string[] = [];
  for (const version of selectRetiredMirrorVersions(job, folders)) {
    if (!await checkCurrent(version)) throw new Error("百度当前版本已变更");
    await trash(`${parent}/${version}`);
    if ((await list(parent)).some((entry) => entry.path === `${parent}/${version}`)) throw new Error("百度旧目录仍可见");
    retired.push(version);
  }
  return [...new Set([...retired, ...job.retiredVersions.filter((name) => !folders.includes(name))])].slice(0, 20);
}

async function cleanupPan123(job: MirrorCleanupJob, checkCurrent: (oldVersion: string) => Promise<boolean>) {
  const { folders, files } = await listPan123CleanupFolders(job.root, job.slug, job.version);
  if (!job.fileNames.every((name) => files.includes(name))) throw new Error("123 云盘当前版本目录缺少安装包");
  const retired: string[] = [];
  for (const version of selectRetiredMirrorVersions(job, folders)) {
    if (!await checkCurrent(version)) throw new Error("123 云盘当前版本已变更");
    await trashRetiredPan123Folder(job.root, job.slug, version, job.version);
    retired.push(version);
  }
  return [...new Set([...retired, ...job.retiredVersions.filter((name) => !folders.includes(name))])].slice(0, 20);
}

export async function runSnapshotMirrorCleanup(
  config: Pick<WorkerConfig, "siteUrl" | "workerToken" | "dryRun" | "targetSlug" | "baidu" | "pan123">,
  isStopping: () => boolean,
  options?: { includeXunlei?: boolean },
) {
  if (config.dryRun || isStopping()) return;
  const includeXunlei = options?.includeXunlei ?? true;
  const providers: MirrorProvider[] = [
    ...(config.baidu && loadBaiduWebCookie() ? ["baidu" as const] : []),
    ...(config.pan123 && hasPan123Config() ? ["pan123" as const] : []),
    ...(includeXunlei && config.siteUrl ? ["xunlei" as const] : []),
  ];
  if (!providers.length) return;
  try {
    await enqueueMirrorCleanup(config, providers, config.targetSlug);
    await Promise.all(providers.flatMap((provider) => {
      if (provider === "baidu") return [runMirrorCleanupJobs(config, provider, cleanupBaidu, isStopping, config.targetSlug)];
      if (provider === "pan123") return [runMirrorCleanupJobs(config, provider, cleanupPan123, isStopping, config.targetSlug)];
      return [];
    }));
  } catch (error) {
    workerLogger.warn("mirror-cleanup", "网盘清理队列暂不可用，下轮快照巡检重试", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
