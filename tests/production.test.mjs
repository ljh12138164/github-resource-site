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

  const server = spawn("bun", ["run", "apps/web/.output/server/index.mjs"], {
    env: { ...process.env, NITRO_HOST: "127.0.0.1", NITRO_PORT: String(port) },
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
  const origin = `http://127.0.0.1:${port}`;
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

  const homeRes = await fetch(`${origin}/`);
  assert.equal(homeRes.status, 200);
  assert.equal(homeRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(homeRes.headers.get("x-frame-options"), "DENY");
  assert.match(homeRes.headers.get("link") ?? "", /<\/assets\/entry-client-[^>]+\.css>; rel=preload; as=style/);
  assert.match(homeRes.headers.get("link") ?? "", /rel=preload; as=script; crossorigin/);
  const html = await homeRes.text();
  assert.match(html, /<div id="root">.+<\/div>/s);
  assert.match(html, /id="__INITIAL_DATA__"/);
  assert.match(html, /src="\/stats\/script\.js" data-host-url="\/stats"/);
  assert.match(html, /name="baidu-site-verification" content="codeva-iemohIq8PX"/);
  assert.match(html, /LocalSend/);
  const footer = html.match(/<footer\b[^>]*>.*?<\/footer>/s)?.[0] ?? "";
  assert.match(footer, /href="https:\/\/beian\.miit\.gov\.cn\/"[^>]*>浙ICP备2026067260号-1<\/a>/);
  assert.doesNotMatch(footer, /href="https:\/\/(?:blog|token)\.ljhboard\.cn\//);
  assert.match(footer, /href="\/rss\.xml"/);
  assert.match(footer, /href="\/llms\.txt"/);
  assert.doesNotMatch(html, /资源管理/);
  const deferredRouteAsset = /\/assets\/(?:Catalog|Detail|Chat|Compare|Collections|CollectionDetail|SitePolicy)-[^"<>]+\.js/;
  assert.doesNotMatch(html, deferredRouteAsset);
  assert.doesNotMatch(homeRes.headers.get("link") ?? "", deferredRouteAsset);

  const detailHtmlRes = await fetch(`${origin}/software/localsend`);
  assert.equal(detailHtmlRes.status, 200);
  const detailHtml = await detailHtmlRes.text();
  assert.match(detailHtml, /<title>LocalSend /);
  assert.match(detailHtml, /application\/ld\+json/);
  assert.match(detailHtml, /<link rel="modulepreload" href="\/assets\/Detail-[^"]+\.js"/);
  assert.match(detailHtml, /id="panel-summary"/);
  assert.match(detailHtml, /id="panel-readme"/);

  const filteredHtml = await (await fetch(`${origin}/?q=Notepad4`)).text();
  assert.match(filteredHtml, /Notepad4/);
  assert.doesNotMatch(filteredHtml, /"slug":"localsend"/);

  const catalogPage = await fetch(`${origin}/catalog`);
  assert.equal(catalogPage.status, 200);
  assert.equal(
    catalogPage.headers.get("cloudflare-cdn-cache-control"),
    "public, max-age=600, stale-while-revalidate=3600",
  );
  for (const query of ["?q=Notepad4", `?category=${encodeURIComponent("文件传输")}`, "?page=1"]) {
    const variant = await fetch(`${origin}/catalog${query}`);
    assert.equal(variant.status, 200);
    assert.equal(variant.headers.get("cloudflare-cdn-cache-control"), null);
    assert.equal(variant.headers.get("cache-control"), "public, max-age=0, s-maxage=300, stale-while-revalidate=3600");
  }
  const legacyCategory = await fetch(`${origin}/catalog?category=${encodeURIComponent("文件同步")}`, { redirect: "manual" });
  assert.equal(legacyCategory.status, 301);
  assert.equal(legacyCategory.headers.get("location"), `${origin}/catalog?category=${encodeURIComponent("文件传输")}`);
  const legacyCategoryPaged = await fetch(`${origin}/catalog?category=${encodeURIComponent("文件同步")}&page=3`, { redirect: "manual" });
  assert.equal(legacyCategoryPaged.status, 301);
  assert.equal(legacyCategoryPaged.headers.get("location"), `${origin}/catalog?category=${encodeURIComponent("文件传输")}`);

  const robotsRes = await fetch(`${origin}/robots.txt`);
  assert.equal(robotsRes.status, 200);
  const robotsTxt = await robotsRes.text();
  assert.match(robotsTxt, /Disallow: \/api\/mcp/);
  assert.match(robotsTxt, /Sitemap: .*\/sitemap\.xml/);

  const sitemapRes = await fetch(`${origin}/sitemap.xml`);
  assert.equal(sitemapRes.status, 200);
  const sitemapXml = await sitemapRes.text();
  assert.match(sitemapXml, /<urlset/);
  assert.match(sitemapXml, /\/software\/localsend<\/loc>/);

  const llmsRes = await fetch(`${origin}/llms.txt`);
  assert.equal(llmsRes.status, 200);
  assert.match(await llmsRes.text(), /LocalSend/);

  const llmsFullRes = await fetch(`${origin}/llms-full.txt`);
  assert.equal(llmsFullRes.status, 200);
  assert.match(await llmsFullRes.text(), /LocalSend/);

  const rssRes = await fetch(`${origin}/rss.xml`);
  assert.equal(rssRes.status, 200);
  assert.match(rssRes.headers.get("content-type") ?? "", /application\/rss\+xml/);
  const rssXml = await rssRes.text();
  assert.match(rssXml, /<rss version="2\.0"/);
  const feedItem = rssXml.match(/<item>\s*<title>[^<]+<\/title>\s*<link>([^<]+)<\/link>/);
  assert.ok(feedItem, "RSS must contain a titled software entry");
  const feedLink = new URL(feedItem[1]);
  assert.equal(feedLink.origin, origin);
  assert.match(feedLink.pathname, /^\/software\/[^/]+$/);
  assert.equal((await fetch(feedLink)).status, 200);

  const chatPage = await fetch(`${origin}/chat`);
  assert.equal(chatPage.status, 200);
  const chatHtml = await chatPage.text();
  assert.match(chatHtml, /id="__INITIAL_DATA__"[^>]*>\{"route":"chat"\}/);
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
  assert.match(await collectionsRes.text(), /开源平替与场景装机合集/);

  const colDetailRes = await fetch(`${origin}/collections/airdrop-alternatives`);
  assert.equal(colDetailRes.status, 200);
  assert.match(await colDetailRes.text(), /AirDrop 跨平台开源平替/);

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
  assert.match(await policy.text(), /收录原则与下载校验说明/);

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
