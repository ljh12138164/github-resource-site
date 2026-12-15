import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import type { DesktopSettings, DesktopStateSnapshot } from '../shared/ipc.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { WORKER_PHASE_META } from './constants.ts';
import { CatalogAdminPage } from './pages/CatalogAdminPage.tsx';
import { HistoryPage } from './pages/HistoryPage.tsx';
import { LogsPage } from './pages/LogsPage.tsx';
import { OverviewPage } from './pages/OverviewPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import type { MergedLogEntry, NavTab, RunActionFn } from './types.ts';

export function App() {
  const [state, setState] = useState<DesktopStateSnapshot | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void window.openpickDesktop.getState().then((initial) => {
      if (active) setState(initial);
    }).catch((error: unknown) => {
      if (active) setConnectionError(error instanceof Error ? error.message : String(error));
    });
    const unsubscribe = window.openpickDesktop.onStateChange((next) => {
      if (active) { setConnectionError(null); setState(next); }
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
    return workerLogs;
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

  if (!state) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#0b0e14] text-sm text-slate-400">
        {connectionError ? `无法连接 Worker：${connectionError}` : (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
            正在加载 OpenPick Worker 综合控制台...
          </>
        )}
      </div>
    );
  }

  const workerPhase = WORKER_PHASE_META[state.worker.snapshot.phase] ?? {
    label: state.worker.snapshot.phase,
    badge: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
  };

  return (
    <div className="flex h-screen flex-col bg-[#0b0e14] text-[#e6edf3]">
      <TopBar
        state={state}
        workerPhase={workerPhase}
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
              onExpandLogs={() => setActiveTab('logs')}
            />
          )}

          {activeTab === 'catalog' && (
            <CatalogAdminPage
              state={state}
              onShowToast={showToast}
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
