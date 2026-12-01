import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ParsedBaiduShare {
  url: string;
  code: string;
  normalizedUrl: string;
  hintTarget: string;
}

export type BaiduShareCreateResult =
  | { ok: true; shareUrl: string; pwd: string }
  | { ok: false; reason: "auth" | "violation" | "not_found" | "error"; errno: number; message: string };

export interface BaiduShareHealthResult {
  status: "ok" | "invalid" | "unknown";
  reason: string;
}

const BAIDU_SENSITIVE_SOFTWARE_RE =
  /(?:^|[-_.\s/])(?:clash|mihomo|flclash|v2rayn?|sing-?box|shadowsocks|shadowrocket|trojan|hysteria|xray|nekoray|nekobox|hiddify|karing)(?:$|[-_.\s/.])/i;

const BAIDU_VIOLATION_MSG_RE = /违规|禁止|敏感|侵权|审核|封禁/;
const BAIDU_INVALID_PAGE_RE =
  /此链接分享内容可能因为涉及|分享的文件已经被取消|啊哦，你来晚了|该分享已失效|涉及侵权|涉嫌违规|包含违规内容|页面不存在/;
const BAIDU_INVALID_VERIFY_ERRNOS = new Set([-9, -12, 105, 115, 9019]);

/** 识别百度网盘高频触发「资源违规」封禁的敏感软件（如代理/翻墙客户端），用于跳过百度镜像并交由 123云盘/官方源分发 */
export function isBaiduSensitiveSoftware(input: {
  slug: string;
  name?: string;
  repositoryUrl?: string;
}): boolean {
  const combined = `${input.slug} ${input.name ?? ""} ${input.repositoryUrl ?? ""}`;
  return BAIDU_SENSITIVE_SOFTWARE_RE.test(combined);
}

function randomExtractCode(): string {
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
  const bytes = randomBytes(4);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export function getBaiduCookieFilePath(): string {
  return path.join(os.homedir(), ".bypy", "cookie.txt");
}

export function loadBaiduWebCookie(): string {
  const envCookie = process.env.BAIDU_COOKIE?.trim();
  if (envCookie) return envCookie;
  const cookiePath = getBaiduCookieFilePath();
  if (fs.existsSync(cookiePath)) {
    return fs.readFileSync(cookiePath, "utf8").trim();
  }
  return "";
}

/**
 * 将百度接口响应头中的 Set-Cookie（如滚动更新的 PANPSC / STOKEN / BAIDUID）合并回当前 Cookie，
 * 并在使用 `~/.bypy/cookie.txt` 时原子写回磁盘，实现持久滚动保活。
 */
export function mergeBaiduSetCookies(
  rawCookie: string,
  setCookies: string[],
  persistToDisk = !process.env.BAIDU_COOKIE?.trim(),
): { cookie: string; updatedKeys: string[] } {
  if (!setCookies.length) return { cookie: rawCookie, updatedKeys: [] };

  const jar = new Map<string, string>();
  for (const part of rawCookie.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim();
    const v = part.slice(eqIdx + 1).trim();
    if (k && v) jar.set(k, v);
  }

  const updatedKeys: string[] = [];
  for (const sc of setCookies) {
    const segments = sc.split(";").map((s) => s.trim());
    const first = segments[0] ?? "";
    const eqIdx = first.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = first.slice(0, eqIdx).trim();
    const v = first.slice(eqIdx + 1).trim();
    const isDeleted =
      !v ||
      v === "deleted" ||
      segments.some((seg) => /^max-age\s*=\s*0$/i.test(seg));
    if (isDeleted || !k) continue;
    if (jar.get(k) !== v) {
      jar.set(k, v);
      updatedKeys.push(k);
    }
  }

  const merged = Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");

  if (updatedKeys.length > 0 && persistToDisk) {
    try {
      const cookiePath = getBaiduCookieFilePath();
      if (fs.existsSync(path.dirname(cookiePath))) {
        fs.writeFileSync(cookiePath, `${merged}\n`, { encoding: "utf8", mode: 0o600 });
      }
    } catch {
      // 忽略只读环境下的写盘异常
    }
  }

  return { cookie: merged, updatedKeys };
}

function readSetCookies(res: Response): string[] {
  return typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
}

/**
 * 百度网盘 Cookie 严格验证与轻量保活：
 * 1. 请求 `/api/gettemplatevariable` 校验真实网盘登录态（`errno === 0 && loginstate === 1`）并提取 `bdstoken`；
 * 2. 自动捕获响应下发的 `PANPSC` 等滚动 Set-Cookie 并写回 `~/.bypy/cookie.txt`；
 * 3. 若网盘会话临时失活（`errno === -6`），尝试通过 `passport.baidu.com` 换票链路刷新一次后重验。
 */
export async function keepAliveBaiduCookie(
  cookieOverride?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  valid: boolean;
  errno: number;
  bdstoken: string;
  cookie: string;
  updatedKeys: string[];
}> {
  let cookie = (cookieOverride ?? loadBaiduWebCookie()).trim();
  const persist = !cookieOverride && !process.env.BAIDU_COOKIE?.trim() && fetchImpl === fetch;
  if (!cookie) {
    return { valid: false, errno: -1, bdstoken: "", cookie: "", updatedKeys: [] };
  }

  const allUpdated = new Set<string>();
  const ua =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  const checkPanSession = async () => {
    const res = await fetchImpl(
      "https://pan.baidu.com/api/gettemplatevariable?fields=%5B%22bdstoken%22%2C%22username%22%2C%22loginstate%22%5D&clienttype=0&app_id=250528&web=1",
      {
        headers: {
          Cookie: cookie,
          Referer: "https://pan.baidu.com/disk/main",
          "User-Agent": ua,
        },
        signal: AbortSignal.timeout(12_000),
      },
    );
    const merged = mergeBaiduSetCookies(cookie, readSetCookies(res), persist);
    cookie = merged.cookie;
    for (const k of merged.updatedKeys) allUpdated.add(k);
    if (!res.ok) return { valid: false, errno: -res.status, bdstoken: "" };
    const json = (await res.json()) as {
      errno?: number;
      result?: { bdstoken?: string; loginstate?: number };
    };
    const errno = Number(json.errno ?? -1);
    const bdstoken = typeof json.result?.bdstoken === "string" ? json.result.bdstoken : "";
    const valid = errno === 0 && (json.result?.loginstate === 1 || Boolean(bdstoken));
    return { valid, errno, bdstoken };
  };

  let state = await checkPanSession();
  if (!state.valid && state.errno === -6) {
    // BDUSS 仍有效但网盘子会话过期时，走一次 Passport -> Netdisk 302 授信跳转尝试激活
    let hopUrl =
      "https://passport.baidu.com/v3/login/api/auth/?return_type=3&tpl=netdisk&u=https%3A%2F%2Fpan.baidu.com%2Fdisk%2Fmain";
    for (let hop = 0; hop < 3 && hopUrl; hop++) {
      try {
        const hopRes = await fetchImpl(hopUrl, {
          headers: { Cookie: cookie, Referer: "https://pan.baidu.com/", "User-Agent": ua },
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        const merged = mergeBaiduSetCookies(cookie, readSetCookies(hopRes), persist);
        cookie = merged.cookie;
        for (const k of merged.updatedKeys) allUpdated.add(k);
        const nextLoc = hopRes.headers.get("location");
        if (!nextLoc) break;
        const resolved = new URL(nextLoc, hopUrl);
        if (!resolved.hostname.endsWith(".baidu.com")) break;
        hopUrl = resolved.toString();
      } catch {
        break;
      }
    }
    state = await checkPanSession();
  }

  return {
    ...state,
    cookie,
    updatedKeys: Array.from(allUpdated),
  };
}

/**
 * Automatically creates a public Baidu Netdisk share link (?pwd=xxxx) for a remote path
 * (e.g. "/apps/bypy/oss-index/localsend") using Baidu Netdisk Web API (/api/list + /share/pset),
 * returning structured failure reasons so callers can distinguish cookie expiry from per-file violations.
 */
export async function createBaiduShareLinkDetailed(
  remotePath: string,
  cookieOverride?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<BaiduShareCreateResult> {
  const persist = !cookieOverride && !process.env.BAIDU_COOKIE?.trim() && fetchImpl === fetch;
  const session = await keepAliveBaiduCookie(cookieOverride, fetchImpl);
  if (!session.valid || !session.cookie) {
    return {
      ok: false,
      reason: "auth",
      errno: session.errno,
      message: `百度网盘登录态失效 (errno=${session.errno})`,
    };
  }
  let cookie = session.cookie;

  const normalized = remotePath.replace(/\/+$/, "");
  const parentDir = path.posix.dirname(normalized);
  const targetName = path.posix.basename(normalized);

  const baseHeaders: Record<string, string> = {
    Referer: "https://pan.baidu.com/disk/main",
    "User-Agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  };

  const bdstokenParam = session.bdstoken ? `&bdstoken=${encodeURIComponent(session.bdstoken)}` : "";
  const listUrl = `https://pan.baidu.com/api/list?clienttype=0&app_id=250528&web=1${bdstokenParam}&dir=${encodeURIComponent(parentDir)}&num=200&page=1`;
  const listRes = await fetchImpl(listUrl, {
    headers: { ...baseHeaders, Cookie: cookie },
    signal: AbortSignal.timeout(15_000),
  });
  cookie = mergeBaiduSetCookies(cookie, readSetCookies(listRes), persist).cookie;
  if (!listRes.ok) {
    return { ok: false, reason: "error", errno: -listRes.status, message: `目录查询失败 (HTTP ${listRes.status})` };
  }
  const listJson = (await listRes.json()) as {
    errno?: number;
    list?: Array<{ fs_id?: number; server_filename?: string; path?: string }>;
  };
  const listErrno = Number(listJson.errno ?? -1);
  if (listErrno === -6) {
    return { ok: false, reason: "auth", errno: -6, message: "百度网盘登录态已过期 (list errno=-6)" };
  }
  if (listErrno !== 0 || !Array.isArray(listJson.list)) {
    return { ok: false, reason: "error", errno: listErrno, message: `目录查询返回异常 (errno=${listErrno})` };
  }

  const entry = listJson.list.find(
    (item) => item.server_filename === targetName || item.path === normalized,
  );
  if (!entry?.fs_id) {
    return { ok: false, reason: "not_found", errno: -9, message: `网盘未找到目标目录: ${normalized}` };
  }

  const pwd = randomExtractCode();
  const body = new URLSearchParams({
    fid_list: JSON.stringify([entry.fs_id]),
    schannel: "4",
    channel_list: "[]",
    period: "0",
    pwd,
  });

  const shareRes = await fetchImpl(`https://pan.baidu.com/share/pset?clienttype=0&app_id=250528&web=1${bdstokenParam}`, {
    method: "POST",
    headers: {
      ...baseHeaders,
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  mergeBaiduSetCookies(cookie, readSetCookies(shareRes), persist);
  if (!shareRes.ok) {
    return { ok: false, reason: "error", errno: -shareRes.status, message: `创建分享请求失败 (HTTP ${shareRes.status})` };
  }
  const shareJson = (await shareRes.json()) as {
    errno?: number;
    link?: string;
    show_msg?: string;
    err_msg?: string;
  };
  const shareErrno = Number(shareJson.errno ?? -1);
  const rawMsg = (shareJson.show_msg || shareJson.err_msg || "").trim();
  if (shareErrno !== 0 || !shareJson.link) {
    if (shareErrno === -6) {
      return { ok: false, reason: "auth", errno: -6, message: rawMsg || "百度网盘登录态已过期 (share errno=-6)" };
    }
    if (shareErrno === 115 || shareErrno === 9019 || BAIDU_VIOLATION_MSG_RE.test(rawMsg)) {
      return {
        ok: false,
        reason: "violation",
        errno: shareErrno,
        message: rawMsg || `百度网盘判定资源违规或禁止分享 (errno=${shareErrno})`,
      };
    }
    return {
      ok: false,
      reason: "error",
      errno: shareErrno,
      message: rawMsg || `创建分享失败 (errno=${shareErrno})`,
    };
  }

  const shareUrl = `${shareJson.link}?pwd=${pwd}`;
  return { ok: true, shareUrl, pwd };
}

export async function createBaiduShareLink(
  remotePath: string,
  cookieOverride?: string,
): Promise<{ shareUrl: string; pwd: string } | null> {
  const res = await createBaiduShareLinkDetailed(remotePath, cookieOverride);
  return res.ok ? { shareUrl: res.shareUrl, pwd: res.pwd } : null;
}

function inspectBaiduShareHtml(html: string): { invalid: boolean; reason: string; title: string } {
  const title = (html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim();
  if (title.includes("链接不存在")) {
    return { invalid: true, reason: title, title };
  }
  const visible = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  const hit = visible.match(BAIDU_INVALID_PAGE_RE);
  if (hit) {
    return { invalid: true, reason: hit[0], title };
  }
  return { invalid: false, reason: "", title };
}

/**
 * 校验百度网盘公开分享链接是否有效。
 * 仅在明确命中「链接不存在 / 违规 / 取消 / 无效 errno」时返回 invalid；网络抖动或验证码拦截时返回 unknown 以避免误清理。
 */
export async function checkBaiduShareLink(
  shareUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<BaiduShareHealthResult> {
  let parsed: URL;
  try {
    parsed = new URL(shareUrl);
  } catch {
    return { status: "invalid", reason: "无效的链接格式" };
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "pan.baidu.com") {
    return { status: "invalid", reason: "非百度网盘域名" };
  }
  const lastSeg = parsed.pathname.split("/").filter(Boolean).pop() ?? "";
  const surl = lastSeg.startsWith("1") ? lastSeg.slice(1) : lastSeg;
  if (!surl) return { status: "invalid", reason: "缺少分享标识" };

  const ua =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  try {
    const initRes = await fetchImpl(shareUrl, {
      headers: { "User-Agent": ua },
      redirect: "follow",
      signal: AbortSignal.timeout(12_000),
    });
    if (!initRes.ok) {
      return { status: "unknown", reason: `HTTP ${initRes.status}` };
    }
    const initHtml = await initRes.text();
    const initCheck = inspectBaiduShareHtml(initHtml);
    if (initCheck.invalid) {
      return { status: "invalid", reason: initCheck.reason };
    }

    const pwd = parsed.searchParams.get("pwd")?.trim() ?? "";
    const needsPwd = initCheck.title.includes("请输入提取码") || initRes.url.includes("/share/init");
    if (pwd && needsPwd) {
      const initCookies = readSetCookies(initRes)
        .map((c) => c.split(";")[0])
        .filter(Boolean)
        .join("; ");
      const verifyRes = await fetchImpl(
        `https://pan.baidu.com/share/verify?surl=${encodeURIComponent(surl)}&t=${Date.now()}&channel=chunlei&web=1&app_id=250528&clienttype=0`,
        {
          method: "POST",
          headers: {
            "User-Agent": ua,
            Referer: `https://pan.baidu.com/share/init?surl=${encodeURIComponent(surl)}`,
            "Content-Type": "application/x-www-form-urlencoded",
            ...(initCookies ? { Cookie: initCookies } : {}),
          },
          body: new URLSearchParams({ pwd, vcode: "", vcode_str: "" }).toString(),
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (!verifyRes.ok) {
        return { status: "unknown", reason: `verify HTTP ${verifyRes.status}` };
      }
      const vJson = (await verifyRes.json()) as { errno?: number; err_msg?: string };
      const vErrno = Number(vJson.errno ?? -1);
      if (BAIDU_INVALID_VERIFY_ERRNOS.has(vErrno)) {
        return {
          status: "invalid",
          reason: `verify errno=${vErrno}${vJson.err_msg ? ` (${vJson.err_msg})` : ""}`,
        };
      }
      if (vErrno !== 0) {
        return { status: "unknown", reason: `verify errno=${vErrno}` };
      }

      const verifyCookies = readSetCookies(verifyRes)
        .map((c) => c.split(";")[0])
        .filter(Boolean)
        .join("; ");
      const pageRes = await fetchImpl(`https://pan.baidu.com/s/1${encodeURIComponent(surl)}`, {
        headers: {
          "User-Agent": ua,
          Cookie: [initCookies, verifyCookies].filter(Boolean).join("; "),
        },
        redirect: "follow",
        signal: AbortSignal.timeout(12_000),
      });
      if (!pageRes.ok) {
        return { status: "unknown", reason: `share page HTTP ${pageRes.status}` };
      }
      const pageHtml = await pageRes.text();
      const pageCheck = inspectBaiduShareHtml(pageHtml);
      if (pageCheck.invalid) {
        return { status: "invalid", reason: pageCheck.reason };
      }
      return { status: "ok", reason: "verified" };
    }

    return { status: "ok", reason: "accessible" };
  } catch (error) {
    return { status: "unknown", reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function openBaiduCleanupSession() {
  const session = await keepAliveBaiduCookie();
  if (!session.valid || !session.cookie) throw new Error("百度网盘会话不可用");
  const params = { clienttype: "0", app_id: "250528", web: "1", bdstoken: session.bdstoken || "" };
  const headers = { Cookie: session.cookie, Referer: "https://pan.baidu.com/disk/main" };
  const list = async (dir: string) => {
    const query = new URLSearchParams({ ...params, dir, num: "200", page: "1" });
    const res = await fetch(`https://pan.baidu.com/api/list?${query}`, {
      headers, signal: AbortSignal.timeout(15_000), redirect: "error",
    });
    const data = await res.json() as { errno?: number; list?: Array<{ path?: string; isdir?: number }> };
    if (!res.ok || data.errno !== 0 || !Array.isArray(data.list)) {
      throw new Error("百度网盘目录核对失败");
    }
    return data.list;
  };
  const trash = async (oldPath: string) => {
    const query = new URLSearchParams({ ...params, opera: "delete", async: "0" });
    const res = await fetch(`https://pan.baidu.com/api/filemanager?${query}`, {
      method: "POST",
      headers,
      body: new URLSearchParams({ filelist: JSON.stringify([{ path: oldPath }]) }),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    const result = await res.json() as { errno?: number };
    if (!res.ok || result.errno !== 0) throw new Error("百度网盘移动到回收站失败");
  };
  return { list, trash };
}

export async function trashRetiredBaiduFolder(oldPath: string, replacementPath: string) {
  if (!oldPath.startsWith("/apps/bypy/oss-index/") || oldPath === replacementPath ||
      path.posix.dirname(oldPath) !== path.posix.dirname(replacementPath)) {
    throw new Error("百度网盘旧目录与当前目录不匹配");
  }
  const { list, trash } = await openBaiduCleanupSession();
  const parentPath = path.posix.dirname(oldPath);
  if (!(await list(parentPath)).some((item) => item.path === oldPath && item.isdir === 1)) return;
  if (!(await list(replacementPath)).some((item) => item.isdir === 0)) {
    throw new Error("百度网盘当前版本目录没有安装包");
  }
  await trash(oldPath);
  if ((await list(parentPath)).some((item) => item.path === oldPath)) {
    throw new Error("百度网盘旧目录仍待确认");
  }
}

/**
 * Parses clipboard text copied from Baidu Netdisk (e.g.
 * "通过网盘分享的文件：LocalSend-1.18.2.exe 链接: https://pan.baidu.com/s/1abcDEF 提取码: 9x8y")
 * and normalizes it into a direct ?pwd=xxxx URL for one-click backfill.
 */
export function parseBaiduShareText(rawText: string): ParsedBaiduShare[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const results: ParsedBaiduShare[] = [];
  const fullText = rawText.replace(/\r?\n/g, " ");
  const linkMatches = [...fullText.matchAll(/https:\/\/pan\.baidu\.com\/s\/[A-Za-z0-9_-]+(?:\?pwd=[A-Za-z0-9]{4})?/g)];

  for (let i = 0; i < linkMatches.length; i++) {
    const match = linkMatches[i];
    const rawUrl = match[0];
    const startIdx = match.index ?? 0;
    const nextIdx = i + 1 < linkMatches.length ? (linkMatches[i + 1].index ?? fullText.length) : fullText.length;
    const windowAfter = fullText.slice(startIdx, Math.min(nextIdx, startIdx + 160));
    const windowBefore = fullText.slice(Math.max(0, startIdx - 160), startIdx);

    const parsed = new URL(rawUrl);
    let code = parsed.searchParams.get("pwd") ?? "";
    if (!code) {
      const codeMatch = windowAfter.match(/(?:提取码|密码|pwd)[：:\s=]*([A-Za-z0-9]{4})\b/i);
      if (codeMatch) code = codeMatch[1];
    }
    if (code) {
      parsed.searchParams.set("pwd", code);
    }

    // Extract optional filename or slug hint preceding the link on the same line or block.
    const hintMatch =
      windowBefore.match(/([A-Za-z0-9._-]+\.(?:exe|msi|dmg|pkg|appimage|deb|rpm|apk|ipa|zip|tar\.gz|7z))/i) ||
      lines.find((l) => l.includes(rawUrl.split("?")[0]))?.match(/^([a-z0-9]+(?:-[a-z0-9]+)*)\s+https:/i);

    results.push({
      url: `${parsed.origin}${parsed.pathname}`,
      code,
      normalizedUrl: parsed.toString(),
      hintTarget: hintMatch ? hintMatch[1] : "",
    });
  }

  return results;
}
