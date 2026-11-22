import { and, asc, desc, eq, ilike, ne, or, sql } from "drizzle-orm";
import { PRESET_TAGS, type Software, type SoftwareListItem, type SoftwarePackage } from "../shared/software.ts";
import { selectPreferredPackages } from "../shared/mirror-packages.ts";
import { db, software, softwarePackages, tagsTable } from "./db.ts";

export function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export async function queryCategoryCounts(): Promise<Array<{ name: string; count: number }>> {
  return db()
    .select({ name: software.category, count: sql<number>`count(*)::int` })
    .from(software)
    .where(eq(software.published, true))
    .groupBy(software.category)
    .orderBy(asc(software.category));
}

export async function queryTagCounts(): Promise<Array<{ name: string; count: number }>> {
  const dictRows = await db()
    .select({ name: tagsTable.name, sortOrder: tagsTable.sortOrder })
    .from(tagsTable)
    .orderBy(asc(tagsTable.sortOrder), asc(tagsTable.id));
  const pubRows = await db()
    .select({ tags: software.tags })
    .from(software)
    .where(eq(software.published, true));

  const counts = new Map<string, number>();
  for (const d of dictRows) counts.set(d.name, 0);
  for (const p of PRESET_TAGS) if (!counts.has(p)) counts.set(p, 0);
  for (const row of pubRows) {
    for (const t of row.tags ?? []) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
}

export interface PublishedSoftwareFilters {
  q?: string;
  category?: string;
  tag?: string;
  platform?: string;
  mirror?: string;
  sort?: "default" | "updated" | "clicks";
}

const softwareListFields = {
  slug: software.slug,
  name: software.name,
  summary: software.summary,
  category: software.category,
  tags: software.tags,
  repositoryUrl: software.repositoryUrl,
  version: software.version,
  license: software.license,
  clickCount: software.clickCount,
};

export async function queryPublishedSoftware(filters: PublishedSoftwareFilters = {}): Promise<SoftwareListItem[]> {
  const { q = "", category = "", tag = "", platform = "", mirror = "", sort = "default" } = filters;
  const conditions = [eq(software.published, true)];
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    conditions.push(
      or(
        ilike(software.name, pattern),
        ilike(software.summary, pattern),
        ilike(software.category, pattern),
        ilike(software.platform, pattern),
        sql`array_to_string(${software.tags}, ' ') ILIKE ${pattern}`,
      )!,
    );
  }
  if (category) conditions.push(eq(software.category, category));
  if (tag) conditions.push(sql`${software.tags} @> ARRAY[${tag}]::text[]`);
  if (platform) conditions.push(ilike(software.platform, `%${escapeLike(platform)}%`));
  if (mirror === "baidu") conditions.push(sql`${software.baiduUrl} <> ''`);
  if (mirror === "pan123") conditions.push(sql`${software.pan123Url} <> ''`);

  const orderBy =
    sort === "clicks"
      ? [desc(software.clickCount), asc(software.id)]
      : sort === "updated"
        ? [desc(software.updatedAt), asc(software.id)]
        : [asc(software.id)];

  return db()
    .select(softwareListFields)
    .from(software)
    .where(and(...conditions))
    .orderBy(...orderBy)
    .limit(100);
}

export async function querySoftwareDetail(
  slug: string,
): Promise<{ item: Software; packages: SoftwarePackage[] } | null> {
  const [item] = await db()
    .select()
    .from(software)
    .where(and(eq(software.slug, slug), eq(software.published, true)));
  if (!item) return null;
  const packages = await db()
    .select()
    .from(softwarePackages)
    .where(eq(softwarePackages.softwareId, item.id))
    .orderBy(asc(softwarePackages.os), asc(softwarePackages.arch), asc(softwarePackages.fileName));
  return { item, packages: selectPreferredPackages(packages) };
}

export async function queryRelatedSoftware(item: Software, limit = 3): Promise<SoftwareListItem[]> {
  const rows = await db()
    .select(softwareListFields)
    .from(software)
    .where(and(eq(software.published, true), ne(software.slug, item.slug)))
    .orderBy(asc(software.id))
    .limit(100);
  const sameCat = rows.filter((entry) => entry.category === item.category);
  const others = rows.filter((entry) => entry.category !== item.category);
  return [...sameCat, ...others].slice(0, limit);
}
