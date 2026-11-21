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

export function loadBaiduWebCookie(): string {
  const envCookie = process.env.BAIDU_COOKIE?.trim();
  if (envCookie) return envCookie;
  const cookiePath = path.join(os.homedir(), ".bypy", "cookie.txt");
  if (fs.existsSync(cookiePath)) {
    return fs.readFileSync(cookiePath, "utf8").trim();
  }
  return "";
}

/**
 * Automatically creates a public Baidu Netdisk share link (?pwd=xxxx) for a remote path
 * (e.g. "/apps/bypy/oss-index/localsend") using Baidu Netdisk Web API (/api/list + /share/pset).
 */
export async function createBaiduShareLink(
  remotePath: string,
  cookieOverride?: string,
): Promise<{ shareUrl: string; pwd: string } | null> {
  const cookie = (cookieOverride ?? loadBaiduWebCookie()).trim();
  if (!cookie) return null;

  const normalized = remotePath.replace(/\/+$/, "");
  const parentDir = path.posix.dirname(normalized);
  const targetName = path.posix.basename(normalized);

  const headers: Record<string, string> = {
    Cookie: cookie,
    Referer: "https://pan.baidu.com/disk/main",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  };

  const listUrl = `https://pan.baidu.com/api/list?clienttype=0&app_id=250528&web=1&dir=${encodeURIComponent(parentDir)}&num=200&page=1`;
  const listRes = await fetch(listUrl, { headers, signal: AbortSignal.timeout(15_000) });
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

  const shareRes = await fetch("https://pan.baidu.com/share/pset?clienttype=0&app_id=250528&web=1", {
    method: "POST",
    headers: {
      ...headers,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });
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
