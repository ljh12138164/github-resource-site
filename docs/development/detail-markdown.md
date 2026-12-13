# 公开详情的 Markdown 表示

## 范围与验收
保留默认 HTML、页面导航、SEO 元数据和原有语言策略。公开详情提供独立 /md/ 地址和原地址 Accept 协商。只在 Markdown 请求处理正文，禁止按 User-Agent 替换原页面。不新增后台作业。测试 HTML → Markdown → HTML、HEAD、权重为零、错误路径、缓存隔离和下架处理。

## 实现

软件详情在原路径前加 /md，末尾加 .md，例如 /md/zh/software/localsend.md。也支持在原网址 GET、HEAD 时显式请求 text/markdown。按路径确定六种语言，与原页面共享已发布记录和本地化逻辑，不为 Markdown 触发语言 Cookie 跳转。HTML 保留原预加载提示并追加 alternate。独立地址 noindex，canonical 指向对应语言的网页。

仅在请求 Markdown 时动态加载服务端模块，输出公开摘要、版本、平台、授权、README、更新说明与详情下载区链接。复用 remark 解析，去除嵌入 HTML，处理 GitHub 相对链接。无需取安装包列表、推荐软件或运行 React SSR。只缓存按语言、仓库和内容摘要区分的正文片段，最多 16 条、每条 128 KiB，发布状态每次重查。两种 Markdown 响应均禁止共享缓存。显式请求 Markdown 时 Nginx 跳过 HTML 缓存读写。无数据库迁移、后台任务或客户端依赖变更。

## 验证

- 60 项单元测试、7 项临时 PostgreSQL 数据库测试、生产构建集成测试、类型检查和 Web 构建通过。涵盖六种语言、上下架、站内 SEO 标记、回退 HTML、异常链接和 HEAD。
- Docker Nginx 1.30.6 模拟上游，配置校验通过。连续请求同一详情得到 HTML MISS → HTML HIT → Markdown BYPASS → HTML HIT。部署后仍需按下文验证实际 CDN。

代码复核完成，无额外开发待办。仅凭爬虫标识不切换格式。缓存规则与公网复核属于部署步骤。

## 边缘缓存
独立地址使用单独路径，原网址协商的 Markdown 设置 no-store，不允许进入 HTML 缓存。Cloudflare 默认可能忽略 Vary。若已有按网址缓存详情的规则，需要在发布前让显式 Markdown 请求绕过边缘缓存查找和写入，保留其他 HTML 策略。Cloudflare Cache Rules 最终生效的 Bypass cache 匹配条件如下。

```
(http.host eq "software.ljhboard.cn" and any(lower(http.request.headers["accept"][*])[*] contains "text/markdown"))
```

检查边缘规则优先级。上线后从公网连续请求同一详情的 HTML、Markdown、HTML，再反序测试，确认协商时 Content-Type 正确且无 HTML 的缓存命中。独立地址验证 noindex 和规范链接。若移除功能，清除 /md/ 缓存后回退版本。
