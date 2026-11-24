import { ExternalLink, type Package, Zap } from 'lucide-react';
import type { QueueItem } from '@openpick/worker-core/status';
import type { XunleiQueueItem } from '@openpick/worker-core/xunlei-runner';
import { StatusBadge } from './StatusBadge.tsx';

export function QueueCard({
  title,
  icon: Icon,
  items,
}: {
  title: string;
  icon: typeof Package;
  items: QueueItem[];
}) {
  const runningCount = items.filter((i) => i.status === 'running').length;
  const doneCount = items.filter((i) => i.status === 'done').length;

  return (
    <section className="rounded-xl border border-[#242e3d] bg-[#131922] p-3.5">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-300">
          <Icon className="h-3.5 w-3.5 text-sky-400" />
          {title}
        </span>
        <span className="font-mono-code text-[11px] text-slate-400">
          {runningCount > 0
            ? `${doneCount}/${items.length} · 进行中`
            : `${doneCount}/${items.length}`}
        </span>
      </div>
      {items.length === 0 ? (
        <div className="py-2 text-xs text-slate-500">本轮队列为空</div>
      ) : (
        <ul className="max-h-56 space-y-1.5 overflow-auto pr-0.5">
          {items.map((item) => (
            <li
              key={item.slug}
              className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 ${
                item.status === 'running'
                  ? 'border-sky-500/50 bg-sky-500/5'
                  : 'border-[#1d2532] bg-[#0e131b]'
              }`}
            >
              <div className="min-w-0">
                <div className="font-mono-code truncate text-xs font-semibold text-slate-100">
                  {item.slug}
                </div>
                {item.detail && (
                  <div
                    className="mt-0.5 truncate text-[11px] text-slate-400"
                    title={item.detail}
                  >
                    {item.detail}
                  </div>
                )}
              </div>
              <StatusBadge status={item.status} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function XunleiQueueCard({
  items,
  onOpenLink,
}: {
  items: XunleiQueueItem[];
  onOpenLink: (url: string) => void;
}) {
  const runningCount = items.filter((i) => i.status === 'running').length;
  const doneCount = items.filter((i) => i.status === 'done').length;

  return (
    <section className="rounded-xl border border-cyan-500/35 bg-[#131922] p-3.5 md:col-span-2 xl:col-span-3">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-cyan-200">
          <Zap className="h-3.5 w-3.5 text-cyan-400" />
          迅雷网盘上传与分享队列（内置单一持久化窗口 · 自动上传 / 分享 /
          自动登录）
        </span>
        <span className="font-mono-code text-[11px] text-cyan-300/80">
          {runningCount > 0
            ? `${doneCount}/${items.length} · 上传中`
            : `${doneCount}/${items.length}`}
        </span>
      </div>
      {items.length === 0 ? (
        <div className="py-2 text-xs text-slate-500">
          本轮迅雷队列为空（可点击上方「单次同步」或输入指定软件 slug 立即触发）
        </div>
      ) : (
        <ul className="grid max-h-60 grid-cols-1 gap-1.5 overflow-auto pr-0.5 md:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            <li
              key={item.slug}
              className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 ${
                item.status === 'running'
                  ? 'border-cyan-500/55 bg-cyan-500/8'
                  : 'border-[#1d2532] bg-[#0e131b]'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono-code truncate text-xs font-semibold text-slate-100">
                    {item.slug}
                  </span>
                  {item.xunleiUrl && (
                    <button
                      type="button"
                      onClick={() => onOpenLink(item.xunleiUrl!)}
                      className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-cyan-400 hover:underline"
                    >
                      分享链接
                      <ExternalLink className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
                {item.detail && (
                  <div
                    className="mt-0.5 truncate text-[11px] text-slate-400"
                    title={item.detail}
                  >
                    {item.detail}
                  </div>
                )}
              </div>
              <StatusBadge status={item.status} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
