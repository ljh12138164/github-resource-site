import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { zValidator } from "@hono/zod-validator";
import { repositoryInput } from "@openpick/shared/repository";
import { getWiki } from "@openpick/server-core/wiki";
import { noticesEnabled } from "./submission-mail.ts";
import { submitRepository } from "./submissions.ts";
import { catalog } from "./catalog.ts";
import { handleImageProxyRequest } from "./image-proxy.ts";
import { softwareChat } from "./software-chat.ts";
import { workerApi } from "./worker-api.ts";

export const app = new Hono()
  .basePath("/api")
  .get("/submissions/options", (c) => c.json({ email: noticesEnabled() }))
  .post("/submissions", bodyLimit({ maxSize: 1024 }), submitRepository)
  .get("/health", (c) => c.json({ status: "ok" }, 200))
  .get("/wiki/:slug", async (c) => {
    const card = await getWiki(c.req.param("slug"));
    return card ? c.json(card) : c.json({ error: "知识卡尚未生成" }, 404);
  })
  .get("/img", (c) => handleImageProxyRequest(c.req.raw))
  .post(
    "/repositories/inspect",
    bodyLimit({ maxSize: 4_096 }),
    zValidator("json", repositoryInput, (result, c) => {
      if (!result.success) {
        return c.json({
          error: "请检查仓库信息",
          issues: result.error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          })),
        }, 400);
      }
      return undefined;
    }),
    (c) => {
      const { owner, name } = c.req.valid("json");
      return c.json({
        repository: {
          owner,
          name,
          fullName: `${owner}/${name}`,
          url: `https://github.com/${owner}/${name}`,
        },
      }, 200);
    },
  )
  .route("/software-chat", softwareChat)
  .route("/worker", workerApi)
  .route("/", catalog)
  .notFound((c) => c.json({ error: "接口不存在" }, 404))
  .onError((error, c) => {
    if (error instanceof HTTPException) {
      const msg =
        error.status === 401
          ? "管理凭据无效或未提供"
          : error.status === 413
            ? "请求体过大"
            : error.status === 429
              ? "请求过于频繁"
              : "请求格式不正确";
      return c.json({ error: msg }, error.status);
    }
    const dbCode =
      ("code" in error ? error.code : undefined) ??
      (error.cause && typeof error.cause === "object" && "code" in error.cause ? error.cause.code : undefined);
    if (dbCode === "23505") return c.json({ error: "该软件标识已存在" }, 409);
    console.error("API failure:", {
      method: c.req.method,
      path: c.req.path,
      name: error.name,
      code: dbCode,
      message: error.message,
    });
    return c.json({ error: "请求处理失败" }, 500);
  });

export type AppType = typeof app;
