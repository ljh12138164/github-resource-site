import MiniSearch from "minisearch";
import { pgClient } from "@openpick/server-core/db";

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

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const common = new Set(["有什么", "可以", "软件", "工具", "哪些", "一个", "一款", "推荐", "适合", "帮", "找", "在", "用", "的", "能", "和", "我", "上", "吗", "请", "哪个"]);

function tokenize(text: string) {
  return [...segmenter.segment(text.normalize("NFKC"))]
    .filter(({ isWordLike, segment }) => isWordLike && !common.has(segment))
    .map(({ segment }) => segment);
}

export async function retrieveSoftware(question: string, previousQuestion = "") {
  const sources = await pgClient()<Source[]>`SELECT slug, name, left(summary, 200) AS summary, platform,
    tags, "wikiScenario" AS scenario, left("aiSummary", 900) AS body, "previewImageUrl"
    FROM software WHERE published`;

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

  const bySlug = new Map(sources.map((source) => [source.slug, source]));
  return [...scores].sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([slug]) => bySlug.get(slug)!);
}
