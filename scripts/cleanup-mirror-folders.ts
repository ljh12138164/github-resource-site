import { closeDb, pgClient } from "@openpick/server-core/db";
import { parseManagedMirrorFolder } from "@openpick/server-core/catalog-store";
import { checkBaiduShareLink, trashRetiredBaiduFolder } from "@openpick/server-core/baidu";
import type { MirrorProvider, MirrorVersions } from "@openpick/shared/software";
import { trashRetiredPan123Folder } from "@openpick/worker-core/pan123";
import { openXunleiSession } from "@openpick/worker-core/xunlei-session";

const providers = new Set<string>(["baidu", "pan123", "xunlei"]);
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const provider = args.find((arg) => arg.startsWith("--provider="))?.slice("--provider=".length) ?? "";
if (args.some((arg) => arg !== "--apply" && !arg.startsWith("--provider=")) ||
    (provider && !providers.has(provider)) || (apply && !provider)) {
  throw new Error("Usage: pnpm mirrors:cleanup [--provider=baidu|pan123|xunlei] [--apply]");
}
const graceDays = 7;

interface Retirement {
  software_id: number;
  provider: MirrorProvider;
  path: string;
  version: string;
}

async function trashXunleiFolder(root: string, slug: string, oldVersion: string, currentVersion: string) {
  const sessionFile = process.env.XUNLEI_SESSION_PATH?.trim();
  if (!sessionFile) throw new Error("需要配置 XUNLEI_SESSION_PATH 指向同一迅雷账号的会话文件");
  const { request } = await openXunleiSession(sessionFile);
  interface Entry { id: string; name: string; kind: string }
  async function* list(parentId: string) {
    let token = "";
    do {
      const query = new URLSearchParams({
        parent_id: parentId, filters: '{"trashed":{"eq":false}}', page_token: token,
      });
      const page = await request<{ files: Entry[]; next_page_token?: string }>(`files?${query}`);
      yield* page.files;
      const next = page.next_page_token ?? "";
      if (next && next === token) throw new Error("迅雷目录分页游标重复");
      token = next;
    } while (token);
  }
  async function find(parentId: string, name: string): Promise<string | undefined> {
    for await (const entry of list(parentId)) {
      if (entry.kind === "drive#folder" && entry.name === name) return entry.id;
    }
  }
  const rootId = await find("", root);
  const parentId = rootId && await find(rootId, slug);
  const currentId = parentId && await find(parentId, currentVersion);
  if (!parentId || !currentId) throw new Error("迅雷当前版本目录不存在");
  const oldId = await find(parentId, oldVersion);
  if (!oldId) return;
  if (oldId === currentId) throw new Error("迅雷旧版本与当前版本目录相同");
  let hasFile = false;
  for await (const entry of list(currentId)) {
    if (entry.kind === "drive#file") { hasFile = true; break; }
  }
  if (!hasFile) throw new Error("迅雷当前版本目录没有安装包");
  await request(`files/${encodeURIComponent(oldId)}/trash`, {}, "PATCH");
  if (await find(parentId, oldVersion)) throw new Error("迅雷旧目录仍可见，稍后复核");
}

const client = pgClient();
let failures = 0;
try {
  const candidates = await client<Retirement[]>`
    SELECT software_id, provider, path, version FROM retired_mirror_folders
    WHERE retired_at <= now() - ${graceDays} * interval '1 day'
      AND (${provider} = '' OR provider = ${provider})
    ORDER BY retired_at, provider, path LIMIT 100`;
  for (const candidate of candidates) {
    try {
      const result = await client.begin(async (tx) => {
        const [item] = await tx<{
          slug: string; version: string; mirrorFolders: MirrorVersions; mirrorVersions: MirrorVersions;
          baiduUrl: string; pan123Url: string; xunleiUrl: string;
        }[]>`SELECT slug, version, "mirrorFolders", "mirrorVersions", "baiduUrl", "pan123Url", "xunleiUrl"
          FROM software WHERE id = ${candidate.software_id} FOR UPDATE`;
        const kind = candidate.provider;
        const [pending] = await tx`SELECT 1 FROM retired_mirror_folders
          WHERE software_id = ${candidate.software_id} AND provider = ${kind} AND path = ${candidate.path}
            AND retired_at <= now() - ${graceDays} * interval '1 day'`;
        if (!item || !pending || item.version === candidate.version) return "skipped";
        const replacementPath = item.mirrorFolders[kind];
        const replacementVersion = item.mirrorVersions[kind];
        const link = { baidu: item.baiduUrl, pan123: item.pan123Url, xunlei: item.xunleiUrl }[kind];
        if (!link || !replacementPath || !replacementVersion || replacementVersion === candidate.version) return "skipped";
        const old = parseManagedMirrorFolder(kind, candidate.path);
        const replacement = parseManagedMirrorFolder(kind, replacementPath);
        if (!old || !replacement || old.slug !== item.slug || replacement.slug !== item.slug ||
            old.root !== replacement.root || old.version !== candidate.version ||
            replacement.version !== replacementVersion || replacementPath === candidate.path) return "skipped";
        if (!apply) return "ready";
        if (kind === "baidu") {
          if ((await checkBaiduShareLink(link)).status !== "ok") throw new Error("百度当前分享未通过验证");
          await trashRetiredBaiduFolder(candidate.path, replacementPath);
        } else if (kind === "pan123") {
          await trashRetiredPan123Folder(old.root, item.slug, old.version, replacement.version);
        } else {
          await trashXunleiFolder(old.root, item.slug, old.version, replacement.version);
        }
        await tx`DELETE FROM retired_mirror_folders
          WHERE software_id = ${candidate.software_id} AND provider = ${kind} AND path = ${candidate.path}`;
        return "retired";
      });
      console.log(JSON.stringify({ provider: candidate.provider, path: candidate.path, status: result }));
    } catch (error) {
      failures++;
      console.error(JSON.stringify({ provider: candidate.provider, path: candidate.path,
        error: error instanceof Error ? error.message : String(error) }));
    }
  }
  console.log(JSON.stringify({ candidates: candidates.length, failures, apply }));
  if (failures) process.exitCode = 1;
} finally {
  await closeDb();
}
