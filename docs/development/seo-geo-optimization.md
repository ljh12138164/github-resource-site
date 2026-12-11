# 软架 SoftRack SEO/GEO 深化与合集纠偏

## Background

线上核对 `software.ljhboard.cn` 页面源码与 `/api/software`、`/api/collections` 实时数据后发现三类可落地改进点：
1. 首页及大部分 `/software/:slug` 详情页 `<title>` 超过 60 半角宽度，且除 3 个硬编码 `slug` 外其余 770+ 详情页缺少中文功能定位词，`<meta description>` 仅用 `.slice(0, 160)` 粗暴截断；分类/标签筛选页缺少具体代表软件名称。
2. 数据库 `collections` 中 `local-ai-desktop`、`snipaste-obs-alternatives`、`teamviewer-alternatives`、`media-players-tools` 的 `featured_slugs` 指向未收录项目（如 Cherry Studio、Jan、ShareX、Flameshot、MPV、IINA），且宽泛 `filter_tags` 使 `notepad-plus-alternatives` 混入计算器/待办工具、`developer-workbench` 混入视频下载命令行工具、`local-ai-desktop` 把短视频生成器排在首位。
3. 专题详情页缺乏供搜索引擎与大模型直接抽取的结构化对比表。

## Scope

- [`apps/web/src/lib/seo.ts`](../../apps/web/src/lib/seo.ts)：
  - 收紧 `SITE_DEFAULT_TITLE` 至 `52` 半角宽度；新增 `halfWidthLength()`、`truncateHalfWidth()` 与句末/子句优先截断函数 `truncateMetaDescription()`。
  - `buildDetailSeo()` 为高频开源软件补充精准中文定位词并自动基于已审标签/分类推断定位词，通过分级标题模板保证所有 `/software/:slug` `<title>` 不超过 `60` 半角宽度且摘要在完整句末/分句收束。
  - `buildCatalogSeo()` 在单维度分类/标签/平台描述中自动带入前 3 款实际收录软件名；`buildCollectionDetailSeo()` 控制标题 `<= 60` 半角宽度并在摘要缺失代表软件名时自动补全；同步修正 `buildCollectionsIndexSeo()` 专题文案。
- [`db/022-seo-collections-cleanup.sql`](../../db/022-seo-collections-cleanup.sql)：核对线上真实已发布 781 款软件清单后，重写 8 个合集的 `featured_slugs` 并清空宽泛 `filter_category`/`filter_tags`，消除失效占位与跨类噪音。
- [`apps/web/src/pages/CollectionDetail.tsx`](../../apps/web/src/pages/CollectionDetail.tsx)：新增“选型速览对比”4 列表格（软件、核心定位、支持平台、开源协议），提升用户决策效率与 GEO 可抽取性。
- [`tests/api.test.ts`](../../tests/api.test.ts)：补充首页、长名详情页、分类页与合集页的半角宽度、`<= 160` 摘要收束及实体词注入断言。

## Acceptance criteria

- `SITE_DEFAULT_TITLE`、所有详情页（含超长文件名）与合集详情页 `<title>` 均控制在 `60` 半角宽度以内且带明确中文核心定位/品牌标识；`<meta description>` 在 `160` 字符内按句末或分句平滑收束。
- `db/022-seo-collections-cleanup.sql` 引用的全部 `slug` 均在当前已发布目录中真实存在，清理后合集不再出现计算器、视频下载 CLI 或未收录软件断档。
- `pnpm typecheck`、`pnpm test`、`pnpm build` 与 `pnpm test:production`（若本机具备运行时环境）验证通过。
