import {
  Activity,
  AppWindow,
  ExternalLink,
  Play,
  RefreshCw,
  Square,
  Zap,
} from 'lucide-react';
import type { DesktopStateSnapshot } from '../../shared/ipc.ts';
import type { RunActionFn } from '../types.ts';

interface TopBarProps {
  state: DesktopStateSnapshot;
  workerPhase: { label: string; badge: string };
  xunleiPhase: { label: string; badge: string };
  busyAction: string | null;
  runAction: RunActionFn;
}

export function TopBar({
  state,
  workerPhase,
  xunleiPhase,
  busyAction,
  runAction,
}: TopBarProps) {
  return (
    <header
      className={`app-drag flex h-12 shrink-0 items-center justify-between border-b border-[#1d2532] bg-[#0f141c] pr-4 ${
        state.platform === 'darwin' ? 'pl-20' : 'pl-4'
      }`}
    >
      <div className="flex items-center gap-2.5">
        <div className="flex items-center gap-2 text-sm font-semibold tracking-tight text-white">
          <Activity className="h-4 w-4 text-sky-400" />
          <span>OpenPick Worker</span>
        </div>
        <span
          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${workerPhase.badge}`}
        >
          主 Worker · {workerPhase.label}
        </span>
        <span
          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${xunleiPhase.badge}`}
        >
          迅雷 · {xunleiPhase.label}
        </span>
        {state.env.siteUrl && (
          <button
            type="button"
            onClick={() =>
              void window.openpickDesktop.openExternal(state.env.siteUrl)
            }
            className="app-no-drag hidden items-center gap-1 text-xs text-sky-400 hover:underline xl:inline-flex"
          >
            {state.env.siteUrl}
            <ExternalLink className="h-3 w-3" />
          </button>
        )}
      </div>

      <div className="app-no-drag flex items-center gap-1.5">
        {state.worker.running ? (
          <button
            type="button"
            disabled={busyAction !== null || state.worker.stopping}
            onClick={() =>
              void runAction(
                'worker-stop',
                () => window.openpickDesktop.stopWorker(),
                '已请求优雅停止主 Worker',
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
          >
            <Square className="h-3 w-3" />
            {state.worker.stopping ? '停止中...' : '停 Worker'}
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction(
                  'worker-start',
                  () => window.openpickDesktop.startWorker(),
                  '已启动主 Worker',
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/50 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              <Play className="h-3 w-3" />启 Worker
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction(
                  'worker-once',
                  () => window.openpickDesktop.runWorkerOnce(),
                  '已触发主 Worker 单次巡检',
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-[#2a3649] bg-[#17202c] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-sky-500/50 disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3" />
              单次巡检
            </button>
          </>
        )}

        <div className="mx-0.5 h-4 w-px bg-[#242e3d]" />

        {state.xunlei.running ? (
          <button
            type="button"
            disabled={busyAction !== null || state.xunlei.stopping}
            onClick={() =>
              void runAction(
                'xunlei-stop',
                () => window.openpickDesktop.stopXunlei(),
                '已请求停止迅雷同步',
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
          >
            <Square className="h-3 w-3" />
            {state.xunlei.stopping ? '停止中...' : '停迅雷'}
          </button>
        ) : (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() =>
              void runAction(
                'xunlei-start',
                () => window.openpickDesktop.startXunlei(),
                '已启动迅雷同步',
              )
            }
            className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
          >
            <Zap className="h-3 w-3" />
            启迅雷
          </button>
        )}

        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() =>
            void runAction(
              'xunlei-window-top',
              () => window.openpickDesktop.openXunleiWindow(),
              '已打开/置顶内置迅雷窗口',
            )
          }
          className="inline-flex items-center gap-1 rounded-lg border border-[#2a3649] bg-[#17202c] px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-cyan-400/60 disabled:opacity-50"
          title="打开与自动上传、分享、自动登录共用的 Electron 内置迅雷窗口"
        >
          <AppWindow className="h-3 w-3 text-cyan-400" />
          迅雷窗口
        </button>
      </div>
    </header>
  );
}
