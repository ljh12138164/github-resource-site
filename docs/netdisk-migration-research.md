# 网盘迁移、推广分享和百度容量调研

核对日期为 2026 年 11 月 23 日（北京时间）。推广流程以用户提供的两张项目说明为线索，以已获批项目后台的当前规则及实际归因为准。

## 迅雷网盘如何自动上传并生成链接

迅雷公开开发者文档列出了下载 SDK 和微应用。下载 SDK 管理下载任务，微应用目前公开支持 Windows 客户端。这两条公开接入路径均未查到个人网盘文件上传、建目录和创建分享的完整外部 API。迅雷网盘的官方客户端确认提供本地文件上传和分享，并有官方网页版可做登录后的操作验证。[迅雷开发文档](https://open.xunlei.com/doc/) · [下载 SDK 接入流程](https://open.xunlei.com/doc/download/guide/access-flow) · [微应用能力与限制](https://open.xunlei.com/doc/miniapp/capabilities) · [迅雷网盘隐私政策](https://i.xunlei.com/policy/xlwp/privacy.html) · [迅雷网盘网页版](https://pan.xunlei.com/)

可以先用已获批账号在官方网页版试一个允许再分发的小安装包。验证创建项目目录、选择本地文件、等待上传完成、生成并复制快速访问链接四个动作。若网页端只有上传功能，分享改用官方客户端。如果网页端支持完整流程且渠道允许，可以用持久登录的浏览器会话操作这些界面，遇到扫码、验证码或安全确认时交回用户处理。匿名访问只能确认页面存在，已登录操作、会话寿命和定时运行的可靠性还需实测。

初次接入宜把迅雷放在 Mac 上作为独立上传流程，沿用现有安装包选择、SHA-256 校验和线上回传。按软件创建分享目录，只同步 Windows 和 macOS，每个系统及架构选一个推荐包。拿到平台生成的原始链接后，使用独立浏览器会话核验目录内容和提取码，再写入新的迅雷入口。一条链接无效时保留官网和已有网盘入口。

## 两个推广计划如何生成链接

任推邦官网公开列出百度网盘和迅雷网盘推广项目。它对百度网盘公开描述了新用户下载、注册登录和转存的推广模式。任推邦发布的迅雷招募说明也把原生网盘分享当作推广方式。是否已经绑定新号、站点流量是否纳入本项目、普通分享的归因条件及结算结果，需要登录当前获批项目验证。[任推邦官网](https://rtb.bd.cn/) · [任推邦百度网盘推广案例](https://www.bd.cn/zt/tglx) · [任推邦迅雷网盘合作说明](https://www.bd.cn/hzxq/76235.html)

| 项目 | 站点优先使用的链接 | 口令和归因 |
| --- | --- | --- |
| 百度网盘 | 由已经报备的新百度账号为软件目录生成原生分享链接，保留提取码和分享设置。项目截图把链接分享列为推广方式。现有 Worker 已能生成百度分享，百度官方的 MCP 工具也公开提供上传、创建分享和容量查询，生产接入资格以平台审核为准。 | 截图中的链接转口令、自定义 App 口令和小说推广后台属于另外的发布方式。站内优先走链接。以渠道后台核对自然转存或合格转化，本站点击只反映下载入口流量。 |
| 迅雷网盘 | 在报备账号中上传，分享软件目录并启用快速访问，保存 App 或网页实际生成的 `pan.xunlei.com` 链接及提取码。 | 截图将普通链接和推广口令分开。口令提交渠道审核后才可使用。截图写明新用户 24 小时内首次转存的归因条件，当前计划是否仍采用该窗口要以后台规则为准。 |

两边均先用一个新账号生成的分享目录验证用户侧可访问，以及推广后台对实际有效行为的归因。截图中未见需要向普通分享 URL 自行追加推广参数的说明。若获批项目后台另行提供专用链接，保存后台给出的完整链接。[百度网盘官方工具表](https://github.com/baidu-netdisk/mcp#功能介绍)

## 百度临时空间是否能每月自动领取

截图声称三个入口分别领取 500 GB、有效期 30 天。从截图二维码解码得到百度官方活动页，匿名访问返回 HTTP 200，页面标题为「新vip免费领NA」。匿名页面未核实新账号是否符合资格、三个入口是否可叠加、是否能重复领取以及各自的到期日。新账号的实际活动页和会员中心容量明细可以验证这些条件。[截图二维码对应的百度活动页](https://pan.baidu.com/comps/view/MV84NTZfMTAzMF8yODU2X29ubGluZQ) · [百度网盘帮助中心](https://yun.baidu.com/disk/help?tab=pc)

百度公开提供读取容量的能力。官方帮助说明，活动容量到期后，已有文件仍保留。若使用量超过到期后的容量，会暂停上传和转存等写入。我在公开能力和工具目录里未找到领取这类活动空间的接口。可先自动检查可用容量，在接近到期或剩余空间不足时提醒，并以会员中心的实际到期日为准。用户登录后若官方活动页提供可重复领取的按钮，可验证有界面协助的流程。首次验证应记录领取前后的容量及到期时间。[百度网盘容量接口说明](https://yun.baidu.com/union/industrySolutions?type=storage) · [官方工具表](https://github.com/baidu-netdisk/mcp#功能介绍) · [百度网盘帮助中心](https://yun.baidu.com/disk/help?tab=pc)

## 账号迁移时怎样切换线上链接

1. 确认更换的是哪些网盘，以及新账号已在对应推广计划中报备。百度的上传凭据和网页分享会话分开保存，两边都要指向同一新账号。项目已支持 `bypy` 上传和本机网页 Cookie 创建分享。[百度上传代码](../worker/baidu.ts) · [百度分享代码](../server/baidu.ts)
2. 先在新账号试迁一个小项目。平台原生转存可用且目录结构合适时，可以转存后从新账号重新分享。否则从官方发行源重新下载、校验并上传。百度官方 API 的任意旧分享处理能力有授权限制，需要实际测试，不能用它假定所有旧链接均可转存。[百度开放平台分享答疑](https://help.baidu.com/question?class=0&id=1002156&prod_id=257)
3. 逐项目核对新链接、提取码与当前推荐文件清单，同时更新软件总链接和对应包的下载入口。旧链接继续作为迁移期间的回退信息，完成线上回归后再处理旧盘空间。

## Mac 上的验证命令

- `bun scripts/baidu-quota.ts "$HOME/.bypy-openpick-new/cookie.txt"` 查询新账号容量，只输出字节数。
- `bun --env-file=.env scripts/baidu-migrate.ts "$HOME/.bypy-openpick-new" notepad4` 复用已存在的迁移记录或重新下载上传，并用访客会话核对分享链接。加 `--publish` 后才会写入线上。
- `bun --env-file=.env scripts/xunlei-sync.ts notepad4 /path/to/xunlei-session.json` 需要迅雷正常登录会话提供的 `authorization`、`x-device-id`、`x-client-id`、`x-captcha-token`。会话文件放在仓库外。脚本检查云盘中安装包的内容，生成快速访问分享并输出 Worker 回传 JSON。线上发布前另用访客核对分享文件。上传参考 [OpenList](https://github.com/OpenListTeam/OpenList/blob/main/drivers/thunder/driver.go)，分享参数参考 [sharelink](https://github.com/superBiuBiuMan/sharelink/blob/main/src/clouds/xunlei/drawer.tsx)。
- 在已登录的 Chrome 网盘页面，从「网络」面板复制一条 `api-pan.xunlei.com/drive/v1/` 请求为 fetch，再用 `pbpaste | bun scripts/xunlei-import-session.ts` 读取。脚本检查真实登录态后，将四个必要请求头保存在 Mac 本机的 `~/.config/openpick/xunlei-session.json`。普通请求不带 `refresh_token`，该导入方式用于验证当前登录会话。
- 会话文件有 `refresh_token` 时，脚本会在 access token 到期前 60 秒主动刷新，也会在接口明确拒绝 access token 时更新并重试一次。可以设置 `expires_at`（Unix 秒），或使用 JWT 中的到期时间。服务端返回新 refresh token 后会以权限 `0600` 原子更新会话文件。用 `bun scripts/xunlei-sync.ts --check-session /path/to/xunlei-session.json` 检查会话。若迅雷要求重新登录或交互验证，在官方网页完成后更新会话文件。[YunX 网页刷新实现](https://github.com/tidain/YunX-Desktop/blob/main/desktop/src/main/kotlin/com/yunx/app/data/network/XunleiApi.kt)
- 多个进程共用一个会话文件时，由旁边的 SQLite 文件协调刷新。等待中的进程会重读已更新的会话，持锁进程退出或被终止时，系统会释放锁。
- **推荐的 Mac 持久化 Chrome 全自动同步方案**：
  - 首次登录：`pnpm xunlei:browser --login`（打开持久化 Chrome `~/.config/openpick/xunlei-chrome-profile`，手动完成一次扫码登录即可）。
  - 单款或全量自动同步：`pnpm xunlei:browser <slug...|--all> [--publish]`（自动复用 `127.0.0.1:9229` 运行中的持久化 Chrome 或自动拉起，完成下载校验 → 建目录 `oss-index/<slug>/<version>` → 网页上传 → 点分享创建带提取码快速访问链接 → CDP 捕获 `POST /drive/v1/share` → 回传 `/api/worker/ingest` 并核对线上详情）。
  - 一键 PM2 守护启动：`pnpm worker:pm2:start` 会同时拉起 `openpick-worker` 与独立的 `openpick-xunlei`（每 30 分钟自动补齐缺失迅雷链接的软件并上线）。
  - 失败隔离：遇到登录过期、弹出安全验证/验证码或任何上传/分享失败时，绝不尝试绕过验证，立即以退出码 `78` **仅停止 `openpick-xunlei` 进程**（PM2 `stop_exit_codes: [78]`），完全不影响主 Worker 的 123云盘 / 百度网盘 / 版本更新。
