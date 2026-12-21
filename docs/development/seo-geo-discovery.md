# 软架 SEO / GEO 实现方案 · 搜索与 AI 发现

[返回路线图](../roadmaps/software-selection-and-weekly.md) · 第 6 项 · 设计稿，基于 `33e9bc8` · 2026-12-21

用户从搜索结果进入软件详情后，应能判断软件能做什么、能否在自己的设备上运行、与同类工具有什么区别，并带着来源找到合适的官方安装包。网页、Markdown 和 MCP 对同一个版本给出一致的事实

本轮沿用[现有 MCP 与 GEO](openpick-public-mcp-geo.md)、[Markdown 内容协商](detail-markdown.md)和[合集选型表](seo-geo-optimization.md)。下文把 Gemini 调研中的判断与线上核查分开记录。P0、P1 和 P2 均待实施

## 线上核查基线

抽查 [LocalSend 详情](https://software.ljhboard.cn/software/localsend)、[AirDrop 替代品](https://software.ljhboard.cn/collections/airdrop-alternatives)和[三款传输工具对比](https://software.ljhboard.cn/compare/altersend-vs-flyingcarpet-vs-localsend)。每类各测 `en / zh / ja / ko / es / de` 的 HTML 和独立 Markdown，共 36 个响应，均为 200。18 个 HTML 的 canonical 均指向本语言页面，每页有六语言和 `x-default` 共 7 个 hreflang。18 个独立 Markdown 均有对应的 `Content-Language` 和 `noindex`

| 核查对象 | 观察结果 | 实施优先级 |
| --- | --- | --- |
| [VS Code 英文详情](https://software.ljhboard.cn/software/vscode) | 首屏标为 CLI Tool。Windows x64 浏览器识别设备后显示 `while vscode targets 跨平台`，同页 FAQ 正常显示 Cross-Platform | P0 修正界面形态与设备判断 |
| [MCP 指南](https://software.ljhboard.cn/mcp-guide.html)、[服务卡](https://software.ljhboard.cn/.well-known/mcp/server-card.json)、[llms.txt](https://software.ljhboard.cn/llms.txt) | 前台使用 SoftRack，指南和索引仍写 OpenPick MCP，服务卡标题为 OpenPick (SoftRack) | P0 统一显示名称 |
| [日语 Markdown](https://software.ljhboard.cn/md/ja/software/localsend.md)等 | 日、韩、西、德语技术字段已翻译，仍有 Details、Downloads、AI summary 等英文文案 | P0 补齐站内文案 |
| [站点地图](https://software.ljhboard.cn/sitemap.xml) | 7,968 个 URL，55,776 条语言链接，未压缩 7,621,120 字节。每种语言 1,328 个 URL，其中 1,280 个为软件详情地址 | P0 核准更新时间，P1 按语言分片并限制并发生成 |
| [对比首页](https://software.ljhboard.cn/compare)及三组精选对比 | 英文首页展示的两个临时组合均为 `noindex, follow`。三组精选均可索引，对应合集都已链接到它们，但首页覆盖 0/3，英文成员详情回链 0/9 | P1 补缺失的入口 |
| [LocalSend Markdown](https://software.ljhboard.cn/md/software/localsend.md) | 六语言均有版本、平台、许可证、源码和网页下载区链接。README 前缺逐包下载信息和选型链接 | P1 加入可核对的安装包资料 |
| VS Code 同类推荐 | 样本中有 Electron 框架和 FiraCode 字体，两者都无法替代代码编辑器完成编辑任务 | P1 先审核用途，再排序 |

以上数字是当日快照。站点地图记录的是提交给搜索引擎的地址。实际收录、搜索展现、AI 引用和引荐访问需要分别观测

## 新增页面的索引规则

以下规则与相应功能一起交付。SSR 和站内导航复用同一判断，Sitemap 只收录允许索引的规范 HTML。六语言共用路径规则，英文无前缀

| 入口 | 搜索与语言链接 | Markdown 与结构化数据 |
| --- | --- | --- |
| [目录和分类的十项高级筛选](software-selection.md#筛选页索引规则) | 任一有效条件即 `noindex, follow`，不进 Sitemap 或 hreflang。保留普通分页与既有单条件规则，限制[分面链接组合](https://developers.google.com/crawling/docs/faceted-navigation) | 不为筛选组合生成文档或独立落地页 |
| [对比视图](software-selection.md#页面状态与数据来源) | `diff=1` 和设备条件从 canonical、hreflang 和 Sitemap 移除。精选组合指向本语言的完整对比，临时组合继续 `noindex, follow` | 独立文档展示完整对比，个人差异表只在用户复制时生成 |
| `/trending` | GitHub 全球日榜首版 `noindex, follow`，不进 Sitemap。站内近 7 日热门保留 `/catalog?sort=trending` 的原有目录策略 | 日榜只展示当前可见名单与来源，暂不输出独立文档 |
| `/weekly` | 本语言有可读期次才索引。首屏规范地址去掉 `page=1`，后续非空分页各自规范化。空归档 `noindex, follow` | 用 [CollectionPage](https://schema.org/CollectionPage) 和 [ItemList](https://schema.org/ItemList) 指向当前页可见单期，不重复输出归档 Markdown |
| `/weekly/{weekStart}` | 已发布且仍有可见内容的本语言单期才允许索引，自指 canonical。缺失、未发布或撤稿返回 404 | 提供独立 Markdown 与内容协商。原创导语和选型分析齐全时可标 [Article](https://developers.google.com/search/docs/appearance/structured-data/article)，发布日期取该语言首次发布。榜单用 ItemList，仅列可见成员 |

[周刊按语言发布](github-weekly.md#冻结一份事实按语言发布)。单期仅在已发布的等价页面间建立[双向 hreflang](https://developers.google.com/search/docs/specialty/international/localized-versions)，包含自身，英文可读时才附指向英文的 `x-default`。归档各语言分页内容不对应时省略该页互链。补发或撤稿要更新同组语言的 HTML 和分片。日榜和周刊首版均绕过共享缓存，单期 Markdown 沿用[现有响应约定](detail-markdown.md#实现)

## P0 · 修正用户和机器读到的事实

### 界面形态与设备提示

1. [界面判定](../../apps/web/src/lib/format.ts)将“终端命令行”标签视为 CLI 信号。先采用人工核验的主界面和明确的产品用途，把附带终端、支持脚本等当作功能描述。单一泛标签、分类或 `.exe / .msi / .dmg` 后缀不足以确定形态。证据不足时隐藏徽标，保留明确的 CLI、TUI 和终端模拟器用例
2. 在本地化之前判断界面类型，卡片、详情、合集和对比共用结果。第 3 项的 [维护信息与平台字段](software-selection.md#维护信息)上线后复用 `ui_modes`、`ui_source` 和 `supported_os`，避免从各语言的摘要分别猜测
3. [设备匹配](../../apps/web/src/lib/device.ts)区分支持、明确不匹配和未知。只写“跨平台”、未识别设备、没有匹配的安装包均不能单独证明不支持。平台声明和包证据冲突时提示待核实。仅明确不匹配才在[详情页](../../apps/web/src/pages/Detail.tsx)显示系统警告，通过 [formatPlatformText](../../packages/shared/src/taxonomy-i18n.ts) 格式化平台名
4. 测试时分别读取 SSR 和浏览器加载后的下载区。对 Windows + VS Code 验证不会误报系统冲突，再用明确仅支持 macOS 的样本验证警告仍能出现。切换六种语言后类型和匹配结果不变

### 品牌与本地化

- [接入指南](../../apps/web/public/mcp-guide.html)、[服务卡标题](../../apps/web/server/public-mcp-discovery.ts)、[MCP 说明和资源标题](../../apps/web/server/public-mcp.ts)、[llms.txt](../../apps/web/server/routes/llms.txt.get.ts)统一使用 SoftRack，中文使用软架 SoftRack
- 保留 `cn.ljhboard.software/openpick`、`openpick://catalog/summary`、[AI 目录](../../apps/web/server/ai-catalog.ts)的 URN、工具名和已有连接配置。只调整显示文案，保持公开只读接口与管理接口隔离
- 将[服务端 Markdown](../../apps/web/server/software-markdown.ts)中的详情、下载、摘要和版本更新标题接入[六语言词条](../../apps/web/src/i18n/)。[合集导购](../../apps/web/src/lib/collection-guides.ts)目前仅中文启用，扩展时同时翻译标题、场景建议和下载链接文案。检查站点负责的可见字段，允许项目原名、日文汉字、上游 README 和代码保留原文

### 内容修改时间

[本地 Worker](../../packages/worker-core/src/tasks.ts) 和[远端入库](../../apps/web/server/worker-api.ts)在元数据同步成功后都会写 `software.updatedAt`。[站点地图](../../apps/web/server/routes/sitemap.xml.get.ts)及[详情结构化数据](../../apps/web/src/lib/seo.ts)直接使用该字段，可能把例行重采显示为内容更新

| 时间 | 写入与读取规则 |
| --- | --- |
| 采集时间 | 本地和远端按[维护信息](software-selection.md#维护信息)逐步迁到 `repo_checked_at`、`release_checked_at`、`packages_checked_at`。补采成功后再切换派发依据，采集失败保留上次成功时间 |
| 上游活动时间 | 最近代码推送和正式版本发布分别使用 `pushedAt`、`release_published_at`。不拿站内同步日期代替 |
| 公开内容时间 | 建议在 [software](../../packages/server-core/src/db.ts) 增加可空的 `content_modified_at`。首次公开、共用正文、版本、许可证、支持平台或当前版本的有效发布资源发生实质变化时，在同一事务写入。相同内容重放、点击、仅 Star 或采集时间变化不更新 |
| 译文处理进度 | 译文在 `software.translations` JSONB 内。保留各语言的 `updatedAt`、中文 `aiSummaryUpdatedAt` 和发布说明的处理时间，继续供 Worker 判定是否需要重做，不直接用作公开日期 |

P0 只增加采集字段和主表 `content_modified_at`，不建六套译文历史。假设周二 README 变更，周三重新生成的德语摘要与周一相同。[本地](../../packages/worker-core/src/tasks.ts)和[远端](../../apps/web/server/worker-api.ts)仍须推进处理时间，否则下轮会再次派发。周三这次重算不应刷新公开日期

详情页的资料更新标签、`dateModified` 和 [lastmod](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) 共用同一判断。历史记录或实际采用的译文缺少可信日期时省略，不能用迁移时间或处理进度补齐。确需按语言精确标注时，只在现有 JSONB 子项加可选 `contentModifiedAt`，可见正文实质变化才写，取共用内容与实际回退译文的最近可信时间。分类、合集、对比和归档先省略 `lastmod`，仅取剩余成员的最大时间会漏掉移除事件

## P1 · 控制站点地图开销，补齐选型入口

### 按语言拆分站点地图

当前仍低于[单文件 50,000 个 URL、未压缩 50 MB 的限制](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap)。[生产 Web 和 PostgreSQL](../../deploy/compose.yaml) 的内存上限分别为 512 MiB 和 192 MiB。提前分片是为了降低冷缓存回源时的内存峰值，并能分语言核对收录

2026-12-21 用本地 Bun 1.5.0 `--smol` 和[现有 XML 构造逻辑](../../apps/web/server/routes/sitemap.xml.get.ts)复测，固定每种语言 48 个其他页面，按当前软件路径长度分布外推。下表取三次构造 XML 与 Response 时进程常驻内存（RSS）增量的中位数，未包含完整应用、查库和网络传输

| 软件数 | 六语言单文件 / 单语言文件 | 一次构造六语言 / 一种语言的 RSS 增量 |
| ---: | ---: | ---: |
| 1,280 | 7.62 / 1.27 MB | 27.9 / 12.5 MiB |
| 2,500 | 14.61 / 2.43 MB | 44.3 / 16.3 MiB |
| 3,000 | 17.46 / 2.90 MB | 51.9 / 17.2 MiB |

3,000 款样本同时保留六份响应时，增量仍约 50 MiB。分片必须配合并发控制。以上是本地容量估算，不能据此认定线上发生过 Sitemap 导致的 OOM

1. 保留 [robots.txt](../../apps/web/server/routes/robots.txt.get.ts) 与 `llms.txt` 指向的 `/sitemap.xml`，改为轻量 [Sitemap Index](https://developers.google.com/search/docs/crawling-indexing/sitemaps/large-sitemaps)。只列同源根目录下 `/sitemap-{locale}.xml` 的六个绝对地址，语言限定为 `en / zh / ja / ko / es / de`。索引请求不查全库
2. 子文件只为当前语言生成 `<url>`，只查公开资格、路径、成员关系和可信日期所需字段。沿用 [hreflang 映射](../../packages/shared/src/i18n.ts)，中文用 `zh-Hans`。每条保留所有可用语言的双向链接，周刊按实际已发布语言过滤。不要先构造六语言 XML 再切片，也不在 Web 内常驻六份响应
3. [Nginx](../../deploy/server/software.ljhboard.cn.conf) 当前只匹配根文件，扩展路径白名单与缓存规则。按语言错开过期时间，同一缓存键用 `proxy_cache_lock` 合并冷请求。该锁不限制跨语言并发。每个 Web 实例一次只生成一份，排队时不占数据库连接，响应交给代理或请求取消后释放资源。限制排队数量和等待时长，超时或查询失败沿用 `503`、`Retry-After`、`no-store`，不缓存残缺 XML
4. 先部署并逐个验证子文件，再切换根索引。相同数据与索引规则下，新旧 URL 集合应完全相等，六片 `loc` 无重复。发布、补发、撤稿和上下架时清除受影响的全部语言副本，包含 Nginx 和 CDN。不能可靠清除时绕过该层缓存，避免错误时继续返回已撤稿的旧分片
5. 在隔离环境模拟六语同时失效和同语重复请求，验证实际生成并发为 1，比较 Web 与 PG 的峰值、连接等待和目录响应延迟。异常时先切回原根文件，保留子文件至旧索引缓存过期。向 Search Console 提交分片，按[指定 Sitemap 过滤](https://support.google.com/webmasters/answer/7440203?hl=en)核对各语言收录。页面类型先按路径统计，按语言分片不能直接给出分类型收录率

### 补齐精选对比与合集入口

先把已有三组作为固定回归样本。每组从左侧合集进入对比，随后逐个进入三款软件详情，检查能否回到对应合集和对比。链接通过[规范路径生成器](../../apps/web/src/lib/compare-url.ts)排序并加语言前缀

| 所属合集 | 精选对比与成员 |
| --- | --- |
| [AirDrop 替代品](https://software.ljhboard.cn/zh/collections/airdrop-alternatives) | [AlterSend、FlyingCarpet、LocalSend](https://software.ljhboard.cn/zh/compare/altersend-vs-flyingcarpet-vs-localsend) |
| [应用启动器](https://software.ljhboard.cn/zh/collections/spotlight-alfred-alternatives) | [Cerebro、Flow Launcher、ueli](https://software.ljhboard.cn/zh/compare/cerebro-vs-flow-launcher-vs-ueli) |
| [截图与录屏](https://software.ljhboard.cn/zh/collections/snipaste-obs-alternatives) | [eSearch、OBS Studio、Recordly](https://software.ljhboard.cn/zh/compare/esearch-vs-obs-studio-vs-recordly) |

1. [目录查询](../../apps/web/server/catalog-queries.ts)复用 `matchCollectionItems` 的精选顺序、过滤和成员上限，再按 `hasComparableCollectionItems` 判断资格。按实际入选的 slug 反查合集，不能只检查标签或前四名预览。批量核对 `curatedComparisons` 的全部成员仍公开且有选型说明，避免为每个链接单独查库
2. [服务端渲染](../../apps/web/src/entry-server.tsx)、[页面切换接口](../../apps/web/server/catalog.ts)和 Markdown 共用同一份有效关联。[对比首页](../../apps/web/src/pages/Compare.tsx)固定展示精选对比，临时组合仍可使用。[软件详情](../../apps/web/src/pages/Detail.tsx)分别展示相关合集和精选对比，使用带描述文字的[普通链接](https://developers.google.com/search/docs/crawling-indexing/links-crawlable)，无需点击按钮才能发现
3. `llms.txt` 列出本语言的精选对比和其他语言入口。HTML、独立 Markdown 和 MCP 的 `markdownUrl` 保持同一语言及规范路径顺序。[compare_software](../../apps/web/server/public-mcp-tools.ts) 可比较 2–4 款，但只为成员齐全、路径无歧义的 2–3 款组合返回网页和 Markdown 地址。站点地图只收可索引的规范 HTML，排除独立 Markdown、临时组合和个人筛选参数
4. 成员下架或取消精选时撤掉相关入口，清理涉及的详情、合集、对比、语言索引和站点地图缓存。无效组合不得因为少一名成员而静默变成另一个对比。先验收三组入口及九款成员回链，再按实际查询和任务差异新增有独立结论的两款对比

### Markdown 补充下载依据

与[复制功能](software-selection.md#入口与输出)共用正文。详情按「用途和限制 → 版本、许可证与来源 → 官方安装包 → 合集与精选对比 → 上游 README 和更新说明」组织。每条用途和限制应有项目说明或审核记录支持，缺少依据时保留待确认项

- 从当前软件、当前版本的完整资源清单读取，复用[安装包判断](software-selection.md#安装包判断)和 [MCP 下载工具](../../apps/web/server/public-mcp-tools.ts)的来源检查。先核验再精简，不能只取设备推荐包。独立文档不读取本机设备和个人筛选状态
- 每个资源一行，包含系统、架构、格式、大小、文件名、上游 Release 资源链接和可用的 SHA-256。未知架构明示未知，缺失校验值标为未提供。校验值必须来自该文件，不声称已验证文件内容。没有合格资源时保留已知官方发布页，不能推断系统不受支持
- 保持[现有响应约定](detail-markdown.md#实现)。独立 `.md` 带 `noindex` 和同语言 HTML 的 canonical，同一路径协商保留 `Vary: Accept`。两者正文一致。完整复制保留原文，短版 AI 文本只列已核实的关键差异和出处
- HTML 的 `SoftwareApplication` 与 `SoftwareSourceCode` 保留现有双向关联。仅按可见事实补充 `operatingSystem`、`releaseNotes` 和 `downloadUrl`。存在多个平台包时保留完整下载表，不能把其中一个指定为所有设备的下载地址。仓库所有者不能直接当作软件作者

### 同类软件推荐

[当前排序](../../apps/web/server/catalog-queries.ts)先按 Star 取 200 个候选，再按共享标签和分类打分。调整时先按[独立软件与实用性审核](github-weekly.md#只收录可独立使用且有实用价值的软件)以及当前发布状态过滤，避免高 Star 候选挤掉同用途工具。关联内容只读取已公开且审核有效的记录

1. 优先匹配同一核心任务、可用平台和有区分度的标签。“开发工具”“终端命令行”等宽泛信息不能单独证明可替代。推荐理由指出共同任务和限制。候选不足时少展示，不用框架、字体或教程补齐
2. 用编辑器、局域网传输、截图录屏等人工标注样本，比较前六项中可完成同一任务的数量，同时记录空结果和响应耗时。保留低 Star 但任务匹配的正例与高 Star 非软件反例
3. 规则效果不足时再评估同模型向量重排。[数据库迁移](../../db/019-software-wiki-embedding.sql)存储的是 `bytea`，[现有检索](../../apps/web/server/chat-retrieval.ts)在应用内计算相似度。缺失、失效或模型不一致时回到规则排序。首期无需迁移 pgvector，也不在网页请求中生成向量

## P2 · 按使用场景扩充双款对比

12 个至少有两款公开软件的合集共涉及 83 款软件。按合集两两配对并跨合集去重得到 438 对，其中包含互补工具。仅用该名单筛选候选，不自动创建页面

1. 先用站内对比选择或 Search Console 查询确定高频任务，试做 3–5 组 `A vs B`。两款都须公开、通过[实用性审核](github-weekly.md#只收录可独立使用且有实用价值的软件)，且目标用户能用任一款完成同一个具体任务
2. 人工核验至少一项会改变选择的差异，附官方依据，写明什么情况下选 A 或 B。六语指南齐备后再加入 [curatedComparisons](../../apps/web/src/lib/compare-url.ts)，检查规范地址、合集与双方详情回链、Markdown 和 Sitemap。缺乏独立结论时保留临时对比
3. 保留原三组九款回归样本。按展现、点击和进入详情或下载的情况决定是否分批扩到 15–30 组。该范围只用于规划，不能为达数量放宽准入。证据失效时撤下精选入口和索引资格

## 本轮暂缓的建议

| 建议 | 决策与重新评估条件 |
| --- | --- |
| Markdown 开共享缓存 | 独立和协商响应先保留 `private, no-store`。先测源站耗时和访问量。只有能够在换版、换包、撤稿及关联成员变更时清除所有受影响副本，才试验缓存独立公开 `.md`。协商请求继续绕过 [Nginx](../../deploy/server/software.ljhboard.cn.conf) 与 CDN 的 HTML 缓存 |
| 批量生成 FAQ、加入 SearchAction | [FAQ 富结果](https://developers.google.com/search/updates)和[站点链接搜索框](https://developers.google.com/search/blog/2024/10/sitelinks-search-box)已退出 Google 搜索展示。保留有实际帮助的问答，按可信证据补充安装、离线使用和限制。只标记页面可见且可验证的信息，[软件富结果](https://developers.google.com/search/docs/appearance/structured-data/software-app)所需的评分或评价不能用 Star 代替 |
| 增加站群 sameAs 和特殊 AI 标记 | [sameAs](https://schema.org/sameAs)只用于明确代表同一实体的页面。新闻站可在相关报道中自然链接详情。[Google 的 AI 搜索指南](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide)说明 Google 搜索忽略 llms.txt，维护该入口的目标是方便读取工具发现内容 |
| 批量重新推送旧标题 | [中文文件管理分类](https://software.ljhboard.cn/zh/category/file-management)当前标题只含一次品牌，[英文对比页](https://software.ljhboard.cn/compare)摘要为英文。先用 [Search Console 网址检查](https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl)核实索引版本。[现有推送](../../apps/web/server/search-push.ts)面向百度和 IndexNow，不能据此判断 Google 已刷新 |

## 回归与上线验证

当前 [GEO 审计脚本](../../scripts/audit-geo.mjs)对线上 LocalSend 的六语言 SSR、规范地址、源码关联和 Markdown 来源检查已通过。可从仓库根目录运行 `node scripts/audit-geo.mjs https://software.ljhboard.cn` 复查。以下是实施阶段要补的回归，CI 使用固定样本，公网抽查单独执行

| 层级 | 验收条件 |
| --- | --- |
| [单元测试](../../tests/api.test.ts)与 [GEO 测试](../../tests/geo.test.ts) | 覆盖 VS Code、终端模拟器、纯 CLI、形态未知、设备未知和真实系统冲突。翻译后结论不变。冻结时钟验证同步、重放、仅 Star 变化、正文更新、单语翻译更新和换包 |
| [隔离库](../../tests/catalog.test.ts)与 [MCP 数据测试](../../tests/public-mcp-db.test.ts) | 验证手选和动态合集成员、重复标签、被截断成员、成员下架和重发。当前版本合格包可见，跨仓、旧版本和冲突架构不能误导用户。网页、Markdown 与 MCP 同一文件的事实一致 |
| [站点地图构建后测试](../../tests/production.test.mjs) | 将根文件直接匹配 `urlset` 的断言改为解析 `sitemapindex`，逐一抓取六个子文件。检查每片语言、规范地址、互链和去重后的并集。模拟英文周刊延迟时无悬空的 `x-default`，补发后所有相关分片更新 |
| [构建后测试](../../tests/production.test.mjs)与 [MCP 兼容测试](../../tests/public-mcp.test.ts) | 六语言分别核对固定样本的 3/3 首页精选入口、9/9 详情回链和反向路径规范化。覆盖合集、替代品、双款与三款对比。交替请求 HTML、协商 Markdown、HTML，检查独立文档、HEAD、404、语言、缓存和旧客户端连接 |
| 浏览器与[审计脚本测试](../../tests/audit-geo.test.mjs) | 在浏览器确认设备识别后和站内切换语言后的实际文案。无 JavaScript 时检查正文、来源和静态链接。审计失败指出路径、语言和缺失字段，避免只检查某个字符串是否出现在整份 HTML 中 |

按[路线图发布检查](../roadmaps/software-selection-and-weekly.md#发布检查)执行。P0 后优先交付分片与已有精选入口，再接入安装包证据与同类推荐。发布前后用同一批页面、同长度时间窗口按语言比较以下指标

- **搜索**　可索引页面数、实际收录、展现和点击。站点地图条目数单独记录
- **选型**　详情进入合集或对比的访问比例、前六项中同任务软件数量、下载链接错误率
- **AI 访问**　分别记录 AI 引荐访问、已核验爬虫的响应状态与耗时。需要评价引用时，用固定问题记录平台、时间、被引用网址和答案准确性。爬虫访问量不能代替引用次数

出现撤稿内容仍可见、错误下载地址、语言或响应格式混用时，先撤下对应入口、清除受影响缓存并恢复原读取路径。日期不可信时停发对应日期字段，保留采集调度、已核验数据和原有索引策略
