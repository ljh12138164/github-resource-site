# HERMES

## 2026-12-14 Worker `/state` 按需查询与缓存减负

- [feat/worker-state-and-cache-opt](https://github.com/ljh12138164/github-resource-site/pulls?q=head%3Afeat%2Fworker-state-and-cache-opt) → main。为 `/api/worker/state` 增加 `scope` 分段查询、条件省略 `metaTargets.readme` 及 15s 写失效短缓存，并将空闲镜像轮询放宽至 120s；Cloudflare 侧已补齐五语种边缘缓存并关闭 Rocket Loader。见[开发记录](docs/development/worker-state-and-cache-opt.md)。

## 2026-12-13 软件详情 Markdown

- [feat/detail-markdown](https://github.com/ljh12138164/github-resource-site/pulls?q=head%3Afeat%2Fdetail-markdown) → main。两种 Markdown 访问方式已完成本地验证，待审阅发布。发布前核对 Cloudflare 绕过规则，发布后复核公网响应，见[开发记录](docs/development/detail-markdown.md)。

## 2026-12-12 页脚备案链接

- [feat/footer-icp](https://github.com/ljh12138164/github-resource-site/pulls?q=head%3Afeat%2Ffooter-icp) → main。移除页脚博客和 Token，改用主站备案链接。待审阅发布，见[开发记录](docs/development/footer-icp.md)。

## 2026-12-12 软架发布包流式解压

- [feat/stream-release-bundle](https://github.com/ljh12138164/github-resource-site/pulls?q=head%3Afeat%2Fstream-release-bundle) → main。本地验证通过，待 CI 和审阅。见[开发记录](docs/development/stream-release-bundle.md)与[下一轮发布验收](docs/roadmaps/stream-release-bundle.md)。

## 2026-12-12 软架专题选型与内存控制

- [PR #22](https://github.com/ljh12138164/github-resource-site/pull/22)，feat/crawl-resilience → main，已合并。按[验收清单](docs/roadmaps/crawl-resilience.md)核对生产发布。见[开发记录](docs/development/crawl-resilience.md)。
