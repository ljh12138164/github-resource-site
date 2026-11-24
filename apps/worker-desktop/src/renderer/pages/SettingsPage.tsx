import { useState } from 'react';
import { FolderOpen, HardDrive, ShieldCheck } from 'lucide-react';
import type {
  DesktopSettings,
  DesktopStateSnapshot,
} from '../../shared/ipc.ts';

interface SettingsPageProps {
  state: DesktopStateSnapshot;
  onPatchSettings: (patch: Partial<DesktopSettings>) => Promise<void>;
}

const SETTING_TOGGLES: Array<[keyof DesktopSettings, string]> = [
  ['autoStartWorker', '启动应用时自动运行主 Worker'],
  ['autoStartXunlei', '启动应用时自动运行迅雷同步'],
  ['discover', '启用 GitHub 全站宽搜自动发现'],
  ['baidu', '启用百度网盘上传与定期失效巡检'],
  ['pan123', '启用 123云盘自动上传与分享'],
  ['dryRun', '演练模式（Dry Run，不写入线上数据）'],
  ['minimizeToTray', '关闭窗口时隐藏到 macOS 菜单栏继续后台运行'],
];

export function SettingsPage({ state, onPatchSettings }: SettingsPageProps) {
  const [workerIntervalDraft, setWorkerIntervalDraft] = useState<string | null>(
    null,
  );
  const [xunleiIntervalDraft, setXunleiIntervalDraft] = useState<string | null>(
    null,
  );

  const envItems = [
    {
      label: '目标站点 (SITE_URL)',
      ok: Boolean(state.env.siteUrl),
      value: state.env.siteUrl || '未配置',
    },
    {
      label: 'AI 模型接口 (LLM_URL)',
      ok: Boolean(state.env.llmUrl),
      value: state.env.llmUrl || '未配置',
    },
    {
      label: 'Worker 鉴权 (WORKER_TOKEN)',
      ok: state.env.flags.workerToken,
      value: state.env.flags.workerToken ? '已内置' : '未配置',
    },
    {
      label: '模型密钥 (LLM_API_KEY)',
      ok: state.env.flags.llmApiKey,
      value: state.env.flags.llmApiKey
        ? '已内置'
        : '未配置（仅本地模型可留空）',
    },
    {
      label: 'GitHub Token',
      ok: state.env.flags.githubToken,
      value: state.env.flags.githubToken ? '已内置' : '未配置（匿名限流）',
    },
    {
      label: '123云盘账号',
      ok: state.env.flags.pan123,
      value: state.env.flags.pan123
        ? state.env.pan123AccountMasked || '已内置'
        : '未配置',
    },
    {
      label: '迅雷自动登录凭据',
      ok: state.env.flags.xunleiLogin,
      value: state.env.flags.xunleiLogin
        ? state.env.xunleiPhoneMasked
        : '未配置',
    },
    {
      label: '百度网盘 bypy / Cookie',
      ok: state.env.flags.bypyAuth && state.env.flags.baiduCookie,
      value: `bypy ${state.env.flags.bypyAuth ? '✓' : '✗'} · Cookie ${state.env.flags.baiduCookie ? '✓' : '✗'}`,
    },
    {
      label: '迅雷内置浏览器',
      ok: true,
      value: `Electron 持久化窗口 (persist:xunlei-pan · 超时 ${Math.round(state.env.xunleiLoginTimeoutMs / 60_000)}m)`,
    },
  ];

  const dataPaths = [
    {
      label: '应用数据目录 (userData)',
      target: state.paths.userDataDir,
    },
    {
      label: 'SQLite 执行记录库',
      target: state.paths.stateDbPath,
    },
    {
      label: '迅雷内置浏览器持久化会话目录 (persist:xunlei-pan)',
      target: state.paths.xunleiProfileDir,
    },
  ];

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            构建期内置环境变量（0 配置开箱状态 · 敏感凭据仅留存主进程并已脱敏）
          </div>
          <span className="font-mono-code text-[11px] text-slate-400">
            已内置 {state.env.bundledKeyCount} 项 ·{' '}
            {state.paths.isPackaged ? '打包版本' : '开发模式'} v
            {state.appVersion}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          {envItems.map((item) => (
            <div
              key={item.label}
              className="flex items-start justify-between gap-2 rounded-lg border border-[#1d2532] bg-[#0e131b] p-3 text-xs"
            >
              <div className="min-w-0">
                <div className="text-[11px] text-slate-400">{item.label}</div>
                <div
                  className="font-mono-code mt-1 truncate text-slate-100"
                  title={item.value}
                >
                  {item.value}
                </div>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  item.ok
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {item.ok ? '就绪' : '待补'}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <h2 className="mb-3 text-xs font-semibold text-white">
          桌面运行偏好（修改将在下次启动或重开任务时生效）
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {SETTING_TOGGLES.map(([key, label]) => (
            <label
              key={key}
              className="flex cursor-pointer items-center justify-between rounded-lg border border-[#1d2532] bg-[#0e131b] px-3.5 py-2.5 text-xs"
            >
              <span className="text-slate-200">{label}</span>
              <input
                type="checkbox"
                checked={Boolean(state.settings[key])}
                onChange={(e) =>
                  void onPatchSettings({ [key]: e.target.checked })
                }
                className="h-4 w-4 accent-sky-500"
              />
            </label>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="rounded-lg border border-[#1d2532] bg-[#0e131b] p-3 text-xs">
            <div className="text-slate-400">
              主 Worker 巡检间隔（秒，失焦或回车保存）
            </div>
            <input
              type="number"
              min={5}
              max={3600}
              value={
                workerIntervalDraft ??
                String(Math.round(state.settings.intervalMs / 1000))
              }
              onChange={(e) => setWorkerIntervalDraft(e.target.value)}
              onBlur={() => {
                if (workerIntervalDraft !== null) {
                  const parsed = Number(workerIntervalDraft);
                  setWorkerIntervalDraft(null);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    void onPatchSettings({ intervalMs: parsed * 1000 });
                  }
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              className="font-mono-code mt-1.5 w-full rounded border border-[#242e3d] bg-[#131922] px-2.5 py-1.5 text-slate-100"
            />
          </label>
          <label className="rounded-lg border border-[#1d2532] bg-[#0e131b] p-3 text-xs">
            <div className="text-slate-400">
              迅雷同步巡检间隔（分钟，失焦或回车保存）
            </div>
            <input
              type="number"
              min={1}
              max={1440}
              value={
                xunleiIntervalDraft ??
                String(Math.round(state.settings.xunleiIntervalMs / 60_000))
              }
              onChange={(e) => setXunleiIntervalDraft(e.target.value)}
              onBlur={() => {
                if (xunleiIntervalDraft !== null) {
                  const parsed = Number(xunleiIntervalDraft);
                  setXunleiIntervalDraft(null);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    void onPatchSettings({ xunleiIntervalMs: parsed * 60_000 });
                  }
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              className="font-mono-code mt-1.5 w-full rounded border border-[#242e3d] bg-[#131922] px-2.5 py-1.5 text-slate-100"
            />
          </label>
        </div>
      </section>

      <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-4">
        <h2 className="mb-3 flex items-center gap-2 text-xs font-semibold text-white">
          <HardDrive className="h-4 w-4 text-sky-400" />
          本机数据目录
        </h2>
        <div className="space-y-2 text-xs">
          {dataPaths.map((item) => (
            <div
              key={item.label}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1d2532] bg-[#0e131b] px-3 py-2"
            >
              <div className="min-w-0">
                <div className="text-[11px] text-slate-400">{item.label}</div>
                <div className="font-mono-code truncate text-slate-200">
                  {item.target}
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  void window.openpickDesktop.openPath(item.target)
                }
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#242e3d] bg-[#17202c] px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-500/50"
              >
                <FolderOpen className="h-3.5 w-3.5 text-sky-400" />在 Finder
                中打开
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
