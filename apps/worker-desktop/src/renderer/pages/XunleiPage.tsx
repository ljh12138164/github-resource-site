import {
  AppWindow,
  ExternalLink,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Zap,
} from 'lucide-react';
import type { DesktopStateSnapshot } from '../../shared/ipc.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { XUNLEI_AUTH_META, XUNLEI_PHASE_META } from '../constants.ts';
import { formatCountdown } from '../format.ts';
import type { RunActionFn } from '../types.ts';

interface XunleiPageProps {
  state: DesktopStateSnapshot;
  busyAction: string | null;
  xunleiSlugInput: string;
  onChangeXunleiSlug: (val: string) => void;
  onRunSingleXunleiSlug: () => Promise<void>;
  onTriggerXunleiAutoLogin: () => void;
  onCancelXunleiAutoLogin: () => void;
  runAction: RunActionFn;
}

export function XunleiPage({
  state,
  busyAction,
  xunleiSlugInput,
  onChangeXunleiSlug,
  onRunSingleXunleiSlug,
  onTriggerXunleiAutoLogin,
  onCancelXunleiAutoLogin,
  runAction,
}: XunleiPageProps) {
  const xunleiPhase = XUNLEI_PHASE_META[state.xunlei.phase];
  const xunleiAuth = XUNLEI_AUTH_META[state.xunlei.authState];
  const xunleiCountdown = formatCountdown(state.xunlei.nextSweepAt);

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <Zap className="h-4 w-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-white">
                迅雷网盘自动上传、分享与内置单窗口登录
              </h2>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${xunleiPhase.badge}`}
              >
                {xunleiPhase.label}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              与主 Worker
              完全隔离运行；自动上传、自动创建分享链接、自动填表登录以及人工验证码处理
              全部共用同一个 Electron
              内置持久化窗口（persist:xunlei-pan，无需外部 Chrome 或 9229
              端口），平时后台静默运行，遇验证码自动置顶窗口。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {state.xunlei.loggingIn ? (
              <button
                type="button"
                onClick={onCancelXunleiAutoLogin}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/45 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                取消自动登录
              </button>
            ) : (
              <button
                type="button"
                disabled={state.xunlei.running}
                onClick={onTriggerXunleiAutoLogin}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d3b4e] bg-[#17202c] px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-cyan-400/60 disabled:opacity-50"
              >
                <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
                触发自动登录
              </button>
            )}
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction(
                  'xunlei-window-tab',
                  () => window.openpickDesktop.openXunleiWindow(),
                  '已打开/置顶内置迅雷窗口',
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d3b4e] bg-[#17202c] px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-cyan-400/60"
            >
              <AppWindow className="h-3.5 w-3.5 text-cyan-400" />
              打开迅雷窗口
            </button>
            {!state.xunlei.running && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'xunlei-once',
                    () => window.openpickDesktop.runXunleiOnce(),
                    '已触发迅雷单次同步',
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2d3b4e] bg-[#17202c] px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-cyan-400/60"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                单次全量同步
              </button>
            )}
            {state.xunlei.running ? (
              <button
                type="button"
                disabled={busyAction !== null || state.xunlei.stopping}
                onClick={() =>
                  void runAction('xunlei-stop', () =>
                    window.openpickDesktop.stopXunlei(),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/45 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200"
              >
                <Square className="h-3.5 w-3.5" />
                停止迅雷
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction('xunlei-start', () =>
                    window.openpickDesktop.startXunlei(),
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200"
              >
                <Play className="h-3.5 w-3.5" />
                启动常驻同步
              </button>
            )}
          </div>
        </div>

        {!state.xunlei.running && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onRunSingleXunleiSlug();
            }}
            className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#1d2532] bg-[#0e131b] p-2.5 text-xs"
          >
            <span className="text-slate-400">
              手动指定单个软件立即上传迅雷并生成分享链接：
            </span>
            <input
              value={xunleiSlugInput}
              onChange={(e) => onChangeXunleiSlug(e.target.value)}
              placeholder="输入软件 slug（如 localsend）"
              className="font-mono-code w-56 rounded border border-[#242e3d] bg-[#131922] px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400/60 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
            >
              <Send className="h-3.5 w-3.5" />
              立即同步该软件
            </button>
          </form>
        )}

        <div className="mt-4 grid grid-cols-2 gap-3 text-xs md:grid-cols-4">
          <div className="rounded-lg border border-[#1d2532] bg-[#0e131b] p-3">
            <div className="text-[11px] text-slate-400">登录态</div>
            <div className={`mt-1 font-semibold ${xunleiAuth.cls}`}>
              {xunleiAuth.label}
            </div>
            {state.xunlei.authDetail && (
              <div
                className="mt-0.5 truncate text-[11px] text-slate-500"
                title={state.xunlei.authDetail}
              >
                {state.xunlei.authDetail}
              </div>
            )}
          </div>
          <div className="rounded-lg border border-[#1d2532] bg-[#0e131b] p-3">
            <div className="text-[11px] text-slate-400">累计 / 本轮完成</div>
            <div className="font-mono-code mt-1 text-sm font-semibold text-white">
              {state.xunlei.totalCompleted} / {state.xunlei.lastCompleted}
            </div>
          </div>
          <div className="rounded-lg border border-[#1d2532] bg-[#0e131b] p-3">
            <div className="text-[11px] text-slate-400">内置登录账号</div>
            <div className="font-mono-code mt-1 text-xs font-semibold text-slate-200">
              {state.env.flags.xunleiLogin
                ? state.env.xunleiPhoneMasked
                : '未内置'}
            </div>
          </div>
          <div className="rounded-lg border border-[#1d2532] bg-[#0e131b] p-3">
            <div className="text-[11px] text-slate-400">下轮检查</div>
            <div className="font-mono-code mt-1 text-xs font-semibold text-emerald-400">
              {xunleiCountdown ?? (state.xunlei.running ? '进行中' : '已停止')}
            </div>
          </div>
        </div>

        {state.xunlei.lastError && (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            最近错误：{state.xunlei.lastError}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-300">
            本轮迅雷同步队列
          </span>
          <span className="font-mono-code text-[11px] text-slate-400">
            {state.xunlei.queue.length} 项
          </span>
        </div>
        {state.xunlei.queue.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-500">
            暂无待同步的迅雷软件项
          </div>
        ) : (
          <div className="max-h-72 space-y-1.5 overflow-auto">
            {state.xunlei.queue.map((item) => (
              <div
                key={item.slug}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1d2532] bg-[#0e131b] px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono-code font-semibold text-slate-100">
                      {item.slug}
                    </span>
                    {item.xunleiUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          void window.openpickDesktop.openExternal(
                            item.xunleiUrl!,
                          )
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:underline"
                      >
                        查看分享链接
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  {item.detail && (
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      {item.detail}
                    </div>
                  )}
                </div>
                <StatusBadge status={item.status} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-300">
            迅雷同步日志
          </span>
          <button
            type="button"
            onClick={() => void window.openpickDesktop.clearLogs('xunlei')}
            className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
          >
            <Trash2 className="h-3 w-3" />
            清空
          </button>
        </div>
        <div className="font-mono-code max-h-64 overflow-auto rounded-lg border border-[#1d2532] bg-[#080b10] p-3 text-[11px]">
          {state.xunlei.recentLogs.length === 0 ? (
            <div className="text-slate-500">暂无迅雷日志</div>
          ) : (
            state.xunlei.recentLogs.map((entry, idx) => (
              <div
                key={`${entry.ts}-${idx}`}
                className={`border-b border-[#121822] py-1 break-all ${
                  entry.level === 'error'
                    ? 'text-rose-400'
                    : entry.level === 'warn'
                      ? 'text-amber-300'
                      : 'text-slate-300'
                }`}
              >
                [{entry.ts.slice(11, 19)}] {entry.message}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
