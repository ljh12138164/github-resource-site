import type { LogEntry } from '@openpick/worker-core/logger';

export type NavTab =
  | 'overview'
  | 'catalog'
  | 'xunlei'
  | 'history'
  | 'logs'
  | 'settings';

export type LogSourceFilter = 'all' | 'worker' | 'xunlei';

export interface MergedLogEntry extends LogEntry {
  source: 'worker' | 'xunlei';
}

export type RunActionFn = (
  key: string,
  fn: () => Promise<unknown>,
  successMsg?: string,
) => Promise<void>;
