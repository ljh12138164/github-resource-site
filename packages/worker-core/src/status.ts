import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setLogSink, type LogEntry } from "./logger.ts";
import type { SweepHistoryRecord, TaskHistoryRecord, WorkerStateDb } from "./state-db.ts";
import { renderWorkerStatusFragment, renderWorkerStatusPage } from "./status-ui.ts";

export type QueueName = "discover" | "packages" | "readmes" | "summarize";
export type QueueItemStatus = "pending" | "running" | "done" | "skipped" | "failed";
export type WorkerPhase =
  | "starting"
  | "discover"
  | "packages"
  | "readme"
  | "summarize"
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
    llmFailed: number;
  } | null;
  history: {
    dbPath: string;
    recentSweeps: SweepHistoryRecord[];
    recentTasks: TaskHistoryRecord[];
  };
  recentLogs: LogEntry[];
}

const MAX_LOGS = 120;

function emptyQueues(): Record<QueueName, QueueItem[]> {
  return { discover: [], packages: [], readmes: [], summarize: [] };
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
  private activeTasks = new Map<string, { info: CurrentTaskInfo; startedMs: number }>();
  private queues: Record<QueueName, QueueItem[]> = emptyQueues();
  private lastMetrics: WorkerStatusSnapshot["lastMetrics"] = null;
  private recentLogs: LogEntry[] = [];
  private stateDb: WorkerStateDb | null = null;
  private currentSweepId = 0;
  private taskStartMs = new Map<string, { ms: number; iso: string; sweepId: number }>();
  private listeners = new Set<() => void>();

  constructor() {
    setLogSink((entry) => {
      this.recentLogs.push(entry);
      if (this.recentLogs.length > MAX_LOGS) {
        this.recentLogs.splice(0, this.recentLogs.length - MAX_LOGS);
      }
      this.notify();
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // ignore subscriber errors
      }
    }
  }

  clearLogs() {
    this.recentLogs = [];
    this.notify();
  }

  configure(opts: { mode: "remote" | "local"; siteUrl?: string; llmUrl?: string }) {
    this.startedMs = Date.now();
    this.startedAt = new Date(this.startedMs).toISOString();
    this.mode = opts.mode;
    this.siteUrl = opts.siteUrl ?? "";
    this.llmUrl = opts.llmUrl ?? "";
    this.notify();
  }

  attachStateDb(db: WorkerStateDb | null) {
    this.stateDb = db;
    this.notify();
  }

  getStateDb(): WorkerStateDb | null {
    return this.stateDb;
  }

  markActiveSweepStopped() {
    if (!this.stateDb || this.currentSweepId <= 0) return;
    try {
      this.stateDb.markSweepStopped(this.currentSweepId, new Date().toISOString());
      this.currentSweepId = 0;
    } catch {
      // 忽略退出时的 SQLite 写入异常
    }
    this.notify();
  }

  closeStateDb() {
    if (!this.stateDb) return;
    try {
      if (this.currentSweepId > 0) {
        this.stateDb.markSweepStopped(this.currentSweepId, new Date().toISOString());
        this.currentSweepId = 0;
      }
      this.stateDb.close();
    } catch {
      // 忽略退出时的 SQLite 关闭异常
    } finally {
      this.stateDb = null;
    }
  }

  beginSweep(opts?: { preserveQueues?: QueueName[] }) {
    this.sweepCount++;
    this.nextSweepAt = null;
    const preserved = new Set(opts?.preserveQueues ?? []);
    const nextQueues = emptyQueues();
    for (const q of preserved) {
      nextQueues[q] = this.queues[q];
    }
    this.queues = nextQueues;
    if (preserved.size === 0) {
      this.currentTask = null;
      this.activeTasks.clear();
      this.taskStartMs.clear();
    } else {
      for (const key of [...this.taskStartMs.keys()]) {
        const stage = key.split(":")[0] as QueueName;
        if (!preserved.has(stage)) this.taskStartMs.delete(key);
      }
    }
    if (this.stateDb) {
      try {
        this.currentSweepId = this.stateDb.startSweep({
          startedAt: new Date().toISOString(),
          mode: this.mode,
          siteUrl: this.siteUrl,
        });
      } catch {
        this.currentSweepId = 0;
      }
    }
  }

  setPhase(phase: WorkerPhase) {
    this.phase = phase;
    if (phase === "stopped") {
      this.currentTask = null;
      this.activeTasks.clear();
    } else if (phase === "sleeping" && this.activeTasks.size === 0) {
      this.currentTask = null;
    }
    this.notify();
  }

  setQueue(name: QueueName, slugs: string[]) {
    const now = new Date().toISOString();
    this.queues[name] = slugs.map((slug) => ({ slug, status: "pending", updatedAt: now }));
    this.notify();
  }

  upsertQueueItem(name: QueueName, slug: string, status: QueueItemStatus, detail?: string, locale?: string) {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const list = this.queues[name];
    const existing = list.find((item) => item.slug === slug);
    if (existing) {
      existing.status = status;
      if (detail !== undefined) existing.detail = detail;
      existing.updatedAt = now;
    } else {
      list.push({ slug, status, detail, updatedAt: now });
    }

    const stage = locale ? `${name}:${locale}` : name;
    const key = `${stage}:${slug}`;
    if (status === "running" && !this.taskStartMs.has(key)) {
      this.taskStartMs.set(key, { ms: nowMs, iso: now, sweepId: this.currentSweepId });
    }
    if (this.stateDb && status !== "pending") {
      const started = this.taskStartMs.get(key) ?? { ms: nowMs, iso: now, sweepId: this.currentSweepId };
      try {
        this.stateDb.upsertTask({
          sweepId: started.sweepId,
          stage,
          slug,
          status,
          detail: detail ?? existing?.detail ?? "",
          startedAt: started.iso,
          updatedAt: now,
          durationMs: Math.max(0, nowMs - started.ms),
        });
      } catch {
        // SQLite 写入异常不应中断主任务流水线
      }
      if (status === "done" || status === "skipped" || status === "failed") {
        this.taskStartMs.delete(key);
      }
    }
    this.notify();
  }

  setCurrentTask(stage: string, slug: string, detail: string) {
    const startedMs = Date.now();
    const info: CurrentTaskInfo = { stage, slug, detail, startedAt: new Date(startedMs).toISOString() };
    this.activeTasks.set(stage, { info, startedMs });
    this.currentTaskStartedMs = startedMs;
    this.currentTask = info;
    this.notify();
  }

  updateCurrentDetail(detail: string, stage?: string) {
    if (stage) {
      const entry = this.activeTasks.get(stage);
      if (entry) {
        entry.info.detail = detail;
        if (this.currentTask?.stage === stage) {
          this.currentTask = entry.info;
        }
        this.notify();
      }
      return;
    }
    if (this.currentTask) {
      this.currentTask.detail = detail;
      const entry = this.activeTasks.get(this.currentTask.stage);
      if (entry) entry.info.detail = detail;
      this.notify();
    }
  }

  clearCurrentTask(stage?: string) {
    if (stage) {
      this.activeTasks.delete(stage);
      if (this.currentTask?.stage === stage) {
        const remaining = [...this.activeTasks.values()];
        const fallback = remaining[remaining.length - 1];
        if (fallback) {
          this.currentTask = fallback.info;
          this.currentTaskStartedMs = fallback.startedMs;
        } else {
          this.currentTask = null;
        }
      }
      this.notify();
      return;
    }
    if (this.currentTask) {
      this.activeTasks.delete(this.currentTask.stage);
    }
    const remaining = [...this.activeTasks.values()];
    const fallback = remaining[remaining.length - 1];
    if (fallback) {
      this.currentTask = fallback.info;
      this.currentTaskStartedMs = fallback.startedMs;
    } else {
      this.currentTask = null;
    }
    this.notify();
  }

  finishSweep(
    metrics: NonNullable<WorkerStatusSnapshot["lastMetrics"]>,
    consecutiveFailures: number,
    failureReason?: string,
  ) {
    this.lastMetrics = metrics;
    this.consecutiveFailures = consecutiveFailures;
    if (this.activeTasks.size === 0) {
      this.currentTask = null;
    }
    if (this.stateDb && this.currentSweepId > 0) {
      try {
        this.stateDb.finishSweep(this.currentSweepId, {
          finishedAt: new Date().toISOString(),
          durationMs: metrics.durationMs,
          discovered: metrics.discovered,
          packagesSynced: metrics.packagesSynced,
          readmesSynced: metrics.readmesSynced,
          summarized: metrics.summarized,
          llmFailed: metrics.llmFailed,
          status: failureReason || metrics.llmFailed > 0 ? "failed" : "done",
        });
      } catch {
        // 忽略历史落盘异常
      } finally {
        this.currentSweepId = 0;
      }
    }
    this.notify();
  }

  setSleeping(waitMs: number) {
    this.phase = "sleeping";
    if (this.activeTasks.size === 0) {
      this.currentTask = null;
    }
    this.nextSweepAt = new Date(Date.now() + waitMs).toISOString();
    this.notify();
  }

  snapshot(): WorkerStatusSnapshot {
    const now = Date.now();
    let recentSweeps: SweepHistoryRecord[] = [];
    let recentTasks: TaskHistoryRecord[] = [];
    if (this.stateDb) {
      try {
        recentSweeps = this.stateDb.getRecentSweeps(12);
        recentTasks = this.stateDb.getRecentTasks(30);
      } catch {
        // 忽略读取异常
      }
    }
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
      },
      lastMetrics: this.lastMetrics,
      history: {
        dbPath: this.stateDb?.filePath ?? "",
        recentSweeps,
        recentTasks,
      },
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
