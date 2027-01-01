import { sharedTask, inferTasks, inferredTask } from "./alternative-tasks.ts";
import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { pgClient } from "@openpick/server-core/db";
import { alternativeTargets, type AlternativeCandidateInput } from "./catalog-queries.ts";

type Row = AlternativeCandidateInput & { id: number; eligible: boolean; evidence: string | null };
const result = z.object({
  lease: z.uuid(),
  items: z.array(z.object({
    source: z.int().positive(), target: z.int().positive(),
    decision: z.enum(["same", "partial", "different", "unknown"]),
    task: z.string().trim().min(1).max(120),
  })).min(1).max(8),
});

export const alternativeReviews = new Hono()
  .post("/seed", zValidator("json", z.object({ after: z.int().nonnegative() })), async c => {
    const sql = pgClient();
    const { after } = c.req.valid("json");
    const rows = await sql<Row[]>`
      SELECT s.id, s.slug, s.name, s.category, s.tags, s.summary, s.description, s.platform,
        s.supported_os AS "supportedOs", s.stars, v.facts #>> '{utilityEvidence,task}' AS evidence, (v.decision='approved' AND r.auto_blocked_at IS NULL) AS eligible
      FROM software s LEFT JOIN github_repositories r ON r.repo_id=s.github_repo_id
      LEFT JOIN software_reviews v ON v.id=r.current_review_id AND v.repo_id=r.repo_id
      WHERE s.published AND (s.id > ${after} OR v.decision='approved') ORDER BY s.id`;
    const tools = rows.map(x => ({ ...x, keys: inferTasks(x) }));
    const peers = tools.filter(x => x.eligible);
    const batch = tools.filter(x => x.id > after).slice(0, 80);
    const pairs = batch.flatMap(x => {
      const ids = new Set(alternativeTargets(x, peers));
      return peers.flatMap(y => {
        const task = sharedTask(x, y) ?? inferredTask(x, y);
        return task || ids.has(y.id) ? [{ source_id: x.id, target_id: y.id, task: task ?? null }] : [];
      });
    });
    if (pairs.length) await sql`
      INSERT INTO alternative_reviews ${sql(pairs)}
      ON CONFLICT (source_id, target_id) DO UPDATE
      SET task=excluded.task, decision=NULL, reviewed_at=NULL, due_at=now()
      WHERE excluded.task LIKE 'auto:%' AND alternative_reviews.lease IS NULL
        AND alternative_reviews.task IN ('not_confirmed','task_mismatch')`;
    return c.json({ next: batch.at(-1)?.id ?? null });
  })
  .post("/claim", async c => {
    const sql = pgClient();
    const lease = crypto.randomUUID();
    const items = await sql`
      WITH pending AS (
        SELECT a.source_id, a.target_id FROM alternative_reviews a
        JOIN software s ON s.id=a.source_id AND s.published
        JOIN software t ON t.id=a.target_id AND t.published
        WHERE a.decision IS NULL AND a.due_at<=now()
        ORDER BY (a.task IS NULL), CASE WHEN a.frozen_rank=0 THEN 6 ELSE a.frozen_rank END NULLS LAST, a.due_at, a.source_id, a.target_id
        LIMIT 1 FOR UPDATE OF a SKIP LOCKED
      ), claimed AS (
        UPDATE alternative_reviews a SET lease=${lease}, due_at=now()+interval '5 minutes'
        FROM pending p WHERE (a.source_id,a.target_id)=(p.source_id,p.target_id)
        RETURNING a.source_id,a.target_id,a.task
      )
      SELECT s.id AS source,t.id AS target,a.task,
        CASE WHEN a.task IS NOT NULL THEN s.name || ' [' || s.platform || '] ' || left(s.summary,130) ELSE left(s.name,60) || ' [' || left(coalesce(nullif(array_to_string(s.supported_os, '/'), ''), s.platform),60) || '] ' || ' ' || left(coalesce(nullif(s.summary,''),s.description,''),130) END AS original,
        CASE WHEN a.task IS NOT NULL THEN t.name || ' [' || t.platform || '] ' || left(t.summary,130) ELSE left(t.name,60) || ' [' || left(coalesce(nullif(array_to_string(t.supported_os, '/'), ''), t.platform),60) || '] ' || ' ' || left(coalesce(nullif(t.summary,''),t.description,''),130) END AS candidate
      FROM claimed a JOIN software s ON a.source_id=s.id JOIN software t ON a.target_id=t.id`;
    return c.json({ lease, items });
  })
  .post("/result", zValidator("json", result), async c => {
    const sql = pgClient();
    const { lease, items } = c.req.valid("json");
    const rows = await sql`
      UPDATE alternative_reviews a SET decision=x.decision, task=x.task, reviewed_at=now(), lease=NULL
      FROM jsonb_to_recordset(${JSON.stringify(items)}::jsonb) AS x(source int,target int,decision text,task text)
      WHERE a.lease=${lease} AND a.due_at>now() AND a.decision IS NULL
        AND a.source_id=x.source AND a.target_id=x.target RETURNING a.source_id`;
    return c.json({ saved: rows.length });
  });
