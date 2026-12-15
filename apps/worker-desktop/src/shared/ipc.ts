import type { Software } from '@openpick/shared/software';
import type {
  WorkerSoftwareCreateInput,
  WorkerSoftwareDetailResponse,
  WorkerSoftwareListQuery,
  WorkerSoftwareListResponse,
  WorkerSoftwarePatchInput,
} from '@openpick/shared/worker';
import type { WorkerRuntimeState } from '@openpick/worker-core/runner';
import type { InspectedGithubRepo } from '../main/catalog-client.ts';

export interface DesktopSettings {
  autoStartWorker: boolean;
  discover: boolean;
  dryRun: boolean;
  minimizeToTray: boolean;
  intervalMs: number;
  versionCheckIntervalMs: number;
}

export interface BundledEnvSummary {
  bundledAt: string;
  sourceFound: boolean;
  bundledKeyCount: number;
  bundledKeys: string[];
  siteUrl: string;
  llmUrl: string;
  flags: {
    workerToken: boolean;
    llmApiKey: boolean;
    githubToken: boolean;
  };
}

export interface DesktopPathsInfo {
  userDataDir: string;
  stateDbPath: string;
  reviewCacheDir: string;
  isPackaged: boolean;
}

export interface DesktopStateSnapshot {
  appVersion: string;
  platform: string;
  worker: WorkerRuntimeState;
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
  updateSettings: (patch: Partial<DesktopSettings>) => Promise<DesktopSettings>;
  clearLogs: () => Promise<void>;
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
