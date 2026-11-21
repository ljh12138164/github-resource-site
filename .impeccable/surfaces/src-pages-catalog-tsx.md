---
version: 1
slug: "src-pages-catalog-tsx"
primary_target: "src/pages/Catalog.tsx"
related_targets: ["src/pages/Detail.tsx","src/pages/Admin.tsx","index.html"]
---

# Surface Brief: 开源软件精选（全站目录、详情与资源管理）

- **Mode:** Operate（高速扫描工具索引 + 双通道可信查验）
- **Scope:** 目录首页（`/`）、软件详情页（`/software/:slug`）、资源管理后台（`/admin`），并同步提供封装 MCP 接口（`/api/mcp`）支持 Agent 自动保存软件页面记录与百度网盘备用链接。
- **Approved Comp:** `.impeccable/mocks/comp-1-ledger.png`（方案 1 · 样刊总账目录）
- **Visual World:** `emigre-bitmap-specimen`（seed `7e725926`）—— 新闻纸底 `#F2F0EB`、油墨黑 `#0A0A0A`、朱红信号色 `#E5011A`、1px 网格线、0px 直角与阶梯像素边角、60LPI 网点/点阵图案块、等倍像素英文展示字搭配清晰可读的中文无衬线正文，以及「点阵 / 平滑」渲染模式切换开关。
- **Key Guardrails:** 拒绝虚假下载量/星级/评分；目录行一眼看清分类、平台、许可、版本与一句用途；明确区分官方来源与百度网盘备用入口（`整理中` 使用克制虚线/描边态而非醒目红色按钮）；管理端与 MCP 共用 `shared/software.ts` Zod 校验。
