import { readdir, readFile } from "node:fs/promises";
import { db, pgClient, software, closeDb } from "@openpick/server-core/db";
import { softwareInput } from "@openpick/shared/software";

try {
  const client = pgClient();
  await client`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const files = (await readdir(new URL("../db/", import.meta.url)))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  await client.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(74188301)`;
    for (const file of files) {
      const migrationName = file.replace(/\.sql$/, "");
      const applied = await tx`SELECT name FROM schema_migrations WHERE name = ${migrationName}`;
      if (!applied.length) {
        await tx.unsafe(await readFile(new URL(`../db/${file}`, import.meta.url), "utf8"));
        await tx`INSERT INTO schema_migrations (name) VALUES (${migrationName})`;
      }
    }
  });
  const data = JSON.parse(await readFile(new URL("../db/seed.json", import.meta.url), "utf8"));
  for (const entry of data) {
    const item = softwareInput.parse(entry);
    await db().insert(software).values(item).onConflictDoNothing({ target: software.slug });
  }
  console.log(`Database ready; ${data.length} seed entries checked. Existing records preserved.`);
} finally { await closeDb(); }
