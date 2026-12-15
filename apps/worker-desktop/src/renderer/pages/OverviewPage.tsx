
import {
  Loader2,
  Terminal,
} from 'lucide-react';
import type { DesktopStateSnapshot } from '../../shared/ipc.ts';
import { QueueCard } from '../components/QueueCards.tsx';
import { QUEUE_META } from '../constants.ts';
import { formatCountdown } from '../format.ts';
import type { MergedLogEntry } from '../types.ts';

interface OverviewPageProps {
  state: DesktopStateSnapshot;
  allMergedLogs: MergedLogEntry[];
  onExpandLogs: () => void;
}

export function OverviewPage({
  state,
  allMergedLogs,
  onExpandLogs,
}: OverviewPageProps) {
  const overviewLogs = allMergedLogs.slice(-45).reverse();

  const workerSnap = state.worker.snapshot;
  const workerCountdown = formatCountdown(workerSnap.nextSweepAt);

  return (
    <div className="space-y-4">
        <section className="rounded-xl border border-sky-500/35 bg-[#131922] p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-200">
              <Loader2
                className={`h-3.5 w-3.5 text-sky-400 ${workerSnap.currentTask ? 'animate-spin' : ''}`}
              />
              主 Worker 实时流水线（发现 / 包 / AI）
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


      {/* Worker pipeline queues */}
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
        {QUEUE_META.map((q) => (
          <QueueCard
            key={q.key}
            title={q.title}
            icon={q.icon}
            items={workerSnap.queues[q.key]}
          />
        ))}
      </div>

      {/* Embedded Live Unified Logs right on Main Dashboard */}
      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5 text-sky-400" />
            <span className="text-xs font-semibold text-slate-200">
              主 Worker 实时日志
            </span>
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
                  <span className="text-sky-400">[{entry.stage}]</span>{' '}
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
