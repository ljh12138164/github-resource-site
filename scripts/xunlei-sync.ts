import { file, S3Client } from "bun";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { selectMirrorPackages } from "../shared/mirror-packages.ts";
import { slugSchema, xunleiShareUrlSchema, type Software, type SoftwarePackage } from "../shared/software.ts";
import { SAFE_PACKAGE_FILE_NAME_RE } from "../shared/worker.ts";
import { downloadAndHashPackage } from "../worker/baidu.ts";

const [, , rawSlug, sessionPath] = process.argv;
if (!rawSlug || !sessionPath) {
  throw new Error("Usage: bun --env-file=.env scripts/xunlei-sync.ts <slug> <xunlei-session.json>");
}
const slug = slugSchema.parse(rawSlug);
const site = process.env.SITE_URL?.trim();
if (!site) throw new Error("缺少 SITE_URL");
const session = z.object({
  authorization: z.string().regex(/^Bearer \S+$/),
  "x-device-id": z.string().min(1),
  "x-client-id": z.string().min(1),
  "x-captcha-token": z.string().min(1),
}).safeParse(JSON.parse(await readFile(sessionPath, "utf8")));
if (!session.success) throw new Error("需要有效的迅雷网页会话文件");
const drive = "https://api-pan.xunlei.com/drive/v1/";

async function request<T>(route: string, body?: object): Promise<T> {
  const res = await fetch(new URL(route, drive), {
    method: body ? "POST" : "GET",
    headers: { ...session.data, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (res.status === 401 || res.status === 403) throw new Error("迅雷会话需要在官方网页重新登录或完成验证");
  if (!res.ok) throw new Error(`迅雷 ${route.split("?")[0]} HTTP ${res.status}`);
  const result = await res.json() as T & { error?: string; error_code?: number };
  if (result.error || result.error_code) throw new Error(`迅雷 ${route.split("?")[0]} 返回错误 ${result.error_code ?? ""}`);
  return result;
}

interface DriveFile {
  id: string;
  name: string;
  kind: string;
  size: string;
  hash: string;
}

async function list(parentId: string): Promise<DriveFile[]> {
  const files: DriveFile[] = [];
  let token = "";
  do {
    const params = new URLSearchParams({
      parent_id: parentId, filters: '{"trashed":{"eq":false}}', page_token: token,
    });
    const page = await request<{ files: DriveFile[]; next_page_token?: string }>(`files?${params}`);
    files.push(...page.files);
    token = page.next_page_token ?? "";
  } while (token);
  return files;
}

async function folder(parentId: string, name: string): Promise<string> {
  const find = (files: DriveFile[]) => files.find((entry) => entry.name === name && entry.kind === "drive#folder");
  const existing = find(await list(parentId));
  if (existing) return existing.id;
  await request("files", { kind: "drive#folder", parent_id: parentId, name });
  const created = find(await list(parentId));
  if (!created) throw new Error(`迅雷目录未出现：${name}`);
  return created.id;
}

// GCID is the SHA-1 of the concatenated SHA-1 digests of the file's blocks.
async function gcid(localPath: string, size: number): Promise<string> {
  const asset = file(localPath);
  const digest = createHash("sha1");
  let blockSize = 256 * 1024;
  while (size > 512 * blockSize && blockSize < 2 * 1024 * 1024) blockSize *= 2;
  for (let offset = 0; offset < size; offset += blockSize) {
    digest.update(createHash("sha1").update(new Uint8Array(await asset.slice(offset, offset + blockSize).arrayBuffer())).digest());
  }
  return digest.digest("hex");
}

interface Upload {
  upload_type: string;
  resumable?: { params: {
    endpoint: string;
    bucket: string;
    key: string;
    access_key_id: string;
    access_key_secret: string;
    security_token: string;
  } };
}

const detailRes = await fetch(new URL(`/api/software/${slug}`, site), { signal: AbortSignal.timeout(30_000) });
if (!detailRes.ok) throw new Error(`软件详情 HTTP ${detailRes.status}`);
const { item, packages } = await detailRes.json() as { item: Software; packages: SoftwarePackage[] };
const selected = selectMirrorPackages(packages.filter((pkg) => pkg.version === item.version));
if (!selected.length || selected.some((pkg) => !SAFE_PACKAGE_FILE_NAME_RE.test(pkg.fileName))) {
  throw new Error("当前版本没有可同步的安装包，或安装包文件名无效");
}
const parentId = await folder(await folder(await folder("", "oss-index"), slug), item.version);
const existing = await list(parentId);
const stage = await mkdtemp(path.join(os.tmpdir(), `xunlei-${slug}-`));
const hashes: Array<{ version: string; fileName: string; sha256: string; gcid: string; size: number }> = [];
try {
  for (const pkg of selected) {
    const localPath = path.join(stage, pkg.fileName);
    const { sha256, size } = await downloadAndHashPackage(pkg.officialUrl, pkg.sha256, localPath);
    const hash = await gcid(localPath, size);
    hashes.push({ version: pkg.version, fileName: pkg.fileName, sha256, gcid: hash, size });
    const remote = existing.find((entry) => entry.name === pkg.fileName);
    if (remote) {
      if (remote.hash?.toLowerCase() !== hash || Number(remote.size) !== size) {
        throw new Error(`迅雷已有同名但内容不同的文件：${pkg.fileName}`);
      }
    } else {
      const upload = await request<Upload>("files", {
        kind: "drive#file", parent_id: parentId, name: pkg.fileName, size, hash, upload_type: "UPLOAD_TYPE_RESUMABLE",
      });
      if (upload.upload_type === "UPLOAD_TYPE_RESUMABLE") {
        const params = upload.resumable?.params;
        if (!params) throw new Error("迅雷未返回上传授权");
        const endpoint = new URL(params.endpoint.includes("://") ? params.endpoint : `https://${params.endpoint}`);
        if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) throw new Error("迅雷上传地址无效");
        if (endpoint.hostname.startsWith(`${params.bucket}.`)) {
          endpoint.hostname = endpoint.hostname.slice(params.bucket.length + 1);
        }
        const s3 = new S3Client({
          endpoint: endpoint.origin, region: "xunlei", bucket: params.bucket, accessKeyId: params.access_key_id,
          secretAccessKey: params.access_key_secret, sessionToken: params.security_token,
        });
        try {
          await s3.write(params.key, file(localPath).stream());
        } catch {
          throw new Error(`迅雷分片上传失败：${pkg.fileName}`);
        }
      }
    }
    await rm(localPath);
    console.error(`迅雷上传已提交：${pkg.fileName}`);
  }
} finally {
  await rm(stage, { recursive: true, force: true });
}

const usable = await list(parentId);
if (usable.length !== hashes.length || !hashes.every((pkg) => usable.some((entry) =>
  entry.name === pkg.fileName && entry.hash?.toLowerCase() === pkg.gcid && Number(entry.size) === pkg.size,
))) throw new Error("迅雷目录未就绪，或存在未纳入本次同步的文件");

const share = await request<{ share_url?: string; pass_code?: string; share_error_files?: unknown[] }>("share", {
  file_ids: [parentId], expiration_days: "-1", restore_limit: "-1",
  params: { withPassCodeInLink: "true", subscribe_push: "false" },
  share_to: "copy", title: `${item.name} ${item.version}`,
});
const shareUrl = xunleiShareUrlSchema.safeParse(share.share_url);
if (share.share_error_files?.length || !shareUrl.success) {
  throw new Error("迅雷未返回有效的分享链接");
}
const quickAccessUrl = new URL(shareUrl.data);
if (!quickAccessUrl.searchParams.get("pwd") && share.pass_code) quickAccessUrl.searchParams.set("pwd", share.pass_code);
if (!quickAccessUrl.searchParams.get("pwd")) {
  throw new Error("迅雷未返回有效的快速访问分享链接");
}
const packageHashes = hashes.map(({ version, fileName, sha256 }) => ({ version, fileName, sha256 }));
console.log(JSON.stringify({ action: "xunlei", slug, xunleiUrl: quickAccessUrl.href, packageHashes }));
