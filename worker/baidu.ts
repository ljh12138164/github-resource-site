import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBaiduShareLink } from "../server/baidu.ts";
import { isAllowedPackageDownloadUrl, SAFE_PACKAGE_FILE_NAME_RE } from "../shared/worker.ts";
import { workerLogger } from "./logger.ts";

const MAX_REDIRECT_HOPS = 5;
const MAX_PACKAGE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB safety cap

export interface BypyRunner {
  cmd: string;
  prefixArgs: string[];
}

export interface BaiduSyncPackage {
  version: string;
  os: string;
  arch: string;
  fileName: string;
  sizeLabel: string;
  officialUrl: string;
  sha256: string;
}

export function hasBypyAuth(): boolean {
  return fs.existsSync(path.join(os.homedir(), ".bypy", "bypy.json"));
}

export function resolveBypyRunner(): BypyRunner | null {
  const home = os.homedir();
  const macPythonBins = ["3.9", "3.10", "3.11", "3.12", "3.13", "3.14"].map((ver) => ({
    cmd: path.join(home, "Library", "Python", ver, "bin", "bypy"),
    prefixArgs: [] as string[],
  }));

  const candidates: BypyRunner[] = [
    { cmd: "bypy", prefixArgs: [] },
    { cmd: path.join(home, ".local", "bin", "bypy"), prefixArgs: [] },
    ...macPythonBins,
    { cmd: "python3", prefixArgs: ["-X", "utf8", "-m", "bypy"] },
    {
      cmd: path.join(home, "AppData", "Local", "Python", "bin", "python.exe"),
      prefixArgs: ["-X", "utf8", "-m", "bypy"],
    },
    { cmd: "python", prefixArgs: ["-X", "utf8", "-m", "bypy"] },
  ];

  for (const candidate of candidates) {
    const check = spawnSync(candidate.cmd, [...candidate.prefixArgs, "--version"], {
      encoding: "utf8",
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
      timeout: 10_000,
    });
    if (check.status === 0) return candidate;
  }
  return null;
}

async function fetchAllowedReleaseResponse(initialUrl: string): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!isAllowedPackageDownloadUrl(currentUrl)) {
      throw new Error(`拒绝访问非允许的安装包下载地址: ${currentUrl}`);
    }
    const res = await fetch(currentUrl, {
      headers: { "User-Agent": "oss-index" },
      redirect: "manual",
      signal: AbortSignal.timeout(300_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`重定向响应缺少 Location 头: ${currentUrl}`);
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error(`安装包下载重定向次数超过上限 (${MAX_REDIRECT_HOPS}): ${initialUrl}`);
}

async function downloadAndVerify(url: string, expectedSha256: string, destPath: string): Promise<string> {
  const res = await fetchAllowedReleaseResponse(url);
  if (!res.ok) {
    throw new Error(`下载失败 (${res.status}): ${url}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/html")) {
    throw new Error(`拒绝保存 HTML 错误页 (${contentType}): ${url}`);
  }
  if (!res.body) {
    throw new Error(`下载响应无正文流: ${url}`);
  }

  const hash = createHash("sha256");
  const out = fs.createWriteStream(destPath);
  const reader = res.body.getReader();
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PACKAGE_BYTES) {
        throw new Error(`安装包体积超过安全上限 (${MAX_PACKAGE_BYTES} bytes): ${url}`);
      }
      hash.update(value);
      if (!out.write(value)) {
        await new Promise<void>((resolve, reject) => {
          out.once("drain", resolve);
          out.once("error", reject);
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.once("error", reject);
    });
  } catch (error) {
    out.destroy();
    fs.rmSync(destPath, { force: true });
    throw error;
  }

  const actualSha256 = hash.digest("hex").toLowerCase();
  if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
    fs.rmSync(destPath, { force: true });
    throw new Error(`SHA-256 校验不一致: 期望 ${expectedSha256}，实际 ${actualSha256}`);
  }
  return actualSha256;
}

export async function uploadAndSharePackagesToBaidu(
  slug: string,
  packages: BaiduSyncPackage[],
  runner: BypyRunner,
  isStopping: () => boolean,
): Promise<{
  baiduUrl: string;
  packageHashes: Array<{ version: string; fileName: string; sha256: string }>;
}> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `oss-pkg-${slug}-`));
  const packageHashes: Array<{ version: string; fileName: string; sha256: string }> = [];

  try {
    for (const pkg of packages) {
      if (isStopping()) break;
      if (!SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName)) {
        throw new Error(`拒绝不安全的安装包文件名: ${pkg.fileName}`);
      }
      if (!isAllowedPackageDownloadUrl(pkg.officialUrl)) {
        throw new Error(`拒绝不安全的安装包下载来源: ${pkg.officialUrl}`);
      }
      const localFile = path.join(tempDir, `${randomUUID()}.pkg`);
      workerLogger.info("baidu", `downloading ${pkg.fileName} for ${slug}`, {
        size: pkg.sizeLabel || "unknown",
      });
      const sha256 = await downloadAndVerify(pkg.officialUrl, pkg.sha256, localFile);
      packageHashes.push({ version: pkg.version, fileName: pkg.fileName, sha256 });

      const remotePath = `oss-index/${slug}/${pkg.version}/${pkg.fileName}`;
      workerLogger.info("baidu", `uploading ${pkg.fileName} to /apps/bypy/${remotePath}`);
      const up = spawnSync(runner.cmd, [...runner.prefixArgs, "upload", localFile, remotePath], {
        input: "",
        encoding: "utf8",
        env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
        timeout: 600_000,
      });
      fs.rmSync(localFile, { force: true });

      if (up.status !== 0) {
        throw new Error(`bypy 上传失败 (exit ${up.status}): ${(up.stderr || up.stdout || "").trim().slice(0, 200)}`);
      }
    }

    const share = await createBaiduShareLink(`/apps/bypy/oss-index/${slug}`);
    if (!share) {
      workerLogger.warn("baidu", `uploaded ${slug}, but share link was not created (check ~/.bypy/cookie.txt or BAIDU_COOKIE)`);
    }

    return {
      baiduUrl: share?.shareUrl ?? "",
      packageHashes,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
