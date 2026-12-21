import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

export const geoLocales = ["en", "zh", "ja", "ko", "es", "de"];
const productionOrigin = "https://software.ljhboard.cn";
const upstream = "https://github.com/localsend/localsend";
const sizeLimit = 512 * 1024;
export function validateGeoOrigin(value) {
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Pass a bare HTTP origin with no credentials or query.");
  }
  if (url.origin !== productionOrigin &&
      !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new Error("Only local HTTP or the canonical SoftRack HTTPS origin is allowed.");
  }
  return url.origin;
}

async function read(origin, path, contentType, accept) {
  const response = await fetch(origin + path, {
    redirect: "manual",
    headers: { accept, "user-agent": "SoftRack-GEO-Audit/1.0" },
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, 200, path);
  assert.ok(response.headers.get("content-type")?.startsWith(contentType), path + " content type");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > sizeLimit) throw new Error(path + " exceeds audit byte budget");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return { text: Buffer.concat(chunks, size).toString("utf8"), headers: response.headers };
}

function prefix(locale) {
  return locale === "en" ? "" : "/" + locale;
}

export function hasMarkdownSource(markdown, locale) {
  const [heading, label] = {
    en: ["Technical facts", "Upstream source"],
    zh: ["技术信息", "上游源码"],
    ja: ["技術情報", "上流ソース"],
    ko: ["기술 정보", "업스트림 소스"],
    es: ["Datos técnicos", "Código original"],
    de: ["Technische Daten", "Originalquellcode"],
  }[locale];
  const facts = markdown.split(/^## /m, 2)[1]?.split(/\r?\n/);
  return facts?.[0] === heading && facts.includes(`- ${label}: <${upstream}>`);
}

async function auditLocale(origin, locale) {
  const path = prefix(locale) + "/software/localsend";
  const canonical = origin + path;
  const { text: html } = await read(origin, path, "text/html", "text/html");
  const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const hero = body.match(/<section\b[^>]*aria-labelledby="detail-heading"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.match(hero, /<h1\b[^>]*>LocalSend<\/h1>/, locale + " SSR heading");
  assert.ok(hero.includes('href="' + upstream + '"'), locale + " SSR upstream");
  assert.ok(html.includes('rel="canonical" href="' + canonical + '"'), locale + " canonical");
  const graph = JSON.parse(html.match(/<script id="seo-jsonld" type="application\/ld\+json">([^<]+)<\/script>/)?.[1] ?? "null");
  assert.ok(Array.isArray(graph), locale + " graph");
  const app = graph.find((entry) => entry["@type"] === "SoftwareApplication");
  const source = graph.find((entry) => entry["@type"] === "SoftwareSourceCode");
  assert.equal(app?.["@id"], canonical + "#software-application", locale + " application ID");
  assert.equal(source?.codeRepository, upstream, locale + " repository");
  assert.deepEqual(source?.targetProduct, { "@id": app["@id"] }, locale + " linked source");
  const md = await read(origin, "/md" + path + ".md", "text/markdown", "text/markdown");
  assert.equal(md.headers.get("content-language"), locale);
  assert.equal(md.headers.get("link"), "<" + canonical + '>; rel="canonical"');
  assert.match(md.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.match(md.text, /^# LocalSend\b/);
  assert.ok(hasMarkdownSource(md.text, locale), locale + " Markdown upstream");
  return { locale, canonical, upstream, checks: ["ssr", "canonical", "source-schema", "markdown"] };
}

export async function auditGeo(value, locales = geoLocales) {
  const origin = validateGeoOrigin(value);
  const robots = await read(origin, "/robots.txt", "text/plain", "text/plain");
  for (const bot of ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"]) {
    assert.ok(robots.text.includes("User-agent: " + bot + "\nAllow: /\nDisallow: /api/"), bot);
  }
  assert.ok(robots.text.includes("Sitemap: " + origin + "/sitemap.xml"));
  const pages = [];
  for (const locale of locales) {
    if (!geoLocales.includes(locale)) throw new Error("Unsupported audit locale.");
    pages.push(await auditLocale(origin, locale));
  }
  return { robots: "public-search-allowed-private-api-excluded", pages };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await auditGeo(process.argv[2] ?? "http://127.0.0.1:3000"), null, 2));
}
