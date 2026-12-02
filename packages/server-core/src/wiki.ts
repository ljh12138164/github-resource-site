import { pgClient } from "./db.ts";

export interface WikiTarget {
  slug: string;
  revision: string;
  source: string;
}

export async function pendingWiki(limit: number, slug?: string): Promise<WikiTarget[]> {
  const sql = pgClient();
  return sql<WikiTarget[]>`SELECT slug, "wikiRevision" AS revision,
    concat_ws(E'\n', name, platform, category, array_to_string(tags, ' '), summary,
      left(description, 500), left("aiSummary", 600), left(readme, 500)) AS source
    FROM software WHERE published AND "wikiScenario" = ''
    ${slug ? sql`AND slug = ${slug}` : sql``}
    ORDER BY id LIMIT ${limit}`;
}

export async function saveWiki(slug: string, revision: string, scenario: string) {
  const rows = await pgClient()`UPDATE software SET "wikiScenario" = ${scenario}
    WHERE slug = ${slug} AND published AND "wikiRevision" = ${revision} AND "wikiScenario" = ''
    RETURNING id`;
  return rows.length > 0;
}

export async function getWiki(slug: string) {
  const [row] = await pgClient()`SELECT slug, name, summary, platform, tags,
    "wikiScenario" AS scenario, "aiSummary" AS body, "repositoryUrl" AS source
    FROM software WHERE slug = ${slug} AND published AND "wikiScenario" <> ''`;
  return row;
}
