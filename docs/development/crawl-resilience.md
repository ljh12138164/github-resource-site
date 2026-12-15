# 软架专题选型与内存控制

## Background

现有 Markdown 缓存按条数淘汰，键保留整篇原文。专题摘要和 Sitemap 会重复读取软件列表，任意软件组合缺少选型说明。

## Scope

沿用专题卡片、对比表和 FAQ，按传输、启动器、录屏场景给出选择建议，按已收录的系统、架构和格式说明安装方式。减少渲染缓存及数据库返回量。 移除与另一站的互推。沿用移动端和桌面布局及原有加载、错误和空状态。

## Out of scope

不增加服务器规格、常驻进程或第三方付费服务。不修改 Cloudflare 防护规则。

## Acceptance criteria

匿名公开请求有成功缓存时，回源 502、503 可读，恢复后可更新。Cookie、鉴权、范围、RSC、查询串、POST 和健康检查绕过缓存。私有响应和设置 Cookie 的响应不进入共享缓存。
只有白名单中成员完整的对比进入 Sitemap。未收录或空专题不生成链接。静态页不沿用软件最近变更时间。

## Feasibility

沿用现有 CI 的 Nginx 备份、测试和重载。此前同机压测未确认 Bun --smol 的收益，保持默认启动参数。

## Implementation

023-remote-workflows.sql 将远程协助、安卓投屏和键鼠共享分开，沿用现有迁移器。专题和 Sitemap 复用按 slug 建立的索引及同一排序，对比查询不取 README 和发布说明。Markdown 使用 SHA-256 键，最多 200 条，键和 HTML 按 UTF-16 估算上限 8 MiB，不含运行时开销。

匿名缓存每站 1 MiB 索引，磁盘目标 64 MiB，5 秒新鲜期。仅接受明确公开的 200 响应。原始客户端缓存头不变。发布脚本在替换进程前顺序预热主要入口。

## Verification

本地 typecheck、58 项测试、7 项隔离数据库测试、build:web、test:production 和 ShellCheck 通过。 Docker Nginx 1.30.6 模拟正常、缓存过期、503、502、恢复和绕过路径通过。测试覆盖 HTTP 行为，未做线上视觉或性能验收。

[CI 验证](https://github.com/ljh12138164/github-resource-site/actions/runs/48928093475)通过。GitHub Actions 已通过数据库测试、生产构建与镜像构建。另用本地 694 条软件记录的公开字段，在临时库上验证 694 个详情地址、3 组精选对比的专题入口、正文、canonical、robots 与 Sitemap 一致，普通组合仍为 noindex。远程协助、安卓投屏和键鼠共享均正常返回。

## Risks

首次上线先切换旧进程，再由新包安装配置，后续发布才有切换前预热。冷缓存、不同 Vary 变体和静态资源缺失仍可能报错。6 小时未使用才淘汰，持续故障下高频页面可能长时间保留旧内容。健康监测仍直接访问源站。详见[验收清单](../roadmaps/crawl-resilience.md)。
