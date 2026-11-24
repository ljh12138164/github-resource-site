import { useMemo, useState } from 'react';
import {
  AppWindow,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  Terminal,
  Zap,
} from 'lucide-react';
import type { DesktopStateSnapshot } from '../../shared/ipc.ts';
import { QueueCard, XunleiQueueCard } from '../components/QueueCards.tsx';
import { QUEUE_META, XUNLEI_AUTH_META } from '../constants.ts';
import { formatCountdown, formatElapsedFromIso } from '../format.ts';
import type { LogSourceFilter, MergedLogEntry, RunActionFn } from '../types.ts';

interface OverviewPageProps {
  state: DesktopStateSnapshot;
  allMergedLogs: MergedLogEntry[];
  busyAction: string | null;
  xunleiSlugInput: string;
  onChangeXunleiSlug: (val: string) => void;
  onRunSingleXunleiSlug: () => Promise<void>;
  onTriggerXunleiAutoLogin: () => void;
  onCancelXunleiAutoLogin: () => void;
  onExpandLogs: () => void;
  runAction: RunActionFn;
}

export function OverviewPage({
  state,
  allMergedLogs,
  busyAction,
  xunleiSlugInput,
  onChangeXunleiSlug,
  onRunSingleXunleiSlug,
  onTriggerXunleiAutoLogin,
  onCancelXunleiAutoLogin,
  onExpandLogs,
  runAction,
}: OverviewPageProps) {
  const [overviewLogFilter, setOverviewLogFilter] =
    useState<LogSourceFilter>('all');

  const overviewLogs = useMemo(() => {
    return allMergedLogs
      .filter((entry) =>
        overviewLogFilter === 'all' ? true : entry.source === overviewLogFilter,
      )
      .slice(-45)
      .reverse();
  }, [allMergedLogs, overviewLogFilter]);

  const workerSnap = state.worker.snapshot;
  const xunleiAuth = XUNLEI_AUTH_META[state.xunlei.authState];
  const workerCountdown = formatCountdown(workerSnap.nextSweepAt);
  const xunleiCountdown = formatCountdown(state.xunlei.nextSweepAt);
  const xunleiElapsed = formatElapsedFromIso(state.xunlei.currentStartedAt);

  return (
    <div className="space-y-4">
      {/* Dual Engine Live Spotlights */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* Main Worker Spotlight */}
        <section className="rounded-xl border border-sky-500/35 bg-[#131922] p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-200">
              <Loader2
                className={`h-3.5 w-3.5 text-sky-400 ${workerSnap.currentTask ? 'animate-spin' : ''}`}
              />
              主 Worker 实时流水线（发现 / 包 / AI / 百度 / 123盘）
            </span>
            <div className="font-mono-code flex items-center gap-2.5 text-[11px] text-slate-400">
              <span>第 {workerSnap.sweepCount} 轮</span>
              {workerCountdown && (
                <span className="text-emerald-400">{workerCountdown} 后</span>
              )}
            </div>
          </div>

          {workerSnap.currentTask ? (
            <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[#1d2532] bg-[#0e131b] px-3 py-2.5 text-xs">
              <span className="rounded-full border border-sky-500/45 bg-sky-500/10 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
                {workerSnap.currentTask.stage}
              </span>
              <strong className="font-mono-code text-sm text-white">
                {workerSnap.currentTask.slug}
              </strong>
              <span className="truncate text-slate-300">
                {workerSnap.currentTask.detail}
              </span>
              <span className="font-mono-code ml-auto text-sky-400">
                {(workerSnap.currentTask.elapsedMs / 1000).toFixed(1)}s
              </span>
            </div>
          ) : (
            <div className="rounded-lg border border-[#1d2532] bg-[#0e131b] px-3 py-2.5 text-xs text-slate-400">
              {workerSnap.phase === 'sleeping'
                ? `本轮任务已完成，正在休眠等待下一轮（${workerCountdown ?? '0s'} 后继续）`
                : state.worker.running
                  ? '当前暂无执行中的子任务'
                  : '主 Worker 当前已停止'}
            </div>
          )}

          <div className="font-mono-code mt-3 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-slate-400">
            <span>PID {workerSnap.pid}</span>
            {workerSnap.lastMetrics ? (
              <>
                <span>发现 {workerSnap.lastMetrics.discovered}</span>
                <span>包 {workerSnap.lastMetrics.packagesSynced}</span>
                <span>AI {workerSnap.lastMetrics.summarized}</span>
                <span>百度 {workerSnap.lastMetrics.baiduSynced}</span>
                <span>123盘 {workerSnap.lastMetrics.pan123Synced}</span>
                <span>
                  耗时 {Math.round(workerSnap.lastMetrics.durationMs / 1000)}s
                </span>
              </>
            ) : (
              <span>尚无已完成巡检统计</span>
            )}
            {workerSnap.consecutiveFailures > 0 && (
              <span className="text-rose-400">
                连续异常 {workerSnap.consecutiveFailures}
              </span>
            )}
          </div>
        </section>

        {/* Xunlei Spotlight & Quick Actions */}
        <section className="rounded-xl border border-cyan-500/35 bg-[#131922] p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-cyan-200">
              <Zap
                className={`h-3.5 w-3.5 text-cyan-400 ${state.xunlei.currentSlug ? 'animate-pulse' : ''}`}
              />
              迅雷网盘自动上传 / 分享 / 登录（内置单窗口 · 独立隔离）
            </span>
            <div className="font-mono-code flex items-center gap-2.5 text-[11px]">
              <span className={xunleiAuth.cls}>登录态：{xunleiAuth.label}</span>
              <span className="text-slate-400">
                累计 {state.xunlei.totalCompleted} 款
              </span>
            </div>
          </div>

          {state.xunlei.currentSlug ? (
            <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-cyan-500/40 bg-cyan-500/8 px-3 py-2.5 text-xs">
              <span className="rounded-full border border-cyan-500/45 bg-cyan-500/15 px-2 py-0.5 text-[11px] font-semibold text-cyan-200">
                xunlei
              </span>
              <strong className="font-mono-code text-sm text-white">
                {state.xunlei.currentSlug}
              </strong>
              <span className="truncate text-cyan-100">
                {state.xunlei.currentDetail}
              </span>
              {xunleiElapsed && (
                <span className="font-mono-code ml-auto text-cyan-300">
                  {xunleiElapsed}
                </span>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-[#1d2532] bg-[#0e131b] px-3 py-2.5 text-xs text-slate-400">
              {state.xunlei.phase === 'sleeping'
                ? `本轮完成 ${state.xunlei.lastCompleted} 款，${xunleiCountdown ?? '0s'} 后检查新增待同步软件`
                : state.xunlei.lastError
                  ? `已独立停止（主 Worker 不受影响）：${state.xunlei.lastError}`
                  : state.xunlei.running
                    ? state.xunlei.currentDetail || '正在准备迅雷同步...'
                    : '迅雷同步当前已停止'}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {!state.xunlei.running && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'xunlei-once',
                    () => window.openpickDesktop.runXunleiOnce(),
                    '已触发迅雷单次全量同步',
                  )
                }
                className="inline-flex items-center gap-1 rounded-md border border-[#2a3649] bg-[#17202c] px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-400/60"
              >
                <RefreshCw className="h-3 w-3" />
                单次同步
              </button>
            )}
            {state.xunlei.loggingIn ? (
              <button
                type="button"
                onClick={onCancelXunleiAutoLogin}
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/15 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/25"
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                取消自动登录
              </button>
            ) : (
              <button
                type="button"
                disabled={state.xunlei.running}
                onClick={onTriggerXunleiAutoLogin}
                className="inline-flex items-center gap-1 rounded-md border border-[#2a3649] bg-[#17202c] px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-400/60 disabled:opacity-50"
              >
                <KeyRound className="h-3 w-3 text-cyan-400" />
                触发自动登录
              </button>
            )}
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction(
                  'xunlei-window-ov',
                  () => window.openpickDesktop.openXunleiWindow(),
                  '已打开/置顶内置迅雷窗口',
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-[#2a3649] bg-[#17202c] px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-400/60"
            >
              <AppWindow className="h-3 w-3 text-cyan-400" />
              打开迅雷窗口
            </button>
            {!state.xunlei.running && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void onRunSingleXunleiSlug();
                }}
                className="ml-auto flex items-center gap-1"
              >
                <input
                  value={xunleiSlugInput}
                  onChange={(e) => onChangeXunleiSlug(e.target.value)}
                  placeholder="指定 slug 同步..."
                  className="font-mono-code w-32 rounded-md border border-[#242e3d] bg-[#0e131b] px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-cyan-400/60 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 rounded-md border border-cyan-500/45 bg-cyan-500/15 px-2 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Send className="h-3 w-3" />
                  同步
                </button>
              </form>
            )}
          </div>
        </section>
      </div>

      {/* All 7 Pipeline Queues Aggregated Together */}
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
        {QUEUE_META.map((q) => (
          <QueueCard
            key={q.key}
            title={q.title}
            icon={q.icon}
            items={workerSnap.queues[q.key]}
          />
        ))}
        <XunleiQueueCard
          items={state.xunlei.queue}
          onOpenLink={(url) => void window.openpickDesktop.openExternal(url)}
        />
      </div>

      {/* Embedded Live Unified Logs right on Main Dashboard */}
      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5 text-sky-400" />
            <span className="text-xs font-semibold text-slate-200">
              实时合并日志（主 Worker + 迅雷）
            </span>
            <div className="ml-2 flex items-center gap-1">
              {(['all', 'worker', 'xunlei'] as const).map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setOverviewLogFilter(src)}
                  className={`rounded border px-2 py-0.5 text-[11px] ${
                    overviewLogFilter === src
                      ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                      : 'border-[#242e3d] bg-[#0e131b] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {src === 'all'
                    ? '全部'
                    : src === 'worker'
                      ? '主 Worker'
                      : '迅雷'}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            onClick={onExpandLogs}
            className="text-[11px] text-sky-400 hover:underline"
          >
            展开完整日志检索 →
          </button>
        </div>

        <div className="font-mono-code max-h-56 overflow-auto rounded-lg border border-[#1d2532] bg-[#080b10] p-2.5 text-[11px] leading-relaxed">
          {overviewLogs.length === 0 ? (
            <div className="py-4 text-center text-slate-500">暂无实时日志</div>
          ) : (
            overviewLogs.map((entry, idx) => {
              const suffix =
                entry.meta && Object.keys(entry.meta).length > 0
                  ? ` ${JSON.stringify(entry.meta)}`
                  : '';
              return (
                <div
                  key={`${entry.ts}-${entry.stage}-${idx}`}
                  className={`border-b border-[#111722] py-1 break-all ${
                    entry.level === 'error'
                      ? 'text-rose-400'
                      : entry.level === 'warn'
                        ? 'text-amber-300'
                        : 'text-slate-300'
                  }`}
                >
                  <span className="text-slate-500">
                    [{entry.ts.slice(11, 19)}]
                  </span>{' '}
                  <span
                    className={
                      entry.source === 'xunlei'
                        ? 'text-cyan-400'
                        : 'text-sky-400'
                    }
                  >
                    [{entry.stage}]
                  </span>{' '}
                  {entry.message}
                  {suffix}
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
