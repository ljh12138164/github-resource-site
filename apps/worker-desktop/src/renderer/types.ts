import type { LogEntry } from '@openpick/worker-core/logger';

export type NavTab =
  | 'overview'
  | 'catalog'
  | 'history'
  | 'logs'
  | 'settings';


export interface MergedLogEntry extends LogEntry {
  source: 'worker';
}

export type RunActionFn = (
  key: string,
  fn: () => Promise<unknown>,
  successMsg?: string,
) => Promise<void>;
