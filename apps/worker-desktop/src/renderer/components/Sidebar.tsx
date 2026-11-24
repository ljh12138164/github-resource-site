import {
  Activity,
  Database,
  Layers,
  Settings,
  Terminal,
  Zap,
} from 'lucide-react';
import type { DesktopStateSnapshot } from '../../shared/ipc.ts';
import { formatDuration } from '../format.ts';
import type { NavTab } from '../types.ts';

interface SidebarProps {
  state: DesktopStateSnapshot;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  totalLogsCount: number;
}

export function Sidebar({
  state,
  activeTab,
  onSelectTab,
  totalLogsCount,
}: SidebarProps) {
  const workerSnap = state.worker.snapshot;
  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: typeof Activity;
    badge?: string;
  }> = [
    { id: 'overview', label: '综合看板', icon: Activity },
    { id: 'catalog', label: '资源管理', icon: Layers },
    {
      id: 'xunlei',
      label: '迅雷专控',
      icon: Zap,
      badge:
        state.xunlei.queue.length > 0
          ? String(state.xunlei.queue.length)
          : undefined,
    },
    {
      id: 'history',
      label: 'SQLite 历史',
      icon: Database,
      badge:
        workerSnap.history.recentTasks.length > 0
          ? String(workerSnap.history.recentTasks.length)
          : undefined,
    },
    {
      id: 'logs',
      label: '实时日志',
      icon: Terminal,
      badge: String(totalLogsCount),
    },
    { id: 'settings', label: '环境与设置', icon: Settings },
  ];

  return (
    <aside className="flex w-52 shrink-0 flex-col justify-between border-r border-[#1d2532] bg-[#0e131b] p-3">
      <nav className="space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const selected = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium transition ${
                selected
                  ? 'border border-sky-500/35 bg-sky-500/12 text-white'
                  : 'border border-transparent text-slate-400 hover:bg-[#151d29] hover:text-slate-200'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <Icon
                  className={`h-4 w-4 ${selected ? 'text-sky-400' : 'text-slate-400'}`}
                />
                {item.label}
              </span>
              {item.badge && (
                <span className="font-mono-code rounded-full bg-[#1b2432] px-1.5 py-0.5 text-[10px] text-slate-300">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Compact Runtime Summary */}
      <div className="space-y-2 rounded-xl border border-[#1d2532] bg-[#121822] p-3 text-[11px] text-slate-400">
        <div className="flex items-center justify-between">
          <span>运行模式</span>
          <span className="font-mono-code text-slate-200">桌面内置 IPC</span>
        </div>
        <div className="flex items-center justify-between">
          <span>额外监听端口</span>
          <span className="font-mono-code text-emerald-400">
            0（免开 3810/9229）
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>内置环境变量</span>
          <span className="font-mono-code text-sky-300">
            {state.env.bundledKeyCount} 项
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>巡检轮次</span>
          <span className="font-mono-code text-slate-200">
            W#{workerSnap.sweepCount} · X#{state.xunlei.sweepCount}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>已运行时长</span>
          <span className="font-mono-code text-slate-200">
            {formatDuration(workerSnap.uptimeSec)}
          </span>
        </div>
      </div>
    </aside>
  );
}
