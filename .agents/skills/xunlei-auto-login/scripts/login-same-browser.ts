import { pathToFileURL } from "node:url";
import path from "node:path";

const DEFAULT_CDP_PORT = 9229;
const DEFAULT_TIMEOUT_MS = 9 * 60_000;
const POLL_INTERVAL_MS = 1_500;

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

interface CdpPageTarget {
  type: string;
  url: string;
  title?: string;
  webSocketDebuggerUrl?: string;
}

interface ExecutionContextInfo {
  id: number;
  origin: string;
  name: string;
  auxData?: {
    isDefault?: boolean;
    frameId?: string;
  };
}

export interface XunleiLoginCliOptions {
  cdpUrl: string;
  timeoutMs: number;
  inspect: boolean;
  verifyOnly: boolean;
  strictExisting: boolean;
}

export function parseXunleiLoginCliOptions(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): XunleiLoginCliOptions {
  const cdpArg = args.find((a) => a.startsWith("--cdp-url="))?.slice("--cdp-url=".length).trim();
  const portEnv = Number(env.XUNLEI_CDP_PORT ?? DEFAULT_CDP_PORT);
  const port = Number.isFinite(portEnv) && portEnv > 0 && portEnv <= 65535 ? portEnv : DEFAULT_CDP_PORT;
  const cdpUrl = (cdpArg || env.XUNLEI_CDP_URL?.trim() || `http://127.0.0.1:${port}`).replace(/\/+$/, "");

  const timeoutArg = args.find((a) => a.startsWith("--timeout-ms="))?.slice("--timeout-ms=".length);
  const parsedTimeout = timeoutArg ? Number(timeoutArg) : Number(env.XUNLEI_AGY_LOGIN_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout >= 10_000 ? parsedTimeout : DEFAULT_TIMEOUT_MS;

  return {
    cdpUrl,
    timeoutMs,
    inspect: args.includes("--inspect"),
    verifyOnly: args.includes("--verify-only"),
    strictExisting: args.includes("--strict-existing"),
  };
}

class SameBrowserCdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void }>();
  private contexts = new Map<number, ExecutionContextInfo>();

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      let msg: CdpMessage;
      try {
        msg = JSON.parse(String(event.data)) as CdpMessage;
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
        else entry.resolve(msg.result ?? {});
        return;
      }
      if (msg.method === "Runtime.executionContextCreated") {
        const ctx = msg.params?.context as ExecutionContextInfo | undefined;
        if (ctx && typeof ctx.id === "number") {
          this.contexts.set(ctx.id, ctx);
        }
      } else if (msg.method === "Runtime.executionContextDestroyed") {
        const ctxId = msg.params?.executionContextId as number | undefined;
        if (typeof ctxId === "number") this.contexts.delete(ctxId);
      } else if (msg.method === "Runtime.executionContextsCleared") {
        this.contexts.clear();
      }
    });
    ws.addEventListener("close", () => {
      for (const { reject } of this.pending.values()) {
        reject(new Error("浏览器 DevTools 连接已关闭"));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl: string): Promise<SameBrowserCdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error(`无法连接 DevTools: ${wsUrl}`)), { once: true });
    });
    const client = new SameBrowserCdpClient(ws);
    await client.call("Page.enable");
    await client.call("DOM.enable");
    await client.call("Runtime.enable");
    return client;
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("浏览器连接未打开"));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  getDefaultContextIds(): number[] {
    const list = [...this.contexts.values()].filter((c) => c.auxData?.isDefault !== false);
    return list.map((c) => c.id);
  }

  async evalInContext<T>(expression: string, contextId?: number): Promise<T> {
    const params: Record<string, unknown> = {
      expression,
      returnByValue: true,
      awaitPromise: true,
    };
    if (contextId !== undefined) params.contextId = contextId;
    const res = await this.call("Runtime.evaluate", params);
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails as { exception?: { description?: string }; text?: string };
      throw new Error(desc.exception?.description || desc.text || "页面脚本执行异常");
    }
    return (res.result as { value?: T } | undefined)?.value as T;
  }

  close() {
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
    } catch {
      // ignore
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function resolveSameBrowserWsUrl(cdpUrl: string): Promise<{ wsUrl: string; targetUrl: string }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${cdpUrl}/json/list`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`读取 CDP 页面列表失败 (${cdpUrl}): HTTP ${res.status}`);
      const pages = (await res.json()) as CdpPageTarget[];
      const xunleiPage = pages.find((p) => p.type === "page" && p.url.includes("pan.xunlei.com") && p.webSocketDebuggerUrl);
      if (xunleiPage?.webSocketDebuggerUrl) {
        return { wsUrl: xunleiPage.webSocketDebuggerUrl, targetUrl: xunleiPage.url };
      }
      const anyPage = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
      if (anyPage?.webSocketDebuggerUrl) {
        return { wsUrl: anyPage.webSocketDebuggerUrl, targetUrl: anyPage.url };
      }
      throw new Error(`未在 ${cdpUrl} 中找到可用的浏览器标签页`);
    } catch (error) {
      lastError = error;
      if (attempt < 2) await sleep(1_000);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

interface PanAuthState {
  href: string;
  loggedIn: boolean;
  hasChallenge: boolean;
  challengeReason: string;
  hasLoginPrompt: boolean;
}

async function readPanAuthState(cdp: SameBrowserCdpClient): Promise<PanAuthState> {
  const main = await cdp.evalInContext<{
    href: string;
    hasUploadInput: boolean;
    hasFileMenu: boolean;
    hasLoginIframe: boolean;
    hasChallengeText: boolean;
    hasLoginText: boolean;
  }>(`(() => {
    const bodyText = (document.body?.innerText || "").slice(0, 4000);
    const hasLoginIframe = [...document.querySelectorAll("iframe")].some((el) => {
      if (el.offsetParent === null) return false;
      const src = (el.getAttribute("src") || "").toLowerCase();
      return /login|xluser|passport|captcha|verify/.test(src);
    });
    const hasChallengeEl = [...document.querySelectorAll("iframe, [class*=captcha], [class*=verify], [class*=Verify]")]
      .some((el) => {
        if (el.offsetParent === null) return false;
        const src = (el.getAttribute?.("src") || "").toLowerCase();
        const cls = (el.className || "").toString().toLowerCase();
        return /captcha|verify|geetest|tencent|nc_/.test(src + " " + cls);
      });
    const hasChallengeText = hasChallengeEl || /安全验证|滑动完成拼图|人机验证|请完成验证|图形验证码|短信验证码|验证码登录/.test(bodyText);
    const hasLoginText = /请先登录|扫码登录|账号密码登录|密码登录|手机号登录|立即登录/.test(bodyText);
    return {
      href: location.href,
      hasUploadInput: Boolean(document.querySelector('input#file[type="file"]')),
      hasFileMenu: Boolean(document.querySelector(".FileMenu__menus--HFKwO")),
      hasLoginIframe,
      hasChallengeText,
      hasLoginText,
    };
  })()`);

  // Also scan child execution contexts for captcha / challenge prompts
  let childChallenge = "";
  for (const ctxId of cdp.getDefaultContextIds()) {
    try {
      const hit = await cdp.evalInContext<string>(
        `(() => {
          const text = (document.body?.innerText || "").slice(0, 3000);
          if (/安全验证|滑动完成拼图|向右滑动|拖动滑块|人机验证|图形验证码|请点击图中|短信验证/.test(text)) {
            return "登录框出现人机安全验证或短信验证";
          }
          const captchaEl = [...document.querySelectorAll('[class*=captcha], [class*=geetest], [class*=verify], [id*=captcha]')].find((el) => el.offsetParent !== null);
          if (captchaEl) return "登录框出现图形/滑块验证码组件";
          return "";
        })()`,
        ctxId,
      );
      if (hit) {
        childChallenge = hit;
        break;
      }
    } catch {
      // Ignore transient frame contexts
    }
  }

  const hasChallenge = Boolean(childChallenge || main.hasChallengeText);
  const loggedIn =
    main.href.startsWith("https://pan.xunlei.com/") &&
    main.hasUploadInput &&
    main.hasFileMenu &&
    !main.hasLoginIframe &&
    !main.hasLoginText &&
    !hasChallenge;

  return {
    href: main.href,
    loggedIn,
    hasChallenge,
    challengeReason: childChallenge || (main.hasChallengeText ? "页面出现安全验证或验证码提示" : ""),
    hasLoginPrompt: main.hasLoginIframe || main.hasLoginText,
  };
}

async function inspectFrames(cdp: SameBrowserCdpClient): Promise<void> {
  const state = await readPanAuthState(cdp);
  const frames: Array<Record<string, unknown>> = [];
  for (const ctxId of cdp.getDefaultContextIds()) {
    try {
      const info = await cdp.evalInContext<Record<string, unknown>>(
        `(() => {
          const visibleInputs = [...document.querySelectorAll("input")]
            .filter((el) => el.offsetParent !== null)
            .map((el) => ({
              type: el.type,
              name: el.name || "",
              placeholder: el.placeholder || "",
              autocomplete: el.autocomplete || "",
              checked: el.type === "checkbox" ? el.checked : undefined,
            }));
          const clickableTexts = [...document.querySelectorAll('button, a, [role="button"], [role="tab"], [class*="tab"], [class*="login"], [class*="btn"]')]
            .filter((el) => el.offsetParent !== null)
            .map((el) => (el.textContent || "").trim().replace(/\\s+/g, " "))
            .filter((t) => t && t.length <= 32)
            .slice(0, 30);
          return {
            href: location.href,
            title: document.title,
            inputs: visibleInputs,
            clickables: [...new Set(clickableTexts)],
          };
        })()`,
        ctxId,
      );
      frames.push({ contextId: ctxId, ...info });
    } catch {
      // Ignore destroyed contexts
    }
  }
  console.log(JSON.stringify({ state, frames }, null, 2));
}

async function attemptPasswordLoginAcrossFrames(
  cdp: SameBrowserCdpClient,
  phone: string,
  password: string,
): Promise<{
  action: "submitted" | "switched_tab" | "opened_login" | "waiting" | "credential_error";
  detail: string;
}> {
  const phoneJson = JSON.stringify(phone);
  const passwordJson = JSON.stringify(password);
  const ctxIds = cdp.getDefaultContextIds();
  const candidates = ctxIds.length ? ctxIds : [undefined];

  // Pass 1: check for explicit credential rejection messages or fill visible password form
  for (const ctxId of candidates) {
    try {
      const res = await cdp.evalInContext<{
        status: "submitted" | "credential_error" | "none";
        detail: string;
      }>(
        `(() => {
          const text = (document.body?.innerText || "").slice(0, 4000);
          if (/密码错误|账号或密码错误|手机号或密码错误|密码不正确|账号不存在/.test(text)) {
            return { status: "credential_error", detail: "迅雷提示账号或密码错误" };
          }
          const isVisible = (el) => Boolean(el && el.offsetParent !== null);
          const pwdInput = [...document.querySelectorAll('input[type="password"]')].find(isVisible);
          if (!pwdInput) return { status: "none", detail: "" };

          const textInputs = [...document.querySelectorAll('input')]
            .filter((el) => isVisible(el) && el !== pwdInput && !["password", "checkbox", "radio", "hidden", "submit", "button", "file"].includes(el.type));
          const phoneInput =
            textInputs.find((el) => /手机|账号|邮箱|phone|mobile|account|user/i.test((el.placeholder || "") + " " + (el.name || "") + " " + (el.autocomplete || ""))) ||
            textInputs[0];
          if (!phoneInput) return { status: "none", detail: "" };

          const setNativeValue = (input, value) => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            input.focus();
            if (setter) setter.call(input, value);
            else input.value = value;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
            input.dispatchEvent(new Event("blur", { bubbles: true }));
          };

          setNativeValue(phoneInput, ${phoneJson});
          setNativeValue(pwdInput, ${passwordJson});

          // Check visible agreement checkbox if present and unchecked
          const checkboxes = [...document.querySelectorAll('input[type="checkbox"]')].filter((el) => {
            const labelText = (el.closest("label, div, p, form")?.textContent || "");
            return /同意|协议|隐私/.test(labelText);
          });
          for (const cb of checkboxes) {
            if (!cb.checked) cb.click();
          }
          const customAgree = [...document.querySelectorAll('[class*="checkbox"], [class*="agree"], [role="checkbox"]')]
            .find((el) => {
              if (!isVisible(el)) return false;
              const t = (el.closest("div, label, p")?.textContent || "");
              const cls = (el.className || "").toString().toLowerCase();
              const checked = el.getAttribute("aria-checked") === "true" || /checked|active|selected/.test(cls);
              return /同意|协议|隐私/.test(t) && !checked;
            });
          if (customAgree) customAgree.click();

          const formRoot = pwdInput.closest("form") || document;
          const submitBtn = [...formRoot.querySelectorAll('button, a, div[role="button"], span[role="button"], [class*="submit"], [class*="login"]')]
            .find((el) => {
              if (!isVisible(el)) return false;
              const t = (el.textContent || "").trim().replace(/\\s+/g, "");
              return /^(?:登录|立即登录|确认登录|登\s*录)$/.test(t);
            });
          if (!submitBtn) return { status: "none", detail: "已填写表单但未找到登录提交按钮" };
          submitBtn.click();
          return { status: "submitted", detail: "已填写账号密码并点击登录" };
        })()`,
        ctxId,
      );
      if (res.status === "credential_error") {
        return { action: "credential_error", detail: res.detail };
      }
      if (res.status === "submitted") {
        return { action: "submitted", detail: res.detail };
      }
    } catch {
      // Ignore cross-frame transient error
    }
  }

  // Pass 2: switch to password login tab if currently on QR or SMS tab
  for (const ctxId of candidates) {
    try {
      const switched = await cdp.evalInContext<string>(
        `(() => {
          const isVisible = (el) => Boolean(el && el.offsetParent !== null);
          const tab = [...document.querySelectorAll('button, a, div, span, li')]
            .find((el) => {
              if (!isVisible(el)) return false;
              const t = (el.textContent || "").trim().replace(/\\s+/g, "");
              return /^(?:密码登录|账号密码登录|帐号密码登录|使用密码登录|账号登录|帐号登录)$/.test(t);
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

  // Pass 3: click generic login trigger button on landing page if login dialog is not open yet
  for (const ctxId of candidates) {
    try {
      const opened = await cdp.evalInContext<string>(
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

async function main(): Promise<number> {
  const opts = parseXunleiLoginCliOptions(process.argv.slice(2));
  let target: { wsUrl: string; targetUrl: string };
  try {
    target = await resolveSameBrowserWsUrl(opts.cdpUrl);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`[xunlei-auto-login] 无法连接到上传任务对应的同一个 Chrome (${opts.cdpUrl})：${msg}`);
    if (opts.strictExisting) {
      console.error("[xunlei-auto-login] --strict-existing 已启用，拒绝另起新浏览器以避免与上传任务错位。");
    }
    return 1;
  }

  const cdp = await SameBrowserCdpClient.connect(target.wsUrl);
  try {
    await cdp.call("Page.bringToFront").catch(() => {});

    if (opts.inspect) {
      await inspectFrames(cdp);
      return 0;
    }

    let state = await readPanAuthState(cdp);
    if (state.loggedIn) {
      console.error(`[xunlei-auto-login] 同一个浏览器 (${opts.cdpUrl}) 已处于迅雷网盘已登录状态，无需重新登录。`);
      return 0;
    }
    if (opts.verifyOnly) {
      console.error(`[xunlei-auto-login] 校验未通过 (${opts.cdpUrl})：尚未登录（${state.challengeReason || state.href}）`);
      return 1;
    }

    const phone = process.env.XUNLEI_LOGIN_PHONE?.trim() || "";
    const password = process.env.XUNLEI_LOGIN_PASSWORD?.trim() || "";
    if (!phone || !password) {
      console.error("[xunlei-auto-login] 缺少 .env 凭据 XUNLEI_LOGIN_PHONE 或 XUNLEI_LOGIN_PASSWORD");
      return 1;
    }

    if (!state.href.startsWith("https://pan.xunlei.com/")) {
      console.error(`[xunlei-auto-login] 在同一个浏览器中导航至 https://pan.xunlei.com/ ...`);
      await cdp.call("Page.navigate", { url: "https://pan.xunlei.com/" });
      await sleep(2_500);
    }

    const deadline = Date.now() + opts.timeoutMs;
    let submittedAttempts = 0;
    let challengeNotified = false;
    let lastSubmitAt = 0;

    while (Date.now() < deadline) {
      state = await readPanAuthState(cdp);
      if (state.loggedIn) {
        console.error(`[xunlei-auto-login] 登录成功！同一个浏览器 (${opts.cdpUrl}) 已进入迅雷网盘文件列表页。`);
        return 0;
      }

      if (state.hasChallenge) {
        if (!challengeNotified) {
          challengeNotified = true;
          await cdp.call("Page.bringToFront").catch(() => {});
          console.error(
            `[xunlei-auto-login] 检测到${state.challengeReason}（严禁自动绕过人机验证）。已将同一个 Chrome 窗口置顶，请在超时前手动完成验证...`,
          );
        }
        await sleep(POLL_INTERVAL_MS);
        continue;
      }

      // Limit password submit attempts to avoid locking the account
      if (submittedAttempts < 2 && Date.now() - lastSubmitAt >= 5_000) {
        const step = await attemptPasswordLoginAcrossFrames(cdp, phone, password);
        if (step.action === "credential_error") {
          console.error(`[xunlei-auto-login] ${step.detail}，停止尝试以避免账号风控。`);
          return 1;
        }
        if (step.action === "submitted") {
          submittedAttempts++;
          lastSubmitAt = Date.now();
          console.error(`[xunlei-auto-login] ${step.detail}（第 ${submittedAttempts} 次提交），等待登录完成...`);
          await sleep(3_000);
          continue;
        }
        if (step.action === "switched_tab" || step.action === "opened_login") {
          console.error(`[xunlei-auto-login] ${step.detail}`);
          await sleep(1_200);
          continue;
        }
      }

      await sleep(POLL_INTERVAL_MS);
    }

    console.error(`[xunlei-auto-login] 在 ${Math.round(opts.timeoutMs / 1000)} 秒超时内未能完成迅雷登录。`);
    return 1;
  } finally {
    // 绝不关闭浏览器进程，仅断开本次 CDP WebSocket 连接
    cdp.close();
  }
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  main()
    .catch((error) => {
      console.error(`[xunlei-auto-login] 异常：${error instanceof Error ? error.message : String(error)}`);
      return 1;
    })
    .then((code) => {
      process.exitCode = code;
      setTimeout(() => process.exit(code), 100);
    });
}
