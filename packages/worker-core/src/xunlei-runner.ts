import {
  getDefaultXunleiProfileDir,
  openXunleiLoginWindow,
  parseAgyLoginTimeoutMs,
  runXunleiBrowserSweep,
  XunleiAuthRequiredError,
  XunleiChallengeError,
  XUNLEI_FATAL_EXIT_CODE,
} from "./xunlei-browser-sync.ts";
import { recoverXunleiLoginOnSameBrowser } from "./xunlei-auto-login.ts";
import { hasRemoteXunleiCleanup } from "./mirror-cleanup.ts";
import type { XunleiBrowserAdapter, XunleiBrowserMode } from "./xunlei-cdp.ts";
import type { LogEntry, LogLevel } from "./logger.ts";
import { WorkerStateDb } from "./state-db.ts";

export type XunleiPhase = "idle" | "running" | "sleeping" | "stopping" | "stopped" | "failed";
export type XunleiAuthState = "idle" | "checking" | "logged_in" | "recovering" | "challenge" | "error";

export interface XunleiQueueItem {
  slug: string;
  status: "pending" | "running" | "done" | "skipped" | "failed";
  detail?: string;
  xunleiUrl?: string;
  updatedAt: string;
}

export interface XunleiRuntimeState {
  running: boolean;
  stopping: boolean;
  loggingIn: boolean;
  browserMode: XunleiBrowserMode;
  phase: XunleiPhase;
  authState: XunleiAuthState;
  authDetail: string;
  profileDir: string;
  cdpPort: number;
  sweepCount: number;
  totalCompleted: number;
  lastCompleted: number;
  lastError: string | null;
  lastExitCode: number | null;
  nextSweepAt: string | null;
  currentSlug: string | null;
  currentDetail: string;
  currentStartedAt: string | null;
  queue: XunleiQueueItem[];
  recentLogs: LogEntry[];
}

export interface XunleiStartOptions {
  once?: boolean;
  slugs?: string[];
  intervalMs?: number;
  publish?: boolean;
  siteUrl?: string;
  workerToken?: string;
  profileDir?: string;
  stateDbPath?: string;
  stateDb?: WorkerStateDb | null;
  browserAdapter?: XunleiBrowserAdapter;
  onChallenge?: (reason: string) => void;
}

const MAX_XUNLEI_LOGS = 180;
const MAX_CONSECUTIVE_SWEEP_ERRORS = 3;
const TRANSIENT_SWEEP_RETRY_DELAY_MS = 5 * 60_000;

function isFatalXunleiAuthError(error: unknown): boolean {
  if (error instanceof XunleiAuthRequiredError || error instanceof XunleiChallengeError) {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return /(?:账号风控|密码错误|账号或密码错误|缺少迅雷登录凭据|仍无法维持登录态|未能完成迅雷登录|安全验证|人机验证)/.test(
    msg,
  );
}

function resolveCdpPort(): number {
  const raw = Number(process.env.XUNLEI_CDP_PORT ?? 9229);
  return Number.isFinite(raw) && raw > 0 && raw <= 65535 ? raw : 9229;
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

/**
 * 独立的迅雷网盘同步控制器：
 * - 在 Electron 主进程内与主 Worker 并行但完全隔离运行
 * - 迅雷登录过期/验证码/分享失败时自动独立停止，绝不影响主 Worker 的 123云盘 / 百度网盘 / AI 总结
 * - 支持将每条迅雷同步任务写入共享的 SQLite `worker_tasks`（stage = "xunlei"）以便看板统一展示历史
 */
export class XunleiSyncController {
  private browserAdapter: XunleiBrowserAdapter | null = null;
  private controller: AbortController | null = null;
  private activePromise: Promise<number> | null = null;
  private loginAbortController: AbortController | null = null;
  private loginPromise: Promise<void> | null = null;
  private phase: XunleiPhase = "stopped";
  private authState: XunleiAuthState = "idle";
  private authDetail = "";
  private profileDir = getDefaultXunleiProfileDir();
  private sweepCount = 0;
  private totalCompleted = 0;
  private lastCompleted = 0;
  private lastError: string | null = null;
  private lastExitCode: number | null = null;
  private nextSweepAt: string | null = null;
  private currentSlug: string | null = null;
  private currentDetail = "";
  private currentStartedAt: string | null = null;
  private queue: XunleiQueueItem[] = [];
  private recentLogs: LogEntry[] = [];
  private taskStartMs = new Map<string, { ms: number; iso: string }>();
  private readonly listeners = new Set<(state: XunleiRuntimeState) => void>();

  constructor(options?: { browserAdapter?: XunleiBrowserAdapter }) {
    if (options?.browserAdapter) {
      this.browserAdapter = options.browserAdapter;
      this.profileDir = options.browserAdapter.sessionLocation;
    }
  }

  setBrowserAdapter(adapter: XunleiBrowserAdapter | null) {
    this.browserAdapter = adapter;
    if (adapter) {
      this.profileDir = adapter.sessionLocation;
    }
    this.emit();
  }

  getState(): XunleiRuntimeState {
    const browserMode: XunleiBrowserMode = this.browserAdapter?.mode ?? "chrome-cdp";
    return {
      running: this.activePromise !== null,
      stopping: Boolean(this.controller?.signal.aborted && this.activePromise !== null),
      loggingIn: this.loginPromise !== null,
      browserMode,
      phase: this.phase,
      authState: this.authState,
      authDetail: this.authDetail,
      profileDir: this.browserAdapter?.sessionLocation ?? this.profileDir,
      cdpPort: browserMode === "electron-embedded" ? 0 : resolveCdpPort(),
      sweepCount: this.sweepCount,
      totalCompleted: this.totalCompleted,
      lastCompleted: this.lastCompleted,
      lastError: this.lastError,
      lastExitCode: this.lastExitCode,
      nextSweepAt: this.nextSweepAt,
      currentSlug: this.currentSlug,
      currentDetail: this.currentDetail,
      currentStartedAt: this.currentStartedAt,
      queue: this.queue.map((item) => ({ ...item })),
      recentLogs: [...this.recentLogs],
    };
  }

  subscribe(listener: (state: XunleiRuntimeState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    const snapshot = this.getState();
    for (const fn of this.listeners) {
      try {
        fn(snapshot);
      } catch {
        // ignore
      }
    }
  }

  private pushLog(level: LogLevel, message: string) {
    const secret = process.env.XUNLEI_LOGIN_PASSWORD?.trim();
    const safeMsg = secret ? message.replaceAll(secret, "***") : message;
    this.recentLogs.push({
      ts: new Date().toISOString(),
      level,
      stage: "xunlei",
      message: safeMsg,
    });
    if (this.recentLogs.length > MAX_XUNLEI_LOGS) {
      this.recentLogs.splice(0, this.recentLogs.length - MAX_XUNLEI_LOGS);
    }
    this.emit();
  }

  clearLogs() {
    this.recentLogs = [];
    this.emit();
  }

  async openLoginWindow(): Promise<{ alreadyRunning: boolean; cdpHttpBase: string }> {
    if (this.browserAdapter) {
      const result = await this.browserAdapter.showWindow();
      this.pushLog("info", `已打开/置顶内置迅雷窗口 (${result.label})`);
      return { alreadyRunning: result.alreadyRunning, cdpHttpBase: result.label };
    }
    this.profileDir = getDefaultXunleiProfileDir();
    return openXunleiLoginWindow(this.profileDir, (level, msg) => this.pushLog(level, msg));
  }

  /** 手动触发同浏览器 CDP 自动登录（桌面端直接操作内置持久化窗口；CLI 模式操作持久化 Chrome；遇验证码置顶窗口提示人工处理） */
  async triggerAutoLogin(onChallenge?: (reason: string) => void): Promise<void> {
    const isEmbedded = this.browserAdapter?.mode === "electron-embedded";
    const windowName = isEmbedded ? "内置迅雷窗口" : "Chrome 窗口";
    if (this.loginPromise) {
      throw new Error(`迅雷自动登录正在进行中，请稍候或在${windowName}中完成验证`);
    }
    if (this.activePromise) {
      throw new Error(`迅雷同步正在运行，请先停止同步，或直接打开${windowName}查看处理`);
    }

    const loginCtrl = new AbortController();
    this.loginAbortController = loginCtrl;
    this.authState = "recovering";
    this.authDetail = isEmbedded
      ? "正在连接内置迅雷窗口执行自动登录..."
      : "正在连接持久化 Chrome 执行自动登录...";
    this.emit();

    const task = (async () => {
      try {
        const timeoutMs = parseAgyLoginTimeoutMs();
        if (this.browserAdapter) {
          await recoverXunleiLoginOnSameBrowser({
            browserAdapter: this.browserAdapter,
            timeoutMs,
            isStopping: () => loginCtrl.signal.aborted,
            onLog: (level, msg) => this.pushLog(level, msg),
            onChallenge: (reason) => {
              this.authState = "challenge";
              this.authDetail = reason;
              this.emit();
              onChallenge?.(reason);
            },
          });
          this.authState = "logged_in";
          this.authDetail = "已登录（Electron 内置迅雷窗口）";
          this.emit();
          return;
        }

        const { cdpHttpBase } = await this.openLoginWindow();
        // 给刚拉起的 Chrome 留一点初始化 CDP 端口的时间
        for (let i = 0; i < 15; i++) {
          if (loginCtrl.signal.aborted) {
            throw new Error("已取消迅雷自动登录");
          }
          try {
            const probe = await fetch(`${cdpHttpBase}/json/list`, { signal: AbortSignal.timeout(1_000) });
            if (probe.ok) break;
          } catch {
            await abortableSleep(400, loginCtrl.signal);
          }
        }
        if (loginCtrl.signal.aborted) {
          throw new Error("已取消迅雷自动登录");
        }

        await recoverXunleiLoginOnSameBrowser({
          cdpHttpBase,
          timeoutMs,
          isStopping: () => loginCtrl.signal.aborted,
          onLog: (level, msg) => this.pushLog(level, msg),
          onChallenge: (reason) => {
            this.authState = "challenge";
            this.authDetail = reason;
            this.emit();
            onChallenge?.(reason);
          },
        });
        this.authState = "logged_in";
        this.authDetail = `已登录 (${cdpHttpBase})`;
        this.emit();
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.authState = loginCtrl.signal.aborted ? "idle" : "error";
        this.authDetail = loginCtrl.signal.aborted ? "已取消自动登录" : msg;
        this.pushLog(loginCtrl.signal.aborted ? "warn" : "error", `手动触发迅雷自动登录结束：${msg}`);
        throw error;
      } finally {
        if (this.loginAbortController === loginCtrl) {
          this.loginAbortController = null;
          this.loginPromise = null;
        }
        this.emit();
      }
    })();

    this.loginPromise = task;
    this.emit();
    return task;
  }

  async cancelAutoLogin(): Promise<void> {
    const active = this.loginPromise;
    if (!active) return;
    if (this.loginAbortController && !this.loginAbortController.signal.aborted) {
      this.pushLog("info", "正在取消进行中的迅雷自动登录...");
      this.loginAbortController.abort();
      this.emit();
    }
    await active.catch(() => {});
  }

  private persistTaskToSqlite(
    db: WorkerStateDb | null,
    dbSweepId: number,
    slug: string,
    status: "running" | "done" | "skipped" | "failed",
    detail: string,
    startedIso: string,
    updatedIso: string,
    durationMs: number,
  ) {
    if (!db) return;
    try {
      db.upsertTask({
        sweepId: dbSweepId,
        stage: "xunlei",
        slug,
        status,
        detail,
        startedAt: startedIso,
        updatedAt: updatedIso,
        durationMs,
      });
    } catch {
      // 忽略 SQLite 历史落盘异常，不影响主流程
    }
  }

  async start(opts: XunleiStartOptions = {}): Promise<void> {
    if (this.activePromise) return;

    const site = (opts.siteUrl ?? process.env.SITE_URL ?? "").trim();
    const token = (opts.workerToken ?? process.env.WORKER_TOKEN ?? "").trim();
    const publish = opts.publish ?? true;
    const intervalMs = Math.max(60_000, opts.intervalMs ?? 30 * 60_000);
    const targetSlugs = (opts.slugs ?? []).map((s) => s.trim()).filter(Boolean);
    const once = opts.once ?? targetSlugs.length > 0;
    this.profileDir = opts.profileDir?.trim() || getDefaultXunleiProfileDir();

    if (!site) {
      this.phase = "failed";
      this.lastError = "缺少 SITE_URL，无法拉取待同步软件列表";
      this.lastExitCode = XUNLEI_FATAL_EXIT_CODE;
      this.pushLog("error", this.lastError);
      return;
    }
    if (publish && !token) {
      this.phase = "failed";
      this.lastError = "启用自动发布时缺少 WORKER_TOKEN";
      this.lastExitCode = XUNLEI_FATAL_EXIT_CODE;
      this.pushLog("error", this.lastError);
      return;
    }

    const ctrl = new AbortController();
    this.controller = ctrl;
    this.lastError = null;
    this.lastExitCode = null;
    this.nextSweepAt = null;
    this.phase = "running";
    this.pushLog(
      "info",
      targetSlugs.length > 0
        ? `启动迅雷指定软件同步：${targetSlugs.join(", ")}`
        : `启动迅雷网盘同步任务（${once ? "单次全量检查" : `常驻模式，间隔 ${Math.round(intervalMs / 60_000)} 分钟`}）`,
    );

    const runPromise = (async (): Promise<number> => {
      let ownedDb: WorkerStateDb | null = null;
      let sweepDb: WorkerStateDb | null = opts.stateDb ?? null;
      if (!sweepDb && opts.stateDbPath) {
        try {
          ownedDb = await WorkerStateDb.open(opts.stateDbPath);
          sweepDb = ownedDb;
        } catch {
          sweepDb = null;
        }
      }

      let currentDbSweepId = 0;
      let consecutiveSweepErrors = 0;
      try {
        do {
          if (ctrl.signal.aborted) break;
          const sweepStartedMs = Date.now();
          this.sweepCount++;
          this.phase = "running";
          this.nextSweepAt = null;
          this.currentSlug = null;
          this.currentDetail = targetSlugs.length > 0 ? `准备同步 ${targetSlugs.join(", ")}` : "正在拉取待同步列表...";
          this.currentStartedAt = null;
          this.queue = [];
          this.taskStartMs.clear();
          if (sweepDb) {
            try {
              currentDbSweepId = sweepDb.startSweep({
                startedAt: new Date(sweepStartedMs).toISOString(),
                mode: "xunlei",
                siteUrl: site,
              });
            } catch {
              currentDbSweepId = 0;
            }
          }
          this.emit();

          const args = [
            ...(targetSlugs.length > 0 ? targetSlugs : ["--all"]),
            ...(publish ? ["--publish"] : []),
            ...(!once ? ["--daemon"] : []),
          ];

          let completed = 0;
          try {
            const sweepResult = await runXunleiBrowserSweep(
              args,
              {
                login: false,
                publish,
                keepFiles: false,
                daemon: !once,
                all: targetSlugs.length === 0,
                intervalMs,
              },
              site,
              token,
              this.profileDir,
              () => ctrl.signal.aborted,
              () => {
                this.totalCompleted++;
                this.emit();
              },
              {
                useInProcessAutoLogin: true,
                browserAdapter: opts.browserAdapter ?? this.browserAdapter ?? undefined,
                onLog: (level, msg) => this.pushLog(level, msg),
                onTargets: (slugs) => {
                  const now = new Date().toISOString();
                  this.queue = slugs.map((slug) => ({ slug, status: "pending", updatedAt: now }));
                  this.emit();
                },
                onItemStatus: (slug, status, detail, xunleiUrl) => {
                  const nowMs = Date.now();
                  const now = new Date(nowMs).toISOString();
                  const existing = this.queue.find((item) => item.slug === slug);
                  if (existing) {
                    existing.status = status;
                    if (detail !== undefined) existing.detail = detail;
                    if (xunleiUrl !== undefined) existing.xunleiUrl = xunleiUrl;
                    existing.updatedAt = now;
                  } else {
                    this.queue.push({ slug, status, detail, xunleiUrl, updatedAt: now });
                  }
                  if (status === "running") {
                    if (!this.taskStartMs.has(slug)) {
                      this.taskStartMs.set(slug, { ms: nowMs, iso: now });
                    }
                    this.currentSlug = slug;
                    this.currentDetail = detail ?? "";
                    this.currentStartedAt = this.taskStartMs.get(slug)!.iso;
                  } else if (this.currentSlug === slug) {
                    this.currentSlug = null;
                    this.currentDetail = "";
                    this.currentStartedAt = null;
                  }
                  if (status !== "pending") {
                    const started = this.taskStartMs.get(slug) ?? { ms: nowMs, iso: now };
                    const summaryDetail = xunleiUrl ? `${detail ?? "已分享"} · ${xunleiUrl}` : (detail ?? "");
                    this.persistTaskToSqlite(
                      sweepDb,
                      currentDbSweepId,
                      slug,
                      status,
                      summaryDetail,
                      started.iso,
                      now,
                      Math.max(0, nowMs - started.ms),
                    );
                  }
                  this.emit();
                },
                onAuthState: (state, detail) => {
                  this.authState = state;
                  this.authDetail = detail ?? "";
                  this.emit();
                },
                onChallenge: (reason) => {
                  opts.onChallenge?.(reason);
                },
              },
            );
            completed = sweepResult.completed;
            consecutiveSweepErrors = 0;
            this.lastError = null;
          } catch (sweepError) {
            if (ctrl.signal.aborted) break;
            if (sweepDb && currentDbSweepId > 0) {
              try {
                sweepDb.finishSweep(currentDbSweepId, {
                  finishedAt: new Date().toISOString(),
                  durationMs: Date.now() - sweepStartedMs,
                  discovered: 0,
                  packagesSynced: 0,
                  readmesSynced: 0,
                  summarized: 0,
                  baiduSynced: 0,
                  pan123Synced: 0,
                  llmFailed: 0,
                  status: "failed",
                });
              } catch {
                // ignore
              } finally {
                currentDbSweepId = 0;
              }
            }

            // 常驻模式下：非登录/风控类的瞬时异常自动退避重试，避免偶发网络/页面异常永久停机
            if (!once && !isFatalXunleiAuthError(sweepError)) {
              consecutiveSweepErrors++;
              const msg = sweepError instanceof Error ? sweepError.message : String(sweepError);
              if (consecutiveSweepErrors < MAX_CONSECUTIVE_SWEEP_ERRORS) {
                const retryDelayMs = Math.min(intervalMs, TRANSIENT_SWEEP_RETRY_DELAY_MS * consecutiveSweepErrors);
                this.phase = "sleeping";
                this.lastError = msg;
                this.currentSlug = null;
                this.currentDetail = "";
                this.currentStartedAt = null;
                this.nextSweepAt = new Date(Date.now() + retryDelayMs).toISOString();
                this.pushLog(
                  "warn",
                  `本轮迅雷同步异常（${consecutiveSweepErrors}/${MAX_CONSECUTIVE_SWEEP_ERRORS}），将在 ${Math.round(retryDelayMs / 60_000)} 分钟后自动重试：${msg}`,
                );
                await abortableSleep(retryDelayMs, ctrl.signal);
                continue;
              }
            }
            throw sweepError;
          }

          if (sweepDb && currentDbSweepId > 0) {
            try {
              sweepDb.finishSweep(currentDbSweepId, {
                finishedAt: new Date().toISOString(),
                durationMs: Date.now() - sweepStartedMs,
                discovered: 0,
                packagesSynced: 0,
                readmesSynced: 0,
                summarized: 0,
                baiduSynced: 0,
                pan123Synced: 0,
                llmFailed: 0,
                status: ctrl.signal.aborted ? "stopped" : "done",
              });
            } catch {
              // ignore
            } finally {
              currentDbSweepId = 0;
            }
          }

          this.lastCompleted = completed;
          this.currentSlug = null;
          this.currentDetail = "";
          this.currentStartedAt = null;

          if (once || ctrl.signal.aborted) break;
          this.phase = "sleeping";
          this.nextSweepAt = new Date(Date.now() + intervalMs).toISOString();
          this.pushLog(
            "info",
            `本轮迅雷同步完成 ${completed} 款（累计 ${this.totalCompleted} 款），${Math.round(intervalMs / 60_000)} 分钟后进行下一轮检查`,
          );
          const nextCheck = Date.now() + intervalMs;
          while (!ctrl.signal.aborted && Date.now() < nextCheck) {
            const remaining = nextCheck - Date.now();
            await abortableSleep(publish && !targetSlugs.length ? Math.min(remaining, 60_000) : remaining, ctrl.signal);
            if (publish && !targetSlugs.length && !ctrl.signal.aborted &&
                await hasRemoteXunleiCleanup({ siteUrl: site, workerToken: token }).catch(() => false)) break;
          }
        } while (!ctrl.signal.aborted);

        this.phase = "stopped";
        this.nextSweepAt = null;
        this.currentSlug = null;
        this.currentDetail = "";
        this.currentStartedAt = null;
        this.lastExitCode = 0;
        return 0;
      } catch (error) {
        if (sweepDb && currentDbSweepId > 0) {
          try {
            sweepDb.finishSweep(currentDbSweepId, {
              finishedAt: new Date().toISOString(),
              durationMs: 0,
              discovered: 0,
              packagesSynced: 0,
              readmesSynced: 0,
              summarized: 0,
              baiduSynced: 0,
              pan123Synced: 0,
              llmFailed: 0,
              status: "failed",
            });
          } catch {
            // ignore
          } finally {
            currentDbSweepId = 0;
          }
        }
        const msg = error instanceof Error ? error.message : String(error);
        this.phase = "failed";
        this.lastError = msg;
        this.lastExitCode = XUNLEI_FATAL_EXIT_CODE;
        this.currentSlug = null;
        this.currentDetail = "";
        this.currentStartedAt = null;
        this.nextSweepAt = null;
        this.pushLog(
          "error",
          `迅雷同步已独立停止（不影响主 Worker 的 123云盘 / 百度网盘 / AI 总结）：${msg}`,
        );
        return XUNLEI_FATAL_EXIT_CODE;
      } finally {
        if (sweepDb && currentDbSweepId > 0) {
          try {
            sweepDb.markSweepStopped(currentDbSweepId, new Date().toISOString());
          } catch {
            // ignore
          }
          currentDbSweepId = 0;
        }
        ownedDb?.close();
        if (this.controller === ctrl) {
          this.controller = null;
          this.activePromise = null;
        }
        this.emit();
      }
    })();

    this.activePromise = runPromise;
    this.emit();
  }

  async stop(): Promise<void> {
    await this.cancelAutoLogin();
    const active = this.activePromise;
    if (!active) return;
    if (this.controller && !this.controller.signal.aborted) {
      this.phase = "stopping";
      this.pushLog("info", "收到停止指令，正在安全中止迅雷同步任务...");
      this.controller.abort();
      this.emit();
    }
    await active;
  }

  dispose() {
    this.listeners.clear();
  }
}
