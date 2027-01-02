import { createHash } from "node:crypto";
import {
  fetchGithubRepoApiMetadata,
  fetchReviewMetadata,
  inspectGithubRepoClues,
  verifyRepoIngestEligibility,
} from "@openpick/server-core/github";
import { fetchGithubTrendingDailyRss } from "@openpick/server-core/rss-trending";
import {
  REVIEW_POLICY_VERSION,
  reviewReadmeExcerpt,
  supplementalEvidence,
  supplementInput,
  acceptSupplement,
  evaluateUtilityReviewDecision,
  reviewRepoAsSoftwareWithLocalModel,
} from "@openpick/server-core/summarize";
import {
  WEEKLY_BATCH_SIZE,
  WEEKLY_PROMPT_VERSION,
  WEEKLY_TEMPLATE_VERSION,
  claimWeeklyJob,
  completeReviewJob,
  computeWeeklyInputHash,
  failWeeklyJob,
  freezeWeeklyIssue,
  getWeeklyFrozenBatchMaterials,
  getWeeklyIssueMaterials,
  heartbeatWeeklyJob,
  publishWeeklyIssueLocale,
  recordBoardRunResult,
  recordResolveResult,
  recordStarSampleResult,
  saveWeeklyDraftCheckpoint,
  type ClaimedWeeklyJob,
  type WeeklyMaterialsPayload,
} from "@openpick/server-core/weekly-store";
import { generateWeeklyDraftBatch } from "@openpick/server-core/weekly-writer";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@openpick/shared/i18n";
import type { WeeklyJobKind } from "@openpick/shared/worker";
import { workerLogger } from "./logger.ts";

const SUPPORTED_WEEKLY_KINDS: WeeklyJobKind[] = ["stars", "board", "resolve", "review", "issue", "write", "publish"];
const HEARTBEAT_INTERVAL_MS = 30_000;

interface WeeklyMaterialsRequest {
  key: string;
  runToken: string;
  weekStart: string;
  inputHash?: string;
  locale?: SupportedLocale;
  batch?: number;
}

interface WeeklyTransport {
  claim: (kinds: WeeklyJobKind[]) => Promise<ClaimedWeeklyJob | null>;
  heartbeat: (key: string, runToken: string) => Promise<boolean>;
  fail: (input: {
    key: string;
    runToken: string;
    errorCode: string;
    terminal?: "retry_wait" | "failed" | "no_material" | "missed";
    retryAfterSeconds?: number;
    metrics?: Record<string, unknown>;
  }) => Promise<void>;
  result: (body: Record<string, unknown>) => Promise<void>;
  materials: (req: WeeklyMaterialsRequest) => Promise<WeeklyMaterialsPayload>;
  freeze: (body: Record<string, unknown>) => Promise<void>;
  checkpoint: (body: Record<string, unknown>) => Promise<void>;
  publish: (body: Record<string, unknown>) => Promise<void>;
}

function assertWriteOk(res: { ok: boolean; conflict?: boolean }, label: string): void {
  if (res.conflict) throw new Error("lease_conflict");
  if (!res.ok) throw new Error(`weekly_local_${label}_failed`);
}

function createLocalWeeklyTransport(): WeeklyTransport {
  return {
    claim: (kinds) => claimWeeklyJob(kinds),
    heartbeat: async (key, runToken) => Boolean(await heartbeatWeeklyJob(key, runToken)),
    fail: async (input) => {
      await failWeeklyJob(input);
    },
    result: async (body) => {
      const res =
        body.kind === "board"
          ? await recordBoardRunResult(body as never)
          : body.kind === "resolve"
            ? await recordResolveResult(body as never)
            : body.kind === "review"
              ? await completeReviewJob(body as never)
              : await recordStarSampleResult(body as never);
      assertWriteOk(res, `result_${String(body.kind)}`);
    },
    materials: async (req) => {
      if (req.inputHash !== undefined && req.locale !== undefined && req.batch !== undefined) {
        const res = await getWeeklyFrozenBatchMaterials({
          key: req.key,
          runToken: req.runToken,
          weekStart: req.weekStart,
          inputHash: req.inputHash,
          locale: req.locale,
          batch: req.batch,
        });
        assertWriteOk(res, "frozen_materials");
        return res.data!;
      }
      return getWeeklyIssueMaterials(req.weekStart);
    },
    freeze: async (body) => {
      assertWriteOk(await freezeWeeklyIssue(body as never), "freeze");
    },
    checkpoint: async (body) => {
      assertWriteOk(await saveWeeklyDraftCheckpoint(body as never), "checkpoint");
    },
    publish: async (body) => {
      assertWriteOk(await publishWeeklyIssueLocale(body as never), "publish");
    },
  };
}

function createRemoteWeeklyTransport(siteUrl: string, token: string): WeeklyTransport {
  const base = `${siteUrl.replace(/\/+$/, "")}/api/worker/weekly`;
  const post = async (endpoint: string, body: Record<string, unknown>) => {
    const res = await fetch(`${base}/${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 409) throw new Error("lease_conflict");
    if (!res.ok) throw new Error(`weekly_api_${endpoint}_${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  };

  return {
    claim: async (kinds) => {
      const data = await post("claim", { kinds });
      const jobs = Array.isArray(data.jobs) ? (data.jobs as ClaimedWeeklyJob[]) : [];
      return jobs[0] ?? null;
    },
    heartbeat: async (key, runToken) => {
      try {
        await post("heartbeat", { key, runToken });
        return true;
      } catch (error) {
        if (error instanceof Error && error.message === "lease_conflict") {
          return false;
        }
        workerLogger.warn("weekly", "transient heartbeat error; keeping lease active", {
          key,
          error: error instanceof Error ? error.message : String(error),
        });
        return true;
      }
    },
    fail: async (input) => {
      await post("fail", input).catch(() => {});
    },
    result: async (body) => {
      await post("result", body);
    },
    materials: async (req) =>
      (await post("materials", req as unknown as Record<string, unknown>)) as unknown as WeeklyMaterialsPayload,
    freeze: async (body) => {
      await post("freeze", body);
    },
    checkpoint: async (body) => {
      await post("checkpoint", body);
    },
    publish: async (body) => {
      await post("publish", body);
    },
  };
}

function formatIssueTitle(weekStart: string, locale: SupportedLocale): string {
  switch (locale) {
    case "zh":
      return `开源软件周刊 · ${weekStart}`;
    case "ja":
      return `オープンソースソフトウェア週報 · ${weekStart}`;
    case "ko":
      return `오픈소스 소프트웨어 주간 요약 · ${weekStart}`;
    case "es":
      return `Resumen Semanal Open Source · ${weekStart}`;
    case "de":
      return `Open-Source-Wochenübersicht · ${weekStart}`;
    default:
      return `Open-Source Software Weekly · ${weekStart}`;
  }
}

export function reviewFailureCode(stage: string, error: unknown) {
  const prefix = "review_" + stage;
  if (!(error instanceof Error)) return prefix + "_error";
  if (error.name === "TimeoutError") return prefix + "_timeout";
  if (error.name === "ZodError") {
    const issues = (error as Error & { issues?: { path: unknown[] }[] }).issues;
    const field = issues?.[0]?.path[0];
    return prefix + "_schema" + (typeof field === "string" && /^[a-zA-Z]{1,30}$/.test(field) ? "_" + field : "");
  }
  const status = /^(?:weekly_api_result_|无法核验仓库公开状态 \()(\d{3})/.exec(error.message);
  if (status) return prefix + "_http_" + status[1];
  if (error.message.includes("JSON")) return prefix + "_json";
  return prefix + "_error";
}

export async function runOneWeeklyJob(
  opts: { siteUrl?: string; workerToken?: string; signal: AbortSignal },
): Promise<boolean> {
  const transport =
    opts.siteUrl && opts.workerToken
      ? createRemoteWeeklyTransport(opts.siteUrl, opts.workerToken)
      : createLocalWeeklyTransport();

  const job = await transport.claim(SUPPORTED_WEEKLY_KINDS);
  if (!job) return false;

  let reviewStage = "metadata";
  const leaseCtrl = new AbortController();
  const onOuterAbort = () => leaseCtrl.abort();
  opts.signal.addEventListener("abort", onOuterAbort, { once: true });
  const hbTimer = setInterval(() => {
    void transport.heartbeat(job.jobKey, job.runToken).then((ok) => {
      if (!ok) leaseCtrl.abort();
    });
  }, HEARTBEAT_INTERVAL_MS);
  hbTimer.unref?.();

  try {
    if (job.kind === "board") {
      const boardDay = String(job.payload.boardDay ?? "");
      const res = await fetchGithubTrendingDailyRss();
      if (!res.ok) {
        await transport.fail({
          key: job.jobKey,
          runToken: job.runToken,
          errorCode: res.reasonCode,
          retryAfterSeconds: res.retryAfterSeconds,
        });
        return true;
      }
      await transport.result({
        kind: "board",
        key: job.jobKey,
        runToken: job.runToken,
        boardDay,
        fetchedAt: res.fetchedAt,
        status: res.status,
        sourceUrl: res.sourceUrl,
        bodyHash: res.bodyHash,
        items: res.items.map((it) => ({ sourcePosition: it.sourcePosition, observedName: it.observedName })),
      });
      return true;
    }

    if (job.kind === "resolve") {
      const observedName = String(job.payload.observedName ?? "");
      const runId = String(job.payload.runId ?? "");
      const sourcePosition = Number(job.payload.sourcePosition ?? 0);
      const boardDay = String(job.payload.boardDay ?? "");
      const meta = await fetchGithubRepoApiMetadata(`https://github.com/${observedName}`);
      if (!meta.ok) {
        await transport.fail({
          key: job.jobKey,
          runToken: job.runToken,
          errorCode: meta.reason,
          retryAfterSeconds: meta.retryAfterSeconds,
        });
        return true;
      }
      await transport.result({
        kind: "resolve",
        key: job.jobKey,
        runToken: job.runToken,
        runId,
        sourcePosition,
        repoId: meta.data.repoId,
        fullName: meta.data.fullName,
        verifiedAt: meta.data.observedAt,
        publicVisible: !meta.data.disabled,
        archived: meta.data.archived,
        boardDay,
      });
      return true;
    }

    if (job.kind === "review") {
      const repoId = String(job.payload.repoId ?? "");
      const fullName = String(job.payload.fullName ?? "");
      const repoUrl = `https://github.com/${fullName}`;
      const meta = await fetchReviewMetadata(repoUrl, leaseCtrl.signal);
      if (!meta.ok) {
        await transport.fail({
          key: job.jobKey,
          runToken: job.runToken,
          errorCode: meta.reason,
          retryAfterSeconds: meta.retryAfterSeconds,
        });
        return true;
      }
      if (meta.data.repoId !== repoId || meta.data.archived || meta.data.disabled || meta.data.fork) {
        const evidenceHash = createHash("sha256")
          .update(JSON.stringify({ repoId, fullName: meta.data.fullName, archived: meta.data.archived, disabled: meta.data.disabled, fork: meta.data.fork, actualId: meta.data.repoId }))
          .digest("hex");
        reviewStage = "write";
        await transport.result({
          kind: "review",
          key: job.jobKey,
          runToken: job.runToken,
          repoId,
          fullName: meta.data.fullName,
          policyVersion: REVIEW_POLICY_VERSION,
          evidenceHash,
          decision: "rejected",
          reasonCodes: [
            meta.data.repoId !== repoId
              ? "repo_id_mismatch"
              : meta.data.archived
                ? "archived"
                : meta.data.fork
                  ? "fork"
                  : "disabled",
          ],
          facts: { archived: meta.data.archived, disabled: meta.data.disabled, fork: meta.data.fork },
          reviewerKind: "auto",
        });
        return true;
      }
      const [owner = "", repoName = ""] = meta.data.fullName.split("/");
      const fakeRepo = {
        id: Number(meta.data.repoId),
        fullName: meta.data.fullName,
        owner,
        name: repoName,
        htmlUrl: meta.data.htmlUrl,
        description: meta.data.description,
        homepage: meta.data.homepage,
        stars: meta.data.stars,
        language: meta.data.language,
        topics: meta.data.topics,
        licenseSpdx: meta.data.licenseSpdx,
        archived: meta.data.archived,
        disabled: meta.data.disabled,
        fork: meta.data.fork,
        isPrivate: false,
        visibility: "public",
        pushedAt: meta.data.pushedAt ?? "",
        defaultBranch: meta.data.defaultBranch || "HEAD",
        matchedBuckets: [] as string[],
      };
      reviewStage = "evidence";
      const clues = await inspectGithubRepoClues(fakeRepo);
      const { readme } = clues;
      const ingest = verifyRepoIngestEligibility({
        licenseSpdx: fakeRepo.licenseSpdx,
        homepage: fakeRepo.homepage,
        releasePackagesCount: clues.releasePackagesCount,
        rootFiles: clues.rootFiles,
        hasPackageJsonBin: clues.hasPackageJsonBin,
        hasPyprojectScripts: clues.hasPyprojectScripts,
        installClues: clues.installClues,
      });
      const cli = [
        clues.hasPackageJsonBin ? "package.json:bin" : "",
        clues.hasPyprojectScripts ? "pyproject:scripts" : "",
      ].filter(Boolean);
      const packages = clues.releasePackages.slice(0, 3).map(asset =>
        [asset.os, asset.arch, asset.format].filter(Boolean).join("-"));
      const validEvidenceIds = [
        ...(readme ? ["readme"] : []),
        ...(clues.releaseTag ? ["release"] : []),
        ...(clues.rootFiles.length ? ["root_files"] : []),
        ...(clues.installClues.packageManagers.length || cli.length ? ["install_clues"] : []),
        ...(fakeRepo.homepage ? ["homepage"] : []),
      ];
      const reviewInput = {
        fullName: fakeRepo.fullName,
        stars: fakeRepo.stars,
        language: fakeRepo.language,
        license: fakeRepo.licenseSpdx,
        homepage: fakeRepo.homepage,
        topics: fakeRepo.topics,
        description: fakeRepo.description,
        clues: [
          clues.releaseTag ? `Release ${clues.releaseTag}` : "No release",
          `packages=${clues.releasePackagesCount}`,
          packages.length ? "assets=" + packages.join(",") : "",
          cli.length ? "cli=" + cli.join(",") : "",
          clues.rootFiles.length ? `rootFiles=${clues.rootFiles.slice(0, 8).join(",")}` : "",
          clues.installClues.packageManagers.length ? `pkgMgr=${clues.installClues.packageManagers.join(",")}` : "",
        ].filter(Boolean).join(" / "),
        verifiedChannels: ingest.canIndex ? ingest.verifiedChannels : [],
        readme: reviewReadmeExcerpt(readme),
        evidenceIds: validEvidenceIds,
      };
      reviewStage = "model";
      const first = await reviewRepoAsSoftwareWithLocalModel(reviewInput);
      let aiReview = first;
      let utilityDecision = evaluateUtilityReviewDecision(first, validEvidenceIds, ingest.canIndex, readme);
      let supplementStatus = "skipped";
      const extra = first.verdict === "needs_review" && utilityDecision.decision === "needs_review" &&
        ingest.canIndex && !utilityDecision.reasonCodes.includes("license_restriction")
        ? supplementalEvidence(readme, clues.scriptNames ?? []) : "";
      if (extra && !leaseCtrl.signal.aborted) {
        const followup = supplementInput(reviewInput, extra);
        try {
          const second = await reviewRepoAsSoftwareWithLocalModel(followup);
          const approved = acceptSupplement(second, followup.evidenceIds, readme, ingest.verifiedChannels, extra, clues.scriptNames ?? []);
          supplementStatus = approved ? "approved" : "inconclusive";
          if (approved) {
            aiReview = second;
            utilityDecision = approved;
          }
        } catch {
          // Optional evidence must not invalidate a completed first pass.
          supplementStatus = "unavailable";
        }
      }
      const evidenceHash = createHash("sha256")
        .update(JSON.stringify({
          repoId: meta.data.repoId,
          fullName: meta.data.fullName,
          releaseTag: clues.releaseTag,
          rootFiles: clues.rootFiles,
          verifiedChannels: ingest.verifiedChannels,
          extra,
          cli,
          packages,
          license: meta.data.licenseSpdx,
          readmeHash: createHash("sha256").update(readme).digest("hex"),
          policyVersion: REVIEW_POLICY_VERSION,
        }))
        .digest("hex");
      reviewStage = "write";
      await transport.result({
        kind: "review",
        key: job.jobKey,
        runToken: job.runToken,
        repoId: meta.data.repoId,
        fullName: meta.data.fullName,
        policyVersion: REVIEW_POLICY_VERSION,
        evidenceHash,
        decision: utilityDecision.decision,
        reasonCodes: utilityDecision.reasonCodes,
        facts: {
          supplementStatus,
          initialReason: extra ? first.reason : undefined,
          verdict: aiReview.verdict,
          reason: aiReview.reason,
          rejectionBasis: aiReview.rejectionBasis,
          verifiedChannels: ingest.verifiedChannels,
          missingEvidence: ingest.reasons,
          cli,
          packages,
          softwareType: aiReview.softwareType,
          confidence: aiReview.confidence,
          canRunStandalone: aiReview.canRunStandalone,
          canIndex: ingest.canIndex,
          utilityEvidence: aiReview.utilityEvidence ?? null,
        },
        reviewerKind: "auto",
      });
      return true;
    }

    if (job.kind === "stars") {
      const repoId = String(job.payload.repoId ?? "");
      const sampleDay = String(job.payload.sampleDay ?? "");
      const starSignal =
        typeof AbortSignal.any === "function"
          ? AbortSignal.any([leaseCtrl.signal, AbortSignal.timeout(12_000)])
          : AbortSignal.timeout(12_000);
      const res = await fetch(`https://api.github.com/repositories/${encodeURIComponent(repoId)}`, {
        headers: {
          "User-Agent": "oss-index",
          Accept: "application/vnd.github+json",
          ...(process.env.GITHUB_TOKEN?.trim() ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN.trim()}` } : {}),
        },
        signal: starSignal,
      });
      if (!res.ok) {
        const rawRetryAfter = res.headers.get("retry-after")?.trim();
        const rawReset = res.headers.get("x-ratelimit-reset")?.trim();
        let retryAfterSeconds: number | undefined;
        if (rawRetryAfter && /^\d+$/.test(rawRetryAfter)) {
          retryAfterSeconds = Math.min(86_400, Number(rawRetryAfter));
        } else if (rawReset && /^\d+$/.test(rawReset)) {
          const delta = Math.ceil(Number(rawReset) - Date.now() / 1000);
          if (delta > 0) retryAfterSeconds = Math.min(86_400, delta);
        }
        void res.body?.cancel().catch(() => {});
        await transport.fail({
          key: job.jobKey,
          runToken: job.runToken,
          errorCode: res.status === 429 || res.status === 403 ? "rate_limited" : `http_${res.status}`,
          ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
        });
        return true;
      }
      const json = (await res.json()) as { id?: unknown; private?: unknown; stargazers_count?: unknown };
      if (String(json.id ?? "") !== repoId || json.private === true || typeof json.stargazers_count !== "number" || json.stargazers_count < 0) {
        await transport.fail({
          key: job.jobKey,
          runToken: job.runToken,
          errorCode: "invalid_star_snapshot",
          terminal: "failed",
        });
        return true;
      }
      await transport.result({
        kind: "stars",
        key: job.jobKey,
        runToken: job.runToken,
        repoId,
        sampleDay,
        stars: Math.floor(json.stargazers_count),
        sampledAt: new Date().toISOString(),
      });
      return true;
    }

    if (job.kind === "issue") {
      const weekStart = String(job.payload.weekStart ?? "");
      const mat = await transport.materials({ key: job.jobKey, runToken: job.runToken, weekStart });
      if (mat.coveredDays.length === 0) {
        await transport.fail({
          key: job.jobKey,
          runToken: job.runToken,
          errorCode: "no_covered_days",
          terminal: "no_material",
        });
        return true;
      }
      const mergedMap = new Map<number, Record<string, unknown>>();
      for (const b of mat.boardItems) {
        mergedMap.set(b.softwareId, {
          softwareId: b.softwareId,
          repoId: b.repoId,
          reviewId: b.reviewId,
          visibilityRevision: b.visibilityRevision,
          slug: b.slug,
          name: b.name,
          repositoryUrl: b.repositoryUrl,
          platform: b.platform,
          pushedAt: b.pushedAt,
          daysOnBoard: b.daysOnBoard,
          firstDay: b.firstDay,
          lastDay: b.lastDay,
          firstPos: b.firstPos,
          boardDays: b.boardDays,
          startStars: b.startStars,
          startSampledAt: b.startSampledAt,
          endStars: b.endStars,
          endSampledAt: b.endSampledAt,
          delta7d: b.delta7d,
          firstPublishedAt: b.firstPublishedAt,
          summaries: b.summaries,
        });
      }
      for (const n of mat.newItems) {
        if (mergedMap.has(n.softwareId)) continue;
        mergedMap.set(n.softwareId, {
          softwareId: n.softwareId,
          repoId: n.repoId,
          reviewId: n.reviewId,
          visibilityRevision: n.visibilityRevision,
          slug: n.slug,
          name: n.name,
          repositoryUrl: n.repositoryUrl,
          platform: n.platform,
          pushedAt: n.pushedAt,
          daysOnBoard: 0,
          firstDay: null,
          lastDay: null,
          firstPos: null,
          boardDays: [],
          startStars: null,
          startSampledAt: null,
          endStars: null,
          endSampledAt: null,
          delta7d: null,
          firstPublishedAt: n.firstPublishedAt,
          summaries: n.summaries,
        });
      }
      const boardSoftwareIds = mat.boardItems.map((i) => i.softwareId);
      const newSoftwareIds = mat.newItems.map((i) => i.softwareId);
      const growthSoftwareIds = mat.boardItems
        .filter((i) => i.delta7d !== null)
        .sort(
          (a, b) =>
            b.delta7d! - a.delta7d! ||
            (BigInt(a.repoId) < BigInt(b.repoId) ? -1 : BigInt(a.repoId) > BigInt(b.repoId) ? 1 : 0),
        )
        .map((i) => i.softwareId);
      const items = Array.from(mergedMap.values());
      const inputHash = computeWeeklyInputHash({
        weekStart,
        coveredDays: mat.coveredDays,
        missingDays: mat.missingDays,
        boardSoftwareIds,
        newSoftwareIds,
        growthSoftwareIds,
        promptVersion: WEEKLY_PROMPT_VERSION,
        templateVersion: WEEKLY_TEMPLATE_VERSION,
        items,
      });

      await transport.freeze({
        key: job.jobKey,
        runToken: job.runToken,
        weekStart,
        weekEnd: mat.weekEnd,
        snapshotAt: mat.snapshotAt,
        inputHash,
        promptVersion: WEEKLY_PROMPT_VERSION,
        templateVersion: WEEKLY_TEMPLATE_VERSION,
        coveredDays: mat.coveredDays,
        missingDays: mat.missingDays,
        sourceRunIds: mat.sourceRunIds,
        boardSoftwareIds,
        newSoftwareIds,
        growthSoftwareIds,
        items,
      });
      return true;
    }

    if (job.kind === "write") {
      const weekStart = String(job.payload.weekStart ?? "");
      const inputHash = String(job.payload.inputHash ?? "");
      const locale = String(job.payload.locale ?? "en") as SupportedLocale;
      const batch = Number(job.payload.batch ?? 0);
      const totalBatches = Number(job.payload.totalBatches ?? 1);
      const softwareIds = Array.isArray(job.payload.softwareIds) ? (job.payload.softwareIds as number[]) : [];

      if (!(SUPPORTED_LOCALES as readonly string[]).includes(locale)) {
        await transport.fail({ key: job.jobKey, runToken: job.runToken, errorCode: "invalid_locale", terminal: "failed" });
        return true;
      }

      const mat = await transport.materials({
        key: job.jobKey,
        runToken: job.runToken,
        weekStart,
        inputHash,
        locale,
        batch,
      });
      const byId = new Map<number, { name: string; platform: string; summary: string; daysOnBoard: number; delta7d: number | null; pushedAt: string | null }>();
      for (const b of mat.boardItems) {
        byId.set(b.softwareId, {
          name: b.name,
          platform: b.platform,
          summary: b.summaries[locale] || b.summaries.en || "",
          daysOnBoard: b.daysOnBoard,
          delta7d: b.delta7d,
          pushedAt: b.pushedAt,
        });
      }
      for (const n of mat.newItems) {
        if (!byId.has(n.softwareId)) {
          byId.set(n.softwareId, {
            name: n.name,
            platform: n.platform,
            summary: n.summaries[locale] || n.summaries.en || "",
            daysOnBoard: 0,
            delta7d: null,
            pushedAt: n.pushedAt,
          });
        }
      }

      const cards = softwareIds
        .map((id) => {
          const item = byId.get(id);
          return item ? { ref: `s${id}`, softwareId: id, ...item } : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .slice(0, WEEKLY_BATCH_SIZE);

      if (!cards.length) {
        await transport.checkpoint({
          key: job.jobKey,
          runToken: job.runToken,
          weekStart,
          inputHash,
          locale,
          batch,
          totalBatches,
          intro: "",
          cards: [],
          model: "",
          skippedEmpty: true,
        });
        return true;
      }

      const written = await generateWeeklyDraftBatch(
        { locale, weekStart, isFirstBatch: batch === 0, cards },
        { signal: leaseCtrl.signal },
      );
      if (!written.ok || !written.output) {
        if (leaseCtrl.signal.aborted && written.errorCode === "aborted") {
          return true;
        }
        await transport.fail({
          key: job.jobKey,
          runToken: job.runToken,
          errorCode: written.errorCode ?? "writer_failed",
          terminal: written.terminal,
          retryAfterSeconds: written.retryAfterSeconds,
          metrics: written.calls,
        });
        return true;
      }
      await transport.checkpoint({
        key: job.jobKey,
        runToken: job.runToken,
        weekStart,
        inputHash,
        locale,
        batch,
        totalBatches,
        intro: written.output.intro,
        cards: written.output.cards,
        model: written.model ?? "",
        skippedEmpty: false,
        metrics: written.calls,
      });
      return true;
    }

    if (job.kind === "publish") {
      const weekStart = String(job.payload.weekStart ?? "");
      const inputHash = String(job.payload.inputHash ?? "");
      const locale = String(job.payload.locale ?? "en") as SupportedLocale;
      await transport.publish({
        key: job.jobKey,
        runToken: job.runToken,
        weekStart,
        inputHash,
        locale,
        title: formatIssueTitle(weekStart, locale),
      });
      return true;
    }
  } catch (error) {
    workerLogger.warn("weekly", "weekly job execution failed", {
      jobKey: job.jobKey,
      kind: job.kind,
      error: error instanceof Error ? error.message : String(error),
    });
    if (!leaseCtrl.signal.aborted) {
      await transport.fail({
        key: job.jobKey,
        runToken: job.runToken,
        errorCode: job.kind === "review" ? reviewFailureCode(reviewStage, error) : "unexpected_error",
      });
    }
  } finally {
    clearInterval(hbTimer);
    opts.signal.removeEventListener("abort", onOuterAbort);
  }
  return true;
}
