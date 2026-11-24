import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import type { LogSourceFilter, MergedLogEntry } from '../types.ts';

interface LogsPageProps {
  allMergedLogs: MergedLogEntry[];
  onShowToast: (msg: string) => void;
}

export function LogsPage({ allMergedLogs, onShowToast }: LogsPageProps) {
  const [logSource, setLogSource] = useState<LogSourceFilter>('all');
  const [logOnlyErrors, setLogOnlyErrors] = useState(false);
  const [logQuery, setLogQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const combinedLogs = useMemo(() => {
    return allMergedLogs
      .filter((entry) =>
        logSource === 'all' ? true : entry.source === logSource,
      )
      .filter((entry) =>
        !logOnlyErrors
          ? true
          : entry.level === 'warn' || entry.level === 'error',
      )
      .filter((entry) => {
        const q = logQuery.trim().toLowerCase();
        if (!q) return true;
        return (
          entry.message.toLowerCase().includes(q) ||
          entry.stage.toLowerCase().includes(q) ||
          (entry.meta && JSON.stringify(entry.meta).toLowerCase().includes(q))
        );
      });
  }, [allMergedLogs, logSource, logOnlyErrors, logQuery]);

  useEffect(() => {
    if (autoScroll) {
      logEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [combinedLogs.length, autoScroll]);

  return (
    <section className="flex h-full flex-col rounded-xl border border-[#242e3d] bg-[#131922] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'worker', 'xunlei'] as const).map((src) => (
            <button
              key={src}
              type="button"
              onClick={() => setLogSource(src)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                logSource === src
                  ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                  : 'border-[#242e3d] bg-[#0e131b] text-slate-400 hover:text-slate-200'
              }`}
            >
              {src === 'all'
                ? '全部'
                : src === 'worker'
                  ? '主 Worker'
                  : '迅雷同步'}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setLogOnlyErrors((v) => !v)}
            className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
              logOnlyErrors
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                : 'border-[#242e3d] bg-[#0e131b] text-slate-400 hover:text-slate-200'
            }`}
          >
            仅警告/错误
          </button>
          <input
            value={logQuery}
            onChange={(e) => setLogQuery(e.target.value)}
            placeholder="过滤关键词..."
            className="rounded-lg border border-[#242e3d] bg-[#0e131b] px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoScroll((v) => !v)}
            className="rounded-lg border border-[#242e3d] bg-[#0e131b] px-2.5 py-1 text-xs text-slate-300 hover:border-sky-500/50"
          >
            {autoScroll ? '自动滚动：开' : '自动滚动：关'}
          </button>
          <button
            type="button"
            onClick={() => {
              const text = combinedLogs
                .map((e) => `[${e.ts}] [${e.stage}/${e.level}] ${e.message}`)
                .join('\n');
              void navigator.clipboard.writeText(text);
              onShowToast('已复制当前日志到剪贴板');
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-[#242e3d] bg-[#0e131b] px-2.5 py-1 text-xs text-slate-300 hover:border-sky-500/50"
          >
            <Copy className="h-3 w-3" />
            复制
          </button>
          <button
            type="button"
            onClick={() => void window.openpickDesktop.clearLogs(logSource)}
            className="inline-flex items-center gap-1 rounded-lg border border-[#242e3d] bg-[#0e131b] px-2.5 py-1 text-xs text-slate-300 hover:border-rose-500/50"
          >
            <Trash2 className="h-3 w-3" />
            清空
          </button>
        </div>
      </div>

      <div className="font-mono-code min-h-0 flex-1 overflow-auto rounded-lg border border-[#1d2532] bg-[#080b10] p-3 text-[11px] leading-relaxed">
        {combinedLogs.length === 0 ? (
          <div className="py-8 text-center text-slate-500">暂无匹配日志</div>
        ) : (
          combinedLogs.map((entry, idx) => {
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
                    entry.source === 'xunlei' ? 'text-cyan-400' : 'text-sky-400'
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
        <div ref={logEndRef} />
      </div>
    </section>
  );
}
