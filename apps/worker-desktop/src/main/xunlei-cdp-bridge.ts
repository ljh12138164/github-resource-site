import type {
  CdpEventListener,
  CdpTransport,
  XunleiBrowserAdapter,
  XunleiBrowserSession,
} from '@openpick/worker-core/xunlei-cdp';

export const XUNLEI_PARTITION = 'persist:xunlei-pan';
export const XUNLEI_HOME_URL = 'https://pan.xunlei.com/';
export const XUNLEI_EMBEDDED_LABEL = `electron:${XUNLEI_PARTITION}`;

export interface DebuggerLike {
  attach(protocolVersion?: string): void;
  detach(): void;
  isAttached(): boolean;
  sendCommand(method: string, commandParams?: unknown): Promise<unknown>;
  on(
    event: 'message',
    listener: (
      event: unknown,
      method: string,
      params: Record<string, unknown>,
    ) => void,
  ): unknown;
  on(
    event: 'detach',
    listener: (event: unknown, reason: string) => void,
  ): unknown;
  removeListener(
    event: 'message',
    listener: (
      event: unknown,
      method: string,
      params: Record<string, unknown>,
    ) => void,
  ): unknown;
  removeListener(
    event: 'detach',
    listener: (event: unknown, reason: string) => void,
  ): unknown;
}

export interface WebContentsLike {
  debugger: DebuggerLike;
  getURL(): string;
  isLoading(): boolean;
  once(
    event: 'did-finish-load' | 'dom-ready' | 'did-fail-load',
    listener: () => void,
  ): unknown;
  removeListener(
    event: 'did-finish-load' | 'dom-ready' | 'did-fail-load',
    listener: () => void,
  ): unknown;
}

export interface BrowserWindowLike {
  webContents: WebContentsLike;
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  hide(): void;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  on(
    event: 'close',
    listener: (event: { preventDefault(): void }) => void,
  ): unknown;
  on(event: 'closed', listener: () => void): unknown;
}

/**
 * 去掉 Electron / 应用名标识，保留真实 Chromium 内核版本，避免网盘登录与风控页面误判环境。
 */
export function sanitizeChromeUserAgent(userAgent: string): string {
  return userAgent
    .replace(/\s+Electron\/[^\s]+/gi, '')
    .replace(/\s+OpenPick[\w-]*\/[^\s]+/gi, '')
    .replace(/\s+worker-desktop\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface EmbeddedXunleiBrowserOptions {
  sessionLocation: string;
  createWindow: () => BrowserWindowLike;
  initialLoadTimeoutMs?: number;
}

/**
 * 管理桌面端唯一的 Electron 内置持久化迅雷 BrowserWindow：
 * - 平时后台隐藏运行（show: false），关闭按钮仅 hide() 不销毁
 * - 自动上传、自动创建分享链接、自动填表登录、以及人工点击/验证码置顶全部共用同一个 BrowserWindow 与 persist:xunlei-pan 会话
 * - 通过 Electron 原生 webContents.debugger (CDP 1.3) 实现标准 CdpTransport，彻底摆脱外部 Chrome / 9229 端口 / osascript
 */
export class EmbeddedXunleiBrowserController {
  private readonly sessionLocation: string;
  private readonly createWindow: () => BrowserWindowLike;
  private readonly initialLoadTimeoutMs: number;
  private win: BrowserWindowLike | null = null;
  private pendingCreate: Promise<BrowserWindowLike> | null = null;
  private activeTransports = 0;
  private isDisposing = false;

  readonly adapter: XunleiBrowserAdapter;

  constructor(options: EmbeddedXunleiBrowserOptions) {
    this.sessionLocation = options.sessionLocation;
    this.createWindow = options.createWindow;
    this.initialLoadTimeoutMs = options.initialLoadTimeoutMs ?? 12_000;

    this.adapter = {
      mode: 'electron-embedded',
      sessionLocation: this.sessionLocation,
      connectPage: (opts) => this.connectPage(opts),
      showWindow: () => this.showWindow(),
      bringToFront: () => this.bringToFront(),
    };
  }

  hasLiveWindow(): boolean {
    return Boolean(this.win && !this.win.isDestroyed());
  }

  getActiveTransportCount(): number {
    return this.activeTransports;
  }

  private waitForInitialPageReady(win: BrowserWindowLike): Promise<void> {
    if (win.isDestroyed()) return Promise.resolve();
    const wc = win.webContents;
    if (!wc.isLoading() && wc.getURL().startsWith('https://')) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        wc.removeListener('did-finish-load', done);
        wc.removeListener('dom-ready', done);
        wc.removeListener('did-fail-load', done);
        resolve();
      };
      const timer = setTimeout(done, this.initialLoadTimeoutMs);
      wc.once('did-finish-load', done);
      wc.once('dom-ready', done);
      wc.once('did-fail-load', done);
    });
  }

  private async ensureWindow(opts?: {
    show?: boolean;
  }): Promise<{ win: BrowserWindowLike; alreadyRunning: boolean }> {
    if (this.isDisposing) {
      throw new Error('应用正在退出，无法打开内置迅雷窗口');
    }

    if (this.win && !this.win.isDestroyed()) {
      if (opts?.show) {
        this.revealWindow(this.win);
      }
      return { win: this.win, alreadyRunning: true };
    }

    if (this.pendingCreate) {
      const existing = await this.pendingCreate;
      if (opts?.show && !existing.isDestroyed()) {
        this.revealWindow(existing);
      }
      return { win: existing, alreadyRunning: true };
    }

    const creating = (async () => {
      const win = this.createWindow();
      this.win = win;

      win.on('close', (event) => {
        // 非退出状态下关闭按钮仅隐藏窗口，严禁销毁持久化会话或中断后台上传/自动登录
        if (!this.isDisposing) {
          event.preventDefault();
          win.hide();
        }
      });

      win.on('closed', () => {
        if (this.win === win) {
          this.win = null;
          this.activeTransports = 0;
        }
      });

      if (opts?.show) {
        this.revealWindow(win);
      }

      const loadPromise = win.loadURL(XUNLEI_HOME_URL).catch(() => {
        // 首次网络抖动时不阻止后续 CDP 导航重试
      });
      await Promise.race([
        Promise.all([loadPromise, this.waitForInitialPageReady(win)]),
        new Promise<void>((resolve) =>
          setTimeout(resolve, this.initialLoadTimeoutMs),
        ),
      ]);

      return win;
    })();

    this.pendingCreate = creating;
    try {
      const win = await creating;
      return { win, alreadyRunning: false };
    } finally {
      if (this.pendingCreate === creating) {
        this.pendingCreate = null;
      }
    }
  }

  private revealWindow(win: BrowserWindowLike) {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
  }

  async showWindow(): Promise<{ alreadyRunning: boolean; label: string }> {
    const { win, alreadyRunning } = await this.ensureWindow({ show: true });
    if (!win.isDestroyed()) {
      const currentUrl = win.webContents.getURL();
      if (!currentUrl || currentUrl === 'about:blank') {
        void win.loadURL(XUNLEI_HOME_URL).catch(() => {});
      }
      this.revealWindow(win);
    }
    return { alreadyRunning, label: XUNLEI_EMBEDDED_LABEL };
  }

  async bringToFront(): Promise<void> {
    await this.showWindow();
  }

  async connectPage(opts?: {
    visible?: boolean;
  }): Promise<XunleiBrowserSession> {
    const { win } = await this.ensureWindow({ show: opts?.visible ?? false });
    if (win.isDestroyed()) {
      throw new Error('内置迅雷窗口已关闭，无法附加 CDP 调试器');
    }

    const wc = win.webContents;
    const currentUrl = wc.getURL();
    if (!currentUrl || currentUrl === 'about:blank') {
      await win.loadURL(XUNLEI_HOME_URL).catch(() => {});
      await this.waitForInitialPageReady(win);
    }

    const dbg = wc.debugger;
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
    }
    this.activeTransports++;

    const listeners = new Set<CdpEventListener>();
    const enabledDomains = new Set<string>();
    let released = false;

    const onDebuggerMessage = (
      _event: unknown,
      method: string,
      params: Record<string, unknown>,
    ) => {
      const payload = params ?? {};
      for (const fn of listeners) {
        try {
          fn(method, payload);
        } catch {
          // ignore listener errors
        }
      }
    };

    const onDebuggerDetach = () => {
      // 保留事件订阅列表，以便后续 sendCommand 自动重新 attach('1.3') 后无感恢复事件推送
      if (released) {
        listeners.clear();
      }
    };

    dbg.on('message', onDebuggerMessage);
    dbg.on('detach', onDebuggerDetach);

    const ensureAttached = async (): Promise<void> => {
      if (dbg.isAttached()) return;
      if (released || win.isDestroyed()) {
        throw new Error('内置迅雷窗口 CDP 连接已关闭');
      }
      dbg.attach('1.3');
      for (const domainEnableMethod of enabledDomains) {
        await dbg.sendCommand(domainEnableMethod, {}).catch(() => {});
      }
    };

    const release = () => {
      if (released) return;
      released = true;
      listeners.clear();
      enabledDomains.clear();
      if (!win.isDestroyed()) {
        dbg.removeListener('message', onDebuggerMessage);
        dbg.removeListener('detach', onDebuggerDetach);
      }
      this.activeTransports = Math.max(0, this.activeTransports - 1);
      if (
        this.activeTransports === 0 &&
        !win.isDestroyed() &&
        dbg.isAttached()
      ) {
        try {
          dbg.detach();
        } catch {
          // ignore detach errors
        }
      }
    };

    const transport: CdpTransport = {
      label: XUNLEI_EMBEDDED_LABEL,
      async sendCommand(
        method: string,
        params: Record<string, unknown> = {},
      ): Promise<Record<string, unknown>> {
        if (released || win.isDestroyed()) {
          throw new Error('内置迅雷窗口 CDP 连接已关闭');
        }
        await ensureAttached();
        const res = await dbg.sendCommand(method, params);
        if (method.endsWith('.enable')) {
          enabledDomains.add(method);
        }
        return (res && typeof res === 'object' ? res : {}) as Record<
          string,
          unknown
        >;
      },
      onEvent(listener: CdpEventListener): () => void {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      close(): void {
        release();
      },
    };

    return {
      transport,
      label: XUNLEI_EMBEDDED_LABEL,
      bringToFront: () => this.bringToFront(),
      release,
    };
  }

  dispose(): void {
    this.isDisposing = true;
    const win = this.win;
    this.win = null;
    this.activeTransports = 0;
    if (win && !win.isDestroyed()) {
      try {
        if (win.webContents.debugger.isAttached()) {
          win.webContents.debugger.detach();
        }
      } catch {
        // ignore
      }
      win.destroy();
    }
  }
}
