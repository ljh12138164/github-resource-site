import { S3Client } from "bun";
import { closeDb, pgClient } from "@openpick/server-core/db";
import { getR2MediaConfig } from "../apps/web/server/r2-media.ts";

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--apply" && arg !== "--summary-only")) {
  throw new Error("Usage: pnpm media:cleanup [--apply] [--summary-only]");
}
const apply = args.includes("--apply");
const summaryOnly = args.includes("--summary-only");
const config = getR2MediaConfig();
if (!config) throw new Error("缺少站点 R2 媒体配置");

const bucketId = `${config.accountId}/${config.bucket}`;
const client = pgClient();
const s3 = new S3Client({
  endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
  bucket: config.bucket,
  region: "auto",
  accessKeyId: config.accessKeyId,
  secretAccessKey: config.secretAccessKey,
});
const managedKey = /^openpick\/(?:snapshots|readme|avatars)\/[a-z0-9-]{1,48}-[a-f0-9]{16}\.(?:webp|png|jpg|gif|avif)$/;
const referencesSql = `concat_ws(E'\\n', "previewImageUrl", "avatarUrl", readme, description, "aiSummary")`;
const referencesExpression = client.unsafe(referencesSql);
const graceDays = 7;
let cursor: string | undefined;
let referencedOrRecent = 0;
let ready = 0;
let pending = 0;
let deleted = 0;
let candidateBytes = 0;

let phase = "references";
const saveReport = (report: Record<string, unknown>) => client`
  INSERT INTO r2_media_cleanup_status (bucket_id, last_run_at, last_run)
  VALUES (${bucketId}, now(), ${JSON.stringify(report)}::jsonb)
  ON CONFLICT (bucket_id) DO UPDATE SET last_run_at = excluded.last_run_at, last_run = excluded.last_run`;

try {
  await saveReport({ status: "running" });
  const references = await client<{ content: string }[]>`SELECT ${referencesExpression} AS content FROM software`;
  if (!references.some((row) => row.content.includes(`${config.publicUrl}/openpick/`))) {
    throw new Error("目录数据库与 R2 媒体域名没有匹配的有效引用，无法核对旧图");
  }
  const liveKeys = new Set(references.flatMap((row) =>
    row.content.match(/openpick\/(?:snapshots|readme|avatars)\/[a-z0-9-]{1,48}-[a-f0-9]{16}\.(?:webp|png|jpg|gif|avif)/g) ?? []));
  do {
    phase = "list_objects";
    const page = await s3.list({ prefix: "openpick/", continuationToken: cursor });
    phase = "check_references";
    for (const item of page.contents ?? []) {
      if (!managedKey.test(item.key)) continue;
      const modifiedAt = new Date(item.lastModified);
      if (!Number.isFinite(modifiedAt.getTime())) continue;
      if (liveKeys.has(item.key) || modifiedAt.getTime() >= Date.now() - graceDays * 86_400_000) {
        referencedOrRecent++;
        await client`DELETE FROM r2_media_cleanup_candidates WHERE bucket_id = ${bucketId} AND object_key = ${item.key}`;
        continue;
      }
      const result = await client.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${bucketId}/${item.key}`}, 0))`;
        await tx`LOCK TABLE software IN SHARE MODE`;
        const [referenced] = await tx`SELECT 1 FROM software
          WHERE strpos(${tx.unsafe(referencesSql)}, ${item.key}) > 0 LIMIT 1`;
        if (referenced) {
          await tx`DELETE FROM r2_media_cleanup_candidates WHERE bucket_id = ${bucketId} AND object_key = ${item.key}`;
          return "referenced";
        }
        const [row] = await tx<{ ready: boolean }[]>`
          INSERT INTO r2_media_cleanup_candidates (bucket_id, object_key, object_modified_at)
          VALUES (${bucketId}, ${item.key}, ${modifiedAt.toISOString()})
          ON CONFLICT (bucket_id, object_key) DO UPDATE SET
            first_unreferenced_at = CASE
              WHEN r2_media_cleanup_candidates.object_modified_at = excluded.object_modified_at
              THEN r2_media_cleanup_candidates.first_unreferenced_at ELSE now() END,
            object_modified_at = excluded.object_modified_at
          RETURNING first_unreferenced_at <= now() - ${graceDays} * interval '1 day' AS ready
        `;
        if (!row?.ready) return "pending";
        if (!apply) return "ready";
        const latest = await fetch(s3.presign(item.key, { method: "HEAD", expiresIn: 30 }), {
          method: "HEAD", signal: AbortSignal.timeout(10_000), redirect: "error",
        });
        if (latest.status !== 404) {
          if (!latest.ok) throw new Error(`复查 R2 对象失败 (HTTP ${latest.status})`);
          const latestModified = Date.parse(latest.headers.get("Last-Modified") ?? "");
          if (latestModified !== Math.floor(modifiedAt.getTime() / 1000) * 1000) return "pending";
          const removed = await fetch(s3.presign(item.key, { method: "DELETE", expiresIn: 30 }), {
            method: "DELETE", signal: AbortSignal.timeout(10_000), redirect: "error",
          });
          if (!removed.ok && removed.status !== 404) throw new Error(`删除 R2 对象失败 (HTTP ${removed.status})`);
        }
        await tx`DELETE FROM r2_media_cleanup_candidates WHERE bucket_id = ${bucketId} AND object_key = ${item.key}`;
        return "deleted";
      });
      if (result === "ready" || result === "pending") candidateBytes += item.size;
      if (!summaryOnly && (result === "ready" || result === "deleted")) {
        console.log(JSON.stringify({ status: result, key: item.key, bytes: item.size }));
      }
      if (result === "ready") ready++;
      else if (result === "deleted") deleted++;
      else if (result === "pending") pending++;
      else referencedOrRecent++;
    }
    const next = page.nextContinuationToken;
    if (page.isTruncated && (!next || next === cursor)) throw new Error("R2 返回了无效的分页游标");
    cursor = page.isTruncated ? next : undefined;
  } while (cursor);
  const report = { status: "completed", graceDays, referencedOrRecent, pending, ready, deleted, candidateBytes };
  await saveReport(report);
  console.log(JSON.stringify(report));
} catch (error) {
  const rawCode = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  const code = /^[a-zA-Z0-9_:-]{1,60}$/.test(rawCode) ? rawCode : undefined;
  await saveReport({ status: "failed", phase, code, pending, ready, deleted, candidateBytes });
  throw error;
} finally {
  await closeDb();
}
