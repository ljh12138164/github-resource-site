import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  bigint,
  boolean,
  customType,
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const pgBigintString = (name: string) =>
  customType<{ data: string; driverData: string | number | bigint }>({
    dataType: () => "bigint",
    fromDriver: (value) => String(value),
    toDriver: (value) => String(value),
  })(name);

const pgBigintStringArray = (name: string) =>
  customType<{ data: string[]; driverData: Array<string | number | bigint> }>({
    dataType: () => "bigint[]",
    fromDriver: (value) => (Array.isArray(value) ? value.map(String) : []),
    toDriver: (value) => value.map(String),
  })(name);
import postgres from "postgres";
import type { CollectionTranslations, SoftwareTranslations } from "@openpick/shared/software";

export const tagsTable = pgTable("tags", {
  id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
  name: text("name").notNull().unique(),
  sortOrder: integer("sort_order").notNull().default(100),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const githubRepositories = pgTable("github_repositories", {
  repoId: pgBigintString("repo_id").primaryKey(),
  fullName: text("full_name").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "string" }),
  watchThrough: date("watch_through", { mode: "string" }),
  autoBlockedAt: timestamp("auto_blocked_at", { withTimezone: true, mode: "string" }),
  autoBlockReason: text("auto_block_reason").notNull().default(""),
  firstPublishedAt: timestamp("first_published_at", { withTimezone: true, mode: "string" }),
  publicationKnown: boolean("publication_known").notNull().default(true),
  currentReviewId: pgBigintString("current_review_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const githubPathBans = pgTable("github_path_bans", {
  normalizedPath: text("normalized_path").primaryKey(),
  reason: text("reason").notNull().default(""),
  bannedAt: timestamp("banned_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const softwareReviews = pgTable(
  "software_reviews",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    repoId: pgBigintString("repo_id")
      .notNull()
      .references(() => githubRepositories.repoId, { onDelete: "cascade" }),
    policyVersion: text("policy_version").notNull(),
    evidenceHash: text("evidence_hash").notNull(),
    decision: text("decision").notNull(),
    reasonCodes: text("reason_codes").array().notNull().default(sql`'{}'::text[]`),
    facts: jsonb("facts").$type<Record<string, unknown>>().notNull().default({}),
    reviewerKind: text("reviewer_kind").notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [
    unique("software_reviews_repo_id_policy_version_evidence_hash_key").on(
      table.repoId,
      table.policyVersion,
      table.evidenceHash,
    ),
  ],
);

export const software = pgTable("software", {
  id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  summary: text("summary").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
  repositoryUrl: text("repositoryUrl").notNull(),
  license: text("license").notNull(),
  platform: text("platform").notNull(),
  version: text("version").notNull(),
  officialUrl: text("officialUrl").notNull(),
  sha256: text("sha256").notNull().default(""),
  readme: text("readme").notNull().default(""),
  aiSummary: text("aiSummary").notNull().default(""),
  readmeUpdatedAt: timestamp("readmeUpdatedAt", { withTimezone: true, mode: "string" }),
  aiSummaryUpdatedAt: timestamp("aiSummaryUpdatedAt", { withTimezone: true, mode: "string" }),
  aiSummaryModel: text("aiSummaryModel").notNull().default(""),
  releaseNotes: text("releaseNotes").notNull().default(""),
  releaseNotesSummary: text("releaseNotesSummary").notNull().default(""),
  releaseNotesVersion: text("releaseNotesVersion").notNull().default(""),
  releaseNotesUpdatedAt: timestamp("releaseNotesUpdatedAt", { withTimezone: true, mode: "string" }),
  stars: integer("stars").notNull().default(0),
  pushedAt: timestamp("pushedAt", { withTimezone: true, mode: "string" }),
  previewImageUrl: text("previewImageUrl").notNull().default(""),
  avatarUrl: text("avatarUrl").notNull().default(""),
  displayName: text("display_name").notNull().default(""),
  translations: jsonb("translations").$type<SoftwareTranslations>().notNull().default({}),
  published: boolean("published").notNull().default(false),
  clickCount: integer("clickCount").notNull().default(0),
  updatedAt: timestamp("updatedAt", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  githubRepoId: pgBigintString("github_repo_id").references(() => githubRepositories.repoId),
  firstPublishedAt: timestamp("first_published_at", { withTimezone: true, mode: "string" }),
  publicationKnown: boolean("publication_known").notNull().default(true),
  visibilityRevision: integer("visibility_revision").notNull().default(0),
  githubArchived: boolean("github_archived"),
  repoCheckedAt: timestamp("repo_checked_at", { withTimezone: true, mode: "string" }),
  releaseTag: text("release_tag"),
  releasePublishedAt: timestamp("release_published_at", { withTimezone: true, mode: "string" }),
  releaseCheckedAt: timestamp("release_checked_at", { withTimezone: true, mode: "string" }),
  packagesCheckedVersion: text("packages_checked_version"),
  packagesCheckedAt: timestamp("packages_checked_at", { withTimezone: true, mode: "string" }),
  supportedOs: text("supported_os").array(),
  uiModes: text("ui_modes").array(),
  uiSource: text("ui_source"),
  contentModifiedAt: timestamp("content_modified_at", { withTimezone: true, mode: "string" }),
});

export const softwarePackages = pgTable(
  "software_packages",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    softwareId: integer("softwareId")
      .notNull()
      .references(() => software.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
    os: text("os").notNull(),
    arch: text("arch").notNull().default(""),
    format: text("format").notNull().default(""),
    fileName: text("fileName").notNull(),
    sizeLabel: text("sizeLabel").notNull().default(""),
    officialUrl: text("officialUrl").notNull(),
    sha256: text("sha256").notNull().default(""),
    verifiedRepoUrl: text("verified_repo_url"),
    verifiedArch: text("verified_arch"),
    clickCount: integer("clickCount").notNull().default(0),
    updatedAt: timestamp("updatedAt", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [
    unique("software_packages_softwareId_version_fileName_key").on(table.softwareId, table.version, table.fileName),
  ],
);

export const softwareInstallChannels = pgTable(
  "software_install_channels",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    softwareId: integer("software_id")
      .notNull()
      .references(() => software.id, { onDelete: "cascade" }),
    manager: text("manager").notNull(),
    packageId: text("package_id").notNull(),
    bucketOrTap: text("bucket_or_tap").notNull().default(""),
    command: text("command").notNull(),
    verified: boolean("verified").notNull().default(false),
    verifyStatus: text("verify_status").notNull().default("unverified"),
    evidenceUrl: text("evidence_url").notNull().default(""),
    verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "string" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [
    unique("software_install_channels_software_id_manager_key").on(table.softwareId, table.manager),
  ],
);

export const softwareDailyClicks = pgTable(
  "software_daily_clicks",
  {
    softwareId: integer("software_id")
      .notNull()
      .references(() => software.id, { onDelete: "cascade" }),
    clickDate: date("click_date", { mode: "string" }).notNull().default(sql`CURRENT_DATE`),
    clicks: integer("clicks").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.softwareId, table.clickDate] })],
);

export const collections = pgTable("collections", {
  id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  subtitle: text("subtitle").notNull().default(""),
  description: text("description").notNull().default(""),
  kind: text("kind").notNull().default("collection"),
  replacesName: text("replaces_name").notNull().default(""),
  filterCategory: text("filter_category").notNull().default(""),
  filterTags: text("filter_tags").array().notNull().default(sql`'{}'::text[]`),
  featuredSlugs: text("featured_slugs").array().notNull().default(sql`'{}'::text[]`),
  sortOrder: integer("sort_order").notNull().default(100),
  published: boolean("published").notNull().default(true),
  translations: jsonb("translations").$type<CollectionTranslations>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const githubBoardRuns = pgTable(
  "github_board_runs",
  {
    id: bigint("id", { mode: "bigint" }).generatedAlwaysAsIdentity().primaryKey(),
    boardDay: date("board_day", { mode: "string" }).notNull(),
    attempt: integer("attempt").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
    status: text("status").notNull(),
    sourceUrl: text("source_url").notNull(),
    bodyHash: text("body_hash").notNull().default(""),
    reasonCode: text("reason_code").notNull().default(""),
  },
  (table) => [unique("github_board_runs_board_day_attempt_key").on(table.boardDay, table.attempt)],
);

export const githubBoardEntries = pgTable(
  "github_board_entries",
  {
    runId: pgBigintString("run_id")
      .notNull()
      .references(() => githubBoardRuns.id, { onDelete: "cascade" }),
    sourcePosition: integer("source_position").notNull(),
    observedName: text("observed_name").notNull(),
    repoId: pgBigintString("repo_id").references(() => githubRepositories.repoId, { onDelete: "set null" }),
    verifyStatus: text("verify_status").notNull().default("pending"),
    verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "string" }),
  },
  (table) => [primaryKey({ columns: [table.runId, table.sourcePosition] })],
);

export const githubStarDaily = pgTable(
  "github_star_daily",
  {
    repoId: pgBigintString("repo_id")
      .notNull()
      .references(() => githubRepositories.repoId, { onDelete: "cascade" }),
    sampleDay: date("sample_day", { mode: "string" }).notNull(),
    stars: pgBigintString("stars").notNull(),
    sampledAt: timestamp("sampled_at", { withTimezone: true, mode: "string" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.repoId, table.sampleDay] })],
);

export const weeklySchedulerState = pgTable("weekly_scheduler_state", {
  id: smallint("id").primaryKey(),
  lastCheckedMinute: timestamp("last_checked_minute", { withTimezone: true, mode: "string" }),
  boardEnabled: boolean("board_enabled").notNull().default(false),
  starsEnabled: boolean("stars_enabled").notNull().default(false),
  issueEnabled: boolean("issue_enabled").notNull().default(false),
  lastPollAt: timestamp("last_poll_at", { withTimezone: true, mode: "string" }),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const weeklyJobs = pgTable("weekly_jobs", {
  jobKey: text("job_key").primaryKey(),
  kind: text("kind").notNull(),
  status: text("status").notNull().default("queued"),
  dueAt: timestamp("due_at", { withTimezone: true, mode: "string" }).notNull(),
  deadline: timestamp("deadline", { withTimezone: true, mode: "string" }),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true, mode: "string" }).notNull(),
  attemptCount: integer("attempt_count").notNull().default(0),
  attemptLimit: integer("attempt_limit").notNull().default(3),
  runToken: uuid("run_token"),
  leaseUntil: timestamp("lease_until", { withTimezone: true, mode: "string" }),
  lastErrorCode: text("last_error_code").notNull().default(""),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const weeklyIssues = pgTable("weekly_issues", {
  weekStart: date("week_start", { mode: "string" }).primaryKey(),
  weekEnd: date("week_end", { mode: "string" }).notNull(),
  inputHash: text("input_hash").notNull(),
  snapshotAt: timestamp("snapshot_at", { withTimezone: true, mode: "string" }).notNull(),
  promptVersion: text("prompt_version").notNull(),
  templateVersion: text("template_version").notNull(),
  coveredDays: date("covered_days", { mode: "string" }).array().notNull().default(sql`'{}'::date[]`),
  missingDays: date("missing_days", { mode: "string" }).array().notNull().default(sql`'{}'::date[]`),
  sourceRunIds: pgBigintStringArray("source_run_ids").notNull().default(sql`'{}'::bigint[]`),
  boardSoftwareIds: integer("board_software_ids").array().notNull().default(sql`'{}'::integer[]`),
  newSoftwareIds: integer("new_software_ids").array().notNull().default(sql`'{}'::integer[]`),
  growthSoftwareIds: integer("growth_software_ids").array().notNull().default(sql`'{}'::integer[]`),
  status: text("status").notNull().default("frozen"),
  emptyReason: text("empty_reason").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

export const weeklyIssueItems = pgTable(
  "weekly_issue_items",
  {
    weekStart: date("week_start", { mode: "string" })
      .notNull()
      .references(() => weeklyIssues.weekStart, { onDelete: "cascade" }),
    softwareId: integer("software_id").notNull(),
    repoId: pgBigintString("repo_id").notNull(),
    reviewId: pgBigintString("review_id"),
    visibilityRevision: integer("visibility_revision").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    repositoryUrl: text("repository_url").notNull(),
    platform: text("platform").notNull().default(""),
    pushedAt: timestamp("pushed_at", { withTimezone: true, mode: "string" }),
    daysOnBoard: integer("days_on_board").notNull().default(0),
    firstDay: date("first_day", { mode: "string" }),
    lastDay: date("last_day", { mode: "string" }),
    firstPos: integer("first_pos"),
    boardDays: date("board_days", { mode: "string" }).array().notNull().default(sql`'{}'::date[]`),
    startStars: pgBigintString("start_stars"),
    startSampledAt: timestamp("start_sampled_at", { withTimezone: true, mode: "string" }),
    endStars: pgBigintString("end_stars"),
    endSampledAt: timestamp("end_sampled_at", { withTimezone: true, mode: "string" }),
    delta7d: pgBigintString("delta_7d"),
    firstPublishedAt: timestamp("first_published_at", { withTimezone: true, mode: "string" }),
    summaries: jsonb("summaries").$type<Record<string, string>>().notNull().default({}),
  },
  (table) => [primaryKey({ columns: [table.weekStart, table.softwareId] })],
);

export const weeklyIssueLocales = pgTable(
  "weekly_issue_locales",
  {
    weekStart: date("week_start", { mode: "string" })
      .notNull()
      .references(() => weeklyIssues.weekStart, { onDelete: "cascade" }),
    locale: text("locale").notNull(),
    inputHash: text("input_hash").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true, mode: "string" }).notNull(),
    title: text("title").notNull(),
    intro: text("intro").notNull(),
    cards: jsonb("cards").$type<Record<string, { summary: string; evidence: string[] }>>().notNull().default({}),
  },
  (table) => [primaryKey({ columns: [table.weekStart, table.locale] })],
);

export const weeklyDrafts = pgTable(
  "weekly_drafts",
  {
    weekStart: date("week_start", { mode: "string" })
      .notNull()
      .references(() => weeklyIssues.weekStart, { onDelete: "cascade" }),
    inputHash: text("input_hash").notNull(),
    locale: text("locale").notNull(),
    batch: integer("batch").notNull(),
    intro: text("intro").notNull().default(""),
    cards: jsonb("cards").$type<Array<{ ref: string; summary: string; evidence: string[] }>>().notNull().default([]),
    model: text("model").notNull().default(""),
    skippedEmpty: boolean("skipped_empty").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.weekStart, table.inputHash, table.locale, table.batch] })],
);

const schema = {
  tagsTable,
  githubRepositories,
  githubPathBans,
  softwareReviews,
  software,
  softwarePackages,
  softwareInstallChannels,
  softwareDailyClicks,
  collections,
  githubBoardRuns,
  githubBoardEntries,
  githubStarDaily,
  weeklySchedulerState,
  weeklyJobs,
  weeklyIssues,
  weeklyIssueItems,
  weeklyIssueLocales,
  weeklyDrafts,
};

let connection: ReturnType<typeof postgres> | undefined;
let database: ReturnType<typeof drizzle<typeof schema>> | undefined;

export function pgClient() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  const max = Math.max(1, Math.min(10, Number.parseInt(process.env.PG_POOL_MAX ?? "3", 10) || 3));
  return (connection ??= postgres(url, { max, idle_timeout: 20, connect_timeout: 5 }));
}

export function db() {
  return (database ??= drizzle(pgClient(), { schema }));
}

export async function closeDb() {
  await connection?.end({ timeout: 5 });
  connection = undefined;
  database = undefined;
}
