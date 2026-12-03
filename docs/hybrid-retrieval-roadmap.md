# OpenPick 混合检索（词法 + 向量）Roadmap

> **状态**：混合检索已实现，发布验收见 GitHub Actions
> **已拍板选型**：Mac 本地常驻（**不休眠**）一个轻量 Embedding `llama-server` + PostgreSQL 轻量化存储向量（前期无需切换 `pgvector` 镜像）+ `MiniSearch` 词法与向量 **RRF 混合检索** + 严格超时自动降级。

---

## 1. 背景与目标

当前 AI 找软件（`/api/software-chat`）采用 `Intl.Segmenter("zh")` + `MiniSearch` 内存词法检索，结合 4B 模型离线生成的 `wikiScenario`（一句 ≤40 字口语用途短语）召回 Top 4。

- **现状优势**：精确软件名（`LocalSend`）、平台词（`Windows`）、技术缩写（`ADB` / `SRT`）命中准确，零向量库运维。
- **核心短板**：当用户用口语描述、跨语言表达或竞品平替词提问（例如「清理 C 盘垃圾」「Mac 上像 Everything 的搜文件工具」「开源版 Notion」）且站内文本未出现相同字面词时，纯分词容易漏召回。
- **升级目标**：保留 `MiniSearch` 词法通道，补齐向量语义通道并用 RRF 融合，在不影响线上稳定性和低内存约束的前提下，显著提升模糊/口语/平替类提问的 `Recall@4`。

---

## 2. 已确认的技术方案

### 2.1 Embedding 运行方式：Mac 本地常驻（不休眠）`llama-server`
与现有对话模型 `qwen3.5-4b-chat`（`127.0.0.1:8081`，`launchd` 托管）解耦部署，独立运行第二个极轻量 `llama-server` 实例：

- **常驻策略**：**不启用** `--sleep-idle-seconds`（常驻内存，避免用户搜索时遇到冷启动加载延迟）。
- **已确认模型：`Qwen3-Embedding-0.6B`（`Q8_0` GGUF ~640 MB）**：
  - 596M 参数，1024 维（支持 MRL 截断至 512 维），原生 32K 上下文；MMTEB 多语种约 **64.33**（领先 `BGE-M3` 约 59.56），中文/英文/代码混合理解在 1B 以下断层领先；支持任务指令前缀（Query 侧加 `Instruct: ...\nQuery: ...` 可再提 1%–5%）。
  - **Mac 内存实测确认（2026-12-02）**：Mac 总内存 **16.0 GB**，实时可用率 **84%**；`Qwen3-Embedding-0.6B (Q8_0)` 限制 `--ctx-size 2048 --ubatch-size 2048 --parallel 1` 时常驻约 **750–850 MB**；即便与 4B 唤醒推理峰值（~3.5 GB）及 Electron Worker（~850 MB）同时并发，总占用仅 ~5.2 GB，余量充裕。
  - **量化与 Pooling 注意事项**：优先用 **`Q8_0`**（与 F16 余弦相似度 > 0.999，避免 Q4 语义漂移）；`llama-server` 必须显式加 `--embedding --pooling last`。
  - **超轻量备选**：`EmbeddingGemma-300M`（`Q8_0` ~320 MB，768 维，MTEB Multilingual v2 ~61.15），仅作 Phase 0 对比参考。
- **服务形态**：
  - 复用 Mac 上已有的 `llama-server` 二进制，推荐启动参数：`--embedding --pooling last --ctx-size 2048 --ubatch-size 2048 --parallel 1 --host 127.0.0.1 --port 8082 --alias openpick-embed --no-ui --no-slots`（**不加 `--sleep-idle-seconds`**，常驻不休眠）。
  - 通过独立 `launchd` plist（`cn.ljhboard.openpick-embed.plist`）开机自启、保活。
  - **访问链路**：
    - Mac 本地 Electron Worker 构建/增量计算向量：直连 `http://127.0.0.1:8082/v1/embeddings`（零公网往返）。
    - 北京 ECS Web 端在线计算 Query 向量：经现有 Cloudflare Tunnel 转发（`https://llm.ljhboard.cn/v1/embeddings` 按路径转发到 8082，和现有聊天端点一样无需 API 密钥）。

### 2.2 向量存储与计算：先轻量化存库 + 内存点积
- **当前规模（639 → 10,000 款软件）**：
  - 直接在现有 `software` 表增加 `"wikiEmbedding" bytea`（存 L2 归一化后的 `Float32Array` 字节）与 `"wikiEmbeddingModel" text NOT NULL DEFAULT ''`。
  - 639 款 × 1024 维 `float32` 仅约 **2.5 MB**（512 维仅 **1.3 MB**），不更换生产 `postgres:18-alpine` 镜像、不增加 ECS PostgreSQL（`shared_buffers=32MB`）内存负担。
  - Web 容器按需缓存全量已发布向量，单次余弦相似度计算为纯点积，耗时 **< 2 ms**。
- **远期演进（> 10,000 款软件）**：平滑切换 `pgvector/pgvector:pg18-alpine` 并建 HNSW 索引，检索层接口保持不变。

### 2.3 与现有 LLM Wiki 触发器 / 乐观锁的衔接
继续复用 [db/017-software-wiki.sql](../db/017-software-wiki.sql) 的变更追踪机制：
- 8 个源字段（`name, summary, description, category, platform, tags, readme, aiSummary`）变化时，触发器 `invalidate_software_wiki()` 同时清空 `"wikiScenario"`、置空 `"wikiEmbedding"` 并轮转 `"wikiRevision"`。
- **串联顺序**：先生成 `wikiScenario`，再基于 `name + platform + category + tags + wikiScenario + summary + aiSummary` 生成 `wikiEmbedding`，确保向量同时包含 4B 提炼出的口语用途短语。
- 写回接口仍校验 `"wikiRevision"` 乐观锁（过期返回 `HTTP 409`）。

---

## 3. 分阶段实施 Roadmap

```mermaid
flowchart LR
  P0["Phase 0\n评测集与模型对比"] --> P1["Phase 1\nMac Embedding 服务"]
  P1 --> P2["Phase 2\n库表迁移与 Worker 增量"]
  P2 --> P3["Phase 3\nRRF 混合检索与降级"]
  P3 --> P4["Phase 4\n上线验收与 CRUD 回归"]
```

### Phase 0：离线评测基准与模型二选一
- **目标**：用可复现指标验证混合检索是否真正提升准确率，并定型 Embedding 模型。
- **任务**：
  1. 新建评测集（30–50 条真实找软件问句，覆盖：精确软件名、口语模糊需求、跨语言/竞品平替、平台限定、短追问），标注期望命中的 1–3 个 `slug`。
  2. 新建 `tests/chat-retrieval-eval.mjs`，输出当前纯 `MiniSearch` 的 `Recall@4`、`MRR` 基线。
  3. 离线对比 `Qwen3-Embedding-0.6B`（Q8_0）与 `EmbeddingGemma-300M`（Q8_0）在 639 条真实数据上的 `Recall@4`、内存占用与单次延迟，最终拍板一款。

使用 648 款已发布软件和 32 条标注问句完成首轮回放。第一名／前四名命中数分别为纯词法 19／26、混合检索（原资料）23／28、混合检索（原资料加 Wiki 短语）23／28。两种混合方案的词法索引均使用 Wiki 短语。线上按已确认方案把 Wiki 短语纳入资料向量。用 `node tests/chat-retrieval-eval.mjs <snapshot directory>` 可重跑排序对照。

### Phase 1：Mac 本地常驻 Embedding 服务上线
- **目标**：在 Mac 上独立部署不休眠的 Embedding `llama-server` 并打通 ECS 访问。
- **任务**：
  1. 下载选定 GGUF 模型到 `~/Library/Application Support/OpenPick/model-embed/`。
  2. 编写 `~/Library/LaunchAgents/cn.ljhboard.openpick-embed.plist`（`KeepAlive: true`、`RunAtLoad: true`、监听 `127.0.0.1:8082`、**不设休眠**）。
  3. 配置 Cloudflare Tunnel 暴露公网入口，在 ECS `deploy/compose.yaml` 与 `.env` 新增 `CHAT_EMBED_URL=https://llm.ljhboard.cn/v1`。
  4. 验证：Mac 本机与 ECS 容器均可调用 `/v1/embeddings`，确认常驻内存和响应时延稳定。

### Phase 2：数据库迁移 + Worker 增量写入 + 存量回填
- **目标**：让所有已发布软件自动拥有最新向量，并在增删改时自动失效重建。
- **任务**：
  1. 新增迁移 `db/019-software-wiki-embedding.sql`：
     - 新增 `"wikiEmbedding" bytea`、`"wikiEmbeddingModel" text NOT NULL DEFAULT ''`。
     - 更新 `invalidate_software_wiki()`：源字段变更时一并置空 `"wikiEmbedding"`。
  2. 扩展 `packages/server-core/src/wiki.ts` 与 `apps/web/server/worker-api.ts`：
     - `GET /api/worker/state` 增加 `wikiEmbeddingTargets`（筛选 `published AND "wikiScenario" <> '' AND ("wikiEmbedding" IS NULL OR "wikiEmbeddingModel" <> $model)`）。
     - `POST /api/worker/ingest` 新增 `action: "wiki-embedding"`（校验 `revision` 乐观锁，过期返回 `409`）。
  3. 扩展 `packages/worker-core/src/tasks.ts`：在 `updateWikiStage` 后新增 `updateEmbeddingStage`，读取 `EMBED_URL`（Mac 直连 `http://127.0.0.1:8082/v1`）回传归一化向量。
  4. 提供 `pnpm wiki:embed` 批量脚本，完成存量 639 条软件的首次回填（或交由重启后的 Mac Worker 自动消费完毕）。

### Phase 3：Web 端混合检索（RRF）与无感降级
- **目标**：改造 `apps/web/server/chat-retrieval.ts`，上线双路召回并保证故障不拖垮聊天。
- **任务**：
  1. 为已发布软件的轻量字段与 `Float32Array` 向量增加进程内短缓存（并在写入接口/定时失效刷新）。
  2. 双路并行召回：
     - **词法路**：现有 `MiniSearch` 取 Top 20（含短追问 0.4 倍上一轮叠加）。
     - **向量路**：调用 `CHAT_EMBED_URL` 计算查询向量（短追问拼接上一轮问题），硬超时 `1500ms`，与缓存矩阵做点积取 Top 20。
  3. **RRF 融合**：按 `w_lex / (60 + rank_lex) + w_vec / (60 + rank_vec)` 合并排序，取 Top 4 送给 `software-chat.ts`（权重通过 Phase 0 评测集调优）。
  4. **降级保护**：`CHAT_EMBED_URL` 未配置、超时或报错时，无感降级为纯 `MiniSearch`，确保 `/api/software-chat` 可用性不下降。

### Phase 4：灰度验证、CI 发布与全链路 CRUD 回归
- **目标**：确保代码、模型、Worker 与生产库全部闭环通过。
- **任务**：
  1. 重跑 Phase 0 评测集，确认混合检索相较纯 `MiniSearch` 的 `Recall@4` 与 `MRR` 提升。
  2. 走 GitHub Actions 发布到北京 ECS，重新打包并重启 Mac `OpenPick Worker.app`（注意同步 `~/.config/openpick/worker.env` 中的 `EMBED_URL`）。
  3. 执行线上回归：
     - 增删改查回归：新增草稿（不建向量）→ 发布 → 自动生成 `wikiScenario` → 自动生成 `wikiEmbedding` → 改非源字段（不失效）→ 改源字段（双失效 + `409` 旧版本拦截 + 自动重建）→ 下架/删除清理。
     - 降级回归：模拟 Embedding 超时，确认对话仍可正常走 `MiniSearch` 返回。
     - 线上实测口语/平替问句与首字延迟。

---

## 4. 后续可选增强（二期按需评估）
- **Wiki 别名/平替词扩写**：调整 `generateWikiScenario` 提示词，补充 2–3 个口语别名或常见竞品平替词，同时提升词法与向量两路召回。
- **目录搜索补强**：当 `/catalog?q=...` 关键词命中少于 3 条时，按需触发向量补全。
- **合集（Collections）入库检索**：让 AI 找软件可直接推荐站内整理好的平替合集页。
