import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const drive = "https://api-pan.xunlei.com/drive/v1/";
const tokenUrl = "https://xluser-ssl.xunlei.com/v1/auth/token";
const captchaInitUrl = "https://xluser-ssl.xunlei.com/v1/shield/captcha/init";
const sessionSchema = z.object({
  authorization: z.string().regex(/^Bearer \S+$/).optional(),
  refresh_token: z.string().min(1).optional(),
  expires_at: z.number().positive().optional(),
  "x-device-id": z.string().min(1),
  "x-client-id": z.string().min(1),
  "x-captcha-token": z.string().min(1),
}).refine((session) => Boolean(session.authorization || session.refresh_token));

const tokenSchema = z.object({
  access_token: z.string().regex(/^\S+$/),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().positive().optional(),
});

const captchaInitSchema = z.object({
  captcha_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().positive().optional(),
  error: z.string().optional(),
  error_code: z.coerce.number().optional(),
  url: z.string().optional(),
  captcha_url: z.string().optional(),
  challenge: z.unknown().optional(),
  challenge_url: z.string().optional(),
});

function expiresSoon(session: z.infer<typeof sessionSchema>): boolean {
  if (!session.authorization) return true;
  let jwtExp: number | undefined;
  try {
    const [, payload] = session.authorization.split(".");
    if (payload) {
      const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (typeof exp === "number") jwtExp = exp;
    }
  } catch {
    // Opaque access tokens can still be refreshed in response to HTTP 401.
  }
  const expiresAt = Math.min(session.expires_at ?? Infinity, jwtExp ?? Infinity);
  return expiresAt <= Date.now() / 1000 + 60;
}

interface RefreshLock {
  exec(sql: string): void;
  close(): void;
}

async function acquireRefreshLock(lockPath: string): Promise<RefreshLock> {
  // SQLite holds the OS lock and releases it even if the process is killed.
  // Create the file with private permissions without opening another descriptor on an existing DB.
  try {
    writeFileSync(lockPath, "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const isBun = Boolean(process.versions.bun);
  const specifier = isBun ? "bun:sqlite" : "node:sqlite";
  const mod = await import(specifier) as {
    Database: new (path: string) => RefreshLock;
    DatabaseSync: new (path: string) => RefreshLock;
  };
  const Database = isBun ? mod.Database : mod.DatabaseSync;
  const lock = new Database(lockPath);
  const deadline = performance.now() + 25_000;
  try {
    lock.exec("PRAGMA busy_timeout = 0");
    for (;;) {
      try {
        lock.exec("BEGIN IMMEDIATE");
        return lock;
      } catch (error) {
        const sqlite = error as { code?: string; errcode?: number; errno?: number };
        if (sqlite.code !== "SQLITE_BUSY" && sqlite.errcode !== 5 && sqlite.errno !== 5) throw error;
        if (performance.now() >= deadline) throw new Error("等待迅雷会话刷新超时，请稍后重试");
        await delay(100);
      }
    }
  } catch (error) {
    lock.close();
    throw error;
  }
}

export async function openXunleiSession(sessionPath: string, fetchImpl: typeof fetch = fetch) {
  const sessionFile = await realpath(sessionPath);
  async function readSession() {
    const parsed = sessionSchema.safeParse(JSON.parse(await readFile(sessionFile, "utf8")));
    if (!parsed.success) throw new Error("需要有效的迅雷网页会话文件");
    return parsed.data;
  }

  let session = await readSession();
  const actionTokens = new Map<string, { token: string; expiresAtMs: number }>();

  async function refresh(rejectedAuthorization?: string) {
    const needsRefresh = () => expiresSoon(session) ||
      (rejectedAuthorization !== undefined && rejectedAuthorization === session.authorization);
    if (!needsRefresh()) return;
    const lock = await acquireRefreshLock(sessionFile + ".refresh.sqlite");
    try {
      session = await readSession();
      if (!needsRefresh()) return;
      if (!session.refresh_token) throw new Error("迅雷会话需要在官方网页重新登录或完成验证");

      const res = await fetchImpl(tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Device-Id": session["x-device-id"],
          "X-Client-Id": session["x-client-id"],
          Origin: "https://pan.xunlei.com",
          Referer: "https://pan.xunlei.com/",
        },
        body: JSON.stringify({
          grant_type: "refresh_token",
          client_id: session["x-client-id"],
          refresh_token: session.refresh_token,
        }),
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
      const refreshed = tokenSchema.safeParse(await res.json().catch(() => null));
      if (!res.ok || !refreshed.success) {
        throw new Error(`迅雷 token 刷新失败 (HTTP ${res.status})，请检查网页登录会话`);
      }

      const token = refreshed.data;
      const next = {
        ...session,
        authorization: `Bearer ${token.access_token}`,
        refresh_token: token.refresh_token ?? session.refresh_token,
        expires_at: token.expires_in ? Math.floor(Date.now() / 1000) + token.expires_in : undefined,
      };
      const tempPath = sessionFile + "." + randomUUID();
      try {
        await writeFile(tempPath, JSON.stringify(next) + "\n", { mode: 0o600, flag: "wx" });
        await rename(tempPath, sessionFile);
        session = next;
      } finally {
        await rm(tempPath, { force: true });
      }
    } finally {
      lock.close();
    }
  }

  async function refreshActionCaptcha(action: string): Promise<string> {
    const res = await fetchImpl(captchaInitUrl, {
      method: "POST",
      headers: {
        Authorization: session.authorization ?? "",
        "Content-Type": "application/json",
        "X-Device-Id": session["x-device-id"],
        "X-Client-Id": session["x-client-id"],
        Origin: "https://pan.xunlei.com",
        Referer: "https://pan.xunlei.com/",
      },
      body: JSON.stringify({
        client_id: session["x-client-id"],
        device_id: session["x-device-id"],
        action,
        captcha_token: session["x-captcha-token"],
      }),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    const parsed = captchaInitSchema.safeParse(await res.json().catch(() => null));
    const data = parsed.success ? parsed.data : null;
    if (
      data?.url ||
      data?.captcha_url ||
      data?.challenge ||
      data?.challenge_url ||
      data?.error === "captcha_required"
    ) {
      throw new Error("迅雷会话需要在官方网页重新登录或完成验证");
    }
    if (!res.ok || !data?.captcha_token) {
      throw new Error(`迅雷请求令牌刷新失败 (HTTP ${res.status}, code=${data?.error_code ?? "unknown"})`);
    }
    const ttlMs = Math.max(30, data.expires_in ?? 300) * 1000;
    actionTokens.set(action, { token: data.captcha_token, expiresAtMs: Date.now() + ttlMs });
    return data.captcha_token;
  }

  async function request<T>(route: string, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const url = new URL(route, drive);
    if (url.origin !== new URL(drive).origin) throw new Error("迅雷 API 域名不匹配");
    const action = `${method}:${url.pathname}`;

    const run = async () => {
      const authorization = session.authorization ?? "";
      const cached = actionTokens.get(action);
      const captchaToken =
        cached && cached.expiresAtMs > Date.now() + 15_000 ? cached.token : session["x-captcha-token"];
      const response = await fetchImpl(url, {
        method,
        headers: {
          Authorization: authorization,
          "Content-Type": "application/json",
          "X-Device-Id": session["x-device-id"],
          "X-Client-Id": session["x-client-id"],
          "X-Captcha-Token": captchaToken,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
      const data = (response.status === 204 ? {} : await response.json().catch(() => null)) as
        (T & { error?: string; error_code?: number }) | null;
      return { response, data, authorization };
    };
    const needsAuth = (result: Awaited<ReturnType<typeof run>>) =>
      result.response.status === 401 || ["invalid_token", "unauthenticated"].includes(result.data?.error ?? "");
    const needsCaptcha = (result: Awaited<ReturnType<typeof run>>) =>
      result.data?.error === "captcha_invalid" || result.data?.error_code === 9;

    await refresh();
    let result = await run();
    let authRetried = false;
    let captchaRetried = false;
    while (true) {
      if (needsAuth(result) && !authRetried) {
        authRetried = true;
        await refresh(result.authorization);
        actionTokens.clear();
        result = await run();
        continue;
      }
      if (needsCaptcha(result) && !captchaRetried) {
        captchaRetried = true;
        await refreshActionCaptcha(action);
        result = await run();
        continue;
      }
      break;
    }

    const { response, data } = result;
    if (needsAuth(result) || response.status === 403 || data?.error === "captcha_required") {
      throw new Error("迅雷会话需要在官方网页重新登录或完成验证");
    }
    if (!response.ok || !data || data.error || data.error_code) {
      throw new Error(`迅雷 ${url.pathname} 请求失败 (HTTP ${response.status}, code=${data?.error_code ?? "unknown"})`);
    }
    return data;
  }
  return { request };
}
