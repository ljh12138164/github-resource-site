import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALTERNATIVE_RANK_VERSION,
  rankAlternativeCandidates,
  type AlternativeCandidateInput,
} from "../apps/web/server/catalog-queries.ts";

import { reviewPairs } from "../packages/worker-core/src/alternative-review.ts";

it("isolates each pair and requires agreement in a second context", async (t) => {
  const calls: string[] = [];
  const answers = ["NO", "YES", "NO", "YES", "YES", "unexpected"];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)).messages[1].content);
    return Response.json({ choices: [{ message: { content: answers.shift() } }] });
  });
  const cases = [
    { source: 1, target: 2, original: "first", candidate: "second" },
    { source: 3, target: 4, original: "third", candidate: "fourth" },
    { source: 5, target: 6, original: "fifth", candidate: "sixth" },
  ];
  const run = () => reviewPairs(cases, "http://127.0.0.1:8081/v1", "");
  const results = await run();
  assert.equal(calls.length, 5);
  assert.ok(!calls[0]!.includes("third"));
  assert.ok(calls[2]!.startsWith("B: fourth"));
  assert.deepEqual(results.map(x => x.decision), ["different", "partial", "same"]);
  await assert.rejects(run());
});

import { sharedTask, inferredTask, inferTasks } from "../apps/web/server/alternative-tasks.ts";
import { alternativeTargets } from "../apps/web/server/catalog-queries.ts";

it("recalls primary tasks across categories without crossing platforms or including the source", () => {
  const a = { id: 1, slug: "zephyr", name: "Z", category: "a", platform: "Windows", stars: 1 };
  const b = { ...a, id: 2, slug: "v2rayn", name: "V", category: "b" };
  assert.deepEqual(alternativeTargets(a, [a, b]), [2]);
  assert.equal(sharedTask({ ...a, slug: "yt-dlp" }, { ...b, slug: "youtube-dl-gui" }), undefined);
  assert.ok(sharedTask({ ...a, slug: "youtube-dl-gui" }, { ...b, slug: "yt-dlp" }));
  assert.equal(sharedTask({ ...a, slug: "terminal" }, { ...b, slug: "ghostty" }), undefined);
  assert.equal(sharedTask(a, { ...b, supportedOs: ["Android"] }), undefined);
  assert.equal(sharedTask(a, { ...b, slug: "frp" }), undefined);
});

it("never approves curated peers after a negative task vote", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ choices: [{ message: { content: "NO" } }] }));
  const [result] = await reviewPairs([{ source: 1, target: 2, original: "A", candidate: "B", task: "edit" }],
    "http://localhost:8081/v1", "");
  assert.equal(result?.decision, "different");
});

const maigret: AlternativeCandidateInput = {
  slug: "maigret",
  name: "Maigret",
  category: "网络工具",
  tags: ["数据采集", "安全与密码", "渗透测试"],
  platform: "Windows",
  summary: "Collect a dossier on a person by username from thousands of sites (OSINT)",
  description: "开源账号信息收集 OSINT 工具",
  stars: 42163,
};

const dnsChanger: AlternativeCandidateInput = {
  slug: "dnschanger-desktop",
  name: "DNS Changer",
  category: "网络工具",
  tags: ["网络工具", "系统工具"],
  platform: "Windows / macOS / Linux",
  summary: "Change DNS servers quickly on desktop",
  description: "一键切换桌面端 DNS 服务器与域名解析配置",
  stars: 1378,
};

const dnsPeer: AlternativeCandidateInput = {
  slug: "nextdns-cli",
  name: "NextDNS CLI",
  category: "网络工具",
  tags: ["网络工具", "DNS"],
  platform: "Windows / macOS / Linux",
  summary: "Encrypted DNS resolver and nameserver switcher client",
  description: "加密 DNS 解析客户端",
  stars: 3800,
};

const stratusRedTeam: AlternativeCandidateInput = {
  slug: "stratus-red-team",
  name: "Stratus Red Team",
  category: "安全工具",
  tags: ["渗透测试"],
  platform: "Windows / macOS / Linux",
  summary: "Granular adversarial emulation techniques for AWS, Azure, GCP and Kubernetes",
  description: "云安全红队攻击模拟工具，基于 Terraform 执行云端安全演练",
  stars: 2482,
};

const cloudRedTeamPeer: AlternativeCandidateInput = {
  slug: "atomic-red-team-cloud",
  name: "Cloud Attack Emulation",
  category: "安全工具",
  tags: ["渗透测试"],
  platform: "macOS / Linux",
  summary: "Cloud security attack simulation tests for AWS and Kubernetes",
  description: "针对 AWS 与 Kubernetes 的云安全红队攻击模拟测试库",
  stars: 1900,
};

describe(`alternative ranking (${ALTERNATIVE_RANK_VERSION})`, () => {
  it("never recommends maigret for dnschanger-desktop or stratus-red-team", () => {
    const dnsRanked = rankAlternativeCandidates(dnsChanger, [maigret, dnsPeer]);
    assert.deepEqual(
      dnsRanked.map((r) => r.entry.slug),
      ["nextdns-cli"],
    );
    assert.ok(dnsRanked[0]?.reasonCodes.includes("subdomain:dns"));

    const redTeamRanked = rankAlternativeCandidates(stratusRedTeam, [maigret, cloudRedTeamPeer]);
    assert.deepEqual(
      redTeamRanked.map((r) => r.entry.slug),
      ["atomic-red-team-cloud"],
    );
  });

  it("returns empty array instead of padding with unrelated high-star apps", () => {
    const ranked = rankAlternativeCandidates(dnsChanger, [maigret]);
    assert.equal(ranked.length, 0);
  });

  it("filters strictly by requested platform", () => {
    const winOnly = rankAlternativeCandidates(stratusRedTeam, [maigret, cloudRedTeamPeer], {
      platform: "windows",
    });
    assert.equal(winOnly.length, 0);

    const linuxOnly = rankAlternativeCandidates(stratusRedTeam, [maigret, cloudRedTeamPeer], {
      platform: "linux",
    });
    assert.deepEqual(
      linuxOnly.map((r) => r.entry.slug),
      ["atomic-red-team-cloud"],
    );
  });
});

it("does not mistake Darwin for Windows and respects supportedOs", () => {
  const darwin = { ...dnsPeer, platform: "Darwin" };
  const windows = { ...dnsPeer, platform: "Windows / macOS", supportedOs: ["macOS"] };
  for (const candidate of [darwin, windows]) {
    assert.equal(rankAlternativeCandidates(dnsChanger, [candidate], { platform: "windows" }).length, 0);
    assert.equal(rankAlternativeCandidates(dnsChanger, [candidate], { platform: "macos" }).length, 1);
  }
});

it("keeps a relevant low-star peer behind 201 unrelated candidates", () => {
  const noise = Array.from({length: 201}, (_, i) => ({ ...maigret, slug: "noise-" + i }));
  const result = rankAlternativeCandidates(dnsChanger, [...noise, { ...dnsPeer, stars: 0 }], {limit: 1});
  assert.equal(result[0]?.entry.slug, dnsPeer.slug);
});

it("requires a common use case beyond AI, local models, CLI or hosting", () => {
  const base = { ...dnsChanger, category: "AI 工具", platform: "Windows", description: "" };
  const image = { ...base, name: "ComfyUI", slug: "comfyui", summary: "生成图像、视频", description: "open source processing engine", tags: ["AI 工具", "本地大模型"] };
  const retrieval = { ...base, name: "RAGFlow", slug: "ragflow", summary: "文档检索", description: "open source processing engine", tags: ["AI 工具", "笔记与知识库", "本地大模型"] };
  const peer = { ...image, name: "SD", slug: "sd", summary: "文生图和图生图" };
  assert.deepEqual(rankAlternativeCandidates(image, [retrieval, peer]).map(r => r.entry.slug), ["sd"]);
  const desktop = { ...base, name: "Remote", slug: "remote", summary: "远程桌面", tags: ["远程控制", "命令行工具"] };
  const chat = { ...base, name: "Chat", slug: "chat", summary: "远程桌面消息通知", tags: ["命令行工具", "即时通讯"] };
  assert.deepEqual(rankAlternativeCandidates(desktop, [chat]), []);
});

it("recalls unseen software from review evidence with platform and task guards", () => {
  const a = { slug: "new-reader", platform: "Windows", keys: inferTasks({ slug: "new-reader", evidence: "阅读 EPUB 文件" }) };
  const b = { slug: "other-reader", platform: "Windows", keys: inferTasks({ slug: "other-reader", summary: "电子书阅读器" }) };
  assert.equal(inferredTask(a,b), "auto:阅读电子书");
  assert.equal(inferredTask(a,{ ...b, platform: "Android" }), undefined);
  assert.equal(inferredTask(a,a), undefined);
  assert.deepEqual(inferTasks({ slug: "server", summary: "自托管音乐服务器，播放本地音乐" }), []);
});

import { validateLocalizedSummaryQuality } from "../packages/server-core/src/summarize.ts";

describe("localized summary quality gate (S03)", () => {
  it("rejects leaked Chinese prose in en/es/de/ko while allowing ja and code/brand names", () => {
    assert.equal(
      validateLocalizedSummaryQuality(
        { oneLineSummary: "Fast proxy client", aiSummary: "Supports return-path线路 and routing." },
        "en",
        "Clash",
      ),
      "unexpected_cjk_leak",
    );
    assert.equal(
      validateLocalizedSummaryQuality(
        { oneLineSummary: "Herramienta rápida", aiSummary: "Soporta 中文测试 en redes locales." },
        "es",
        "Tool",
      ),
      "unexpected_cjk_leak",
    );
    assert.equal(
      validateLocalizedSummaryQuality(
        { oneLineSummary: "Fast local note app", aiSummary: "Maintained by 软架 with `中文代码` examples." },
        "en",
        "软架",
      ),
      null,
    );
    assert.equal(
      validateLocalizedSummaryQuality(
        { oneLineSummary: "高速なローカルファイル転送ツール", aiSummary: "Windows と macOS に対応しています。" },
        "ja",
        "LocalSend",
      ),
      null,
    );
  });

  it("rejects residual emoji shortcodes in non-zh locales", () => {
    assert.equal(
      validateLocalizedSummaryQuality(
        { oneLineSummary: "Fast transfer :rocket: tool", aiSummary: "Clean overview." },
        "en",
        "LocalSend",
      ),
      "emoji_shortcode_leak",
    );
    assert.equal(
      validateLocalizedSummaryQuality(
        { oneLineSummary: "Connect to http://127.0.0.1:8080 cleanly", aiSummary: "Use `:rocket:` in markdown." },
        "en",
        "LocalSend",
      ),
      null,
    );
  });
});
