import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { REVIEW_POLICY_VERSION } from "./summarize.ts";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@openpick/shared/i18n";
import { resolveLocalizedSummary } from "@openpick/shared/selection";
import { parseCanonicalGithubRepo } from "@openpick/shared/release-packages";
import {
  isoDateSchema,
  type WeeklyCheckpointInput,
  type WeeklyFailInput,
  type WeeklyFreezeInput,
  type WeeklyJobKind,
  type WeeklyPublishInput,
  type WeeklyBoardResultInput,
  type WeeklyResolveResultInput,
  type WeeklyStarsResultInput,
} from "@openpick/shared/worker";
import {
  db,
  githubBoardEntries,
  githubBoardRuns,
  githubPathBans,
  githubRepositories,
  githubStarDaily,
  pgClient,
  software,
  softwareReviews,
  weeklyDrafts,
  weeklyIssueItems,
  weeklyIssueLocales,
  weeklyIssues,
  weeklyJobs,
} from "./db.ts";

export const WEEKLY_BATCH_SIZE = 8;
export const WEEKLY_PROMPT_VERSION = "weekly-v1";
export const WEEKLY_TEMPLATE_VERSION = "tpl-v1";

export function normalizeRepoPathKey(rawUrl: string): string | null {
  const parsed = parseCanonicalGithubRepo(rawUrl);
  return parsed ? `${parsed.owner.toLowerCase()}/${parsed.repo.toLowerCase()}` : null;
}

export function addIsoDays(isoDate: string, days: number): string {
  const dt = new Date(`${isoDate}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** First Monday on or after (firstSampleDay + 7 days), per Asia/Shanghai calendar date. */
export function computeWatchThrough(firstSampleDay: string): string {
  const plus7 = new Date(`${addIsoDays(firstSampleDay, 7)}T00:00:00.000Z`);
  const dow = plus7.getUTCDay(); // 0=Sun, 1=Mon, ...
  const offset = dow === 1 ? 0 : (8 - dow) % 7;
  plus7.setUTCDate(plus7.getUTCDate() + offset);
  return plus7.toISOString().slice(0, 10);
}

export function shanghaiDateFromIso(iso: string): string {
  return new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 10);
}

export function shanghaiWeekWindowBounds(weekStart: string): { startIso: string; endIso: string } {
  const weekEnd = addIsoDays(weekStart, 7);
  return {
    startIso: `${weekStart}T00:00:00+08:00`,
    endIso: `${weekEnd}T00:00:00+08:00`,
  };
}

export function computeWeeklyInputHash(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

export async function enqueueDueWeeklyJobs(nowIso?: string): Promise<number> {
  const client = pgClient();
  const rows = nowIso
    ? await client`SELECT enqueue_due_weekly_jobs(${nowIso}::timestamptz) AS count`
    : await client`SELECT enqueue_due_weekly_jobs(now()) AS count`;
  return Number(rows[0]?.count ?? 0);
}

export interface ClaimedWeeklyJob {
  jobKey: string;
  kind: WeeklyJobKind;
  runToken: string;
  leaseUntil: string;
  attemptCount: number;
  payload: Record<string, unknown>;
  serverTime: string;
}

export async function enqueueSubmission(repoId: string, fullName: string, email?: string) {
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('openpick-submission'))`);
    const [known] = await tx.execute(sql`
      SELECT 1 FROM github_path_bans WHERE normalized_path = lower(${fullName})
      UNION ALL SELECT 1 FROM software WHERE github_repo_id = ${repoId}::bigint
        OR lower(rtrim("repositoryUrl", '/')) = lower('https://github.com/' || ${fullName}::text)
      UNION ALL SELECT 1 FROM github_repositories WHERE
        (repo_id = ${repoId}::bigint OR lower(full_name) = lower(${fullName}))
        AND (auto_blocked_at IS NOT NULL OR current_review_id IS NOT NULL
          OR repo_id <> ${repoId}::bigint OR lower(full_name) <> lower(${fullName}))
      UNION ALL SELECT 1 FROM weekly_jobs WHERE kind = 'review' AND payload->>'repoId' = ${repoId}
        AND (status IN ('queued','running','retry_wait') OR payload->>'source' = 'submission')
      LIMIT 1
    `);
    if (known) return "existing";
    const [full] = await tx.execute(sql`
      SELECT 1 FROM weekly_jobs WHERE payload->>'source' = 'submission'
        AND status IN ('queued','running','retry_wait') OFFSET 49 LIMIT 1
    `);
    if (full) return "busy";
    await tx.insert(githubRepositories).values({ repoId, fullName, verifiedAt: new Date().toISOString() })
      .onConflictDoNothing();
    await tx.insert(weeklyJobs).values({
      jobKey: `review/${repoId}/${REVIEW_POLICY_VERSION}/submission`,
      kind: "review", status: "queued", dueAt: sql`now()`, nextAttemptAt: sql`now()`, attemptLimit: 3,
      payload: { repoId, fullName, source: "submission", policyVersion: REVIEW_POLICY_VERSION, boundSoftwareId: null },
    });
    if (email) {
      await tx.execute(sql`INSERT INTO submission_notices (repo_id, email) VALUES (${repoId}::bigint, ${email})`);
    }
    return "queued";
  });
}

// Wide discovery and legacy imports do not go through trending resolution.
export async function enqueueCatalogReviews(): Promise<number> {
  const client = pgClient();
  const version = REVIEW_POLICY_VERSION;
  const rows = await client`
    INSERT INTO weekly_jobs (job_key, kind, due_at, next_attempt_at, payload)
    SELECT 'review/' || g.repo_id || '/' || ${version}::text || '/catalog',
           'review', now(), now(),
           jsonb_build_object('repoId', g.repo_id::text, 'fullName', g.full_name,
             'policyVersion', ${version}::text, 'boundSoftwareId', s.id, 'source', 'catalog')
    FROM software s JOIN github_repositories g ON g.repo_id = s.github_repo_id
    WHERE s.published AND g.current_review_id IS NULL AND g.auto_blocked_at IS NULL
      AND lower(s."repositoryUrl") = lower('https://github.com/' || g.full_name)
      AND NOT EXISTS (SELECT 1 FROM github_path_bans b WHERE b.normalized_path = lower(g.full_name))
      AND NOT EXISTS (
        SELECT 1 FROM weekly_jobs j WHERE j.kind = 'review'
          AND j.payload->>'repoId' = g.repo_id::text
          AND (j.status IN ('queued','running','retry_wait')
            OR j.job_key = 'review/' || g.repo_id || '/' || ${version}::text || '/catalog')
      )
    ORDER BY s.stars DESC, s.id
    LIMIT 32
    ON CONFLICT (job_key) DO NOTHING
    RETURNING job_key
  `;
  return rows.length;
}

export async function claimWeeklyJob(kinds: readonly WeeklyJobKind[]): Promise<ClaimedWeeklyJob | null> {
  if (!kinds.length) return null;
  await enqueueDueWeeklyJobs().catch(() => 0);
  const client = pgClient();
  const [state] = await client`
    SELECT board_enabled, stars_enabled, issue_enabled
    FROM weekly_scheduler_state
    WHERE id = 1
  `;
  if (!state) return null;
  const enabledKinds = kinds.filter((kind) => {
    if (kind === "board" || kind === "resolve" || kind === "review") return Boolean(state.board_enabled);
    if (kind === "stars") return Boolean(state.stars_enabled);
    return Boolean(state.issue_enabled);
  });
  if (!enabledKinds.length) return null;
  if (enabledKinds.includes("review")) {
    const [pending] = await client`
      SELECT 1 FROM weekly_jobs WHERE kind = 'review' AND status = 'queued'
        AND payload->>'source' = 'catalog' LIMIT 1
    `;
    if (!pending) await enqueueCatalogReviews();
  }
  const rows = await client`
    WITH candidate AS (
      SELECT job_key
      FROM weekly_jobs
      WHERE kind = ANY(${enabledKinds as string[]}::text[])
        AND due_at <= now()
        AND (deadline IS NULL OR deadline > now())
        AND attempt_count < attempt_limit
        AND (
          (status IN ('queued', 'retry_wait') AND next_attempt_at <= now())
          OR (status = 'running' AND lease_until <= now())
        )
      ORDER BY CASE WHEN kind = 'review' AND payload->>'source' = 'catalog' THEN 1 ELSE 0 END,
               deadline NULLS LAST, next_attempt_at, job_key
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE weekly_jobs AS j
    SET status = 'running',
        attempt_count = j.attempt_count + 1,
        run_token = gen_random_uuid(),
        lease_until = now() + interval '5 minutes',
        updated_at = now()
    FROM candidate c
    WHERE j.job_key = c.job_key
    RETURNING j.job_key, j.kind, j.run_token, j.lease_until, j.attempt_count, j.payload, now() AS server_time
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    jobKey: String(row.job_key),
    kind: row.kind as WeeklyJobKind,
    runToken: String(row.run_token),
    leaseUntil: new Date(row.lease_until as string | Date).toISOString(),
    attemptCount: Number(row.attempt_count),
    payload: (row.payload ?? {}) as Record<string, unknown>,
    serverTime: new Date(row.server_time as string | Date).toISOString(),
  };
}

export async function heartbeatWeeklyJob(key: string, runToken: string): Promise<string | null> {
  void enqueueDueWeeklyJobs().catch(() => 0);
  const client = pgClient();
  const rows = await client`
    UPDATE weekly_jobs
    SET lease_until = now() + interval '5 minutes',
        updated_at = now()
    WHERE job_key = ${key}
      AND status = 'running'
      AND run_token = ${runToken}::uuid
      AND lease_until > now()
    RETURNING lease_until
  `;
  const row = rows[0];
  return row ? new Date(row.lease_until as string | Date).toISOString() : null;
}

export async function verifyActiveWeeklyLease(
  key: string,
  runToken: string,
  expectedKind?: WeeklyJobKind,
): Promise<{ ok: boolean; conflict?: boolean }> {
  const [job] = await db()
    .select({
      kind: weeklyJobs.kind,
      status: weeklyJobs.status,
      runToken: weeklyJobs.runToken,
      leaseUntil: weeklyJobs.leaseUntil,
    })
    .from(weeklyJobs)
    .where(eq(weeklyJobs.jobKey, key))
    .limit(1);
  if (!job) return { ok: false };
  if (
    (expectedKind && job.kind !== expectedKind) ||
    job.status !== "running" ||
    job.runToken !== runToken ||
    !job.leaseUntil ||
    Date.parse(job.leaseUntil) <= Date.now()
  ) {
    return { ok: false, conflict: true };
  }
  return { ok: true };
}

export async function failWeeklyJob(input: WeeklyFailInput): Promise<{ ok: boolean; status?: string }> {
  const client = pgClient();
  return client.begin(async (tx) => {
    const [job] = await tx`
      SELECT job_key, status, attempt_count, attempt_limit, deadline, run_token, lease_until
      FROM weekly_jobs
      WHERE job_key = ${input.key}
      FOR UPDATE
    `;
    if (!job || job.status !== "running" || String(job.run_token) !== input.runToken) {
      return { ok: false };
    }
    const leaseMs = job.lease_until ? new Date(job.lease_until as string | Date).getTime() : 0;
    if (leaseMs <= Date.now()) return { ok: false };

    const attemptCount = Number(job.attempt_count);
    const attemptLimit = Number(job.attempt_limit);
    const deadlineMs = job.deadline ? new Date(job.deadline as string | Date).getTime() : null;

    let nextStatus = input.terminal ?? (attemptCount >= attemptLimit ? "failed" : "retry_wait");
    if (nextStatus === "retry_wait" && attemptCount >= attemptLimit) {
      nextStatus = "failed";
    }
    const backoffSeconds = Math.max(input.retryAfterSeconds ?? 0, attemptCount <= 1 ? 120 : 600);
    let nextAttemptMs = Date.now() + backoffSeconds * 1000;
    if (nextStatus === "retry_wait" && deadlineMs !== null && nextAttemptMs >= deadlineMs) {
      nextStatus = "missed";
    }

    await tx`
      UPDATE weekly_jobs
      SET status = ${nextStatus},
          run_token = NULL,
          lease_until = NULL,
          last_error_code = ${input.errorCode},
          next_attempt_at = ${new Date(nextAttemptMs).toISOString()}::timestamptz,
          metrics = COALESCE(metrics, '{}'::jsonb) || ${JSON.stringify(input.metrics ?? {})}::jsonb,
          updated_at = now()
      WHERE job_key = ${input.key}
    `;
    return { ok: true, status: nextStatus };
  });
}

export async function recordBoardRunResult(
  input: WeeklyBoardResultInput,
): Promise<{ ok: boolean; conflict?: boolean; runId?: string; status?: string }> {
  return db().transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(weeklyJobs)
      .where(eq(weeklyJobs.jobKey, input.key))
      .for("update");
    if (!job) return { ok: false };
    if (job.status === "succeeded" && job.payload?.bodyHash === input.bodyHash) {
      return { ok: true, runId: String(job.payload?.runId ?? ""), status: "succeeded" };
    }
    if (job.status !== "running" || job.runToken !== input.runToken || !job.leaseUntil || Date.parse(job.leaseUntil) <= Date.now()) {
      return { ok: false, conflict: true };
    }
    if (job.deadline && Date.parse(job.deadline) <= Date.now()) {
      return { ok: false, conflict: true };
    }

    const [attemptRow] = await tx
      .select({ nextAttempt: sql<number>`coalesce(max(${githubBoardRuns.attempt}), 0)::int + 1` })
      .from(githubBoardRuns)
      .where(eq(githubBoardRuns.boardDay, input.boardDay));
    const nextAttempt = attemptRow?.nextAttempt ?? 1;

    const [existingValid] = await tx
      .select({ id: githubBoardRuns.id, bodyHash: githubBoardRuns.bodyHash })
      .from(githubBoardRuns)
      .where(and(eq(githubBoardRuns.boardDay, input.boardDay), inArray(githubBoardRuns.status, ["valid", "valid_empty"])))
      .limit(1);

    let runId = existingValid?.id !== undefined ? String(existingValid.id) : undefined;
    if (!existingValid) {
      const [inserted] = await tx
        .insert(githubBoardRuns)
        .values({
          boardDay: input.boardDay,
          attempt: nextAttempt,
          fetchedAt: input.fetchedAt,
          status: input.status,
          sourceUrl: input.sourceUrl,
          bodyHash: input.bodyHash,
        })
        .returning({ id: githubBoardRuns.id });
      runId = String(inserted!.id);

      if (input.items.length > 0) {
        await tx.insert(githubBoardEntries).values(
          input.items.map((item) => ({
            runId: runId!,
            sourcePosition: item.sourcePosition,
            observedName: item.observedName,
            verifyStatus: "pending",
          })),
        );
        const deadline = `${addIsoDays(input.boardDay, 1)}T00:00:00+08:00`;
        await tx
          .insert(weeklyJobs)
          .values(
            input.items.map((item) => ({
              jobKey: `resolve/${runId}/${item.sourcePosition}`,
              kind: "resolve",
              status: "queued",
              dueAt: sql`now()`,
              deadline,
              nextAttemptAt: sql`now()`,
              attemptLimit: 3,
              payload: {
                runId,
                sourcePosition: item.sourcePosition,
                observedName: item.observedName,
                boardDay: input.boardDay,
              },
            })),
          )
          .onConflictDoNothing({ target: weeklyJobs.jobKey });
      }
    } else if (existingValid.bodyHash !== input.bodyHash) {
      return { ok: false, conflict: true };
    }

    await tx
      .update(weeklyJobs)
      .set({
        status: "succeeded",
        runToken: null,
        leaseUntil: null,
        payload: { ...job.payload, runId, bodyHash: input.bodyHash },
        updatedAt: sql`now()`,
      })
      .where(eq(weeklyJobs.jobKey, input.key));

    return { ok: true, runId, status: "succeeded" };
  });
}

export async function recordResolveResult(
  input: WeeklyResolveResultInput,
): Promise<{ ok: boolean; conflict?: boolean; blocked?: boolean; boundSoftwareId?: number | null }> {
  return db().transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(weeklyJobs)
      .where(eq(weeklyJobs.jobKey, input.key))
      .for("update");
    if (!job) return { ok: false };
    if (job.status === "succeeded") return { ok: true, blocked: Boolean(job.payload?.blocked) };
    if (job.status !== "running" || job.runToken !== input.runToken || !job.leaseUntil || Date.parse(job.leaseUntil) <= Date.now()) {
      return { ok: false, conflict: true };
    }
    if (job.deadline && Date.parse(job.deadline) <= Date.now()) {
      return { ok: false, conflict: true };
    }

    const firstSampleDay = addIsoDays(input.boardDay, 1);
    const nextWatchThrough = computeWatchThrough(firstSampleDay);
    const normalizedPath = input.fullName.toLowerCase();

    const [pathBan] = await tx
      .select()
      .from(githubPathBans)
      .where(eq(githubPathBans.normalizedPath, normalizedPath))
      .limit(1);

    const [existingRepo] = await tx
      .select()
      .from(githubRepositories)
      .where(eq(githubRepositories.repoId, input.repoId))
      .for("update");

    const blocked = Boolean(pathBan || existingRepo?.autoBlockedAt || !input.publicVisible || input.archived);
    const watchThrough =
      existingRepo?.watchThrough && existingRepo.watchThrough > nextWatchThrough
        ? existingRepo.watchThrough
        : nextWatchThrough;

    await tx
      .insert(githubRepositories)
      .values({
        repoId: input.repoId,
        fullName: input.fullName,
        verifiedAt: input.verifiedAt,
        watchThrough: blocked ? null : watchThrough,
        autoBlockedAt: pathBan ? pathBan.bannedAt : null,
        autoBlockReason: pathBan ? pathBan.reason : "",
      })
      .onConflictDoUpdate({
        target: githubRepositories.repoId,
        set: {
          fullName: input.fullName,
          verifiedAt: input.verifiedAt,
          watchThrough:
            !input.publicVisible || input.archived
              ? null
              : blocked
                ? existingRepo?.watchThrough ?? null
                : watchThrough,
          ...(pathBan && !existingRepo?.autoBlockedAt
            ? { autoBlockedAt: pathBan.bannedAt, autoBlockReason: pathBan.reason }
            : {}),
          updatedAt: sql`now()`,
        },
      });

    if (pathBan) {
      await tx.delete(githubPathBans).where(eq(githubPathBans.normalizedPath, normalizedPath));
    }

    await tx
      .update(githubBoardEntries)
      .set({
        repoId: input.repoId,
        verifyStatus: blocked ? "blocked" : "verified",
        verifiedAt: input.verifiedAt,
      })
      .where(
        and(
          eq(githubBoardEntries.runId, input.runId),
          eq(githubBoardEntries.sourcePosition, input.sourcePosition),
        ),
      );

    // Try binding to an existing software row uniquely by repo ID or normalized GitHub URL.
    let boundSoftwareId: number | null = null;
    let pathCollision = false;
    const [byRepoId] = await tx
      .select({ id: software.id })
      .from(software)
      .where(eq(software.githubRepoId, input.repoId))
      .limit(1);
    if (byRepoId) {
      boundSoftwareId = byRepoId.id;
    } else if (!blocked) {
      const targetUrl = `https://github.com/${normalizedPath}`;
      const matches = await tx
        .select({ id: software.id, githubRepoId: software.githubRepoId })
        .from(software)
        .where(sql`lower(rtrim(${software.repositoryUrl}, '/')) = ${targetUrl}`);
      if (matches.length === 1 && !matches[0]!.githubRepoId) {
        await tx
          .update(software)
          .set({ githubRepoId: input.repoId })
          .where(and(eq(software.id, matches[0]!.id), isNull(software.githubRepoId)));
        boundSoftwareId = matches[0]!.id;
      } else if (matches.length > 0) {
        pathCollision = true;
      }
    }

    // Queue a deduplicated utility review job for new repos or bound repos lacking a current approved review.
    if (!blocked && !pathCollision) {
      let needsReview = boundSoftwareId === null;
      if (!needsReview && boundSoftwareId !== null) {
        const [approvedRow] = await tx.execute(sql`
          SELECT 1 AS ok
          FROM github_repositories g
          JOIN software_reviews v ON v.id = g.current_review_id
            AND v.repo_id = g.repo_id
            AND v.decision = 'approved'
          WHERE g.repo_id = ${input.repoId}::bigint
          LIMIT 1
        `) as Array<Record<string, unknown>>;
        needsReview = !approvedRow;
      }
      if (needsReview) {
        await tx
          .insert(weeklyJobs)
          .values({
            jobKey: `review/${input.repoId}/${REVIEW_POLICY_VERSION}/${input.boardDay}`,
            kind: "review",
            status: "queued",
            dueAt: sql`now()`,
            deadline: null,
            nextAttemptAt: sql`now()`,
            attemptLimit: 3,
            payload: {
              repoId: input.repoId,
              fullName: input.fullName,
              source: "trending",
              boardDay: input.boardDay,
              boundSoftwareId,
              policyVersion: REVIEW_POLICY_VERSION,
            },
          })
          .onConflictDoNothing({ target: weeklyJobs.jobKey });
      }
    }

    await tx
      .update(weeklyJobs)
      .set({
        status: "succeeded",
        runToken: null,
        leaseUntil: null,
        payload: { ...job.payload, repoId: input.repoId, blocked, boundSoftwareId },
        updatedAt: sql`now()`,
      })
      .where(eq(weeklyJobs.jobKey, input.key));

    return { ok: true, blocked, boundSoftwareId };
  });
}

export async function recordStarSampleResult(
  input: WeeklyStarsResultInput,
): Promise<{ ok: boolean; conflict?: boolean; inserted?: boolean }> {
  return db().transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(weeklyJobs)
      .where(eq(weeklyJobs.jobKey, input.key))
      .for("update");
    if (!job) return { ok: false };
    if (job.kind !== "stars") return { ok: false, conflict: true };
    if (job.status === "succeeded") return { ok: true, inserted: false };
    if (job.status !== "running" || job.runToken !== input.runToken || !job.leaseUntil || Date.parse(job.leaseUntil) <= Date.now()) {
      return { ok: false, conflict: true };
    }
    if (job.deadline && Date.parse(job.deadline) <= Date.now()) {
      return { ok: false, conflict: true };
    }
    const expectedRepoId = String(job.payload?.repoId ?? "");
    const expectedSampleDay = String(job.payload?.sampleDay ?? "");
    if (!expectedRepoId || expectedRepoId !== input.repoId || !expectedSampleDay || expectedSampleDay !== input.sampleDay) {
      return { ok: false, conflict: true };
    }
    // Validate observation timestamp is within [sampleDay 00:00+08:00, sampleDay 00:30+08:00) with no future skew beyond 2 min.
    const sampledMs = Date.parse(input.sampledAt);
    const windowStartMs = Date.parse(`${expectedSampleDay}T00:00:00+08:00`);
    const windowEndMs = Date.parse(`${expectedSampleDay}T00:30:00+08:00`);
    if (
      !Number.isFinite(sampledMs) ||
      !Number.isFinite(windowStartMs) ||
      sampledMs < windowStartMs ||
      sampledMs >= windowEndMs ||
      sampledMs > Date.now() + 120_000
    ) {
      return { ok: false, conflict: true };
    }

    const [repo] = await tx
      .select({ repoId: githubRepositories.repoId, autoBlockedAt: githubRepositories.autoBlockedAt })
      .from(githubRepositories)
      .where(eq(githubRepositories.repoId, input.repoId))
      .limit(1);
    if (!repo || repo.autoBlockedAt) {
      return { ok: false, conflict: true };
    }

    // First valid observation for (repo_id, sample_day) always wins.
    const inserted = await tx
      .insert(githubStarDaily)
      .values({
        repoId: input.repoId,
        sampleDay: input.sampleDay,
        stars: String(input.stars),
        sampledAt: input.sampledAt,
      })
      .onConflictDoNothing()
      .returning({ repoId: githubStarDaily.repoId });

    await tx
      .update(weeklyJobs)
      .set({
        status: "succeeded",
        runToken: null,
        leaseUntil: null,
        updatedAt: sql`now()`,
      })
      .where(eq(weeklyJobs.jobKey, input.key));

    return { ok: true, inserted: inserted.length > 0 };
  });
}

export async function saveSoftwareReviewDecisionWithTx(
  tx: DbExecutor,
  input: {
    repoId: string;
    fullName: string;
    policyVersion: string;
    evidenceHash: string;
    decision: "approved" | "needs_review" | "rejected";
    reasonCodes: string[];
    facts: Record<string, unknown>;
    reviewerKind: "auto" | "human";
  },
): Promise<string> {
  await tx
    .insert(githubRepositories)
    .values({
      repoId: input.repoId,
      fullName: input.fullName,
      verifiedAt: sql`now()`,
    })
    .onConflictDoNothing({ target: githubRepositories.repoId });

  const [inserted] = await tx
    .insert(softwareReviews)
    .values({
      repoId: input.repoId,
      policyVersion: input.policyVersion,
      evidenceHash: input.evidenceHash.toLowerCase(),
      decision: input.decision,
      reasonCodes: input.reasonCodes,
      facts: input.facts,
      reviewerKind: input.reviewerKind,
    })
    .onConflictDoUpdate({
      target: [softwareReviews.repoId, softwareReviews.policyVersion, softwareReviews.evidenceHash],
      set: {
        decision: input.decision,
        reasonCodes: input.reasonCodes,
        facts: input.facts,
        reviewerKind: input.reviewerKind,
        reviewedAt: sql`now()`,
      },
    })
    .returning({ id: softwareReviews.id });

  await tx
    .update(githubRepositories)
    .set({ currentReviewId: String(inserted!.id), updatedAt: sql`now()` })
    .where(eq(githubRepositories.repoId, input.repoId));

  return String(inserted!.id);
}

export async function saveSoftwareReviewDecision(input: {
  repoId: string;
  fullName: string;
  policyVersion: string;
  evidenceHash: string;
  decision: "approved" | "needs_review" | "rejected";
  reasonCodes: string[];
  facts: Record<string, unknown>;
  reviewerKind: "auto" | "human";
}): Promise<string> {
  return db().transaction((tx) => saveSoftwareReviewDecisionWithTx(tx, input));
}

export async function completeReviewJob(input: {
  key: string;
  runToken: string;
  repoId: string;
  fullName: string;
  policyVersion: string;
  evidenceHash: string;
  decision: "approved" | "needs_review" | "rejected";
  reasonCodes: string[];
  facts: Record<string, unknown>;
  reviewerKind: "auto" | "human";
}): Promise<{ ok: boolean; conflict?: boolean; reviewId?: string }> {
  return db().transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(weeklyJobs)
      .where(eq(weeklyJobs.jobKey, input.key))
      .for("update");
    if (!job) return { ok: false };
    if (job.kind !== "review") return { ok: false, conflict: true };
    if (job.status === "succeeded") return { ok: true, reviewId: String(job.payload?.reviewId ?? "") };
    if (job.status !== "running" || job.runToken !== input.runToken || !job.leaseUntil || Date.parse(job.leaseUntil) <= Date.now()) {
      return { ok: false, conflict: true };
    }
    if (String(job.payload?.repoId ?? "") !== input.repoId) {
      return { ok: false, conflict: true };
    }
    if (job.payload?.source === "submission") {
      const [eligible] = await tx.execute(sql`
        SELECT 1 FROM github_repositories g WHERE g.repo_id = ${input.repoId}::bigint
          AND g.current_review_id IS NULL AND g.auto_blocked_at IS NULL
          AND lower(g.full_name) = lower(${input.fullName})
          AND NOT EXISTS (SELECT 1 FROM github_path_bans WHERE normalized_path = lower(g.full_name))
        FOR UPDATE OF g
      `);
      if (!eligible) {
        await tx.update(weeklyJobs).set({ status: "no_material", runToken: null, leaseUntil: null,
          lastErrorCode: "submission_changed", updatedAt: sql`now()` }).where(eq(weeklyJobs.jobKey, input.key));
        return { ok: true };
      }
    }
    if (job.payload?.source === "catalog") {
      // A queued review must not supersede a later decision or a changed binding.
      const [eligible] = await tx.execute(sql`
        SELECT 1 FROM github_repositories g JOIN software s ON s.github_repo_id = g.repo_id
        WHERE g.repo_id = ${input.repoId}::bigint AND s.id = ${job.payload.boundSoftwareId}::int
          AND s.published AND g.current_review_id IS NULL AND g.auto_blocked_at IS NULL
          AND lower(g.full_name) = lower(${input.fullName})
          AND lower(s."repositoryUrl") = lower('https://github.com/' || g.full_name)
          AND NOT EXISTS (SELECT 1 FROM github_path_bans b WHERE b.normalized_path = lower(g.full_name))
        FOR UPDATE OF g
      `) as Array<Record<string, unknown>>;
      if (!eligible) {
        await tx.update(weeklyJobs).set({ status: "no_material", runToken: null, leaseUntil: null,
          lastErrorCode: "catalog_changed", updatedAt: sql`now()` }).where(eq(weeklyJobs.jobKey, input.key));
        return { ok: true };
      }
    }
    const reviewId = await saveSoftwareReviewDecisionWithTx(tx, input);
    await tx
      .update(weeklyJobs)
      .set({
        status: "succeeded",
        runToken: null,
        leaseUntil: null,
        payload: { ...job.payload, reviewId, decision: input.decision },
        updatedAt: sql`now()`,
      })
      .where(eq(weeklyJobs.jobKey, input.key));
    return { ok: true, reviewId };
  });
}

export async function banGithubRepoBeforeChangeWithTx(
  tx: DbExecutor,
  softwareId: number,
  reason: string,
): Promise<void> {
  const [row] = await tx
    .select({ githubRepoId: software.githubRepoId, repositoryUrl: software.repositoryUrl })
    .from(software)
    .where(eq(software.id, softwareId))
    .for("update");
  if (!row) return;
  if (row.githubRepoId) {
    await tx
      .update(githubRepositories)
      .set({ autoBlockedAt: sql`now()`, autoBlockReason: reason.slice(0, 200), updatedAt: sql`now()` })
      .where(eq(githubRepositories.repoId, row.githubRepoId));
  } else {
    const normalized = normalizeRepoPathKey(row.repositoryUrl);
    if (normalized) {
      await tx
        .insert(githubPathBans)
        .values({ normalizedPath: normalized, reason: reason.slice(0, 200) })
        .onConflictDoUpdate({
          target: githubPathBans.normalizedPath,
          set: { reason: reason.slice(0, 200), bannedAt: sql`now()` },
        });
    }
  }
}

export async function banGithubRepoBeforeChange(softwareId: number, reason: string): Promise<void> {
  await db().transaction((tx) => banGithubRepoBeforeChangeWithTx(tx, softwareId, reason));
}

export interface ApprovedUncatalogedRepo {
  repoId: string;
  fullName: string;
  reviewId: string;
  policyVersion: string;
  evidenceHash: string;
  reasonCodes: string[];
  facts: Record<string, unknown>;
  reviewerKind: "auto" | "human";
}

export async function queryApprovedUncatalogedRepos(limit = 4): Promise<ApprovedUncatalogedRepo[]> {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
  const client = pgClient();
  const rows = await client`
    SELECT
      g.repo_id::text AS repo_id,
      g.full_name,
      v.id::text AS review_id,
      v.policy_version,
      v.evidence_hash,
      v.reason_codes,
      v.facts,
      v.reviewer_kind
    FROM github_repositories g
    JOIN software_reviews v ON v.id = g.current_review_id
      AND v.repo_id = g.repo_id
      AND v.decision = 'approved'
    WHERE g.auto_blocked_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM software s WHERE s.github_repo_id = g.repo_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM github_path_bans b WHERE b.normalized_path = lower(g.full_name)
      )
    ORDER BY v.reviewed_at DESC, g.repo_id DESC
    LIMIT ${safeLimit}
  `;
  return rows.map((r) => ({
    repoId: String(r.repo_id),
    fullName: String(r.full_name),
    reviewId: String(r.review_id),
    policyVersion: String(r.policy_version),
    evidenceHash: String(r.evidence_hash),
    reasonCodes: Array.isArray(r.reason_codes) ? (r.reason_codes as string[]) : [],
    facts: (r.facts && typeof r.facts === "object" ? r.facts : {}) as Record<string, unknown>,
    reviewerKind: r.reviewer_kind === "human" ? "human" : "auto",
  }));
}

export interface WeeklyMaterialsPayload {
  weekStart: string;
  weekEnd: string;
  snapshotAt: string;
  coveredDays: string[];
  missingDays: string[];
  sourceRunIds: string[];
  boardItems: Array<{
    softwareId: number;
    repoId: string;
    reviewId: string;
    visibilityRevision: number;
    slug: string;
    name: string;
    repositoryUrl: string;
    platform: string;
    pushedAt: string | null;
    daysOnBoard: number;
    firstDay: string;
    lastDay: string;
    firstPos: number;
    boardDays: string[];
    startStars: number | null;
    startSampledAt: string | null;
    endStars: number | null;
    endSampledAt: string | null;
    delta7d: number | null;
    firstPublishedAt: string | null;
    summaries: Record<SupportedLocale, string>;
  }>;
  newItems: Array<{
    softwareId: number;
    repoId: string;
    reviewId: string;
    visibilityRevision: number;
    slug: string;
    name: string;
    repositoryUrl: string;
    platform: string;
    pushedAt: string | null;
    firstPublishedAt: string;
    summaries: Record<SupportedLocale, string>;
  }>;
}

export async function getWeeklyIssueMaterials(weekStart: string): Promise<WeeklyMaterialsPayload> {
  const client = pgClient();
  const weekEnd = addIsoDays(weekStart, 7);
  const { startIso, endIso } = shanghaiWeekWindowBounds(weekStart);
  const snapshotAt = new Date().toISOString();

  const runs = await client`
    SELECT id::text, board_day::text, status
    FROM github_board_runs
    WHERE board_day >= ${weekStart}::date
      AND board_day < ${weekEnd}::date
      AND status IN ('valid', 'valid_empty')
    ORDER BY board_day
  `;

  const coveredSet = new Set(runs.map((r) => String(r.board_day)));
  const coveredDays: string[] = [];
  const missingDays: string[] = [];
  for (let i = 0; i < 7; i++) {
    const day = addIsoDays(weekStart, i);
    if (coveredSet.has(day)) coveredDays.push(day);
    else missingDays.push(day);
  }

  // Reference aggregation query from docs/development/github-weekly.md
  const boardRows = await client`
    WITH daily AS (
      SELECT r.board_day, e.repo_id, min(e.source_position) AS pos
      FROM github_board_runs r
      JOIN github_board_entries e ON e.run_id = r.id
      WHERE r.status = 'valid'
        AND e.repo_id IS NOT NULL
        AND r.board_day >= ${weekStart}::date
        AND r.board_day < ${weekEnd}::date
      GROUP BY r.board_day, e.repo_id
    ), weekly AS (
      SELECT
        repo_id,
        count(*)::int AS days_on_board,
        min(board_day) AS first_day,
        max(board_day) AS last_day,
        (array_agg(pos ORDER BY board_day))[1]::int AS first_pos,
        array_agg(board_day::text ORDER BY board_day) AS board_days
      FROM daily
      GROUP BY repo_id
    )
    SELECT
      s.id AS software_id,
      w.repo_id::text AS repo_id,
      v.id::text AS review_id,
      s.visibility_revision,
      s.slug,
      COALESCE(NULLIF(trim(s.display_name), ''), s.name) AS name,
      s."repositoryUrl" AS repository_url,
      s.platform,
      s."pushedAt" AS pushed_at,
      s.summary,
      s.description,
      s.category,
      s.translations,
      s.first_published_at,
      w.days_on_board,
      w.first_day::text AS first_day,
      w.last_day::text AS last_day,
      w.first_pos,
      w.board_days,
      a.stars::bigint AS start_stars,
      a.sampled_at AS start_sampled_at,
      b.stars::bigint AS end_stars,
      b.sampled_at AS end_sampled_at,
      CASE WHEN a.stars IS NOT NULL AND b.stars IS NOT NULL THEN (b.stars - a.stars)::bigint ELSE NULL END AS delta_7d
    FROM weekly w
    JOIN github_repositories g ON g.repo_id = w.repo_id AND g.auto_blocked_at IS NULL
    JOIN software_reviews v ON v.id = g.current_review_id
      AND v.repo_id = w.repo_id AND v.decision = 'approved'
    JOIN software s ON s.github_repo_id = w.repo_id AND s.published IS TRUE
    LEFT JOIN github_star_daily a ON a.repo_id = w.repo_id AND a.sample_day = ${weekStart}::date
    LEFT JOIN github_star_daily b ON b.repo_id = w.repo_id AND b.sample_day = ${weekEnd}::date
    ORDER BY w.days_on_board DESC, w.first_day, w.first_pos, w.repo_id
  `;

  const newRows = await client`
    SELECT
      s.id AS software_id,
      g.repo_id::text AS repo_id,
      v.id::text AS review_id,
      s.visibility_revision,
      s.slug,
      COALESCE(NULLIF(trim(s.display_name), ''), s.name) AS name,
      s."repositoryUrl" AS repository_url,
      s.platform,
      s."pushedAt" AS pushed_at,
      s.summary,
      s.description,
      s.category,
      s.translations,
      s.first_published_at
    FROM software s
    JOIN github_repositories g ON g.repo_id = s.github_repo_id AND g.auto_blocked_at IS NULL
    JOIN software_reviews v ON v.id = g.current_review_id
      AND v.repo_id = g.repo_id AND v.decision = 'approved'
    WHERE s.published IS TRUE
      AND s.publication_known IS TRUE
      AND s.first_published_at >= ${startIso}::timestamptz
      AND s.first_published_at < ${endIso}::timestamptz
    ORDER BY s.first_published_at DESC, s.id ASC
  `;

  const buildSummaries = (row: Record<string, unknown>): Record<SupportedLocale, string> => {
    const out = {} as Record<SupportedLocale, string>;
    for (const loc of SUPPORTED_LOCALES) {
      out[loc] = resolveLocalizedSummary(
        {
          summary: String(row.summary ?? ""),
          description: String(row.description ?? ""),
          category: String(row.category ?? ""),
          platform: String(row.platform ?? ""),
          translations: (row.translations ?? {}) as Record<string, { summary?: string }>,
        },
        loc,
      ).slice(0, 400);
    }
    return out;
  };

  return {
    weekStart,
    weekEnd,
    snapshotAt,
    coveredDays,
    missingDays,
    sourceRunIds: runs.map((r) => String(r.id)),
    boardItems: boardRows.map((r) => ({
      softwareId: Number(r.software_id),
      repoId: String(r.repo_id),
      reviewId: String(r.review_id),
      visibilityRevision: Number(r.visibility_revision),
      slug: String(r.slug),
      name: String(r.name),
      repositoryUrl: String(r.repository_url),
      platform: String(r.platform ?? ""),
      pushedAt: r.pushed_at ? new Date(r.pushed_at as string | Date).toISOString() : null,
      daysOnBoard: Number(r.days_on_board),
      firstDay: String(r.first_day),
      lastDay: String(r.last_day),
      firstPos: Number(r.first_pos),
      boardDays: (r.board_days ?? []) as string[],
      startStars: r.start_stars === null || r.start_stars === undefined ? null : Number(r.start_stars),
      startSampledAt: r.start_sampled_at ? new Date(r.start_sampled_at as string | Date).toISOString() : null,
      endStars: r.end_stars === null || r.end_stars === undefined ? null : Number(r.end_stars),
      endSampledAt: r.end_sampled_at ? new Date(r.end_sampled_at as string | Date).toISOString() : null,
      delta7d: r.delta_7d === null || r.delta_7d === undefined ? null : Number(r.delta_7d),
      firstPublishedAt: r.first_published_at ? new Date(r.first_published_at as string | Date).toISOString() : null,
      summaries: buildSummaries(r),
    })),
    newItems: newRows.map((r) => ({
      softwareId: Number(r.software_id),
      repoId: String(r.repo_id),
      reviewId: String(r.review_id),
      visibilityRevision: Number(r.visibility_revision),
      slug: String(r.slug),
      name: String(r.name),
      repositoryUrl: String(r.repository_url),
      platform: String(r.platform ?? ""),
      pushedAt: r.pushed_at ? new Date(r.pushed_at as string | Date).toISOString() : null,
      firstPublishedAt: new Date(r.first_published_at as string | Date).toISOString(),
      summaries: buildSummaries(r),
    })),
  };
}

export async function freezeWeeklyIssue(
  input: WeeklyFreezeInput,
): Promise<{ ok: boolean; conflict?: boolean; status?: string; batchCount?: number }> {
  return db().transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(weeklyJobs)
      .where(eq(weeklyJobs.jobKey, input.key))
      .for("update");
    if (!job) return { ok: false };
    const jobWeekStart = (job.payload as { weekStart?: string } | null)?.weekStart;
    if (job.kind !== "issue" || (jobWeekStart && jobWeekStart !== input.weekStart)) {
      return { ok: false, conflict: true };
    }
    const normalizedHash = input.inputHash.toLowerCase();

    const [existingIssue] = await tx
      .select()
      .from(weeklyIssues)
      .where(eq(weeklyIssues.weekStart, input.weekStart))
      .for("update");

    if (existingIssue) {
      if (existingIssue.inputHash !== normalizedHash) {
        return { ok: false, conflict: true };
      }
      if (job.status === "running" && job.runToken === input.runToken) {
        await tx
          .update(weeklyJobs)
          .set({ status: existingIssue.status === "empty" ? "no_material" : "succeeded", runToken: null, leaseUntil: null, updatedAt: sql`now()` })
          .where(eq(weeklyJobs.jobKey, input.key));
      }
      const existingUnionCount = new Set([...existingIssue.boardSoftwareIds, ...existingIssue.newSoftwareIds]).size;
      const batchCount = existingIssue.status === "empty" ? 0 : Math.ceil(existingUnionCount / WEEKLY_BATCH_SIZE);
      return { ok: true, status: existingIssue.status, batchCount };
    }

    if (job.status !== "running" || job.runToken !== input.runToken || !job.leaseUntil || Date.parse(job.leaseUntil) <= Date.now()) {
      return { ok: false, conflict: true };
    }

    const isEmpty = input.items.length === 0;
    await tx.insert(weeklyIssues).values({
      weekStart: input.weekStart,
      weekEnd: input.weekEnd,
      inputHash: input.inputHash.toLowerCase(),
      snapshotAt: input.snapshotAt,
      promptVersion: input.promptVersion,
      templateVersion: input.templateVersion,
      coveredDays: input.coveredDays,
      missingDays: input.missingDays,
      sourceRunIds: input.sourceRunIds,
      boardSoftwareIds: input.boardSoftwareIds,
      newSoftwareIds: input.newSoftwareIds,
      growthSoftwareIds: input.growthSoftwareIds,
      status: isEmpty ? "empty" : "frozen",
      emptyReason: isEmpty ? (input.emptyReason || "no_eligible_software") : "",
    });

    if (input.items.length > 0) {
      await tx.insert(weeklyIssueItems).values(
        input.items.map((item) => ({
          weekStart: input.weekStart,
          softwareId: item.softwareId,
          repoId: item.repoId,
          reviewId: item.reviewId,
          visibilityRevision: item.visibilityRevision,
          slug: item.slug,
          name: item.name,
          repositoryUrl: item.repositoryUrl,
          platform: item.platform,
          pushedAt: item.pushedAt,
          daysOnBoard: item.daysOnBoard,
          firstDay: item.firstDay,
          lastDay: item.lastDay,
          firstPos: item.firstPos,
          boardDays: item.boardDays,
          startStars: item.startStars === null ? null : String(item.startStars),
          startSampledAt: item.startSampledAt,
          endStars: item.endStars === null ? null : String(item.endStars),
          endSampledAt: item.endSampledAt,
          delta7d: item.delta7d === null ? null : String(item.delta7d),
          firstPublishedAt: item.firstPublishedAt,
          summaries: item.summaries,
        })),
      );
    }

    const orderedIds = Array.from(new Set([...input.boardSoftwareIds, ...input.newSoftwareIds]));
    const totalBatches = isEmpty ? 0 : Math.ceil(orderedIds.length / WEEKLY_BATCH_SIZE);
    if (!isEmpty) {
      const writeJobs = SUPPORTED_LOCALES.flatMap((locale) =>
        Array.from({ length: totalBatches }, (_, batch) => ({
          jobKey: `write/${input.weekStart}/${input.inputHash.toLowerCase()}/${locale}/${batch}`,
          kind: "write",
          status: "queued",
          dueAt: sql`now()`,
          deadline: null,
          nextAttemptAt: sql`now()`,
          attemptLimit: 3,
          payload: {
            weekStart: input.weekStart,
            inputHash: input.inputHash.toLowerCase(),
            locale,
            batch,
            totalBatches,
            softwareIds: orderedIds.slice(batch * WEEKLY_BATCH_SIZE, (batch + 1) * WEEKLY_BATCH_SIZE),
          },
        })),
      );
      await tx.insert(weeklyJobs).values(writeJobs).onConflictDoNothing({ target: weeklyJobs.jobKey });
    }

    await tx
      .update(weeklyJobs)
      .set({
        status: isEmpty ? "no_material" : "succeeded",
        runToken: null,
        leaseUntil: null,
        updatedAt: sql`now()`,
      })
      .where(eq(weeklyJobs.jobKey, input.key));

    return { ok: true, status: isEmpty ? "empty" : "frozen", batchCount: totalBatches };
  });
}

export async function saveWeeklyDraftCheckpoint(
  input: WeeklyCheckpointInput,
): Promise<{ ok: boolean; conflict?: boolean; publishEnqueued?: boolean }> {
  return db().transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(weeklyJobs)
      .where(eq(weeklyJobs.jobKey, input.key))
      .for("update");
    if (!job) return { ok: false };
    const jp = (job.payload ?? {}) as {
      weekStart?: string;
      inputHash?: string;
      locale?: string;
      batch?: number;
      totalBatches?: number;
    };
    const normalizedHash = input.inputHash.toLowerCase();
    if (
      job.kind !== "write" ||
      (jp.weekStart && jp.weekStart !== input.weekStart) ||
      (jp.inputHash && jp.inputHash.toLowerCase() !== normalizedHash) ||
      (jp.locale && jp.locale !== input.locale) ||
      (typeof jp.batch === "number" && jp.batch !== input.batch) ||
      (typeof jp.totalBatches === "number" && jp.totalBatches !== input.totalBatches)
    ) {
      return { ok: false, conflict: true };
    }
    if (job.status === "succeeded") return { ok: true, publishEnqueued: false };
    if (job.status !== "running" || job.runToken !== input.runToken || !job.leaseUntil || Date.parse(job.leaseUntil) <= Date.now()) {
      return { ok: false, conflict: true };
    }

    const [issue] = await tx
      .select()
      .from(weeklyIssues)
      .where(eq(weeklyIssues.weekStart, input.weekStart))
      .for("update");
    if (!issue || issue.inputHash !== input.inputHash.toLowerCase()) {
      return { ok: false, conflict: true };
    }

    await tx
      .insert(weeklyDrafts)
      .values({
        weekStart: input.weekStart,
        inputHash: input.inputHash.toLowerCase(),
        locale: input.locale,
        batch: input.batch,
        intro: input.intro,
        cards: input.cards,
        model: input.model,
        skippedEmpty: input.skippedEmpty,
      })
      .onConflictDoNothing();

    await tx
      .update(weeklyJobs)
      .set({
        status: "succeeded",
        runToken: null,
        leaseUntil: null,
        metrics: { ...job.metrics, ...(input.metrics ?? {}) },
        updatedAt: sql`now()`,
      })
      .where(eq(weeklyJobs.jobKey, input.key));

    const completed = await tx
      .select({ batch: weeklyDrafts.batch })
      .from(weeklyDrafts)
      .where(
        and(
          eq(weeklyDrafts.weekStart, input.weekStart),
          eq(weeklyDrafts.inputHash, input.inputHash.toLowerCase()),
          eq(weeklyDrafts.locale, input.locale),
        ),
      );
    const doneSet = new Set(completed.map((r) => r.batch));
    const allDone = Array.from({ length: input.totalBatches }, (_, i) => i).every((b) => doneSet.has(b));
    let publishEnqueued = false;
    if (allDone) {
      const inserted = await tx
        .insert(weeklyJobs)
        .values({
          jobKey: `publish/${input.weekStart}/${input.inputHash.toLowerCase()}/${input.locale}`,
          kind: "publish",
          status: "queued",
          dueAt: sql`now()`,
          deadline: null,
          nextAttemptAt: sql`now()`,
          attemptLimit: 3,
          payload: {
            weekStart: input.weekStart,
            inputHash: input.inputHash.toLowerCase(),
            locale: input.locale,
          },
        })
        .onConflictDoNothing({ target: weeklyJobs.jobKey })
        .returning({ jobKey: weeklyJobs.jobKey });
      publishEnqueued = inserted.length > 0;
    }

    return { ok: true, publishEnqueued };
  });
}

const GENERIC_WEEKLY_INTRO: Record<SupportedLocale, (weekStart: string, count: number) => string> = {
  zh: (w, n) => `${w} 周刊汇总了 ${n} 款仍公开且通过审核的开源软件。`,
  en: (w, n) => `Weekly digest for ${w} featuring ${n} published, reviewed open-source tools.`,
  ja: (w, n) => `${w} 週報：公開・審査済みのオープンソースソフト ${n} 件をまとめました。`,
  ko: (w, n) => `${w} 주간 요약: 공개·검토를 통과한 오픈소스 소프트웨어 ${n}개를 정리했습니다.`,
  es: (w, n) => `Resumen semanal de ${w} con ${n} herramientas de código abierto publicadas y revisadas.`,
  de: (w, n) => `Wochenübersicht ${w} mit ${n} veröffentlichten und geprüften Open-Source-Programmen.`,
};

type DbExecutor = ReturnType<typeof db> | Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0];

export async function getVisibleSoftwareIdSet(
  items: ReadonlyArray<{ softwareId: number; repoId: string; visibilityRevision: number }>,
  executor: DbExecutor = db(),
): Promise<Map<number, { slug: string; name: string }>> {
  if (!items.length) return new Map();
  const ids = items.map((i) => i.softwareId);
  const idList = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const rows = (await executor.execute(sql`
    SELECT
      s.id,
      s.slug,
      COALESCE(NULLIF(trim(s.display_name), ''), s.name) AS name,
      s.github_repo_id::text AS repo_id,
      s.visibility_revision
    FROM software s
    JOIN github_repositories g ON g.repo_id = s.github_repo_id AND g.auto_blocked_at IS NULL
    JOIN software_reviews v ON v.id = g.current_review_id
      AND v.repo_id = g.repo_id AND v.decision = 'approved'
    WHERE s.id IN (${idList})
      AND s.published IS TRUE
  `)) as Array<Record<string, unknown>>;
  const byId = new Map<number, { repoId: string; revision: number; slug: string; name: string }>();
  for (const r of rows) {
    byId.set(Number(r.id), {
      repoId: String(r.repo_id),
      revision: Number(r.visibility_revision),
      slug: String(r.slug),
      name: String(r.name),
    });
  }
  const visible = new Map<number, { slug: string; name: string }>();
  for (const item of items) {
    const cur = byId.get(item.softwareId);
    if (cur && cur.repoId === item.repoId && cur.revision === item.visibilityRevision) {
      visible.set(item.softwareId, { slug: cur.slug, name: cur.name });
    }
  }
  return visible;
}

export async function publishWeeklyIssueLocale(
  input: WeeklyPublishInput,
): Promise<{ ok: boolean; conflict?: boolean; publishedAt?: string; visibleCount?: number }> {
  return db().transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(weeklyJobs)
      .where(eq(weeklyJobs.jobKey, input.key))
      .for("update");
    if (!job) return { ok: false };
    const jp = (job.payload ?? {}) as { weekStart?: string; inputHash?: string; locale?: string };
    const normalizedHash = input.inputHash.toLowerCase();
    if (
      job.kind !== "publish" ||
      (jp.weekStart && jp.weekStart !== input.weekStart) ||
      (jp.inputHash && jp.inputHash.toLowerCase() !== normalizedHash) ||
      (jp.locale && jp.locale !== input.locale)
    ) {
      return { ok: false, conflict: true };
    }

    const [issue] = await tx
      .select()
      .from(weeklyIssues)
      .where(eq(weeklyIssues.weekStart, input.weekStart))
      .for("update");
    if (!issue || issue.inputHash !== normalizedHash) {
      return { ok: false, conflict: true };
    }

    const [existingLocale] = await tx
      .select()
      .from(weeklyIssueLocales)
      .where(
        and(
          eq(weeklyIssueLocales.weekStart, input.weekStart),
          eq(weeklyIssueLocales.locale, input.locale),
        ),
      )
      .for("update");

    if (existingLocale) {
      if (existingLocale.inputHash !== input.inputHash.toLowerCase()) {
        return { ok: false, conflict: true };
      }
      if (job.status === "running" && job.runToken === input.runToken) {
        await tx
          .update(weeklyJobs)
          .set({ status: "published", runToken: null, leaseUntil: null, updatedAt: sql`now()` })
          .where(eq(weeklyJobs.jobKey, input.key));
      }
      return {
        ok: true,
        publishedAt: existingLocale.publishedAt,
        visibleCount: Object.keys(existingLocale.cards ?? {}).length,
      };
    }

    if (job.status !== "running" || job.runToken !== input.runToken || !job.leaseUntil || Date.parse(job.leaseUntil) <= Date.now()) {
      return { ok: false, conflict: true };
    }

    const snapshotItems = await tx
      .select()
      .from(weeklyIssueItems)
      .where(eq(weeklyIssueItems.weekStart, input.weekStart))
      .orderBy(asc(weeklyIssueItems.softwareId));

    const visibleMap = await getVisibleSoftwareIdSet(snapshotItems, tx);
    const drafts = await tx
      .select()
      .from(weeklyDrafts)
      .where(
        and(
          eq(weeklyDrafts.weekStart, input.weekStart),
          eq(weeklyDrafts.inputHash, input.inputHash.toLowerCase()),
          eq(weeklyDrafts.locale, input.locale),
        ),
      )
      .orderBy(asc(weeklyDrafts.batch));

    const cards: Record<string, { summary: string; evidence: string[] }> = {};
    let draftIntro = "";
    let droppedAny = false;
    for (const draft of drafts) {
      if (draft.batch === 0 && draft.intro.trim()) draftIntro = draft.intro.trim();
      for (const card of draft.cards) {
        const swId = Number(card.ref.slice(1));
        if (!visibleMap.has(swId)) {
          droppedAny = true;
          continue;
        }
        cards[String(swId)] = { summary: card.summary, evidence: card.evidence };
      }
    }

    const visibleCount = visibleMap.size;
    if (visibleCount === 0) {
      await tx
        .update(weeklyJobs)
        .set({ status: "no_material", runToken: null, leaseUntil: null, lastErrorCode: "all_hidden", updatedAt: sql`now()` })
        .where(eq(weeklyJobs.jobKey, input.key));
      return { ok: true, visibleCount: 0 };
    }

    const unionCount = new Set([...issue.boardSoftwareIds, ...issue.newSoftwareIds]).size;
    const expectedBatches = Math.ceil(unionCount / WEEKLY_BATCH_SIZE);
    const presentBatches = new Set(drafts.map((d) => d.batch));
    const hasAllBatches =
      expectedBatches > 0 && Array.from({ length: expectedBatches }, (_, i) => i).every((b) => presentBatches.has(b));
    if (!hasAllBatches || Object.keys(cards).length === 0) {
      return { ok: false, conflict: true };
    }

    const finalIntro =
      droppedAny || !draftIntro ? GENERIC_WEEKLY_INTRO[input.locale](input.weekStart, visibleCount) : draftIntro;

    const [inserted] = await tx
      .insert(weeklyIssueLocales)
      .values({
        weekStart: input.weekStart,
        locale: input.locale,
        inputHash: input.inputHash.toLowerCase(),
        publishedAt: sql`now()`,
        title: input.title,
        intro: finalIntro,
        cards,
      })
      .returning({ publishedAt: weeklyIssueLocales.publishedAt });

    await tx
      .update(weeklyIssues)
      .set({ status: "published" })
      .where(eq(weeklyIssues.weekStart, input.weekStart));

    await tx
      .update(weeklyJobs)
      .set({ status: "published", runToken: null, leaseUntil: null, updatedAt: sql`now()` })
      .where(eq(weeklyJobs.jobKey, input.key));

    return { ok: true, publishedAt: inserted!.publishedAt, visibleCount };
  });
}

export interface TrendingBoardItem {
  position: number;
  slug: string;
  name: string;
  summary: string;
  platform: string;
  license: string;
  version: string;
  stars: number;
  repositoryUrl: string;
  pushedAt: string | null;
}

export interface TrendingBoardResult {
  boardDay: string | null;
  fetchedAt: string | null;
  status: "valid" | "valid_empty" | "unavailable";
  sourceUrl: string;
  items: TrendingBoardItem[];
}

export async function queryTrendingBoard(locale: SupportedLocale): Promise<TrendingBoardResult> {
  const client = pgClient();
  const [latestRun] = await client`
    SELECT id::text, board_day::text, fetched_at, status, source_url
    FROM github_board_runs
    WHERE status IN ('valid', 'valid_empty')
    ORDER BY board_day DESC, attempt DESC
    LIMIT 1
  `;
  if (!latestRun) {
    return {
      boardDay: null,
      fetchedAt: null,
      status: "unavailable",
      sourceUrl: "https://rss.ljhboard.cn/github/trending/daily/any",
      items: [],
    };
  }
  if (latestRun.status === "valid_empty") {
    return {
      boardDay: String(latestRun.board_day),
      fetchedAt: new Date(latestRun.fetched_at as string | Date).toISOString(),
      status: "valid_empty",
      sourceUrl: String(latestRun.source_url),
      items: [],
    };
  }

  const rows = await client`
    SELECT
      e.source_position,
      s.slug,
      COALESCE(NULLIF(trim(s.display_name), ''), s.name) AS name,
      s.summary,
      s.description,
      s.category,
      s.platform,
      s.license,
      s.version,
      s.stars,
      s."repositoryUrl" AS repository_url,
      s."pushedAt" AS pushed_at,
      s.translations
    FROM github_board_entries e
    JOIN github_repositories g ON g.repo_id = e.repo_id AND g.auto_blocked_at IS NULL
    JOIN software_reviews v ON v.id = g.current_review_id
      AND v.repo_id = g.repo_id AND v.decision = 'approved'
    JOIN software s ON s.github_repo_id = e.repo_id AND s.published IS TRUE
    WHERE e.run_id = ${latestRun.id}::bigint
    ORDER BY e.source_position ASC
  `;

  return {
    boardDay: String(latestRun.board_day),
    fetchedAt: new Date(latestRun.fetched_at as string | Date).toISOString(),
    status: "valid",
    sourceUrl: String(latestRun.source_url),
    items: rows.map((r) => ({
      position: Number(r.source_position),
      slug: String(r.slug),
      name: String(r.name),
      summary: resolveLocalizedSummary(
        {
          summary: String(r.summary ?? ""),
          description: String(r.description ?? ""),
          category: String(r.category ?? ""),
          platform: String(r.platform ?? ""),
          translations: (r.translations ?? {}) as Record<string, { summary?: string }>,
        },
        locale,
      ),
      platform: String(r.platform ?? ""),
      license: String(r.license ?? ""),
      version: String(r.version ?? ""),
      stars: Number(r.stars ?? 0),
      repositoryUrl: String(r.repository_url),
      pushedAt: r.pushed_at ? new Date(r.pushed_at as string | Date).toISOString() : null,
    })),
  };
}

export interface WeeklyArchiveEntry {
  weekStart: string;
  weekEnd: string;
  title: string;
  intro: string;
  publishedAt: string;
  coveredCount: number;
  visibleCount: number;
}

/** Read frozen batch inputs strictly from `weekly_issue_items`, checking active lease and current visibility only. */
export async function getWeeklyFrozenBatchMaterials(input: {
  key: string;
  runToken: string;
  weekStart: string;
  inputHash: string;
  locale: SupportedLocale;
  batch: number;
}): Promise<{ ok: boolean; conflict?: boolean; data?: WeeklyMaterialsPayload }> {
  const client = pgClient();
  const [job] = await client`
    SELECT kind, status, run_token, lease_until, payload
    FROM weekly_jobs
    WHERE job_key = ${input.key}
  `;
  if (!job) return { ok: false };
  if (
    job.kind !== "write" ||
    job.status !== "running" ||
    String(job.run_token) !== input.runToken ||
    !job.lease_until ||
    new Date(job.lease_until as string | Date).getTime() <= Date.now()
  ) {
    return { ok: false, conflict: true };
  }
  const jobPayload = (job.payload ?? {}) as {
    weekStart?: string;
    inputHash?: string;
    locale?: string;
    batch?: number;
    softwareIds?: number[];
  };
  const hashLower = input.inputHash.toLowerCase();
  if (
    jobPayload.weekStart !== input.weekStart ||
    String(jobPayload.inputHash ?? "").toLowerCase() !== hashLower ||
    jobPayload.locale !== input.locale ||
    Number(jobPayload.batch) !== input.batch
  ) {
    return { ok: false, conflict: true };
  }

  const [issue] = await client`
    SELECT week_start::text, week_end::text, snapshot_at, input_hash, covered_days::text[] AS covered_days, missing_days::text[] AS missing_days, source_run_ids::text[] AS source_run_ids, board_software_ids, new_software_ids
    FROM weekly_issues
    WHERE week_start = ${input.weekStart}::date
      AND input_hash = ${hashLower}
    LIMIT 1
  `;
  if (!issue) return { ok: false, conflict: true };

  const targetIds = Array.isArray(jobPayload.softwareIds) ? jobPayload.softwareIds : [];
  const snapRows = targetIds.length
    ? await db()
        .select()
        .from(weeklyIssueItems)
        .where(and(eq(weeklyIssueItems.weekStart, input.weekStart), inArray(weeklyIssueItems.softwareId, targetIds)))
    : [];
  const visibleMap = await getVisibleSoftwareIdSet(snapRows);
  const boardSet = new Set((issue.board_software_ids ?? []) as number[]);
  const newSet = new Set((issue.new_software_ids ?? []) as number[]);
  const snapById = new Map(snapRows.map((r) => [r.softwareId, r]));

  const boardItems: WeeklyMaterialsPayload["boardItems"] = [];
  const newItems: WeeklyMaterialsPayload["newItems"] = [];
  for (const id of targetIds) {
    const snap = snapById.get(id);
    if (!snap || !visibleMap.has(id)) continue;
    const summaries = snap.summaries as Record<SupportedLocale, string>;
    if (boardSet.has(id)) {
      boardItems.push({
        softwareId: snap.softwareId,
        repoId: snap.repoId,
        reviewId: snap.reviewId ?? "",
        visibilityRevision: snap.visibilityRevision,
        slug: snap.slug,
        name: snap.name,
        repositoryUrl: snap.repositoryUrl,
        platform: snap.platform,
        pushedAt: snap.pushedAt,
        daysOnBoard: snap.daysOnBoard,
        firstDay: snap.firstDay ?? input.weekStart,
        lastDay: snap.lastDay ?? input.weekStart,
        firstPos: snap.firstPos ?? 1,
        boardDays: snap.boardDays,
        startStars: snap.startStars === null ? null : Number(snap.startStars),
        startSampledAt: snap.startSampledAt,
        endStars: snap.endStars === null ? null : Number(snap.endStars),
        endSampledAt: snap.endSampledAt,
        delta7d: snap.delta7d === null ? null : Number(snap.delta7d),
        firstPublishedAt: snap.firstPublishedAt,
        summaries,
      });
    } else if (newSet.has(id)) {
      newItems.push({
        softwareId: snap.softwareId,
        repoId: snap.repoId,
        reviewId: snap.reviewId ?? "",
        visibilityRevision: snap.visibilityRevision,
        slug: snap.slug,
        name: snap.name,
        repositoryUrl: snap.repositoryUrl,
        platform: snap.platform,
        pushedAt: snap.pushedAt,
        firstPublishedAt: snap.firstPublishedAt ?? String(issue.snapshot_at),
        summaries,
      });
    }
  }

  return {
    ok: true,
    data: {
      weekStart: String(issue.week_start),
      weekEnd: String(issue.week_end),
      snapshotAt: new Date(issue.snapshot_at as string | Date).toISOString(),
      coveredDays: (issue.covered_days ?? []) as string[],
      missingDays: (issue.missing_days ?? []) as string[],
      sourceRunIds: (issue.source_run_ids ?? []) as string[],
      boardItems,
      newItems,
    },
  };
}

export async function queryWeeklyArchive(
  locale: SupportedLocale,
  page = 1,
  pageSize = 12,
): Promise<{ items: WeeklyArchiveEntry[]; total: number; page: number; totalPages: number }> {
  const safePageSize = Math.min(50, Math.max(1, pageSize));
  const requestedPage = Math.max(1, page);
  const offset = (requestedPage - 1) * safePageSize;
  const client = pgClient();

  // Filter visibility per issue using full (software_id, repo_id, visibility_revision) identity and paginate in SQL without loading `l.cards`.
  const rows = await client`
    WITH per_issue AS (
      SELECT
        i.week_start::text AS week_start,
        i.week_end::text AS week_end,
        COALESCE(cardinality(i.covered_days), 0)::int AS covered_count,
        l.title,
        l.intro,
        l.published_at,
        count(wi.software_id)::int AS total_items,
        count(s.id)::int AS visible_items
      FROM weekly_issues i
      JOIN weekly_issue_locales l
        ON l.week_start = i.week_start
       AND l.locale = ${locale}
       AND l.input_hash = i.input_hash
      JOIN weekly_issue_items wi
        ON wi.week_start = i.week_start
      LEFT JOIN software s
        ON s.id = wi.software_id
       AND s.published IS TRUE
       AND s.github_repo_id = wi.repo_id
       AND s.visibility_revision = wi.visibility_revision
       AND EXISTS (
         SELECT 1
         FROM github_repositories g
         JOIN software_reviews v
           ON v.id = g.current_review_id
          AND v.repo_id = g.repo_id
          AND v.decision = 'approved'
         WHERE g.repo_id = s.github_repo_id
           AND g.auto_blocked_at IS NULL
       )
      WHERE i.status = 'published'
      GROUP BY i.week_start, i.week_end, i.covered_days, l.title, l.intro, l.published_at
      HAVING count(s.id) > 0
    )
    SELECT
      week_start,
      week_end,
      covered_count,
      title,
      intro,
      published_at,
      total_items,
      visible_items,
      count(*) OVER()::int AS full_count
    FROM per_issue
    ORDER BY week_start DESC
    LIMIT ${safePageSize}
    OFFSET ${offset}
  `;

  if (!rows.length) {
    // Check total readable issues when requested offset is past the end so total/totalPages remain accurate.
    if (offset > 0) {
      const [cnt] = await client`
        SELECT count(*)::int AS total
        FROM (
          SELECT i.week_start
          FROM weekly_issues i
          JOIN weekly_issue_locales l
            ON l.week_start = i.week_start
           AND l.locale = ${locale}
           AND l.input_hash = i.input_hash
          JOIN weekly_issue_items wi ON wi.week_start = i.week_start
          JOIN software s
            ON s.id = wi.software_id
           AND s.published IS TRUE
           AND s.github_repo_id = wi.repo_id
           AND s.visibility_revision = wi.visibility_revision
          JOIN github_repositories g ON g.repo_id = s.github_repo_id AND g.auto_blocked_at IS NULL
          JOIN software_reviews v ON v.id = g.current_review_id AND v.repo_id = g.repo_id AND v.decision = 'approved'
          WHERE i.status = 'published'
          GROUP BY i.week_start
        ) t
      `;
      const total = Number(cnt?.total ?? 0);
      const totalPages = Math.max(1, Math.ceil(total / safePageSize));
      return { items: [], total, page: Math.min(requestedPage, totalPages), totalPages };
    }
    return { items: [], total: 0, page: 1, totalPages: 1 };
  }

  const total = Number(rows[0]!.full_count ?? rows.length);
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const items: WeeklyArchiveEntry[] = rows.map((row) => {
    const ws = String(row.week_start);
    const totalItems = Number(row.total_items ?? 0);
    const visibleItems = Number(row.visible_items ?? 0);
    return {
      weekStart: ws,
      weekEnd: String(row.week_end),
      title: String(row.title),
      intro: visibleItems < totalItems ? GENERIC_WEEKLY_INTRO[locale](ws, visibleItems) : String(row.intro),
      publishedAt: new Date(row.published_at as string | Date).toISOString(),
      coveredCount: Number(row.covered_count ?? 0),
      visibleCount: visibleItems,
    };
  });

  return { items, total, page: requestedPage, totalPages };
}

export interface WeeklyIssueCard {
  softwareId: number;
  slug: string;
  name: string;
  repositoryUrl: string;
  platform: string;
  pushedAt: string | null;
  summary: string;
  evidence: string[];
  daysOnBoard: number;
  boardDays: string[];
  startStars: number | null;
  endStars: number | null;
  delta7d: number | null;
  firstPublishedAt: string | null;
}

export interface WeeklyIssueDetail {
  weekStart: string;
  weekEnd: string;
  locale: SupportedLocale;
  title: string;
  intro: string;
  publishedAt: string;
  coveredDays: string[];
  missingDays: string[];
  publishedLocales: SupportedLocale[];
  boardItems: WeeklyIssueCard[];
  newItemIds: number[];
  growthItemIds: number[];
  itemsById: Record<number, WeeklyIssueCard>;
}

export async function queryWeeklyIssue(
  weekStart: string,
  locale: SupportedLocale,
): Promise<WeeklyIssueDetail | null> {
  if (!isoDateSchema.safeParse(weekStart).success) return null;
  const client = pgClient();
  const [row] = await client`
    SELECT
      i.week_start::text,
      i.week_end::text,
      i.input_hash,
      i.covered_days::text[] AS covered_days,
      i.missing_days::text[] AS missing_days,
      i.board_software_ids,
      i.new_software_ids,
      i.growth_software_ids,
      l.title,
      l.intro,
      l.published_at,
      l.cards
    FROM weekly_issues i
    JOIN weekly_issue_locales l
      ON l.week_start = i.week_start
     AND l.locale = ${locale}
     AND l.input_hash = i.input_hash
    WHERE i.week_start = ${weekStart}::date
      AND i.status = 'published'
    LIMIT 1
  `;
  if (!row) return null;

  const [snapshotItems, localeRows] = await Promise.all([
    db().select().from(weeklyIssueItems).where(eq(weeklyIssueItems.weekStart, weekStart)),
    db()
      .select({ locale: weeklyIssueLocales.locale, inputHash: weeklyIssueLocales.inputHash })
      .from(weeklyIssueLocales)
      .where(eq(weeklyIssueLocales.weekStart, weekStart)),
  ]);

  const visibleMap = await getVisibleSoftwareIdSet(snapshotItems);
  if (visibleMap.size === 0) return null;

  const localeCards = (row.cards ?? {}) as Record<string, { summary?: string; evidence?: string[] }>;
  const itemsById: Record<number, WeeklyIssueCard> = {};
  let droppedAny = false;

  for (const snap of snapshotItems) {
    const live = visibleMap.get(snap.softwareId);
    if (!live) {
      droppedAny = true;
      continue;
    }
    const cardText = localeCards[String(snap.softwareId)];
    const fallbackSummary =
      snap.summaries?.[locale] || snap.summaries?.en || Object.values(snap.summaries ?? {})[0] || "";
    itemsById[snap.softwareId] = {
      softwareId: snap.softwareId,
      slug: live.slug,
      name: live.name,
      repositoryUrl: snap.repositoryUrl,
      platform: snap.platform,
      pushedAt: snap.pushedAt,
      summary: cardText?.summary || fallbackSummary,
      evidence: cardText?.evidence ?? [],
      daysOnBoard: snap.daysOnBoard,
      boardDays: snap.boardDays,
      startStars: snap.startStars === null ? null : Number(snap.startStars),
      endStars: snap.endStars === null ? null : Number(snap.endStars),
      delta7d: snap.delta7d === null ? null : Number(snap.delta7d),
      firstPublishedAt: snap.firstPublishedAt,
    };
  }

  const filterIds = (ids: number[] | null | undefined) => (ids ?? []).filter((id) => Boolean(itemsById[id]));
  const boardItemIds = filterIds(row.board_software_ids as number[]);
  const newItemIds = filterIds(row.new_software_ids as number[]);
  const growthItemIds = filterIds(row.growth_software_ids as number[]);
  const publishedLocales = localeRows
    .filter((lr) => lr.inputHash === row.input_hash)
    .map((lr) => lr.locale as SupportedLocale)
    .filter((loc) => (SUPPORTED_LOCALES as readonly string[]).includes(loc));

  const intro = droppedAny
    ? GENERIC_WEEKLY_INTRO[locale](weekStart, Object.keys(itemsById).length)
    : String(row.intro);

  return {
    weekStart: String(row.week_start),
    weekEnd: String(row.week_end),
    locale,
    title: String(row.title),
    intro,
    publishedAt: new Date(row.published_at as string | Date).toISOString(),
    coveredDays: (row.covered_days ?? []).map(String),
    missingDays: (row.missing_days ?? []).map(String),
    publishedLocales,
    boardItems: boardItemIds.map((id) => itemsById[id]!),
    newItemIds,
    growthItemIds,
    itemsById,
  };
}

export async function queryWeeklyFeedEntries(locale: SupportedLocale, limit = 20): Promise<WeeklyArchiveEntry[]> {
  const archive = await queryWeeklyArchive(locale, 1, Math.min(20, Math.max(1, limit)));
  return archive.items;
}

export async function queryWeeklyPublishedLocalesMap(): Promise<Map<string, SupportedLocale[]>> {
  const client = pgClient();
  // Only expose issues & locales that still have at least one live, approved, unblocked member matching the frozen revision.
  const rows = await client`
    SELECT DISTINCT i.week_start::text, l.locale
    FROM weekly_issues i
    JOIN weekly_issue_locales l
      ON l.week_start = i.week_start
     AND l.input_hash = i.input_hash
    WHERE i.status = 'published'
      AND EXISTS (
        SELECT 1
        FROM weekly_issue_items wi
        JOIN software s
          ON s.id = wi.software_id
         AND s.published IS TRUE
         AND s.github_repo_id = wi.repo_id
         AND s.visibility_revision = wi.visibility_revision
        JOIN github_repositories g
          ON g.repo_id = s.github_repo_id
         AND g.auto_blocked_at IS NULL
        JOIN software_reviews v
          ON v.id = g.current_review_id
         AND v.repo_id = g.repo_id
         AND v.decision = 'approved'
        WHERE wi.week_start = i.week_start
      )
    ORDER BY i.week_start::text DESC
  `;
  const map = new Map<string, SupportedLocale[]>();
  for (const r of rows) {
    const ws = String(r.week_start);
    const loc = r.locale as SupportedLocale;
    if (!(SUPPORTED_LOCALES as readonly string[]).includes(loc)) continue;
    let list = map.get(ws);
    if (!list) map.set(ws, (list = []));
    if (!list.includes(loc)) list.push(loc);
  }
  return map;
}
