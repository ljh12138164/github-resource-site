import fs from "node:fs";
import path from "node:path";

const MAX_STORED_SWEEPS = 200;
const MAX_STORED_TASKS = 2000;
const MAX_DETAIL_CHARS = 300;

export interface SweepHistoryRecord {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  mode: string;
  siteUrl: string;
  discovered: number;
  packagesSynced: number;
  readmesSynced: number;
  summarized: number;
  llmFailed: number;
  status: string;
}

export interface TaskHistoryRecord {
  id: number;
  sweepId: number;
  stage: string;
  slug: string;
  status: string;
  detail: string;
  startedAt: string;
  updatedAt: string;
  durationMs: number;
}

interface SqliteStatement {
  run: (...params: Array<string | number | null>) => unknown;
  get: (...params: Array<string | number | null>) => Record<string, unknown> | undefined;
  all: (...params: Array<string | number | null>) => Array<Record<string, unknown>>;
}

interface SqliteConnection {
  exec: (sql: string) => unknown;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
}

/** 仅用于 `ai-worker` 任务状态与执行历史持久化的单文件 SQLite 存储（零外部依赖，兼容 Bun 与 Node 24+） */
export class WorkerStateDb {
  readonly filePath: string;
  private readonly conn: SqliteConnection;
  private closed = false;

  private constructor(filePath: string, conn: SqliteConnection) {
    this.filePath = filePath;
    this.conn = conn;
  }

  static async open(filePath: string): Promise<WorkerStateDb> {
    const resolved = path.resolve(filePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });

    const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
    const specifier = isBun ? "bun:sqlite" : "node:sqlite";
    const mod = (await import(/* @vite-ignore */ specifier)) as {
      Database?: new (p: string) => SqliteConnection;
      DatabaseSync?: new (p: string) => SqliteConnection;
    };
    const Ctor = isBun ? mod.Database : mod.DatabaseSync;
    if (!Ctor) {
      throw new Error(`当前运行时不支持内置 SQLite 模块 (${specifier})`);
    }

    const conn = new Ctor(resolved);
    // 使用 DELETE 日志模式，保证落盘始终是单文件（无 -wal/-shm 伴生文件），方便直接提交并推送到 GitHub
    conn.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 3000;

      CREATE TABLE IF NOT EXISTS worker_sweeps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        mode TEXT NOT NULL,
        site_url TEXT NOT NULL DEFAULT '',
        discovered INTEGER NOT NULL DEFAULT 0,
        packages_synced INTEGER NOT NULL DEFAULT 0,
        readmes_synced INTEGER NOT NULL DEFAULT 0,
        summarized INTEGER NOT NULL DEFAULT 0,
        baidu_synced INTEGER NOT NULL DEFAULT 0,
        pan123_synced INTEGER NOT NULL DEFAULT 0,
        llm_failed INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'running'
      );

      CREATE TABLE IF NOT EXISTS worker_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sweep_id INTEGER NOT NULL DEFAULT 0,
        stage TEXT NOT NULL,
        slug TEXT NOT NULL,
        status TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        UNIQUE(sweep_id, stage, slug)
      );

      CREATE INDEX IF NOT EXISTS idx_worker_tasks_sweep_id ON worker_tasks(sweep_id DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_worker_tasks_slug ON worker_tasks(slug, id DESC);
    `);

    return new WorkerStateDb(resolved, conn);
  }

  /** Only the single-instance desktop app owns its default database. */
  recoverInterruptedSweeps(): void {
    this.conn.exec(`
      BEGIN IMMEDIATE;
      UPDATE worker_tasks SET status = 'skipped', detail = 'Worker 已退出，任务中断'
        WHERE status = 'running';
      UPDATE worker_sweeps SET status = 'stopped',
        finished_at = COALESCE((SELECT MAX(updated_at) FROM worker_tasks WHERE sweep_id = worker_sweeps.id), started_at)
        WHERE status = 'running';
      COMMIT;
    `);
  }

  startSweep(opts: { startedAt: string; mode: string; siteUrl: string }): number {
    if (this.closed) return 0;
    const row = this.conn
      .prepare(
        `INSERT INTO worker_sweeps (started_at, mode, site_url, status)
         VALUES (?, ?, ?, 'running')
         RETURNING id`,
      )
      .get(opts.startedAt, opts.mode, sanitizeOrigin(opts.siteUrl));
    return Number(row?.id ?? 0);
  }

  finishSweep(
    sweepId: number,
    opts: {
      finishedAt: string;
      durationMs: number;
      discovered: number;
      packagesSynced: number;
      readmesSynced: number;
      summarized: number;
      llmFailed: number;
      status: "done" | "failed" | "stopped";
    },
  ): void {
    if (this.closed || sweepId <= 0) return;
    this.conn
      .prepare(
        `UPDATE worker_sweeps
         SET finished_at = ?,
             duration_ms = ?,
             discovered = ?,
             packages_synced = ?,
             readmes_synced = ?,
             summarized = ?,
             llm_failed = ?,
             status = ?
         WHERE id = ?`,
      )
      .run(
        opts.finishedAt,
        Math.max(0, Math.round(opts.durationMs)),
        opts.discovered,
        opts.packagesSynced,
        opts.readmesSynced,
        opts.summarized,
        opts.llmFailed,
        opts.status,
        sweepId,
      );
    this.prune();
  }

  markSweepStopped(sweepId: number, finishedAt: string): void {
    if (this.closed) return;
    this.conn
      .prepare(
        `UPDATE worker_tasks
         SET status = 'skipped',
             detail = 'Worker 已退出，任务中断',
             updated_at = ?
         WHERE status = 'running' AND (sweep_id = ? OR sweep_id = 0)`,
      )
      .run(finishedAt, sweepId);
    if (sweepId <= 0) return;
    this.conn
      .prepare(
        `UPDATE worker_sweeps
         SET finished_at = COALESCE(finished_at, ?),
             status = CASE WHEN status = 'running' THEN 'stopped' ELSE status END
         WHERE id = ?`,
      )
      .run(finishedAt, sweepId);
  }

  upsertTask(opts: {
    sweepId: number;
    stage: string;
    slug: string;
    status: string;
    detail: string;
    startedAt: string;
    updatedAt: string;
    durationMs: number;
  }): void {
    if (this.closed) return;
    const safeDetail = opts.detail.slice(0, MAX_DETAIL_CHARS);
    this.conn
      .prepare(
        `INSERT INTO worker_tasks (sweep_id, stage, slug, status, detail, started_at, updated_at, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(sweep_id, stage, slug) DO UPDATE SET
           status = excluded.status,
           detail = excluded.detail,
           updated_at = excluded.updated_at,
           duration_ms = excluded.duration_ms`,
      )
      .run(
        opts.sweepId,
        opts.stage,
        opts.slug,
        opts.status,
        safeDetail,
        opts.startedAt,
        opts.updatedAt,
        Math.max(0, Math.round(opts.durationMs)),
      );
  }

  getRecentSweeps(limit = 20): SweepHistoryRecord[] {
    if (this.closed) return [];
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.conn
      .prepare(
        `SELECT id, started_at, finished_at, duration_ms, mode, site_url,
                discovered, packages_synced, readmes_synced, summarized,
                llm_failed, status
         FROM worker_sweeps
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(safeLimit);

    return rows.map((r) => ({
      id: Number(r.id),
      startedAt: String(r.started_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
      durationMs: Number(r.duration_ms ?? 0),
      mode: String(r.mode ?? ""),
      siteUrl: String(r.site_url ?? ""),
      discovered: Number(r.discovered ?? 0),
      packagesSynced: Number(r.packages_synced ?? 0),
      readmesSynced: Number(r.readmes_synced ?? 0),
      summarized: Number(r.summarized ?? 0),
      llmFailed: Number(r.llm_failed ?? 0),
      status: String(r.status ?? ""),
    }));
  }

  getRecentTasks(limit = 40): TaskHistoryRecord[] {
    if (this.closed) return [];
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.conn
      .prepare(
        `SELECT id, sweep_id, stage, slug, status, detail, started_at, updated_at, duration_ms
         FROM worker_tasks
         WHERE stage NOT IN ('baidu', 'xunlei', 'pan123')
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(safeLimit);

    return rows.map((r) => ({
      id: Number(r.id),
      sweepId: Number(r.sweep_id ?? 0),
      stage: String(r.stage ?? ""),
      slug: String(r.slug ?? ""),
      status: String(r.status ?? ""),
      detail: String(r.detail ?? ""),
      startedAt: String(r.started_at ?? ""),
      updatedAt: String(r.updated_at ?? ""),
      durationMs: Number(r.duration_ms ?? 0),
    }));
  }

  private prune(): void {
    // 定期裁剪历史行数，确保提交到 GitHub 的 SQLite 文件长期保持在数百 KB 内
    this.conn.exec(`
      DELETE FROM worker_sweeps
      WHERE id NOT IN (SELECT id FROM worker_sweeps ORDER BY id DESC LIMIT ${MAX_STORED_SWEEPS});
      DELETE FROM worker_tasks
      WHERE id NOT IN (SELECT id FROM worker_tasks ORDER BY id DESC LIMIT ${MAX_STORED_TASKS});
    `);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.conn.close();
  }
}

function sanitizeOrigin(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.slice(0, 120);
  }
}
