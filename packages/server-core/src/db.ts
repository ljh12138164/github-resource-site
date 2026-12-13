import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { boolean, date, integer, jsonb, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import postgres from "postgres";
import type { CollectionTranslations, MirrorVersions, SoftwareTranslations } from "@openpick/shared/software";

export const tagsTable = pgTable("tags", {
  id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
  name: text("name").notNull().unique(),
  sortOrder: integer("sort_order").notNull().default(100),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
});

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
  baiduUrl: text("baiduUrl").notNull().default(""),
  baiduBlocked: boolean("baiduBlocked").notNull().default(false),
  baiduRejectedVersion: text("baiduRejectedVersion"),
  xunleiUrl: text("xunleiUrl").notNull().default(""),
  mirrorVersions: jsonb("mirrorVersions").$type<MirrorVersions>().notNull().default({}),
  mirrorFolders: jsonb("mirrorFolders").$type<MirrorVersions>().notNull().default({}),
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
    baiduUrl: text("baiduUrl").notNull().default(""),
    xunleiUrl: text("xunleiUrl").notNull().default(""),
    sha256: text("sha256").notNull().default(""),
    clickCount: integer("clickCount").notNull().default(0),
    updatedAt: timestamp("updatedAt", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [
    unique("software_packages_softwareId_version_fileName_key").on(table.softwareId, table.version, table.fileName),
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

let connection: ReturnType<typeof postgres> | undefined;
let database:
  | ReturnType<
      typeof drizzle<{
        tagsTable: typeof tagsTable;
        software: typeof software;
        softwarePackages: typeof softwarePackages;
        softwareDailyClicks: typeof softwareDailyClicks;
        collections: typeof collections;
      }>
    >
  | undefined;

export function pgClient() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  return (connection ??= postgres(url, { max: 5, idle_timeout: 20, connect_timeout: 5 }));
}

export function db() {
  return (database ??= drizzle(pgClient(), {
    schema: { tagsTable, software, softwarePackages, softwareDailyClicks, collections },
  }));
}

export async function closeDb() {
  await connection?.end({ timeout: 5 });
  connection = undefined;
  database = undefined;
}
