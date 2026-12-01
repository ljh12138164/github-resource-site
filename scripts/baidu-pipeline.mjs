import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import {
  checkBaiduShareLink,
  createBaiduShareLinkDetailed,
  isBaiduSensitiveSoftware,
  parseBaiduShareText,
} from "@openpick/server-core/baidu";
import { clearBaiduMirror, recordPackageMirror, syncPackagesForSoftware } from "@openpick/server-core/catalog-store";
import { closeDb, db, software, softwarePackages } from "@openpick/server-core/db";
import { fetchRecentGithubReleaseTags } from "@openpick/server-core/github";
import { selectMirrorPackages } from "@openpick/shared/mirror-packages";

/**
 * Usage:
 * 1) Download & verify SHA-256 & upload to Baidu Netdisk via bypy:
 *    pnpm baidu:sync <slug> [--os Windows] [--arch x64]
 * 2) Simulate/execute automatic share-link backfill from pasted Baidu Netdisk share text or file:
 *    pnpm baidu:backfill "<分享文本或文件路径>" [--slug localsend]
 */
const mode = process.argv[2] || "help";

const BYPY_OAUTH_URL =
  "https://openapi.baidu.com/oauth/2.0/authorize?client_id=q8WE4EpCsau1oS0MplgMKNBn&response_type=code&redirect_uri=oob&scope=basic+netdisk";

function resolveBypyRunner() {
  const candidates = [
    { cmd: "bypy", prefixArgs: [] },
    {
      cmd: path.join(os.homedir(), "AppData", "Local", "Python", "bin", "python.exe"),
      prefixArgs: ["-X", "utf8", "-m", "bypy"],
    },
    { cmd: "python", prefixArgs: ["-X", "utf8", "-m", "bypy"] },
  ];
  for (const c of candidates) {
    const check = spawnSync(c.cmd, [...c.prefixArgs, "--version"], {
      encoding: "utf8",
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });
    if (check.status === 0) return c;
  }
  return null;
}

function runBypy(runner, args, input) {
  return spawnSync(runner.cmd, [...runner.prefixArgs, ...args], {
    input,
    stdio: input !== undefined ? ["pipe", "inherit", "inherit"] : "inherit",
    encoding: "utf8",
    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
  });
}

async function runAuth() {
  const runner = resolveBypyRunner();
  if (!runner) {
    throw new Error("未检测到 Python / bypy 环境");
  }
  const authCode = (process.argv[3] || "").trim();
  if (!authCode) {
    console.log(`请在浏览器打开以下百度网盘授权链接获取授权码：\n${BYPY_OAUTH_URL}\n\n获取后执行：pnpm baidu:auth <你的授权码>`);
    return;
  }
  const res = runBypy(runner, ["info"], `${authCode}\n`);
  if (res.status !== 0) {
    throw new Error(`bypy 授权失败 (exit ${res.status})`);
  }
  console.log("[baidu:auth] 百度网盘 bypy 授权成功！");
}

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && idx + 1 < process.argv.length ? process.argv[idx + 1] : "";
}

async function downloadAndVerify(url, expectedSha256, destPath) {
  const res = await fetch(url, {
    headers: { "User-Agent": "oss-index" },
    redirect: "follow",
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) {
    throw new Error(`下载失败 (${res.status}): ${url}`);
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/html")) {
    throw new Error(`拒绝保存 HTML 错误页 (${contentType}): ${url}`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  const actualSha256 = createHash("sha256").update(buf).digest("hex").toLowerCase();
  if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
    throw new Error(`SHA-256 校验不一致: 期望 ${expectedSha256}，实际 ${actualSha256}`);
  }
  fs.writeFileSync(destPath, buf);
  return actualSha256;
}

async function runSync() {
  const slug = process.argv[3];
  if (!slug || slug.startsWith("--")) {
    console.error(
      "用法: pnpm baidu:sync <slug> [--tag v1.17.0] [--recent 3] [--os Windows] [--arch x64] [--file 关键词] [--limit 1] [--db-only]",
    );
    process.exitCode = 1;
    return;
  }
  const tagArg = argValue("--tag");
  const recentNum = Number(argValue("--recent") || "0");
  const osFilter = argValue("--os");
  const archFilter = argValue("--arch");
  const fileFilter = argValue("--file");
  const limitNum = Number(argValue("--limit") || "0");
  const dbOnly = process.argv.includes("--db-only");

  const [item] = await db().select().from(software).where(eq(software.slug, slug));
  if (!item) throw new Error(`未找到 slug="${slug}" 的软件记录`);

  const force = process.argv.includes("--force");
  if (!dbOnly && !force && (item.baiduBlocked || isBaiduSensitiveSoftware(item))) {
    console.warn(
      `[baidu:sync] ${item.slug} 已标记跳过百度网盘同步或命中敏感词风控，已跳过（如需强制执行请加 --force）。`,
    );
    return;
  }

  let syncedVersionSet = new Set();
  let packages = [];

  if (recentNum > 0) {
    const tags = await fetchRecentGithubReleaseTags(item.repositoryUrl, recentNum);
    console.log(`[baidu:sync] 探测到 ${item.slug} 最近 ${tags.length} 个正式版: ${tags.join(", ")}`);
    let current = item;
    for (let i = 0; i < tags.length; i++) {
      const tag = tags[i];
      syncedVersionSet.add(tag);
      packages = await syncPackagesForSoftware(current, {
        targetTag: i === 0 ? undefined : tag,
        checkLatest: i === 0,
      });
      if (i === 0) {
        const [refreshed] = await db().select().from(software).where(eq(software.id, item.id));
        if (refreshed) current = refreshed;
      }
    }
  } else if (tagArg) {
    syncedVersionSet.add(tagArg);
    packages = await syncPackagesForSoftware(item, { targetTag: tagArg, checkLatest: false });
  } else {
    packages = await syncPackagesForSoftware(item, { checkLatest: true });
    const [refreshed] = await db().select().from(software).where(eq(software.id, item.id));
    if (refreshed) syncedVersionSet.add(refreshed.version);
  }

  if (dbOnly) {
    console.log(
      `[baidu:sync] 已将 ${item.slug} 的多版本安装包同步入库（当前共 ${packages.length} 个包，涉及版本: ${Array.from(syncedVersionSet).join(", ")}）`,
    );
    return;
  }

  let targets = selectMirrorPackages(packages.filter((pkg) => {
    if (syncedVersionSet.size > 0 && !syncedVersionSet.has(pkg.version)) return false;
    if (osFilter && pkg.os.toLowerCase() !== osFilter.toLowerCase()) return false;
    if (archFilter && pkg.arch.toLowerCase() !== archFilter.toLowerCase()) return false;
    if (fileFilter && !pkg.fileName.toLowerCase().includes(fileFilter.toLowerCase())) return false;
    return true;
  }));
  if (limitNum > 0) targets = targets.slice(0, limitNum);

  if (!targets.length) {
    console.log(`没有匹配筛选条件的安装包 (共 ${packages.length} 个包)`);
    return;
  }

  const bypyRunner = resolveBypyRunner();
  if (!bypyRunner) {
    console.warn("[baidu:sync] 未检测到已安装的 bypy；本次仅执行下载与 SHA-256 校验。");
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `oss-pkg-${slug}-`));
  const uploaded = [];
  try {
    for (const pkg of targets) {
      const localFile = path.join(tempDir, pkg.fileName);
      console.log(`[baidu:sync] 正在下载并校验 ${pkg.fileName} (${pkg.sizeLabel || "未知大小"})...`);
      const sha256 = await downloadAndVerify(pkg.officialUrl, pkg.sha256, localFile);
      if (!pkg.sha256) {
        await db()
          .update(softwarePackages)
          .set({ sha256, updatedAt: sql`now()` })
          .where(eq(softwarePackages.id, pkg.id));
      }
      console.log(`[baidu:sync] 校验通过 SHA-256=${sha256}`);

      if (bypyRunner) {
        const remotePath = `oss-index/${item.slug}/${pkg.version}/${pkg.fileName}`;
        console.log(`[baidu:sync] 正在通过 bypy 上传至 /apps/bypy/${remotePath} ...`);
        const up = runBypy(bypyRunner, ["-q", "-s", "512M", "upload", localFile, remotePath]);
        if (up.status !== 0) {
          throw new Error(`bypy 上传失败 (exit ${up.status})，请先完成 pnpm baidu:auth <授权码>`);
        }
        uploaded.push({ version: pkg.version, fileName: pkg.fileName, sha256 });
      }
      fs.rmSync(localFile, { force: true });
    }

    const [current] = uploaded.length ? await db().select().from(software).where(eq(software.id, item.id)) : [];
    if (current && (!current.baiduUrl || (current.mirrorVersions.baidu ?? current.version) !== current.version)) {
      const completeCurrentVersion = uploaded.every((pkg) => pkg.version === current.version) &&
        !osFilter && !archFilter && !fileFilter && !limitNum;
      const root = `/apps/bypy/oss-index/${item.slug}`;
      const managedFolder = completeCurrentVersion ? `${root}/${current.version}` : undefined;
      const autoShare = await createBaiduShareLinkDetailed(managedFolder ?? root);
      if (autoShare.ok) {
        const saved = await recordPackageMirror(current, { baiduUrl: autoShare.shareUrl }, uploaded, {
          managedFolder, allowHistorical: true,
        });
        if (saved) console.log(`[baidu:sync] 已自动创建百度网盘分享链接并回填数据库: ${autoShare.shareUrl}`);
      } else if (autoShare.reason === "violation") {
        if (completeCurrentVersion) await clearBaiduMirror(current.id, { failedVersion: current.version });
        console.warn(`[baidu:sync] 百度网盘判定资源违规: ${autoShare.message}`);
      } else {
        console.warn(`[baidu:sync] 自动创建分享链接失败 (${autoShare.reason}): ${autoShare.message}`);
      }
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function runBackfill() {
  const inputArg = process.argv[3] || "";
  const slugHint = argValue("--slug");
  if (!inputArg) {
    console.error('用法: pnpm baidu:backfill "<百度网盘分享文本或文件路径>" [--slug localsend]');
    process.exitCode = 1;
    return;
  }

  const rawText = fs.existsSync(inputArg) ? fs.readFileSync(inputArg, "utf8") : inputArg;
  const shares = parseBaiduShareText(rawText);
  if (!shares.length) {
    throw new Error("未在输入中识别到 https://pan.baidu.com/s/... 链接");
  }

  const allSoftware = await db().select().from(software);
  const allPackages = await db().select().from(softwarePackages);

  for (const share of shares) {
    const matchedPkg = share.hintTarget
      ? allPackages.find((p) => p.fileName.toLowerCase() === share.hintTarget.toLowerCase())
      : undefined;

    if (matchedPkg) {
      await db()
        .update(softwarePackages)
        .set({ baiduUrl: share.normalizedUrl, updatedAt: sql`now()` })
        .where(eq(softwarePackages.id, matchedPkg.id));
      console.log(`[baidu:backfill] 已绑定安装包 #${matchedPkg.id} (${matchedPkg.fileName}) => ${share.normalizedUrl}`);
      continue;
    }

    const targetSlug = slugHint || share.hintTarget;
    const matchedSoftware = targetSlug
      ? allSoftware.find((s) => s.slug.toLowerCase() === targetSlug.toLowerCase())
      : undefined;

    if (matchedSoftware) {
      await db()
        .update(software)
        .set({
          baiduUrl: share.normalizedUrl,
          mirrorVersions: sql`${software.mirrorVersions} || jsonb_build_object('baidu', ${software.version})`,
          mirrorFolders: sql`${software.mirrorFolders} - 'baidu'`,
          baiduRejectedVersion: null,
          updatedAt: sql`now()`,
        })
        .where(eq(software.id, matchedSoftware.id));
      console.log(`[baidu:backfill] 已绑定软件 ${matchedSoftware.slug} => ${share.normalizedUrl}`);
    } else {
      console.warn(`[baidu:backfill] 已解析出链接 ${share.normalizedUrl}，但未指定 --slug 或安装包文件名`);
    }
  }
}

async function runCheck() {
  const apply = process.argv.includes("--apply");
  const slugFilter = argValue("--slug");
  const siteUrl = (argValue("--site-url") || process.env.SITE_URL || "").trim().replace(/\/+$/, "");
  const token = (argValue("--token") || process.env.WORKER_TOKEN || "").trim();

  /** @type {Array<{ id: number; slug: string; baiduUrl: string }>} */
  let targets = [];
  if (siteUrl) {
    const listRes = await fetch(`${siteUrl}/api/software`, { signal: AbortSignal.timeout(15_000) });
    if (!listRes.ok) throw new Error(`拉取线上目录失败: HTTP ${listRes.status}`);
    const { items } = await listRes.json();
    const candidates = items.filter((i) => i.hasBaidu && (!slugFilter || i.slug === slugFilter));
    for (const entry of candidates) {
      const detailRes = await fetch(`${siteUrl}/api/software/${encodeURIComponent(entry.slug)}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!detailRes.ok) continue;
      const detail = await detailRes.json();
      if (detail.item?.baiduUrl) {
        targets.push({ id: detail.item.id ?? 0, slug: entry.slug, baiduUrl: detail.item.baiduUrl });
      }
    }
  } else {
    const rows = await db()
      .select({ id: software.id, slug: software.slug, baiduUrl: software.baiduUrl })
      .from(software)
      .where(slugFilter ? eq(software.slug, slugFilter) : sql`${software.baiduUrl} <> ''`);
    targets = rows.filter((r) => Boolean(r.baiduUrl));
  }

  console.log(`[baidu:check] 共待检测 ${targets.length} 条百度网盘分享链接${apply ? "（将清理失效链接并标记跳过同步）" : "（只读检测，追加 --apply 执行清理）"}`);
  let invalidCount = 0;
  let unknownCount = 0;
  for (let i = 0; i < targets.length; i++) {
    const item = targets[i];
    const res = await checkBaiduShareLink(item.baiduUrl);
    if (res.status === "invalid") {
      invalidCount++;
      console.warn(`[INVALID] ${item.slug} | ${item.baiduUrl} | ${res.reason}`);
      if (apply) {
        if (siteUrl) {
          if (!token) throw new Error("远程模式使用 --apply 需提供 --token 或 WORKER_TOKEN");
          const ingestRes = await fetch(`${siteUrl}/api/worker/ingest`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ action: "baidu-block", slug: item.slug, reason: res.reason, checkedUrl: item.baiduUrl }),
            signal: AbortSignal.timeout(15_000),
          });
          if (!ingestRes.ok) throw new Error(`远程清理 ${item.slug} 失败: HTTP ${ingestRes.status}`);
        } else {
          await clearBaiduMirror(item.id, { block: true, checkedUrl: item.baiduUrl });
        }
        console.log(`  -> 已清空 ${item.slug} 的百度网盘链接并标记 baiduBlocked=true`);
      }
    } else if (res.status === "unknown") {
      unknownCount++;
      console.log(`[UNKNOWN] ${item.slug} | ${res.reason}`);
    } else {
      console.log(`[OK]      ${item.slug}`);
    }
    if (i < targets.length - 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  console.log(`[baidu:check] 完成：总计 ${targets.length}，失效/违规 ${invalidCount}，未确定 ${unknownCount}`);
}

try {
  if (mode === "auth") await runAuth();
  else if (mode === "sync") await runSync();
  else if (mode === "backfill") await runBackfill();
  else if (mode === "check") await runCheck();
  else {
    console.log(
      "可用命令:\n  pnpm baidu:auth [百度OAuth授权码]\n  pnpm baidu:sync <slug> [--os Windows] [--arch x64] [--force]\n  pnpm baidu:backfill \"<百度网盘分享文本或文件>\" [--slug <slug>]\n  pnpm baidu:check [--apply] [--site-url https://...] [--token <WORKER_TOKEN>] [--slug <slug>]",
    );
  }
} finally {
  await closeDb();
}
