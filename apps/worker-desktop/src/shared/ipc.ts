import type { Software } from '@openpick/shared/software';
import type {
  WorkerSoftwareCreateInput,
  WorkerSoftwareDetailResponse,
  WorkerSoftwareListQuery,
  WorkerSoftwareListResponse,
  WorkerSoftwarePatchInput,
} from '@openpick/shared/worker';
import type { WorkerRuntimeState } from '@openpick/worker-core/runner';
import type { XunleiRuntimeState } from '@openpick/worker-core/xunlei-runner';
import type { InspectedGithubRepo } from '../main/catalog-client.ts';

export interface DesktopSettings {
  autoStartWorker: boolean;
  autoStartXunlei: boolean;
  discover: boolean;
  baidu: boolean;
  pan123: boolean;
  dryRun: boolean;
  minimizeToTray: boolean;
  intervalMs: number;
  xunleiIntervalMs: number;
  versionCheckIntervalMs: number;
  baiduCheckIntervalMs: number;
}

export interface BundledEnvSummary {
  bundledAt: string;
  sourceFound: boolean;
  bundledKeyCount: number;
  bundledKeys: string[];
  siteUrl: string;
  llmUrl: string;
  xunleiLoginTimeoutMs: number;
  xunleiPhoneMasked: string;
  pan123AccountMasked: string;
  flags: {
    workerToken: boolean;
    llmApiKey: boolean;
    githubToken: boolean;
    pan123: boolean;
    xunleiLogin: boolean;
    bypyAuth: boolean;
    baiduCookie: boolean;
  };
}

export interface DesktopPathsInfo {
  userDataDir: string;
  stateDbPath: string;
  reviewCacheDir: string;
  xunleiProfileDir: string;
  isPackaged: boolean;
}

export interface DesktopStateSnapshot {
  appVersion: string;
  platform: string;
  worker: WorkerRuntimeState;
  xunlei: XunleiRuntimeState;
  settings: DesktopSettings;
  env: BundledEnvSummary;
  paths: DesktopPathsInfo;
}

export interface DesktopApi {
  getState: () => Promise<DesktopStateSnapshot>;
  onStateChange: (
    listener: (state: DesktopStateSnapshot) => void,
  ) => () => void;
  startWorker: () => Promise<void>;
  stopWorker: () => Promise<void>;
  runWorkerOnce: () => Promise<void>;
  startXunlei: () => Promise<void>;
  stopXunlei: () => Promise<void>;
  runXunleiOnce: () => Promise<void>;
  runXunleiSlug: (slug: string) => Promise<void>;
  openXunleiWindow: () => Promise<{
    alreadyRunning: boolean;
    label: string;
  }>;
  triggerXunleiAutoLogin: () => Promise<void>;
  cancelXunleiAutoLogin: () => Promise<void>;
  updateSettings: (patch: Partial<DesktopSettings>) => Promise<DesktopSettings>;
  clearLogs: (target: 'all' | 'worker' | 'xunlei') => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  openPath: (targetPath: string) => Promise<void>;
  listCatalogSoftware: (
    query?: WorkerSoftwareListQuery,
  ) => Promise<WorkerSoftwareListResponse>;
  getCatalogSoftware: (id: number) => Promise<WorkerSoftwareDetailResponse>;
  createCatalogSoftware: (
    input: WorkerSoftwareCreateInput,
  ) => Promise<{ item: Software }>;
  updateCatalogSoftware: (
    id: number,
    patch: WorkerSoftwarePatchInput,
  ) => Promise<{ item: Software }>;
  deleteCatalogSoftware: (
    id: number,
  ) => Promise<{ ok: true; id: number; slug: string }>;
  deleteCatalogSoftwarePackage: (
    id: number,
    packageId: number,
  ) => Promise<{ ok: true; id: number; fileName: string }>;
  inspectGithubRepository: (rawRepo: string) => Promise<InspectedGithubRepo>;
}
