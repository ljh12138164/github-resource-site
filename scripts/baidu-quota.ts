import { readFileSync } from "node:fs";
import { keepAliveBaiduCookie, loadBaiduWebCookie } from "@openpick/server-core/baidu";

const cookiePath = process.argv[2];
const cookie = cookiePath ? readFileSync(cookiePath, "utf8").trim() : loadBaiduWebCookie();
if (!cookie) throw new Error("缺少百度网盘 Cookie");

const session = await keepAliveBaiduCookie(cookie);
if (!session.valid) throw new Error(`百度网盘登录检查失败 (errno=${session.errno})`);

const response = await fetch("https://pan.baidu.com/api/quota?checkfree=1&checkexpire=1", {
  headers: { Cookie: session.cookie, Referer: "https://pan.baidu.com/disk/main" },
  signal: AbortSignal.timeout(15_000),
});
if (!response.ok) throw new Error(`百度容量查询失败 HTTP ${response.status}`);
const data = await response.json() as { errno?: number; total?: number; used?: number };
const { total, used } = data;
if (data.errno !== 0 || !Number.isSafeInteger(total) || !Number.isSafeInteger(used) || total === undefined || used === undefined) {
  throw new Error(`百度容量查询未返回有效数据 (errno=${data.errno ?? "unknown"})`);
}

console.log(JSON.stringify({ totalBytes: total, usedBytes: used, freeBytes: Math.max(0, total - used) }));
