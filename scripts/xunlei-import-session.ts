import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { link, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { openXunleiSession } from "./xunlei-session.ts";

async function main() {
  const source = readFileSync(0, "utf8").trim();
  const match = /^fetch\(\s*("(?:[^"\\]|\\.)*")\s*,\s*(\{[\s\S]*\})\s*\)\s*;?$/.exec(source);
  if (!match) throw new Error("请在 Chrome 的「网络」面板右键点击一条请求，选择「复制为 fetch」");

  let url: URL;
  let headers: Headers;
  try {
    url = new URL(JSON.parse(match[1]!));
    headers = new Headers(JSON.parse(match[2]!).headers);
  } catch {
    throw new Error("剪贴板中的 fetch 请求格式不正确");
  }
  if (url.origin !== "https://api-pan.xunlei.com" || !url.pathname.startsWith("/drive/v1/")) {
    throw new Error("请复制 api-pan.xunlei.com 上的网盘请求，例如 files 或 about");
  }

  const required = ["authorization", "x-device-id", "x-client-id", "x-captcha-token"];
  const missing = required.filter((name) => !headers.get(name)?.trim());
  if (missing.length) throw new Error(`这条请求缺少 ${missing.join("、")}，请复制另一条迅雷网盘请求`);
  if (!/^Bearer \S+$/.test(headers.get("authorization")!)) {
    throw new Error("这条请求没有已登录的迅雷访问令牌");
  }
  const session = Object.fromEntries(required.map((name) => [name, headers.get(name)]));
  const destination = process.argv[2] ?? path.join(homedir(), ".config/openpick/xunlei-session.json");
  const temporary = destination + "." + randomUUID();
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, JSON.stringify(session) + "\n", { flag: "wx", mode: 0o600 });
    const { request } = await openXunleiSession(temporary);
    const account = await request<{ kind?: string }>("about");
    if (account.kind !== "drive#about") throw new Error("迅雷没有接受这条请求的登录会话");
    await link(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
    await rm(temporary + ".refresh.sqlite", { force: true });
  }
  console.log("迅雷会话已导入并验证，可以运行上传脚本");
}

try {
  await main();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === "EEXIST") {
    console.error("原来的迅雷会话文件已保留，请先验证现有会话");
  } else {
    console.error(error instanceof Error ? error.message : "迅雷会话导入失败");
  }
  process.exitCode = 1;
}
