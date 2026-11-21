const README_CANDIDATES = [
  "README.md",
  "readme.md",
  "README.zh-CN.md",
  "README.zh.md",
  "README.rst",
  "README.txt",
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
  arch: "x64" | "arm64" | "x86" | "universal" | "";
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
  else if (/arm32|arm-32|armeabi|armv7/.test(lower)) arch = "x86";
  else if (/x86|i386|i686|win32|ia32/.test(lower)) arch = "x86";
  else if (os === "Windows" && (format === "EXE" || format === "MSI" || format === "ZIP")) arch = "x64";
  else if (os === "macOS" && format === "DMG") arch = "universal";

  return { os, arch, format };
}

const PRE_RELEASE_TAG_RE = /(?:^|[-_.])(?:alpha|beta|rc|nightly|canary|dev|preview)(?:[-_.\d]|$)/i;

export async function fetchLatestGithubReleaseTag(repositoryUrl: string): Promise<string> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) throw new Error("无效的 GitHub 仓库地址");
  const { owner, repo } = parsed;
  const latestRes = await fetch(
    `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`,
    {
      headers: { "User-Agent": "oss-index" },
      redirect: "follow",
      signal: AbortSignal.timeout(12_000),
    },
  );
  const m = latestRes.url.match(/\/releases\/tag\/([^/?#]+)/);
  if (!m) throw new Error(`仓库 ${owner}/${repo} 暂无可用的 Release 发布版本`);
  return decodeURIComponent(m[1]);
}

export async function fetchRecentGithubReleaseTags(repositoryUrl: string, limit = 5): Promise<string[]> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) throw new Error("无效的 GitHub 仓库地址");
  const { owner, repo } = parsed;
  const res = await fetch(`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`, {
    headers: { "User-Agent": "oss-index" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`无法获取 ${owner}/${repo} 的历史版本列表 (${res.status})`);
  }
  const html = await res.text();
  const tagRegex = new RegExp(`/${owner}/${repo}/releases/tag/([^"'/?#<\\s]+)`, "gi");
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
  const res = await fetch(expandedUrl, {
    headers: { "User-Agent": "oss-index" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`无法获取 ${owner}/${repo} (${tag}) 的发行安装包列表`);
  }
  const html = await res.text();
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
    const sizeMatch = row.match(/>(\d+(?:\.\d+)?\s*(?:KB|MB|GB|B))<\/span>/i);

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

  if (process.env.GITHUB_TOKEN) {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`;
    const res = await fetch(apiUrl, {
      headers: {
        "User-Agent": "oss-index",
        Accept: "application/vnd.github.raw+json",
        Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.ok) {
      const text = (await res.text()).slice(0, 180_000);
      if (text.trim()) return { readme: text, sourceUrl: apiUrl };
    }
  }

  for (const filename of README_CANDIDATES) {
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/HEAD/${filename}`;
    const res = await fetch(rawUrl, {
      headers: { "User-Agent": "oss-index" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const text = (await res.text()).slice(0, 180_000);
      if (text.trim()) return { readme: text, sourceUrl: rawUrl };
    }
  }

  throw new Error(`未能从 GitHub 仓库 ${owner}/${repo} 读取到 README`);
}

const DISCOVERY_TOPICS = [
  "desktop-app",
  "windows-app",
  "macos-app",
  "tauri-app",
  "electron-app",
  "cross-platform-app",
] as const;

export interface DiscoveredGithubSoftware {
  slug: string;
  name: string;
  repositoryUrl: string;
  description: string;
  stars: number;
  license: string;
  platform: string;
  version: string;
  officialUrl: string;
  packages: ParsedReleaseAsset[];
}

export async function fetchGithubRepoHtmlMetadata(repositoryUrl: string): Promise<{
  owner: string;
  repo: string;
  description: string;
  stars: number;
  license: string;
  archived: boolean;
}> {
  const parsed = parseGithubRepo(repositoryUrl);
  if (!parsed) throw new Error("无效的 GitHub 仓库地址");
  const { owner, repo } = parsed;

  const res = await fetch(`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
    headers: { "User-Agent": "oss-index" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`无法读取仓库主页 (${res.status})`);
  const html = await res.text();

  const starTitleMatch =
    html.match(/id="repo-stars-counter-star"[^>]*title="([0-9,]+)"/i) ||
    html.match(/aria-label="([0-9,]+)\s+users?\s+starred\s+this\s+repository"/i);
  const stars = starTitleMatch ? Number(starTitleMatch[1].replaceAll(",", "")) : 0;

  const descMatch = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
  const rawDesc = descMatch ? descMatch[1] : "";
  const cleanedDesc = rawDesc
    .replace(new RegExp(`\\s*-\\s*${owner}/${repo}.*$`, "i"), "")
    .replace(/^Contribute to [^ ]+ development by creating an account on GitHub\.$/i, "")
    .trim();

  const licenseMatch =
    html.match(/\b(MIT|Apache-2\.0|GPL-3\.0|GPL-2\.0|AGPL-3\.0|BSD-3-Clause|BSD-2-Clause|MPL-2\.0|ISC|LGPL-3\.0)\b/i);
  const license = licenseMatch ? licenseMatch[1].toUpperCase().replace("BSD-3-CLAUSE", "BSD-3-Clause").replace("BSD-2-CLAUSE", "BSD-2-Clause").replace("APACHE-2.0", "Apache-2.0") : "";
  const archived = /This repository has been archived by the owner/i.test(html);

  return {
    owner,
    repo,
    description: cleanedDesc || repo,
    stars,
    license,
    archived,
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
      const topicRes = await fetch(`https://github.com/topics/${topic}?o=desc&s=stars`, {
        headers: { "User-Agent": "oss-index" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!topicRes.ok) continue;
      const html = await topicRes.text();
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
            stars: meta.stars,
            archived: meta.archived,
            licenseSpdx: meta.license || null,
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
            license: meta.license || "MIT",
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
