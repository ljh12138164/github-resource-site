import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, AppWindow, Loader2 } from 'lucide-react';
import type { DesktopSettings, DesktopStateSnapshot } from '../shared/ipc.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { WORKER_PHASE_META, XUNLEI_PHASE_META } from './constants.ts';
import { CatalogAdminPage } from './pages/CatalogAdminPage.tsx';
import { HistoryPage } from './pages/HistoryPage.tsx';
import { LogsPage } from './pages/LogsPage.tsx';
import { OverviewPage } from './pages/OverviewPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { XunleiPage } from './pages/XunleiPage.tsx';
import type { MergedLogEntry, NavTab, RunActionFn } from './types.ts';

export function App() {
  const [state, setState] = useState<DesktopStateSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [xunleiSlugInput, setXunleiSlugInput] = useState('');

  useEffect(() => {
    let active = true;
    void window.openpickDesktop.getState().then((initial) => {
      if (active) setState(initial);
    });
    const unsubscribe = window.openpickDesktop.onStateChange((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const allMergedLogs = useMemo<MergedLogEntry[]>(() => {
    if (!state) return [];
    const workerLogs = state.worker.snapshot.recentLogs.map((l) => ({
      ...l,
      source: 'worker' as const,
    }));
    const xunleiLogs = state.xunlei.recentLogs.map((l) => ({
      ...l,
      source: 'xunlei' as const,
    }));
    return [...workerLogs, ...xunleiLogs].sort((a, b) =>
      a.ts.localeCompare(b.ts),
    );
  }, [state]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3_500);
  };

  const runAction: RunActionFn = async (key, fn, successMsg) => {
    setBusyAction(key);
    try {
      await fn();
      if (successMsg) showToast(successMsg);
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const patchSettings = async (patch: Partial<DesktopSettings>) => {
    await runAction('settings', () =>
      window.openpickDesktop.updateSettings(patch),
    );
  };

  const handleTriggerXunleiAutoLogin = () => {
    // 自动登录可能等待人工过验证码长达数分钟，不占用全局 busyAction，避免锁死其他按钮
    showToast('已触发迅雷自动登录，如出现验证码将自动置顶内置迅雷窗口');
    void window.openpickDesktop
      .triggerXunleiAutoLogin()
      .then(() => {
        showToast('迅雷内置窗口自动登录核验通过');
      })
      .catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : String(error));
      });
  };

  const handleCancelXunleiAutoLogin = () => {
    void window.openpickDesktop
      .cancelXunleiAutoLogin()
      .then(() => {
        showToast('已取消迅雷自动登录');
      })
      .catch((error: unknown) => {
        showToast(error instanceof Error ? error.message : String(error));
      });
  };

  const handleRunSingleXunleiSlug = async () => {
    const slug = xunleiSlugInput.trim();
    if (!slug) {
      showToast('请先输入软件 slug（例如 localsend）');
      return;
    }
    await runAction(
      'xunlei-slug',
      async () => {
        await window.openpickDesktop.runXunleiSlug(slug);
        setXunleiSlugInput('');
      },
      `已开始迅雷同步：${slug}`,
    );
  };

  if (!state) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#0b0e14] text-sm text-slate-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
        正在加载 OpenPick Worker 综合控制台...
      </div>
    );
  }

  const workerPhase = WORKER_PHASE_META[state.worker.snapshot.phase] ?? {
    label: state.worker.snapshot.phase,
    badge: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
  };
  const xunleiPhase = XUNLEI_PHASE_META[state.xunlei.phase];

  return (
    <div className="flex h-screen flex-col bg-[#0b0e14] text-[#e6edf3]">
      <TopBar
        state={state}
        workerPhase={workerPhase}
        xunleiPhase={xunleiPhase}
        busyAction={busyAction}
        runAction={runAction}
      />

      <div className="flex min-h-0 flex-1">
        <Sidebar
          state={state}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          totalLogsCount={allMergedLogs.length}
        />

        <main className="min-w-0 flex-1 overflow-auto p-5">
          {toast && (
            <div className="mb-4 flex items-center justify-between rounded-lg border border-sky-500/40 bg-sky-500/12 px-3.5 py-2 text-xs text-sky-200">
              <span>{toast}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-sky-300 hover:text-white"
              >
                关闭
              </button>
            </div>
          )}

          {state.xunlei.authState === 'challenge' && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/50 bg-rose-500/12 px-4 py-3">
              <div className="flex items-center gap-2.5 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>
                  迅雷登录检测到人机/安全验证（
                  {state.xunlei.authDetail || '请人工完成验证'}
                  ）。系统不会绕过验证码，请在置顶的内置迅雷窗口中手动完成。
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  void runAction(
                    'xunlei-window-challenge',
                    () => window.openpickDesktop.openXunleiWindow(),
                    '已置顶内置迅雷窗口',
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
              >
                <AppWindow className="h-3.5 w-3.5" />
                置顶迅雷窗口
              </button>
            </div>
          )}

          {state.worker.lastFatalReason && (
            <div className="mb-4 flex items-center gap-2.5 rounded-xl border border-rose-500/45 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>
                主 Worker 上次因致命错误停止：{state.worker.lastFatalReason}
              </span>
            </div>
          )}

          {activeTab === 'overview' && (
            <OverviewPage
              state={state}
              allMergedLogs={allMergedLogs}
              busyAction={busyAction}
              xunleiSlugInput={xunleiSlugInput}
              onChangeXunleiSlug={setXunleiSlugInput}
              onRunSingleXunleiSlug={handleRunSingleXunleiSlug}
              onTriggerXunleiAutoLogin={handleTriggerXunleiAutoLogin}
              onCancelXunleiAutoLogin={handleCancelXunleiAutoLogin}
              onExpandLogs={() => setActiveTab('logs')}
              runAction={runAction}
            />
          )}

          {activeTab === 'catalog' && (
            <CatalogAdminPage
              state={state}
              busyAction={busyAction}
              runAction={runAction}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'xunlei' && (
            <XunleiPage
              state={state}
              busyAction={busyAction}
              xunleiSlugInput={xunleiSlugInput}
              onChangeXunleiSlug={setXunleiSlugInput}
              onRunSingleXunleiSlug={handleRunSingleXunleiSlug}
              onTriggerXunleiAutoLogin={handleTriggerXunleiAutoLogin}
              onCancelXunleiAutoLogin={handleCancelXunleiAutoLogin}
              runAction={runAction}
            />
          )}

          {activeTab === 'history' && <HistoryPage state={state} />}

          {activeTab === 'logs' && (
            <LogsPage allMergedLogs={allMergedLogs} onShowToast={showToast} />
          )}

          {activeTab === 'settings' && (
            <SettingsPage state={state} onPatchSettings={patchSettings} />
          )}
        </main>
      </div>
    </div>
  );
}
