import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { boolean, integer, jsonb, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";
import postgres from "postgres";
import type { MirrorVersions } from "@openpick/shared/software";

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
  pan123Url: text("pan123Url").notNull().default(""),
  xunleiUrl: text("xunleiUrl").notNull().default(""),
  mirrorVersions: jsonb("mirrorVersions").$type<MirrorVersions>().notNull().default({}),
  mirrorFolders: jsonb("mirrorFolders").$type<MirrorVersions>().notNull().default({}),
  sha256: text("sha256").notNull().default(""),
  readme: text("readme").notNull().default(""),
  aiSummary: text("aiSummary").notNull().default(""),
  readmeUpdatedAt: timestamp("readmeUpdatedAt", { withTimezone: true, mode: "string" }),
  aiSummaryUpdatedAt: timestamp("aiSummaryUpdatedAt", { withTimezone: true, mode: "string" }),
  aiSummaryModel: text("aiSummaryModel").notNull().default(""),
  stars: integer("stars").notNull().default(0),
  pushedAt: timestamp("pushedAt", { withTimezone: true, mode: "string" }),
  previewImageUrl: text("previewImageUrl").notNull().default(""),
  avatarUrl: text("avatarUrl").notNull().default(""),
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
    pan123Url: text("pan123Url").notNull().default(""),
    xunleiUrl: text("xunleiUrl").notNull().default(""),
    sha256: text("sha256").notNull().default(""),
    clickCount: integer("clickCount").notNull().default(0),
    updatedAt: timestamp("updatedAt", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  },
  (table) => [
    unique("software_packages_softwareId_version_fileName_key").on(table.softwareId, table.version, table.fileName),
  ],
);

let connection: ReturnType<typeof postgres> | undefined;
let database:
  | ReturnType<
      typeof drizzle<{
        tagsTable: typeof tagsTable;
        software: typeof software;
        softwarePackages: typeof softwarePackages;
      }>
    >
  | undefined;

export function pgClient() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  return (connection ??= postgres(url, { max: 5, idle_timeout: 20, connect_timeout: 5 }));
}

export function db() {
  return (database ??= drizzle(pgClient(), { schema: { tagsTable, software, softwarePackages } }));
}

export async function closeDb() {
  await connection?.end({ timeout: 5 });
  connection = undefined;
  database = undefined;
}
