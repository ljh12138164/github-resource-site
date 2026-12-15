# 开源软件资源站技术方案

更新日期：2026-11-14。当前已按官方模板创建可运行项目，采用 React + Vite + Nitro + Hono，并接入 Hono RPC 与 Zod；未启用 SSR。

## 当前实现

| 部分 | 职责 |
| --- | --- |
| React + Vite | 浏览器渲染页面与交互 |
| Nitro 3 RC | Vite 插件、统一开发与生产构建，单一 Node 服务提供静态资源和 API |
| Hono | `/api` 路由、响应状态和请求处理 |
| Zod + `@hono/zod-validator` | 请求运行时校验与校验错误信息 |
| Hono `hc<AppType>` | 从后端链式路由推导请求及响应类型，前端只导入服务端类型 |
| PostgreSQL | 存储软件、发布状态、下载地址和入口点击 |

Nitro 官方 `vite` 模板和 Vite 官方 `react-ts` 模板已实际执行生成；项目采用单包目录结构，不为初始集成额外创建多应用 workspace。

当前锁定 Nitro `3.0.261103-rc`，使用其 v3 文档及显式导入。Nitro 负责运行服务，因此不再单独引入 Hono Node Adapter，也不需要独立前端 Node 服务。生产可由现有 Nginx 反向代理该服务。

## RPC 与校验约定

Zod schema 保存在 `shared/`；Hono 使用 `zValidator`，处理器仅使用 `c.req.valid()` 的已校验输入。路由按 Hono 官方建议链式注册，并导出 `typeof app`。客户端经 `import type` 引用类型，创建 `hc<AppType>`。请求及响应类型不另写一套手工接口。

当前示例接口接收 GitHub 作者/组织与仓库名，返回规范化的官方入口，用于验证 JSON 请求、客户端类型推导、400 错误及成功响应。它不调用 GitHub、不确认仓库存在、不保存内容。Zod 负责请求运行时校验；RPC 的响应类型推导不等于响应内容也经过 Zod 校验。

前后端使用 `strict: true`。类型检查中保留错误字段、缺失字段与错误字段类型的负例；若 RPC 类型退化为无约束，这些检查会失败。

参考：[Hono RPC](https://hono.dev/docs/guides/rpc)、[Hono Validation](https://hono.dev/docs/guides/validation)。

## 路由边界

`server/routes/api/[...path].ts` 是 Nitro 专用 API 路由，转发原始 Request 给 Hono。未知 API 返回 Hono JSON 404，不继续回退到 SPA。此行为已在真实生产产物测试中验证。

未采用“在 Nitro 兜底 server entry 中挂载所有 API”的方式：当前版本的兜底链会把 Response 404 当作未处理并继续渲染页面，导致未知 API 返回 200 HTML。

Nitro 为前端页面返回 `index.html`，React 在浏览器运行。静态资源正常提供，缺失 `/assets/` 文件返回 404。页面外壳返回 HTML 不等于页面正文在服务端渲染；任意前端路径的业务级不存在状态仍需前端按 API 结果处理。

参考：[Nitro Vite](https://nitro.build/docs/vite)、[Nitro 路由](https://nitro.build/docs/routing)。

## 首版产品范围

MVP 包含软件目录、分类、搜索、详情、下载跳转和单管理员发布流程，默认载入 LocalSend、Flow Launcher 和 Notepad4。每条软件记录对应一个展示版本，保留上游仓库、许可、平台和发布页。管理写入需要服务端核验的 Bearer 令牌。

下载跳转使用已登记目标 ID，记录本站外链点击；会员订单和佣金以推广渠道为准，不能把点击或下载按钮次数当作实际成交。当前推广资格、归因与提现状态另外核实。

## CI 与现有部署流程

已核对 `D:\code\rss-site`、`D:\code\site` 的 workflow、Dockerfile、Compose 与发布脚本，沿用 CI 构建镜像并按 SHA 标记的模式。服务器只加载运行产物，不承担应用编译。

当前添加的 CI 完成：锁文件安装、API 测试、类型检查与构建、生产产物测试、Linux Docker 镜像构建。后续绑定实际仓库、域名和部署身份后，再接现有受限 SSH、镜像打包加载、健康检查及失败回滚流程。本轮未发布或更改服务器配置。

Docker 多阶段构建仅把 `.output` 放入运行镜像，使用非 root 用户。安装脚本只明确允许构建依赖 esbuild，未全局放开所有依赖脚本。

## 运行资源与数据库

2026-11-14 15:20（北京时间）北京 ECS 只读采样：2 核，系统可见总内存 1682 MiB、可用约 532 MiB、Swap 使用约 532 MiB，根盘剩余约 17 GiB，共 13 个运行容器。CPU 负载较低；快照不等于新应用容量保证。

MVP 使用独立本地 PostgreSQL 容器和最多 5 个连接的应用连接池。本机 Docker 采样显示 Web 容器约 28 MiB，PostgreSQL 容器约 41 MiB。生产容量仍需根据实际数据库和请求量测量。

## 验证与限制

本地验证包括：API 正确输入与 Zod 非法输入、错误 JSON、未知 API、RPC 类型负例、React/Nitro 生产构建、静态资源与页面回退、浏览器中成功提交与错误提示。

已在本机 Docker Desktop 构建 Linux Node 24 镜像，Web 和 PostgreSQL 容器均健康。真实 PostgreSQL 集成测试覆盖录入、发布、搜索、下架、下载跳转与计数。GitHub Actions 已添加独立 PostgreSQL 测试服务，待推送运行。
