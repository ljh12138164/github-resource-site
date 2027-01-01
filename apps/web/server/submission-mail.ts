import { pgClient } from "@openpick/server-core/db";
import { z } from "zod";

export function noticesEnabled() {
  return process.env.RESEND_FREE_ONLY_CONFIRMED === "true" && !!process.env.RESEND_API_KEY &&
    z.email().safeParse(process.env.RESEND_FROM).success;
}

let nextPoll = 0;
export function pollSubmissionNotices() {
  if (Date.now() < nextPoll) return;
  nextPoll = Date.now() + 60000;
  void deliverNotice().catch(() => console.warn("Submission notification unavailable"));
}

export async function deliverNotice() {
  const client = pgClient();
  await client`DELETE FROM submission_notices WHERE created_at < now() - interval '30 days' OR attempts >= 3`;
  if (!noticesEnabled()) return;
  const notice = await client.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('openpick-mail'))`;
    await tx`DELETE FROM submission_mail_attempts WHERE attempted_at < now() - interval '32 days'`;
    const [quota] = await tx`
      SELECT count(*) FILTER (WHERE attempted_at > now() - interval '24 hours') >= 100
        OR count(*) >= 3000 OR bool_or(attempted_at > now()) AS exhausted FROM submission_mail_attempts
    `;
    if (quota?.exhausted) return;
    const [row] = await tx`
      SELECT n.repo_id::text AS id, n.email, s.slug FROM submission_notices n
      JOIN software s ON s.github_repo_id = n.repo_id AND s.published
      WHERE n.next_attempt_at <= now()
      ORDER BY n.created_at LIMIT 1 FOR UPDATE OF n SKIP LOCKED
    `;
    if (!row) return;
    await tx`UPDATE submission_notices SET attempts = attempts + 1,
      next_attempt_at = now() + interval '15 minutes' WHERE repo_id = ${row.id}::bigint`;
    await tx`INSERT INTO submission_mail_attempts DEFAULT VALUES`;
    return row;
  });
  if (!notice) return;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json",
      "Idempotency-Key": `openpick-listed-${notice.id}`,
    },
    body: JSON.stringify({
      from: process.env.RESEND_FROM, to: [notice.email],
      subject: "OpenPick · 软件已收录 / Project listed",
      text: `你提交的软件已收录。Your project is now listed on OpenPick.\nhttps://software.ljhboard.cn/software/${encodeURIComponent(notice.slug)}`,
    }),
  });
  if (res.status === 429) {
    await client`INSERT INTO submission_mail_attempts (attempted_at) VALUES (now() + interval '24 hours')`;
  }
  if (res.ok || res.status === 429 || res.status === 403) {
    await client`DELETE FROM submission_notices WHERE repo_id = ${notice.id}::bigint`;
  }
}
