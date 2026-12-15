# Worker `/api/worker/state` 按需查询与缓存减负

> 历史记录：网盘功能移除后，当前 Worker 只有 `all`、`ai`、`maintenance` 三个状态查询范围。
> 下面有关镜像循环、`scope=mirror` 和旧响应兼容性的说明仅描述当时的实现。

## Background

2026-12-14 对照生产 ECS（`openpick-web-1` 47.5% CPU、`openpick-postgres-1` 31.7% CPU、`software` 表累计 680,867 次 `seq_scan`）与 Cloudflare 24 小时统计发现：

- `GET /api/worker/state` 是全站回源第一名：24 小时被轮询 `4,333` 次、消耗 `635.5 MB` 流量（单次 ~147 KB、均耗 `895 ms`）。
- 根因有二：
  1. `runner.ts` 中 AI、网盘镜像、后台维护三条并发循环都会独立调用 `fetchRemoteState`，而每次请求服务端都执行全量 9 条 SQL（含 `allRows` 全表 + `summarizeTargets` + `metaTargets` 的 20 份完整 `readme` 文本），即便镜像循环仅读取 `baiduTargets`。
  2. 空闲时 `mirrorLoopPromise` 每 `30s` 轮询一次 `/api/worker/state`，其实 `discover` 与 `maintenance` 已有 `mirrorGate.wake()` 主动唤醒机制。
- 此外，Cloudflare 侧同步补齐了 `software.ljhboard.cn` 五门多语言前缀路径的 HTML 边缘缓存（此前 24h 产生 30,051 次 `dynamic` 回源），并停用了干扰 React SSR 水合的海外 `rocket_loader` 规则。

## Scope

- `apps/web/server/worker-api.ts`：
  - `GET /api/worker/state` 新增可选查询参数 `scope`（`all | ai | mirror | maintenance`，默认 `all` 完全兼容旧版桌面 Worker），仅执行对应阶段所需查询，未请求分组返回空数组以保持响应结构稳定。
  - 在 `metaTargets` 查询中，对截图已托管在 R2（或无 R2 时已有截图）的记录省略 `readme` 大文本，直接减轻旧客户端 `scope=all` 的响应体积。
  - 增加 15 秒内存短缓存（上限 8 条、跳过 `slug` 指定查询与测试环境），并在所有非 `GET/HEAD` 的 Worker 写入请求后自动失效，保护尚未升级的旧版 Mac Worker 并发轮询不重复打穿 PostgreSQL。
- `packages/worker-core/src/tasks.ts`：按流水线分别传递 `scope=ai`、`scope=mirror`、`scope=maintenance`（单次串行 `runRemoteWorkerSweep` 保持默认 `all`）。
- `packages/worker-core/src/runner.ts`：空闲镜像循环兜底间隔从 `30s` 拉宽至至少 `120s`（保留 `mirrorGate.wake()` 即时唤醒）。
- `tests/api.test.ts`：补充三条流水线 `scope` 传参与非法 `scope` 400 校验测试。

## Out of scope

- 不改动数据库表结构或迁移脚本。
- 不修改 Markdown 接口的无共享缓存策略（沿用 `docs/development/detail-markdown.md`）。

## Acceptance criteria

- 旧版客户端不带 `scope` 参数调用 `/api/worker/state` 时响应结构与行为 100% 兼容。
- `scope=mirror` / `ai` / `maintenance` 仅执行对应阶段 SQL 查询，非法 `scope` 返回 400。
- `pnpm typecheck`、`pnpm test`、`pnpm build:web` 全部通过。

## Feasibility

完全可行且向后兼容：服务端默认 `scope=all` 与内存短缓存立即对当前在线的旧版 Mac Worker 生效；后续重新打包 Mac Worker 后将进一步启用 `scope` 隔离与 120s 空闲镜像轮询。

## Implementation

- `apps/web/server/worker-api.ts`：新增 `scope` 参数校验、分段查询、条件省略 `metaTargets.readme` 及写失效 15s 内存缓存。
- `packages/worker-core/src/tasks.ts`：`fetchRemoteState(config, scope)` 透传 `scope`。
- `packages/worker-core/src/runner.ts`：空闲镜像轮询等待改为 `Math.max(120_000, config.intervalMs)`。
- `tests/api.test.ts`：新增 scoped state 单元测试。

## Verification

- `pnpm typecheck`：5/5 packages + 根 `tsc --noEmit` 通过。
- `pnpm test`：62/62 通过（含新增 `worker remote pipelines request scoped /api/worker/state and server rejects invalid scope` 断言）。
- `pnpm build:web`：`@openpick/web` Nitro 生产构建通过。
- Cloudflare 边缘侧同步实测：`software.ljhboard.cn/zh/catalog`、`/ja/catalog`、`/zh/software/localsend` 均已转为 `cf-cache-status: HIT`，`Accept: text/markdown` 仍保持 `DYNAMIC` 隔离。

## Risks

- 服务端 15s 短缓存仅在同进程非写入期间生效；若通过非 Worker API 的外部 SQL 直接改库，最多延迟 15 秒对不带 `slug` 的批量轮询可见，属可接受范围。
- 本任务无额外接受的后续开发项，不单独创建空 roadmap。
