/**
 * 进程内迅雷同浏览器 CDP 自动登录恢复器：
 * - 严格复用上传任务正在使用的同一个浏览器实例（Electron 桌面端复用内置持久化 BrowserWindow，CLI 模式复用外部 Chrome CDP）
 * - 使用环境变量（或打包内置环境变量）中的 XUNLEI_LOGIN_PHONE / XUNLEI_LOGIN_PASSWORD 自动填表登录
 * - 严禁尝试绕过任何滑块/拼图/图形验证码/短信验证：检测到人机验证时将同一个浏览器窗口置顶并回调通知用户手动处理
 */

import { execFile } from "node:child_process";
import {
  createWebSocketCdpTransport,
  XunleiCdpClient,
  type XunleiBrowserAdapter,
  type XunleiBrowserSession,
} from "./xunlei-cdp.ts";

const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_SUBMIT_RETRY_DELAY_MS = 5_000;
const DEFAULT_CDP_PORT = 9229;

/**
 * 仅用于 CLI 外部 Chrome 模式：在 macOS 上将监听指定 CDP 端口的持久化 Chrome 进程窗口置顶。
 * Electron 桌面端使用内置 BrowserWindow.show()+focus()，绝不调用此函数或 osascript。
 */
export async function bringXunleiChromeToFrontOnMac(cdpHttpBase: string): Promise<void> {
  if (process.platform !== "darwin") return;
  let port = DEFAULT_CDP_PORT;
  try {
    const parsed = new URL(cdpHttpBase);
    const p = Number(parsed.port);
    if (Number.isFinite(p) && p > 0 && p <= 65535) port = p;
  } catch {
    // keep default
  }

  const pids = await new Promise<number[]>((resolve) => {
    execFile(
      "/usr/sbin/lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { timeout: 2_000, encoding: "utf8" },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([]);
          return;
        }
        const parsed = stdout
          .split(/\s+/)
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0);
        resolve(parsed);
      },
    );
  });

  const targetPid = pids[0];
  if (!targetPid) return;

  await new Promise<void>((resolve) => {
    execFile(
      "/usr/bin/osascript",
      [
        "-e",
        `tell application "System Events" to set frontmost of (first process whose unix id is ${targetPid}) to true`,
      ],
      { timeout: 2_000 },
      () => resolve(),
    );
  });
}

interface CdpPageTarget {
  type: string;
  url: string;
  title?: string;
  webSocketDebuggerUrl?: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function resolveSameBrowserWsUrl(cdpHttpBase: string): Promise<{ wsUrl: string; targetUrl: string }> {
  const res = await fetch(`${cdpHttpBase}/json/list`, { signal: AbortSignal.timeout(5_000) });
  if (!res.ok) {
    throw new Error(`CDP /json/list 返回 HTTP ${res.status}`);
  }
  const targets = (await res.json()) as CdpPageTarget[];
  const panTarget =
    targets.find((t) => t.type === "page" && t.url.includes("pan.xunlei.com") && t.webSocketDebuggerUrl) ??
    targets.find((t) => t.type === "page" && t.url.includes("xunlei.com") && t.webSocketDebuggerUrl) ??
    targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
  if (!panTarget?.webSocketDebuggerUrl) {
    throw new Error(`在 ${cdpHttpBase} 上未找到可用的页面标签`);
  }
  return { wsUrl: panTarget.webSocketDebuggerUrl, targetUrl: panTarget.url };
}

interface PanAuthState {
  href: string;
  loggedIn: boolean;
  hasChallenge: boolean;
  challengeReason: string;
}

async function readPanAuthState(cdp: XunleiCdpClient): Promise<PanAuthState> {
  return cdp.eval<PanAuthState>(`(() => {
    const href = location.href;
    const text = (document.body?.innerText || "").slice(0, 4000);
    const hasFileList = Boolean(
      document.querySelector(".td-breadcrumb__text") ||
      document.querySelector("li.normal-item") ||
      document.querySelector('[class*="SourceList"]') ||
      document.querySelector('a.xlp-mac-share'),
    );
    const hasLoginUi = Boolean(
      document.querySelector('iframe[src*="login"], iframe[src*="xlgateway"], [class*="login-dialog"], [class*="xl-login"]') ||
      /(?:扫码登录|密码登录|短信登录|手机号登录|微信登录|立即登录|账号登录)/.test(text),
    );
    const hasChallenge =
      /(?:滑块|向右滑动|安全验证|拼图验证|行为验证|图形验证码|短信验证码|获取验证码|请输入验证码|人机验证)/.test(text) ||
      Boolean(document.querySelector('[class*="captcha"], [id*="captcha"], iframe[src*="captcha"], [class*="geetest"], [class*="yidun"]'));
    let challengeReason = "";
    if (hasChallenge) {
      const m = text.match(/(?:滑块|向右滑动|安全验证|拼图验证|行为验证|图形验证码|短信验证码|人机验证)/);
      challengeReason = m ? m[0] : "人机/安全验证";
    }
    const loggedIn = href.startsWith("https://pan.xunlei.com/") && !href.includes("/login") && hasFileList && !hasLoginUi && !hasChallenge;
    return { href, loggedIn, hasChallenge, challengeReason };
  })()`);
}

async function attemptPasswordLoginAcrossFrames(
  cdp: XunleiCdpClient,
  phone: string,
  password: string,
): Promise<{ action: "submitted" | "switched_tab" | "opened_login" | "waiting" | "credential_error"; detail: string }> {
  const ctxIds = cdp.getDefaultContextIds();
  const candidates: Array<number | undefined> = ctxIds.length > 0 ? ctxIds : [undefined];

  for (const ctxId of candidates) {
    try {
      const errText = await cdp.eval<string>(
        `(() => {
          const text = (document.body?.innerText || "").slice(0, 3000);
          const m = text.match(/(?:密码错误|账号或密码错误|账号不存在|手机号格式不正确|密码不正确|登录频繁|账号异常)/);
          return m ? m[0] : "";
        })()`,
        ctxId,
      );
      if (errText) {
        return { action: "credential_error", detail: `迅雷登录页提示：${errText}` };
      }
    } catch {
      // ignore closed frame contexts
    }
  }

  for (const ctxId of candidates) {
    try {
      const result = await cdp.eval<{ submitted: boolean; detail: string }>(
        `(() => {
          const isVisible = (el) => {
            if (!el) return false;
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 10 && rect.height > 10;
          };
          const setNativeValue = (input, val) => {
            const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
            input.focus();
            if (proto && proto.set) proto.set.call(input, val);
            else input.value = val;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
            input.dispatchEvent(new Event("blur", { bubbles: true }));
          };

          const inputs = [...document.querySelectorAll("input")].filter(isVisible);
          const passInput = inputs.find((i) => i.type === "password" || /密码|password/i.test(i.placeholder || i.name || ""));
          const userInput = inputs.find((i) =>
            i !== passInput &&
            (i.type === "text" || i.type === "tel" || i.type === "email" || !i.type) &&
            /手机|账号|邮箱|phone|account|user/i.test((i.placeholder || "") + " " + (i.name || "") + " " + (i.id || "")),
          ) || inputs.find((i) => i !== passInput && (i.type === "text" || i.type === "tel"));

          if (!passInput || !userInput) {
            return { submitted: false, detail: "" };
          }

          setNativeValue(userInput, ${JSON.stringify(phone)});
          setNativeValue(passInput, ${JSON.stringify(password)});

          for (const cb of [...document.querySelectorAll('input[type="checkbox"]')].filter((el) => !el.checked)) {
            const parentText = (cb.closest("label, div, p")?.textContent || "");
            if (/协议|隐私|同意|条款/.test(parentText)) {
              cb.click();
            }
          }
          for (const customCb of [...document.querySelectorAll('[class*="checkbox"], [role="checkbox"]')]) {
            if (!isVisible(customCb)) continue;
            const parentText = (customCb.closest("label, div, p")?.textContent || "");
            if (/协议|隐私|同意|条款/.test(parentText) && !/checked|active|selected/i.test(customCb.className || "")) {
              customCb.click();
            }
          }

          const buttons = [...document.querySelectorAll('button, [role="button"], input[type="submit"], a')].filter(isVisible);
          const submitBtn = buttons.find((b) => {
            const label = ((b.textContent || b.value || "").trim()).replace(/\\s+/g, "");
            return /^(?:登录|立即登录|安全登录|账号登录)$/.test(label);
          });
          if (!submitBtn) {
            return { submitted: false, detail: "已填入账号密码但未找到登录提交按钮" };
          }
          submitBtn.click();
          return { submitted: true, detail: "已在同浏览器中提交迅雷账号密码登录" };
        })()`,
        ctxId,
      );
      if (result.submitted) {
        return { action: "submitted", detail: result.detail };
      }
    } catch {
      // ignore inaccessible frame contexts
    }
  }

  for (const ctxId of candidates) {
    try {
      const switched = await cdp.eval<string>(
        `(() => {
          const isVisible = (el) => {
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 10 && rect.height > 10;
          };
          const tab = [...document.querySelectorAll('button, a, span, div, li')]
            .filter(isVisible)
            .find((el) => {
              const t = (el.textContent || "").trim().replace(/\\s+/g, "");
              return /^(?:密码登录|账号密码登录|账号登录|手机密码登录)$/.test(t) && el.children.length === 0;
            });
          if (tab) {
            tab.click();
            return (tab.textContent || "").trim();
          }
          return "";
        })()`,
        ctxId,
      );
      if (switched) return { action: "switched_tab", detail: `已切换到「${switched}」` };
    } catch {
      // ignore
    }
  }

  for (const ctxId of candidates) {
    try {
      const opened = await cdp.eval<string>(
        `(() => {
          const isVisible = (el) => Boolean(el && el.offsetParent !== null);
          const btn = [...document.querySelectorAll('button, a, [role="button"]')]
            .find((el) => {
              if (!isVisible(el)) return false;
              const t = (el.textContent || "").trim().replace(/\\s+/g, "");
              return /^(?:登录|立即登录|去登录|登录\\/注册)$/.test(t);
            });
          if (btn) {
            btn.click();
            return (btn.textContent || "").trim();
          }
          return "";
        })()`,
        ctxId,
      );
      if (opened) return { action: "opened_login", detail: `已点击登录入口「${opened}」` };
    } catch {
      // ignore
    }
  }

  return { action: "waiting", detail: "等待登录界面渲染" };
}

export interface SameBrowserXunleiLoginOptions {
  /** 外部 Chrome WebSocket CDP 模式地址（当未传入 browserAdapter 时必填） */
  cdpHttpBase?: string;
  /** 桌面端内置浏览器适配器（传入时完全复用同一个 Electron BrowserWindow，绝不依赖外部 Chrome/9229/osascript） */
  browserAdapter?: XunleiBrowserAdapter;
  timeoutMs: number;
  phone?: string;
  password?: string;
  pollIntervalMs?: number;
  submitRetryDelayMs?: number;
  isStopping: () => boolean;
  onLog?: (level: "info" | "warn" | "error", message: string) => void;
  onChallenge?: (reason: string) => void;
}

/**
 * 在当前上传任务对应的同一个浏览器实例内自动完成迅雷网盘登录恢复；
 * 绝不新建浏览器、绝不关闭目标浏览器、绝不绕过验证码。
 */
export async function recoverXunleiLoginOnSameBrowser(opts: SameBrowserXunleiLoginOptions): Promise<void> {
  const log = opts.onLog ?? ((level, msg) => console.error(`[xunlei-auto-login/${level}] ${msg}`));
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const submitRetryDelayMs = opts.submitRetryDelayMs ?? DEFAULT_SUBMIT_RETRY_DELAY_MS;
  const isEmbeddedElectron = opts.browserAdapter?.mode === "electron-embedded";

  let session: XunleiBrowserSession | null = null;
  let cdp: XunleiCdpClient;
  let browserLabel: string;
  let bringWindowToFront: () => Promise<void>;

  if (opts.browserAdapter) {
    session = await opts.browserAdapter.connectPage();
    cdp = new XunleiCdpClient(session.transport);
    await cdp.enableDomains(["Page", "DOM", "Runtime"]);
    browserLabel = session.label;
    bringWindowToFront = async () => {
      if (session?.bringToFront) {
        await session.bringToFront();
      } else {
        await opts.browserAdapter!.bringToFront();
      }
    };
  } else {
    const cdpHttpBase = opts.cdpHttpBase?.trim();
    if (!cdpHttpBase) {
      throw new Error("缺少 cdpHttpBase 或 browserAdapter，无法执行同浏览器登录");
    }
    const target = await resolveSameBrowserWsUrl(cdpHttpBase);
    const transport = await createWebSocketCdpTransport(target.wsUrl, cdpHttpBase);
    cdp = new XunleiCdpClient(transport);
    await cdp.enableDomains(["Page", "DOM", "Runtime"]);
    browserLabel = cdpHttpBase;
    bringWindowToFront = async () => {
      await cdp.call("Page.bringToFront").catch(() => {});
      await bringXunleiChromeToFrontOnMac(cdpHttpBase).catch(() => {});
    };
  }

  try {
    // CLI 外部 Chrome 模式保持原有自动置顶行为；Electron 内置模式平时静默后台运行，仅遇验证码或用户主动点击时置顶
    if (!isEmbeddedElectron) {
      await bringWindowToFront().catch(() => {});
    }

    let state = await readPanAuthState(cdp);
    if (state.loggedIn) {
      log("info", `同一个浏览器 (${browserLabel}) 已处于迅雷网盘已登录状态，无需重新登录。`);
      return;
    }

    const phone = (opts.phone ?? process.env.XUNLEI_LOGIN_PHONE ?? "").trim();
    const password = (opts.password ?? process.env.XUNLEI_LOGIN_PASSWORD ?? "").trim();
    if (!phone || !password) {
      if (isEmbeddedElectron) {
        await bringWindowToFront().catch(() => {});
      }
      throw new Error("缺少迅雷登录凭据 XUNLEI_LOGIN_PHONE 或 XUNLEI_LOGIN_PASSWORD，请手动在迅雷窗口完成登录或配置环境变量");
    }

    if (!state.href.startsWith("https://pan.xunlei.com/")) {
      log("info", "在同一个浏览器中导航至 https://pan.xunlei.com/ ...");
      await cdp.call("Page.navigate", { url: "https://pan.xunlei.com/" });
      await sleep(Math.min(2_500, Math.max(200, pollIntervalMs * 2)));
    }

    const deadline = Date.now() + opts.timeoutMs;
    let submittedAttempts = 0;
    let challengeNotified = false;
    let lastSubmitAt = 0;

    while (Date.now() < deadline) {
      if (opts.isStopping()) {
        throw new Error("收到停止信号，已中止迅雷登录恢复");
      }

      state = await readPanAuthState(cdp);
      if (state.loggedIn) {
        log("info", `登录成功！同一个浏览器 (${browserLabel}) 已进入迅雷网盘文件列表页。`);
        return;
      }

      if (state.hasChallenge) {
        if (!challengeNotified) {
          challengeNotified = true;
          await bringWindowToFront().catch(() => {});
          const targetWindowDesc = isEmbeddedElectron ? "内置迅雷窗口" : "同一个 Chrome 窗口";
          const msg = `检测到${state.challengeReason}（严禁自动绕过人机验证）。已将${targetWindowDesc}置顶，请在超时前手动完成验证...`;
          log("warn", msg);
          opts.onChallenge?.(state.challengeReason || "人机/安全验证");
        }
        await sleep(pollIntervalMs);
        continue;
      }

      if (submittedAttempts < 2 && Date.now() - lastSubmitAt >= submitRetryDelayMs) {
        const step = await attemptPasswordLoginAcrossFrames(cdp, phone, password);
        if (step.action === "credential_error") {
          throw new Error(`${step.detail}，已停止重试以避免账号风控`);
        }
        if (step.action === "submitted") {
          submittedAttempts++;
          lastSubmitAt = Date.now();
          log("info", `${step.detail}（第 ${submittedAttempts} 次提交），等待登录完成...`);
          await sleep(Math.min(3_000, Math.max(200, pollIntervalMs * 2)));
          continue;
        }
        if (step.action === "switched_tab" || step.action === "opened_login") {
          log("info", step.detail);
          await sleep(Math.min(1_200, Math.max(150, pollIntervalMs)));
          continue;
        }
      }

      await sleep(pollIntervalMs);
    }

    throw new Error(`在 ${Math.round(opts.timeoutMs / 1000)} 秒超时内未能完成迅雷登录`);
  } finally {
    cdp.close();
    await session?.release?.();
  }
}
