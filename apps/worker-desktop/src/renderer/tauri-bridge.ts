import { invoke } from '@tauri-apps/api/core';
import type { DesktopApi, DesktopStateSnapshot } from '../shared/ipc.ts';

function call<T>(method: Exclude<keyof DesktopApi, 'onStateChange'>, ...args: unknown[]): Promise<T> {
  return invoke<T>('worker_request', { method, args }).catch((error: unknown) => {
    throw new Error(typeof error === 'string' ? error : 'OpenPick Worker IPC failed');
  });
}

export const tauriDesktop: DesktopApi = {
  getState: () => call('getState'),
  onStateChange(listener) {
    let stopped = false;
    let pending = false;
    const interval = setInterval(() => {
      if (pending || document.hidden) return;
      pending = true;
      void call<DesktopStateSnapshot>('getState').then((state) => {
        if (!stopped) listener(state);
      }).catch(() => {}).finally(() => { pending = false; });
    }, 1000);
    return () => { stopped = true; clearInterval(interval); };
  },
  startWorker: () => call('startWorker'),
  stopWorker: () => call('stopWorker'),
  runWorkerOnce: () => call('runWorkerOnce'),
  updateSettings: (patch) => call('updateSettings', patch),
  clearLogs: () => call('clearLogs'),
  openExternal: (url) => call('openExternal', url),
  openPath: (target) => call('openPath', target),
  listCatalogSoftware: (query) => call('listCatalogSoftware', query ?? {}),
  getCatalogSoftware: (id) => call('getCatalogSoftware', id),
  createCatalogSoftware: (input) => call('createCatalogSoftware', input),
  updateCatalogSoftware: (id, patch) => call('updateCatalogSoftware', id, patch),
  deleteCatalogSoftware: (id) => call('deleteCatalogSoftware', id),
  deleteCatalogSoftwarePackage: (id, packageId) => call('deleteCatalogSoftwarePackage', id, packageId),
  inspectGithubRepository: (repo) => call('inspectGithubRepository', repo),
};
