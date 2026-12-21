import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { closeDb, collections, db, software, softwarePackages } from "@openpick/server-core/db";
import { handlePublicMcp } from "../apps/web/server/public-mcp.ts";

test("public MCP tools return only published catalog data and bound upstream packages", async (t) => {
  const run = "mcp-fixture-" + Date.now();
  const live = run + "-published";
  const other = run + "-other";
  const hidden = run + "-draft";
  const group = run + "-collection";
  const draftGroup = run + "-hidden-collection";
  const repositoryUrl = "https://github.com/mcp-fixture/project";
  const publicOrigin = process.env.PUBLIC_URL;
  process.env.PUBLIC_URL = "https://software.example.test";
  t.after(async () => {
    try {
      await db().delete(collections).where(inArray(collections.slug, [group, draftGroup]));
      await db().delete(software).where(inArray(software.slug, [live, hidden, other]));
    } finally {
      if (publicOrigin === undefined) delete process.env.PUBLIC_URL;
      else process.env.PUBLIC_URL = publicOrigin;
      await closeDb();
    }
  });

  const base = {
    summary: "Unique test fixture " + run, description: "test description", category: "Test Category",
    repositoryUrl, license: "MIT", platform: "Windows", version: "v2.0.0", officialUrl: repositoryUrl + "/releases",
    readme: "must not be returned", aiSummaryModel: "model must not be returned", stars: 42,
  };
  const [row] = await db().insert(software).values([
    { ...base, slug: live, name: "Test Software", published: true, translations: { en: { summary: "English-" + run } } },
    { ...base, slug: other, name: "Other Test Software", stars: 3, license: "BSD-3-Clause", published: true },
    { ...base, slug: hidden, name: "Hidden Test Software", stars: 5000, published: false },
  ]).returning({ id: software.id });
  assert.ok(row);

  const asset = {
    softwareId: row.id, version: base.version, os: "Windows", arch: "x64",
    sizeLabel: "10 MB", format: "exe", sha256: "x",
  };
  await db().insert(softwarePackages).values([
    { ...asset, fileName: "setup.exe", officialUrl: repositoryUrl + "/releases/download/v2.0.0/setup.exe" },
    { ...asset, arch: "arm64", fileName: "other-arch.exe", officialUrl: repositoryUrl + "/releases/download/v2.0.0/other-arch.exe" },
    { ...asset, arch: "arm32", fileName: "arm32.exe", officialUrl: repositoryUrl + "/releases/download/v2.0.0/arm32.exe" },
    { ...asset, os: "macOS", arch: "universal", format: "DMG", fileName: "App.dmg", officialUrl: repositoryUrl + "/releases/download/v2.0.0/App.dmg" },
    { ...asset, version: "v1.0.0", fileName: "older.exe", officialUrl: repositoryUrl + "/releases/download/v1.0.0/older.exe" },
    { ...asset, fileName: "not-upstream.exe", officialUrl: "https://github.com/other/project/releases/download/v2.0.0/not-upstream.exe" },
  ]);

  await db().insert(collections).values([
    { slug: group, kind: "alternative", title: "Alternatives", replacesName: run, published: true, featuredSlugs: [hidden, live],
      translations: { en: { title: "English-" + run, subtitle: "Subtitle-" + run, replacesName: "Product-" + run } } },
    { slug: draftGroup, kind: "alternative", title: "Hidden Alternatives", replacesName: run, published: false, featuredSlugs: [live] },
  ]);

  async function call(name: string, args: Record<string, unknown>) {
    const response = await handlePublicMcp(new Request("https://software.example.test/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }));
    assert.equal(response.status, 200);
    const mime = response.headers.get("content-type") ?? "";
    const text = await response.text();
    const data = mime.includes("text/event-stream")
      ? text.split(/\r?\n/).find((line) => line.startsWith("data: "))?.slice(6)
      : text;
    assert.ok(data, text);
    const body = JSON.parse(data);
    assert.ok(!body.error, JSON.stringify(body));
    assert.ok(!body.result.isError, JSON.stringify(body));
    return body.result.structuredContent;
  }

  const search = await call("search_software", { q: run, platform: "Windows", license: "mit", minStars: 40, locale: "en", limit: 1 });
  assert.deepEqual(search.items.map((item: { slug: string }) => item.slug), [live]);
  assert.match(search.items[0].canonicalUrl, /^https:\/\/software\.example\.test\//);
  const detail = await call("get_software_detail", { slug: live });
  assert.equal(detail.item.stars, 42);
  assert.ok(!("readme" in detail.item));
  assert.ok(!("id" in detail.item));
  assert.ok(!("aiSummaryModel" in detail.item));
  assert.equal((await call("get_software_detail", { slug: hidden })).item, null);

  const alternatives = await call("find_alternatives", { q: run });
  assert.deepEqual(alternatives.collections.map((entry: { slug: string }) => entry.slug), [group]);
  assert.equal(alternatives.collections[0].markdownUrl, `https://software.example.test/md/collections/${group}.md`);
  assert.deepEqual(alternatives.collections[0].items.map((item: { slug: string }) => item.slug), [live]);

  const download = await call("get_download_package", { slug: live, os: "Windows", arch: "x64" });
  assert.equal(download.packages.length, 1);
  assert.equal(download.packages[0].fileName, "setup.exe");
  assert.equal(download.packages[0].sha256, null);
  assert.equal(download.upstreamReleasesUrl, repositoryUrl + "/releases");
  for (const arch of ["arm32", "arm"]) {
    const result = await call("get_download_package", { slug: live, os: "Windows", arch });
    assert.deepEqual(result.packages.map((pkg: { fileName: string }) => pkg.fileName), ["arm32.exe"]);
  }
  const unknownMac = await call("get_download_package", { slug: live, os: "macOS" });
  assert.equal(unknownMac.packages[0].architectureEvidence, "unknown");
  assert.deepEqual((await call("get_download_package", { slug: live, os: "macOS", arch: "arm64" })).packages, []);
  assert.deepEqual((await call("get_download_package", { slug: hidden, os: "Windows" })).packages, []);

  const compared = await call("compare_software", { slugs: [other, hidden, live] });
  assert.deepEqual(compared.items.map((item: { slug: string }) => item.slug), [other, live]);
  assert.deepEqual(compared.missingSlugs, [hidden]);
  assert.ok(!("markdownUrl" in compared));
  const pair = await call("compare_software", { slugs: [live, other], locale: "ja" });
  assert.equal(pair.markdownUrl, `https://software.example.test/md/ja/compare/${other}-vs-${live}.md`);
  const categories = await call("list_trending_or_categories", { view: "categories", limit: 20 });
  assert.ok(categories.categories.length <= 20);
  const foundCategory = categories.categories.find((entry: { category: string }) => entry.category === "Test Category");
  if (foundCategory) assert.equal(foundCategory.count, 2);
  const trending = await call("list_trending_or_categories", { view: "trending", limit: 1 });
  assert.equal(trending.items.length, 1);
  assert.notEqual(trending.items[0].slug, hidden);
  for (const item of [
    search.items[0], detail.item, alternatives.collections[0].items[0],
    download.item, ...compared.items, trending.items[0],
  ]) {
    assert.equal(item.markdownUrl, `https://software.example.test/md/software/${item.slug}.md`);
  }

  await t.test("Japanese search finds the displayed English summary", async () => {
    const q = "English-" + run;
    const result = await call("search_software", { q, locale: "ja" });
    assert.equal(result.items[0]?.summary, q);
    assert.deepEqual((await call("search_software", { q, locale: "zh" })).items, []);
  });
  await t.test("Japanese alternatives match English fallback fields", async () => {
    for (const prefix of ["English-", "Subtitle-", "Product-"]) {
      const result = await call("find_alternatives", { q: prefix + run, locale: "ja" });
      assert.equal(result.collections[0]?.slug, group);
    }
  });
  await t.test("product names and conflicting CPU markers do not prove universal support", async () => {
    const files = ["UniversalViewer-macOS-x64.dmg", "App-universal-x64.dmg", "App-universal.dmg"];
    await db().insert(softwarePackages).values(files.map((fileName) => ({
      ...asset, fileName, os: "macOS", arch: "universal", format: "DMG",
      officialUrl: repositoryUrl + "/releases/download/v2.0.0/" + fileName,
    })));
    const result = await call("get_download_package", { slug: live, os: "macOS", arch: "arm64" });
    assert.deepEqual(result.packages.map((pkg: { fileName: string }) => pkg.fileName), [files[2]]);
    const all = await call("get_download_package", { slug: live, os: "macOS" });
    assert.equal(all.packages.find((pkg: { fileName: string }) => pkg.fileName === files[0]).architectureEvidence, "unknown");
  });
  await db().update(software).set({ published: false }).where(eq(software.slug, live));
  assert.equal((await call("get_software_detail", { slug: live })).item, null);
});
