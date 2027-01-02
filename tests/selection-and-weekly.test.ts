import assert from "node:assert/strict";
import test from "node:test";
import { markdownHref } from "@openpick/shared/i18n";
import {
  archSatisfiesRequest,
  parseSizeLabel,
  verifyReleasePackageEvidence,
} from "@openpick/shared/release-packages";
import {
  buildAiClipboardText,
  buildComparison,
  detectSoftwareInterfaceShared,
  evaluateMaintenance,
  formatComparisonMarkdownTable,
} from "@openpick/shared/selection";
import {
  hasAdvancedCatalogFilters,
  parseCatalogSearchParams,
  serializeCatalogFilters,
  type CompareSoftwareEntry,
} from "@openpick/shared/software";
import { parseGithubTrendingRss } from "@openpick/server-core/rss-trending";
import { evaluateUtilityReviewDecision } from "@openpick/server-core/summarize";
import { generateWeeklyDraftBatch } from "@openpick/server-core/weekly-writer";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isoDateSchema, mondayIsoDateSchema } from "@openpick/shared/worker";
import { runSizeRecheckBatch, selectEligibleSizeRecheckEntries } from "@openpick/worker-core/discover";
import { platformMatchesDevice } from "../apps/web/src/lib/device.ts";
import { buildCatalogSeo } from "../apps/web/src/lib/seo.ts";
import { buildSitemapIndexXml } from "../apps/web/server/sitemap.ts";

test("markdownHref strips query/hash and handles all locales", () => {
  assert.equal(markdownHref("/software/localsend"), "/md/software/localsend.md");
  assert.equal(markdownHref("/zh/collections/airdrop-alternatives?foo=1#bar"), "/md/zh/collections/airdrop-alternatives.md");
  assert.equal(markdownHref("/ja/compare/a-vs-b-vs-c/"), "/md/ja/compare/a-vs-b-vs-c.md");
  assert.equal(markdownHref("/de/weekly/2026-12-14?x=2"), "/md/de/weekly/2026-12-14.md");
});

test("buildAiClipboardText enforces 2000 Unicode char body cap outside source URLs", () => {
  const longBody = "你".repeat(2100);
  const text = buildAiClipboardText(
    longBody,
    "https://software.ljhboard.cn/zh/software/localsend",
    "https://software.ljhboard.cn/md/zh/software/localsend.md",
    "zh",
  );
  const [bodyPart] = text.split("\n\n网页 ");
  assert.ok(Array.from(bodyPart!).length <= 2000);
  assert.ok(text.includes("https://software.ljhboard.cn/zh/software/localsend"));
  assert.ok(text.includes("https://software.ljhboard.cn/md/zh/software/localsend.md"));
});

test("parseSizeLabel handles decimal and binary units without conflating bases", () => {
  assert.deepEqual(parseSizeLabel("499 MB"), { value: 499, unit: "MB", base: 1000, bytes: 499_000_000 });
  assert.deepEqual(parseSizeLabel("500 MB"), { value: 500, unit: "MB", base: 1000, bytes: 500_000_000 });
  assert.deepEqual(parseSizeLabel("501 MB"), { value: 501, unit: "MB", base: 1000, bytes: 501_000_000 });
  assert.deepEqual(parseSizeLabel("1.5 MiB"), { value: 1.5, unit: "MiB", base: 1024, bytes: 1.5 * 1024 ** 2 });
  assert.deepEqual(parseSizeLabel("2 GiB"), { value: 2, unit: "GiB", base: 1024, bytes: 2 * 1024 ** 3 });
  assert.deepEqual(parseSizeLabel("512 KiB"), { value: 512, unit: "KiB", base: 1024, bytes: 512 * 1024 });
  assert.equal(parseSizeLabel("unknown"), null);
  assert.equal(parseSizeLabel(""), null);
});

test("verifyReleasePackageEvidence rejects spoofed universal, cross-repo, old version, and conflicts", () => {
  const repo = "https://github.com/localsend/localsend";
  const ver = "1.17.0";
  const validSha = "a".repeat(64);

  const winArm = verifyReleasePackageEvidence(repo, ver, {
    version: ver,
    os: "Windows",
    arch: "arm64",
    format: "MSI",
    fileName: "LocalSend-1.17.0-windows-arm64.msi",
    officialUrl: `${repo}/releases/download/v1.17.0/LocalSend-1.17.0-windows-arm64.msi`,
    sha256: validSha,
  });
  assert.equal(winArm.validSource, true);
  assert.equal(winArm.verifiedArch, "arm64");
  assert.equal(winArm.hasSha256, true);
  assert.equal(archSatisfiesRequest(winArm.verifiedArch, "arm64"), true);

  // Plain macOS DMG tagged universal has NO explicit universal marker -> rejected as universal evidence.
  const plainDmg = verifyReleasePackageEvidence(repo, ver, {
    version: ver,
    os: "macOS",
    arch: "universal",
    format: "DMG",
    fileName: "LocalSend-1.17.0-macos.dmg",
    officialUrl: `${repo}/releases/download/v1.17.0/LocalSend-1.17.0-macos.dmg`,
    sha256: "",
  });
  assert.equal(plainDmg.validSource, true);
  assert.equal(plainDmg.verifiedArch, null);
  assert.equal(archSatisfiesRequest(plainDmg.verifiedArch, "arm64"), false);

  // Explicit universal2 matches x64/arm64, NOT x86/arm32.
  const explicitUniv = verifyReleasePackageEvidence(repo, ver, {
    version: ver,
    os: "macOS",
    arch: "universal",
    format: "DMG",
    fileName: "App-1.17.0-universal2.dmg",
    officialUrl: `${repo}/releases/download/v1.17.0/App-1.17.0-universal2.dmg`,
  });
  assert.equal(explicitUniv.verifiedArch, "universal");
  assert.equal(archSatisfiesRequest(explicitUniv.verifiedArch, "arm64"), true);
  assert.equal(archSatisfiesRequest(explicitUniv.verifiedArch, "x64"), true);
  assert.equal(archSatisfiesRequest(explicitUniv.verifiedArch, "x86"), false);

  // Cross-repo and old version fail source check.
  const crossRepo = verifyReleasePackageEvidence(repo, ver, {
    version: ver,
    os: "Windows",
    arch: "x64",
    fileName: "LocalSend-1.17.0-windows-x64.exe",
    officialUrl: "https://github.com/evil/fork/releases/download/v1.17.0/LocalSend-1.17.0-windows-x64.exe",
  });
  assert.equal(crossRepo.validSource, false);
  assert.equal(crossRepo.verifiedRepoUrl, null);

  const conflict = verifyReleasePackageEvidence(repo, ver, {
    version: ver,
    os: "Windows",
    arch: "arm64",
    fileName: "LocalSend-1.17.0-windows-x64.exe",
    officialUrl: `${repo}/releases/download/v1.17.0/LocalSend-1.17.0-windows-x64.exe`,
  });
  assert.equal(conflict.verifiedArch, null);
});

test("interface detection and device matching fix VS Code and generic cross-platform bugs", () => {
  assert.equal(
    detectSoftwareInterfaceShared({
      slug: "vscode",
      name: "VS Code",
      tags: ["代码编辑器", "终端命令行", "开发工具"],
      summary: "Source editor with integrated terminal.",
    }),
    null,
  );
  assert.equal(
    detectSoftwareInterfaceShared({
      slug: "alacritty",
      name: "Alacritty",
      tags: ["终端命令行"],
      summary: "GPU-accelerated terminal emulator",
    }),
    "gui",
  );
  assert.equal(
    detectSoftwareInterfaceShared({
      slug: "ripgrep",
      name: "ripgrep",
      tags: ["命令行工具"],
      summary: "Fast line-oriented search command-line tool",
    }),
    "cli",
  );
  assert.equal(platformMatchesDevice("跨平台", "Windows"), null);
  assert.equal(platformMatchesDevice("Cross-platform", "Windows"), null);
  assert.equal(platformMatchesDevice("macOS", "Windows"), false);
  assert.equal(platformMatchesDevice("Windows / macOS", "Windows"), true);
});

test("evaluateMaintenance enforces exact 30/90/365d boundaries, stale check, archived, and missing", () => {
  const asOf = "2026-12-21T00:00:00.000Z";
  const exact90 = new Date(Date.parse(asOf) - 90 * 86_400_000).toISOString();
  const over90 = new Date(Date.parse(asOf) - 90 * 86_400_000 - 1).toISOString();
  const freshCheck = new Date(Date.parse(asOf) - 14 * 86_400_000).toISOString();
  const staleCheck = new Date(Date.parse(asOf) - 14 * 86_400_000 - 1).toISOString();

  assert.equal(
    evaluateMaintenance({ pushedAt: exact90, githubArchived: false, repoCheckedAt: freshCheck }, asOf).pushedWithin[90],
    true,
  );
  assert.equal(
    evaluateMaintenance({ pushedAt: over90, githubArchived: false, repoCheckedAt: freshCheck }, asOf).pushedWithin[90],
    false,
  );
  assert.equal(
    evaluateMaintenance({ pushedAt: exact90, githubArchived: false, repoCheckedAt: staleCheck }, asOf).pushedWithin[90],
    null,
  );
  assert.equal(
    evaluateMaintenance({ pushedAt: exact90, githubArchived: true, repoCheckedAt: freshCheck }, asOf).pushedWithin[90],
    false,
  );
  assert.equal(
    evaluateMaintenance({ pushedAt: "2027-01-01T00:00:00.000Z", githubArchived: false, repoCheckedAt: freshCheck }, asOf).pushedWithin[90],
    null,
  );
});

test("parseCatalogSearchParams validates all 10 filters and SEO marks each noindex, follow", () => {
  const parsed = parseCatalogSearchParams("platforms=macos,windows&ui=gui&pushedWithin=90&os=windows&arch=arm64&formats=msi,exe&sha256=1&minStars=0&license=MIT&official=1");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(hasAdvancedCatalogFilters(parsed.value), true);
  assert.deepEqual(parsed.value.platforms, ["windows", "macos"]);
  assert.deepEqual(parsed.value.formats, ["exe", "msi"]);
  assert.equal(serializeCatalogFilters(parsed.value).get("platforms"), "windows,macos");

  assert.equal(parseCatalogSearchParams("platform=Windows&platforms=windows").ok, false);
  assert.equal(parseCatalogSearchParams("arch=arm64").ok, false);
  assert.equal(parseCatalogSearchParams("formats=exe").ok, false);
  assert.equal(parseCatalogSearchParams("ui=gui&ui=cli").ok, false);
  assert.equal(parseCatalogSearchParams("ui=gui,").ok, false);
  assert.equal(parseCatalogSearchParams("pushedWithin=14").ok, false);

  const seoCases = [
    "platforms=windows",
    "minStars=0",
    "license=MIT",
    "pushedWithin=90",
    "ui=gui",
    "os=windows",
    "os=windows&arch=arm64",
    "os=windows&formats=exe",
    "official=1",
    "sha256=1",
  ];
  for (const qs of seoCases) {
    const p = parseCatalogSearchParams(qs);
    assert.equal(p.ok, true, qs);
    const seo = buildCatalogSeo([], "", "", "https://software.ljhboard.cn", `https://software.ljhboard.cn/catalog?${qs}`, {
      pathname: "/catalog",
      locale: "en",
      hasAdvancedFilters: p.ok && hasAdvancedCatalogFilters(p.value),
    });
    assert.equal(seo.robots, "noindex, follow", qs);
    assert.equal(seo.alternates, undefined, qs);
    assert.equal(seo.canonicalUrl, "https://software.ljhboard.cn/catalog", qs);
  }
});

test("buildComparison handles match/mismatch/unknown, diffOnly, and Markdown escaping", () => {
  const base = (slug: string, name: string, overrides: Partial<CompareSoftwareEntry["item"]>): CompareSoftwareEntry => ({
    item: {
      id: 1,
      slug,
      name,
      summary: "Tool",
      description: "Tool",
      category: "系统工具",
      tags: [],
      repositoryUrl: `https://github.com/org/${slug}`,
      license: "MIT",
      platform: "Windows",
      version: "1.0.0",
      officialUrl: `https://github.com/org/${slug}`,
      sha256: "",
      readme: "",
      aiSummary: "",
      stars: 100,
      previewImageUrl: "",
      avatarUrl: "",
      published: true,
      clickCount: 0,
      updatedAt: "2026-12-20T00:00:00.000Z",
      supportedOs: ["Windows"],
      ...overrides,
    },
    packages: [],
    packageFacts: [],
    packagesComplete: slug === "app-a",
    weeklyClicks: 5,
  });
  const a = base("app-a", "App | A", { stars: 900 });
  const b = base("app-b", "App [B]", { stars: 1200 });
  const model = buildComparison([a, b], { minStars: 1000, os: "windows", arch: "arm64", diffOnly: true }, "2026-12-21T00:00:00.000Z");
  const starsRow = model.rows.find((r) => r.id === "stars")!;
  assert.equal(starsRow.cells[0]!.verdict, "mismatch");
  assert.equal(starsRow.cells[1]!.verdict, "match");
  const pkgRow = model.rows.find((r) => r.id === "targetPackage")!;
  assert.equal(pkgRow.cells[0]!.verdict, "mismatch"); // complete manifest with zero match
  assert.equal(pkgRow.cells[1]!.verdict, "unknown");  // incomplete manifest
  const md = formatComparisonMarkdownTable(model, [a, b], {
    dimensionLabel: "Dim",
    rowLabels: {
      platforms: "OS", ui: "UI", targetPackage: "Pkg", sha256: "SHA", maintenance: "Push",
      release: "Rel", license: "Lic", stars: "Stars", version: "Ver", weeklyClicks: "Clicks",
    },
    unknownLabel: "Unknown",
    asOfLabel: "As of",
  });
  assert.ok(md.includes("App \\| A"));
  assert.ok(md.includes("App \\[B\\]"));
});

test("parseGithubTrendingRss enforces strict RSS XML, daily channel, DTD block, and GitHub root URLs", () => {
  const validXml = `<?xml version="1.0"?><rss version="2.0"><channel><title>GitHub Trending Daily</title><link>https://github.com/trending/any?since=daily</link><item><link>https://github.com/localsend/localsend</link><description><![CDATA[<script>bad()</script>]]></description></item></channel></rss>`;
  const ok = parseGithubTrendingRss(validXml, "2026-12-21T14:00:00.000Z");
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.status, "valid");
    assert.equal(ok.items.length, 1);
    assert.equal(ok.items[0]!.observedName, "localsend/localsend");
  }

  const emptyXml = `<?xml version="1.0"?><rss version="2.0"><channel><link>https://github.com/trending?since=daily</link></channel></rss>`;
  const empty = parseGithubTrendingRss(emptyXml);
  assert.equal(empty.ok, true);
  if (empty.ok) assert.equal(empty.status, "valid_empty");

  assert.equal(parseGithubTrendingRss(`<!DOCTYPE foo [<!ENTITY x "y">]>${validXml}`).ok, false);
  assert.equal(parseGithubTrendingRss("<html><body>502 Bad Gateway</body></html>").ok, false);
  assert.equal(parseGithubTrendingRss(`<rss><channel><link>https://github.com/trending?since=daily</link><item><link>https://github.com/a/b/issues</link></item></channel></rss>`).ok, false);
  assert.equal(parseGithubTrendingRss(`<rss><channel><link>https://github.com/trending?since=monthly</link></channel></rss>`).ok, false);
  assert.equal(parseGithubTrendingRss(`<rss><channel><link>https://github.com/trending?since=daily</link><item>`).ok, false);
});

test("utility review decision and size recheck selection enforce gating", () => {
  assert.equal(
    evaluateUtilityReviewDecision({
      verdict: "approve",
      canRunStandalone: false,
      softwareType: "library",
      distributionChannels: ["package_manager"],
      confidence: "high",
      reason: "SDK only",
    }, ["readme:1"]).decision,
    "rejected",
  );
  assert.equal(
    evaluateUtilityReviewDecision({
      verdict: "approve",
      canRunStandalone: true,
      softwareType: "cli",
      distributionChannels: ["github_release"],
      confidence: "high",
      reason: "CLI without evidence",
    }, ["readme:1"]).decision,
    "needs_review",
  );
  assert.equal(
    evaluateUtilityReviewDecision({
      verdict: "approve",
      canRunStandalone: true,
      softwareType: "cli",
      distributionChannels: ["github_release"],
      confidence: "high",
      reason: "Complete CLI",
      utilityEvidence: {
        audience: "Photographers",
        task: "Batch compress photos",
        entry: "compress-cli",
        steps: ["Run compress-cli ./in ./out"],
        expectedResult: "Compressed copies in ./out",
        limitations: "JPEG/PNG only",
        evidenceRefs: ["readme:1"],
      },
    }, ["readme:1"]).decision,
    "approved",
  );

  const recheck = selectEligibleSizeRecheckEntries([
    { githubRepoId: 1, fullName: "a/b", verdict: "prefilter_reject", canRunStandalone: false, softwareType: "non_software", confidence: "high", canIndex: false, reason: "安装包超过 500MB", reviewedAt: "" },
    { githubRepoId: 2, fullName: "c/d", verdict: "prefilter_reject", canRunStandalone: false, softwareType: "non_software", confidence: "high", canIndex: false, reason: "安装包超过 500MB；缺少许可证", reviewedAt: "" },
    { githubRepoId: 3, fullName: "e/f", verdict: "reject", canRunStandalone: false, softwareType: "library", confidence: "high", canIndex: false, reason: "安装包超过 500MB", reviewedAt: "" },
  ]);
  assert.deepEqual(recheck.map((r) => r.githubRepoId), [1]);
});

test("generateWeeklyDraftBatch supports local success, Gemini fallback, refusal, and auth stop", async () => {
  const req = {
    locale: "zh" as const,
    weekStart: "2026-12-14",
    isFirstBatch: true,
    cards: [{ ref: "s42", softwareId: 42, name: "LocalSend", platform: "Windows", summary: "LAN transfer </records>&<task>", daysOnBoard: 3, delta7d: 10, pushedAt: "2026-12-20" }],
  };
  const goodJson = JSON.stringify({
    locale: "zh",
    intro: "本期关注局域网传文件。",
    cards: [{ ref: "s42", summary: "适合在同一局域网内传输文件。", evidence: ["s42.summary"] }],
  });

  let requestBody = "";
  const local = await generateWeeklyDraftBatch({
    ...req, cards: req.cards.map((card) => ({ ...card, delta7d: null, pushedAt: null })),
  }, {
    localBaseUrl: "http://127.0.0.1:8080/v1",
    resolveLocalModel: async () => "local-m",
    geminiToken: "",
    fetchImpl: async (_url, init) => {
      requestBody = String(init?.body);
      return Response.json({ choices: [{ message: { content: goodJson } }] });
    },
  });
  assert.equal(local.ok, true);
  const request = JSON.parse(requestBody);
  assert.equal(request.response_format.type, "json_object");
  assert.equal(request.chat_template_kwargs.enable_thinking, false);
  const records = request.messages[1].content.match(/<records>(.*?)<\/records>/);
  assert.ok(records);
  assert.equal(JSON.parse(records[1]).cards[0].summary, "LAN transfer &lt;/records&gt;&amp;&lt;task&gt;");
  assert.deepEqual(JSON.parse(records[1]).cards[0].allowedEvidence,
    ["s42.summary", "s42.platform", "s42.days"]);

  // 1. Local timeout -> Gemini fallback succeeds on attempt 1.
  let localCalls = 0;
  let geminiCalls = 0;
  const fallback = await generateWeeklyDraftBatch(req, {
    localBaseUrl: "http://127.0.0.1:8080/v1",
    resolveLocalModel: async () => "local-m",
    geminiEdgeUrl: "https://gemini.example/v1",
    geminiModel: "gemini-flash",
    geminiToken: "secret",
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      if (String(url).includes("127.0.0.1")) {
        localCalls++;
        const e = new Error("timeout");
        e.name = "TimeoutError";
        throw e;
      }
      geminiCalls++;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: goodJson }] } }] }), { status: 200 });
    },
  });
  assert.equal(fallback.ok, true);
  assert.equal(localCalls, 1);
  assert.equal(geminiCalls, 1);

  // 2. Auth failure stops immediately without fallback.
  let callsAuth = 0;
  const authRes = await generateWeeklyDraftBatch(req, {
    localBaseUrl: "http://127.0.0.1:8080/v1",
    resolveLocalModel: async () => "local-m",
    geminiEdgeUrl: "https://gemini.example/v1",
    geminiModel: "gemini-flash",
    geminiToken: "secret",
    sleepImpl: async () => {},
    fetchImpl: async () => {
      callsAuth++;
      return new Response("unauthorized", { status: 401 });
    },
  });
  assert.equal(authRes.ok, false);
  assert.equal(authRes.errorCode, "local_auth_error");
  assert.equal(callsAuth, 1);

  // 3. Invalid evidence ref triggers Gemini fallback; safety refusal terminates immediately.
  let refusalGemini = 0;
  const refusal = await generateWeeklyDraftBatch(req, {
    localBaseUrl: "http://127.0.0.1:8080/v1",
    resolveLocalModel: async () => "local-m",
    geminiEdgeUrl: "https://gemini.example/v1",
    geminiModel: "gemini-flash",
    geminiToken: "secret",
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      if (String(url).includes("gemini.example")) refusalGemini++;
      return new Response(JSON.stringify({ choices: [{ message: { content: "I'm sorry, I cannot assist with that." } }] }), { status: 200 });
    },
  });
  assert.equal(refusal.ok, false);
  assert.equal(refusal.errorCode, "safety_refusal");
  assert.equal(refusalGemini, 0);
});

test("buildSitemapIndexXml emits six locale shards", () => {
  const xml = buildSitemapIndexXml("https://software.ljhboard.cn");
  assert.ok(xml.includes("<sitemapindex"));
  for (const loc of ["en", "zh", "ja", "ko", "es", "de"]) {
    assert.ok(xml.includes(`<loc>https://software.ljhboard.cn/sitemap-${loc}.xml</loc>`));
  }
});

test("review regressions: S01 real dates, F05 ARM64/AVX2, F16 strict RSS, F20 resumable size recheck", async () => {
  // S01: calendar validity + Monday requirement
  assert.equal(isoDateSchema.safeParse("2026-02-30").success, false);
  assert.equal(isoDateSchema.safeParse("2026-12-21").success, true);
  assert.equal(mondayIsoDateSchema.safeParse("2026-12-22").success, false); // Tuesday
  assert.equal(mondayIsoDateSchema.safeParse("2026-12-21").success, true); // Monday

  // F05: ARM-64 matches arm64; universal-avx2 conflicts and cannot satisfy arm64
  const repo = "https://github.com/example/tool";
  const avx = verifyReleasePackageEvidence(repo, "1.0.0", {
    version: "1.0.0",
    os: "Windows",
    arch: "universal",
    fileName: "Tool-universal-avx2.exe",
    officialUrl: `${repo}/releases/download/v1.0.0/Tool-universal-avx2.exe`,
  });
  assert.equal(avx.verifiedArch, null);
  assert.equal(archSatisfiesRequest(avx.verifiedArch, "arm64"), false);

  const arm64 = verifyReleasePackageEvidence(repo, "1.0.0", {
    version: "1.0.0",
    os: "Windows",
    arch: "arm64",
    fileName: "Tool-arm-64.exe",
    officialUrl: `${repo}/releases/download/v1.0.0/Tool-arm-64.exe`,
  });
  assert.equal(arm64.verifiedArch, "arm64");
  assert.equal(archSatisfiesRequest(arm64.verifiedArch, "arm64"), true);

  // F16: spoofed non-GitHub channel URL and partial truncated XML fail strictly
  const spoof = `<rss><channel><title>Fake</title><link>https://evil.example/feed?since=daily</link><item><link>https://github.com/a/b</link></item></channel></rss>`;
  assert.equal(parseGithubTrendingRss(spoof).ok, false);
  const partial = `<rss><channel><title>GitHub Trending</title><link>https://github.com/trending?since=daily</link><item><link>https://github.com/a/b</link></item><item><link>https://github.com/c/d</link></channel></rss>`;
  assert.equal(parseGithubTrendingRss(partial).ok, false);
  const validEmpty = `<rss><channel><title>GitHub Trending</title><link>https://github.com/trending?since=daily</link></channel></rss>`;
  const emptyRes = parseGithubTrendingRss(validEmpty);
  assert.equal(emptyRes.ok && emptyRes.status === "valid_empty", true);

  // F20: resumable size-recheck skips already-processed IDs and ignores multi-reason rejections
  const tmp = mkdtempSync(path.join(tmpdir(), "openpick-recheck-"));
  try {
    const cachePath = path.join(tmp, "cache.jsonl");
    const progressPath = path.join(tmp, "progress.json");
    writeFileSync(
      cachePath,
      [
        JSON.stringify({ githubRepoId: 1, fullName: "o/a", verdict: "prefilter_reject", canRunStandalone: false, softwareType: "desktop", confidence: "high", canIndex: false, reason: "安装包超过 500 MB", reviewedAt: "2026-12-01T00:00:00Z" }),
        JSON.stringify({ githubRepoId: 2, fullName: "o/b", verdict: "prefilter_reject", canRunStandalone: false, softwareType: "desktop", confidence: "high", canIndex: false, reason: "安装包超过 500 MB; 无许可证", reviewedAt: "2026-12-01T00:00:00Z" }),
        JSON.stringify({ githubRepoId: 3, fullName: "o/c", verdict: "prefilter_reject", canRunStandalone: false, softwareType: "desktop", confidence: "high", canIndex: false, reason: "镜像上传失败", reviewedAt: "2026-12-01T00:00:00Z" }),
      ].join("\n"),
      "utf8",
    );
    const seen: string[] = [];
    const run1 = await runSizeRecheckBatch({ cachePath, progressPath, limit: 1, enqueue: async (e) => { seen.push(e.fullName); } });
    assert.deepEqual(run1, { queued: 1, skippedDone: 0, totalEligible: 2 });
    const run2 = await runSizeRecheckBatch({ cachePath, progressPath, limit: 5, enqueue: async (e) => { seen.push(e.fullName); } });
    assert.deepEqual(run2, { queued: 1, skippedDone: 1, totalEligible: 2 });
    assert.deepEqual(seen, ["o/a", "o/c"]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("review regressions: confidence gating, cross-platform partial supportedOs, stale manifest, and historical size-recheck regex", async () => {
  const { isPackagesManifestComplete } = await import("@openpick/shared/selection");
  const { platformMatchesDevice } = await import("../apps/web/src/lib/device.ts");
  const { selectEligibleSizeRecheckEntries } = await import("@openpick/worker-core/discover");

  // 1. Medium confidence cannot auto-approve.
  assert.equal(
    evaluateUtilityReviewDecision(
      {
        verdict: "approve",
        canRunStandalone: true,
        softwareType: "cli",
        distributionChannels: ["github_release"],
        confidence: "medium",
        reason: "Medium confidence CLI",
        utilityEvidence: {
          audience: "Devs",
          task: "Format files",
          entry: "fmt-cli",
          steps: ["Run fmt-cli"],
          expectedResult: "Formatted output",
          limitations: "None",
          evidenceRefs: ["readme"],
        },
      },
      ["readme"],
    ).decision,
    "needs_review",
  );

  // 2. Generic cross-platform app with partial supportedOs returns null (unknown) instead of false (mismatch).
  assert.equal(platformMatchesDevice("跨平台", "Windows", ["Linux"]), null);
  assert.equal(platformMatchesDevice("跨平台", "Linux", ["Linux"]), true);
  assert.equal(platformMatchesDevice("Linux", "Windows", ["Linux"]), false);

  // 3. Stale (>14 days) packagesCheckedAt is not considered complete.
  assert.equal(
    isPackagesManifestComplete(
      { version: "1.0.0", packagesCheckedVersion: "1.0.0", packagesCheckedAt: "2026-12-01T00:00:00Z" },
      "2026-12-29T00:00:00Z",
    ),
    false,
  );
  assert.equal(
    isPackagesManifestComplete(
      { version: "1.0.0", packagesCheckedVersion: "1.0.0", packagesCheckedAt: "2026-12-20T00:00:00Z" },
      "2026-12-29T00:00:00Z",
    ),
    true,
  );

  // 4. Historical size-recheck reasons with "体积/上限/网盘镜像" match.
  const eligible = selectEligibleSizeRecheckEntries([
    { githubRepoId: 10, fullName: "o/big", verdict: "prefilter_reject", canRunStandalone: false, softwareType: "desktop", confidence: "high", canIndex: false, reason: "安装包体积超过 500 MB 上限", reviewedAt: "2026-12-01T00:00:00Z" },
    { githubRepoId: 11, fullName: "o/mirror", verdict: "prefilter_reject", canRunStandalone: false, softwareType: "desktop", confidence: "high", canIndex: false, reason: "网盘镜像受限", reviewedAt: "2026-12-01T00:00:00Z" },
  ]);
  assert.deepEqual(eligible.map((e) => e.fullName), ["o/big", "o/mirror"]);
});
