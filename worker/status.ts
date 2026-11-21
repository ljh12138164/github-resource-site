import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setLogSink, type LogEntry } from "./logger.ts";
import { renderWorkerStatusFragment, renderWorkerStatusPage } from "./status-ui.ts";

export type QueueName = "discover" | "packages" | "readmes" | "summarize" | "baidu";
export type QueueItemStatus = "pending" | "running" | "done" | "skipped" | "failed";
export type WorkerPhase =
  | "starting"
  | "discover"
  | "packages"
  | "readme"
  | "summarize"
  | "baidu"
  | "sleeping"
  | "stopping"
  | "stopped";

export interface QueueItem {
  slug: string;
  status: QueueItemStatus;
  detail?: string;
  updatedAt: string;
}

export interface CurrentTaskInfo {
  stage: string;
  slug: string;
  detail: string;
  startedAt: string;
}

export interface WorkerStatusSnapshot {
  pid: number;
  mode: "remote" | "local";
  siteUrl: string;
  llmUrl: string;
  phase: WorkerPhase;
  startedAt: string;
  uptimeSec: number;
  sweepCount: number;
  consecutiveFailures: number;
  nextSweepAt: string | null;
  currentTask: (CurrentTaskInfo & { elapsedMs: number }) | null;
  queues: Record<QueueName, QueueItem[]>;
  lastMetrics: {
    durationMs: number;
    discovered: number;
    packagesSynced: number;
    readmesSynced: number;
    summarized: number;
    baiduSynced: number;
    llmFailed: number;
  } | null;
  recentLogs: LogEntry[];
}

const MAX_LOGS = 120;

function emptyQueues(): Record<QueueName, QueueItem[]> {
  return { discover: [], packages: [], readmes: [], summarize: [], baidu: [] };
}

class WorkerStatusTracker {
  private startedMs = Date.now();
  private startedAt = new Date(this.startedMs).toISOString();
  private mode: "remote" | "local" = "local";
  private siteUrl = "";
  private llmUrl = "";
  private phase: WorkerPhase = "starting";
  private sweepCount = 0;
  private consecutiveFailures = 0;
  private nextSweepAt: string | null = null;
  private currentTask: CurrentTaskInfo | null = null;
  private currentTaskStartedMs = 0;
  private queues: Record<QueueName, QueueItem[]> = emptyQueues();
  private lastMetrics: WorkerStatusSnapshot["lastMetrics"] = null;
  private recentLogs: LogEntry[] = [];

  constructor() {
    setLogSink((entry) => {
      this.recentLogs.push(entry);
      if (this.recentLogs.length > MAX_LOGS) {
        this.recentLogs.splice(0, this.recentLogs.length - MAX_LOGS);
      }
    });
  }

  configure(opts: { mode: "remote" | "local"; siteUrl?: string; llmUrl?: string }) {
    this.startedMs = Date.now();
    this.startedAt = new Date(this.startedMs).toISOString();
    this.mode = opts.mode;
    this.siteUrl = opts.siteUrl ?? "";
    this.llmUrl = opts.llmUrl ?? "";
  }

  beginSweep() {
    this.sweepCount++;
    this.nextSweepAt = null;
    this.queues = emptyQueues();
    this.currentTask = null;
  }

  setPhase(phase: WorkerPhase) {
    this.phase = phase;
    if (phase === "sleeping" || phase === "stopped") {
      this.currentTask = null;
    }
  }

  setQueue(name: QueueName, slugs: string[]) {
    const now = new Date().toISOString();
    this.queues[name] = slugs.map((slug) => ({ slug, status: "pending", updatedAt: now }));
  }

  upsertQueueItem(name: QueueName, slug: string, status: QueueItemStatus, detail?: string) {
    const now = new Date().toISOString();
    const list = this.queues[name];
    const existing = list.find((item) => item.slug === slug);
    if (existing) {
      existing.status = status;
      if (detail !== undefined) existing.detail = detail;
      existing.updatedAt = now;
    } else {
      list.push({ slug, status, detail, updatedAt: now });
    }
  }

  setCurrentTask(stage: string, slug: string, detail: string) {
    this.currentTaskStartedMs = Date.now();
    this.currentTask = { stage, slug, detail, startedAt: new Date(this.currentTaskStartedMs).toISOString() };
  }

  updateCurrentDetail(detail: string) {
    if (this.currentTask) this.currentTask.detail = detail;
  }

  clearCurrentTask() {
    this.currentTask = null;
  }

  finishSweep(metrics: NonNullable<WorkerStatusSnapshot["lastMetrics"]>, consecutiveFailures: number) {
    this.lastMetrics = metrics;
    this.consecutiveFailures = consecutiveFailures;
    this.currentTask = null;
  }

  setSleeping(waitMs: number) {
    this.phase = "sleeping";
    this.currentTask = null;
    this.nextSweepAt = new Date(Date.now() + waitMs).toISOString();
  }

  snapshot(): WorkerStatusSnapshot {
    const now = Date.now();
    return {
      pid: process.pid,
      mode: this.mode,
      siteUrl: this.siteUrl,
      llmUrl: this.llmUrl,
      phase: this.phase,
      startedAt: this.startedAt,
      uptimeSec: Math.floor((now - this.startedMs) / 1000),
      sweepCount: this.sweepCount,
      consecutiveFailures: this.consecutiveFailures,
      nextSweepAt: this.nextSweepAt,
      currentTask: this.currentTask
        ? { ...this.currentTask, elapsedMs: Math.max(0, now - this.currentTaskStartedMs) }
        : null,
      queues: {
        discover: [...this.queues.discover],
        packages: [...this.queues.packages],
        readmes: [...this.queues.readmes],
        summarize: [...this.queues.summarize],
        baidu: [...this.queues.baidu],
      },
      lastMetrics: this.lastMetrics,
      recentLogs: [...this.recentLogs],
    };
  }
}

export const workerStatus = new WorkerStatusTracker();

function handleStatusRequest(pathname: string): Response {
  if (pathname === "/api/status") {
    return new Response(JSON.stringify(workerStatus.snapshot()), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }
  if (pathname === "/fragment") {
    return new Response(renderWorkerStatusFragment(workerStatus.snapshot()), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }
  if (pathname === "/" || pathname === "/index.html") {
    return new Response(renderWorkerStatusPage(workerStatus.snapshot()), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
}

interface BunServeGlobal {
  serve: (options: {
    hostname: string;
    port: number;
    fetch: (req: Request) => Response;
  }) => { port: number; stop: (closeActive?: boolean) => void };
}

/** 优先使用原生 Bun.serve 启动只读状态监控服务（Node 单测环境自动回退 node:http），提供 /、/fragment（React）与 /api/status */
export async function startWorkerStatusServer(
  host: string,
  port: number,
): Promise<{ url: string; close: () => Promise<void> }> {
  const bunRuntime = (globalThis as { Bun?: BunServeGlobal }).Bun;
  if (bunRuntime && typeof bunRuntime.serve === "function") {
    const bunServer = bunRuntime.serve({
      hostname: host,
      port,
      fetch: (req) => handleStatusRequest(new URL(req.url).pathname),
    });
    return {
      url: `http://${host}:${bunServer.port}`,
      close: async () => {
        bunServer.stop(true);
      },
    };
  }

  const server = createServer(async (req, res) => {
    const pathname = (req.url || "/").split("?")[0];
    const webRes = handleStatusRequest(pathname);
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    res.end(await webRes.text());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  return {
    url: `http://${host}:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
