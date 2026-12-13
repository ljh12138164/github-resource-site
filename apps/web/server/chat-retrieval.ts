import MiniSearch from "minisearch";
import type { SupportedLocale } from "@openpick/shared/i18n";
import type { SoftwareTranslations } from "@openpick/shared/software";
import { pgClient } from "@openpick/server-core/db";
import { embedText, embeddingQuery, embeddingVersion } from "@openpick/server-core/embedding";
import { resolveLocalizedSummary } from "./catalog-queries.ts";

interface Source {
  slug: string;
  name: string;
  summary: string;
  platform: string;
  tags: string[];
  scenario: string;
  body: string;
  previewImageUrl: string;
  translations?: SoftwareTranslations;
}

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const common = new Set([
  "有什么", "可以", "软件", "工具", "哪些", "一个", "一款", "推荐", "适合", "帮", "找", "在", "用", "的", "能", "和", "我", "上", "吗", "请", "哪个",
  "what", "which", "best", "good", "for", "with", "and", "the", "a", "an", "to", "is", "are", "can", "open", "source", "opensource", "tool", "tools", "app", "apps", "software", "find", "me", "recommend", "like", "alternative",
]);

function tokenize(text: string) {
  return [...segmenter.segment(text.normalize("NFKC"))]
    .filter(({ isWordLike, segment }) => isWordLike && !common.has(segment))
    .map(({ segment }) => segment);
}

export function lexicalRanking(sources: Source[], question: string, previousQuestion = "") {
  const index = new MiniSearch<Source>({
    idField: "slug",
    fields: ["name", "slug", "scenario", "summary", "platform", "tags", "body"],
    tokenize,
    searchOptions: { boost: { name: 6, slug: 5, scenario: 3, summary: 2, platform: 2, tags: 2 } },
  });
  index.addAll(sources);
  const ranked = index.search(question);
  const scores = new Map(ranked.map(({ id, score }) => [id, score]));
  if (previousQuestion) {
    for (const { id, score } of index.search(previousQuestion).slice(0, 4)) {
      scores.set(id, (scores.get(id) ?? 0) + 0.4 * score);
    }
  }

  return [...scores].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([slug]) => String(slug));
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

let vectorCache: { time: number; rows: Map<string, Float32Array> } | undefined;
async function catalogVectors() {
  if (vectorCache && Date.now() - vectorCache.time < 30_000) return vectorCache.rows;
  const results = await pgClient()<Array<{ revision: string; bytes: Buffer }>>`
    SELECT "wikiRevision" AS revision, "wikiEmbedding" AS bytes FROM software
    WHERE published AND "wikiEmbeddingModel" = ${embeddingVersion} AND "wikiEmbedding" IS NOT NULL`;
  const rows = new Map(results.map(({ revision, bytes }) =>
    [revision, new Float32Array(Uint8Array.from(bytes).buffer)] as const));
  vectorCache = { time: Date.now(), rows };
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
) {
  const base = process.env.CHAT_EMBED_URL;
  const semantic = base ? Promise.all([
    embedText(base, embeddingQuery(question, previousQuestion), 1500),
    catalogVectors(),
  ]).catch(() => undefined) : undefined;
  const rawSources = await pgClient()<Array<Source & {
    revision: string;
    displayName: string;
    category: string;
    description: string;
  }>>`
    SELECT slug, name, display_name AS "displayName", category, left(description, 300) AS description,
      left(summary, 200) AS summary, platform, tags, "wikiScenario" AS scenario,
      left("aiSummary", 900) AS body, "previewImageUrl", "wikiRevision" AS revision, translations
    FROM software WHERE published ORDER BY id`;
  const sources = rawSources.map((row) => {
    const localizedSummary = resolveLocalizedSummary(row, locale);
    const localizedBody = row.translations?.[locale]?.aiSummary?.slice(0, 900) || row.body;
    return {
      ...row,
      name: row.displayName?.trim() || row.name,
      summary: localizedSummary,
      body: locale === "zh" ? localizedBody : `${row.translations?.[locale]?.summary || ""} ${row.description} ${localizedBody}`.trim(),
    };
  });
  // Let the embedding response settle before synchronous catalog tokenization.
  const match = await semantic;
  const lexical = lexicalRanking(sources, question, previousQuestion);
  let ranked = lexical;
  if (match) {
    const [query, vectors] = match;
    const candidates = sources.flatMap(({ slug, revision }) => {
      const vector = vectors.get(revision);
      return vector ? [{ slug, vector }] : [];
    });
    ranked = hybridRanking(lexical, semanticRanking(candidates, query));
    console.info("Software retrieval: hybrid", { vectors: candidates.length });
    const exact = sources.find((s) => [s.slug, s.name].some((v) => v.toLowerCase() === question.trim().toLowerCase()));
    if (exact) ranked = [exact.slug, ...ranked.filter((slug) => slug !== exact.slug)];
  }
  if (base && !match) console.warn("Software retrieval: lexical fallback");
  const bySlug = new Map(sources.map((source) => [source.slug, source]));
  return ranked.slice(0, 4).map((slug) => bySlug.get(slug)!);
}
