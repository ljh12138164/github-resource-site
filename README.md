# 软架 SoftRack · 开源软件精选

React + Vite + Nitro + Hono，使用 Hono RPC 共享类型、Zod 校验请求。前端为 SPA，未启用 SSR。

## 本地运行

需要 Node.js 24+ 和 pnpm 12.18.0。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 会一次性自动完成：生成 `.env`（若不存在，保留已有配置）→ `docker compose up -d --wait postgres` 拉起本地 PostgreSQL（`127.0.0.1:55432`）→ 执行 `pnpm db:init` 迁移并补齐示例数据 → 启动 Vite SSR 开发服务器，直接打开 `http://localhost:3000/` 即可访问。如需仅启动 Web（数据库已运行），可运行 `pnpm dev:web`；如需 Docker 完整镜像预览，可运行 `docker compose --profile app up -d --build --wait`（端口 `3100`）。

首页可按名称、用途和分类实时筛选，点击条目即可查看使用说明、官方发布页和官方安装包。后台管理入口不在前台导航公开展示；仅支持通过本机回环地址（如 `http://localhost:5173/admin` 或本机/SSH 隧道转发至 `127.0.0.1:3100/admin`）访问并输入 `.env` 中的 `ADMIN_TOKEN` 进行录入、编辑、发布与下架（经代理转发或公网域名访问时 `/admin`、`/api/admin/*` 与 `/api/mcp` 均返回 404）。口令仅留在当前页面内存中。

## macOS 桌面 Worker

桌面应用仅使用 Tauri 和系统 WebView。Worker 在应用附带的 Bun 子进程中运行，不开放本机控制端口。

在目标架构的 Mac 上准备 Node.js 24、pnpm、Bun 1.4.5、Rust 和 Xcode Command Line Tools，然后运行：

```sh
pnpm install --frozen-lockfile
pnpm desktop:tauri:dev
# 原生 app 与 DMG：
pnpm desktop:tauri:build
```

Tauri 不会把访问凭证编进应用。从 Finder 使用时，可在本机 `~/.config/openpick/worker.env` 配置现有 Worker 所需环境变量，不要把该文件提交到 Git。构建本身不需要生产配置；本地测试请使用隔离的应用数据与测试端点。首次启动且没有现有设置时，导入旧版 OpenPick Worker 的桌面设置，保留旧版历史文件。工具链见 [Tauri 官方前置条件](https://v2.tauri.app/start/prerequisites/)。

### Mac 周刊采集

在一台常驻 Mac 的 `~/.config/openpick/worker.env` 设置 `WEEKLY_CONSUMER_ENABLED=1`，完全退出并重新打开桌面应用。仅常驻模式消费周刊任务，单次运行和试跑均不消费。确认 `weekly_scheduler_state.last_poll_at` 持续刷新，再按需启用数据库的 `board_enabled`、`stars_enabled`、`issue_enabled`

北京时间每天 22:00 抓取全球日榜，次日 00:00–00:30 采集跟踪仓库的 Star，每周一 09:00 汇总上周。窗口内 Mac 需要唤醒且能联网。首次部署没有历史观测时不补造数据

本地写稿使用 `LLM_URL`。启用 Gemini 回退需在同一文件中配置 `GEMINI_EDGE_URL`、`WEEKLY_GEMINI_MODEL` 和专用的 `WEEKLY_GEMINI_TOKEN`，请勿将真实令牌写入仓库

## 模板来源

实际执行官方生成器后接入业务，未手写替代模板：

```sh
pnpm dlx nitro@3.0.261103-rc create . --template vite --packageManager pnpm --no-install --force
pnpm create vite work/react-template --template react-ts --no-interactive
```

第二个命令在工作区的临时目录执行，React 模板的入口与组件结构被并入本项目 `src/`。Nitro 模板创建在项目根目录，原立项内容保存在技术文档中。

Nitro 官方模板当前采用 **3.0.261103-rc**，项目锁定该版本并保留依赖锁文件，避免升级时混用 v2/v3 API。

## 类型安全与运行时校验

- `shared/repository.ts`：Zod 请求结构、必填约束、长度与格式限制，拒绝额外字段。
- `server/app.ts`：链式注册 Hono 路由，使用 `zValidator` 和 `c.req.valid()`；导出 `type AppType = typeof app`。
- `src/lib/api.ts`：仅通过 `import type` 引用 `AppType`，创建 `hc<AppType>("/")`。
- `src/pages/`：通过 RPC 客户端查询目录、详情和提交管理表单，页面类型来自接口返回值。
- `tests/rpc.types.ts`：包含故意错误输入的 `@ts-expect-error` 检查，保证丢失类型推导时类型检查失败。

RPC 提供编译期约束，Zod 提供真实 HTTP 请求的运行时校验；类型不会代替服务器校验。双方共用严格 TypeScript 配置。当前 Zod 校验请求，响应类型由 Hono `c.json()` 推导，并不宣称 RPC 自动执行响应数据的运行时校验。

## 目录

```text
src/                          # React 客户端
  lib/api.ts                  # Hono RPC 客户端
server/
  app.ts                      # Hono API 与 AppType
  routes/api/[...path].ts      # Nitro 将 /api/** 交给 Hono
shared/repository.ts          # Zod schema
shared/software.ts            # 目录与录入校验
db/                           # PostgreSQL 迁移与首批软件资料
tests/                        # API、类型约束和生产产物验证
.github/workflows/ci.yml       # Linux CI 检查与镜像构建
nitro.config.ts
vite.config.ts
Dockerfile
docs/tech-stack.md
```

## 检查与生产运行

```sh
pnpm typecheck
pnpm test
pnpm test:db
pnpm build
pnpm test:production
```

`test:db` 和 `test:production` 使用 `.env` 对应的本地测试数据库。生产产物测试会启动临时服务验证静态页面、RPC 路由和数据库连接。`build` 自带类型检查，生成 `.output/public` 和 `.output/server`。

API：

| 路径 | 功能 |
| --- | --- |
| `GET /api/health` | 健康检查 |
| `GET /api/ready` | PostgreSQL 连通性 |
| `GET /api/software`、`GET /api/categories` | 软件列表、搜索和分类 |
| `GET /api/software/:slug` | 已发布软件详情 |
| `GET /api/software/:slug/download/:kind` | 跳转到官方地址并统计入口点击 |
| `GET /api/admin/software`、`POST /api/admin/software`、`PUT /api/admin/software/:id` | 需要 Bearer 令牌的管理接口 |
| `POST /api/repositories/inspect` | JSON `{ owner, name }`，返回规范化仓库入口；非法输入返回 JSON 400 |
| 未知 `/api/**` | JSON 404，不能被 SPA 回退吞掉 |

下载入口统计仅记录官方下载点击。

## 软件版本和存储清理

GitHub 新版安装包入库后，官网入口继续按官方发布更新。消费者网盘镜像的入口、同步和校验任务已移除；此次改动不会删除旧网盘文件，也不需要清除历史数据库记录。 升级服务端前或同时，请先停止或更新旧 Worker（包括旧桌面版和命令行版）；旧版仍可能定时请求已移除的网盘接口并重试。

Cloudflare R2 仍用于软件图片等站内资源，不属于安装包镜像。授权 Worker 可通过 `POST /api/worker/storage-cleanup/preview` 盘点候选图片，通过 `GET /api/worker/storage-cleanup` 查看汇总。自动盘点不删除对象；只有显式运行 `pnpm media:cleanup --apply` 才会执行清理，且仅清理连续七天无站内引用、对象已存在至少七天的图片。

## CI 与部署边界

GitHub Actions 运行 API、数据库和生产测试，并构建以提交 SHA 标记的 Linux 镜像。推送到 `main` 或手动运行 `main` 的工作流时，验证通过后会将镜像通过受限 SSH 交付到北京 ECS。Web 容器以非 root 用户运行。

生产目录为 `/opt/stacks/openpick`，Nginx 将 [software.ljhboard.cn](https://software.ljhboard.cn) 转发到 `127.0.0.1:18105`。发布脚本先初始化独立 PostgreSQL 数据库，再启动并验证 Web。新镜像未通过健康检查时，脚本恢复上一个已验证的 Web 镜像。GitHub `production` 环境使用 `DEPLOY_HOST`、`DEPLOY_SSH_KEY`、`DEPLOY_KNOWN_HOSTS` 和 `PUBLIC_URL`。

### AI 找软件与 Wiki 首次发布

发布镜像自带 `017-software-wiki` 和 `018-import-software-wiki`。GitHub Actions 部署时会先建字段和失效触发器，再将 639 张已生成的用途卡按 slug 和源资料 SHA-256 匹配到已发布软件，只填充空卡。迁移记录与写入在同一个 PostgreSQL 事务内提交。发布后，即使重跑工作流也会保留已有卡片。可在生产数据库只读检查覆盖数：

```sql
SELECT count(*) AS published,
       count(*) FILTER (WHERE "wikiScenario" <> '') AS ready
FROM software WHERE published;
```

Mac 的公网模型入口为 `https://llm.ljhboard.cn/v1`。让该入口和 Tauri Worker 的 `LLM_URL` 共用一个聊天实例，以 `MiniCPM5-15B-A2.5B` 发布。Web 和 Tauri Worker 根据 `/v1/models` 优先使用 `MiniCPM5-15B-A2.5B`。切换实例后重启 Tauri Worker，重新读取模型列表。Web 在切换期间也接受 `qwen3.5-9b`，模型可用时 `GET /api/software-chat` 返回 `{"available":true}`。Worker 会为缺失或源资料更新的条目生成 Wiki 卡片，现有卡片可继续参与混合检索。

## 官方参考

- [Nitro 快速开始](https://nitro.build/docs/quick-start)
- [Nitro Vite 集成](https://nitro.build/docs/vite)
- [Hono RPC](https://hono.dev/docs/guides/rpc)
- [Hono Validation](https://hono.dev/docs/guides/validation)

项目目标和运行资源背景见 [技术方案](docs/tech-stack.md)。
