import MiniSearch from "minisearch";
import type { SupportedLocale } from "@openpick/shared/i18n";
import { pgClient } from "@openpick/server-core/db";
import { dimensions, embedText, embeddingQuery, embeddingVersion } from "@openpick/server-core/embedding";
import { getCatalogMetaGen, resolveLocalizedSummary } from "./catalog-queries.ts";

interface Source {
  slug: string;
  name: string;
  summary: string;
  platform: string;
  tags: string[];
  scenario: string;
  body: string;
  previewImageUrl: string;
}

interface RetrievedSource {
  slug: string;
  name: string;
  summary: string;
  platform: string;
  scenario: string;
  body: string;
  previewImageUrl: string;
  revision: string;
}

const CACHE_TTL_MS = 3 * 60_000;
const MAX_CACHED_LOCALES = 1;

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const common = new Set([
  "有什么", "可以", "软件", "工具", "哪些", "一个", "一款", "推荐", "适合", "帮", "找", "在", "用", "的", "能", "和", "我", "上", "吗", "请", "哪个",
  "what", "which", "best", "good", "for", "with", "and", "the", "a", "an", "to", "is", "are", "can", "open", "source", "opensource", "tool", "tools", "app", "apps", "software", "find", "me", "recommend", "like", "alternative",
]);

function tokenize(text: string) {
  return [...segmenter.segment(text.normalize("NFKC"))]
    .filter(({ isWordLike, segment }) => isWordLike && !common.has(segment.toLowerCase()))
    .map(({ segment }) => segment);
}

function buildLexicalIndex(sources: Source[]) {
  const index = new MiniSearch<Source>({
    idField: "slug",
    fields: ["name", "slug", "scenario", "summary", "platform", "tags", "body"],
    tokenize,
    searchOptions: { boost: { name: 6, slug: 5, scenario: 3, summary: 2, platform: 2, tags: 2 } },
  });
  index.addAll(sources);
  return index;
}

function searchLexicalIndex(index: MiniSearch<Source>, question: string, previousQuestion = "") {
  const ranked = index.search(question);
  const scores = new Map(ranked.map(({ id, score }) => [id, score]));
  if (previousQuestion) {
    for (const { id, score } of index.search(previousQuestion).slice(0, 4)) {
      scores.set(id, (scores.get(id) ?? 0) + 0.4 * score);
    }
  }

  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([slug]) => String(slug));
}

export function lexicalRanking(sources: Source[], question: string, previousQuestion = "") {
  return searchLexicalIndex(buildLexicalIndex(sources), question, previousQuestion);
}

export function hybridRanking(lexical: string[], semantic: string[]) {
  const scores = new Map<string, number>();
  for (const ranking of [lexical, semantic]) {
    ranking.slice(0, 20).forEach((slug, index) => {
      scores.set(slug, (scores.get(slug) ?? 0) + 1 / (61 + index));
    });
  }
  return [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)!);
}

interface CachedLocaleCatalog {
  gen: number;
  expires: number;
  index: MiniSearch<Source>;
  bySlug: Map<string, RetrievedSource>;
  exactLookup: Map<string, string>;
}

// ponytail: bounded 2-locale in-memory MiniSearch cache (single-instance ECS; move to Postgres FTS/pgvector past ~10k items)
const localeCatalogCache = new Map<SupportedLocale, CachedLocaleCatalog>();
const localeCatalogInflight = new Map<SupportedLocale, { gen: number; promise: Promise<CachedLocaleCatalog> }>();

async function loadLocaleCatalog(locale: SupportedLocale): Promise<CachedLocaleCatalog> {
  const now = Date.now();
  const gen = getCatalogMetaGen();
  const cached = localeCatalogCache.get(locale);
  if (cached && cached.gen === gen && cached.expires > now) {
    localeCatalogCache.delete(locale);
    localeCatalogCache.set(locale, cached);
    return cached;
  }
  const inflight = localeCatalogInflight.get(locale);
  if (inflight && inflight.gen === gen) return inflight.promise;

  const promise = (async () => {
    const rawSources = await pgClient()<Array<{
      slug: string;
      name: string;
      displayName: string;
      category: string;
      description: string;
      summary: string;
      platform: string;
      tags: string[];
      scenario: string;
      body: string;
      previewImageUrl: string;
      revision: string;
      localizedSummary: string | null;
      enSummary: string | null;
      localizedBody: string | null;
    }>>`
      SELECT slug, name, display_name AS "displayName", category, left(description, 300) AS description,
        left(summary, 200) AS summary, platform, tags, "wikiScenario" AS scenario,
        left("aiSummary", 900) AS body, "previewImageUrl", "wikiRevision" AS revision,
        left(translations -> ${locale} ->> 'summary', 200) AS "localizedSummary",
        left(translations -> 'en' ->> 'summary', 200) AS "enSummary",
        left(translations -> ${locale} ->> 'aiSummary', 900) AS "localizedBody"
      FROM software WHERE published ORDER BY id`;

    const indexSources: Source[] = [];
    const bySlug = new Map<string, RetrievedSource>();
    const exactLookup = new Map<string, string>();
    for (const row of rawSources) {
      const name = row.displayName?.trim() || row.name;
      const summary = resolveLocalizedSummary(row, locale);
      const localizedBody = row.localizedBody?.trim() || row.body;
      const body = locale === "zh"
        ? localizedBody
        : `${row.localizedSummary || ""} ${row.description} ${localizedBody}`.trim();
      indexSources.push({
        slug: row.slug,
        name,
        summary,
        platform: row.platform,
        tags: row.tags,
        scenario: row.scenario,
        body,
        previewImageUrl: row.previewImageUrl,
      });
      bySlug.set(row.slug, {
        slug: row.slug,
        name,
        summary,
        platform: row.platform,
        scenario: row.scenario,
        body: body.slice(0, 160),
        previewImageUrl: row.previewImageUrl,
        revision: row.revision,
      });
      const slugKey = row.slug.toLowerCase();
      if (!exactLookup.has(slugKey)) exactLookup.set(slugKey, row.slug);
      const nameKey = name.toLowerCase();
      if (!exactLookup.has(nameKey)) exactLookup.set(nameKey, row.slug);
    }

    const entry: CachedLocaleCatalog = {
      gen,
      expires: Date.now() + CACHE_TTL_MS,
      index: buildLexicalIndex(indexSources),
      bySlug,
      exactLookup,
    };
    if (getCatalogMetaGen() === gen) {
      localeCatalogCache.delete(locale);
      localeCatalogCache.set(locale, entry);
      while (localeCatalogCache.size > MAX_CACHED_LOCALES) {
        const oldest = localeCatalogCache.keys().next().value;
        if (oldest !== undefined) localeCatalogCache.delete(oldest);
      }
    }
    return entry;
  })().finally(() => {
    if (localeCatalogInflight.get(locale)?.promise === promise) {
      localeCatalogInflight.delete(locale);
    }
  });

  localeCatalogInflight.set(locale, { gen, promise });
  return promise;
}

let vectorCache: { gen: number; expires: number; rows: Map<string, Float32Array> } | undefined;
async function catalogVectors() {
  const gen = getCatalogMetaGen();
  if (vectorCache && vectorCache.gen === gen && vectorCache.expires > Date.now()) return vectorCache.rows;
  const results = await pgClient()<Array<{ revision: string; bytes: Buffer }>>`
    SELECT "wikiRevision" AS revision, "wikiEmbedding" AS bytes FROM software
    WHERE published AND "wikiEmbeddingModel" = ${embeddingVersion} AND "wikiEmbedding" IS NOT NULL`;
  const rows = new Map<string, Float32Array>();
  for (const { revision, bytes } of results) {
    if (bytes.byteLength !== dimensions * 4) continue;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    rows.set(revision, new Float32Array(copy.buffer));
  }
  if (getCatalogMetaGen() === gen) {
    vectorCache = { gen, expires: Date.now() + CACHE_TTL_MS, rows };
  }
  return rows;
}

export function semanticRanking(candidates: Array<{ slug: string; vector: Float32Array }>, query: Float32Array) {
  return candidates.map(({ slug, vector }) => {
    let score = 0;
    for (let i = 0; i < query.length; i++) score += query[i]! * vector[i]!;
    return { slug, score };
  }).sort((a, b) => b.score - a.score).slice(0, 20).map(({ slug }) => slug);
}

export async function retrieveSoftware(
  question: string,
  previousQuestion = "",
  locale: SupportedLocale = "zh",
  signal?: AbortSignal,
) {
  if (signal?.aborted) return [];
  const base = process.env.CHAT_EMBED_URL;
  const semantic = base ? Promise.all([
    embedText(base, embeddingQuery(question, previousQuestion), 1500),
    catalogVectors(),
  ]).catch(() => undefined) : undefined;
  const catalog = await loadLocaleCatalog(locale);
  if (signal?.aborted) return [];
  const match = await semantic;
  if (signal?.aborted) return [];
  const lexical = searchLexicalIndex(catalog.index, question, previousQuestion);
  let ranked = lexical;
  if (match) {
    const [query, vectors] = match;
    const candidates: Array<{ slug: string; vector: Float32Array }> = [];
    for (const { slug, revision } of catalog.bySlug.values()) {
      const vector = vectors.get(revision);
      if (vector) candidates.push({ slug, vector });
    }
    ranked = hybridRanking(lexical, semanticRanking(candidates, query));
    console.info("Software retrieval: hybrid", { vectors: candidates.length });
  }
  const exactSlug = catalog.exactLookup.get(question.trim().toLowerCase());
  if (exactSlug) ranked = [exactSlug, ...ranked.filter((slug) => slug !== exactSlug)];
  if (base && !match) console.warn("Software retrieval: lexical fallback");
  return ranked.slice(0, 4).map((slug) => catalog.bySlug.get(slug)!).filter(Boolean);
}
