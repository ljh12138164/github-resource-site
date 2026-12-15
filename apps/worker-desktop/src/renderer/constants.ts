import {
  Compass,
  FileText,
  Package,
  Sparkles,
} from 'lucide-react';
import type {
  QueueItemStatus,
  QueueName,
  WorkerPhase,
} from '@openpick/worker-core/status';

export const WORKER_PHASE_META: Partial<Record<
  WorkerPhase,
  { label: string; badge: string }
>> = {
  starting: {
    label: '启动中',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  },
  discover: {
    label: '自动发现',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  },
  packages: {
    label: '同步安装包',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  },
  readme: {
    label: '拉取 README',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  },
  summarize: {
    label: 'AI 总结打标',
    badge: 'bg-violet-500/15 text-violet-300 border-violet-500/40',
  },
  sleeping: {
    label: '休眠待命',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  },
  stopping: {
    label: '优雅退出中',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  },
  stopped: {
    label: '已停止',
    badge: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
  },
};


export const QUEUE_META: Array<{
  key: QueueName;
  title: string;
  icon: typeof Package;
}> = [
  { key: 'discover', title: '自动发现', icon: Compass },
  { key: 'packages', title: '安装包同步', icon: Package },
  { key: 'readmes', title: 'README 补拉', icon: FileText },
  { key: 'summarize', title: 'AI 总结打标', icon: Sparkles },
];

export const STATUS_LABEL: Record<QueueItemStatus, string> = {
  pending: '待处理',
  running: '进行中',
  done: '已完成',
  skipped: '已跳过',
  failed: '失败',
};
