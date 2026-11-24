import { Database, FolderOpen } from 'lucide-react';
import type { QueueItemStatus } from '@openpick/worker-core/status';
import type { DesktopStateSnapshot } from '../../shared/ipc.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';

interface HistoryPageProps {
  state: DesktopStateSnapshot;
}

export function HistoryPage({ state }: HistoryPageProps) {
  const { history } = state.worker.snapshot;

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <Database className="h-4 w-4 text-sky-400" />
            SQLite 持久化执行记录（含主 Worker 全部阶段与迅雷同步）
          </div>
          <button
            type="button"
            onClick={() =>
              void window.openpickDesktop.openPath(state.paths.stateDbPath)
            }
            className="font-mono-code inline-flex items-center gap-1.5 rounded-lg border border-[#242e3d] bg-[#0e131b] px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-500/50"
          >
            <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
            {state.paths.stateDbPath}
          </button>
        </div>

        {history.recentSweeps.length > 0 && (
          <div className="mb-4 overflow-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#242e3d] text-[11px] text-slate-400">
                  <th className="py-1.5 pr-3">轮次</th>
                  <th className="py-1.5 pr-3">引擎</th>
                  <th className="py-1.5 pr-3">开始时间</th>
                  <th className="py-1.5 pr-3">状态</th>
                  <th className="py-1.5 pr-3">发现</th>
                  <th className="py-1.5 pr-3">包</th>
                  <th className="py-1.5 pr-3">AI</th>
                  <th className="py-1.5 pr-3">百度</th>
                  <th className="py-1.5 pr-3">123盘</th>
                  <th className="py-1.5">耗时</th>
                </tr>
              </thead>
              <tbody className="font-mono-code">
                {history.recentSweeps.map((s) => (
                  <tr
                    key={s.id}
                    className="border-b border-[#1a2230] text-[11px]"
                  >
                    <td className="py-1.5 pr-3 text-slate-300">#{s.id}</td>
                    <td className="py-1.5 pr-3">
                      <span
                        className={
                          s.mode === 'xunlei'
                            ? 'rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300'
                            : 'rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300'
                        }
                      >
                        {s.mode === 'xunlei' ? 'xunlei' : s.mode || 'worker'}
                      </span>
                    </td>
                    <td className="py-1.5 pr-3 text-slate-400">
                      {s.startedAt.replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-1.5 pr-3">
                      <span
                        className={
                          s.status === 'done'
                            ? 'text-emerald-400'
                            : s.status === 'failed'
                              ? 'text-rose-400'
                              : 'text-sky-400'
                        }
                      >
                        {s.status}
                      </span>
                    </td>
                    <td className="py-1.5 pr-3">{s.discovered}</td>
                    <td className="py-1.5 pr-3">{s.packagesSynced}</td>
                    <td className="py-1.5 pr-3">{s.summarized}</td>
                    <td className="py-1.5 pr-3">{s.baiduSynced}</td>
                    <td className="py-1.5 pr-3">{s.pan123Synced}</td>
                    <td className="py-1.5 text-slate-400">
                      {(s.durationMs / 1000).toFixed(1)}s
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h3 className="mb-2 text-xs font-semibold text-slate-300">
          最近子任务明细
        </h3>
        {history.recentTasks.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500">
            暂无已持久化的历史任务记录
          </div>
        ) : (
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="sticky top-0 border-b border-[#242e3d] bg-[#131922] text-[11px] text-slate-400">
                  <th className="py-2 pr-3">轮次</th>
                  <th className="py-2 pr-3">阶段</th>
                  <th className="py-2 pr-3">软件</th>
                  <th className="py-2 pr-3">状态</th>
                  <th className="py-2 pr-3">耗时</th>
                  <th className="py-2">详情</th>
                </tr>
              </thead>
              <tbody>
                {history.recentTasks.map((row) => (
                  <tr key={row.id} className="border-b border-[#1a2230]">
                    <td className="font-mono-code py-1.5 pr-3 text-[11px] text-slate-400">
                      #{row.sweepId}
                    </td>
                    <td className="py-1.5 pr-3 text-[11px]">
                      <span
                        className={
                          row.stage === 'xunlei'
                            ? 'font-semibold text-cyan-300'
                            : 'text-slate-300'
                        }
                      >
                        {row.stage}
                      </span>
                    </td>
                    <td className="font-mono-code py-1.5 pr-3 text-xs font-semibold text-white">
                      {row.slug}
                    </td>
                    <td className="py-1.5 pr-3">
                      <StatusBadge
                        status={(row.status as QueueItemStatus) || 'done'}
                      />
                    </td>
                    <td className="font-mono-code py-1.5 pr-3 text-[11px] text-slate-400">
                      {(row.durationMs / 1000).toFixed(1)}s
                    </td>
                    <td
                      className="max-w-md truncate py-1.5 text-[11px] text-slate-400"
                      title={row.detail}
                    >
                      {row.detail || '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
