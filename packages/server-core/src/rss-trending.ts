import { createHash } from "node:crypto";
import { parseCanonicalGithubRepo } from "@openpick/shared/release-packages";

export const GITHUB_DAILY_TRENDING_RSS_URL = "https://rss.ljhboard.cn/github/trending/daily/any";
const MAX_RSS_BYTES = 2 * 1024 * 1024;
const MAX_RSS_ITEMS = 200;

export interface ParsedTrendingItem {
  sourcePosition: number;
  observedName: string;
  url: string;
}

export type ParseTrendingRssResult =
  | {
      ok: true;
      status: "valid" | "valid_empty";
      sourceUrl: string;
      bodyHash: string;
      fetchedAt: string;
      items: ParsedTrendingItem[];
    }
  | {
      ok: false;
      reasonCode: string;
      bodyHash: string;
    };

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function stripCdata(text: string): string {
  const trimmed = text.trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(trimmed);
  return cdata ? cdata[1]! : decodeXmlEntities(trimmed);
}

function extractTagText(block: string, tagName: string): string | null {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "i");
  const match = re.exec(block);
  return match ? stripCdata(match[1]!) : null;
}

function isValidDailyChannelLink(rawLink: string): boolean {
  try {
    const url = new URL(rawLink.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    const path = url.pathname.replace(/\/+$/, "").toLowerCase();
    if (host === "github.com") {
      return (path === "/trending" || path.startsWith("/trending/")) && url.searchParams.get("since") === "daily";
    }
    if (host === "rss.ljhboard.cn") {
      return path === "/github/trending/daily" || path.startsWith("/github/trending/daily/");
    }
    return false;
  } catch {
    return false;
  }
}

/** Verify XML tag nesting cleanly without expanding entities or allowing unclosed/mismatched elements. */
function isWellFormedXml(xml: string): boolean {
  let cleaned = xml
    .replace(/^\uFEFF/, "")
    .replace(/^\s*<\?xml\b[^?]*\?>/i, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  if (cleaned.includes("<![CDATA[") || cleaned.includes("<!--")) return false;
  const stack: string[] = [];
  let rootCount = 0;
  let idx = 0;
  while (idx < cleaned.length) {
    const lt = cleaned.indexOf("<", idx);
    if (lt === -1) {
      if (cleaned.slice(idx).trim() && stack.length === 0) return false;
      break;
    }
    if (cleaned.slice(idx, lt).trim() && stack.length === 0) return false;
    const gt = cleaned.indexOf(">", lt + 1);
    if (gt === -1) return false;
    const rawTag = cleaned.slice(lt + 1, gt).trim();
    if (!rawTag || rawTag.startsWith("!") || rawTag.startsWith("?")) return false;
    if (rawTag.startsWith("/")) {
      const name = rawTag.slice(1).trim().toLowerCase();
      if (!name || stack.length === 0 || stack[stack.length - 1] !== name) return false;
      stack.pop();
    } else if (rawTag.endsWith("/")) {
      const nameMatch = /^([a-zA-Z_:][\w:.-]*)/.exec(rawTag);
      if (!nameMatch) return false;
      if (stack.length === 0) rootCount += 1;
    } else {
      const nameMatch = /^([a-zA-Z_:][\w:.-]*)/.exec(rawTag);
      if (!nameMatch) return false;
      if (stack.length === 0) rootCount += 1;
      stack.push(nameMatch[1]!.toLowerCase());
    }
    idx = gt + 1;
  }
  return stack.length === 0 && rootCount === 1;
}

/**
 * Strictly parse RSSHub GitHub daily trending XML without external entities or DTD expansion.
 * Accepts only `https://github.com/{owner}/{repo}` root links and ignores HTML descriptions/scripts.
 */
export function parseGithubTrendingRss(xml: string, fetchedAt = new Date().toISOString()): ParseTrendingRssResult {
  const bodyHash = createHash("sha256").update(xml, "utf8").digest("hex");
  const bytes = Buffer.byteLength(xml, "utf8");
  if (bytes > MAX_RSS_BYTES) {
    return { ok: false, reasonCode: "oversized_body", bodyHash };
  }
  if (!xml.trim()) {
    return { ok: false, reasonCode: "empty_body", bodyHash };
  }
  // Reject DTD / external entity declarations outright to prevent XXE/billion-laughs attacks.
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    return { ok: false, reasonCode: "dtd_forbidden", bodyHash };
  }
  if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(xml)) {
    return { ok: false, reasonCode: "html_response", bodyHash };
  }
  if (!isWellFormedXml(xml)) {
    return { ok: false, reasonCode: "malformed_xml", bodyHash };
  }
  if (!/<rss\b[^>]*>[\s\S]*<channel\b[^>]*>[\s\S]*<\/channel>[\s\S]*<\/rss>\s*$/i.test(xml)) {
    return { ok: false, reasonCode: "invalid_rss_structure", bodyHash };
  }

  const channelMatch = /<channel\b[^>]*>([\s\S]*?)<\/channel>/i.exec(xml);
  if (!channelMatch) {
    return { ok: false, reasonCode: "missing_channel", bodyHash };
  }
  const channelBody = channelMatch[1]!;
  // Strip <item> blocks when inspecting channel metadata so item text cannot spoof `since=daily`.
  const channelHeader = channelBody.replace(/<item\b[^>]*>[\s\S]*?<\/item>/gi, "");
  if (/<item\b/i.test(channelHeader)) {
    return { ok: false, reasonCode: "truncated_item", bodyHash };
  }
  const channelLink = extractTagText(channelHeader, "link") ?? "";
  if (!isValidDailyChannelLink(channelLink)) {
    return { ok: false, reasonCode: "missing_daily_channel", bodyHash };
  }

  const itemMatches = Array.from(channelBody.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi));
  if (itemMatches.length > MAX_RSS_ITEMS) {
    return { ok: false, reasonCode: "too_many_items", bodyHash };
  }
  if (itemMatches.length === 0) {
    return {
      ok: true,
      status: "valid_empty",
      sourceUrl: GITHUB_DAILY_TRENDING_RSS_URL,
      bodyHash,
      fetchedAt,
      items: [],
    };
  }

  const items: ParsedTrendingItem[] = [];
  for (let i = 0; i < itemMatches.length; i++) {
    const rawLink = extractTagText(itemMatches[i]![1]!, "link")?.trim() ?? "";
    const parsedRepo = parseCanonicalGithubRepo(rawLink);
    if (!parsedRepo) {
      return { ok: false, reasonCode: "invalid_item_url", bodyHash };
    }
    items.push({
      sourcePosition: i + 1,
      observedName: `${parsedRepo.owner}/${parsedRepo.repo}`,
      url: parsedRepo.url,
    });
  }

  return {
    ok: true,
    status: "valid",
    sourceUrl: GITHUB_DAILY_TRENDING_RSS_URL,
    bodyHash,
    fetchedAt,
    items,
  };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
}

export async function fetchGithubTrendingDailyRss(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 30_000,
): Promise<ParseTrendingRssResult & { retryAfterSeconds?: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(GITHUB_DAILY_TRENDING_RSS_URL, {
      method: "GET",
      headers: {
        "User-Agent": "SoftRack-Weekly/1.0",
        Accept: "application/rss+xml, application/xml, text/xml",
      },
      // Never follow redirects off the fixed self-hosted RSSHub origin.
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) {
      const rawRetry = res.headers.get("retry-after")?.trim();
      const retryAfterSeconds = rawRetry && /^\d+$/.test(rawRetry) ? Math.min(86_400, Number(rawRetry)) : undefined;
      void res.body?.cancel().catch(() => {});
      return {
        ok: false,
        reasonCode: res.status === 429 ? "rate_limited" : `http_${res.status}`,
        bodyHash: "",
        retryAfterSeconds,
      };
    }
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("xml")) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, reasonCode: "non_xml_content_type", bodyHash: "" };
    }
    const text = await readBoundedText(res, MAX_RSS_BYTES);
    if (text === null) {
      return { ok: false, reasonCode: "oversized_body", bodyHash: "" };
    }
    return parseGithubTrendingRss(text, new Date().toISOString());
  } catch (error) {
    const aborted = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
    return { ok: false, reasonCode: aborted ? "timeout" : "network_error", bodyHash: "" };
  } finally {
    clearTimeout(timer);
  }
}
