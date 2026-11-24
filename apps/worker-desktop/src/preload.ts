import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopApi,
  DesktopSettings,
  DesktopStateSnapshot,
} from './shared/ipc.ts';

const desktopApi: DesktopApi = {
  getState: () => ipcRenderer.invoke('desktop:getState'),
  onStateChange: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      state: DesktopStateSnapshot,
    ) => {
      listener(state);
    };
    ipcRenderer.on('desktop:state', handler);
    return () => {
      ipcRenderer.removeListener('desktop:state', handler);
    };
  },
  startWorker: () => ipcRenderer.invoke('worker:start'),
  stopWorker: () => ipcRenderer.invoke('worker:stop'),
  runWorkerOnce: () => ipcRenderer.invoke('worker:runOnce'),
  startXunlei: () => ipcRenderer.invoke('xunlei:start'),
  stopXunlei: () => ipcRenderer.invoke('xunlei:stop'),
  runXunleiOnce: () => ipcRenderer.invoke('xunlei:runOnce'),
  runXunleiSlug: (slug: string) => ipcRenderer.invoke('xunlei:runSlug', slug),
  openXunleiWindow: () => ipcRenderer.invoke('xunlei:openWindow'),
  triggerXunleiAutoLogin: () => ipcRenderer.invoke('xunlei:triggerAutoLogin'),
  cancelXunleiAutoLogin: () => ipcRenderer.invoke('xunlei:cancelAutoLogin'),
  updateSettings: (patch: Partial<DesktopSettings>) =>
    ipcRenderer.invoke('settings:update', patch),
  clearLogs: (target: 'all' | 'worker' | 'xunlei') =>
    ipcRenderer.invoke('logs:clear', target),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  openPath: (targetPath: string) =>
    ipcRenderer.invoke('shell:openPath', targetPath),
  listCatalogSoftware: (query) => ipcRenderer.invoke('catalog:list', query),
  getCatalogSoftware: (id) => ipcRenderer.invoke('catalog:get', id),
  createCatalogSoftware: (input) => ipcRenderer.invoke('catalog:create', input),
  updateCatalogSoftware: (id, patch) =>
    ipcRenderer.invoke('catalog:update', id, patch),
  deleteCatalogSoftware: (id) => ipcRenderer.invoke('catalog:delete', id),
  deleteCatalogSoftwarePackage: (id, packageId) =>
    ipcRenderer.invoke('catalog:deletePackage', id, packageId),
  inspectGithubRepository: (rawRepo) =>
    ipcRenderer.invoke('catalog:inspectRepo', rawRepo),
};

contextBridge.exposeInMainWorld('openpickDesktop', desktopApi);
