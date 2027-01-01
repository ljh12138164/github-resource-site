import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";

test("Nitro production serves React and routes validated Hono RPC", { timeout: 30_000 }, async (t) => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const origin = `http://127.0.0.1:${port}`;
  const server = spawn("bun", ["run", "apps/web/.output/server/index.mjs"], {
    env: { ...process.env, PUBLIC_URL: origin, NITRO_HOST: "127.0.0.1", NITRO_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(server, "exit");
  let logs = "";
  server.stdout.on("data", (chunk) => { logs += chunk; });
  server.stderr.on("data", (chunk) => { logs += chunk; });
  t.after(async () => {
    if (server.exitCode === null) {
      if (process.platform === "win32" && server.pid) {
        spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        server.kill();
      }
    }
    await exited;
  });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) break;
    try { ready = (await fetch(`${origin}/api/health`)).ok; } catch { /* Wait for startup. */ }
    if (ready) break;
    await setTimeout(100);
  }
  assert.ok(ready, logs);
  const readiness = await fetch(`${origin}/api/ready`);
  assert.equal(readiness.status, 200, "The production server must connect to PostgreSQL");
  const catalog = await fetch(`${origin}/api/software`);
  assert.equal(catalog.status, 200);
  const { items } = await catalog.json();
  assert.ok(items.some((item) => item.slug === "localsend"));
  const detail = await fetch(`${origin}/api/software/localsend`);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).item.name, "LocalSend");
  const serverCard = await fetch(`${origin}/mcp/server-card`);
  assert.equal(serverCard.status, 200);
  assert.match(serverCard.headers.get("content-type") ?? "", /application\/mcp-server-card\+json/);
  const card = await serverCard.json();
  const wellKnownCard = await fetch(`${origin}/.well-known/mcp/server-card.json`);
  assert.equal(wellKnownCard.status, 200);
  assert.deepEqual(await wellKnownCard.json(), card);
  const aiCatalog = await fetch(`${origin}/.well-known/ai-catalog.json`);
  assert.equal(aiCatalog.status, 200);
  assert.equal((await aiCatalog.json()).entries[0].url, card.remotes[0].url + "/server-card");
  const guide = await fetch(`${origin}/mcp-guide.html`);
  assert.equal(guide.status, 200);
  assert.match(await guide.text(), /SoftRack MCP/);
  const remote = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(remote.status, 200);
  const remoteBody = await remote.text();
  assert.match(remoteBody, /"name":"search_software"/);
  assert.doesNotMatch(remoteBody, /upsert_software/);
  const audit = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["apps/web/scripts/geo-mcp.mjs"], {
      env: { ...process.env, OPENPICK_GEO_ORIGIN: origin },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    let stderr = "";
    const timer = globalThis.setTimeout(() => child.kill(), 15_000);
    child.on("error", reject);
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
      if (output.includes('"ssr"') || output.includes('"isError":true')) child.stdin.end();
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(stderr || "GEO stdio process failed"));
      try {
        const messages = output.trim().split(/\r?\n/).map((line) => JSON.parse(line));
        resolve(messages.find((message) => message.id === 2));
      } catch (error) { reject(error); }
    });
    const write = (request) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n");
    write({ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    write({ method: "notifications/initialized" });
    write({ id: 2, method: "tools/call", params: { name: "audit_technical_geo", arguments: { locale: "zh" } } });
  });
  assert.deepEqual(audit?.result?.structuredContent?.pages?.[0]?.checks, ["ssr", "canonical", "source-schema", "markdown"]);
  const legacyMirrorField = /^(?:baidu|xunlei|pan123|mirror)/i;
  for (const lang of ["zh", "en"]) {
    const catalogLocale = await fetch(`${origin}/api/software?lang=${lang}`);
    assert.equal(catalogLocale.status, 200);
    const localeItems = (await catalogLocale.json()).items;
    assert.ok(localeItems.length > 0);
    assert.ok(localeItems.every((item) => !Object.keys(item).some((key) => legacyMirrorField.test(key))));
    const detailLocale = await fetch(`${origin}/api/software/localsend?lang=${lang}`);
    assert.equal(detailLocale.status, 200);
    const detailLocaleBody = await detailLocale.json();
    for (const item of [detailLocaleBody.item, ...(detailLocaleBody.packages ?? [])]) {
      assert.ok(!Object.keys(item).some((key) => legacyMirrorField.test(key)));
    }
  }
  const official = await fetch(`${origin}/api/software/localsend/download/official`, { redirect: "manual" });
  assert.equal(official.status, 302, "Official downloads must remain accessible");
  assert.ok(official.headers.get("location")?.startsWith("https://"));
  for (const kind of ["baidu", "xunlei", "pan123"]) {
    const removed = await fetch(`${origin}/api/software/localsend/download/${kind}`, { redirect: "manual" });
    assert.ok([400, 404, 410].includes(removed.status), `Retired ${kind} must not redirect`);
    assert.equal(removed.headers.get("location"), null);
  }

  const zhRedirectRes = await fetch(`${origin}/`, {
    headers: { "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" },
    redirect: "manual",
  });
  assert.equal(zhRedirectRes.status, 302);
  assert.equal(zhRedirectRes.headers.get("location"), `${origin}/zh`);
  assert.match(zhRedirectRes.headers.get("set-cookie") ?? "", /openpick_lang=zh/);

  const jaRedirectRes = await fetch(`${origin}/`, {
    headers: { "accept-language": "ja,en;q=0.8" },
    redirect: "manual",
  });
  assert.equal(jaRedirectRes.status, 302);
  assert.equal(jaRedirectRes.headers.get("location"), `${origin}/ja`);
  assert.match(jaRedirectRes.headers.get("set-cookie") ?? "", /openpick_lang=ja/);

  const botHomeRes = await fetch(`${origin}/`, {
    headers: {
      "accept-language": "zh-CN,zh;q=0.9",
      "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    },
    redirect: "manual",
  });
  assert.equal(botHomeRes.status, 200);

  const homeRes = await fetch(`${origin}/`);
  assert.equal(homeRes.status, 200);
  assert.equal(homeRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(homeRes.headers.get("x-frame-options"), "DENY");
  assert.match(homeRes.headers.get("link") ?? "", /<\/assets\/entry-client-[^>]+\.css>; rel=preload; as=style/);
  assert.match(homeRes.headers.get("link") ?? "", /rel=preload; as=script; crossorigin/);
  const html = await homeRes.text();
  assert.match(html, /<html lang="en"/);
  assert.match(html, /hreflang="en"/);
  assert.match(html, /hreflang="zh-Hans"/);
  assert.match(html, /hreflang="ja"/);
  assert.match(html, /hreflang="ko"/);
  assert.match(html, /hreflang="es"/);
  assert.match(html, /hreflang="de"/);
  assert.match(html, /hreflang="x-default"/);
  assert.match(html, /<div id="root">.+<\/div>/s);
  assert.match(html, /id="__INITIAL_DATA__"/);
  assert.match(html, /src="https:\/\/analytics\.ljhboard\.cn\/script\.js"/);
  assert.doesNotMatch(html, /data-host-url="\/stats"/);
  assert.match(html, /name="baidu-site-verification" content="codeva-iemohIq8PX"/);
  assert.match(html, /LocalSend/);
  const footer = html.match(/<footer\b[^>]*>.*?<\/footer>/s)?.[0] ?? "";
  assert.doesNotMatch(footer, /beian\.miit\.gov\.cn|浙ICP备/);
  for (const site of ["tools", "token", "cloud", "price", "status", "news"]) {
    assert.ok(html.includes(`href="https://${site}.ljhboard.cn/"`));
  }
  assert.doesNotMatch(footer, /href="https:\/\/(?:blog|token)\.ljhboard\.cn\//);
  assert.match(footer, /href="\/rss\.xml"/);
  assert.match(footer, /href="\/llms\.txt"/);
  assert.doesNotMatch(html, /资源管理/);

  const zhHomeRes = await fetch(`${origin}/zh`);
  assert.equal(zhHomeRes.status, 200);
  const zhHtml = await zhHomeRes.text();
  assert.match(zhHtml, /<html lang="zh-CN"/);
  assert.match(zhHtml, /<title>GitHub 开源软件推荐与官方下载 - 软架<\/title>/);
  const zhFooter = zhHtml.match(/<footer\b[^>]*>.*?<\/footer>/s)?.[0] ?? "";
  assert.match(zhFooter, /href="https:\/\/beian\.miit\.gov\.cn\/"[^>]*>浙ICP备2026067260号-1<\/a>/);
  assert.match(zhFooter, /href="\/rss\.xml\?lang=zh"/);
  const deferredRouteAsset = /\/assets\/(?:Catalog|Detail|Chat|Compare|Collections|CollectionDetail|SitePolicy)-[^"<>]+\.js/;
  assert.doesNotMatch(html, deferredRouteAsset);
  assert.doesNotMatch(homeRes.headers.get("link") ?? "", deferredRouteAsset);

  const detailHtmlRes = await fetch(`${origin}/software/localsend`);
  assert.equal(detailHtmlRes.status, 200);
  const detailHtml = await detailHtmlRes.text();
  assert.match(detailHtml, /<title>LocalSend\b/);
  assert.match(detailHtml, /application\/ld\+json/);
  const detailGraph = JSON.parse(
    detailHtml.match(/<script id="seo-jsonld" type="application\/ld\+json">([^<]+)<\/script>/)?.[1] ?? "null",
  );
  const applicationNode = detailGraph.find((node) => node["@type"] === "SoftwareApplication");
  const sourceNode = detailGraph.find((node) => node["@type"] === "SoftwareSourceCode");
  assert.equal(sourceNode?.codeRepository, "https://github.com/localsend/localsend");
  assert.deepEqual(sourceNode?.targetProduct, { "@id": applicationNode?.["@id"] });
  assert.equal(applicationNode?.["@id"], origin + "/software/localsend#software-application");
  const noScripts = detailHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const detailHero = noScripts.match(/<section\b[^>]*aria-labelledby="detail-heading"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.match(detailHero, /<h1\b[^>]*>LocalSend<\/h1>/);
  assert.match(detailHero, /href="https:\/\/github\.com\/localsend\/localsend"/);
  assert.match(detailHero, /Apache-2\.0/);
  assert.match(detailHtml, /<link rel="modulepreload" href="\/assets\/Detail-[^"]+\.js"/);
  assert.match(detailHtml, /id="panel-summary"/);
  assert.match(detailHtml, /id="panel-readme"/);
  assert.doesNotMatch(detailHtml, /迅雷网盘|百度网盘/);

  assert.match(detailHtmlRes.headers.get("link") ?? "", /<\/md\/software\/localsend.md>; rel="alternate"; type="text\/markdown"/);
  assert.match(detailHtmlRes.headers.get("vary") ?? "", /Accept-Language, Cookie, Accept/i);
  for (const locale of ["en", "zh", "ja", "ko", "es", "de"]) {
    const path = (locale === "en" ? "" : "/" + locale) + "/software/localsend";
    const response = await fetch(origin + "/mcp", {
      method: "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "get_software_detail", arguments: { slug: "localsend", locale } },
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    const data = response.headers.get("content-type")?.includes("text/event-stream")
      ? body.match(/^data: (.+)$/m)?.[1] : body;
    assert.ok(data, body);
    const { markdownUrl } = JSON.parse(data).result.structuredContent.item;
    assert.equal(markdownUrl, origin + "/md" + path + ".md");
    const md = await fetch(markdownUrl);
    assert.equal(md.status, 200);
    assert.match(md.headers.get("content-type"), /^text\/markdown/);
    assert.match(md.headers.get("x-robots-tag"), /noindex/);
    assert.equal(md.headers.get("content-language"), locale);
    assert.equal(md.headers.get("link"), "<" + origin + path + '>; rel="canonical"');
    const expected = await md.text();
    assert.match(expected, /^# LocalSend/);
    assert.match(expected, /https:\/\/github\.com\/localsend\/localsend/);
    assert.match(expected, /Apache-2\.0/);
    assert.ok(expected.includes(origin + path + "#downloads"));
    assert.doesNotMatch(expected, /__INITIAL_DATA__|<script|baiduUrl|mirrorFolders|xunleiUrl/i);
    const headers = { accept: "text/html;q=0.2,TEXT/MARKDOWN", "accept-language": "zh", cookie: "locale=zh" };
    const negotiated = await fetch(origin + path, { headers, redirect: "manual" });
    assert.equal(negotiated.status, 200);
    assert.match(negotiated.headers.get("cache-control"), /no-store/);
    assert.match(negotiated.headers.get("vary"), /Accept/i);
    assert.equal(negotiated.headers.get("x-robots-tag"), null);
    assert.equal(await negotiated.text(), expected);
  }
  for (const locale of ["en", "zh", "ja", "ko", "es", "de"]) {
    const prefix = locale === "en" ? "" : "/" + locale;
    for (const route of ["/collections", "/collections/fresh-pc-essentials", "/collections/airdrop-alternatives",
      "/compare", "/compare/localsend-vs-notepad4", "/compare/flow-launcher-vs-localsend-vs-notepad4"]) {
      const path = prefix + route;
      const url = origin + "/md" + path + ".md";
      const md = await fetch(url);
      assert.equal(md.status, 200, url);
      assert.equal(md.headers.get("content-language"), locale);
      assert.match(md.headers.get("content-type"), /^text\/markdown/);
      assert.match(md.headers.get("x-robots-tag"), /noindex/);
      assert.equal(md.headers.get("link"), "<" + origin + path + '>; rel="canonical"');
      const text = await md.text();
      assert.match(text, /^# .+/);
      assert.ok(text.includes(origin + prefix + (route === "/collections" ? "/collections/airdrop-alternatives" : "/software/localsend")));
      if (route.startsWith("/compare/")) assert.match(text, /LocalSend vs Notepad4/);
      const negotiated = await fetch(origin + path, { headers: { accept: "text/markdown", "accept-language": "de" } });
      assert.equal(negotiated.headers.get("content-location"), url);
      assert.equal(await negotiated.text(), text);
      const html = await fetch(origin + path, { method: "HEAD" });
      assert.ok(html.headers.get("link")?.includes(`</md${path}.md>; rel="alternate"; type="text/markdown"`));
      assert.match(html.headers.get("vary"), /Accept/i);
    }
  }
  const reversedMd = await fetch(origin + "/md/zh/compare/notepad4-vs-localsend.md", { redirect: "manual" });
  assert.equal(reversedMd.status, 301);
  assert.equal(reversedMd.headers.get("location"), origin + "/md/zh/compare/localsend-vs-notepad4.md");
  const head = await fetch(origin + "/software/localsend", { method: "HEAD", headers: { accept: "text/markdown" } });
  assert.match(head.headers.get("content-type"), /^text\/markdown/);
  assert.equal(await head.text(), "");
  for (const accept of ["*/*", "text/markdown;q=0", "text/html, text/markdown", "text/markdown;q=0.1, text/html"]) {
    const normal = await fetch(origin + "/software/localsend", { headers: { accept, "user-agent": "GPTBot" } });
    assert.match(normal.headers.get("content-type"), /^text\/html/);
    assert.match(await normal.text(), /application\/ld\+json/);
  }
  for (const path of ["/md/software/missing.md", "/md/software/a%2Fb.md", "/md/catalog.md", "/software/missing",
    "/md/collections/missing.md", "/md/collections/a%2Fb.md", "/md/compare/localsend-vs-missing.md",
    "/md/compare/localsend-vs-localsend.md", "/md/compare/a-vs-b-vs-c-vs-d.md"]) {
    const missing = await fetch(origin + path, { headers: { accept: "text/markdown" } });
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get("cache-control"), /no-store/);
  }

  const zhDetailHtmlRes = await fetch(`${origin}/zh/software/localsend`);
  assert.equal(zhDetailHtmlRes.status, 200);
  const zhDetailHtml = await zhDetailHtmlRes.text();
  assert.match(zhDetailHtml, /<html lang="zh-CN"/);
  assert.match(zhDetailHtml, /<title>LocalSend /);
  assert.match(zhDetailHtml, /data-streaming-summary="1"/);

  for (const [prefix, htmlLang] of [
    ["ja", "ja"],
    ["ko", "ko"],
    ["es", "es"],
    ["de", "de"],
  ]) {
    const locHomeRes = await fetch(`${origin}/${prefix}`);
    assert.equal(locHomeRes.status, 200);
    assert.match(await locHomeRes.text(), new RegExp(`<html lang="${htmlLang}"`));

    const locDetailRes = await fetch(`${origin}/${prefix}/software/localsend`);
    assert.equal(locDetailRes.status, 200);
    const locDetailHtml = await locDetailRes.text();
    assert.match(locDetailHtml, new RegExp(`<html lang="${htmlLang}"`));
    assert.doesNotMatch(locDetailHtml, /迅雷网盘|百度网盘/);
  }

  const filteredHtml = await (await fetch(`${origin}/?q=Notepad4`)).text();
  assert.match(filteredHtml, /Notepad4/);
  assert.doesNotMatch(filteredHtml, /"slug":"localsend"/);

  const catalogPage = await fetch(`${origin}/catalog`);
  assert.equal(catalogPage.status, 200);
  assert.equal(
    catalogPage.headers.get("cloudflare-cdn-cache-control"),
    "public, max-age=600, stale-while-revalidate=3600",
  );
  const semanticCategoryPage = await fetch(`${origin}/category/file-transfer`);
  assert.equal(semanticCategoryPage.status, 200);
  assert.equal(
    semanticCategoryPage.headers.get("cloudflare-cdn-cache-control"),
    "public, max-age=600, stale-while-revalidate=3600",
  );
  for (const query of ["?q=Notepad4", "?page=1"]) {
    const variant = await fetch(`${origin}/catalog${query}`);
    assert.equal(variant.status, 200);
    assert.equal(variant.headers.get("cloudflare-cdn-cache-control"), null);
    assert.equal(variant.headers.get("cache-control"), "public, max-age=0, s-maxage=300, stale-while-revalidate=3600");
  }
  const canonicalCategoryQuery = await fetch(`${origin}/catalog?category=${encodeURIComponent("文件传输")}`, { redirect: "manual" });
  assert.equal(canonicalCategoryQuery.status, 301);
  assert.equal(canonicalCategoryQuery.headers.get("location"), `${origin}/category/file-transfer`);
  const legacyCategory = await fetch(`${origin}/catalog?category=${encodeURIComponent("文件同步")}`, { redirect: "manual" });
  assert.equal(legacyCategory.status, 301);
  assert.equal(legacyCategory.headers.get("location"), `${origin}/category/file-transfer`);
  const legacyCategoryPaged = await fetch(`${origin}/catalog?category=${encodeURIComponent("文件同步")}&page=3`, { redirect: "manual" });
  assert.equal(legacyCategoryPaged.status, 301);
  assert.equal(legacyCategoryPaged.headers.get("location"), `${origin}/category/file-transfer`);

  const robotsRes = await fetch(`${origin}/robots.txt`);
  assert.equal(robotsRes.status, 200);
  const robotsTxt = await robotsRes.text();
  assert.match(robotsTxt, /Disallow: \/api\/mcp/);
  for (const bot of ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"]) {
    assert.ok(robotsTxt.includes(`User-agent: ${bot}\nAllow: /\nDisallow: /api/`));
  }
  assert.match(robotsTxt, /Sitemap: .*\/sitemap\.xml/);

  const sitemapRes = await fetch(`${origin}/sitemap.xml`);
  assert.equal(sitemapRes.status, 200);
  const sitemapIndexXml = await sitemapRes.text();
  assert.match(sitemapIndexXml, /<sitemapindex/);
  const shardLocs = Array.from(sitemapIndexXml.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1]);
  assert.equal(shardLocs.length, 6);
  const allLocs = new Set();
  const shardBodies = new Map();
  for (const loc of shardLocs) {
    const parsed = new URL(loc);
    assert.match(parsed.pathname, /^\/sitemap-(en|zh|ja|ko|es|de)\.xml$/);
    const shardRes = await fetch(`${origin}${parsed.pathname}`);
    assert.equal(shardRes.status, 200, parsed.pathname);
    const xml = await shardRes.text();
    assert.match(xml, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
    assert.match(xml, /<urlset/);
    for (const urlMatch of xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>/g)) {
      assert.ok(!allLocs.has(urlMatch[1]), `duplicate loc across shards: ${urlMatch[1]}`);
      allLocs.add(urlMatch[1]);
    }
    shardBodies.set(parsed.pathname, xml);
  }
  const enShardXml = shardBodies.get("/sitemap-en.xml");
  assert.match(enShardXml, /\/software\/localsend<\/loc>/);
  assert.match(shardBodies.get("/sitemap-zh.xml"), /\/zh\/software\/localsend<\/loc>/);
  assert.match(shardBodies.get("/sitemap-ja.xml"), /\/ja\/software\/localsend<\/loc>/);
  assert.match(enShardXml, /xhtml:link rel="alternate" hreflang="zh-Hans"/);
  assert.match(enShardXml, /xhtml:link rel="alternate" hreflang="ja"/);
  assert.match(enShardXml, /xhtml:link rel="alternate" hreflang="ko"/);
  assert.match(enShardXml, /xhtml:link rel="alternate" hreflang="es"/);
  assert.match(enShardXml, /xhtml:link rel="alternate" hreflang="de"/);
  const sitemapXml = Array.from(shardBodies.values()).join("\n");

  const llmsRes = await fetch(`${origin}/llms.txt`);
  assert.equal(llmsRes.status, 200);
  assert.match(await llmsRes.text(), /LocalSend/);

  const llmsFullRes = await fetch(`${origin}/llms-full.txt`);
  assert.equal(llmsFullRes.status, 200);
  assert.match(await llmsFullRes.text(), /LocalSend/);
  for (const index of ["/llms.txt", "/llms-full.txt"]) {
    const text = await (await fetch(origin + index + "?lang=ja")).text();
    assert.ok(text.includes("/md/ja/collections/{slug}.md"));
    assert.ok(text.includes("/md/ja/compare/{a}-vs-{b}.md"));
  }

  const rssRes = await fetch(`${origin}/rss.xml`);
  assert.equal(rssRes.status, 200);
  assert.match(rssRes.headers.get("content-type") ?? "", /application\/rss\+xml/);
  const rssXml = await rssRes.text();
  assert.match(rssXml, /<rss version="2\.0"/);
  assert.doesNotMatch(rssXml, /百度网盘|迅雷网盘/);
  const feedItem = rssXml.match(/<item>\s*<title>[^<]+<\/title>\s*<link>([^<]+)<\/link>/);
  assert.ok(feedItem, "RSS must contain a titled software entry");
  const feedLink = new URL(feedItem[1]);
  assert.equal(feedLink.origin, origin);
  assert.match(feedLink.pathname, /^\/software\/[^/]+$/);
  assert.equal((await fetch(feedLink)).status, 200);

  const zhRssRes = await fetch(`${origin}/rss.xml?lang=zh`);
  assert.equal(zhRssRes.status, 200);
  const zhRssXml = await zhRssRes.text();
  assert.match(zhRssXml, /\/zh\/software\/[^<]+/);

  const chatPage = await fetch(`${origin}/chat`);
  assert.equal(chatPage.status, 200);
  const chatHtml = await chatPage.text();
  assert.match(chatHtml, /id="__INITIAL_DATA__"[^>]*>\{"route":"chat","locale":"en"\}/);
  assert.match(chatHtml, /<link rel="modulepreload" href="\/assets\/Chat-[^"]+\.js"/);
  const chatStatus = await fetch(`${origin}/api/software-chat`);
  assert.equal(chatStatus.status, 200);
  assert.equal(typeof (await chatStatus.json()).available, "boolean");

  const manifestRes = await fetch(`${origin}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  assert.equal((await manifestRes.json()).short_name, "软架");

  const atomRes = await fetch(`${origin}/atom.xml`);
  assert.equal(atomRes.status, 200);
  assert.match(atomRes.headers.get("content-type") ?? "", /application\/atom\+xml/);
  assert.match(await atomRes.text(), /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/);

  const ogSiteRes = await fetch(`${origin}/og/site.png`);
  assert.equal(ogSiteRes.status, 200);
  assert.equal(ogSiteRes.headers.get("content-type"), "image/png");
  const ogBytes = new Uint8Array(await ogSiteRes.arrayBuffer());
  assert.deepEqual(Array.from(ogBytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);

  const ogSoftwareRes = await fetch(`${origin}/og/localsend.png`);
  assert.equal(ogSoftwareRes.status, 200);
  assert.equal(ogSoftwareRes.headers.get("content-type"), "image/png");

  const collectionsRes = await fetch(`${origin}/collections`);
  assert.equal(collectionsRes.status, 200);
  assert.match(await collectionsRes.text(), /Open-Source Alternatives/);

  const zhCollectionsRes = await fetch(`${origin}/zh/collections`);
  assert.equal(zhCollectionsRes.status, 200);
  assert.match(await zhCollectionsRes.text(), /开源平替与场景装机合集/);

  const colDetailRes = await fetch(`${origin}/collections/airdrop-alternatives`);
  assert.equal(colDetailRes.status, 200);
  assert.match(await colDetailRes.text(), /Open-Source AirDrop Alternatives|AirDrop 跨平台开源平替/);

  const zhColDetailRes = await fetch(`${origin}/zh/collections/airdrop-alternatives`);
  assert.equal(zhColDetailRes.status, 200);
  assert.match(await zhColDetailRes.text(), /AirDrop 跨平台开源平替/);

  assert.doesNotMatch(sitemapXml, /localsend-vs-notepad4/);
  assert.doesNotMatch(sitemapXml, /\/about<\/loc>\s*<lastmod>/);
  const comparePageRes = await fetch(`${origin}/compare/localsend-vs-notepad4`);
  assert.equal(comparePageRes.status, 200);
  const compareHtml = await comparePageRes.text();
  assert.match(compareHtml, /LocalSend vs Notepad4/);
  assert.match(compareHtml, /name="robots" content="noindex, follow"/);
  const reversed = await fetch(`${origin}/compare/notepad4-vs-localsend`, { redirect: "manual" });
  assert.equal(reversed.status, 301);
  assert.equal(reversed.headers.get("location"), `${origin}/compare/localsend-vs-notepad4`);
  for (const invalid of ["/compare/localsend-vs-unknown", "/compare/localsend-vs-localsend",
    "/catalog?page=9999", "/catalog?page=bad", "/catalog?category=NoSuchCategory", "/catalog?platform=invalid"]) {
    const result = await fetch(`${origin}${invalid}`);
    assert.equal(result.status, 404, invalid);
    assert.match(await result.text(), /name="robots" content="noindex, nofollow"/);
  }
  assert.equal((await fetch(`${origin}/?utm_source=seo-audit`, { redirect: "manual" })).status, 200);
  assert.equal((await fetch(`${origin}/catalog/`, { redirect: "manual" })).status, 301);
  const policy = await fetch(`${origin}/about`);
  assert.equal(policy.status, 200);
  assert.match(await policy.text(), /About SoftRack/);

  const trendingRes = await fetch(`${origin}/trending`);
  assert.equal(trendingRes.status, 200);
  assert.match(trendingRes.headers.get("cache-control") ?? "", /no-store/);
  assert.match(await trendingRes.text(), /name="robots" content="noindex, follow"/);

  const weeklyRes = await fetch(`${origin}/weekly`);
  assert.equal(weeklyRes.status, 200);
  assert.match(weeklyRes.headers.get("cache-control") ?? "", /no-store/);
  const zhPolicy = await fetch(`${origin}/zh/about`);
  assert.equal(zhPolicy.status, 200);
  assert.match(await zhPolicy.text(), /收录原则与下载校验说明/);

  const trendingApiRes = await fetch(`${origin}/api/software?sort=trending`);
  assert.equal(trendingApiRes.status, 200);

  const favRes = await fetch(`${origin}/favicon.svg`);
  assert.equal(favRes.status, 200);
  const asset = html.match(/src="(\/assets\/[^\"]+\.js)"/)?.[1];
  assert.ok(asset, html);
  assert.equal((await fetch(new URL(asset, origin))).status, 200);
  assert.equal((await fetch(`${origin}/software/example`)).status, 404);
  assert.equal((await fetch(`${origin}/assets/missing.js`)).status, 404);
  assert.equal((await fetch(`${origin}/admin`)).status, 404);
  assert.equal(
    (await fetch(`${origin}/admin`, { headers: { "x-forwarded-for": "203.0.113.10" } })).status,
    404,
  );
  assert.equal((await fetch(`${origin}/api/admin/software`)).status, 404);
  assert.equal(
    (await fetch(`${origin}/api/mcp`, { headers: { "x-forwarded-for": "203.0.113.10" } })).status,
    404,
  );

  const valid = await fetch(`${origin}/api/repositories/inspect`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner: "honojs", name: "hono" }),
  });
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).repository.fullName, "honojs/hono");
  const invalid = await fetch(`${origin}/api/repositories/inspect`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner: 42, name: "hono" }),
  });
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).issues.length);
  for (const path of ["/api/unknown", "/api/unknown/nested", "/api"]) {
    const missing = await fetch(`${origin}${path}`);
    assert.equal(missing.status, 404, path);
    assert.deepEqual(await missing.json(), { error: "接口不存在" });
  }
});
