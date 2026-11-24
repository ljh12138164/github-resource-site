import { Menu, Tray, nativeImage } from 'electron';
import { createTrayIconPngBuffer } from './tray-icon.ts';

export interface TrayHandlers {
  onShowWindow: () => void;
  onToggleWorker: () => void;
  onToggleXunlei: () => void;
  onTriggerXunleiAutoLogin: () => void;
  onOpenXunleiWindow: () => void;
  onQuit: () => void;
}

export class DesktopTrayManager {
  private tray: Tray | null = null;
  private readonly handlers: TrayHandlers;

  constructor(handlers: TrayHandlers) {
    this.handlers = handlers;
  }

  init() {
    if (this.tray) return;
    const icon = nativeImage.createEmpty();
    icon.addRepresentation({
      scaleFactor: 1,
      width: 18,
      height: 18,
      buffer: createTrayIconPngBuffer(18),
    });
    icon.addRepresentation({
      scaleFactor: 2,
      width: 18,
      height: 18,
      buffer: createTrayIconPngBuffer(36),
    });
    if (process.platform === 'darwin') {
      icon.setTemplateImage(true);
    }
    this.tray = new Tray(icon);
    this.tray.setToolTip('OpenPick Worker');
    this.tray.on('double-click', () => this.handlers.onShowWindow());
    this.updateMenu({
      workerRunning: false,
      workerPhase: 'stopped',
      xunleiRunning: false,
      xunleiPhase: 'stopped',
    });
  }

  updateMenu(status: {
    workerRunning: boolean;
    workerPhase: string;
    xunleiRunning: boolean;
    xunleiPhase: string;
  }) {
    if (!this.tray) return;
    const menu = Menu.buildFromTemplate([
      {
        label: '打开 OpenPick 综合控制台',
        click: () => this.handlers.onShowWindow(),
      },
      { type: 'separator' },
      {
        label: `主 Worker：${status.workerRunning ? `运行中 (${status.workerPhase})` : '已停止'}`,
        enabled: false,
      },
      {
        label: status.workerRunning ? '停止主 Worker' : '启动主 Worker',
        click: () => this.handlers.onToggleWorker(),
      },
      { type: 'separator' },
      {
        label: `迅雷同步：${status.xunleiRunning ? `运行中 (${status.xunleiPhase})` : '已停止'}`,
        enabled: false,
      },
      {
        label: status.xunleiRunning ? '停止迅雷同步' : '启动迅雷同步',
        click: () => this.handlers.onToggleXunlei(),
      },
      {
        label: '触发迅雷自动登录',
        click: () => this.handlers.onTriggerXunleiAutoLogin(),
      },
      {
        label: '打开内置迅雷窗口',
        click: () => this.handlers.onOpenXunleiWindow(),
      },
      { type: 'separator' },
      {
        label: '安全退出 OpenPick Worker',
        click: () => this.handlers.onQuit(),
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  destroy() {
    this.tray?.destroy();
    this.tray = null;
  }
}
