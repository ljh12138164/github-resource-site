import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import postgres from "postgres";
import { eq, sql } from "drizzle-orm";

async function createIsolatedDatabase(): Promise<{ adminUrl: string; dbName: string; dbUrl: string }> {
  const baseUrl = process.env.DATABASE_URL;
  assert.ok(baseUrl, "DATABASE_URL must be set to locate the PostgreSQL server");
  const parsed = new URL(baseUrl);
  const dbName = `openpick_test_wk_${randomBytes(6).toString("hex")}`;
  const adminUrlObj = new URL(baseUrl);
  adminUrlObj.pathname = "/postgres";
  const adminUrl = adminUrlObj.toString();
  const admin = postgres(adminUrl, { max: 1 });
  try {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }
  parsed.pathname = `/${dbName}`;
  const dbUrl = parsed.toString();

  // Apply all repository SQL migrations strictly to the throwaway database.
  const migrationsDir = path.resolve(process.cwd(), "db");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const runner = postgres(dbUrl, { max: 1, onnotice: () => {} });
  try {
    await runner.unsafe(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    for (const file of files) {
      const content = readFileSync(path.join(migrationsDir, file), "utf8");
      await runner.unsafe(content);
      await runner`INSERT INTO schema_migrations (name) VALUES (${file}) ON CONFLICT DO NOTHING`;
    }
  } finally {
    await runner.end();
  }
  return { adminUrl, dbName, dbUrl };
}

async function dropIsolatedDatabase(adminUrl: string, dbName: string): Promise<void> {
  const admin = postgres(adminUrl, { max: 1 });
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}

test("isolated weekly DB suite: F01–F03, F06–F08, F10–F12, F17, F19, triggers & filter parity", async () => {
  const { adminUrl, dbName, dbUrl } = await createIsolatedDatabase();
  const prevUrl = process.env.DATABASE_URL;
  const prevWorkerToken = process.env.WORKER_TOKEN;
  process.env.DATABASE_URL = dbUrl;
  process.env.WORKER_TOKEN = "test-isolated-worker-token-123456";

  const {
    closeDb,
    db,
    githubBoardRuns,
    githubRepositories,
    githubStarDaily,
    pgClient,
    software,
    softwarePackages,
    weeklyIssues,
    weeklyJobs,
  } = await import("@openpick/server-core/db");
  const {
    claimWeeklyJob,
    computeWeeklyInputHash,
    enqueueDueWeeklyJobs,
    enqueueSubmission,
    enqueueCatalogReviews,
    freezeWeeklyIssue,
    getWeeklyFrozenBatchMaterials,
    getWeeklyIssueMaterials,
    publishWeeklyIssueLocale,
    queryWeeklyArchive,
    queryWeeklyIssue,
    queryWeeklyPublishedLocalesMap,
    recordBoardRunResult,
    recordResolveResult,
    recordStarSampleResult,
    saveSoftwareReviewDecision,
    saveWeeklyDraftCheckpoint,
  } = await import("@openpick/server-core/weekly-store");
  const { storeReleasePackages } = await import("@openpick/server-core/catalog-store");
  const { matchesCatalogFiltersInMemory } = await import("@openpick/shared/selection");
  const { queryPublishedSoftwarePage, queryRelatedSoftware } = await import("../apps/web/server/catalog-queries.ts");
  const { workerApi } = await import("../apps/web/server/worker-api.ts");
  const { catalog } = await import("../apps/web/server/catalog.ts");

  const client = pgClient();
  try {
    const repoIdA = "910000001";
    const repoIdB = "910000002";
    const repoIdRej = "910000003";
    const slugA = "wk-alpha";
    const slugB = "wk-beta";
    const weekStart = "2099-01-05"; // Monday
    const weekEnd = "2099-01-12";

    // F01: Seed an unrelated future queued job inside the isolated DB and verify it stays intact across lifecycle tests.
    await client`
      INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, payload)
      VALUES ('board/2099-12-31', 'board', 'queued', '2099-12-31T14:00:00Z', '2099-12-31T16:00:00Z', '2099-12-31T14:00:00Z', 3, '{"boardDay":"2099-12-31"}'::jsonb)
    `;

    // Trigger guard check
    const [draft] = await db().insert(software).values({
      slug: slugA,
      name: "Alpha Tool",
      summary: "Alpha summary",
      description: "Alpha description",
      category: "系统工具",
      tags: ["文件传输"],
      repositoryUrl: `https://github.com/testorg/${slugA}`,
      license: "MIT",
      platform: "Windows / macOS",
      version: "1.0.0",
      officialUrl: `https://github.com/testorg/${slugA}`,
      published: false,
      stars: 1200,
      supportedOs: ["Windows", "macOS"],
      uiModes: ["gui"],
      uiSource: "manual",
      githubArchived: false,
      repoCheckedAt: new Date().toISOString(),
      pushedAt: new Date().toISOString(),
      packagesCheckedVersion: "1.0.0",
      packagesCheckedAt: new Date().toISOString(),
    }).returning();
    assert.equal(draft!.publicationKnown, true);
    assert.equal(draft!.firstPublishedAt, null);
    assert.equal(draft!.visibilityRevision, 0);

    const [pub1] = await db().update(software).set({ published: true }).where(eq(software.id, draft!.id)).returning();
    assert.ok(pub1!.firstPublishedAt);
    const firstPub = pub1!.firstPublishedAt;
    const [unpub] = await db().update(software).set({ published: false }).where(eq(software.id, draft!.id)).returning();
    assert.equal(unpub!.visibilityRevision, 1);
    const [repub] = await db().update(software).set({ published: true }).where(eq(software.id, draft!.id)).returning();
    assert.equal(repub!.firstPublishedAt, firstPub);
    assert.equal(repub!.visibilityRevision, 1);

    // Packages & SQL-vs-memory filter parity
    await db().insert(softwarePackages).values({
      softwareId: repub!.id,
      version: "1.0.0",
      os: "Windows",
      arch: "arm64",
      format: "MSI",
      fileName: "Alpha-1.0.0-windows-arm64.msi",
      sizeLabel: "25 MB",
      officialUrl: `https://github.com/testorg/${slugA}/releases/download/v1.0.0/Alpha-1.0.0-windows-arm64.msi`,
      sha256: "a".repeat(64),
      verifiedRepoUrl: `https://github.com/testorg/${slugA}`,
      verifiedArch: "arm64",
    });
    const asOf = new Date().toISOString();
    const filterRes = await queryPublishedSoftwarePage({
      q: slugA,
      platforms: ["windows", "macos"],
      ui: ["gui"],
      pushedWithin: 90,
      os: "windows",
      arch: "arm64",
      formats: ["exe", "msi"],
      sha256: true,
      asOf,
      locale: "en",
    });
    assert.deepEqual(filterRes.items.map((i) => i.slug), [slugA]);
    assert.equal(
      matchesCatalogFiltersInMemory(
        {
          stars: 1200, license: "MIT", supportedOs: ["Windows", "macOS"], platform: "Windows / macOS",
          uiModes: ["gui"], uiSource: "manual", tags: [], name: "Alpha", slug: slugA, summary: "",
          pushedAt: repub!.pushedAt, githubArchived: false, repoCheckedAt: repub!.repoCheckedAt,
          repositoryUrl: repub!.repositoryUrl, version: "1.0.0",
          packages: [{ os: "Windows", arch: "arm64", format: "msi", hasSha256: true }],
        },
        { platforms: ["windows", "macos"], ui: ["gui"], pushedWithin: 90, os: "windows", arch: "arm64", formats: ["exe", "msi"], sha256: true },
        asOf,
      ),
      true,
    );

    // F17: Same-version package replacement bumps content_modified_at; identical replay leaves it unchanged.
    const [beforePkg] = await db().select({ mod: software.contentModifiedAt }).from(software).where(eq(software.id, repub!.id));
    await storeReleasePackages(
      repub!,
      "1.0.0",
      [{
        os: "Windows",
        arch: "arm64",
        format: "MSI",
        fileName: "Alpha-1.0.0-windows-arm64.msi",
        sizeLabel: "25 MB",
        officialUrl: `https://github.com/testorg/${slugA}/releases/download/v1.0.0/Alpha-1.0.0-windows-arm64.msi`,
        sha256: "b".repeat(64),
      }],
      {},
      { replaceAll: true, packagesComplete: true },
    );
    const [afterReplace] = await db().select({ mod: software.contentModifiedAt }).from(software).where(eq(software.id, repub!.id));
    assert.ok(afterReplace!.mod && afterReplace!.mod !== beforePkg!.mod, "same-version package change must bump content_modified_at");
    await storeReleasePackages(
      repub!,
      "1.0.0",
      [{
        os: "Windows",
        arch: "arm64",
        format: "MSI",
        fileName: "Alpha-1.0.0-windows-arm64.msi",
        sizeLabel: "25 MB",
        officialUrl: `https://github.com/testorg/${slugA}/releases/download/v1.0.0/Alpha-1.0.0-windows-arm64.msi`,
        sha256: "b".repeat(64),
      }],
      {},
      { replaceAll: true, packagesComplete: true },
    );
    const [afterReplay] = await db().select({ mod: software.contentModifiedAt }).from(software).where(eq(software.id, repub!.id));
    assert.equal(afterReplay!.mod, afterReplace!.mod, "identical package replay must NOT bump content_modified_at");

    // F02: Rejected / missing review / needs_review trending discovers MUST NOT publish publicly.
    const authHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.WORKER_TOKEN}`,
    };
    // A pre-migration software row has no repository parent until the first meta sync.
    const metaSlug = "wk-existing";
    const metaRepo = "910000004";
    await db().insert(software).values({
      slug: metaSlug, name: "Existing", summary: "Existing", description: "Existing",
      category: "系统工具", license: "MIT", platform: "Windows", version: "1.0.0",
      repositoryUrl: "https://github.com/TestOrg/Existing/",
      officialUrl: "https://github.com/TestOrg/Existing", published: false,
    });
    const syncMeta = () => workerApi.request("/ingest", {
      method: "POST", headers: authHeaders,
      body: JSON.stringify({ action: "meta", slug: metaSlug, stars: 10, githubRepoId: metaRepo,
        repoCheckedAt: new Date().toISOString(), githubArchived: false }),
    });
    assert.equal((await syncMeta()).status, 200);
    assert.equal((await syncMeta()).status, 200);
    const [binding] = await client`SELECT r.full_name, s.published FROM software s
      JOIN github_repositories r ON r.repo_id = s.github_repo_id
      WHERE s.slug = ${metaSlug} AND r.repo_id = ${metaRepo}`;
    assert.equal(binding?.full_name, "TestOrg/Existing");
    assert.equal(binding?.published, false);

    const baseDiscover = {
      action: "discover",
      slug: "review-rejected",
      name: "Rejected App",
      summary: "Rejected summary",
      description: "Desc",
      category: "系统工具",
      tags: ["系统工具"],
      repositoryUrl: "https://github.com/testorg/review-rejected",
      license: "MIT",
      platform: "Windows",
      version: "1.0.0",
      officialUrl: "https://github.com/testorg/review-rejected/releases/tag/v1.0.0",
      readme: "# Rejected",
      aiSummary: "Summary",
      aiSummaryModel: "mock",
      source: "trending",
      githubRepoId: repoIdRej,
      packages: [],
    };
    const missingRev = await workerApi.request("/ingest", { method: "POST", headers: authHeaders, body: JSON.stringify(baseDiscover) });
    assert.equal(missingRev.status, 422);

    const rejectedRes = await workerApi.request("/ingest", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        ...baseDiscover,
        review: {
          repoId: repoIdRej,
          fullName: "testorg/review-rejected",
          source: "trending",
          policyVersion: "utility-v1",
          evidenceHash: "e".repeat(64),
          decision: "rejected",
          reasonCodes: ["non_software"],
          facts: {},
          reviewerKind: "auto",
        },
      }),
    });
    assert.equal(rejectedRes.status, 200);
    const rejectedBody = (await rejectedRes.json()) as { created: boolean; published: boolean };
    assert.equal(rejectedBody.created, false);
    assert.equal(rejectedBody.published, false);
    const publicCheck = await catalog.request("/software/review-rejected");
    assert.equal(publicCheck.status, 404);

    // Approved discover inserts atomically and is publicly readable.
    const approvedRes = await workerApi.request("/ingest", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        ...baseDiscover,
        slug: slugB,
        name: "Beta Tool",
        repositoryUrl: `https://github.com/testorg/${slugB}`,
        officialUrl: `https://github.com/testorg/${slugB}/releases/tag/v1.0.0`,
        githubRepoId: repoIdB,
        tags: ["文件传输"],
        review: {
          repoId: repoIdB,
          fullName: `testorg/${slugB}`,
          source: "trending",
          policyVersion: "utility-v1",
          evidenceHash: "f".repeat(64),
          decision: "approved",
          reasonCodes: ["standalone_and_useful"],
          facts: {},
          reviewerKind: "auto",
        },
      }),
    });
    assert.equal(approvedRes.status, 200);
    const approvedBody = (await approvedRes.json()) as { created: boolean; published: boolean; softwareId: number };
    assert.equal(approvedBody.created, true);
    assert.equal(approvedBody.published, true);
    assert.equal((await catalog.request(`/software/${slugB}`)).status, 200);

    // S01: API strict parameter validation
    assert.equal((await catalog.request("/weekly/2026-02-30")).status, 400);
    assert.equal((await catalog.request("/weekly/2026-12-22")).status, 400); // Tuesday, not Monday
    assert.equal((await catalog.request("/weekly?lang=xx")).status, 400);
    assert.equal((await catalog.request("/trending?lang=xx")).status, 400);
    assert.equal((await catalog.request("/weekly/2026-12-21")).status, 404);

    // F10: Disabled flags block claimWeeklyJob; Monday 08:59 -> Tuesday 08:00 (23h) recovers issue ONCE; past days mark board missed.
    await client`UPDATE weekly_scheduler_state SET last_checked_minute = '2099-01-01T00:59:00Z', board_enabled = false, stars_enabled = false, issue_enabled = false WHERE id = 1`;
    await client`
      INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, payload)
      VALUES ('board/2099-01-01', 'board', 'queued', '2020-01-01T00:00:00Z', '2099-12-01T00:00:00Z', '2020-01-01T00:00:00Z', 3, '{"boardDay":"2099-01-01"}'::jsonb)
    `;
    assert.equal(await claimWeeklyJob(["board"]), null, "disabled board_enabled must block claiming queued board jobs");

    await client`UPDATE weekly_scheduler_state SET last_checked_minute = '2099-01-12T00:59:00Z', board_enabled = true, stars_enabled = false, issue_enabled = true WHERE id = 1`;
    await enqueueDueWeeklyJobs("2099-01-13T00:00:00Z"); // Tue 08:00 CST (23h after Mon 09:00 CST)
    const [recoveredIssue] = await client`SELECT status FROM weekly_jobs WHERE job_key = 'issue/2099-01-05'`;
    assert.equal(recoveredIssue?.status, "queued");
    const [missedBoard] = await client`SELECT status FROM weekly_jobs WHERE job_key = 'board/2099-01-12'`;
    assert.equal(missedBoard?.status, "missed");

    // F03 + F11: Board -> Resolve auto-queues review; Stars rejects mismatched repo/day/window.
    await client`UPDATE weekly_jobs SET status = 'queued', due_at = '2020-01-01T00:00:00Z', next_attempt_at = '2020-01-01T00:00:00Z' WHERE job_key = 'board/2099-01-01'`;
    const boardClaim = await claimWeeklyJob(["board"]);
    assert.equal(boardClaim?.jobKey, "board/2099-01-01");
    const boardRes = await recordBoardRunResult({
      kind: "board",
      key: boardClaim!.jobKey,
      runToken: boardClaim!.runToken,
      boardDay: weekStart,
      fetchedAt: "2099-01-05T14:00:00Z",
      status: "valid",
      sourceUrl: "https://rss.ljhboard.cn/github/trending/daily/any",
      bodyHash: "c".repeat(64),
      items: [
        { sourcePosition: 1, observedName: `testorg/${slugA}` },
        { sourcePosition: 2, observedName: `testorg/${slugB}` },
      ],
    });
    assert.equal(boardRes.ok, true);
    const resolveClaim = await claimWeeklyJob(["resolve"]);
    assert.ok(resolveClaim);
    const resolveRes = await recordResolveResult({
      kind: "resolve",
      key: resolveClaim!.jobKey,
      runToken: resolveClaim!.runToken,
      runId: boardRes.runId!,
      sourcePosition: 1,
      repoId: repoIdA,
      fullName: `testorg/${slugA}`,
      verifiedAt: "2099-01-05T14:01:00Z",
      publicVisible: true,
      archived: false,
      boardDay: weekStart,
    });
    assert.equal(resolveRes.ok, true);
    const [autoReviewJob] = await client`SELECT job_key, status FROM weekly_jobs WHERE kind = 'review' AND payload->>'repoId' = ${repoIdA}`;
    assert.equal(autoReviewJob?.status, "queued", "resolve must auto-enqueue utility review for unreviewed repo");

    // Complete resolve for item 2 as well so both appear in board materials.
    const resolveClaim2 = await claimWeeklyJob(["resolve"]);
    assert.ok(resolveClaim2);
    await recordResolveResult({
      kind: "resolve",
      key: resolveClaim2!.jobKey,
      runToken: resolveClaim2!.runToken,
      runId: boardRes.runId!,
      sourcePosition: 2,
      repoId: repoIdB,
      fullName: `testorg/${slugB}`,
      verifiedAt: "2099-01-05T14:01:00Z",
      publicVisible: true,
      archived: false,
      boardDay: weekStart,
    });

    // F11: Star result rejects mismatched repoId / sampleDay / timestamp window without closing the job.
    await client`UPDATE weekly_scheduler_state SET stars_enabled = true WHERE id = 1`;
    await client`
      INSERT INTO weekly_jobs (job_key, kind, status, due_at, deadline, next_attempt_at, attempt_limit, payload)
      VALUES ('stars/2099-01-06/910000001', 'stars', 'queued', '2020-01-01T00:00:00Z', '2099-12-01T00:00:00Z', '2020-01-01T00:00:00Z', 3, '{"sampleDay":"2099-01-06","repoId":"910000001"}'::jsonb)
    `;
    const starClaim = await claimWeeklyJob(["stars"]);
    assert.ok(starClaim);
    const wrongRepo = await recordStarSampleResult({
      kind: "stars",
      key: starClaim!.jobKey,
      runToken: starClaim!.runToken,
      repoId: repoIdB,
      sampleDay: "2099-01-06",
      stars: 99,
      sampledAt: "2099-01-06T00:05:00+08:00",
    });
    assert.equal(wrongRepo.conflict, true);
    const wrongWindow = await recordStarSampleResult({
      kind: "stars",
      key: starClaim!.jobKey,
      runToken: starClaim!.runToken,
      repoId: repoIdA,
      sampleDay: "2099-01-06",
      stars: 99,
      sampledAt: "2099-01-06T02:00:00+08:00",
    });
    assert.equal(wrongWindow.conflict, true);
    const [stillRunning] = await client`SELECT status FROM weekly_jobs WHERE job_key = 'stars/2099-01-06/910000001'`;
    assert.equal(stillRunning?.status, "running");

    // Approve Alpha & add star snapshots, freeze issue
    await saveSoftwareReviewDecision({
      repoId: repoIdA,
      fullName: `testorg/${slugA}`,
      policyVersion: "utility-v1",
      evidenceHash: "d".repeat(64),
      decision: "approved",
      reasonCodes: ["standalone_and_useful"],
      facts: {},
      reviewerKind: "human",
    });
    await db().insert(githubStarDaily).values([
      { repoId: repoIdA, sampleDay: weekStart, stars: "1200", sampledAt: "2099-01-05T00:05:00+08:00" },
      { repoId: repoIdA, sampleDay: weekEnd, stars: "1260", sampledAt: "2099-01-12T00:05:00+08:00" },
    ]);

    const mat = await getWeeklyIssueMaterials(weekStart);
    assert.equal(mat.boardItems.length, 2);
    await client`UPDATE weekly_jobs SET due_at = '2020-01-01T00:00:00Z', next_attempt_at = '2020-01-01T00:00:00Z' WHERE job_key = ${`issue/${weekStart}`}`;
    const issueClaim = await claimWeeklyJob(["issue"]);
    assert.ok(issueClaim);
    const inputHash = computeWeeklyInputHash({ weekStart, items: mat.boardItems });
    const frozen = await freezeWeeklyIssue({
      key: issueClaim!.jobKey,
      runToken: issueClaim!.runToken,
      weekStart,
      weekEnd,
      snapshotAt: mat.snapshotAt,
      inputHash,
      promptVersion: "weekly-v1",
      templateVersion: "tpl-v1",
      coveredDays: [weekStart],
      missingDays: [],
      sourceRunIds: mat.sourceRunIds,
      boardSoftwareIds: mat.boardItems.map((b) => b.softwareId),
      newSoftwareIds: [],
      growthSoftwareIds: [repub!.id],
      items: mat.boardItems,
    });
    assert.equal(frozen.ok, true);

    // F06: Mutate live platform after freeze -> frozen batch materials MUST still return "Windows / macOS".
    await db().update(software).set({ platform: "macOS" }).where(eq(software.id, repub!.id));
    const writeKey = `write/${weekStart}/${inputHash}/en/0`;
    const wClaimToken = crypto.randomUUID();
    await client`UPDATE weekly_jobs SET status = 'running', run_token = ${wClaimToken}::uuid, lease_until = now() + interval '5 minutes' WHERE job_key = ${writeKey}`;
    const frozenBatch = await getWeeklyFrozenBatchMaterials({
      key: writeKey,
      runToken: wClaimToken,
      weekStart,
      inputHash,
      locale: "en",
      batch: 0,
    });
    assert.equal(frozenBatch.ok, true);
    const alphaFrozen = frozenBatch.data!.boardItems.find((b) => b.softwareId === repub!.id);
    assert.equal(alphaFrozen?.platform, "Windows / macOS");
    // Restore platform for remaining assertions
    await db().update(software).set({ platform: "Windows / macOS" }).where(eq(software.id, repub!.id));

    // Complete checkpoint & publish en with both items
    await saveWeeklyDraftCheckpoint({
      key: writeKey,
      runToken: wClaimToken,
      weekStart,
      inputHash,
      locale: "en",
      batch: 0,
      totalBatches: 1,
      intro: "Featuring Alpha Tool and Beta Tool",
      cards: mat.boardItems.map((b) => ({
        ref: `s${b.softwareId}`,
        summary: `Card ${b.name}`,
        evidence: [`s${b.softwareId}.summary`],
      })),
      model: "mock",
      skippedEmpty: false,
    });
    const pubKey = `publish/${weekStart}/${inputHash}/en`;
    const pToken = crypto.randomUUID();
    await client`UPDATE weekly_jobs SET status = 'running', run_token = ${pToken}::uuid, lease_until = now() + interval '5 minutes' WHERE job_key = ${pubKey}`;
    await publishWeeklyIssueLocale({ key: pubKey, runToken: pToken, weekStart, inputHash, locale: "en", title: `Issue ${weekStart}` });

    // F07 & F08: Unpublish 1 item -> archive intro switches to generic text (no removed project name); unpublish both -> archive & sitemap hide issue.
    await db().update(software).set({ published: false }).where(eq(software.id, approvedBody.softwareId));
    const archiveAfter1 = await queryWeeklyArchive("en", 1, 12);
    assert.equal(archiveAfter1.items.length, 1);
    assert.doesNotMatch(archiveAfter1.items[0]!.intro, /Beta Tool/);
    assert.equal((await queryWeeklyPublishedLocalesMap()).has(weekStart), true);

    await db().update(software).set({ published: false }).where(eq(software.id, repub!.id));
    assert.equal((await queryWeeklyArchive("en", 1, 12)).items.length, 0);
    assert.equal(await queryWeeklyIssue(weekStart, "en"), null);
    assert.equal((await queryWeeklyPublishedLocalesMap()).has(weekStart), false);

    // Re-publish Alpha bumps visibility_revision -> stays hidden in OLD issue!
    const [repub2] = await db().update(software).set({ published: true }).where(eq(software.id, repub!.id)).returning();
    assert.equal((await queryWeeklyArchive("en", 1, 12)).items.length, 0);
    assert.equal(await queryWeeklyIssue(weekStart, "en"), null);

    // F12: Seed 15 published synthetic issues using current visibility_revision and confirm SQL pagination returns strictly 12 per page.
    const baseMs = Date.parse("2090-01-06T00:00:00Z"); // Monday
    for (let i = 0; i < 15; i++) {
      const ws = new Date(baseMs + i * 7 * 86400_000).toISOString().slice(0, 10);
      const we = new Date(baseMs + (i + 1) * 7 * 86400_000).toISOString().slice(0, 10);
      const hash = i.toString(16).padStart(64, "0");
      await client`
        INSERT INTO weekly_issues (week_start, week_end, input_hash, snapshot_at, prompt_version, template_version, covered_days, missing_days, source_run_ids, board_software_ids, new_software_ids, growth_software_ids, status)
        VALUES (${ws}::date, ${we}::date, ${hash}, now(), 'weekly-v1', 'tpl-v1', ARRAY[${ws}::date], ARRAY[]::date[], ARRAY[]::bigint[], ARRAY[${repub2!.id}::int], ARRAY[]::int[], ARRAY[]::int[], 'published')
      `;
      await client`
        INSERT INTO weekly_issue_items (week_start, software_id, repo_id, review_id, visibility_revision, slug, name, repository_url, platform, days_on_board, board_days, summaries)
        VALUES (${ws}::date, ${repub2!.id}, ${repoIdA}::bigint, NULL, ${repub2!.visibilityRevision}, ${slugA}, 'Alpha Tool', ${`https://github.com/testorg/${slugA}`}, 'Windows', 1, ARRAY[${ws}::date], '{}'::jsonb)
      `;
      await client`
        INSERT INTO weekly_issue_locales (week_start, locale, input_hash, published_at, title, intro, cards)
        VALUES (${ws}::date, 'en', ${hash}, now(), ${`Issue ${ws}`}, 'Intro', ${JSON.stringify({ [String(repub!.id)]: { summary: "x".repeat(200), evidence: [] } })}::jsonb)
      `;
    }
    const page1 = await queryWeeklyArchive("en", 1, 12);
    assert.equal(page1.items.length, 12);
    assert.equal(page1.total, 15);
    assert.equal(page1.totalPages, 2);
    const page2 = await queryWeeklyArchive("en", 2, 12);
    assert.equal(page2.items.length, 3);

    // F19: 205 high-star unreviewed repos MUST NOT crowd out an approved peer in queryRelatedSoftware.
    const bulkValues = Array.from({ length: 205 }, (_, i) => ({
      slug: `noise-hi-${i}`,
      name: `Noise ${i}`,
      summary: "Unreviewed noise",
      description: "Desc",
      category: "系统工具",
      tags: ["系统工具"],
      repositoryUrl: `https://github.com/noise/repo-${i}`,
      license: "MIT",
      platform: "Windows",
      version: "1.0.0",
      officialUrl: `https://github.com/noise/repo-${i}`,
      stars: 50_000 + i,
      published: true,
    }));
    await db().insert(software).values(bulkValues);
    await db().update(software).set({ published: true }).where(eq(software.id, approvedBody.softwareId));
    assert.deepEqual(await queryRelatedSoftware({ ...repub!, tags: ["文件传输"] } as never, 6, "en"), []);
    await client`INSERT INTO alternative_reviews (source_id,target_id,decision)
      SELECT ${repub!.id},id,'same' FROM software WHERE slug=${slugB}`;
    const related = await queryRelatedSoftware({ ...repub!, tags: ["文件传输"] } as never, 6, "en");
    assert.deepEqual(related.map((r) => r.slug), [slugB]);
    await client`DELETE FROM alternative_reviews WHERE source_id=${repub!.id}`;

    // Review regressions (migration 029 & worker-api):
    // 1. Wide discover with a brand-new githubRepoId and NO review succeeds (no FK 23503) and sets first_published_at.
    const wideRepoId = "910000099";
    const wideRes = await workerApi.request("/ingest", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.WORKER_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "discover",
        source: "wide",
        slug: "wk-wide-no-review",
        name: "Wide Tool",
        summary: "Wide discovery test tool",
        description: "Wide discovery test description",
        category: "系统工具",
        tags: ["效率工具"],
        repositoryUrl: "https://github.com/testorg/wk-wide-no-review",
        license: "MIT",
        platform: "Windows / macOS",
        version: "1.0.0",
        officialUrl: "https://github.com/testorg/wk-wide-no-review/releases/tag/v1.0.0",
        readme: "# Wide Tool\nDemo",
        aiSummary: "Wide Tool summary body",
        aiSummaryModel: "MiniCPM5-15B-A2.5B",
        githubRepoId: wideRepoId,
        repoCheckedAt: new Date().toISOString(),
        packages: [],
      }),
    });
    assert.equal(wideRes.status, 200);
    const wideBody = (await wideRes.json()) as { created: boolean; softwareId: number };
    assert.equal(wideBody.created, true);
    const [wideRepoRow] = await client`SELECT repo_id::text AS repo_id, first_published_at FROM github_repositories WHERE repo_id = ${wideRepoId}::bigint`;
    assert.equal(wideRepoRow?.repo_id, wideRepoId);
    assert.ok(wideRepoRow?.first_published_at, "first_published_at should sync to github_repositories on discover insert");

    // A published wide discovery is eligible even without a board entry. Duplicate scans are safe.
    await enqueueCatalogReviews();
    await enqueueCatalogReviews();
    const catalogJobs = await client`
      SELECT payload FROM weekly_jobs WHERE kind='review' AND payload->>'source'='catalog'
      AND payload->>'repoId' = ${wideRepoId}
    `;
    assert.equal(catalogJobs.length, 1);
    assert.equal(catalogJobs[0]?.payload.boundSoftwareId, wideBody.softwareId);
    const approvedJobs = await client`
      SELECT 1 FROM weekly_jobs j JOIN github_repositories g ON j.payload->>'repoId'=g.repo_id::text
      WHERE j.payload->>'source'='catalog' AND g.current_review_id IS NOT NULL
    `;
    assert.equal(approvedJobs.length, 0);

    // 2. Publishing a bound draft via UPDATE software SET published = true mirrors first_published_at to github_repositories.
    const boundDraftRepoId = "910000100";
    const [boundDraft] = await db().insert(software).values({
      slug: "wk-bound-draft",
      name: "Bound Draft",
      summary: "Draft",
      description: "Draft",
      category: "系统工具",
      tags: ["效率工具"],
      repositoryUrl: "https://github.com/testorg/wk-bound-draft",
      license: "MIT",
      platform: "Linux",
      version: "1.0.0",
      officialUrl: "https://github.com/testorg/wk-bound-draft",
      githubRepoId: boundDraftRepoId,
      published: false,
    }).returning();
    await db().update(software).set({ published: true }).where(eq(software.id, boundDraft!.id));
    const [syncedRepo] = await client`SELECT first_published_at FROM github_repositories WHERE repo_id = ${boundDraftRepoId}::bigint`;
    assert.ok(syncedRepo?.first_published_at, "trg_software_sync_repo_publication must fire when BEFORE UPDATE sets first_published_at");

    // 3. Re-binding github_repo_id to a fresh repo does not leak the old repo's first_published_at.
    const freshRepoId = "910000101";
    await db().update(software).set({
      githubRepoId: freshRepoId,
      repositoryUrl: "https://github.com/testorg/wk-fresh-rebind",
    }).where(eq(software.id, boundDraft!.id));
    const [freshRepoRow] = await client`SELECT first_published_at FROM github_repositories WHERE repo_id = ${freshRepoId}::bigint`;
    assert.ok(freshRepoRow?.first_published_at);
    assert.notEqual(
      new Date(freshRepoRow!.first_published_at as string | Date).getTime(),
      new Date(syncedRepo!.first_published_at as string | Date).getTime(),
    );

    // 4. PATCH /software/:id changing repositoryUrl clears github_repo_id and packages_checked_version.
    const patchRes = await workerApi.request(`/software/${wideBody.softwareId}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${process.env.WORKER_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        repositoryUrl: "https://github.com/testorg/wk-wide-renamed",
      }),
    });
    assert.equal(patchRes.status, 200);
    const [patchedSw] = await db().select({
      githubRepoId: software.githubRepoId,
      packagesCheckedVersion: software.packagesCheckedVersion,
    }).from(software).where(eq(software.id, wideBody.softwareId));
    assert.equal(patchedSw?.githubRepoId, null);
    assert.equal(patchedSw?.packagesCheckedVersion, null);

    // Verify F01 unrelated queued job was untouched.
    const [unrelated] = await client`SELECT status FROM weekly_jobs WHERE job_key = 'board/2099-12-31'`;
    assert.equal(unrelated?.status, "queued");
    const submit = () => enqueueSubmission("9912345678", "demo/public-repo");
    assert.deepEqual((await Promise.all([submit(), submit()])).sort(), ["existing", "queued"]);
    const [submitted] = await client`SELECT payload FROM weekly_jobs WHERE payload->>'source'='submission'`;
    assert.equal(submitted?.payload.repoId, "9912345678");
    await client`INSERT INTO github_path_bans (normalized_path) VALUES ('demo/blocked')`;
    assert.equal(await enqueueSubmission("9912345679", "demo/blocked"), "existing");
    const { deliverNotice } = await import("../apps/web/server/submission-mail.ts");
    const savedFetch = globalThis.fetch;
    const originalEnv = process.env;
    let sent = 0;
    try {
      process.env = { ...originalEnv, RESEND_API_KEY: "fake", RESEND_FROM: "test@example.org", RESEND_FREE_ONLY_CONFIRMED: "false" };
      globalThis.fetch = (async (url, init) => {
        assert.equal(url, "https://api.resend.com/emails");
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body.to, ["user@example.org"]);
        assert.match(body.text, /software\/wk-bound-draft/);
        sent++;
        return Response.json({ id: "test" });
      }) as typeof fetch;
      await client`INSERT INTO submission_notices (repo_id,email) VALUES (${freshRepoId}::bigint,'user@example.org')`;
      await deliverNotice();
      assert.equal(sent, 0);
      process.env.RESEND_FREE_ONLY_CONFIRMED = "true";
      await client`UPDATE software SET published=false WHERE id=${boundDraft!.id}`;
      await deliverNotice();
      assert.equal(sent, 0);
      await client`UPDATE software SET published=true WHERE id=${boundDraft!.id}`;
      await client`INSERT INTO submission_mail_attempts SELECT now() FROM generate_series(1,100)`;
      await deliverNotice();
      assert.equal(sent, 0);
      await client`DELETE FROM submission_mail_attempts`;
      await Promise.all([deliverNotice(), deliverNotice()]);
      assert.equal(sent, 1);
      assert.equal((await client`SELECT * FROM submission_notices`).length, 0);
    } finally {
      globalThis.fetch = savedFetch;
      process.env = originalEnv;
    }
    const source = boundDraft!.id;
    const target = approvedBody.softwareId;
    const postReview = (path: string, data: object) => workerApi.request("/alternative-reviews/" + path,
      { method: "POST", headers: authHeaders, body: JSON.stringify(data) });
    assert.equal((await workerApi.request("/alternative-reviews/claim", { method: "POST" })).status, 401);
    await client`INSERT INTO alternative_reviews (source_id,target_id) VALUES (${source},${target})`;
    const claim = await (await postReview("claim", {})).json() as { lease: string; items: unknown[] };
    assert.equal(claim.items.length, 1);
    assert.deepEqual((await (await postReview("claim", {})).json() as {items: unknown[]}).items, []);
    const items = [{ source, target, decision: "same", task: "test" }];
    const submitPair = async () => (await postReview("result", { lease: claim.lease, items })).json();
    assert.deepEqual(await submitPair(), { saved: 1 });
    assert.deepEqual(await submitPair(), { saved: 0 });
    await client`UPDATE software SET summary='changed task' WHERE id=${source}`;
    assert.equal((await client`SELECT * FROM alternative_reviews`).length, 0);
    assert.equal((await postReview("seed", { after: 0 })).status, 200);
    void githubBoardRuns;
    void githubRepositories;
    void weeklyIssues;
    void weeklyJobs;
  } finally {
    await closeDb();
    process.env.DATABASE_URL = prevUrl;
    if (prevWorkerToken === undefined) delete process.env.WORKER_TOKEN;
    else process.env.WORKER_TOKEN = prevWorkerToken;
    await dropIsolatedDatabase(adminUrl, dbName);
  }
});
