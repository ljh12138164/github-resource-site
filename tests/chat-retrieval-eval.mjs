// Usage: node tests/chat-retrieval-eval.mjs <snapshot directory>
// UTF-8 catalog.gz and vectors.gz are gzipped JSONL, joined by slug and revision.
// queries.json holds base64 float32 query vectors in chat-retrieval-cases.json order.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { lexicalRanking, semanticRanking, hybridRanking } from "../apps/web/server/chat-retrieval.ts";

const root = process.argv[2];
const samples = JSON.parse(readFileSync(new URL("./chat-retrieval-cases.json", import.meta.url), "utf8"));
const lines = (file) => gunzipSync(readFileSync(join(root, file))).toString("utf8").trim().split("\n").map((line) => JSON.parse(line));
const unpack = (value) => new Float32Array(Uint8Array.from(Buffer.from(value, "base64")).buffer);
const catalog = lines("catalog.gz");
const vectors = new Map(lines("vectors.gz").map((row) => [row.slug, row]));
const queries = JSON.parse(readFileSync(join(root, "queries.json"), "utf8")).map(unpack);
const docs = (field) => catalog.map((row) => {
  const record = vectors.get(row.slug);
  if (record?.revision !== row.revision) throw new Error("Stale snapshot for " + row.slug);
  return { slug: row.slug, vector: unpack(record[field]) };
});
const rawDocs = docs("raw");
const wikiDocs = docs("wiki");
const counts = {};
for (const [i, [query, ...answers]] of samples.entries()) {
  if (answers.some((slug) => !vectors.has(slug))) throw new Error("Unknown expected slug: " + query);
  const lexical = lexicalRanking(catalog, query);
  const raw = semanticRanking(rawDocs, queries[i]);
  const wiki = semanticRanking(wikiDocs, queries[i]);
  const exact = catalog.find((row) => [row.name, row.slug].some((s) => s.toLowerCase() === query.trim().toLowerCase()));
  const fuse = (semantic) => {
    const ranking = hybridRanking(lexical, semantic);
    return exact ? [exact.slug, ...ranking.filter((s) => s !== exact.slug)] : ranking;
  };
  for (const [mode, rank] of Object.entries({ lexical, raw, wiki, hybridRaw: fuse(raw), hybridWiki: fuse(wiki) })) {
    const position = rank.slice(0, 4).findIndex((s) => answers.includes(s)) + 1;
    const entry = counts[mode] ??= { top1: 0, top4: 0, reciprocalRankAt4: 0 };
    entry.top1 += Number(position === 1);
    entry.top4 += Number(position > 0);
    entry.reciprocalRankAt4 += position ? 1 / position : 0;
  }
}
for (const results of Object.values(counts)) results.reciprocalRankAt4 /= samples.length;
console.log(JSON.stringify({ catalog: catalog.length, queries: samples.length, counts }, null, 2));
