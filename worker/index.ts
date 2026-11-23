import { closeDb } from "../server/db.ts";
import { runBaiduCheckChildOnce, startBaiduCheckScheduler } from "./baidu.ts";
import { loadWorkerConfig } from "./config.ts";
import { workerLogger } from "./logger.ts";
import { runDryRunReview } from "./review.ts";
import { WorkerStateDb } from "./state-db.ts";
import { startWorkerStatusServer, workerStatus } from "./status.ts";
import { RetryableWorkerStateError, runWorkerSweep } from "./tasks.ts";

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

/**
 * `ai-worker` 主调度入口：
 * 支持 `--once` 单次运行与常驻轮询模式，内置 SIGINT/SIGTERM 优雅退出和本地状态监控页。
 */
async function main(): Promise<number> {
  const config = loadWorkerConfig();
  let stopping = false;
  let consecutiveFailures = 0;
  const shutdownController = new AbortController();

  // 收到退出信号后先标记停止并中断休眠，等待正在进行的写入或上传安全结束
  const requestShutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    workerStatus.setPhase("stopping");
    shutdownController.abort();
    workerLogger.info("lifecycle", `received ${signal}, finishing current step before exit`);
  };
  process.on("SIGINT", () => requestShutdown("SIGINT"));
  process.on("SIGTERM", () => requestShutdown("SIGTERM"));

  if (config.reviewDryRun) {
    await runDryRunReview(config, () => stopping);
    return 0;
  }

  workerStatus.configure({
    mode: config.siteUrl ? "remote" : "local",
    siteUrl: config.siteUrl,
    llmUrl: process.env.LLM_URL?.trim(),
  });

  if (config.stateDbPath) {
    try {
      const stateDb = await WorkerStateDb.open(config.stateDbPath);
      workerStatus.attachStateDb(stateDb);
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
    statusUrl: statusServer?.url ?? "disabled",
    stateDb: config.stateDbPath || "disabled",
  });

  const baiduCheckOpts = {
    siteUrl: config.siteUrl,
    workerToken: config.workerToken,
    apply: !config.dryRun,
    slug: config.targetSlug,
  };
  let baiduCheckScheduler: { stop: () => Promise<void> } | null = null;
  if (!config.once && config.baidu && config.baiduCheckIntervalMs > 0) {
    baiduCheckScheduler = startBaiduCheckScheduler(
      { ...baiduCheckOpts, intervalMs: config.baiduCheckIntervalMs },
      shutdownController.signal,
    );
  }

  try {
    if (config.once && config.checkBaidu && config.baidu && !stopping) {
      await runBaiduCheckChildOnce(baiduCheckOpts, shutdownController.signal);
    }

    do {
      const startedAt = Date.now();
      workerStatus.beginSweep();
      try {
        const metrics = await runWorkerSweep(config, () => stopping);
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

        if (metrics.fatalStopReason) {
          workerLogger.error("lifecycle", "网盘分享链接创建/转存失败，停止任务（退出码 78，PM2 不会自动重启）", {
            reason: metrics.fatalStopReason,
          });
          return 78;
        }
      } catch (error) {
        if (!(error instanceof RetryableWorkerStateError)) throw error;
        if (stopping) break;

        consecutiveFailures++;
        workerStatus.finishSweep({
          durationMs: Date.now() - startedAt,
          discovered: 0,
          packagesSynced: 0,
          readmesSynced: 0,
          summarized: 0,
          baiduSynced: 0,
          pan123Synced: 0,
          llmFailed: 0,
        }, consecutiveFailures, error.message);
        if (config.once) throw error;

        workerLogger.warn("sweep", "远端状态读取暂时失败，将在下一轮重试", {
          error: error.message,
          consecutiveFailures,
        });
      }

      if (config.once || stopping) break;
      // 远端状态或模型接口异常时按 2^n 倍延长等待（最高 8 倍）
      const backoffFactor = Math.min(8, 2 ** consecutiveFailures);
      const waitMs = config.intervalMs * backoffFactor;
      workerStatus.setSleeping(waitMs);
      await abortableSleep(waitMs, shutdownController.signal);
    } while (!stopping);
  } finally {
    shutdownController.abort();
    if (baiduCheckScheduler) {
      await baiduCheckScheduler.stop();
    }
    workerStatus.setPhase("stopped");
    workerStatus.closeStateDb();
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

main().catch((error) => {
  workerLogger.error("lifecycle", "fatal worker error", {
    error: error instanceof Error ? error.stack || error.message : String(error),
  });
  return 1;
}).then((exitCode) => {
  process.exitCode = exitCode;
  // 清理已完成，给日志留出刷新时间；残留的运行时句柄不应阻止 PM2 感知退出。
  setTimeout(() => process.exit(exitCode), 1_000).unref();
});
