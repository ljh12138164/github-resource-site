# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users and purpose

面向中文用户的 GitHub 开源软件精选目录。访客按关键词、分类、平台或备用网盘筛选工具，在参考 OpenAlternative 风格的三列卡片与详情分栏布局中直接查看项目图标（取自 GitHub 仓库）、本地模型整理的 AI 中文概要、GitHub 原版 README、当前系统适配的安装包版本提醒、SHA-256 校验值与官方/备用网盘下载入口；站点维护者通过本机回环受限的管理后台或受保护 MCP 工具维护软件记录与网盘备用链接。

## Stack and constraints

React 19 SPA、React Router、Vite 8、Tailwind CSS v4（`@tailwindcss/vite`）、Nitro v3、Hono + Hono RPC、Zod、`drizzle-orm/postgres-js` + PostgreSQL，以及受本地回环校验与 Bearer 鉴权保护的 Streamable HTTP MCP 服务端点（`POST /api/mcp`）。支持通过 `scripts/ai-worker.mjs` 持续同步 GitHub 原版 README，并调用 Mac 本地模型（经 Cloudflare 域名或 Tailscale 内网 OpenAI 兼容接口 `LOCAL_LLM_URL`）持续整理项目中文概要。暂不考虑 SSR。项目在 `D:\code\github-resource-site`，沿用本机 CI 镜像构建与发布模式。

## Scope

公开目录（`/`）与详情页（`/software/:slug`），支持 URL 同步的防抖实时搜索、`/` 快捷键、系统与备用网盘筛选、排序、整行/卡片点击与同类推荐、浏览器当前系统架构适配提醒、官方/网盘 302 跳转计数、GitHub README 原文安全渲染，以及仅限本机回环直连的后台管理（`/admin`）、README 抓取、AI 概要任务与 MCP 工具集（`list_software`、`get_software`、`upsert_software`、`bind_baidu_link`）。后续扩展全自动拉取流程时需按访客操作系统与 CPU 架构（如 Windows x64/arm64、macOS arm64/x64、Linux 等）分别识别与归档对应安装包版本；外链点击仅统计在本站打开链接的次数，不代表实际下载或成交；无网盘链接时提示「暂无备用网盘」，不编造下载量、佣金、用户反馈或安全扫描结论。

## Open decisions

站点域名、正式部署身份与公开网盘分享方式尚未确定。如需远程访问后台管理，需显式通过内网隧道或 `ADMIN_ALLOW_REMOTE=true` 受控放行。
