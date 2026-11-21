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
export async function keepAliveBaiduCookie(cookieOverride?: string): Promise<{
  valid: boolean;
  errno: number;
  bdstoken: string;
  cookie: string;
  updatedKeys: string[];
}> {
  let cookie = (cookieOverride ?? loadBaiduWebCookie()).trim();
  const persist = !cookieOverride && !process.env.BAIDU_COOKIE?.trim();
  if (!cookie) {
    return { valid: false, errno: -1, bdstoken: "", cookie: "", updatedKeys: [] };
  }

  const allUpdated = new Set<string>();
  const ua =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  const checkPanSession = async () => {
    const res = await fetch(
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
        const hopRes = await fetch(hopUrl, {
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
 * (e.g. "/apps/bypy/oss-index/localsend") using Baidu Netdisk Web API (/api/list + /share/pset).
 */
export async function createBaiduShareLink(
  remotePath: string,
  cookieOverride?: string,
): Promise<{ shareUrl: string; pwd: string } | null> {
  const persist = !cookieOverride && !process.env.BAIDU_COOKIE?.trim();
  const session = await keepAliveBaiduCookie(cookieOverride);
  if (!session.valid || !session.cookie) return null;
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
  const listRes = await fetch(listUrl, {
    headers: { ...baseHeaders, Cookie: cookie },
    signal: AbortSignal.timeout(15_000),
  });
  cookie = mergeBaiduSetCookies(cookie, readSetCookies(listRes), persist).cookie;
  if (!listRes.ok) return null;
  const listJson = (await listRes.json()) as {
    errno?: number;
    list?: Array<{ fs_id?: number; server_filename?: string; path?: string }>;
  };
  if (listJson.errno !== 0 || !Array.isArray(listJson.list)) return null;

  const entry = listJson.list.find(
    (item) => item.server_filename === targetName || item.path === normalized,
  );
  if (!entry?.fs_id) return null;

  const pwd = randomExtractCode();
  const body = new URLSearchParams({
    fid_list: JSON.stringify([entry.fs_id]),
    schannel: "4",
    channel_list: "[]",
    period: "0",
    pwd,
  });

  const shareRes = await fetch(`https://pan.baidu.com/share/pset?clienttype=0&app_id=250528&web=1${bdstokenParam}`, {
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
  if (!shareRes.ok) return null;
  const shareJson = (await shareRes.json()) as { errno?: number; link?: string };
  if (shareJson.errno !== 0 || !shareJson.link) return null;

  const shareUrl = `${shareJson.link}?pwd=${pwd}`;
  return { shareUrl, pwd };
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
