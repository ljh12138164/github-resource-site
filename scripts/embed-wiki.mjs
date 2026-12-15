import { closeDb } from "@openpick/server-core/db";
import { embedText } from "@openpick/server-core/embedding";
import { flushPhoenixTraces } from "@openpick/server-core/phoenix-trace";
import { pendingEmbeddings, saveEmbedding } from "@openpick/server-core/wiki";

const base = process.env.EMBED_URL;
if (!base) throw new Error("Configure EMBED_URL before running the embedding backfill");
try {
  let saved = 0;
  while (true) {
    const batch = await pendingEmbeddings(20);
    if (!batch.length) break;
    for (const { slug, revision, source } of batch) {
      const values = await embedText(base, source, 15_000);
      if (await saveEmbedding(slug, revision, Array.from(values))) saved++;
    }
  }
  console.log(`Saved ${saved} software embeddings`);
} finally {
  await flushPhoenixTraces();
  await closeDb();
}
