import assert from "node:assert/strict";
import { test } from "node:test";
import { hc } from "hono/client";
import { app } from "../server/app.ts";
import type { AppType } from "../server/app.ts";

const client = hc<AppType>("http://localhost", {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(new Request(input, init)),
});

test("RPC validates and normalizes repository input", async () => {
  const response = await client.api.repositories.inspect.$post({
    json: { owner: " honojs ", name: " hono " },
  });
  assert.equal(response.status, 200);
  if (response.status !== 200) throw new Error("Expected successful RPC");
  assert.deepEqual(await response.json(), {
    repository: {
      owner: "honojs", name: "hono", fullName: "honojs/hono",
      url: "https://github.com/honojs/hono",
    },
  });
});

test("Zod rejects missing, malformed and unexpected fields", async () => {
  for (const input of [
    {}, { owner: "honojs" }, { owner: 42, name: "hono" },
    { owner: "", name: "hono" }, { owner: "bad/owner", name: "hono" },
    { owner: "honojs", name: ".." },
    { owner: "honojs", name: "hono", unexpected: true },
  ]) {
    const response = await app.request("/api/repositories/inspect", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 400, JSON.stringify(input));
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    const body = await response.json();
    assert.equal(body.error, "请检查仓库信息");
    assert.ok(body.issues.length > 0);
  }
});

test("malformed JSON and unknown API return JSON errors", async () => {
  const malformed = await app.request("/api/repositories/inspect", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, "请求格式不正确");
  const missing = await app.request("/api/missing");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "接口不存在" });
});

test("boundary helpers classify release assets, filter GitHub candidates, parse Baidu share links, and clean READMEs", async () => {
  const { classifyReleaseAsset, evaluateGithubRepoCandidate } = await import("../server/github.ts");
  const { parseBaiduShareText } = await import("../server/baidu.ts");
  const { cleanReadmeForPrompt } = await import("../server/summarize.ts");

  assert.deepEqual(classifyReleaseAsset("LocalSend-1.17.0-windows-x86-64.exe"), {
    os: "Windows",
    arch: "x64",
    format: "EXE",
  });
  assert.deepEqual(classifyReleaseAsset("LocalSend-CLI-1.18.2-windows-arm-64.exe"), {
    os: "Windows",
    arch: "arm64",
    format: "EXE",
  });
  assert.deepEqual(classifyReleaseAsset("LocalSend-1.17.0-macos.dmg"), {
    os: "macOS",
    arch: "universal",
    format: "DMG",
  });
  assert.equal(classifyReleaseAsset("checksums.sha256"), null);
  assert.equal(classifyReleaseAsset("Notepad4_de_x64_r5716.zip"), null);

  assert.equal(
    evaluateGithubRepoCandidate({
      name: "awesome-mac",
      description: "Curated list of macOS apps",
      archived: false,
      fork: false,
      stars: 50000,
      licenseSpdx: "MIT",
      pushedAt: new Date().toISOString(),
      packagesCount: 1,
    }).eligible,
    false,
  );
  assert.equal(
    evaluateGithubRepoCandidate({
      name: "localsend",
      description: "An open-source cross-platform alternative to AirDrop",
      archived: false,
      fork: false,
      stars: 55000,
      licenseSpdx: "MIT",
      pushedAt: new Date().toISOString(),
      packagesCount: 5,
    }).eligible,
    true,
  );

  assert.deepEqual(
    parseBaiduShareText(
      "通过网盘分享的文件：LocalSend-1.17.0-windows-x86-64.exe 链接: https://pan.baidu.com/s/1abcDEF_123 提取码: 8x9a",
    ),
    [
      {
        url: "https://pan.baidu.com/s/1abcDEF_123",
        code: "8x9a",
        normalizedUrl: "https://pan.baidu.com/s/1abcDEF_123?pwd=8x9a",
        hintTarget: "LocalSend-1.17.0-windows-x86-64.exe",
      },
    ],
  );

  const cleaned = cleanReadmeForPrompt(
    "<!-- comment -->\n[![Build](https://img.shields.io/badge/build-pass-green)](https://example.com)\n# LocalSend\nFast LAN file transfer.\n## Changelog\n- old item",
  );
  assert.ok(cleaned.includes("# LocalSend"));
  assert.ok(!cleaned.includes("img.shields.io"));
  assert.ok(!cleaned.includes("old item"));

  const { extractTagsFromLlmResponse } = await import("../server/summarize.ts");
  assert.deepEqual(
    extractTagsFromLlmResponse("TAGS: 文件传输, 网络工具\nLocalSend 是局域网文件传输工具。"),
    {
      tags: ["文件传输", "网络工具"],
      oneLineSummary: "",
      body: "LocalSend 是局域网文件传输工具。",
    },
  );
});

test("admin and MCP APIs return 404 for proxied or remote hosts", async () => {
  for (const path of ["/api/admin/software", "/api/mcp"]) {
    const proxied = await app.request(path, {
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(proxied.status, 404, path);
    assert.deepEqual(await proxied.json(), { error: "接口不存在" });

    const remoteHost = await app.request(`https://example.com${path}`);
    assert.equal(remoteHost.status, 404, path);
  }
});
