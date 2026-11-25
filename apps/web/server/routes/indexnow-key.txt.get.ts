import { defineHandler } from "nitro";

/** IndexNow 站点密钥校验端点（需配置 INDEXNOW_KEY，长度 8~128 位字母数字或连字符） */
export default defineHandler(() => {
  const key = process.env.INDEXNOW_KEY?.trim() ?? "";
  if (!/^[a-zA-Z0-9-]{8,128}$/.test(key)) {
    return new Response("Not Found", { status: 404 });
  }
  return new Response(key, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    },
  });
});
