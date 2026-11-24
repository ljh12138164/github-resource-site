import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkBaiduShareLink, keepAliveBaiduCookie } from "@openpick/server-core/baidu";
import { selectMirrorPackages } from "@openpick/shared/mirror-packages";
import { slugSchema, type Software, type SoftwarePackage } from "@openpick/shared/software";
import { resolveBypyRunner, uploadAndSharePackagesToBaidu } from "@openpick/worker-core/baidu";

type Detail = { item: Software; packages: SoftwarePackage[] };
type Migration = Awaited<ReturnType<typeof uploadAndSharePackagesToBaidu>> & { old: string };

const [, , configDirArg, target, mode] = process.argv;
if (!configDirArg || !target) {
  throw new Error("Usage: bun --env-file=.env scripts/baidu-migrate.ts <new-bypy-dir> <slug|--all> [--publish]");
}
const configDir = path.resolve(configDirArg);
const publish = mode === "--publish";
if (mode && !publish) throw new Error(`未知选项：${mode}`);
const site = process.env.SITE_URL?.trim();
const token = process.env.WORKER_TOKEN?.trim();
const runner = resolveBypyRunner();
const cookiePath = path.join(configDir, "cookie.txt");
if (!site || (publish && !token) || !runner || !existsSync(path.join(configDir, "bypy.json")) || !existsSync(cookiePath)) {
  throw new Error("需要 SITE_URL、bypy 及新账号的 bypy.json 与 cookie.txt。发布时还需要 WORKER_TOKEN");
}
runner.prefixArgs.push("--config-dir", configDir);
const session = await keepAliveBaiduCookie(readFileSync(cookiePath, "utf8").trim());
if (!session.valid) throw new Error(`新百度账号登录检查失败 (errno=${session.errno})`);
process.env.BAIDU_COOKIE = session.cookie;

function writePrivateAtomic(filePath: string, content: string) {
  const tmp = `${filePath}.${randomUUID()}`;
  try {
    writeFileSync(tmp, content, { mode: 0o600, flag: "wx" });
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
}

writePrivateAtomic(cookiePath, session.cookie + "\n");

async function getJson<T>(pathname: string): Promise<T> {
  const res = await fetch(new URL(pathname, site), { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${pathname} HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

// ponytail: /api/software 上限 100 条；目录超过 100 款软件后需改为分页读取
const slugs = target === "--all"
  ? (await getJson<{ items: { slug: string }[] }>("/api/software?mirror=baidu")).items.map(({ slug }) => slug)
  : [slugSchema.parse(target)];
let failed = 0;
for (const slug of slugs) {
  try {
    const detailPath = `/api/software/${slug}`;
    const { item, packages } = await getJson<Detail>(detailPath);
    const selected = selectMirrorPackages(packages.filter((pkg) => pkg.version === item.version));
    if (item.baiduBlocked || !selected.length) {
      console.log(`${slug} 跳过，没有可同步的安装包`);
      continue;
    }

    const checkpoint = path.join(configDir, `${slug}-migration.json`);
    let migration: Migration | undefined;
    if (existsSync(checkpoint)) {
      try {
        migration = JSON.parse(readFileSync(checkpoint, "utf8")) as Migration;
      } catch {
        migration = undefined;
      }
    }
    if (migration) {
      const { packageHashes } = migration;
      const matches = selected.length === packageHashes.length && selected.every((pkg) =>
        packageHashes.some((hash) =>
          hash.version === pkg.version && hash.fileName === pkg.fileName && (!pkg.sha256 || hash.sha256 === pkg.sha256),
        ),
      );
      if (!matches) migration = undefined;
    }
    if (!migration) {
      const uploaded = await uploadAndSharePackagesToBaidu(slug, selected, runner, () => false);
      migration = { old: item.baiduUrl, ...uploaded };
      writePrivateAtomic(checkpoint, JSON.stringify(migration) + "\n");
      const refreshed = await keepAliveBaiduCookie(process.env.BAIDU_COOKIE);
      if (refreshed.valid && refreshed.updatedKeys.length > 0) {
        process.env.BAIDU_COOKIE = refreshed.cookie;
        writePrivateAtomic(cookiePath, refreshed.cookie + "\n");
      }
    }

    if (item.baiduUrl !== migration.old && item.baiduUrl !== migration.baiduUrl) {
      throw new Error("线上百度链接已变化，请检查迁移记录");
    }
    const health = await checkBaiduShareLink(migration.baiduUrl);
    if (health.status !== "ok") throw new Error(`新链接未通过访客验证：${health.reason}`);
    if (!publish) {
      console.log(`${slug} 新分享已验证，等待发布 (${selected.length} 个包)`);
      continue;
    }

    const alreadyPublished = item.baiduUrl === migration.baiduUrl && selected.every((pkg) => pkg.baiduUrl === migration.baiduUrl);
    if (!alreadyPublished) {
      const res = await fetch(new URL("/api/worker/ingest", site), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "baidu", slug, baiduUrl: migration.baiduUrl, packageHashes: migration.packageHashes }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`回传失败 HTTP ${res.status}`);
    }
    const verified = await getJson<Detail>(detailPath);
    const published = new Map(verified.packages.filter((pkg) => pkg.version === item.version).map((pkg) => [pkg.fileName, pkg.baiduUrl]));
    if (verified.item.baiduUrl !== migration.baiduUrl || selected.some((pkg) => published.get(pkg.fileName) !== migration.baiduUrl)) {
      throw new Error("线上详情与迁移记录不一致");
    }
    console.log(`${slug} 线上已验证 (${selected.length} 个包)`);
  } catch (error) {
    failed++;
    console.error(`${slug} ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (failed) process.exitCode = 1;
