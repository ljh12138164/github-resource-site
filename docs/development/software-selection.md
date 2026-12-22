# 软件选型与 Markdown 实现方案

[返回路线图](../roadmaps/software-selection-and-weekly.md) · 第 1、3、4 项 · 设计稿，基于 `33e9bc8`

用户要找一款同时支持 Windows 和 macOS、最近 90 天有推送、提供 Windows ARM64 安装包的图形界面软件。目录负责筛出证据齐全的项目，对比页解释每个条件，复制结果时保留证据和来源。三个入口必须对同一份数据给出相同答案

## 1. 先交付复制功能

### 入口与输出

在 [Detail](../../apps/web/src/pages/Detail.tsx)、[CollectionDetail](../../apps/web/src/pages/CollectionDetail.tsx) 和 [Compare](../../apps/web/src/pages/Compare.tsx) 的分享区接入一个 `MarkdownActions` 组件。替代品沿用合集详情，按 `kind=alternative` 加入被替代产品名。保留原有分享链接，移动端将次要操作放进同一菜单

| 操作 | 数据源 | 输出 |
| --- | --- | --- |
| 复制 Markdown | 本页对应的独立 `.md` | 按 UTF-8 读取完整文本，保留末尾换行、转义和来源，不重新排版 |
| 复制给 AI | 页面已经加载的本地化结构化资料 | 问题、对象、已知条件、摘要、待确认项、网页和 Markdown 两个绝对地址 |
| 复制 Markdown 链接 | 同一地址生成器 | 仅复制绝对地址，不下载正文 |
| 下载 .md | 校验后的正文 | `text/markdown;charset=utf-8` Blob，文件名取规范路径末段和语言，下载后释放对象 URL |
| 复制当前对比表 | 第 4 节的可见行模型 | 横向表格和判断依据，只在有 2–3 款软件时可用 |

[现有服务端](../../apps/web/server/software-markdown.ts)已提供独立文档和内容协商。抽出 `markdownHref(localizedPath)` 给 Web、HTML alternate 和 [MCP](../../apps/web/server/public-mcp-tools.ts) 复用。基于当前路由构造，不能依赖单页导航后可能仍指向前一页的 head 标签。去掉查询串和片段，使用站点同源地址

| 页面 | 网页路径 | 独立文档 |
| --- | --- | --- |
| 英文详情 | `/software/localsend` | `/md/software/localsend.md` |
| 中文合集或替代品 | `/zh/collections/{slug}` | `/md/zh/collections/{slug}.md` |
| 日文三项对比 | `/ja/compare/a-vs-b-vs-c` | `/md/ja/compare/a-vs-b-vs-c.md` |

**AI 文本示例**（示例数据）

> 我需要 Windows ARM64 安装包，请根据下列资料比较甲和乙。缺少证据的地方请明确说明。
> 甲有当前版本的 ARM64 安装包。乙仅确认 x64，ARM64 待核实。
> 网页 https://software.ljhboard.cn/zh/compare/a-vs-b
>
> 资料 https://software.ljhboard.cn/md/zh/compare/a-vs-b.md

用 `en / zh / ja / ko / es / de` 六套翻译键拼接。详情附用途、系统、版本和仓库，合集取前 5 项并说明总数，对比逐项列出当前约束和关键差异。正文建议最多 2,000 个 Unicode 字符，超限先缩短摘要，两个来源放在限额之外。README、用户搜索原文、Cookie 和聊天记录不进入模板。只写入剪贴板，用户自行决定粘贴给谁

### 异步与失败路径

1. 组件以 `locale + 规范路径` 为身份，对比表另加规范化条件和 `diff`。使用菜单时才发起同源 GET，`cache: "no-store"`，不在列表预取所有 README
2. 在菜单打开或聚焦时可提前准备当前项。复用同一进行中的请求。只接受同源最终 URL、200、`text/markdown`、匹配的 `Content-Language` 和 `Content-Location`，空正文、HTML 错页和跨源跳转均失败
3. 路由、语言、对比对象变化时中止请求、递增请求序号、清空旧结果。写入前再比对序号，旧响应或旧回调不能改变新页面的状态。复制给 AI 和当前表格直接使用渲染时的结构化数据，页面资料已失效时禁用
4. 浏览器可能要求[即时用户操作](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API)。已有文本在点击中调用 `writeText`，支持延迟数据的浏览器可在点击中提交 `ClipboardItem`。异步取回后失去权限则展示可选的只读文本、再次复制按钮和下载。仅在写入成功后用 `aria-live` 提示成功
5. 离线、超时或 5xx 展示重试，404 清空缓存并提示内容已下架。链接复制和现有网页分享独立可用。浏览器不支持剪贴板时不依赖权限预检

## 2. 维护数据与安装包证据

### 维护信息

[仓库身份及首次公开时间](github-weekly.md#仓库身份与首次公开时间)按仓库 ID 关联。[现有元数据刷新](../../packages/worker-core/src/tasks.ts)用资料 `updatedAt` 判断何时重查，[发行包解析](../../packages/server-core/src/github.ts)还会从 HTML 估算部分字段。新增独立的成功采集时间，避免一次摘要编辑推迟 GitHub 刷新，或把 README 同步时间当成发版时间

| 存储位置 | 拟增或复用字段 | 写入规则 |
| --- | --- | --- |
| `software` | 复用 `"pushedAt"`，新增 `github_archived boolean`、`repo_checked_at timestamptz` | [仓库元数据](https://docs.github.com/en/rest/repos/repos#get-a-repository)验证 ID 和公开状态后在同一事务写 `pushed_at`、`archived` 与成功时间。允许明确的空时间，字段缺失和请求失败不覆盖旧值 |
| `software` | `release_tag text`、`release_published_at timestamptz`、`release_checked_at timestamptz` | 获取 GitHub [最新正式 Release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) 的 `tag_name`、`published_at`，排除草稿及预发布。标注为 GitHub 指定的 Latest，保留版本来源链接 |
| `software` | `supported_os text[]`、`ui_modes text[]`、`ui_source text` | 首轮按明确平台、已核实的当前版本包和人工确认值填充。界面类型优先保留人工标注，审核的 `cli / web_app` 可提供 CLI / Web 证据，`desktop / self_hosted` 单独出现不推断 GUI |
| `software_packages` | `verified_repo_url text`、`verified_arch text` | 校验通过时保存对应的软件仓库地址和可确认的架构。历史未处理、证据冲突时相应字段为空 |

另在 `software` 加 `packages_checked_version text` 和 `packages_checked_at timestamptz`，仅完整同步当前版本、未截断且解析成功时更新。清单过期、部分失败或手动删包后不能据此断言不支持。上述采集时间用于调度与新鲜度，公开日期按[内容修改时间](seo-geo-discovery.md#内容修改时间)单独判断

这些字段均为可空增量迁移，更新 [Drizzle 定义](../../packages/server-core/src/db.ts) 和 [共享类型](../../packages/shared/src/software.ts)。先补采再启用筛选。平台集合只接受明确列出的 Windows、macOS、Linux、Android、iOS，`跨平台` 不展开为五项。刷新平台时从原始声明和本次全部有效包重算，移除旧版本贡献的证据

- 本地 `syncMetaStage` 与远端 `runRemotePackagesAndMetaStages` 共用解析器。更新 [Worker 协议](../../packages/shared/src/worker.ts) 的 `meta`、`discover` 及 [远端目标选择与入库](../../apps/web/server/worker-api.ts)，按各自成功时间最早者派发，默认每 7 天刷新，失败独立退避。GitHub 观察时间早于库内记录的结果丢弃
- 对已确认公开的仓库，Latest 404 需再确认无正式版本才写「暂无正式版本」。限流、网络错误、权限不足保留旧值，未验证的 HTML 回退不刷新成功时间。`releaseNotesUpdatedAt` 只描述站内发布说明。维护刷新不切换下载版本
- 服务端返回 `asOf` 和原始 UTC 时间。SSR、首屏水合、比较函数和 Markdown 共用同一判定函数与本次请求的时钟。建议距成功采集超过 14 天标过期，仓库与 Release 分别判断。无采集时间、缺失或未来的推送时间判未知。已归档单独显示，保留可追溯日期
- 「近 N 天有推送」要求仓库状态已确认、未归档、采集新鲜且 `asOf − N × 24h ≤ pushedAt ≤ asOf`。N 取 30、90、365。筛选项写明「未归档且近 N 天有推送」。发版频率、Star、站内更新时间不参与判断
- 详情、对比及完整 Markdown 显示最近推送、正式版本、采集时间和来源。删除 [Compare 中的缺失日期回退](../../apps/web/src/pages/Compare.tsx)，替换为资料不足。前端按访问语言格式化，精确时间用 `<time datetime>` 保留

### 安装包判断

在 [共享发行包模块](../../packages/shared/src/release-packages.ts) 中提供纯函数，复用 [MCP 的来源与通用包检查](../../apps/web/server/public-mcp-tools.ts)。[写入路径](../../packages/server-core/src/catalog-store.ts)用数据库内的软件仓库地址和实际包字段计算验证结果，远端 Worker 不能直接指定「已验证」

1. 要求 `softwareId` 和当前 `version` 一致。仅计入同一 GitHub 项目的 HTTPS Release 资源，核对 owner、repo、解码后的 tag、文件名和资源路径。拒绝凭据、控制字符、非法转义、跨库地址和普通发布页。跳转后的 CDN 地址不单独作为证据
2. 系统、格式和架构都从同一个资源核验。统一 `amd64 / x86_64 → x64`、`aarch64 → arm64`、`arm → arm32`，先匹配完整词元。文件名和记录冲突或架构未知时，不满足指定架构。普通 DMG 默认推断的 `universal` 不算证据
3. 有明确 `universal / universal2 / all-arch` 且无具体架构冲突的包可满足 x64 或 arm64，不推断 x86、arm32。精确架构优先。先统一 Worker、解析器与 MCP 的枚举再开放 riscv64 选项
4. `sha256=1` 只认该包的 64 位十六进制值，标为「提供校验值」。不使用软件级摘要替代，也不声称已校验文件内容
5. 保留所有合格原始记录。过滤、对比与 `get_download_package` 先在所有当前版本包上匹配，再限量和调用 `selectPreferredPackages`。详情提供「全部官方安装包」，用户能下载实际命中格式。换仓、换版本或更新资源时同步失效或重建验证结果

## 3. 高级组合筛选

### URL 与接口

保留 `/catalog`、`/category/{slug}` 和 `GET /api/software`。API 示例对应本文开头的需求，用户另外要求提供校验值，安装包允许 EXE 或 MSI

```text
/api/software?lang=zh&platforms=windows,macos&ui=gui&pushedWithin=90&os=windows&arch=arm64&formats=exe,msi&sha256=1&page=1
```

在 [catalogQuery](../../packages/shared/src/software.ts) 旁新增同一套解析和序列化函数。参数值使用语言无关的标识。已知字段非法返回 400 和字段名，网页提供移除无效条件的链接。旧 URL 和 API 未提供新参数时行为不变

| 参数 | 值域与语义 |
| --- | --- |
| `q / category / tag / sort / page / limit / lang` | 沿用现有约束、分类别名、翻译搜索和排序。网页语言由路径决定，API 显式传 `lang`，包括英文 |
| `platform` | 保留旧单值匹配。能无损对应新系统标识的旧链接可在编辑筛选时转换。与 `platforms` 同传报错 |
| `platforms` | `windows,macos,linux,android,ios` 的子集，要求全部支持，顺序无关 |
| `minStars / license` | 非负整数，最大 10,000,000。许可证用单个规范 SPDX 标识精确匹配，未知或复合文本不做子串匹配 |
| `pushedWithin / ui` | `30 / 90 / 365` 天，`gui,cli,web` 任选，未知不命中 |
| `os / arch / formats` | 目标系统单选，架构单选，格式多选。架构和格式需指定目标系统。格式枚举来自官方包解析器，按小写编码，`tar.gz` 作为一项 |
| `official / sha256` | 仅传 `1` 或省略。任何下载条件都隐含「存在当前版本官方包」，未指定系统时可在任一系统找包 |

不同组同时满足。列表为单个逗号分隔值，拒绝重复参数、空元素和未知枚举，限制长度和项数，去重并按固定枚举顺序输出。清空 `os` 时同时移除架构、格式。`platforms` 是最低支持范围，`os` 可以再要求其他目标系统

### 筛选页索引规则

[buildCatalogSeo](../../apps/web/src/lib/seo.ts) 的 `isMultiFacet` 目前只计分类、标签和旧 `platform`。首个新条件上线时就要把解析后的高级条件传给 SSR 和客户端共用的 SEO 函数

- 在 `/catalog` 或 `/category/{slug}` 上，只要有效查询含 `platforms / minStars / license / pushedWithin / ui / os / arch / formats / official / sha256` 任一项，就输出 `noindex, follow`，不输出 hreflang，不进 Sitemap。按参数是否存在判断，覆盖 `minStars=0`、组合条件、分页和零结果
- 分享、翻页和语言切换保留条件。canonical 沿用本语言分类或目录入口，去掉高级条件和筛选页码。移除最后一项后重新按原有关键词、单条件、多条件、薄分类和普通分页规则计算，不能沿用上一次的 robots
- 筛选控件按需更新地址，不预生成所有组合的链接。保留爬虫读取 [noindex](https://developers.google.com/search/docs/crawling-indexing/block-indexing) 的路径，避免再用 robots.txt 封禁同一批 URL。非法值走参数错误流程，不降级成可索引的无条件列表

### 查询、缓存与交互

把条件加入 [buildCatalogConditions](../../apps/web/server/catalog-queries.ts)，复用 `queryPublishedSoftwarePage` 的总数、页码钳制和稳定排序。列表值在服务端映射为库内大小写。下例为带目标包的参数化查询片段，实际用 Drizzle 逐项拼装，仅生成存在的条件

```sql
WHERE s.published
  AND s.supported_os @> $1::text[]
  AND s.ui_modes && $2::text[]
  AND s.github_archived IS FALSE
  AND s.repo_checked_at BETWEEN $3::timestamptz - interval '14 days' AND $3
  AND s."pushedAt" BETWEEN $4::timestamptz AND $3
  AND EXISTS (
    SELECT 1 FROM software_packages p
    WHERE p."softwareId" = s.id AND p.version = s.version
      AND p.verified_repo_url = s."repositoryUrl"
      AND p.os = $5 AND p.verified_arch = ANY($6::text[])
      AND p.format = ANY($7::text[])
      AND p.sha256 ~ '^[0-9A-Fa-f]{64}$'
  )
```

`$3` 为 `asOf`，`$4` 为按同一时钟算出的下界。Windows ARM64 示例中 `$5` 为 `Windows`，`$6` 为 `{arm64,universal}`，`$7` 为 `{EXE,MSI}`。一个相关子查询保证同包满足全部条件，主查询每款软件一行。计数和分页使用同一条件、时钟和短只读事务快照，沿用原排序，以软件 ID 打破平局

- 先利用已有 `("softwareId", version, "fileName")` 唯一索引。在生产量级的隔离样本运行 `EXPLAIN (ANALYZE, BUFFERS)` 比较首屏、深分页、无匹配及高频架构组合。证实需要后再加已发布记录的平台 GIN 或当前包复合索引
- [API](../../apps/web/server/catalog.ts)、[SSR](../../apps/web/src/entry-server.tsx)、[水合数据](../../apps/web/src/lib/ssr-data.ts) 和 [Catalog](../../apps/web/src/pages/Catalog.tsx) 共用规范化条件。保留 API 旧的无分页模式，网页固定传 `page`，首屏和翻页使用相同页长
- 语言、分类路径和完整规范化查询共同决定初始数据是否复用、请求去重和缓存键。网址重定向与语言切换保留合法条件。高级筛选页首版禁用共享 HTML 缓存，避免不同查询共用 SSR 结果。普通目录保持原缓存策略
- 桌面提供筛选面板，移动端抽屉内编辑草稿，确认后一次更新 URL。顶部显示可删除条件、匹配数与重置，变更条件回到第 1 页。搜索防抖并中止旧请求，前进后退从 URL 重建。零结果可移除单项，不能静默放宽条件。全站分类数和当前结果数分别标注

## 4. 智能对比与仅看差异

### 页面状态与数据来源

[选中列表](../../apps/web/src/lib/compare.tsx)继续只保存软件标识和展示信息。[对比 URL](../../apps/web/src/lib/compare-url.ts)维持排序去重的 2–3 个 slug，`/api/compare` 和 MCP 原有上限保持不变。四项 MCP 对比不生成网页链接

- 进入对比时带入第 3 节的结构化约束。用途从规范分类、标签或页面上的用途选项取得。输入的自由文本不自动进入分享或 AI 文本。`diff=1` 表示仅看差异。示例为 `/zh/compare/a-vs-b?os=windows&arch=arm64&diff=1`
- 新增、移除软件、纠正顺序、切换语言都保留条件。分享网页包含视图参数。`diff=1` 和设备条件只改变展示，canonical 始终由 [buildCompareHref](../../apps/web/src/lib/compare-url.ts) 生成同语言、排序去重、无查询串的完整对比地址。独立 Markdown、MCP 的 `markdownUrl` 也从该地址生成
- [buildCompareSeo](../../apps/web/src/lib/seo.ts) 仍按有效精选指南判断索引资格。精选组合只提交规范页，临时组合始终 `noindex, follow`。Sitemap 和 hreflang 不列个人视图。带条件的 SSR 响应绕过共享缓存，避免下一位用户只看到差异行
- [queryCompareSoftware](../../apps/web/server/catalog-queries.ts) 在精简安装包列表前新增 `packageFacts`，按当前版本返回去重的 `{os, arch, format, hasSha256}` 证据及清单完整状态。保留原 `packages` 供推荐展示。返回 `asOf` 和各项检查时间。SSR 和 API 用同一读模型，缺项沿用网页 404 与 API 已有缺项语义

### 判断和输出

建议用纯函数 `buildComparison(entries, constraints, asOf)` 生成有固定 ID 的维度行。单元格包含规范值、证据来源和 `match / mismatch / unknown`，翻译层最后处理。不开模型请求

| 判断 | 示例 | 处理 |
| --- | --- | --- |
| 满足 | 同一 Windows ARM64 MSI 上有可信来源和合法摘要 | 展示版本、架构、格式和来源 |
| 明确不满足 | 要求至少 1,000 Star，已知只有 900，或已完整核实当前包清单且没有匹配项 | 指明未达到的条件或当前版本缺少的包 |
| 待确认 | 只有 x64 记录且清单不完整、架构冲突、维护数据过期、无界面证据 | 展示缺什么资料，不推断整个项目不支持 |

1. 每个条件独立求值，明确不满足优先，其次待确认，全部有证据才标满足。未指定偏好时只列事实。先展示匹配理由，再展示 `comparisonGuide`，不按 Star 决定胜者
2. 规范化平台集合、协议标识、架构别名和包元组，去重排序。大小统一为字节后比较，时间按同一 UTC 日比较。两边都缺失可折叠，已知与未知并列时保留并标注资料不足。部分差异不会因第三项未知而消失
3. 仅看差异过滤行，不改变软件列和选中状态。标题、来源、移除、下载与分享一直可见。无差异显示「已知维度相同」和「查看全部」，所有资料缺失时说明证据不足
4. 表格 DOM、移动端卡片、复制表格与 AI 差异摘要使用同一行集合。Markdown 转义竖线、反斜线、换行和链接，列顺序与屏幕一致，附资料时间与逐项来源。独立 `.md` 用相同模型输出全部维度，不读浏览器存储

## 5. 分批交付与验证

| 批次 | 实施范围 | 必过回归 |
| --- | --- | --- |
| S1 | 纯前端复制菜单、六语言键、路径函数 | 6 种语言 × 详情、合集、替代品、双项、三项。比对原始正文及末尾换行。覆盖拒绝剪贴板、HTML 伪成功、离线、下架、切换语言时慢响应 |
| S2 | 仓库身份迁移后补维护字段和安装包证据，先启用只读展示 | 固定时钟，30 / 90 / 365 天恰好边界与超出 1 ms、归档、缺值、过期、近期推送但长期未发版。实测旧 Worker 上报不会抹掉新字段 |
| S3 | 先上线多平台、Star、许可证、推送条件，再开放界面和下载筛选 | Windows x64 + macOS ARM64 不命中 Windows ARM64。旧版本、外仓、假通用包和跨包校验值不命中。同架构同时有 EXE 和 MSI 时筛 MSI 命中一次。SSR、API、切语言、分页总数一致。六语言逐项测十组合法查询（架构和格式带系统），核对首屏、站内切换和清空条件后的 robots、canonical、hreflang |
| S4 | 共享判定、条件传递、差异视图与导出 | 双项和三项全排列、已知与未知、全部相同、冲突证据、表格特殊字符。比较导出列和屏幕列。精选与临时组合分别带 `diff=1` 和设备条件，反序重定向及切语言保留视图，规范地址和公开文档不带参数 |

在 [API 测试](../../tests/api.test.ts) 与 [MCP 测试](../../tests/public-mcp.test.ts) 放规则表，[隔离库测试](../../tests/catalog.test.ts) 和 [MCP 数据库测试](../../tests/public-mcp-db.test.ts) 复用同一批软件与包。逐例断言 SQL 命中集合等于共享判定的 `match` 集合。在[生产构建测试](../../tests/production.test.mjs)验证 SSR、语言、响应头与文档。剪贴板授权、窄屏、焦点和历史导航另用真实浏览器验证

上线前记录旧查询延迟与结果集，按阶段比较新旧无条件查询的 slug、顺序和总数。出现错误安装包命中、下架泄露或跨语言串页，立即撤下对应入口并回退读路径，保留兼容字段和正确采样。执行命令见[路线图发布检查](../roadmaps/software-selection-and-weekly.md#发布检查)
