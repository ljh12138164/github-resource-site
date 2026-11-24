import {
  CloudUpload,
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
import type {
  XunleiAuthState,
  XunleiPhase,
} from '@openpick/worker-core/xunlei-runner';

export const WORKER_PHASE_META: Record<
  WorkerPhase,
  { label: string; badge: string }
> = {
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
  baidu: {
    label: '百度网盘上传',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  },
  pan123: {
    label: '123云盘上传',
    badge: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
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

export const XUNLEI_PHASE_META: Record<
  XunleiPhase,
  { label: string; badge: string }
> = {
  idle: {
    label: '待命',
    badge: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
  },
  running: {
    label: '上传/同步中',
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
  },
  sleeping: {
    label: '休眠等待',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  },
  stopping: {
    label: '停止中',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  },
  stopped: {
    label: '已停止',
    badge: 'bg-slate-500/15 text-slate-300 border-slate-500/35',
  },
  failed: {
    label: '异常已停止',
    badge: 'bg-rose-500/15 text-rose-300 border-rose-500/45',
  },
};

export const XUNLEI_AUTH_META: Record<
  XunleiAuthState,
  { label: string; cls: string }
> = {
  idle: { label: '未检查', cls: 'text-slate-400' },
  checking: { label: '检查中', cls: 'text-sky-300' },
  logged_in: { label: '已登录', cls: 'text-emerald-400' },
  recovering: { label: '自动登录恢复中', cls: 'text-amber-300' },
  challenge: { label: '等待人工验证', cls: 'text-rose-300' },
  error: { label: '鉴权异常', cls: 'text-rose-400' },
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
  { key: 'baidu', title: '百度网盘上传', icon: CloudUpload },
  { key: 'pan123', title: '123云盘上传', icon: CloudUpload },
];

export const STATUS_LABEL: Record<QueueItemStatus, string> = {
  pending: '待处理',
  running: '进行中',
  done: '已完成',
  skipped: '已跳过',
  failed: '失败',
};
