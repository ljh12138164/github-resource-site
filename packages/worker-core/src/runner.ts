import path from "node:path";
import { closeDb, weeklyJobs } from "@openpick/server-core/db";
import { sql } from "drizzle-orm";
import type { WorkerConfig } from "./config.ts";
import { runSizeRecheckBatch } from "./discover.ts";
import { workerLogger } from "./logger.ts";
import { runDryRunReview } from "./review.ts";
import { WorkerStateDb } from "./state-db.ts";
import { startWorkerStatusServer, workerStatus, type WorkerStatusSnapshot } from "./status.ts";
import {
  RetryableWorkerStateError,
  runAiPipelineSweep,
  runBackgroundMaintenanceOnce,
  runWorkerSweep,
} from "./tasks.ts";
import { runOneWeeklyJob } from "./weekly-consumer.ts";

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface RunWorkerOptions {
  signal: AbortSignal;
  /** 宿主提供的长生命周期 SQLite 实例（循环结束时不关闭，确保历史看板在停止状态仍可读） */
  sharedStateDb?: WorkerStateDb | null;
}

/**
 * 可复用的 Worker 核心循环：
 * - 供桌面应用与 CLI 共用
 * - 不直接调用 `process.exit()`，由外层宿主决定生命周期
 * - 当 `config.statusPort === 0` 时不开启额外本地 HTTP 端口（桌面内置控制台直接走 IPC）
 */
export async function runWorkerLoop(config: WorkerConfig, opts: RunWorkerOptions): Promise<number> {
  const { signal, sharedStateDb = null } = opts;
  const isStopping = () => signal.aborted;
  let consecutiveFailures = 0;
  let ownsStateDb = false;

  if (config.reviewDryRun) {
    await runDryRunReview(config, isStopping);
    return 0;
  }

  if (process.argv.includes("--size-recheck")) {
    const { db } = await import("@openpick/server-core/db");
    const { REVIEW_POLICY_VERSION } = await import("@openpick/server-core/summarize");
    const res = await runSizeRecheckBatch({
      cachePath: path.join(config.reviewOutDir, "ai-discover-cache.jsonl"),
      progressPath: path.join(config.reviewOutDir, "size-recheck-progress.json"),
      limit: 20,
      signal,
      enqueue: async (entry) => {
        await db()
          .insert(weeklyJobs)
          .values({
            jobKey: `review/${entry.githubRepoId}/${REVIEW_POLICY_VERSION}/size_recheck`,
            kind: "review",
            status: "queued",
            dueAt: sql`now()`,
            deadline: null,
            nextAttemptAt: sql`now()`,
            attemptLimit: 3,
            payload: {
              repoId: String(entry.githubRepoId),
              fullName: entry.fullName,
              source: "size_recheck",
              policyVersion: REVIEW_POLICY_VERSION,
            },
          })
          .onConflictDoNothing({ target: weeklyJobs.jobKey });
      },
    });
    workerLogger.info("discover", "size-recheck batch completed", res);
    return 0;
  }

  workerStatus.configure({
    mode: config.siteUrl ? "remote" : "local",
    siteUrl: config.siteUrl,
    llmUrl: process.env.LLM_URL?.trim(),
  });
  workerStatus.setPhase("starting");

  if (sharedStateDb) {
    workerStatus.attachStateDb(sharedStateDb);
  } else if (config.stateDbPath) {
    try {
      const stateDb = await WorkerStateDb.open(config.stateDbPath);
      stateDb.recoverInterruptedSweeps();
      workerStatus.attachStateDb(stateDb);
      ownsStateDb = true;
      workerLogger.info("lifecycle", `worker state SQLite ready at ${stateDb.filePath}`);
    } catch (error) {
      workerLogger.warn("lifecycle", "failed to open worker SQLite state DB; continuing in memory only", {
        stateDbPath: config.stateDbPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let statusServer: { url: string; close: () => Promise<void> } | null = null;
  if (config.statusPort > 0) {
    try {
      statusServer = await startWorkerStatusServer(config.statusHost, config.statusPort);
      workerLogger.info("lifecycle", `status dashboard listening at ${statusServer.url}`);
    } catch (error) {
      workerLogger.warn("lifecycle", "failed to start local status server; continuing without dashboard", {
        host: config.statusHost,
        port: config.statusPort,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  workerLogger.info("lifecycle", "ai-worker started (LangChain + Local Metal LLM)", {
    once: config.once,
    discover: config.discover,
    dryRun: config.dryRun,
    intervalMs: config.intervalMs,
    versionCheckIntervalMs: config.versionCheckIntervalMs,
    statusUrl: statusServer?.url ?? "embedded-ipc",
    stateDb: config.stateDbPath || "disabled",
  });

  const loopController = new AbortController();
  const forwardAbort = () => {
    workerStatus.setPhase("stopping");
    loopController.abort();
  };
  if (signal.aborted) {
    forwardAbort();
  } else {
    signal.addEventListener("abort", forwardAbort, { once: true });
  }

  const isDaemonConcurrent = !config.once && !config.targetSlug;
  let bgPackagesSynced = 0;

  let maintenanceLoopPromise: Promise<void> | null = null;
  let weeklyLoopPromise: Promise<void> | null = null;

  const isLoopStopping = () => signal.aborted || loopController.signal.aborted;
  const weeklyEnabled =
    isDaemonConcurrent &&
    !config.dryRun &&
    !config.reviewDryRun &&
    (process.argv.includes("--weekly") || process.env.WEEKLY_CONSUMER_ENABLED === "1");

  if (weeklyEnabled) {
    weeklyLoopPromise = (async () => {
      workerLogger.info("weekly", "opt-in weekly consumer loop started");
      while (!isLoopStopping()) {
        try {
          const worked = await runOneWeeklyJob({
            siteUrl: config.siteUrl,
            workerToken: config.workerToken,
            signal: loopController.signal,
          });
          if (!worked) await abortableSleep(30_000, loopController.signal);
        } catch (error) {
          if (isLoopStopping()) break;
          const msg = error instanceof Error ? error.message : String(error);
          if (msg.includes("weekly_api_claim_404")) {
            workerLogger.warn("weekly", "remote server does not support /api/worker/weekly/claim (HTTP 404); disabling weekly consumer for this run");
            break;
          }
          workerLogger.warn("weekly", "weekly consumer cycle failed", {
            error: msg,
          });
          await abortableSleep(30_000, loopController.signal);
        }
      }
    })();
  }

  if (isDaemonConcurrent) {
    maintenanceLoopPromise = (async () => {
      // 启动后先错峰 5 秒，让 AI 发现优先启动
      await abortableSleep(5_000, loopController.signal);
      workerLogger.info("lifecycle", "independent background release & meta checker started (non-blocking)");
      const intervalMs = Math.max(60_000, config.versionCheckIntervalMs || 6 * 3600_000);
      while (!isLoopStopping()) {
        try {
          const started = Date.now();
          const res = await runBackgroundMaintenanceOnce(config, isLoopStopping);
          bgPackagesSynced += res.packagesSynced;
          workerLogger.info("maintenance", "background release & meta check finished", {
            durationMs: Date.now() - started,
            packagesSynced: res.packagesSynced,
            metaSynced: res.metaSynced,
            nextCheckHours: Number((intervalMs / 3600_000).toFixed(1)),
          });
        } catch (error) {
          if (isLoopStopping()) break;
          const msg = error instanceof Error ? error.message : String(error);
          workerLogger.warn("maintenance", `后台版本与元数据巡检暂时失败，下周期重试: ${msg}`);
        }
        if (isLoopStopping()) break;
        await abortableSleep(intervalMs, loopController.signal);
      }
    })();
  }

  try {
    do {
      if (isLoopStopping()) break;
      const startedAt = Date.now();
      workerStatus.beginSweep(
        isDaemonConcurrent ? { preserveQueues: ["packages"] } : undefined,
      );
      try {
        let metrics;
        if (isDaemonConcurrent) {
          const ai = await runAiPipelineSweep(config, isLoopStopping);
          const packagesDelta = bgPackagesSynced;
          bgPackagesSynced = 0;
          metrics = {
            discovered: ai.discovered,
            packagesSynced: packagesDelta,
            readmesSynced: ai.readmesSynced,
            summarized: ai.summarized,
            llmFailed: ai.llmFailed,
          };
        } else {
          metrics = await runWorkerSweep(config, isLoopStopping);
        }

        const durationMs = Date.now() - startedAt;
        consecutiveFailures = metrics.llmFailed > 0 ? consecutiveFailures + 1 : 0;
        workerStatus.finishSweep({ durationMs, ...metrics }, consecutiveFailures);

        workerLogger.info("sweep", "completed sweep", {
          durationMs,
          discovered: metrics.discovered,
          packagesSynced: metrics.packagesSynced,
          readmesSynced: metrics.readmesSynced,
          summarized: metrics.summarized,
          consecutiveFailures,
        });
      } catch (error) {
        if (!(error instanceof RetryableWorkerStateError)) throw error;
        if (isLoopStopping()) break;

        consecutiveFailures++;
        workerStatus.finishSweep(
          {
            durationMs: Date.now() - startedAt,
            discovered: 0,
            packagesSynced: 0,
            readmesSynced: 0,
            summarized: 0,
            llmFailed: 0,
          },
          consecutiveFailures,
          error.message,
        );
        if (config.once) throw error;

        workerLogger.warn("sweep", "远端状态读取暂时失败，将在下一轮重试", {
          error: error.message,
          consecutiveFailures,
        });
      }

      if (config.once || isLoopStopping()) break;
      const backoffFactor = Math.min(8, 2 ** consecutiveFailures);
      const waitMs = config.intervalMs * backoffFactor;
      workerStatus.setSleeping(waitMs);
      await abortableSleep(waitMs, loopController.signal);
    } while (!isLoopStopping());

  } finally {
    signal.removeEventListener("abort", forwardAbort);
    loopController.abort();
    await Promise.allSettled([
      maintenanceLoopPromise ?? Promise.resolve(),
      weeklyLoopPromise ?? Promise.resolve(),
    ]);
    workerStatus.setPhase("stopped");
    if (ownsStateDb) {
      workerStatus.closeStateDb();
    } else {
      workerStatus.markActiveSweepStopped();
    }
    if (statusServer) {
      await statusServer.close();
    }
    if (!config.siteUrl) {
      await closeDb();
      workerLogger.info("lifecycle", "database connection closed, worker stopped");
    } else {
      workerLogger.info("lifecycle", "remote worker stopped");
    }
  }
  return 0;
}

export interface WorkerRuntimeState {
  running: boolean;
  stopping: boolean;
  lastExitCode: number | null;
  lastFatalReason: string | null;
  snapshot: WorkerStatusSnapshot;
}

/**
 * 桌面应用主进程使用的有状态 Worker 控制器：
 * 支持常驻运行、单次巡检、优雅停止与实时状态订阅（零端口占用）。
 */
export class WorkerController {
  private controller: AbortController | null = null;
  private activePromise: Promise<number> | null = null;
  private lastExitCode: number | null = null;
  private lastFatalReason: string | null = null;
  private readonly listeners = new Set<(state: WorkerRuntimeState) => void>();
  private readonly unsubscribeStatus: () => void;

  constructor() {
    this.unsubscribeStatus = workerStatus.subscribe(() => this.emit());
  }

  getState(): WorkerRuntimeState {
    return {
      running: this.activePromise !== null,
      stopping: Boolean(this.controller?.signal.aborted && this.activePromise !== null),
      lastExitCode: this.lastExitCode,
      lastFatalReason: this.lastFatalReason,
      snapshot: workerStatus.snapshot(),
    };
  }

  subscribe(listener: (state: WorkerRuntimeState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    const state = this.getState();
    for (const fn of this.listeners) {
      try {
        fn(state);
      } catch {
        // ignore listener errors
      }
    }
  }

  async start(
    config: WorkerConfig,
    opts?: { sharedStateDb?: WorkerStateDb | null },
  ): Promise<void> {
    if (this.activePromise) return;
    this.lastExitCode = null;
    this.lastFatalReason = null;
    const ctrl = new AbortController();
    this.controller = ctrl;

    const effectiveConfig: WorkerConfig = {
      ...config,
      statusPort: 0, // 桌面应用内嵌控制台走 IPC，不占用额外本地端口
    };

    const runPromise = runWorkerLoop(effectiveConfig, {
      signal: ctrl.signal,
      sharedStateDb: opts?.sharedStateDb ?? null,
    })
      .then((code) => {
        this.lastExitCode = code;
        return code;
      })
      .catch((error) => {
        const msg = error instanceof Error ? error.message : String(error);
        this.lastFatalReason = msg;
        this.lastExitCode = 1;
        workerLogger.error("lifecycle", "worker fatal error", { error: msg });
        return 1;
      })
      .finally(() => {
        if (this.controller === ctrl) {
          this.controller = null;
        }
        if (this.activePromise === runPromise) {
          this.activePromise = null;
        }
        this.emit();
      });

    this.activePromise = runPromise;
    this.emit();
  }

  async stop(): Promise<void> {
    const active = this.activePromise;
    if (!active) return;
    if (this.controller && !this.controller.signal.aborted) {
      workerLogger.info("lifecycle", "收到停止指令，等待当前步骤安全结束...");
      this.controller.abort();
      this.emit();
    }
    await active;
  }

  clearLogs() {
    workerStatus.clearLogs();
  }

  dispose() {
    this.unsubscribeStatus();
    this.listeners.clear();
  }
}
