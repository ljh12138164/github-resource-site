import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  Notification,
  ipcMain,
  powerSaveBlocker,
  shell,
} from 'electron';
import started from 'electron-squirrel-startup';
import { slugSchema } from '@openpick/shared/software';
import {
  loadWorkerConfig,
  type WorkerConfig,
} from '@openpick/worker-core/config';
import { workerLogger } from '@openpick/worker-core/logger';
import { WorkerController } from '@openpick/worker-core/runner';
import { WorkerStateDb } from '@openpick/worker-core/state-db';
import { workerStatus } from '@openpick/worker-core/status';
import { XunleiSyncController } from '@openpick/worker-core/xunlei-runner';
import {
  applyBundledEnv,
  applyLocalWorkerEnv,
  enrichMacOsPath,
  getBundledEnvSummary,
} from './main/env.ts';
import {
  createCatalogSoftware,
  deleteCatalogSoftware,
  deleteCatalogSoftwarePackage,
  getCatalogSoftware,
  inspectGithubRepositoryForAdmin,
  listCatalogSoftware,
  updateCatalogSoftware,
} from './main/catalog-client.ts';
import { DesktopSettingsStore } from './main/settings.ts';
import { DesktopTrayManager } from './main/tray.ts';
import {
  createElectronXunleiBrowser,
  resolveXunleiPartitionDir,
} from './main/xunlei-browser.ts';
import type { EmbeddedXunleiBrowserController } from './main/xunlei-cdp-bridge.ts';
import type {
  DesktopPathsInfo,
  DesktopSettings,
  DesktopStateSnapshot,
} from './shared/ipc.ts';

// 启动时优先读取本机配置，其次使用构建期内置配置。
applyLocalWorkerEnv();
applyBundledEnv();
enrichMacOsPath();

// 防止偶发的异步流/网络未捕获异常在 Electron 主进程弹出阻塞式崩溃弹窗中断后台同步
process.on('uncaughtException', (error) => {
  const code = (error as NodeJS.ErrnoException)?.code;
  const msg = error instanceof Error ? error.stack || error.message : String(error);
  workerLogger.error('lifecycle', `主进程捕获未处理异常${code ? ` (${code})` : ''}: ${msg}`);
  console.error('[main/uncaughtException]', error);
});

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
  workerLogger.error('lifecycle', `主进程捕获未处理 Promise 拒绝: ${msg}`);
  console.error('[main/unhandledRejection]', reason);
});

const shouldBoot = !started && app.requestSingleInstanceLock();
if (!shouldBoot) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let xunleiBrowser: EmbeddedXunleiBrowserController | null = null;
let settingsStore: DesktopSettingsStore | null = null;
let trayManager: DesktopTrayManager | null = null;
let sharedStateDb: WorkerStateDb | null = null;
let powerBlockerId: number | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let isQuitting = false;
let shutdownStarted = false;

const workerController = new WorkerController();
const xunleiController = new XunleiSyncController();

function resolvePaths(): DesktopPathsInfo {
  const userDataDir = app.getPath('userData');
  const envDb = process.env.AI_WORKER_STATE_DB?.trim();
  const stateDbPath =
    envDb && path.isAbsolute(envDb)
      ? envDb
      : path.join(userDataDir, 'worker-state.sqlite');
  const reviewCacheDir = path.join(userDataDir, 'review-cache');
  const xunleiProfileDir = resolveXunleiPartitionDir(userDataDir);
  return {
    userDataDir,
    stateDbPath,
    reviewCacheDir,
    xunleiProfileDir,
    isPackaged: app.isPackaged,
  };
}

function buildWorkerConfig(
  settings: DesktopSettings,
  opts?: { once?: boolean },
): WorkerConfig {
  const paths = resolvePaths();
  fs.mkdirSync(paths.reviewCacheDir, { recursive: true });
  const base = loadWorkerConfig([]);
  return {
    ...base,
    once: opts?.once ?? false,
    discover: settings.discover,
    baidu: settings.baidu,
    pan123: settings.pan123,
    dryRun: settings.dryRun,
    intervalMs: settings.intervalMs,
    versionCheckIntervalMs: settings.versionCheckIntervalMs,
    baiduCheckIntervalMs: settings.baiduCheckIntervalMs,
    statusPort: 0, // 桌面应用内嵌控制台走 IPC，不开启 3810 端口
    stateDbPath: paths.stateDbPath,
    reviewOutDir: paths.reviewCacheDir,
  };
}

function getSnapshot(): DesktopStateSnapshot {
  const settings =
    settingsStore?.get() ??
    new DesktopSettingsStore(app.getPath('userData')).get();
  return {
    appVersion: app.getVersion(),
    platform: process.platform,
    worker: workerController.getState(),
    xunlei: xunleiController.getState(),
    settings,
    env: getBundledEnvSummary(),
    paths: resolvePaths(),
  };
}

function syncPowerBlocker() {
  const active =
    workerController.getState().running || xunleiController.getState().running;
  if (active && powerBlockerId === null) {
    powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!active && powerBlockerId !== null) {
    if (powerSaveBlocker.isStarted(powerBlockerId)) {
      powerSaveBlocker.stop(powerBlockerId);
    }
    powerBlockerId = null;
  }
}

function syncTray() {
  const workerState = workerController.getState();
  const xunleiState = xunleiController.getState();
  trayManager?.updateMenu({
    workerRunning: workerState.running,
    workerPhase: workerState.snapshot.phase,
    xunleiRunning: xunleiState.running,
    xunleiPhase: xunleiState.phase,
  });
}

function broadcastStateNow() {
  syncPowerBlocker();
  syncTray();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('desktop:state', getSnapshot());
}

function scheduleBroadcast() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    broadcastStateNow();
  }, 80);
}

function notifyUser(title: string, body: string) {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
}

function notifyXunleiChallenge(reason: string) {
  notifyUser(
    '迅雷登录需要人工验证',
    `检测到 ${reason}，已将内置迅雷窗口置顶，请尽快完成验证。`,
  );
}

async function ensureSharedStateDb(): Promise<WorkerStateDb | null> {
  if (sharedStateDb) return sharedStateDb;
  const paths = resolvePaths();
  try {
    sharedStateDb = await WorkerStateDb.open(paths.stateDbPath);
    workerStatus.attachStateDb(sharedStateDb);
  } catch {
    sharedStateDb = null;
  }
  return sharedStateDb;
}

async function startMainWorker(once = false) {
  if (!settingsStore) return;
  const db = await ensureSharedStateDb();
  const config = buildWorkerConfig(settingsStore.get(), { once });
  await workerController.start(config, {
    inProcessBaiduCheck: true,
    sharedStateDb: db,
  });
}

async function startXunleiSync(opts?: { once?: boolean; slugs?: string[] }) {
  if (!settingsStore) return;
  const db = await ensureSharedStateDb();
  const settings = settingsStore.get();
  const paths = resolvePaths();
  await xunleiController.start({
    once: opts?.once ?? false,
    slugs: opts?.slugs,
    publish: !settings.dryRun,
    intervalMs: settings.xunleiIntervalMs,
    stateDbPath: paths.stateDbPath,
    stateDb: db,
    browserAdapter: xunleiBrowser?.adapter,
    onChallenge: notifyXunleiChallenge,
  });
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  broadcastStateNow();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 1020,
    minHeight: 680,
    backgroundColor: '#0b0e14',
    title: 'OpenPick Worker 综合控制台',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition:
      process.platform === 'darwin' ? { x: 16, y: 15 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }

  mainWindow.on('close', (event) => {
    const minimizeToTray = settingsStore?.get().minimizeToTray ?? true;
    if (!isQuitting && process.platform === 'darwin' && minimizeToTray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('did-finish-load', () => {
    broadcastStateNow();
  });
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:getState', () => getSnapshot());
  ipcMain.handle('worker:start', () => startMainWorker(false));
  ipcMain.handle('worker:stop', () => workerController.stop());
  ipcMain.handle('worker:runOnce', () => startMainWorker(true));
  ipcMain.handle('xunlei:start', () => startXunleiSync({ once: false }));
  ipcMain.handle('xunlei:stop', () => xunleiController.stop());
  ipcMain.handle('xunlei:runOnce', () => startXunleiSync({ once: true }));
  ipcMain.handle('xunlei:runSlug', (_event, rawSlug: string) => {
    const slug = slugSchema.parse(rawSlug.trim());
    return startXunleiSync({ once: true, slugs: [slug] });
  });
  ipcMain.handle('xunlei:openWindow', async () => {
    const res = await xunleiController.openLoginWindow();
    return { alreadyRunning: res.alreadyRunning, label: res.cdpHttpBase };
  });
  ipcMain.handle('xunlei:triggerAutoLogin', () =>
    xunleiController.triggerAutoLogin(notifyXunleiChallenge),
  );
  ipcMain.handle('xunlei:cancelAutoLogin', () =>
    xunleiController.cancelAutoLogin(),
  );
  ipcMain.handle(
    'settings:update',
    (_event, patch: Partial<DesktopSettings>) => {
      const next = settingsStore!.update(patch);
      broadcastStateNow();
      return next;
    },
  );
  ipcMain.handle(
    'logs:clear',
    (_event, target: 'all' | 'worker' | 'xunlei') => {
      if (target === 'all' || target === 'worker') workerController.clearLogs();
      if (target === 'all' || target === 'xunlei') xunleiController.clearLogs();
      broadcastStateNow();
    },
  );
  ipcMain.handle('shell:openExternal', async (_event, rawUrl: string) => {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('仅允许打开 http/https 链接');
    }
    await shell.openExternal(parsed.href);
  });
  ipcMain.handle('shell:openPath', async (_event, targetPath: string) => {
    const paths = resolvePaths();
    const resolved = path.resolve(targetPath);
    const allowedRoots = [
      path.resolve(paths.userDataDir),
      path.resolve(paths.xunleiProfileDir),
      path.dirname(path.resolve(paths.stateDbPath)),
    ];
    const isAllowed = allowedRoots.some(
      (root) => resolved === root || resolved.startsWith(`${root}${path.sep}`),
    );
    if (!isAllowed) {
      throw new Error('拒绝打开非应用数据目录路径');
    }
    fs.mkdirSync(path.extname(resolved) ? path.dirname(resolved) : resolved, {
      recursive: true,
    });
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      shell.showItemInFolder(resolved);
    } else {
      await shell.openPath(resolved);
    }
  });
  ipcMain.handle('catalog:list', (_event, query) => listCatalogSoftware(query));
  ipcMain.handle('catalog:get', (_event, id: number) =>
    getCatalogSoftware(Number(id)),
  );
  ipcMain.handle('catalog:create', (_event, input) =>
    createCatalogSoftware(input, { rehostMedia: true }),
  );
  ipcMain.handle('catalog:update', (_event, id: number, patch) =>
    updateCatalogSoftware(Number(id), patch, { rehostMedia: true }),
  );
  ipcMain.handle('catalog:delete', (_event, id: number) =>
    deleteCatalogSoftware(Number(id)),
  );
  ipcMain.handle(
    'catalog:deletePackage',
    (_event, id: number, packageId: number) =>
      deleteCatalogSoftwarePackage(Number(id), Number(packageId)),
  );
  ipcMain.handle('catalog:inspectRepo', (_event, rawRepo: string) =>
    inspectGithubRepositoryForAdmin(rawRepo),
  );
}

if (shouldBoot) {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    // 开发模式下为 macOS Dock 显式设置应用图标（打包后由 Contents/Resources/icon.icns 自动接管）
    if (!app.isPackaged && process.platform === 'darwin') {
      const devIconPath = path.resolve(app.getAppPath(), 'assets/icon.png');
      if (fs.existsSync(devIconPath)) {
        app.dock?.setIcon(devIconPath);
      }
    }
    const userDataDir = app.getPath('userData');
    settingsStore = new DesktopSettingsStore(userDataDir);
    xunleiBrowser = createElectronXunleiBrowser(userDataDir);
    xunleiController.setBrowserAdapter(xunleiBrowser.adapter);
    await ensureSharedStateDb();
    registerIpcHandlers();

    workerController.subscribe(() => scheduleBroadcast());
    xunleiController.subscribe(() => scheduleBroadcast());

    trayManager = new DesktopTrayManager({
      onShowWindow: () => showMainWindow(),
      onToggleWorker: () => {
        if (workerController.getState().running) void workerController.stop();
        else void startMainWorker(false);
      },
      onToggleXunlei: () => {
        if (xunleiController.getState().running) void xunleiController.stop();
        else void startXunleiSync({ once: false });
      },
      onTriggerXunleiAutoLogin: () => {
        void xunleiController
          .triggerAutoLogin(notifyXunleiChallenge)
          .catch(() => {
            // 错误已记录到迅雷日志并同步至控制台状态
          });
      },
      onOpenXunleiWindow: () => {
        void xunleiController.openLoginWindow().catch(() => {
          // 忽略打开异常
        });
      },
      onQuit: () => {
        // 交由 before-quit 统一执行优雅停止，切勿提前短路 before-quit
        app.quit();
      },
    });
    trayManager.init();

    createWindow();

    heartbeatTimer = setInterval(() => {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        broadcastStateNow();
      }
    }, 1_000);

    const settings = settingsStore.get();
    const envSummary = getBundledEnvSummary();
    if (
      (settings.autoStartWorker || process.argv.includes('--start-worker')) &&
      (envSummary.siteUrl || process.env.DATABASE_URL)
    ) {
      void startMainWorker(false);
    }
    if (
      settings.autoStartXunlei &&
      envSummary.siteUrl &&
      envSummary.flags.workerToken
    ) {
      void startXunleiSync({ once: false });
    }

    app.on('activate', () => {
      showMainWindow();
    });
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (shutdownStarted) return;
    shutdownStarted = true;

    const xunleiState = xunleiController.getState();
    const needsStop =
      workerController.getState().running ||
      xunleiState.running ||
      xunleiState.loggingIn;

    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }

    const finalizeCleanup = () => {
      syncPowerBlocker();
      xunleiBrowser?.dispose();
      xunleiBrowser = null;
      workerController.dispose();
      xunleiController.dispose();
      if (sharedStateDb) {
        workerStatus.closeStateDb();
        sharedStateDb = null;
      }
      trayManager?.destroy();
    };

    if (!needsStop) {
      finalizeCleanup();
      return;
    }

    event.preventDefault();
    Promise.race([
      Promise.allSettled([workerController.stop(), xunleiController.stop()]),
      new Promise((resolve) => setTimeout(resolve, 8_000)),
    ]).finally(() => {
      finalizeCleanup();
      app.exit(0);
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
