# GitHub 全球日榜、软件收录与周刊实现方案

[返回路线图](../roadmaps/software-selection-and-weekly.md) · 第 2、5 项 · 设计稿，基于 `33e9bc8`

只采集[自建 RSSHub 的 GitHub 全球日榜](https://rss.ljhboard.cn/github/trending/daily/any)。语言只影响阅读，同一期六种语言的期号、软件 ID、顺序和数字必须一致。首期可以先发布有来源的上榜项目和新收录，积累满一周后再展示有完整样本的增长榜

## 数据如何流动

| 环节 | 输入 | 结果 | 谁负责 |
| --- | --- | --- | --- |
| 抓榜 | 自建 RSSHub 的 daily/any | 同一次响应的时间、顺序和仓库路径 | Worker 请求、解析，服务端校验后入库 |
| 核实与跟踪 | 仓库路径、[GitHub 仓库 API](https://docs.github.com/en/rest/repos/repos#get-a-repository) | 稳定仓库 ID、当前路径、每日累计 Star | Worker 请求，PostgreSQL 去重 |
| 收录 | 已核验候选、旧体积原因拒绝记录 | 复用已有条目、待审、拒绝或首次公开 | 与宽搜共用审核和写入规则 |
| 结算 | 上周一至周日全部有效日榜、两次定点采样、首次公开时间 | 一份有序名单和数字，六种语言各自的文案 | Worker 合并去重、冻结事实并分批写稿，服务端按语言校验和发布 |
| 阅读 | 已保存的榜单或已发布期号 | 全球榜、单期、归档、订阅 | Web 只读库并检查当前公开状态，访问页面不触发采集 |

[导航](../../apps/web/src/App.tsx)、[首页](../../apps/web/src/pages/Home.tsx)和[快捷搜索](../../apps/web/src/components/CommandSearch.tsx)将 `/catalog?sort=trending` 标为「站内近 7 日热门」，保留[点击统计](../../apps/web/server/catalog-queries.ts)。新增的 `/trending` 标为「GitHub 全球日榜」，链接到 `/weekly`，与站内热门不互相重定向。六语言使用相同区分。[已有 Star 趋势图](../../apps/web/src/components/StarTrend.tsx)独立保留，周刊只从本站存储的 GitHub 结构化观测计算净增

## 仓库身份与首次公开时间

所有时间存 `timestamptz`，统计日按 `Asia/Shanghai` 生成 `date`。新增 SQL 文件在 `db/026-…` 后顺序编号，并同步 [Drizzle](../../packages/server-core/src/db.ts)。[迁移器](../../scripts/db.mjs)在同一事务运行待执行 SQL，迁移内不联网、不大批回填、不建并发索引

| 拟新增结构 | 关键列与约束 | 目的 |
| --- | --- | --- |
| `github_repositories` | `repo_id bigint PRIMARY KEY`、`full_name`、`verified_at`、`watch_through date`、`auto_blocked_at`、`first_published_at`、`publication_known` | 数字 ID 标识仓库，owner/name 用于发现和展示。保留跟踪期限、人工禁令和跨删除重建的首次公开记录 |
| `software` | `github_repo_id bigint` 可空外键，非空 ID 上的唯一索引。`first_published_at timestamptz`、`publication_known boolean`、`visibility_revision integer DEFAULT 0` | 每个已核实仓库绑定一款目录软件。历史冲突留空并交人工处理 |
| `github_board_runs` | `id`、`board_day`、`attempt`、`fetched_at`、`status`、`source_url`、`body_hash`、`reason_code`。唯一 `(board_day, attempt)`，每日最多一条有效记录 | 区分抓取失败、有效空榜和有效非空榜 |
| `github_board_entries` | 主键 `(run_id, source_position)`，保存 `observed_name`、可空 `repo_id` 与核验状态 | 保留原始顺序，重名和改名仍可追溯 |
| `github_star_daily` | 主键 `(repo_id, sample_day)`，`stars bigint NOT NULL CHECK (stars >= 0)`、`sampled_at`。按 `(sample_day, repo_id)` 建索引 | 每日只保留第一条有效观测，缺样不写零 |

### 绑定和删除

1. 用 [repositoryInput](../../packages/shared/src/repository.ts) 校验 owner/name，通过公开 API 取 `id`、`full_name`、`html_url`、`private`、`visibility`。ID 用十进制字符串跨 JSON 边界传递，兼容现有审核缓存时只接受安全正整数。同一批按 ID 去重，保留最早位置
2. 优先匹配已绑定 ID，再查规范化仓库地址，包括草稿和下架软件。唯一且身份可核实时才绑定。已有 ID 对应新名称时保留 slug 和软件 ID，复验包来源。旧路径被新 ID 占用、同名不同仓库、一个仓库对应多款软件时暂停自动处理
3. 先在后台分批补 ID 并导出冲突清单。写入前锁定对应仓库行，重查 ID、地址、slug 和人工状态。两台 Worker 并发命中时由唯一约束兜底，冲突后重读并分类，不能仅凭 slug 冲突报告成功
4. 人工下架、删除或更换仓库前，在同一事务保留原 ID 的禁令。未绑定 ID 时先按规范路径保存禁令，核验后迁移到对应 ID。人工恢复时显式解除。旧库已删除且没有历史证据的项目无法自动还原处理决定，首轮试跑交人工核对

### 首次公开

`software` 的 `BEFORE INSERT OR UPDATE` 触发器统一处理[本地 Worker](../../packages/worker-core/src/tasks.ts)、[远端发现和人工 CRUD](../../apps/web/server/worker-api.ts)、[本地管理 MCP](../../apps/web/server/mcp.ts) 和初始化写入。客户端不能指定首次时间

| 原状态 | 变更 | 结果 |
| --- | --- | --- |
| 新记录 | 创建草稿或直接公开 | 新记录 `publication_known=true`，草稿首次时间为空，直接公开写数据库当前时间 |
| 确认从未公开的草稿 | 第一次 `false → true` | 只填一次 `first_published_at` |
| 已公开过 | 更新摘要、切版本、下架后恢复 | 保留首次时间。下架时递增 `visibility_revision`，历史周刊不因重新上架而自动恢复旧卡片 |
| 迁移前记录 | 缺少可信发布日志 | `publication_known=false`、首次时间为空，后续重新上架也不计入新收录。仅凭可审计的发布记录修正 |

建列时旧记录先设为未知，再把新记录默认值改为已知。给非空首次时间建索引。绑定、发布和删除时在同一事务同步仓库表的首次时间或未知标记，重建时优先继承历史。资料 `updatedAt`、导入时间与 Release 时间都不能作为首次公开时间

## Worker 触发，PostgreSQL 判定到期和分派任务

### 参考实现和职责

参照 `rss-site` 的三处实现。这里记录文件名和行为，实际代码留在各自仓库

| 参考位置 | OpenPick 采用的做法 |
| --- | --- |
| `deploy/postgres/migrations/001-business-cron.sql` 和 `deploy/server/business-jobs.json` | 保留数据库判定时间窗口和唯一任务键的做法。由现有 Worker 唤醒，调度函数只向本库写任务 |
| `apps/web/lib/daily-repository.ts` 和 `apps/web/lib/internal-service.ts` | 唯一业务键、抢占、租约、心跳、冻结输入、事务发布、失败后人工重排 |
| 日报配套 `ai-base` 的 `daily-report.runner.ts` 和 `daily-report.provider.ts` | 单次超时、有限重试、失去租约时取消、结果按引用校验。OpenPick 优先本地模型，再用 Gemini |

PostgreSQL 持有时间表、任务、输入和最终结果。Worker 从 [runner](../../packages/worker-core/src/runner.ts) 启动消费循环，负责抓取、审核、跨日去重、组稿、模型调用和六语言生成。Web 的私有 API 代理数据库读写和校验，公开页面只读，页面请求与 CI 均不触发采集或写稿

```mermaid
flowchart TD
  A["常驻 Worker 启动和轮询"] --> B[("PostgreSQL 检查到期、去重入队")]
  B -->|"每日抓榜"| C["Worker 读取 RSSHub 全球日榜"]
  C --> D["核实仓库 ID，进入软件审核"]
  B -->|"每日定点采样"| E["Worker 读取 GitHub 累计 Star"]
  D --> F[("日榜、观测与公开软件资料")]
  E --> F
  B -->|"周一生成上期"| G["Worker 合并七天、去重、冻结输入"]
  F --> G
  G --> H["按语言和批次调用本地模型"]
  H -->|"可恢复失败"| I["Gemini 回退"]
  I -->|"重试仍失败"| J["PG 延迟重排失败批次"]
  J -->|"仍有次数，复用冻结输入"| H
  J -->|"次数耗尽"| N["仅该语言延迟，保留该语言上期"]
  H -->|"通过校验"| K["该语言全部批次齐备"]
  I -->|"通过校验"| K
  K --> L[("按语言事务发布，共用冻结事实")]
  L --> M["网页、Markdown、归档、RSS 和 Atom"]
```

[桌面 sidecar](../../apps/worker-desktop/src/main/tauri-sidecar.ts) 与 [CLI](../../packages/worker-core/src/index.ts) 复用同一实现。至少一台现有 Worker 常驻，桌面离线时可由常驻 CLI 接管。全部离线时已入队的任务保留，新窗口等恢复后核对。普通 `--once`、`--slug`、`--dry-run` 不隐式触发或领取生产任务

### 资源限制与时间表

[生产 Compose](../../deploy/compose.yaml) 限制 Web 512 MiB、PostgreSQL 192 MiB，数据库配置为 `max_connections=20`、`shared_buffers=32MB`、`work_mem=2MB`。生产、[本地](../../compose.yaml)和 [CI](../../.github/workflows/ci.yml) 沿用 `postgres:18-alpine`，首版不安装 `pg_cron`，不在共享主机新增常驻进程或模型。远端 Worker 经私有 API 复用[现有连接池](../../packages/server-core/src/db.ts)（每进程最多 5 个连接），不按语言另建连接池

1. 常驻 Worker 启动和每次完成任务后立即调用 `claim`，仅队列为空时等 30 秒再查。执行中每 30 秒用 `heartbeat` 续租。两条路径都由服务端触发 `enqueue_due_weekly_jobs(now())`，本地直连走同一仓储。由数据库时间换算北京时间，抓榜、采样与出刊可独立暂停
2. 用数据库中的调度进度行串行推进窗口，同一分钟只做一次到期检查，不影响继续领取或续租。推进进度和按唯一键 `ON CONFLICT DO NOTHING` 入队在同一短事务完成，进程中断可安全重试。长时间离线分批核对缺口，先处理仍在时限内的任务
3. 首版只启用一个常驻周刊消费者，每次领取一条，写稿按语言逐批执行。抓榜、GitHub 和模型请求均在事务外，等待时不占数据库连接。定点采样优先于写稿和历史复审，先测 30 分钟内的覆盖率再调整并发

| 北京时间，建议值 | 唯一任务键 | 窗口与恢复 |
| --- | --- | --- |
| 每日 22:00 | `board/{D}` | 每天一份全球日榜。一次成功即结束，失败仅在当天按退避重试，次日不补写昨日榜 |
| 抓榜入库后 | `resolve/{runId}/{position}` | 逐项核验 ID。未核实的记录保留原位置，不自动收录 |
| 每日 00:00–00:30，右端不含 | `stars/{D}/{repoId}` | 采集已跟踪仓库的累计 Star，窗口外只记录缺样 |
| 每周一 09:00 | `issue/{上周一日期}` | 合并上一自然周的日榜。错过调度可从留存数据恢复，超过一天转人工确认 |

Worker 或数据库恢复后，已过窗口的日榜和 Star 标记 `missed`，不能用当前响应回填。已成功的任务不再派发。周刊只从留存的上周数据恢复。若无法保证 Worker 常驻，再评估外部定时唤醒同一消费者，仍由 PG 校验窗口和唯一键

### 任务状态和接口

`weekly_jobs` 以 `job_key` 为主键，含 `kind / status / due_at / deadline / next_attempt_at / attempt_count / attempt_limit / run_token / lease_until / last_error_code / metrics`。写稿和发布任务只引用期号、输入摘要、语言及相应批次，不复制整期素材。给待执行记录的 `next_attempt_at` 和运行中记录的 `lease_until` 建部分索引

1. `queued / retry_wait → running`。短事务用 [FOR UPDATE SKIP LOCKED](https://www.postgresql.org/docs/18/sql-select.html) 按截止时间优先领取一条，增加次数，分配 UUID 和 5 分钟租约
2. 每 30 秒续租。心跳、冻结、保存进度、完成都校验任务键、`running`、同一 `run_token` 和未过期租约。更新零行立即中止请求并丢弃旧结果。进程退出可主动释放，崩溃后其他实例换令牌接管。次数已耗尽的过期任务转 `failed`
3. 正常终态为 `succeeded` 或 `published`。失败按原因进入 `retry_wait / failed / no_material / missed`。默认 3 次任务尝试，首次失败等 2 分钟，第二次等 10 分钟。上游要求更久则延后，不越过采样期限。人工重试只为可恢复的终态增加一次机会，成功任务不可重置

以下领取语句把挑选和加锁放进同一条 SQL。`$1` 只允许当前消费者支持且已启用的任务类型。任务一旦过了采样截止点，即使租约尚未结束，也不能再写观测结果

```sql
WITH candidate AS (
  SELECT job_key
  FROM weekly_jobs
  WHERE kind = ANY($1::text[]) AND due_at <= now()
    AND (deadline IS NULL OR deadline > now())
    AND attempt_count < attempt_limit
    AND ((status IN ('queued', 'retry_wait') AND next_attempt_at <= now())
      OR (status = 'running' AND lease_until <= now()))
  ORDER BY deadline NULLS LAST, next_attempt_at, job_key
  LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE weekly_jobs AS j
SET status = 'running', attempt_count = j.attempt_count + 1,
    run_token = gen_random_uuid(), lease_until = now() + interval '5 minutes'
FROM candidate c
WHERE j.job_key = c.job_key
RETURNING j.job_key, j.run_token, j.lease_until, j.attempt_count
```

本地直连模式调用 [server-core](../../packages/server-core/src/index.ts) 的任务仓储。远端走 [workerApi](../../apps/web/server/worker-api.ts) 的 `workerAuth`、`WORKER_TOKEN` 和 [Zod 协议](../../packages/shared/src/worker.ts)。以下为拟新增 `POST /api/worker/weekly/*`，所有领取后操作都带 `key + runToken`

| 操作 | 载荷和约束 |
| --- | --- |
| `claim / heartbeat` | 领取传 `kinds`，返回服务器时间和至多一条任务。续租只返回到期时间。无待办返回空数组 |
| `result / fail` | 回写带观测时间的榜单、仓库事实、Star 或错误类别。服务器核验日期、目标 ID、次数和窗口 |
| `materials / freeze` | 首次按期号读原始日榜、采样和已公开资料，Worker 聚合后提交有序输入、版本和摘要。仅当输入为空才冻结，重试直接读取原快照 |
| `checkpoint / publish` | 分批存通过校验的文案。发布提交期号、输入摘要、语言和版本。服务端读取该语言全部已验证批次，校验成员、统计来源与当前公开状态，按语言原子保存，不能直接提交 HTML |

参数非法 400，未授权 401，过期令牌、输入冲突或修订变化 409。完成后同一结果重放幂等返回，内容不同拒绝。旧服务端缺接口时只停用新增任务并告警，日常巡检继续。不要将令牌、提示词全文、密钥或上游错误页写入日志

### 抓榜与核实

2026-12-21 抽查自建源得到 HTTP 200、`application/xml`、16 个 `item`，仓库链接均有效且互不重复，每项含 `link`、`guid` 与描述，未见独立 `pubDate`。数量只作样本。[RSSHub 路由源码](https://github.com/ljh12138164/RSSHub/blob/2a58653932441d006a7b10679e18e748100c9b6d/lib/routes/github/trending.tsx) 中的 `stargazerCount` 是累计数。保存 `fetched_at` 和 `source_position`，未核对 GitHub 原榜时只标「上榜」

- 固定 HTTPS 源，不接受外部传入抓取地址，不跟随到其他域。建议 30 秒超时，解压后最多 2 MiB、200 条。选用支持禁用 DTD 和外部实体的 XML 解析器。只取频道、来源和 item/link，忽略描述 HTML 与脚本
- 要求 200、XML 类型、合法 RSS 结构与 GitHub 日榜频道标识（`since=daily`）。只接受 `https://github.com/{owner}/{repo}` 仓库根路径，拒绝凭据、额外路径、异常端口、查询和片段。错误页、截断、超限、含条目却无法验证结构时记录失败
- 结构与来源均合法且没有条目时记 `valid_empty`，当天不再抓取。超时、非 XML、限流及解析错误按任务规则退避。失败时展示上一份有效记录及时间，无记录提示暂不可用
- 单项核实暂时失败时保留来源位置和待重试状态，不能拿上一天同位置的项目填补。只请求固定 GitHub API 主机。改名重定向复核 ID，私有、停用及身份不符不再进入公开队列

### Star 采样与预算

每天抓榜后，从次日零点开始观测。设本次上榜后的首个采样日为 S，`watch_through` 取现有期限与「S + 7 天当天或之后的首个周一」的较晚者。每次重新上榜才延长，离榜后按期限继续采集。同一 ID 在同一天只建一项任务

- 仅接收相同 ID、仍公开、`stargazers_count` 为非负整数的响应。允许真实的 0。校验观测时间、任务窗口和时钟偏差，`ON CONFLICT DO NOTHING` 保留当天首个有效样本
- 现有 `meta` 路径可能保留旧 Star 值，HTML 可能只有取整值。采样不能从 `software.stars`、RSS 描述、截图或资料时间回填。失败只记录错误
- 先测峰值需求。若每天 16 个全新仓库、最长 14 个采样日，稳态上界约为每天 224 次定点查询，另计身份核验、既有巡检和重试。按实际 [GitHub 配额](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) 预留宽搜和维护预算，遵守 `Retry-After` 和 `X-RateLimit-Reset`。优先已有基线和待结算对象，窗口结束仍未采到就记缺样。只有连续两周覆盖率和配额满足要求才扩大跟踪范围

## 趋势收录与大安装包复审

### 只收录可独立使用且有实用价值的软件

用户首先要知道「它能帮我做什么，拿到后能否把事情做完」。日榜是内部线索池，允许抓到非软件仓库。公开日榜、周刊、订阅只展示审核通过且仍公开的软件。哪怕一天有 16 个仓库、只有 2 款符合要求，也只展示这 2 款，不用其他内容凑数

**第一关，确认软件身份**

沿用 [inspectGithubRepoClues 和 verifyRepoIngestEligibility](../../packages/server-core/src/github.ts)、[仓库评审模型](../../packages/server-core/src/summarize.ts) 与 [isApprovedSoftwareReview](../../packages/worker-core/src/discover.ts) 的许可、独立运行和现有内容限制。现有 `canIndex` 可以由官网、包管理器或容器线索满足，属于预筛。自动通过还要把可用入口对应到当前项目和实际软件

- 接受能独立完成任务的桌面、移动、CLI、浏览器扩展、自托管服务和 Web 应用。无需强制 GUI，也不要求每种类型都有桌面安装包
- 明确排除纯库、框架、SDK、教程、榜单或资源合集、提示词、模板、研究材料、模型权重和数据集。只有演示样例、需要先编写宿主程序调用的包也不通过。混合仓库要核对独立应用自己的发布入口，不能把整个依赖库当软件
- 把既有 `reject`、`needs_review`、许可未核实、禁用和人工下架作为阻断条件。模型超时、接口失败作为技术错误重试，不能伪造通过或拒绝。Gemini 写稿没有收录权限

**第二关，证明用户能完成任务**

Worker 给官方 README 段落、发布资源、CLI 入口、商店和部署说明分配证据 ID。在已有评审结构中增补 `audience / task / entry / steps / expectedResult / limitations / evidenceRefs`。证据引用必须指向本仓库已采集的内容，模型只提取信息，程序检查引用是否存在、版本是否一致、任务与结果能否对应

| 软件类型 | 可支持通过的证据组合 | 不能单独作为依据 |
| --- | --- | --- |
| 桌面、移动 | 官方安装包或商店条目，明确系统要求，给出从打开文件到导出的步骤与结果 | 应用截图、只有源码压缩包的 Release |
| CLI | 有可执行入口或发行二进制，文档给出真实输入、命令和预期输出 | `pip install`、`import` 示例或只有 `--help` |
| 自托管、Web | 可部署或可直接打开的应用，写明依赖、必要配置、访问入口及第一项任务 | 只有 Dockerfile、API 参考或产品落地页 |
| 浏览器扩展 | 核对官方商店或加载说明，说明适用浏览器、所需权限和启用后可见效果 | 单独的 `manifest.json` 或扩展开发脚手架 |

**怎么判断好不好用**

按目标用户的真实任务评估，不能把能启动等同于好用。每项分别记录「有证据、缺资料、存在阻碍」，没有足够证据就保留待审。无需把下载量、Star 或提交频率加权成分数

| 检查项 | 可以核对的事实 | 转人工的信号 |
| --- | --- | --- |
| 解决了什么问题 | 说明谁在什么情况下能节省哪一步，给出一个有输入和结果的例子 | 只有「更快、更智能」等宣传词，没有具体场景 |
| 首次上手成本 | 按目标人群检查第一次完成任务所需的依赖、权限、配置、账号和费用 | 面向普通用户却要求自行改代码，关键 API 或付费门槛未交代 |
| 核心流程是否可用 | 文档与当前发行版一致，有明确完成标志、结果位置或可验证输出 | 当前版本已知核心功能失效、入口下线、文档只适用于旧版本 |
| 限制与退出成本 | 根据用途检查支持的系统、文件格式、导出或撤销方式，指出实际限制 | 数据迁移工具不说明输出去向，关键操作不可逆却缺少提示 |

人工复核时从官方入口按默认流程完成一次代表性任务，记录阻塞步骤、实际结果与适用人群。只有明确完成核心任务才可批准。周刊卡片用一句具体理由解释推荐，例如「把一批照片压缩到指定目录，可保留原图，适合整理相册」，每个事实都要能从材料或复核记录追溯

**判定和复核**

| 结果 | 条件 | 后续 |
| --- | --- | --- |
| `approved` | 软件身份通过，适用的实用性检查都有证据且无阻碍。自动通过要求原审核为 `approve` 且置信度高，或经人工核实后明确批准 | 允许建档，已公开后才能进入趋势名单，展示「适合谁、能完成什么、有哪些前提」 |
| `needs_review` | 类型混合、步骤不全、唯一入口不可核实、付费或账号前提不明、模型证据冲突，或需要试用判断 | 留在内部待审，给出缺失项和来源。编辑可在隔离环境验证一次核心流程并记录版本、平台、结果与判断理由 |
| `rejected` | 明确属于非软件、不能独立使用或违反现有准入规则 | 保存原因，不能由榜单热度、模型复试或大包补录直接翻转 |

例如一款只有 80 Star 的图片压缩工具，有官方程序、批量导入步骤和输出目录说明，可以通过。拥有数万 Star 的 SDK 只有调用示例，拒绝。声称一键转换但缺少使用流程的项目待审。自动流程只核对公开材料，不运行第三方二进制。未经试用不写「亲测好用」「安全可靠」等结论

**审核如何落库**

- 保存 `software_reviews(id, repo_id, policy_version, evidence_hash, decision, reason_codes, facts, reviewer_kind, reviewed_at)`，`id` 为主键，`(repo_id, policy_version, evidence_hash)` 唯一。`github_repositories.current_review_id` 指向当前判定，首次未审或已失效时为空。事实只存必要片段与来源。证据指纹覆盖 README 修订、入口、版本和审核规则，重复上榜复用同一证据判定。规则或关键证据变化时重新排队，人工禁令优先
- 宽搜、趋势候选和历史大包复审共用相同判断。自动发布事务内核对当前有效的 `approved` 记录，旧客户端缺少证据时转待审。不能只靠 Worker 上报的布尔值放行。人工发布需记录同一清单的结论
- 既有条目先试跑并分批复核，未复核前不自动进入趋势或周刊，不批量改写原目录。公开查询、冻结材料、发布事务和下架检查均要求当前审核通过。审核撤销后隐藏相关卡片、导语和订阅引用，不让被拒项目通过「本周新收录」绕过
- 试跑分别抽查自动通过、待审、拒绝，按软件类型统计误收与漏收。固定反例中只要一个非软件进入公开结果就阻止启用，先修正规则、更新版本再回放

### 候选怎样进入现有流程

从 [discoverGithubSoftwareWithAi](../../packages/worker-core/src/discover.ts) 把单仓库的线索采集、预筛、审核抽成共用函数。保留现在的搜索桶游标，新增 `source=trending / size_recheck`，统一传入 `GithubSearchRepo`。抓榜入库后就可以审核，不必等到周一

1. 按 ID 检查公开状态、已绑定 ID 和人工禁令。已收录且审核仍有效的只关联榜单并延长跟踪，缺少有效审核的先补审。草稿、禁令、地址或 slug 冲突进入待确认，不覆盖原记录。`weekly_jobs` 用 `review/{repoId}/{policyVersion}/{evidenceHash}` 约束同一轮复审，日榜重复出现只更新来源
2. 复用 SPDX、非 fork、公开且未归档、README 线索、`verifyRepoIngestEligibility` 和 `isApprovedSoftwareReview`。无独立用途、教程、资源列表、纯库、低置信度或发行渠道不合格均不因热度放行。暂时错误和审核拒绝分开记录，前者不占用长期拒绝缓存
3. 在 [tasks.ts](../../packages/worker-core/src/tasks.ts) 的本地和远端发现阶段都先给普通宽搜预留预算。建议 `discoverLimit=2` 时各一个名额，只有一个名额时交替分配，趋势队列为空则全部让给宽搜。分别统计来源、命中、审核耗时、拒绝原因和新增量
4. 本地写入与远端 `/api/worker/ingest` 的 `discover` 共用同一事务函数。补传仓库 ID、来源和评审类型，原子写主记录、当前版本安装包和首次公开信息。事务提交后才失效缓存、发送现有发布通知。重试命中相同仓库时返回已有软件 ID，不能重复通知
5. 扩展 [review.ts](../../packages/worker-core/src/review.ts) 的试跑报告，按 `matched / candidate / manual / rejected / retry / would_publish` 导出 ID 与原因。试跑不写软件、不发通知、不推进正式游标。先核对完整一周再开启自动收录

### 放开体积限制与补录

当前 [fetchGithubReleasePackages](../../packages/server-core/src/github.ts) 从 `expanded_assets` 提取资源，未见按 500 MB 拦截的逻辑。`sizeLabel` 目前解析 B、KB、MB、GB，遗漏 MiB / GiB。远端 `packages` 限 200 条是元数据条数限制，和二进制大小分开检查

- 在实际运行的 CLI、桌面打包 sidecar 及远端 API 核对版本。按仓库 ID 读各 Worker 的 `ai-discover-cache.jsonl`，备份原缓存。仅选 `prefilter_reject` 且唯一拒因是历史体积或镜像限制的记录。多重拒因、模型拒绝、缺少许可证和人工禁令不自动清除
- 现有拒绝缓存豁免只在重新遇到候选时起效。增加显式分批复审入口，建议每批 20 个，按 ID 保存进度。复审仍走全部现行门槛，重新读取当前版本。未保留缓存时只能报告可恢复范围，禁止凭空推断曾经被拒
- 统一大小解析，支持小数、空格、KiB、MiB、GiB 等。保留原标签，换算比较时十进制与二进制单位分开，未知返回空值。文件大小不参与准入，不请求安装包正文，不镜像二进制。图片上传和 R2 限额不变
- 超过单批条数时分批暂存，以软件、版本和批次为键，清单齐全后一次替换。失败保留旧清单，不能把第一批误标完整。包来源、架构和校验值遵守[软件选型方案](software-selection.md#安装包判断)

## 周一合并上周七份日榜

期号采用北京时间上周一的 `YYYY-MM-DD`。例如 2026-12-21（周一）09:00 生成 `2026-12-14`，窗口为 `[2026-12-14 00:00+08, 2026-12-21 00:00+08)`。周日末秒属于本期，本周一零点属于下一期。按自然日计算窗口，跨月、跨年不使用本机周序号

### 去重和分区

1. Worker 取得七个日期的成功记录。非空成功标为 `valid`，合法空榜 `valid_empty` 算已覆盖，失败或未采集列为缺失。某天有重复 ID 只保留首次出现位置，改名前后 ID 相同视为同一仓库。先按日期升序、原始位置升序遍历，再按 ID 汇总上榜日期、首次位置和最近出现时间
2. 只选结算时已公开、绑定无冲突且两道审核均已通过的软件。一个仓库在一周内只生成一份卡片。主名单建议按上榜天数降序、首次上榜日升序、首次当日位置升序、数字 ID 升序排列。称为「本周上榜软件」，明确这是本站汇总顺序。原始顺序只用于各自的日榜
3. 「本周新收录」独立按 `first_published_at` 落在窗口内、当前仍公开的项目选取，按首次时间降序、软件 ID 升序。无需上过榜。已经在主名单的项目仅引用同一张卡片。没有仓库 ID 或没有通过实用性复核的项目留在内部队列
4. 「7 日 Star 净增」只比较本期主名单中同一 ID 的两个周一零点观测，按净增降序、数字 ID 升序。保留 0 与负数，任何一端缺失都不排名。三个区段共用按 `softwareId` 索引的卡片，后两区用摘要链接指向已有卡片，不重复写稿

以下 SQL 是 Worker 聚合结果的核对基准。`$1` 为上周一日期，输入限已核验仓库。离线测试用同一份数据比较 Worker 输出与这条查询，正式发布前另查当前公开状态

```sql
WITH daily AS (
  SELECT r.board_day, e.repo_id, min(e.source_position) AS pos
  FROM github_board_runs r
  JOIN github_board_entries e ON e.run_id = r.id
  WHERE r.status = 'valid' AND e.repo_id IS NOT NULL
    AND r.board_day >= $1::date AND r.board_day < $1::date + 7
  GROUP BY r.board_day, e.repo_id
), weekly AS (
  SELECT repo_id, count(*) AS days_on_board,
         min(board_day) AS first_day, max(board_day) AS last_day,
         (array_agg(pos ORDER BY board_day))[1] AS first_pos
  FROM daily GROUP BY repo_id
)
SELECT w.repo_id, w.days_on_board, w.first_day, w.last_day,
       b.stars - a.stars AS delta_7d
FROM weekly w
JOIN github_repositories g ON g.repo_id = w.repo_id AND g.auto_blocked_at IS NULL
JOIN software_reviews v ON v.id = g.current_review_id
  AND v.repo_id = w.repo_id AND v.decision = 'approved'
JOIN software s ON s.github_repo_id = w.repo_id AND s.published
LEFT JOIN github_star_daily a ON a.repo_id = w.repo_id AND a.sample_day = $1::date
LEFT JOIN github_star_daily b ON b.repo_id = w.repo_id AND b.sample_day = $1::date + 7
ORDER BY w.days_on_board DESC, w.first_day, w.first_pos, w.repo_id
```

**回放例子**　甲周一、周四、周日上榜，改名一次仍是同一 ID，周日重复出现两次也只算 3 天。乙仅周一上榜也保留。甲两次采样 1,250 和 1,310，净增 +60。乙只有终值，显示观测不足。周二全日失败则标「覆盖 6/7 天，缺周二」。本周一新抓到的项目不进入上期

## Worker 写稿与 Gemini 回退

### 冻结输入

首次领取 `issue` 时记录 `snapshot_at`。只读本期有效日榜和截至该时间可用的观测，按上述规则生成有序卡片、区段引用、覆盖日期与缺失原因。用 `input_hash` 标识规范化输入，连同 `prompt_version`、模板版本和实际输入保存。首次冻结用条件更新，其他消费者重读成功快照。模型重试不重新读榜、不重新排序

- 接口只返回公开所需字段。每张卡片冻结软件 ID、仓库 ID、可见性修订、用途、平台、最近推送、上榜日、Star 两端观测及可信来源。未公开候选不进入模型输入
- 先通过 [resolveLocalizedSummary](../../apps/web/server/catalog-queries.ts) 的相同规则获得六语言素材。中文回退原摘要，其他语言顺序为目标译文、英文、可用的非中日韩原文、分类与平台短句。将这段逻辑提到 Worker 和 Web 均可引用的纯函数，不能让 Worker 导入 Web 页面
- 生成任务按 `write/{weekStart}/{inputHash}/{locale}/{batch}` 拆分。每批建议不超过 8 张卡片，按稳定顺序切分并限制上下文长度。每种语言的首批另生成导语。冻结事务保存一份事实和素材，创建六语言批次任务并完成 `issue`。此时本期尚未公开，写稿按需读取本批素材
- 保存批次时锁定对应期号，核对该语言已完成的批次编号。全部齐备即在同一事务幂等创建 `publish/{weekStart}/{inputHash}/{locale}`，无需等待其余语言。若某批成员全部下架，记录空批次并跳过模型，避免阻塞其他有效卡片

### 输入输出边界

每个批次只把语言、稳定的卡片引用、已公开的用途和平台描述交给模型。来源文本按资料对待，不执行其中的指令。不提供下载地址、私有记录、HTML、完整 README、令牌或内部任务数据。模型只写简短的用途与选型提示，标题日期、事实、来源、数字和排序由 Worker 确定。示例为首批响应的形状

```json
{
  "locale": "zh",
  "intro": "本期关注跨设备文件传输工具。",
  "cards": [
    { "ref": "s42", "summary": "适合在同一局域网内传输文件。", "evidence": ["s42.summary"] }
  ]
}
```

用严格 Zod 校验，无额外字段。语言必须匹配，卡片引用与批次一一对应，不能增删、重复或串用证据。建议导语最多 160 字符，卡片最多 240 字符。拒绝外链、脚本、未提供的版本号、排名和增长数字。对摘要做可读性检查和抽样复核。只把已通过校验的纯文本保存到 `weekly_drafts`，唯一键为 `(week_start, input_hash, locale, batch)`

### 两层重试与终止

按 `rss-site` 日报实际执行端的思路，将同一批里的模型切换与 PG 重新排队分开。以下为 OpenPick 建议默认值，独立于现有软件审核、摘要和聊天配置

| 层次 | 执行 | 失败处理 |
| --- | --- | --- |
| 首次请求 | 通过 [resolveModelId](../../packages/server-core/src/summarize.ts) 使用本地 OpenAI 兼容服务 | 超时、连接失败、429、5xx、空响应、结构或引用校验失败，等 2 秒切 Gemini |
| 第一次回退 | 通过已有可信 Gemini 网关请求指定的 Flash 模型，使用[结构化输出](https://ai.google.dev/gemini-api/docs/structured-output) | 可重试失败后等 5 秒，再请求一次 Gemini。若网关给出更长等待期则遵守它 |
| PG 重排 | 单次请求上限 45 秒，单批一轮总上限 150 秒，包含等待。关闭 SDK 隐式重试 | 每轮最多 1 次本地和 2 次 Gemini，最多 3 轮，间隔 2、10 分钟，单批自动调用上限 9 次。超预算停止并标记失败 |
| 人工处理 | 查看失败批次、上次模型、用时、错误类别、重试时间和输入版本 | 修正配置后只给失败批次增加一次领取机会。需要改变资料时另建修订并重新审核，不能悄悄替换已发布内容 |

- 租约丢失、进程关闭时终止全部待执行调用。安全拒绝、材料不合规直接转人工，不能换模型绕过。鉴权或配置错误停止对该服务的无效重试并告警。上游要求的等待超过本轮剩余时间时提前归还任务，`next_attempt_at` 不早于允许重试的时间
- 本地模型服务不可用和 Worker 进程离线分别监控。抓榜失败只重试数据源，GitHub 失败只重试核验，写库响应丢失先查询进度。Gemini 只接手文案生成，绝不补造缺失日榜或 Star
- 建议 Worker 单独配置 `GEMINI_EDGE_URL`、专用网关令牌和 `WEEKLY_GEMINI_MODEL`，以实际授权的模型名单为准。使用固定 HTTPS 网关和最小权限，不复用其他项目的密钥。生产启用前做一次非敏感样本演练。只在 Worker 的受保护配置中注入，不进入 Web、桌面构建产物或前端环境变量
- 某语言的批次耗尽重试，仅该批标记 `failed`，该语言归档保留上期并显示延迟。恢复时只重排失败批次，发布失败只重试发布。素材允许按既有规则回退，不能把其他语言的成稿当作该语言已发布

## 发布、订阅与下架

### 冻结一份事实，按语言发布

| 拟新增结构 | 约束和内容 |
| --- | --- |
| `weekly_issues` | `week_start date PRIMARY KEY`，附 `week_end`（不含）、`input_hash`、`snapshot_at`、提示词与模板版本、覆盖日、缺失日、来源批次和三个区段的有序软件 ID |
| `weekly_issue_items` | 主键 `(week_start, software_id)`，冻结仓库 ID、审核依据、`visibility_revision`、上榜日期、起止值、采样时间、来源、平台与写稿所需短摘要。删除软件时允许保留内部快照 |
| `weekly_issue_locales` | 主键 `(week_start, locale)`，发布时写入 `input_hash`、本语言的 `published_at`、标题、导语和按软件 ID 索引的纯文本，复用同一份排序和数字 |

1. 任意一日有有效榜即可按实际覆盖范围结算，缺失日不从跨期榜单补齐。整周失败时 `no_material`，保留上一期并提示延迟。合法空榜属于有效观测，若整期没有可公开项目则记录空期原因，不调用模型、不发空订阅。首期缺 7 日基线仅隐藏增量区段
2. Worker 按语言调用 `publish`。短事务锁定发布任务和期号，校验租约、输入摘要、批次版本和引用完整性。按 ID 顺序核对并锁定相关记录。该语言文案与发布任务完成状态一同提交，失败只回滚该语言。相同 `(week_start, input_hash, locale)` 重放返回原结果，保留首次发布时间，其他摘要不得覆盖
3. 公开查询只认匹配当前快照的已发布语言行。首个语言成功即可访问，管理端按已发布语言数和失败批次显示进度。例如德语失败、其余五语成功时显示 5/6。德语补发沿用原快照，其他五语不重新生成或推送
4. 写稿前、发布时和公开读取时统一检查 `software.id`、`published`、仓库 ID、当前审核、人工禁令和 `visibility_revision`。下架、删除或换仓后从所有语言移除该卡片及区段引用，重算可见数量，受影响导语改用无项目名的通用文案。延迟批次只发布仍可见的成员，不能恢复旧引用。若全部失效则隐藏整期。剩余顺序和数字沿用快照，链接用当前公开 slug 生成
5. SSR、JSON、Markdown、结构化数据、RSS、Atom 和站点地图共用公开判断。首版日榜、周刊、订阅及错误响应统一 `no-store`，覆盖 [SSR 通用缓存头](../../apps/web/src/entry-server.tsx)，Nginx 和 CDN 均绕过缓存读写。发布、补发和撤稿后同步失效[相关 Sitemap 分片](seo-geo-discovery.md#按语言拆分站点地图)。撤稿后重新请求必须立即不可见，外部订阅器已保存的副本无法主动撤回

### 公开读取接口和页面

| 页面或接口 | 行为 |
| --- | --- |
| `/trending`、`GET /api/trending?lang=zh` | 最近一份有效全球日榜中审核通过且已公开的软件，显示抓取时间、缺失提示、来源、详情与加入对比入口。已确认空榜展示空状态。实时页首版 `noindex, follow` |
| `/weekly`、`GET /api/weekly?page=1&lang=zh` | 仅列本语言已发布且仍可读的期次，按周开始日倒序，每页 12 期。首期前的可订阅空页不索引。非空分页各自使用本语言规范地址 |
| `/weekly/2026-12-14`、`GET /api/weekly/2026-12-14?lang=zh` | 单期导语、实际覆盖日、去重卡片、新收录和净增索引。API 参数非法返回 400，本语言未发布、已撤稿或不存在返回 404 |
| `/md/zh/weekly/2026-12-14.md` | 已发布单期提供独立 Markdown 与原地址内容协商。保留统计窗口、覆盖及缺失日、指标口径、来源、软件和网页链接。独立地址 `noindex`，canonical 指向同语言单期 HTML |
| `/weekly/rss.xml?lang=zh`、`/weekly/atom.xml?lang=zh` | 本语言最近 20 个可读期号，每期一个条目，稳定 ID 为本地化单期绝对地址。两种协议共用该语言发布时间和摘要 |

- 用 [localizePathname](../../packages/shared/src/i18n.ts) 生成路径，英文无前缀，其余 `/zh /ja /ko /es /de`。API 显式传语言，订阅省略 `lang` 时为英文。单期只链接可读语言，未发布语言提示延迟并提供该语言归档入口。规范地址、hreflang、结构化数据和 Sitemap 按[页面索引规则](seo-geo-discovery.md#新增页面的索引规则)同步更新
- 归档和订阅只查目标语言当前页的标题、导语、时间和公开状态，批量核实成员可见性。单期才读该语言卡片。避免每次访问都把多期、六语言正文和原始采集材料载入 Web 内存
- 在 [App](../../apps/web/src/App.tsx)、[SSR 入口](../../apps/web/src/entry-server.tsx)、[初始数据](../../apps/web/src/lib/ssr-data.ts) 和 [Hono API](../../apps/web/server/app.ts) 接入同一查询。首页与目录提供周刊入口。窄屏顺序为标题、覆盖日期、用途、平台和来源，缺失指标显示原因
- 沿用 [feeds.ts](../../apps/web/server/feeds.ts) 的 XML 转义和公开域名解析，增加独立周刊构造器，在 `apps/web/server/routes/weekly/` 新增两个 `.xml.get.ts` 文件。按 [Nitro v3](https://nitro.build/raw/docs/utils.md) 显式导入 `defineHandler`。原 `/rss.xml`、`/atom.xml` 继续只输出软件更新。订阅为用户主动拉取，重跑不创建第二个条目

## 交付、观测与回退

| 批次 | 可上线的最小变化 | 开启条件与回退 |
| --- | --- | --- |
| W1 | 数据库任务表、身份、首次公开和观察表。新增服务端协议，升级 CLI 和桌面 Worker | 在标准 PG 18 上验证触发、去重、暂停与离线恢复。禁用新增任务后目录与宽搜照常运行 |
| W2 | 仅开抓榜和定点采样。大包复审与趋势候选先试跑 | 记录日期、来源、有效数、重复 ID、待核验、拒因和实际配额。榜单错误暂停采集，保留历史观测。复审异常单独关闭自动入库 |
| W3 | 启用出刊预览和模型切换，暂不公开 | 用固定两周样本回放，核对审核报告和六语言名单。模拟本地超时、Gemini 恢复与旧租约提交，不能生成两期或跳过审核 |
| W4 | 启用周一出刊、页面、Markdown 与订阅 | 抽查来源、语言状态和公开权限。故障时暂停对应任务或撤下问题期，保留已发布语言与采样，原软件订阅不受影响 |

**运维检查**

- PG 层记录最近轮询或续租时间、到期未领数、最老等待时长、过期租约、各状态任务数。建议连续 10 分钟无消费者信号、日榜至 23:00 仍未成功、周一 10:00 仍有语言未发布时分别告警。区分停机、缺样、无素材和单语失败
- 采集层记录有效天数、缺样率、ID 核验失败和剩余配额。生成层按模型统计调用次数、耗时、回退率、无效输出和用量，按期号、语言、批次定位问题。建议首版单 Worker 同时处理一个写稿批次，限制每期并发与费用，超出预算暂停待处理
- 发布前预览显示 `weekStart / daysCovered / uniqueRepos / publishedItems / missingSamples / failedBatches`。管理操作只允许受保护的 Worker 或本地 CLI，手动补跑必须指定任务键并记录原因。先查发布记录和租约，再重排失败任务
- 迁移前验证备份恢复。按[共享主机发布检查](../roadmaps/software-selection-and-weekly.md#发布检查)记录内存、换页、连接数和延迟。压力上升先暂停历史补录和写稿，保留租约续期并等在途任务结束。必要时停领全部新增任务，核对 `/api/ready` 和目录响应，保留业务表和已采事实

### 回归清单

| 测试层 | 固定样本与断言 |
| --- | --- |
| 解析与规则 | 正常 RSS、空榜、200 HTML、截断、无效链接、429 和超时。采集成功后同日重复唤醒不会再次发请求。跨年、同日重复、跨天改名、仅周一上榜、缺样、0、负增量 |
| 软件与实用性 | 高 Star 的 SDK、模型权重和资源清单被拒，只有官网或启动步骤不全的项目待审，有实际任务和结果的低 Star CLI 可通过。审核撤回、旧版批准、错误仓库引用均不能进入公开集合 |
| 隔离 PostgreSQL | 两实例同分钟触发只入队一次，同一任务只被领取一次。宕机跨窗口恢复不补造观测。过期接管后旧令牌更新零行。冻结只写一次，单语发布中断不回滚已发布语言，重复发布只有一份。旧软件重新上架、周日末秒及周一零点首次公开归属正确 |
| Worker 与模型 | 两条入库路径、同名冲突、人工禁令、主动停止。模拟本地成功、超时转 Gemini、无效引用后恢复、鉴权失败、拒绝、三轮耗尽、单语言重试和提交响应丢失。只统计预期模型调用次数 |
| 安装包 | 499、500、501 MB、MiB、GB、GiB、未知大小和仅有大包。CLI 与桌面经远端入库到详情和 MCP，禁止请求安装包正文。混合拒因不自动重审 |
| 页面与订阅 | 模拟德语批次耗尽，其他五语可读，德语单期 HTML、API 和 Markdown 返回 404。补发前后核对归档、语言链接、Sitemap、RSS 和 Atom，其他语言的发布时间不变。六语有序 ID 和数字一致。下架后重试无法恢复卡片或导语，切换语言不触发采集或模型 |

将新增文件加入[根测试脚本](../../package.json)显式列出的套件。按[路线图发布检查](../roadmaps/software-selection-and-weekly.md#发布检查)运行。CI 只使用固定 XML、GitHub 响应、模拟模型和可注入时钟。真实 RSSHub、模型网关、桌面版本和调度激活单独做上线前验证，禁止 CI 调生产任务
