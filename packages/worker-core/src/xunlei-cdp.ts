/**
 * 迅雷网盘自动化标准 CDP 传输抽象层：
 * - CLI 模式通过外部 Chrome WebSocket CDP (`createWebSocketCdpTransport`) 实现
 * - Electron 桌面端通过内置 BrowserWindow (`partition: 'persist:xunlei-pan'`) 的 `webContents.debugger` 实现
 * 从而让自动上传、自动创建分享链接、自动填表登录与人工验证码接管共用同一个浏览器会话。
 */

export type CdpEventListener = (method: string, params: Record<string, unknown>) => void;

export type CdpDomain = "Runtime" | "DOM" | "Network" | "Page";

export interface CdpTransport {
  /** 可读标识，用于日志与状态提示 */
  readonly label: string;
  sendCommand(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  onEvent(listener: CdpEventListener): () => void;
  close(): void | Promise<void>;
}

export interface ExecutionContextInfo {
  id: number;
  origin: string;
  name: string;
  auxData?: {
    isDefault?: boolean;
    frameId?: string;
  };
}

export type XunleiBrowserMode = "electron-embedded" | "chrome-cdp";

export interface XunleiBrowserSession {
  transport: CdpTransport;
  label: string;
  bringToFront?: () => Promise<void>;
  /** 释放本次 CDP 会话句柄（桌面端仅断开 debugger 订阅，不销毁持久化窗口） */
  release?: () => void | Promise<void>;
}

export interface XunleiBrowserAdapter {
  readonly mode: XunleiBrowserMode;
  readonly sessionLocation: string;
  connectPage: (opts?: { visible?: boolean }) => Promise<XunleiBrowserSession>;
  showWindow: () => Promise<{ alreadyRunning: boolean; label: string }>;
  bringToFront: () => Promise<void>;
}

export class XunleiCdpClient {
  private readonly transport: CdpTransport;
  private readonly contexts = new Map<number, ExecutionContextInfo>();
  private readonly offInternal: () => void;
  private closed = false;

  constructor(transport: CdpTransport) {
    this.transport = transport;
    this.offInternal = transport.onEvent((method, params) => {
      if (method === "Runtime.executionContextCreated") {
        const ctx = params.context as ExecutionContextInfo | undefined;
        if (ctx && typeof ctx.id === "number") {
          this.contexts.set(ctx.id, ctx);
        }
      } else if (method === "Runtime.executionContextDestroyed") {
        const ctxId = params.executionContextId as number | undefined;
        if (typeof ctxId === "number") {
          this.contexts.delete(ctxId);
        }
      } else if (method === "Runtime.executionContextsCleared") {
        this.contexts.clear();
      }
    });
  }

  get label(): string {
    return this.transport.label;
  }

  async enableDomains(domains: CdpDomain[]): Promise<void> {
    for (const domain of domains) {
      await this.call(`${domain}.enable`);
    }
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new Error("CDP 客户端已关闭"));
    }
    return this.transport.sendCommand(method, params);
  }

  onEvent(listener: CdpEventListener): () => void {
    return this.transport.onEvent(listener);
  }

  getDefaultContextIds(): number[] {
    return [...this.contexts.values()]
      .filter((c) => c.auxData?.isDefault !== false)
      .map((c) => c.id);
  }

  async eval<T>(expression: string, contextId?: number): Promise<T> {
    const params: Record<string, unknown> = {
      expression,
      returnByValue: true,
      awaitPromise: true,
    };
    if (contextId !== undefined) {
      params.contextId = contextId;
    }
    const res = await this.call("Runtime.evaluate", params);
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails as {
        exception?: { description?: string };
        text?: string;
      };
      throw new Error(desc.exception?.description || desc.text || "页面脚本执行异常");
    }
    return (res.result as { value?: T } | undefined)?.value as T;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.offInternal();
    this.contexts.clear();
    try {
      void this.transport.close();
    } catch {
      // ignore
    }
  }
}

interface RawCdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

/**
 * 标准 WebSocket CDP 传输实现（供外部持久化 Chrome CLI 模式使用）。
 */
export async function createWebSocketCdpTransport(wsUrl: string, label = wsUrl): Promise<CdpTransport> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error(`无法连接 DevTools: ${wsUrl}`)), { once: true });
  });

  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  const eventListeners = new Set<CdpEventListener>();

  ws.addEventListener("message", (event) => {
    let msg: RawCdpMessage;
    try {
      msg = JSON.parse(String(event.data)) as RawCdpMessage;
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
      else entry.resolve(msg.result ?? {});
      return;
    }
    if (msg.method) {
      const params = msg.params ?? {};
      for (const fn of eventListeners) {
        try {
          fn(msg.method, params);
        } catch {
          // ignore listener error
        }
      }
    }
  });

  ws.addEventListener("close", () => {
    for (const { reject } of pending.values()) {
      reject(new Error("浏览器 DevTools 连接已关闭"));
    }
    pending.clear();
  });

  return {
    label,
    sendCommand(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
      return new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) {
          reject(new Error("浏览器连接未打开"));
          return;
        }
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    onEvent(listener: CdpEventListener): () => void {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    close(): void {
      eventListeners.clear();
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // ignore
      }
    },
  };
}
