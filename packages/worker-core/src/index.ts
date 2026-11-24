import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadWorkerConfig } from "./config.ts";
import { workerLogger } from "./logger.ts";
import { runWorkerLoop } from "./runner.ts";
import { workerStatus } from "./status.ts";

/**
 * `ai-worker` CLI 主调度入口：
 * 支持 `--once` 单次运行与常驻轮询模式，内置 SIGINT/SIGTERM 优雅退出和本地状态监控页。
 */
async function main(): Promise<number> {
  const config = loadWorkerConfig();
  const shutdownController = new AbortController();

  const requestShutdown = (signal: string) => {
    if (shutdownController.signal.aborted) return;
    workerStatus.setPhase("stopping");
    shutdownController.abort();
    workerLogger.info("lifecycle", `received ${signal}, finishing current step before exit`);
  };
  process.on("SIGINT", () => requestShutdown("SIGINT"));
  process.on("SIGTERM", () => requestShutdown("SIGTERM"));

  return runWorkerLoop(config, {
    signal: shutdownController.signal,
    inProcessBaiduCheck: false,
  });
}

const pmExecPath = process.env.pm_exec_path;
const isEntrypoint =
  (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1]!)).href) ||
  (Boolean(pmExecPath) && import.meta.url === pathToFileURL(path.resolve(pmExecPath!)).href) ||
  Boolean(process.argv[1] && process.argv[1].endsWith("ai-worker.mjs"));

if (isEntrypoint) {
  main()
    .catch((error) => {
      workerLogger.error("lifecycle", "fatal worker error", {
        error: error instanceof Error ? error.stack || error.message : String(error),
      });
      return 1;
    })
    .then((exitCode) => {
      process.exitCode = exitCode;
      // 清理已完成，给日志留出刷新时间；残留的运行时句柄不应阻止 PM2 感知退出。
      setTimeout(() => process.exit(exitCode), 1_000).unref();
    });
}
