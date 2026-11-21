import { closeDb } from "../server/db.ts";
import { loadWorkerConfig } from "./config.ts";
import { workerLogger } from "./logger.ts";
import { runDryRunReview } from "./review.ts";
import { runWorkerSweep } from "./tasks.ts";

/**
 * `ai-worker` 主调度入口：
 * 支持 `--once` 单次运行与常驻轮询模式，内置 SIGINT/SIGTERM 优雅退出与 LLM 失败指数退避（最大 8 倍间隔）。
 */
async function main() {
  const config = loadWorkerConfig();
  let stopping = false;
  let consecutiveFailures = 0;

  // 收到退出信号后先标记停止，等待正在进行的数据库写入与模型流式响应安全结束
  const requestShutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    workerLogger.info("lifecycle", `received ${signal}, finishing current step before exit`);
  };
  process.on("SIGINT", () => requestShutdown("SIGINT"));
  process.on("SIGTERM", () => requestShutdown("SIGTERM"));

  if (config.reviewDryRun) {
    await runDryRunReview(config, () => stopping);
    return;
  }

  workerLogger.info("lifecycle", "ai-worker started (LangChain + Cloudflare Metal LLM)", {
    once: config.once,
    discover: config.discover,
    dryRun: config.dryRun,
    intervalMs: config.intervalMs,
  });

  try {
    do {
      const startedAt = Date.now();
      const metrics = await runWorkerSweep(config, () => stopping);
      consecutiveFailures = metrics.llmFailed > 0 ? consecutiveFailures + 1 : 0;

      workerLogger.info("sweep", "completed sweep", {
        durationMs: Date.now() - startedAt,
        discovered: metrics.discovered,
        packagesSynced: metrics.packagesSynced,
        readmesSynced: metrics.readmesSynced,
        summarized: metrics.summarized,
        baiduSynced: metrics.baiduSynced,
        consecutiveFailures,
      });

      if (config.once || stopping) break;
      // 模型接口异常时按 2^n 倍延长等待（最高 8 倍），避免压垮本地推理节点
      const backoffFactor = Math.min(8, 2 ** consecutiveFailures);
      const waitMs = config.intervalMs * backoffFactor;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    } while (!stopping);
  } finally {
    if (!config.siteUrl) {
      await closeDb();
      workerLogger.info("lifecycle", "database connection closed, worker stopped");
    } else {
      workerLogger.info("lifecycle", "remote worker stopped");
    }
  }
}

main().catch((error) => {
  workerLogger.error("lifecycle", "fatal worker error", {
    error: error instanceof Error ? error.stack || error.message : String(error),
  });
  process.exitCode = 1;
});
