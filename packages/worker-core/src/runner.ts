import { closeDb } from "@openpick/server-core/db";
import { runBaiduCheckChildOnce, startBaiduCheckScheduler } from "./baidu.ts";
import { runBaiduCheckInProcess, startInProcessBaiduCheckScheduler } from "./baidu-check.ts";
import type { WorkerConfig } from "./config.ts";
import { workerLogger } from "./logger.ts";
import { runSnapshotMirrorCleanup } from "./mirror-cleanup.ts";
import { runDryRunReview } from "./review.ts";
import { WorkerStateDb } from "./state-db.ts";
import { startWorkerStatusServer, workerStatus, type WorkerStatusSnapshot } from "./status.ts";
import {
  RetryableWorkerStateError,
  runAiPipelineSweep,
  runBackgroundMaintenanceOnce,
  runMirrorPipelineOnce,
  runWorkerSweep,
} from "./tasks.ts";

function createWakeableGate(signal: AbortSignal) {
  let pendingWake = false;
  let wakeResolver: (() => void) | null = null;
  return {
    wake() {
      if (wakeResolver) {
        const fn = wakeResolver;
        wakeResolver = null;
        fn();
      } else {
        pendingWake = true;
      }
    },
    wait(ms: number): Promise<void> {
      if (signal.aborted) return Promise.resolve();
      if (pendingWake) {
        pendingWake = false;
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          wakeResolver = null;
          resolve();
        };
        wakeResolver = finish;
        const timer = setTimeout(finish, ms);
        signal.addEventListener("abort", finish, { once: true });
      });
    },
  };
}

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
  /** Electron 桌面端采用进程内百度巡检，避免依赖外部 pnpm/脚本路径 */
  inProcessBaiduCheck?: boolean;
  /** 宿主提供的长生命周期 SQLite 实例（循环结束时不关闭，确保历史看板在停止状态仍可读） */
  sharedStateDb?: WorkerStateDb | null;
  /** 致命停止回调（例如网盘分享鉴权彻底失效） */
  onFatalStop?: (reason: string) => void;
}

/**
 * 可复用的 Worker 核心循环：
 * - 供 Electron 桌面应用与 CLI 共用
 * - 不直接调用 `process.exit()`，由外层宿主决定生命周期
 * - 当 `config.statusPort === 0` 时不开启额外本地 HTTP 端口（Electron 内置控制台直接走 IPC）
 */
export async function runWorkerLoop(config: WorkerConfig, opts: RunWorkerOptions): Promise<number> {
  const { signal, inProcessBaiduCheck = false, sharedStateDb = null, onFatalStop } = opts;
  const isStopping = () => signal.aborted;
  let consecutiveFailures = 0;
  let ownsStateDb = false;

  if (config.reviewDryRun) {
    await runDryRunReview(config, isStopping);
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
    baiduCheckIntervalMs: config.baidu ? config.baiduCheckIntervalMs : 0,
    statusUrl: statusServer?.url ?? "embedded-ipc",
    stateDb: config.stateDbPath || "disabled",
  });

  const baiduCheckOpts = {
    siteUrl: config.siteUrl,
    workerToken: config.workerToken,
    apply: !config.dryRun,
    slug: config.targetSlug,
  };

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

  let baiduCheckScheduler: { stop: () => Promise<void> } | null = null;
  if (!config.once && config.baidu && config.baiduCheckIntervalMs > 0) {
    baiduCheckScheduler = inProcessBaiduCheck
      ? startInProcessBaiduCheckScheduler(
          { ...baiduCheckOpts, intervalMs: config.baiduCheckIntervalMs },
          loopController.signal,
        )
      : startBaiduCheckScheduler(
          { ...baiduCheckOpts, intervalMs: config.baiduCheckIntervalMs },
          loopController.signal,
        );
  }

  const isDaemonConcurrent = !config.once && !config.targetSlug;
  const mirrorGate = createWakeableGate(loopController.signal);
  let fatalStopFromBackground: string | undefined;
  let bgBaiduSynced = 0;
  let bgPan123Synced = 0;
  let bgPackagesSynced = 0;

  let mirrorLoopPromise: Promise<void> | null = null;
  let maintenanceLoopPromise: Promise<void> | null = null;

  const isLoopStopping = () => signal.aborted || loopController.signal.aborted;

  if (isDaemonConcurrent && (config.baidu || config.pan123)) {
    mirrorLoopPromise = (async () => {
      workerLogger.info("lifecycle", "independent netdisk mirror loop started (Baidu + 123Pan parallel)");
      while (!isLoopStopping()) {
        try {
          const res = await runMirrorPipelineOnce(config, isLoopStopping);
          bgBaiduSynced += res.baiduSynced;
          bgPan123Synced += res.pan123Synced;
          if (res.fatalStopReason) {
            fatalStopFromBackground = res.fatalStopReason;
            workerLogger.error("lifecycle", "网盘分享链接创建/转存失败，停止所有任务（退出码 78）", {
              reason: res.fatalStopReason,
            });
            loopController.abort();
            return;
          }
          if (isLoopStopping()) break;
          if (res.baiduSynced > 0 || res.pan123Synced > 0) {
            await runSnapshotMirrorCleanup(
              { ...config, baidu: config.baidu && res.baiduSynced > 0, pan123: config.pan123 && res.pan123Synced > 0 },
              isLoopStopping,
              { includeXunlei: false },
            );
          }
          if (isLoopStopping()) break;
          // 有待同步积压时短休 5 秒立即续传，空闲时等待主循环新入库唤醒或定时轮询
          const waitMs = res.baiduSynced + res.pan123Synced > 0 ? 5_000 : config.intervalMs;
          await mirrorGate.wait(waitMs);
        } catch (error) {
          if (isLoopStopping()) break;
          const msg = error instanceof Error ? error.message : String(error);
          workerLogger.warn("mirror-loop", `网盘同步循环暂时失败，稍后重试: ${msg}`);
          await mirrorGate.wait(Math.max(15_000, config.intervalMs));
        }
      }
    })();
  }

  if (isDaemonConcurrent) {
    maintenanceLoopPromise = (async () => {
      // 启动后先错峰 5 秒，让 AI 发现与网盘镜像优先抢跑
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
          if (res.packagesSynced > 0) {
            mirrorGate.wake();
          }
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
    if (config.once && config.checkBaidu && config.baidu && !isLoopStopping()) {
      if (inProcessBaiduCheck) {
        await runBaiduCheckInProcess(baiduCheckOpts, loopController.signal);
      } else {
        await runBaiduCheckChildOnce(baiduCheckOpts, loopController.signal);
      }
    }

    do {
      if (isLoopStopping()) break;
      const startedAt = Date.now();
      workerStatus.beginSweep(
        isDaemonConcurrent ? { preserveQueues: ["baidu", "pan123", "packages"] } : undefined,
      );
      try {
        let metrics;
        if (isDaemonConcurrent) {
          const ai = await runAiPipelineSweep(config, isLoopStopping, {
            onNewMirrorTargets: () => mirrorGate.wake(),
          });
          const baiduDelta = bgBaiduSynced;
          const pan123Delta = bgPan123Synced;
          const packagesDelta = bgPackagesSynced;
          bgBaiduSynced = 0;
          bgPan123Synced = 0;
          bgPackagesSynced = 0;
          metrics = {
            discovered: ai.discovered,
            packagesSynced: packagesDelta,
            readmesSynced: ai.readmesSynced,
            summarized: ai.summarized,
            baiduSynced: baiduDelta,
            pan123Synced: pan123Delta,
            llmFailed: ai.llmFailed,
            ...(fatalStopFromBackground ? { fatalStopReason: fatalStopFromBackground } : {}),
          };
        } else {
          metrics = await runWorkerSweep(config, isLoopStopping);
        }

        const durationMs = Date.now() - startedAt;
        consecutiveFailures = metrics.llmFailed > 0 ? consecutiveFailures + 1 : 0;
        workerStatus.finishSweep({ durationMs, ...metrics }, consecutiveFailures, metrics.fatalStopReason);

        workerLogger.info("sweep", "completed sweep", {
          durationMs,
          discovered: metrics.discovered,
          packagesSynced: metrics.packagesSynced,
          readmesSynced: metrics.readmesSynced,
          summarized: metrics.summarized,
          baiduSynced: metrics.baiduSynced,
          pan123Synced: metrics.pan123Synced,
          consecutiveFailures,
        });

        if (metrics.fatalStopReason || fatalStopFromBackground) {
          const reason = metrics.fatalStopReason ?? fatalStopFromBackground!;
          workerLogger.error("lifecycle", "网盘分享链接创建/转存失败，停止任务（退出码 78）", {
            reason,
          });
          onFatalStop?.(reason);
          return 78;
        }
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
            baiduSynced: 0,
            pan123Synced: 0,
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

    if (fatalStopFromBackground) {
      onFatalStop?.(fatalStopFromBackground);
      return 78;
    }
  } finally {
    signal.removeEventListener("abort", forwardAbort);
    loopController.abort();
    await Promise.allSettled([
      mirrorLoopPromise ?? Promise.resolve(),
      maintenanceLoopPromise ?? Promise.resolve(),
      baiduCheckScheduler ? baiduCheckScheduler.stop() : Promise.resolve(),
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
    opts?: { inProcessBaiduCheck?: boolean; sharedStateDb?: WorkerStateDb | null },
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
      inProcessBaiduCheck: opts?.inProcessBaiduCheck ?? true,
      sharedStateDb: opts?.sharedStateDb ?? null,
      onFatalStop: (reason) => {
        this.lastFatalReason = reason;
      },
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
