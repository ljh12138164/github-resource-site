import path from 'node:path';
import { BrowserWindow } from 'electron';
import {
  EmbeddedXunleiBrowserController,
  sanitizeChromeUserAgent,
  XUNLEI_PARTITION,
  type BrowserWindowLike,
} from './xunlei-cdp-bridge.ts';

export function resolveXunleiPartitionDir(userDataDir: string): string {
  return path.join(userDataDir, 'Partitions', 'xunlei-pan');
}

export function createElectronXunleiBrowser(
  userDataDir: string,
): EmbeddedXunleiBrowserController {
  const sessionLocation = resolveXunleiPartitionDir(userDataDir);

  return new EmbeddedXunleiBrowserController({
    sessionLocation,
    createWindow: (): BrowserWindowLike => {
      const win = new BrowserWindow({
        width: 1180,
        height: 780,
        minWidth: 900,
        minHeight: 600,
        show: false,
        title: '迅雷网盘内置窗口 - OpenPick Worker',
        backgroundColor: '#0b0e14',
        webPreferences: {
          partition: XUNLEI_PARTITION,
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });

      const sanitizedUa = sanitizeChromeUserAgent(
        win.webContents.getUserAgent(),
      );
      if (sanitizedUa) {
        win.webContents.setUserAgent(sanitizedUa);
      }

      // 防止登录或分享跳转弹出游离新窗口，所有迅雷域内跳转保留在同一个内置窗口中
      win.webContents.setWindowOpenHandler(({ url }) => {
        try {
          const parsed = new URL(url);
          if (
            (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
            /(?:^|\.)xunlei\.com$/i.test(parsed.hostname)
          ) {
            void win.loadURL(parsed.href).catch(() => {});
          }
        } catch {
          // ignore malformed urls
        }
        return { action: 'deny' };
      });

      return win as unknown as BrowserWindowLike;
    },
  });
}
