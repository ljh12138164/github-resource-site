import assert from "node:assert/strict";
import { test } from "node:test";
import { localizePathname, SUPPORTED_LOCALES } from "@openpick/shared/i18n";
import type { Software } from "@openpick/shared/software";
import { buildDetailSeo } from "../apps/web/src/lib/seo.ts";
import { publicGitHubRepository } from "../apps/web/src/lib/software-provenance.ts";

const origin = "https://software.example.org";
const upstream = "https://github.com/localsend/localsend";
const item = {
  id: 1,
  slug: "localsend",
  name: "LocalSend",
  summary: "Transfer files over a local network",
  description: "LocalSend transfers files between devices on a local network.",
  category: "file-transfer",
  tags: [],
  repositoryUrl: upstream,
  license: "Apache-2.0",
  platform: "Windows / macOS / Linux",
  version: "v1.18.2",
  officialUrl: upstream + "/releases/tag/v1.18.2",
  sha256: "",
  readme: "",
  aiSummary: "",
  stars: 50000,
  previewImageUrl: "",
  avatarUrl: "",
  published: true,
  clickCount: 0,
  updatedAt: "2026-11-22T04:48:16.224Z",
} satisfies Software;

test("all detail locales link the same upstream source code node to their canonical application node", () => {
  for (const locale of SUPPORTED_LOCALES) {
    const seo = buildDetailSeo(item, [], origin, locale);
    const canonical = origin + localizePathname("/software/localsend", locale);
    const app = seo.jsonLd.find((node) => node["@type"] === "SoftwareApplication");
    const source = seo.jsonLd.find((node) => node["@type"] === "SoftwareSourceCode");
    assert.equal(seo.canonicalUrl, canonical);
    assert.equal(seo.robots, "index, follow");
    assert.equal(app?.["@id"], canonical + "#software-application");
    assert.deepEqual(app?.subjectOf, { "@id": upstream + "#source-code" });
    assert.equal(source?.["@id"], upstream + "#source-code");
    assert.equal(source?.codeRepository, upstream);
    assert.deepEqual(source?.targetProduct, { "@id": app?.["@id"] });
    assert.deepEqual(source?.license, { "@type": "CreativeWork", name: item.license });
    assert.equal(source?.programmingLanguage, undefined);
    assert.equal(source?.runtimePlatform, undefined);
  }
});

test("source provenance rejects malformed/non-repository links and omits unknown licensing", () => {
  for (const repositoryUrl of [
    "https://github.com.evil.example/localsend/localsend",
    "https://github.com/localsend/localsend/releases",
    "https://github.com/localsend/..",
    "https://github.com/localsend/localsend?query=tracking",
    "https://github.com/localsend",
    "https://user@github.com/localsend/localsend",
    "javascript:alert(1)",
  ]) {
    assert.equal(publicGitHubRepository(repositoryUrl), undefined);
    const seo = buildDetailSeo({ ...item, repositoryUrl }, [], origin, "en");
    assert.ok(!seo.jsonLd.some((node) => node["@type"] === "SoftwareSourceCode"));
  }
  assert.equal(publicGitHubRepository(upstream + ".git/"), upstream);
  const unknown = buildDetailSeo({ ...item, license: "NOASSERTION" }, [], origin, "en");
  assert.equal(unknown.jsonLd.find((node) => node["@type"] === "SoftwareSourceCode")?.license, undefined);
});
