import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { z } from "zod";

const drive = "https://api-pan.xunlei.com/drive/v1/";
const tokenUrl = "https://xluser-ssl.xunlei.com/v1/auth/token";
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

export async function openXunleiSession(sessionPath: string, fetchImpl: typeof fetch = fetch) {
  async function readSession() {
    const parsed = sessionSchema.safeParse(JSON.parse(await readFile(sessionPath, "utf8")));
    if (!parsed.success) throw new Error("需要有效的迅雷网页会话文件");
    return parsed.data;
  }

  let session = await readSession();

  async function refresh(force: boolean) {
    if (!force && !expiresSoon(session)) return;
    if (!session.refresh_token) throw new Error("迅雷 access token 已过期，请补充网页登录的 refresh_token");

    const usedAuthorization = session.authorization;
    const lockPath = sessionPath + ".refresh.lock";
    const lock = await open(lockPath, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") throw new Error("同一迅雷会话正在刷新，请稍后重试");
      throw error;
    });
    try {
      session = await readSession();
      if (!expiresSoon(session) && (!force || session.authorization !== usedAuthorization)) return;
      if (!session.refresh_token) throw new Error("迅雷会话文件缺少 refresh_token");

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
      const tempPath = sessionPath + "." + randomUUID();
      try {
        await writeFile(tempPath, JSON.stringify(next) + "\n", { mode: 0o600, flag: "wx" });
        await rename(tempPath, sessionPath);
        session = next;
      } finally {
        await rm(tempPath, { force: true });
      }
    } finally {
      await lock.close();
      await rm(lockPath);
    }
  }

  async function request<T>(route: string, body?: object): Promise<T> {
    const url = new URL(route, drive);
    if (url.origin !== new URL(drive).origin) throw new Error("迅雷 API 域名不匹配");
    const run = async () => {
      const response = await fetchImpl(url, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: session.authorization ?? "",
          "Content-Type": "application/json",
          "X-Device-Id": session["x-device-id"],
          "X-Client-Id": session["x-client-id"],
          "X-Captcha-Token": session["x-captcha-token"],
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
      const data = await response.json().catch(() => null) as (T & { error?: string; error_code?: number }) | null;
      return { response, data };
    };
    const needsAuth = (result: Awaited<ReturnType<typeof run>>) =>
      result.response.status === 401 || ["invalid_token", "unauthenticated"].includes(result.data?.error ?? "");

    await refresh(false);
    let result = await run();
    if (needsAuth(result)) {
      await refresh(true);
      result = await run();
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
