import { createHash } from "node:crypto";
import { isIP } from "node:net";

const README_CANDIDATES = [
  "README.md",
  "readme.md",
  "README.zh-CN.md",
  "README.zh.md",
  "README.rst",
  "README.txt",
  ".github/README.md",
  "docs/README.md",
];

// Topics or title keywords that signal non-executable lists, tutorials, or study repos (OpenAlternative-style filter).
const NON_SOFTWARE_KEYWORDS = [
  "awesome",
  "awesome-list",
  "tutorial",
  "tutorials",
  "interview",
  "roadmap",
  "cheatsheet",
  "cheat-sheet",
  "books",
  "free-books",
  "leetcode",
  "course",
  "dotfiles",
  "papers",
  "curriculum",
];

// Foreign locale builds to skip when a repo publishes dozens of per-language archives (keeps zh-CN/zh-Hans/en/i18n).
const SKIP_LOCALE_RE = /_(de|fr|it|ja|ko|pl|pt-BR|ru|es|nl|tr|uk|vi|zh-Hant)_/i;

// Non-installer auxiliary files in GitHub Releases.
const AUX_FILE_RE =
  /(^RELEASES$|\.sha256$|\.sha512$|\.md5$|\.sig$|\.asc$|\.pem$|\.blockmap$|\.yml$|\.yaml$|\.nupkg$|^sha256sums|^checksums|^FindInFiles-)/i;

export interface ParsedReleaseAsset {
  fileName: string;
  os: "Windows" | "macOS" | "Linux" | "Android" | "iOS";
  arch: "x64" | "arm64" | "arm32" | "x86" | "universal" | "";
  format: string;
  sizeLabel: string;
  officialUrl: string;
  sha256: string;
}

export function parseGithubRepo(repositoryUrl: string): { owner: string; repo: string } | null {
  try {
    const parsed = new URL(repositoryUrl);
    if (parsed.hostname !== "github.com") return null;
    const parts = parsed.pathname.replace(/\.git$/i, "").split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return { owner: parts[0], repo: parts[1] };
  } catch {
    return null;
  }
}

export function classifyReleaseAsset(
  fileName: string,
  fallbackPlatform = "",
): { os: ParsedReleaseAsset["os"]; arch: ParsedReleaseAsset["arch"]; format: string } | null {
  const base = fileName.trim();
  if (!base || AUX_FILE_RE.test(base) || SKIP_LOCALE_RE.test(base)) return null;
  if (/^Source code/i.test(base)) return null;

  const lower = base.toLowerCase();

  let format = "";
  if (lower.endsWith(".appimage")) format = "AppImage";
  else if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) format = "TAR.GZ";
  else if (lower.endsWith(".tar.xz")) format = "TAR.XZ";
  else if (lower.endsWith(".exe")) format = "EXE";
  else if (lower.endsWith(".msi")) format = "MSI";
  else if (lower.endsWith(".msix")) format = "MSIX";
  else if (lower.endsWith(".dmg")) format = "DMG";
  else if (lower.endsWith(".pkg")) format = "PKG";
  else if (lower.endsWith(".deb")) format = "DEB";
  else if (lower.endsWith(".rpm")) format = "RPM";
  else if (lower.endsWith(".apk")) format = "APK";
  else if (lower.endsWith(".ipa")) format = "IPA";
  else if (lower.endsWith(".zip")) format = "ZIP";
  else if (lower.endsWith(".7z")) format = "7Z";
  else return null;

  let os: ParsedReleaseAsset["os"] | null = null;
  if (format === "APK" || lower.includes("android")) os = "Android";
  else if (format === "IPA" || /(?:^|[-_.])ios(?:[-_.]|$)/.test(lower)) os = "iOS";
  else if (format === "DMG" || format === "PKG" || /macos|darwin|osx|mac-/.test(lower)) os = "macOS";
  else if (
    format === "EXE" ||
    format === "MSI" ||
    format === "MSIX" ||
    /windows|win32|win64|[-_.]win[-_.]/.test(lower)
  ) {
    os = "Windows";
  } else if (
    format === "AppImage" ||
    format === "DEB" ||
    format === "RPM" ||
    /linux|ubuntu|debian|fedora|appimage/.test(lower)
  ) {
    os = "Linux";
  } else {
    const fb = fallbackPlatform.toLowerCase();
    const mentioned = ["windows", "macos", "linux", "android", "ios"].filter((p) => fb.includes(p));
    if (mentioned.length === 1) {
      const only = mentioned[0];
      os =
        only === "windows"
          ? "Windows"
          : only === "macos"
            ? "macOS"
            : only === "linux"
              ? "Linux"
              : only === "android"
                ? "Android"
                : "iOS";
    } else if (/avx2|avx512/i.test(lower)) {
      os = "Windows";
    }
  }

  if (!os) return null;

  let arch: ParsedReleaseAsset["arch"] = "";
  if (/universal|all-arch/.test(lower)) arch = "universal";
  else if (/arm64|arm-64|arm_64|aarch64|armv8|apple-silicon/.test(lower)) arch = "arm64";
  else if (/x86_64|x86-64|x64|amd64|win64|avx2|avx512/.test(lower)) arch = "x64";
  else if (/arm32|arm[-_]32|armeabi|armv[67]|armhf|armel/.test(lower)) arch = "arm32";
  else if (/x86|(?:^|[-_.])i?[3-6]86(?=[-_.]|$)|win32|ia32/.test(lower)) arch = "x86";
  else if (os === "macOS" && format === "DMG") arch = "universal";

  return { os, arch, format };
}

const PRE_RELEASE_TAG_RE = /(?:^|[-_.])(?:alpha|beta|rc|nightly|canary|dev|preview)(?:[-_.\d]|$)/i;

/**
 * Race a GitHub HTTP operation (headers + body) against a hard timer in case
 * the runtime fails to abort a stalled socket when AbortSignal fires.
 */
async function withGithubTimeout<T>(
  timeoutMs: number,
  label: string,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`GitHub 请求超时 (${timeoutMs}ms): ${label}`);
      err.name = "TimeoutError";
      controller.abort(err);
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([task(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function fetchLatestGithubReleaseTag(
  repositoryUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 12_000,
): Promise<string> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) throw new Error("无效的 GitHub 仓库地址");
  const { owner, repo } = parsed;
  return withGithubTimeout(timeoutMs, `${owner}/${repo} releases/latest`, async (signal) => {
    let currentUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
    for (let hops = 0; hops < 5; hops++) {
      const res = await fetchImpl(currentUrl, {
        headers: { "User-Agent": "oss-index" },
        redirect: "manual",
        signal,
      });
      const location = res.headers.get("location");
      void res.body?.cancel().catch(() => {});
      if (res.status >= 300 && res.status < 400 && location) {
        const nextUrl = new URL(location, currentUrl).toString();
        const m = nextUrl.match(/\/releases\/tag\/([^?#]+)/);
        if (m) return decodeURIComponent(m[1]);
        currentUrl = nextUrl;
        continue;
      }
      const m = res.url.match(/\/releases\/tag\/([^?#]+)/);
      if (m) return decodeURIComponent(m[1]);
      break;
    }
    throw new Error(`仓库 ${owner}/${repo} 暂无可用的 Release 发布版本`);
  });
}

export async function fetchRecentGithubReleaseTags(repositoryUrl: string, limit = 5): Promise<string[]> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) throw new Error("无效的 GitHub 仓库地址");
  const { owner, repo } = parsed;
  const html = await withGithubTimeout(12_000, `${owner}/${repo} releases`, async (signal) => {
    const res = await fetch(`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`, {
      headers: { "User-Agent": "oss-index" },
      signal,
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new Error(`无法获取 ${owner}/${repo} 的历史版本列表 (${res.status})`);
    }
    return res.text();
  });
  const tagRegex = new RegExp(`/${owner}/${repo}/releases/tag/([^"'?#<\\s]+)`, "gi");
  const tags: string[] = [];
  for (const match of html.matchAll(tagRegex)) {
    const rawTag = decodeURIComponent(match[1]);
    if (PRE_RELEASE_TAG_RE.test(rawTag)) continue;
    if (!tags.includes(rawTag)) tags.push(rawTag);
    if (tags.length >= limit) break;
  }
  return tags;
}

export async function fetchGithubReleasePackages(
  repositoryUrl: string,
  knownTag = "",
  fallbackPlatform = "",
): Promise<{ tag: string; packages: ParsedReleaseAsset[] }> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) throw new Error("无效的 GitHub 仓库地址");
  const { owner, repo } = parsed;

  let tag = knownTag.trim();
  if (!tag) {
    tag = await fetchLatestGithubReleaseTag(repositoryUrl);
  }

  const expandedUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/expanded_assets/${encodeURIComponent(tag)}`;
  const html = await withGithubTimeout(12_000, `${owner}/${repo} expanded_assets`, async (signal) => {
    const res = await fetch(expandedUrl, {
      headers: { "User-Agent": "oss-index" },
      signal,
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new Error(`无法获取 ${owner}/${repo} (${tag}) 的发行安装包列表`);
    }
    return res.text();
  });
  const rows = html.match(/<li[^>]*class="[^"]*Box-row[^"]*"[\s\S]*?<\/li>/g) ?? [];
  const packages: ParsedReleaseAsset[] = [];

  for (const row of rows) {
    const hrefMatch = row.match(/href="(\/[^"]+\/releases\/download\/[^"]+)"/);
    if (!hrefMatch) continue;
    const relativeHref = hrefMatch[1];
    const fileName = decodeURIComponent(relativeHref.split("/").pop() ?? "");
    const classified = classifyReleaseAsset(fileName, fallbackPlatform);
    if (!classified) continue;

    const shaMatch = row.match(/sha256:([a-f0-9]{64})/i);
    const sizeMatch = row.match(/>(\d+(?:\.\d+)?\s*(?:bytes?|KiB|MiB|GiB|TiB|KB|MB|GB|TB|B))<\/span>/i);

    packages.push({
      fileName,
      os: classified.os,
      arch: classified.arch,
      format: classified.format,
      sizeLabel: sizeMatch ? sizeMatch[1].trim() : "",
      officialUrl: `https://github.com${relativeHref}`,
      sha256: shaMatch ? shaMatch[1].toLowerCase() : "",
    });
  }

  return { tag, packages };
}

export type GithubRepoApiResult =
  | {
      ok: true;
      data: {
        repoId: string;
        fullName: string;
        htmlUrl: string;
        description: string;
        homepage: string;
        language: string;
        topics: string[];
        fork: boolean;
        defaultBranch: string;
        stars: number;
        archived: boolean;
        disabled: boolean;
        pushedAt: string | null;
        licenseSpdx: string;
        observedAt: string;
      };
    }
  | {
      ok: false;
      status: number;
      reason: string;
      retryAfterSeconds?: number;
    };

function parseRetryAfterHeader(res: Response): number | undefined {
  const raw = res.headers.get("retry-after")?.trim();
  if (raw && /^\d+$/.test(raw)) return Math.min(86_400, Number(raw));
  const reset = res.headers.get("x-ratelimit-reset")?.trim();
  if (reset && /^\d+$/.test(reset)) {
    const delta = Math.ceil(Number(reset) - Date.now() / 1000);
    if (delta > 0) return Math.min(86_400, delta);
  }
  return undefined;
}

/** Verify repository identity, public visibility, archived state, and exact star count via GitHub REST API. */
export async function fetchGithubRepoApiMetadata(
  repositoryUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 12_000,
): Promise<GithubRepoApiResult> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) return { ok: false, status: 400, reason: "invalid_repo_url" };
  const { owner, repo } = parsed;
  const token = process.env.GITHUB_TOKEN?.trim();

  try {
    return await withGithubTimeout(timeoutMs, `${owner}/${repo} repo API`, async (signal) => {
      const res = await fetchImpl(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        {
          headers: {
            "User-Agent": "oss-index",
            Accept: "application/vnd.github+json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal,
        },
      );
      if (!res.ok) {
        const retryAfterSeconds = parseRetryAfterHeader(res);
        void res.body?.cancel().catch(() => {});
        const reason =
          res.status === 404 ? "not_found" : res.status === 403 || res.status === 429 ? "rate_limited" : `http_${res.status}`;
        return { ok: false as const, status: res.status, reason, retryAfterSeconds };
      }
      const json = (await res.json()) as Record<string, unknown>;
      const rawId = json.id;
      const validId = typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0
        ? String(rawId)
        : typeof rawId === "string" && /^[1-9]\d{0,18}$/.test(rawId)
          ? rawId
          : null;
      const fullName = typeof json.full_name === "string" ? json.full_name.trim() : "";
      const htmlUrl = typeof json.html_url === "string" ? json.html_url.trim() : "";
      if (!validId || !fullName || !htmlUrl.startsWith("https://github.com/")) {
        return { ok: false as const, status: 502, reason: "invalid_payload" };
      }
      if (json.private === true || (typeof json.visibility === "string" && json.visibility !== "public")) {
        return { ok: false as const, status: 403, reason: "not_public" };
      }
      const stars =
        typeof json.stargazers_count === "number" && Number.isInteger(json.stargazers_count) && json.stargazers_count >= 0
          ? json.stargazers_count
          : -1;
      if (stars < 0) return { ok: false as const, status: 502, reason: "invalid_stars" };
      const pushedAt =
        typeof json.pushed_at === "string" && Number.isFinite(Date.parse(json.pushed_at))
          ? new Date(Date.parse(json.pushed_at)).toISOString()
          : json.pushed_at === null
            ? null
            : null;
      const rawLicense = json.license as { spdx_id?: unknown } | null | undefined;
      const spdx =
        rawLicense && typeof rawLicense.spdx_id === "string" && rawLicense.spdx_id !== "NOASSERTION"
          ? rawLicense.spdx_id.trim()
          : "";
      return {
        ok: true as const,
        data: {
          repoId: validId,
          fullName,
          htmlUrl,
          description: typeof json.description === "string" ? json.description.trim() : "",
          homepage: typeof json.homepage === "string" ? json.homepage.trim() : "",
          language: typeof json.language === "string" ? json.language.trim() : "",
          topics: Array.isArray(json.topics) ? json.topics.filter((t): t is string => typeof t === "string") : [],
          fork: Boolean(json.fork),
          defaultBranch: typeof json.default_branch === "string" && json.default_branch.trim() ? json.default_branch.trim() : "HEAD",
          stars,
          archived: Boolean(json.archived),
          disabled: Boolean(json.disabled),
          pushedAt,
          licenseSpdx: spdx,
          observedAt: new Date().toISOString(),
        },
      };
    });
  } catch (error) {
    const isTimeout = error instanceof Error && error.name === "TimeoutError";
    return { ok: false, status: 0, reason: isTimeout ? "timeout" : "network_error" };
  }
}

/** One longer retry for transient review metadata failures only. */
export async function fetchReviewMetadata(url: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch) {
  const first = await fetchGithubRepoApiMetadata(url, fetchImpl);
  if (first.ok || signal.aborted || !["timeout", "network_error"].includes(first.reason)) return first;
  return fetchGithubRepoApiMetadata(url, fetchImpl, 24_000);
}

export type LatestOfficialReleaseResult =
  | { ok: true; status: "found"; tagName: string; publishedAt: string | null; htmlUrl: string; checkedAt: string }
  | { ok: true; status: "none"; checkedAt: string }
  | { ok: false; status: number; reason: string; retryAfterSeconds?: number };

/** Fetch GitHub's designated Latest non-draft, non-prerelease release via REST API. */
export async function fetchLatestOfficialRelease(
  repositoryUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 12_000,
): Promise<LatestOfficialReleaseResult> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) return { ok: false, status: 400, reason: "invalid_repo_url" };
  const { owner, repo } = parsed;
  const token = process.env.GITHUB_TOKEN?.trim();

  try {
    return await withGithubTimeout(timeoutMs, `${owner}/${repo} latest release API`, async (signal) => {
      const res = await fetchImpl(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`,
        {
          headers: {
            "User-Agent": "oss-index",
            Accept: "application/vnd.github+json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal,
        },
      );
      if (res.status === 404) {
        void res.body?.cancel().catch(() => {});
        return { ok: true as const, status: "none" as const, checkedAt: new Date().toISOString() };
      }
      if (!res.ok) {
        const retryAfterSeconds = parseRetryAfterHeader(res);
        void res.body?.cancel().catch(() => {});
        return {
          ok: false as const,
          status: res.status,
          reason: res.status === 403 || res.status === 429 ? "rate_limited" : `http_${res.status}`,
          retryAfterSeconds,
        };
      }
      const json = (await res.json()) as {
        tag_name?: unknown;
        published_at?: unknown;
        html_url?: unknown;
        draft?: unknown;
        prerelease?: unknown;
      };
      if (json.draft === true || json.prerelease === true) {
        return { ok: true as const, status: "none" as const, checkedAt: new Date().toISOString() };
      }
      const tagName = typeof json.tag_name === "string" ? json.tag_name.trim() : "";
      if (!tagName) return { ok: false as const, status: 502, reason: "missing_tag" };
      const publishedAt =
        typeof json.published_at === "string" && Number.isFinite(Date.parse(json.published_at))
          ? new Date(Date.parse(json.published_at)).toISOString()
          : null;
      const htmlUrl =
        typeof json.html_url === "string" && json.html_url.startsWith("https://github.com/")
          ? json.html_url
          : `https://github.com/${owner}/${repo}/releases/tag/${encodeURIComponent(tagName)}`;
      return {
        ok: true as const,
        status: "found" as const,
        tagName,
        publishedAt,
        htmlUrl,
        checkedAt: new Date().toISOString(),
      };
    });
  } catch (error) {
    const isTimeout = error instanceof Error && error.name === "TimeoutError";
    return { ok: false, status: 0, reason: isTimeout ? "timeout" : "network_error" };
  }
}

/**
 * 获取指定 Release tag 的官方更新日志（Markdown 原文）。
 * 返回 `""` 表示该 Release 确实无更新说明；返回 `null` 表示网络/限流临时失败，应留待下轮重试。
 */
export async function fetchGithubReleaseNotes(repositoryUrl: string, tag: string): Promise<string | null> {
  const parsed = parseGithubRepo(repositoryUrl);
  const cleanTag = tag.trim();
  if (!parsed || !cleanTag) return "";
  const { owner, repo } = parsed;
  const token = process.env.GITHUB_TOKEN?.trim();

  try {
    const result = await withGithubTimeout(10_000, `${owner}/${repo} release notes API`, async (signal) => {
      const apiRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/tags/${encodeURIComponent(cleanTag)}`,
        {
          headers: {
            "User-Agent": "oss-index",
            Accept: "application/vnd.github+json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal,
        },
      );
      if (apiRes.ok) {
        const json = (await apiRes.json()) as { body?: unknown };
        if (typeof json.body === "string" && json.body.trim()) {
          return json.body.trim().slice(0, 20_000);
        }
        return "";
      }
      void apiRes.body?.cancel().catch(() => {});
      if (apiRes.status === 404) return "";
      return undefined;
    });
    if (result !== undefined) return result;
  } catch {
    // Fall back to HTML release page below.
  }

  try {
    const html = await withGithubTimeout(10_000, `${owner}/${repo} release notes HTML`, async (signal) => {
      const pageRes = await fetch(
        `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/tag/${encodeURIComponent(cleanTag)}`,
        {
          headers: { "User-Agent": "oss-index" },
          signal,
        },
      );
      if (pageRes.status === 404) {
        void pageRes.body?.cancel().catch(() => {});
        return "";
      }
      if (!pageRes.ok) {
        void pageRes.body?.cancel().catch(() => {});
        return null;
      }
      return pageRes.text();
    });
    if (html === null || html === "") return html;
    const match = html.match(/<div[^>]*class="[^"]*markdown-body[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    if (!match?.[1]) return "";
    const text = match[1]
      .replace(/<li[^>]*>/gi, "\n- ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|h[1-6]|div|ul|ol)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return text.slice(0, 20_000);
  } catch {
    return null;
  }
}

/**
 * OpenAlternative-inspired candidate filter for automated GitHub software ingestion:
 * ensures high-star repos are real, active, licensed end-user software with downloadable release packages.
 */
export function evaluateGithubRepoCandidate(input: {
  name: string;
  description?: string | null;
  topics?: string[];
  stars: number;
  archived?: boolean;
  disabled?: boolean;
  fork?: boolean;
  licenseSpdx?: string | null;
  pushedAt?: string | null;
  packagesCount: number;
  minStars?: number;
}): { eligible: boolean; reason?: string } {
  const minStars = input.minStars ?? 200;
  if (input.archived || input.disabled) return { eligible: false, reason: "项目已归档或停用" };
  if (input.fork) return { eligible: false, reason: "跳过 Fork 仓库" };
  if (input.stars < minStars) return { eligible: false, reason: `Star 数 (${input.stars}) 低于阈值 (${minStars})` };
  if (!input.licenseSpdx || input.licenseSpdx === "NOASSERTION") {
    return { eligible: false, reason: "缺少明确的开源许可证，不可自动分发安装包" };
  }
  if (input.packagesCount <= 0) {
    return { eligible: false, reason: "Release 中没有可下载的客户端安装包" };
  }

  const combined = `${input.name} ${input.description ?? ""} ${(input.topics ?? []).join(" ")}`.toLowerCase();
  for (const kw of NON_SOFTWARE_KEYWORDS) {
    if (new RegExp(`(?:^|[-_\\s])${kw}(?:$|[-_\\s])`, "i").test(combined)) {
      return { eligible: false, reason: `命中文档/榜单/教程特征词 (${kw})` };
    }
  }

  if (input.pushedAt) {
    const ageDays = (Date.now() - new Date(input.pushedAt).getTime()) / (1000 * 3600 * 24);
    if (ageDays > 540) return { eligible: false, reason: "超过 18 个月未更新，跳过自动收录" };
  }

  return { eligible: true };
}

export async function fetchGithubReadme(repositoryUrl: string): Promise<{ readme: string; sourceUrl: string }> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) throw new Error("无效的 GitHub 仓库地址");
  const { owner, repo } = parsed;
  const repoPath = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const apiUrl = `https://api.github.com/repos/${repoPath}/readme`;
  const token = process.env.GITHUB_TOKEN?.trim();
  let lastFailure: unknown;

  async function read(sourceUrl: string, headers: Record<string, string> = {}) {
    try {
      const res = await withGithubTimeout(10_000, sourceUrl, async (signal) => {
        const response = await fetch(sourceUrl, {
          headers: { "User-Agent": "oss-index", ...headers },
          signal,
        });
        if (response.ok) {
          return { ok: true as const, status: response.status, text: (await response.text()).slice(0, 180_000) };
        }
        void response.body?.cancel().catch(() => {});
        return { ok: false as const, status: response.status, text: "" };
      });
      if (res.ok) {
        if (res.text.trim()) return { readme: res.text, sourceUrl };
      } else if (res.status !== 404) {
        lastFailure = new Error(`HTTP ${res.status} (${new URL(sourceUrl).hostname})`);
      }
    } catch (error) {
      lastFailure = error;
    }
    return undefined;
  }

  const readCanonicalApi = () =>
    read(apiUrl, {
      Accept: "application/vnd.github.raw+json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    });

  // 有 GITHUB_TOKEN 时优先走 REST API（5000 req/h）；无 token 时先走不限 API 配额的 raw.githubusercontent.com，避免耗尽 60 req/h 匿名配额
  if (token) {
    const canonical = await readCanonicalApi();
    if (canonical) return canonical;
  }

  for (const filename of README_CANDIDATES) {
    const fallback = await read(`https://raw.githubusercontent.com/${repoPath}/HEAD/${filename}`);
    if (fallback) return fallback;
  }

  if (!token) {
    const canonical = await readCanonicalApi();
    if (canonical) return canonical;
  }

  const detail = lastFailure instanceof Error ? `（${lastFailure.message}）` : "";
  throw new Error(`未能从 GitHub 仓库 ${owner}/${repo} 读取到 README${detail}`);
}

const DISCOVERY_TOPICS = [
  "desktop-app",
  "windows-app",
  "macos-app",
  "tauri-app",
  "electron-app",
  "cross-platform-app",
] as const;

const NON_SNAPSHOT_IMAGE_RE =
  /shields\.io|badgen\.net|img\.shields|star-history|opencollective|buymeacoffee|ko-fi\.com|patreon\.com|paypal|sponsors?|contrib\.rocks|contributors?|github-readme-stats|codecov\.io|coveralls\.io|travis-ci|circleci|repology\.org|visitor-badge|komarev\.com|producthunt\.com|trendshift\.io|ossinsight\.io|\/actions\/workflows\/|badge|get-it-on|google-play|app-store|apple-badges|flathub\.org\/api\/badge|snapcraft\.io\/static|microsoft\.com\/store|favicon|avatars\.githubusercontent\.com/i;

const SNAPSHOT_PREFER_RE =
  /screenshot|preview|demo|showcase|screen|desktop|window|interface|overview|banner|hero|cover|gallery|main[-_]?ui|app[-_]?ui/i;

const LOGO_ONLY_RE = /(?:^|[/\-_.])(?:logo|icon|brand|wordmark|mark)(?:[/\-_.]|$)/i;

function resolveSnapshotAssetUrl(rawUrl: string, repositoryUrl: string): string | null {
  const cleaned = rawUrl.trim().replace(/^<|>$/g, "").replace(/\s+["'][^"']*["']\s*$/, "").trim();
  if (!cleaned || cleaned.startsWith("data:") || cleaned.startsWith("#")) return null;
  const parsedRepo = parseGithubRepo(repositoryUrl);

  let resolved = cleaned;
  if (!/^https?:\/\//i.test(resolved)) {
    if (!parsedRepo) return null;
    const cleanPath = resolved.replace(/^\.?\//, "");
    resolved = `https://raw.githubusercontent.com/${encodeURIComponent(parsedRepo.owner)}/${encodeURIComponent(parsedRepo.repo)}/HEAD/${cleanPath}`;
  } else {
    // 将 github.com/owner/repo/blob/<ref>/<path> 转为可直接渲染的 raw.githubusercontent.com 地址
    const blobMatch = resolved.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+?)(?:\?raw=true)?$/i);
    if (blobMatch) {
      resolved = `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}/${blobMatch[4]}`;
    }
  }

  try {
    const u = new URL(resolved);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** 从项目 README 中按优先级提取候选软件界面快照（HTTPS 地址列表），自动过滤徽章、赞助按钮与鸣谢区的第三方配图 */
export function extractReadmeSnapshotCandidates(readme: string, repositoryUrl: string): string[] {
  if (!readme.trim()) return [];
  // 截断末尾的鸣谢/赞助/贡献者章节，避免把依赖库 Banner 当成软件自身快照
  const trimmedReadme = readme.replace(
    /\n#{1,3}\s+(?:sponsors?|backers?|donat(?:e|ion)|acknowledg(?:e)?ments?|credits?|contributors?|powered\s+by|built\s+with|鸣谢|致谢|赞助)[\s\S]*$/i,
    "",
  );
  const parsedRepo = parseGithubRepo(repositoryUrl);
  const ownRepoNeedle = parsedRepo ? `${parsedRepo.owner}/${parsedRepo.repo}`.toLowerCase() : "";
  const ownOwnerNeedle = parsedRepo ? parsedRepo.owner.toLowerCase() : "";

  const candidates: Array<{ url: string; score: number; order: number }> = [];
  const seen = new Set<string>();
  let order = 0;

  const consider = (rawUrl: string, alt: string, widthPx?: number, heightPx?: number) => {
    const url = resolveSnapshotAssetUrl(rawUrl, repositoryUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);

    const parsedUrl = new URL(url);
    const pathname = parsedUrl.pathname.toLowerCase();
    if (/\.(?:ico|mp4|webm|mov|pdf)$/i.test(pathname)) return;
    if (/\.svg$/i.test(pathname) && !SNAPSHOT_PREFER_RE.test(`${alt} ${pathname}`)) return;
    if (NON_SNAPSHOT_IMAGE_RE.test(`${url} ${alt}`)) return;
    if ((widthPx !== undefined && widthPx > 0 && widthPx < 180) || (heightPx !== undefined && heightPx > 0 && heightPx < 120)) {
      return;
    }

    const combined = `${alt} ${pathname}`;
    const isLogoLike = LOGO_ONLY_RE.test(combined) && !SNAPSHOT_PREFER_RE.test(combined);
    if (isLogoLike) return;

    let score = 10;
    if (SNAPSHOT_PREFER_RE.test(combined)) score += 35;
    if (/\.(?:png|webp|jpe?g|gif)$/i.test(pathname)) score += 15;
    if (/github\.com\/user-attachments\/assets\/|user-images\.githubusercontent\.com/i.test(url)) {
      score += 22;
    } else if (ownRepoNeedle && url.toLowerCase().includes(ownRepoNeedle)) {
      score += 24;
    } else if (ownOwnerNeedle && parsedUrl.hostname.toLowerCase().includes(ownOwnerNeedle)) {
      score += 18;
    } else if (/raw\.githubusercontent\.com/i.test(url)) {
      // 其他无关仓库的 raw 图片降权，避免误用依赖库 Banner
      score -= 10;
    }
    if (widthPx !== undefined && widthPx >= 400) score += 10;

    candidates.push({ url, score, order: order++ });
  };

  for (const match of trimmedReadme.matchAll(/!\[([^\]]*)\]\(([^)\s]+(?:\s+["'][^"']*["'])?)\)/g)) {
    consider(match[2] ?? "", match[1] ?? "");
  }
  for (const match of trimmedReadme.matchAll(/<img\b([^>]+)>/gi)) {
    const attrs = match[1] ?? "";
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    if (!srcMatch) continue;
    const altMatch = attrs.match(/\balt=["']([^"']*)["']/i);
    const wMatch = attrs.match(/\bwidth=["']?(\d+)(?:px)?["']?/i);
    const hMatch = attrs.match(/\bheight=["']?(\d+)(?:px)?["']?/i);
    consider(
      srcMatch[1] ?? "",
      altMatch?.[1] ?? "",
      wMatch ? Number(wMatch[1]) : undefined,
      hMatch ? Number(hMatch[1]) : undefined,
    );
  }

  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  return candidates.map((c) => c.url);
}

/** 从项目 README 中提取最适合作为软件界面快照的高质量 HTTPS 截图地址，自动过滤徽章、赞助按钮与鸣谢区的第三方配图 */
export function extractReadmeSnapshotUrl(readme: string, repositoryUrl: string): string {
  return extractReadmeSnapshotCandidates(readme, repositoryUrl)[0] ?? "";
}

export type SnapshotProbeResult = "ok" | "broken" | "unknown";

function isSafeExternalImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.|\[::1\]|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** 轻量校验外链快照图是否有效可访问：返回 ok（可访问图片）、broken（确定失效/404/HTML页）或 unknown（网络抖动，不误删旧图） */
export async function probeSnapshotImageReachable(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SnapshotProbeResult> {
  const url = rawUrl.trim();
  if (!url || !isSafeExternalImageUrl(url)) return "broken";

  const evaluateResponse = (res: Response): SnapshotProbeResult | "retry-get" => {
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (res.ok) {
      if (ct.includes("text/html")) return "broken";
      if (!ct || ct.startsWith("image/") || ct.includes("octet-stream")) return "ok";
      return "broken";
    }
    if (res.status === 405 || res.status === 403) return "retry-get";
    if (res.status === 404 || res.status === 410 || res.status === 400) return "broken";
    return "unknown";
  };

  const isSafeProbeUrl = (raw: string): boolean => {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
      if (parsed.username || parsed.password) return false;
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$|\.$/g, "");
      if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
        return false;
      }
      const ipVer = isIP(host);
      if (ipVer === 6) return false;
      if (ipVer === 4) {
        const parts = host.split(".").map(Number);
        const [a = 0, b = 0] = parts;
        if (
          a === 0 ||
          a === 10 ||
          a === 127 ||
          (a === 100 && b >= 64 && b <= 127) ||
          (a === 169 && b === 254) ||
          (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && b === 168) ||
          a >= 224
        ) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  };

  const fetchManual = async (method: "HEAD" | "GET", headers: Record<string, string>): Promise<Response | null> => {
    let current = url;
    for (let hop = 0; hop < 4; hop++) {
      if (!isSafeProbeUrl(current)) return null;
      const res = await fetchImpl(current, {
        method,
        redirect: "manual",
        headers,
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        void res.body?.cancel().catch(() => {});
        if (!location || hop === 3) return null;
        current = new URL(location, current).toString();
        continue;
      }
      return res;
    }
    return null;
  };

  try {
    const headRes = await fetchManual("HEAD", { "User-Agent": "OpenPick-Snapshot-Probe/1.0" });
    if (!headRes) return "broken";
    void headRes.body?.cancel().catch(() => {});
    const headVerdict = evaluateResponse(headRes);
    if (headVerdict !== "retry-get") return headVerdict;

    const getRes = await fetchManual("GET", { "User-Agent": "OpenPick-Snapshot-Probe/1.0", Range: "bytes=0-0" });
    if (!getRes) return "broken";
    await getRes.body?.cancel().catch(() => {});
    const getVerdict = evaluateResponse(getRes);
    return getVerdict === "retry-get" ? "unknown" : getVerdict;
  } catch {
    return "unknown";
  }
}

/**
 * 结合最新 README 候选图与仓库 ogImage 刷新软件快照：
 * - 优先选用首个通过可访问性校验的最新 README 截图（若无则回退至仓库自定义 ogImage）
 * - 新图可访问且与旧图不同时自动升级覆盖；若无可用新图且旧图确认失效（404/HTML）则清空旧图避免裂图；
 * - 若因网络抖动无法判定（unknown），保守保留旧图不误伤。
 */
export async function resolveFreshSoftwareSnapshotUrl(options: {
  currentUrl?: string;
  readme: string;
  repositoryUrl: string;
  ogImage?: string;
  probeImage?: (url: string) => Promise<SnapshotProbeResult>;
}): Promise<{ url: string; changed: boolean; replace: boolean }> {
  const currentUrl = (options.currentUrl ?? "").trim();
  const probe = options.probeImage ?? ((url: string) => probeSnapshotImageReachable(url));
  const freshCandidates: string[] = [];
  const seen = new Set<string>();
  for (const url of [
    ...extractReadmeSnapshotCandidates(options.readme, options.repositoryUrl).slice(0, 5),
    ...(options.ogImage?.trim() ? [options.ogImage.trim()] : []),
  ]) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    freshCandidates.push(url);
  }

  const probeCache = new Map<string, SnapshotProbeResult>();
  const probeOnce = async (url: string): Promise<SnapshotProbeResult> => {
    const cached = probeCache.get(url);
    if (cached !== undefined) return cached;
    const verdict = await probe(url);
    probeCache.set(url, verdict);
    return verdict;
  };

  for (const candidate of freshCandidates) {
    const verdict = await probeOnce(candidate);
    if (verdict === "ok") {
      return {
        url: candidate,
        changed: candidate !== currentUrl,
        replace: candidate !== currentUrl,
      };
    }
  }

  if (currentUrl) {
    const currentVerdict = await probeOnce(currentUrl);
    if (currentVerdict === "broken") {
      return { url: "", changed: true, replace: true };
    }
    return { url: currentUrl, changed: false, replace: false };
  }

  return { url: "", changed: false, replace: false };
}

export interface DiscoveredGithubSoftware {
  githubRepoId?: number;
  slug: string;
  name: string;
  repositoryUrl: string;
  description: string;
  stars: number;
  pushedAt?: string | null;
  ogImage?: string;
  license: string;
  platform: string;
  version: string;
  officialUrl: string;
  packages: ParsedReleaseAsset[];
  /** AI 宽搜阶段已拉取的 README（若有则复用，避免重复请求 GitHub） */
  readme?: string;
  softwareType?: string;
  reviewReason?: string;
}

const DISQUALIFIED_SPAM_AD_RE =
  /(?:付费中转|官方付费|收费闭源|闭源定制|破甲工作台|定制破甲|买\s*key|购买\s*key|发卡网|加群购买|四个\s*qq\s*群|微信群买)/i;
const DISQUALIFIED_CRACK_JAILBREAK_RE =
  /(?:^|[\s,/_-])(?:jailbreak|keygen|activator|activation[-_\s]?scripts?|captcha[-_\s]?(?:solver|bypass)|recaptcha[-_\s]?(?:solver|bypass)|aimbot|wallhack)(?:$|[\s,/_-])|(?:破甲|越狱提示词|破解激活|激活工具|激活脚本|绕过验证码|验证码绕过)/i;
const DISQUALIFIED_NSFW_RE =
  /(?:^|[\s,/_-])(?:hentai|e-?hentai|exhentai|nhentai|porn|nsfw|picacg|bika|haka[-_]?comic)(?:$|[\s,/_-])|(?:哔咔漫画|成人漫画|色情|里番|绅士漫画)/i;
const DISQUALIFIED_BENCHMARK_OR_MODEL_RE =
  /(?:^|[\s,/_-])(?:benchmark|benchmarks|leaderboard|eval[-_]?suite|eval[-_]?harness|dataset|datasets|model[-_]?weights|safetensors|pretrained[-_]?weights)(?:$|[\s,/_-])|(?:评测基准|基准框架|评估基准|数据集仓库|模型权重仓库)/i;
const DISQUALIFIED_SKILL_OR_PROMPT_PACK_RE =
  /(?:^|[\s,/_-])(?:awesome[-_]|prompt[-_]?engineering|prompts?[-_]?(?:collection|library|list)|agent[-_]?skills?|automation[-_]?skill|skills?[-_]?pack)(?:$|[\s,/_-])|(?:提示词合集|技能包|角色配置合集)/i;
const DISQUALIFIED_TEMPLATE_OR_FRAMEWORK_RE =
  /(?:^|[\s,/_-])(?:starter[-_]?template|boilerplate|scaffold|project[-_]?template)(?:$|[\s,/_-])|(?:应用脚手架|项目脚手架|开发框架|扩展开发框架|教学示例|实战教学)/i;

/**
 * 发现阶段硬性预过滤：在调用大模型前零成本拦截明显不属于“可收录开源独立软件”的仓库
 *（付费中转/闭源广告壳、破甲/破解/验证码绕过、成人/NSFW、评测基准/纯模型权重、Prompt/Skill 配置包、开发框架/脚手架）。
 */
export function detectDisqualifiedDiscoveryRepo(input: {
  fullName: string;
  name: string;
  description?: string;
  topics?: readonly string[];
  readme?: string;
}): string | null {
  const topicsText = (input.topics ?? []).join(" ");
  const metaText = `${input.fullName} ${input.name} ${input.description ?? ""} ${topicsText}`;
  const readmeLead = (input.readme ?? "").slice(0, 2_500);
  const fullText = `${metaText}\n${readmeLead}`;

  if (DISQUALIFIED_SPAM_AD_RE.test(fullText)) {
    return "命中商业引流/付费中转/收费闭源广告仓特征";
  }
  if (DISQUALIFIED_NSFW_RE.test(metaText) || DISQUALIFIED_NSFW_RE.test(readmeLead.slice(0, 800))) {
    return "命中成人/NSFW 内容过滤规则";
  }
  if (DISQUALIFIED_CRACK_JAILBREAK_RE.test(metaText)) {
    return "命中越狱/破甲/破解激活/验证码绕过过滤规则";
  }
  if (DISQUALIFIED_BENCHMARK_OR_MODEL_RE.test(metaText)) {
    return "命中评测基准/数据集/纯模型权重过滤规则";
  }
  if (DISQUALIFIED_SKILL_OR_PROMPT_PACK_RE.test(metaText)) {
    return "命中提示词/技能配置包或 Awesome 导航清单过滤规则";
  }
  if (DISQUALIFIED_TEMPLATE_OR_FRAMEWORK_RE.test(metaText)) {
    return "命中开发框架/脚手架模板或教学示例过滤规则";
  }
  return null;
}

export async function fetchGithubRepoHtmlMetadata(repositoryUrl: string): Promise<{
  owner: string;
  repo: string;
  description: string;
  stars: number;
  license: string;
  archived: boolean;
  disabled?: boolean;
  fork?: boolean;
  topics?: string[];
  pushedAt?: string | null;
  ogImage?: string;
}> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) throw new Error("无效的 GitHub 仓库地址");
  const { owner, repo } = parsed;

  // 优先读取 GitHub REST 结构化元数据（精准获取 SPDX 许可证、私有状态、fork/archived/pushed_at）
  try {
    const meta = await withGithubTimeout(10_000, `${owner}/${repo} repo API`, async (signal) => {
      const apiRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        {
          headers: buildGithubApiHeaders(),
          signal,
        },
      );
      if (!apiRes.ok) {
        void apiRes.body?.cancel().catch(() => {});
        return null;
      }
      return (await apiRes.json()) as {
        private?: boolean;
        visibility?: string;
        description?: string | null;
        stargazers_count?: number;
        license?: { spdx_id?: string | null } | null;
        archived?: boolean;
        disabled?: boolean;
        fork?: boolean;
        topics?: string[];
        pushed_at?: string | null;
      };
    });
    if (meta) {
      if (meta.private || (meta.visibility && meta.visibility !== "public")) {
        throw new Error(`拒绝处理非公开 GitHub 仓库: ${owner}/${repo}`);
      }
      const spdx = (meta.license?.spdx_id ?? "").trim();
      return {
        owner,
        repo,
        description: (meta.description ?? "").trim() || repo,
        stars: meta.stargazers_count ?? 0,
        license: spdx === "NOASSERTION" ? "" : spdx,
        archived: Boolean(meta.archived),
        disabled: Boolean(meta.disabled),
        fork: Boolean(meta.fork),
        topics: Array.isArray(meta.topics) ? meta.topics : [],
        pushedAt: meta.pushed_at ?? null,
      };
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("非公开")) throw error;
    // API 限流或网络异常时回退到公开主页 HTML 解析
  }

  const html = await withGithubTimeout(12_000, `${owner}/${repo} HTML`, async (signal) => {
    const res = await fetch(`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      headers: { "User-Agent": "oss-index" },
      signal,
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new Error(`无法读取仓库主页 (${res.status})`);
    }
    return res.text();
  });

  const starTitleMatch =
    html.match(/"stargazerCount"\s*:\s*(\d+)/i) ||
    html.match(/id="repo-stars-counter-star"[^>]*title="([0-9,]+)"/i) ||
    html.match(/aria-label="([0-9,]+)\s+users?\s+starred\s+this\s+repository"/i);
  const stars = starTitleMatch ? Number(starTitleMatch[1].replaceAll(",", "")) : 0;

  const pushedMatch =
    html.match(/"(?:pushedAt|committedDate|lastCommitDate)"\s*:\s*"(\d{4}-\d{2}-\d{2}T[^"]+)"/i) ||
    html.match(/<relative-time[^>]*datetime="(\d{4}-\d{2}-\d{2}T[^"]+)"/i);
  const pushedAt = pushedMatch ? pushedMatch[1] : null;

  const descMatch = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
  const rawDesc = descMatch ? descMatch[1] : "";
  const cleanedDesc = rawDesc
    .replace(new RegExp(`\\s*-\\s*${owner}/${repo}.*$`, "i"), "")
    .replace(/^Contribute to [^ ]+ development by creating an account on GitHub\.$/i, "")
    .trim();

  const ogImageMatch =
    html.match(/<meta\s+property="og:image"\s+content="([^"]*)"/i) ||
    html.match(/<meta\s+content="([^"]*)"\s+property="og:image"/i);
  const rawOgImage = ogImageMatch ? ogImageMatch[1].trim() : "";
  // 仅保留作者自定义的仓库封面图（repository-images.githubusercontent.com），不采纳默认文字卡片
  const ogImage = /^https:\/\/repository-images\.githubusercontent\.com\//i.test(rawOgImage) ? rawOgImage : "";

  // 仅从 GitHub 侧边栏 License 图标邻近区域提取许可证，避免误匹配 README 正文中提到的其他项目协议
  const lawSegment = html.match(/octicon-law[\s\S]{0,400}<\/a>/i)?.[0] ?? "";
  const licenseMatch = lawSegment.match(
    /\b(MIT|Apache-2\.0|GPL-3\.0|GPL-2\.0|AGPL-3\.0|BSD-3-Clause|BSD-2-Clause|MPL-2\.0|ISC|LGPL-3\.0)\b/i,
  );
  const license = licenseMatch
    ? licenseMatch[1]
        .toUpperCase()
        .replace("BSD-3-CLAUSE", "BSD-3-Clause")
        .replace("BSD-2-CLAUSE", "BSD-2-Clause")
        .replace("APACHE-2.0", "Apache-2.0")
    : "";
  const archived = /This repository has been archived by the owner/i.test(html);

  return {
    owner,
    repo,
    description: cleanedDesc || repo,
    stars,
    license,
    archived,
    pushedAt,
    ogImage,
  };
}

export async function discoverGithubSoftwareCandidates(options?: {
  minStars?: number;
  existingSlugs?: Set<string>;
  existingRepos?: Set<string>;
  maxResults?: number;
}): Promise<DiscoveredGithubSoftware[]> {
  const minStars = options?.minStars ?? 100;
  const existingSlugs = options?.existingSlugs ?? new Set<string>();
  const existingRepos = options?.existingRepos ?? new Set<string>();
  const maxResults = options?.maxResults ?? 1;
  const results: DiscoveredGithubSoftware[] = [];

  for (const topic of DISCOVERY_TOPICS) {
    if (results.length >= maxResults) break;
    try {
      const html = await withGithubTimeout(12_000, `topics/${topic}`, async (signal) => {
        const topicRes = await fetch(`https://github.com/topics/${topic}?o=desc&s=stars`, {
          headers: { "User-Agent": "oss-index" },
          signal,
        });
        if (!topicRes.ok) {
          void topicRes.body?.cancel().catch(() => {});
          return "";
        }
        return topicRes.text();
      });
      if (!html) continue;
      const repoMatches = [...html.matchAll(/href="\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)"[^>]*class="[^"]*Link[^"]*text-bold/g)];

      for (const m of repoMatches) {
        if (results.length >= maxResults) break;
        const owner = m[1];
        const repo = m[2];
        const slug = repo
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
        const repoUrl = `https://github.com/${owner}/${repo}`;
        if (!slug || existingSlugs.has(slug) || existingRepos.has(repoUrl.toLowerCase())) continue;

        try {
          const meta = await fetchGithubRepoHtmlMetadata(repoUrl);
          const { tag, packages } = await fetchGithubReleasePackages(repoUrl);
          const verdict = evaluateGithubRepoCandidate({
            name: repo,
            description: meta.description,
            topics: meta.topics,
            stars: meta.stars,
            archived: meta.archived,
            disabled: meta.disabled,
            fork: meta.fork,
            licenseSpdx: meta.license || null,
            pushedAt: meta.pushedAt ?? null,
            packagesCount: packages.length,
            minStars,
          });
          if (!verdict.eligible) continue;

          const osOrder = ["Windows", "macOS", "Linux", "Android", "iOS"] as const;
          const presentOs = osOrder.filter((osName) => packages.some((p) => p.os === osName));
          const platform = presentOs.length > 0 ? presentOs.join(" / ") : "Windows";

          results.push({
            slug,
            name: repo,
            repositoryUrl: repoUrl,
            description: meta.description,
            stars: meta.stars,
            pushedAt: meta.pushedAt ?? null,
            ogImage: meta.ogImage ?? "",
            license: meta.license,
            platform,
            version: tag,
            officialUrl: `${repoUrl}/releases/tag/${encodeURIComponent(tag)}`,
            packages,
          });
          existingSlugs.add(slug);
          existingRepos.add(repoUrl.toLowerCase());
        } catch {
          // Skip candidate repos that have no releases or fail metadata fetch.
        }
      }
    } catch {
      // Move on to next topic on transient error.
    }
  }

  return results;
}

export interface GithubSearchRepo {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  htmlUrl: string;
  description: string;
  homepage: string;
  stars: number;
  language: string;
  topics: string[];
  licenseSpdx: string;
  archived: boolean;
  disabled: boolean;
  fork: boolean;
  isPrivate: boolean;
  visibility: string;
  pushedAt: string;
  defaultBranch: string;
  matchedBuckets: string[];
}

export interface SearchBucketDef {
  id: string;
  label: string;
  query: string;
}

function buildGithubApiHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": "oss-index",
    Accept: "application/vnd.github+json",
    ...extra,
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/** 生成用于常驻 AI 宽搜的搜索桶（不限 Topic 全站宽搜为主力，覆盖全星标区间与近期活跃项目，辅以桌面客户端生态补充） */
export function buildWideDiscoveryBuckets(now = new Date()): SearchBucketDef[] {
  const oneYearAgo = new Date(now.getTime() - 365 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  return [
    {
      id: "wide_popular",
      label: "不限 Topic 宽搜（高 Star >=2500）",
      query: `stars:>=2500 pushed:>=${oneYearAgo} archived:false fork:false`,
    },
    {
      id: "wide_mid",
      label: "不限 Topic 宽搜（中高 Star 300~2499）",
      query: `stars:300..2499 pushed:>=${oneYearAgo} archived:false fork:false`,
    },
    {
      id: "wide_recent",
      label: "不限 Topic 宽搜（近 30 天活跃 Star >=100）",
      query: `stars:>=100 pushed:>=${thirtyDaysAgo} archived:false fork:false`,
    },
    {
      id: "wide_rising",
      label: "不限 Topic 宽搜（小众潜力 Star 80~299）",
      query: `stars:80..299 pushed:>=${oneYearAgo} archived:false fork:false`,
    },
    {
      id: "desktop_app",
      label: "桌面应用成品软件补充",
      query: `topic:desktop-app stars:>=80 pushed:>=${oneYearAgo} archived:false fork:false`,
    },
    {
      id: "tauri",
      label: "Tauri 跨平台桌面软件补充",
      query: `topic:tauri stars:>=80 pushed:>=${oneYearAgo} archived:false fork:false`,
    },
    {
      id: "electron",
      label: "Electron 跨平台桌面软件补充",
      query: `topic:electron stars:>=150 pushed:>=${oneYearAgo} archived:false fork:false`,
    },
  ];
}

/** 生成覆盖通用宽搜、低 Star、CLI、自托管、桌面/移动、浏览器扩展与易混淆对照组的默认搜索桶 */
export function buildDefaultReviewBuckets(now = new Date()): SearchBucketDef[] {
  const sinceDate = new Date(now.getTime() - 365 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  return [
    {
      id: "general_high",
      label: "宽搜（中高 Star，不限 Topic）",
      query: `stars:200..2500 pushed:>=${sinceDate} archived:false fork:false`,
    },
    {
      id: "general_low",
      label: "宽搜（低 Star 区间 30~199）",
      query: `stars:30..199 pushed:>=${sinceDate} archived:false fork:false`,
    },
    {
      id: "cli",
      label: "CLI 专项",
      query: `topic:cli stars:>=30 pushed:>=${sinceDate} archived:false fork:false`,
    },
    {
      id: "self_hosted",
      label: "自托管专项",
      query: `topic:self-hosted stars:>=30 pushed:>=${sinceDate} archived:false fork:false`,
    },
    {
      id: "desktop_mobile",
      label: "桌面/移动端专项",
      query: `topic:desktop-app stars:>=30 pushed:>=${sinceDate} archived:false fork:false`,
    },
    {
      id: "browser_ext",
      label: "浏览器扩展专项",
      query: `topic:browser-extension stars:>=20 pushed:>=${sinceDate} archived:false fork:false`,
    },
    {
      id: "confusing_controls",
      label: "易混淆对照组（库/模板/教程/清单）",
      query: `awesome OR tutorial OR template OR sdk in:name,description stars:50..5000 pushed:>=${sinceDate} archived:false fork:false`,
    },
  ];
}

interface RawGithubSearchResponse {
  total_count?: number;
  incomplete_results?: boolean;
  items?: Array<{
    id?: number;
    full_name?: string;
    name?: string;
    owner?: { login?: string };
    html_url?: string;
    description?: string | null;
    homepage?: string | null;
    stargazers_count?: number;
    language?: string | null;
    topics?: string[];
    license?: { spdx_id?: string | null } | null;
    archived?: boolean;
    disabled?: boolean;
    fork?: boolean;
    private?: boolean;
    visibility?: string | null;
    pushed_at?: string | null;
    default_branch?: string | null;
  }>;
}

/** 强制在搜索语句中限定 `is:public`，防止带私有权限的 GITHUB_TOKEN 误搜私有仓库 */
export function ensurePublicSearchQuery(query: string): string {
  const cleaned = query.trim();
  return /\bis:public\b/i.test(cleaned) ? cleaned : `${cleaned} is:public`.trim();
}

/** 调用 GitHub Repository Search API 按 Star 降序拉取公开候选仓库，保留唯一数值 ID 用于去重 */
export async function searchGithubRepositories(
  query: string,
  options?: { perPage?: number; page?: number; bucketId?: string },
): Promise<{ totalCount: number; items: GithubSearchRepo[] }> {
  const perPage = Math.max(1, Math.min(100, options?.perPage ?? 20));
  const page = Math.max(1, Math.min(10, options?.page ?? 1));
  const url = new URL("https://api.github.com/search/repositories");
  url.searchParams.set("q", ensurePublicSearchQuery(query));
  url.searchParams.set("sort", "stars");
  url.searchParams.set("order", "desc");
  url.searchParams.set("per_page", String(perPage));
  url.searchParams.set("page", String(page));

  const data = await withGithubTimeout(15_000, "GitHub Search API", async (signal) => {
    const res = await fetch(url, {
      headers: buildGithubApiHeaders(),
      signal,
    });
    if (!res.ok) {
      const remaining = res.headers.get("x-ratelimit-remaining");
      void res.body?.cancel().catch(() => {});
      const hint =
        res.status === 403 || res.status === 429
          ? `（触发 GitHub Search API 限流，remaining=${remaining ?? "?"}，建议配置仅公开读权限的 GITHUB_TOKEN）`
          : "";
      throw new Error(`GitHub Search API 请求失败: HTTP ${res.status}${hint}`);
    }
    return (await res.json()) as RawGithubSearchResponse;
  });
  const bucketId = options?.bucketId ?? "custom";
  const items: GithubSearchRepo[] = [];

  for (const item of data.items ?? []) {
    if (typeof item.id !== "number" || !item.full_name || !item.name || !item.owner?.login || !item.html_url) {
      continue;
    }
    const visibility = (item.visibility ?? (item.private ? "private" : "public")).toLowerCase();
    if (item.private === true || visibility !== "public") {
      continue;
    }
    items.push({
      id: item.id,
      fullName: item.full_name,
      owner: item.owner.login,
      name: item.name,
      htmlUrl: item.html_url,
      description: (item.description ?? "").trim(),
      homepage: (item.homepage ?? "").trim(),
      stars: item.stargazers_count ?? 0,
      language: (item.language ?? "").trim(),
      topics: Array.isArray(item.topics) ? item.topics : [],
      licenseSpdx: (item.license?.spdx_id ?? "").trim(),
      archived: Boolean(item.archived),
      disabled: Boolean(item.disabled),
      fork: Boolean(item.fork),
      isPrivate: false,
      visibility,
      pushedAt: item.pushed_at ?? "",
      defaultBranch: item.default_branch || "HEAD",
      matchedBuckets: [bucketId],
    });
  }

  return { totalCount: data.total_count ?? items.length, items };
}

export interface ReadmeInstallClues {
  packageManagers: string[];
  containerClues: string[];
  storeClues: string[];
}

/** 从 README 原文静态提取包管理器、容器镜像与商店分发线索，辅助 AI 评审与程序核验 */
export function extractReadmeInstallClues(readme: string): ReadmeInstallClues {
  const packageManagers: string[] = [];
  const containerClues: string[] = [];
  const storeClues: string[] = [];

  const pmMatchers: Array<[string, RegExp]> = [
    ["pipx", /\bpipx\s+(?:install|run)\b/i],
    ["uv_tool", /\buv\s+(?:tool\s+install|x)\b/i],
    ["brew", /\bbrew\s+install\b/i],
    ["cargo", /\bcargo\s+(?:install|binstall)\b/i],
    ["npm_global", /\b(?:npm|pnpm)\s+(?:i|install|add)\s+(?:-[a-z]*g[a-z]*|--global)\b/i],
    ["npx", /\bnpx\s+[a-z0-9@/_-]+/i],
    ["go_install", /\bgo\s+install\b/i],
    ["winget", /\bwinget\s+install\b/i],
    ["scoop", /\bscoop\s+install\b/i],
    ["choco", /\bchoco\s+install\b/i],
    ["apt", /\b(?:apt|apt-get)\s+install\b/i],
    ["flatpak", /\bflatpak\s+install\b/i],
    ["snap", /\bsnap\s+install\b/i],
    ["nix", /\bnix\s+(?:profile\s+install|run)\b/i],
  ];
  for (const [name, re] of pmMatchers) {
    if (re.test(readme)) packageManagers.push(name);
  }

  const containerMatchers: Array<[string, RegExp]> = [
    ["docker_run", /\bdocker\s+run\b/i],
    ["docker_compose", /\bdocker[\s-]+compose\b/i],
    ["ghcr", /\bghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+/i],
    ["docker_hub", /\bhub\.docker\.com\/r\//i],
  ];
  for (const [name, re] of containerMatchers) {
    if (re.test(readme)) containerClues.push(name);
  }

  const storeMatchers: Array<[string, RegExp]> = [
    ["chrome_web_store", /chromewebstore\.google\.com|chrome\.google\.com\/webstore/i],
    ["firefox_amo", /addons\.mozilla\.org/i],
    ["app_store", /apps\.apple\.com/i],
    ["google_play", /play\.google\.com\/store\/apps/i],
    ["f_droid", /f-droid\.org\/(?:[a-z-]+\/)?packages\//i],
    ["flathub", /flathub\.org\/apps\//i],
    ["microsoft_store", /apps\.microsoft\.com/i],
  ];
  for (const [name, re] of storeMatchers) {
    if (re.test(readme)) storeClues.push(name);
  }

  return { packageManagers, containerClues, storeClues };
}

export interface RepoInspectionClues {
  readme: string;
  readmeHash: string;
  releaseTag: string;
  releasePackagesCount: number;
  releaseFormats: string[];
  releasePackages: ParsedReleaseAsset[];
  rootFiles: string[];
  hasPackageJsonBin: boolean;
  hasPyprojectScripts: boolean;
  scriptNames?: string[];
  installClues: ReadmeInstallClues;
}

const NOTABLE_ROOT_FILES = new Set([
  "dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "package.json",
  "pyproject.toml",
  "cargo.toml",
  "go.mod",
  "manifest.json",
  "wxt.config.ts",
  "tauri.conf.json",
  "electron-builder.yml",
  "electron-builder.json",
]);

export function pythonCliNames(body: string): string[] {
  const names: string[] = [];
  for (const section of body.match(/^\[(?:project\.scripts|tool\.poetry\.scripts)\][^\[]*/gm) ?? []) {
    for (const match of section.matchAll(/^([\w.-]{1,48})\s*=\s*["'][\w.]+:[\w.]+["']/gm)) {
      names.push(match[1]);
    }
  }
  return names.slice(0, 4);
}

async function fetchRawRepoFile(owner: string, repo: string, branch: string, fileName: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${fileName}`;
  return withGithubTimeout(8_000, `${owner}/${repo}/${fileName}`, async (signal) => {
    const res = await fetch(url, {
      headers: { "User-Agent": "oss-index" },
      signal,
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return "";
    }
    return (await res.text()).slice(0, 40_000);
  });
}

/** 采集公开仓库的 README、内容哈希、Release 资产、根目录部署/入口文件及可执行脚本线索 */
export async function inspectGithubRepoClues(repo: GithubSearchRepo): Promise<RepoInspectionClues> {
  if (repo.isPrivate || (repo.visibility && repo.visibility !== "public")) {
    throw new Error(`拒绝读取非公开仓库内容: ${repo.fullName}`);
  }
  // 使用 GITHUB_TOKEN 时在拉取 README 前再次核验仓库公开状态，防止误将私有代码外发给模型
  if (process.env.GITHUB_TOKEN?.trim()) {
    const meta = await withGithubTimeout(10_000, `${repo.fullName} visibility`, async (signal) => {
      const metaRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`,
        {
          headers: buildGithubApiHeaders(),
          signal,
        },
      );
      if (!metaRes.ok) {
        void metaRes.body?.cancel().catch(() => {});
        throw new Error(`无法核验仓库公开状态 (${metaRes.status}): ${repo.fullName}`);
      }
      return (await metaRes.json()) as { private?: boolean; visibility?: string };
    });
    if (meta.private || (meta.visibility && meta.visibility !== "public")) {
      throw new Error(`拒绝读取非公开仓库内容: ${repo.fullName}`);
    }
  }

  let readme = "";
  try {
    readme = (await fetchGithubReadme(repo.htmlUrl)).readme;
  } catch {
    readme = "";
  }
  const readmeHash = createHash("sha256").update(readme).digest("hex").slice(0, 16);

  let releaseTag = "";
  let releasePackagesCount = 0;
  let releaseFormats: string[] = [];
  let releasePackages: ParsedReleaseAsset[] = [];
  try {
    const rel = await fetchGithubReleasePackages(repo.htmlUrl);
    releaseTag = rel.tag;
    releasePackages = rel.packages;
    releasePackagesCount = rel.packages.length;
    releaseFormats = Array.from(new Set(rel.packages.map((p) => `${p.os}:${p.format}`))).slice(0, 12);
  } catch {
    // 许多 CLI / 自托管 / 扩展项目不发布 GitHub Release 资产，属正常情况
  }

  const rootFiles: string[] = [];
  try {
    const entries = await withGithubTimeout(10_000, `${repo.fullName} contents`, async (signal) => {
      const res = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents`,
        {
          headers: buildGithubApiHeaders(),
          signal,
        },
      );
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        return null;
      }
      return (await res.json()) as Array<{ name?: string; type?: string }>;
    });
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        const name = entry.name?.trim();
        if (name && NOTABLE_ROOT_FILES.has(name.toLowerCase())) {
          rootFiles.push(name);
        }
      }
    }
  } catch {
    // 根目录探测为增强线索，偶发限流时不阻断评审
  }

  const lowerRoot = new Set(rootFiles.map((f) => f.toLowerCase()));
  let hasPackageJsonBin = false;
  let hasPyprojectScripts = false;
  let scriptNames: string[] = [];

  if (lowerRoot.has("package.json")) {
    try {
      const rawPkg = await fetchRawRepoFile(repo.owner, repo.name, repo.defaultBranch, "package.json");
      if (rawPkg) {
        const parsed = JSON.parse(rawPkg) as { bin?: unknown };
        hasPackageJsonBin = Boolean(
          parsed.bin &&
            (typeof parsed.bin === "string" ||
              (typeof parsed.bin === "object" && Object.keys(parsed.bin as Record<string, unknown>).length > 0)),
        );
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  if (lowerRoot.has("pyproject.toml")) {
    try {
      const rawPy = await fetchRawRepoFile(repo.owner, repo.name, repo.defaultBranch, "pyproject.toml");
      scriptNames = pythonCliNames(rawPy);
      hasPyprojectScripts = /\[(?:project\.scripts|tool\.poetry\.scripts|project\.gui-scripts)\]/i.test(rawPy);
    } catch {
      // Ignore transient fetch errors
    }
  }

  return {
    readme,
    readmeHash,
    releaseTag,
    releasePackagesCount,
    releaseFormats,
    releasePackages,
    rootFiles,
    hasPackageJsonBin,
    hasPyprojectScripts,
    scriptNames,
    installClues: extractReadmeInstallClues(readme),
  };
}

const REDISTRIBUTABLE_SPDX_PREFIXES = [
  "MIT",
  "Apache-2.0",
  "GPL-2.0",
  "GPL-3.0",
  "LGPL-2.1",
  "LGPL-3.0",
  "AGPL-3.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "MPL-2.0",
  "ISC",
  "Unlicense",
  "0BSD",
  "Zlib",
  "WTFPL",
  "CC0-1.0",
];

export interface IngestVerification {
  licenseValid: boolean;
  redistributable: boolean;
  verifiedChannels: string[];
  canIndex: boolean;
  reasons: string[];
}

/** 按 SPDX 许可证白名单判断再分发属性 */
export function isRedistributableLicense(licenseSpdx: string | null | undefined): boolean {
  const spdx = (licenseSpdx ?? "").trim();
  if (!spdx || spdx.toUpperCase() === "NOASSERTION") return false;
  const upper = spdx.toUpperCase();
  return REDISTRIBUTABLE_SPDX_PREFIXES.some((prefix) => {
    const p = prefix.toUpperCase();
    if (upper === p) return true;
    if (!upper.startsWith(p)) return false;
    const next = upper[p.length];
    return next === "-" || next === " " || next === "(" || next === "（";
  });
}

/** 程序核验许可证与实际发行渠道 */
export function verifyRepoIngestEligibility(input: {
  licenseSpdx: string;
  homepage: string;
  releasePackagesCount: number;
  rootFiles: string[];
  hasPackageJsonBin: boolean;
  hasPyprojectScripts: boolean;
  installClues: ReadmeInstallClues;
}): IngestVerification {
  const spdx = input.licenseSpdx.trim();
  const licenseValid = Boolean(spdx && spdx !== "NOASSERTION");
  const redistributable = isRedistributableLicense(spdx);

  const verifiedChannels: string[] = [];
  if (input.releasePackagesCount > 0) verifiedChannels.push("github_release");
  if (/^https?:\/\//i.test(input.homepage)) verifiedChannels.push("website");
  if (
    input.installClues.packageManagers.length > 0 ||
    input.hasPackageJsonBin ||
    input.hasPyprojectScripts
  ) {
    verifiedChannels.push("package_manager");
  }
  const hasDockerRoot = input.rootFiles.some((f) => /dockerfile|compose\.ya?ml/i.test(f));
  if (input.installClues.containerClues.length > 0 || hasDockerRoot) {
    verifiedChannels.push("docker");
  }
  if (input.installClues.storeClues.length > 0) {
    verifiedChannels.push("store");
  }

  const reasons: string[] = [];
  if (!licenseValid) reasons.push("缺少明确 SPDX 开源许可证");
  if (verifiedChannels.length === 0) reasons.push("未核验到 Release/包管理器/容器/商店/官网发行渠道");
  return {
    licenseValid,
    redistributable,
    verifiedChannels,
    canIndex: licenseValid && verifiedChannels.length > 0,
    reasons,
  };
}
