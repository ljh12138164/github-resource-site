// Curated primary tasks supply candidates only. Publication still requires both reviews.
const groups = [
  ["编辑 Markdown 文档", "arcmd colamd electron-markdownify markamd markdown-viewer markflowy markpad markra marktext mermarkeditor moji panwriter paperling solomd tizumark-markdown-editor yn zettlr"],
  ["从多站点下载视频", "downvid neodlp videdown youtube-dl youtube-dl-gui youwee yt-dlp yt-dlp-gui ytdownloader libreget"],
  ["管理多线程文件下载", "ab-download-manager prism-download-manager swiftdl xdm"],
  ["连接数据库并执行 SQL", "antares bdash data-peek dbdelve dbgate dbx gonavi locus sqlectron tabularis veloxdb"],
  ["连接远程 SSH 主机", "electerm motty netcatty omnyssh rssh shell-rs tabby kerminal"],
  ["运行本地终端", "alacritty ghostty kerminal tabby terminal"],
  ["用 AI 代理编辑代码并执行开发任务", "cline opencode codewhale kilocode codex"],
  ["配置和切换桌面代理节点", "clash-nyanpasu clash-party clash-verge-rev crossbow flclash v2rayn zephyr"],
  ["发送并调试 HTTP API 请求", "apiark chapar cyberapi hoppscotch insomnia postcat yaak"],
  ["录制屏幕视频", "capptivo glide obslite openscreen recordly screenarc"],
  ["浏览与管理本地文件", "arke atlas-filemanager edenexplorer filefluss pulse rustyfiles superfile xplorer yazi"],
  ["编写和组织个人笔记", "localmaterialnotes lumina-note note-gen outl tidgi-desktop trilium"],
  ["本地运行大语言模型", "hob llama-cpp ollama polystrata strata"],
  ["识别图片中文字", "paddleocr tesseract"],
  ["局域网跨设备传文件", "localsend flyingcarpet"],
  ["高分辨率放大图片", "upscayl final2x"],
  ["把安卓屏幕投到电脑", "scrcpy scrcpy-gui"],
  ["上传图片到图床", "picgo piclist"],
  ["分析目录磁盘占用", "dust mangodisk squirreldisk"],
  ["快速搜索并启动桌面应用", "asyar cerebro flow-launcher"],
  ["自托管 Git 仓库", "gitea gogs"],
  ["为 AI 抓取网页内容", "firecrawl crawl4ai trawl"],
  ["生成扩散模型图像", "comfyui stable-diffusion-webui"],
  ["绘制流程图", "drawio-desktop excalidraw"],
  ["订阅并阅读 RSS", "fluent-reader fusion selfoss twine"],
  ["切换 Node.js 版本", "nvm nvm-desktop"],
  ["清理 macOS 缓存", "puremac mole"],
] as const;

const tasks = new Map<string, Set<string>>();
for (const [task, slugs] of groups) {
  for (const slug of slugs.split(" ")) {
    if (!tasks.has(slug)) tasks.set(slug, new Set());
    tasks.get(slug)!.add(task);
  }
}

type Tool = { slug: string; platform?: string | null; supportedOs?: readonly string[] | null };

function platforms(x: Tool) {
  const text = x.supportedOs?.length ? x.supportedOs.join(" ") : x.platform ?? "";
  if (/跨平台|cross-platform|web 应用/i.test(text)) return ["windows", "macos", "linux"];
  return text.toLowerCase().match(/windows|macos|linux|android|ios/g) ?? [];
}

export function sharedTask(a: Tool, b: Tool) {
  if (a.slug === b.slug || !tasks.has(a.slug) || !tasks.has(b.slug)) return;
  // A GUI wrapper cannot replace scripted downloads or a shell file manager.
  if (["youtube-dl", "yt-dlp"].includes(a.slug) && !["youtube-dl", "yt-dlp"].includes(b.slug)) return;
  if (["yazi", "superfile"].includes(a.slug) && !["yazi", "superfile"].includes(b.slug)) return;
  if (a.slug === "mangodisk" && b.slug === "dust") return;
  if (a.slug === "fusion" || a.slug === "outl" || a.slug === "note-gen") return;
  if ([a.slug, b.slug].includes("ghostty") && [a.slug, b.slug].includes("terminal")) return;
  if (a.slug === "clash-party" && b.slug === "v2rayn") return;
  if (a.slug === "tabby" && b.slug === "terminal") return;
  const task = [...tasks.get(a.slug)!].find(t => tasks.get(b.slug)!.has(t));
  if (task && platforms(a).some(os => platforms(b).includes(os))) return task;
  return undefined;
}


// Require a concrete operation in the summary or in the Mac review evidence.
const operations: [string, RegExp][] = [
  ["管理剪贴板历史", /剪贴板管理|剪贴板工具|剪贴板历史/i],
  ["阅读电子书", /电子书阅读|EPUB 阅读|阅读 EPUB|阅读电子书|电子书软件/i],
  ["播放 YouTube Music", /YouTube Music/i],
  ["收发电子邮件", /邮件客户端|电子邮件客户端|邮箱客户端/i],
  ["绘制界面原型", /UI 设计|界面设计|原型设计|设计原型|设计界面原型/i],
  ["构建 AI 工作流", /AI 工作流|Agentic 工作流/i],
  ["转发多模型 API", /大模型.{0,6}网关|LLM.{0,6}网关|AI.{0,6}网关/i],
  ["录音转写会议纪要", /AI 会议|会议记录工具|会议纪要工具|会议笔记工具/i],
  ["编辑代码", /代码编辑器/i],
  ["管理桌面代理节点", /代理客户端|Mihomo 内核|Clash Meta 图形/i],
  ["播放本地音乐", /本地音乐|本地.{0,3}播放音乐|离线音乐播放器|本地优先的开源音乐播放器/i],
  ["快速启动桌面应用", /应用启动器|桌面启动器/i],
  ["编写个人笔记", /本地笔记应用|层级笔记|Markdown 笔记应用|跨平台笔记应用|个人知识管理/i],
  ["编程代理修改代码", /命令行编程代理|开源 AI 编程代理|开源编码智能体|开源 AI 编程助手|终端作为编码|终端.{0,8}代码辅助|作为 AI 编码代理/i],
  ["抓取网页", /网页抓取|网页采集|抓取网页/i],
  ["检索用户名关联账号", /用户名.{0,12}(账号|账户|社交|平台)/i],
  ["监控服务器资源", /服务器监控|主机监控|基础设施监控|监控服务器/i],
  ["生成图片", /文生图|图生图/i],
  ["转换语音为文字", /语音转文字|语音转写|离线语音识别/i],
  ["管理 SSH 连接", /SSH 客户端|SSH 终端|SSH 连接/i],
  ["管理数据库", /数据库客户端|SQL 客户端|数据库管理工具/i],
  ["编辑 Markdown 文档", /Markdown 编辑器/i],
  ["录制屏幕", /屏幕录制工具|录屏工具|录屏应用/i],
  ["下载多站视频", /多站下载|多站点视频下载|桌面视频下载|跨平台视频下载工具|多网站视频下载/i],
  ["识别图片文字", /OCR 引擎|OCR 工具|光学字符识别/i],
  ["调试 HTTP API", /API 客户端|API 调试|API 开发与调试/i],
  ["管理游戏库", /整合 Epic|Epic、GOG/i],
  ["编排多代理开发", /多代理并行|编码代理编排/i],
  ["跨设备传文件", /跨设备传文件|本地文件传输/i],
  ["屏幕亮度调节", /显示器亮度|调节亮度/i],
  ["绘制流程图", /绘制流程图|流程图绘制/i],
  ["知识库问答", /知识库问答|导入文档后进行对话|文档问答|RAG 引擎/i],
];

export function inferTasks(tool: Tool & { summary?: string | null; evidence?: string | null }) {

  const text = (tool.summary ?? "").slice(0, 60) + " " + (tool.evidence ?? "").slice(0, 65);
  if (/专用|固件|音乐库服务器|自托管音乐服务器|AREC 文件|持久 Bot|终端优先 AI|桌面端运维|多人设计画布|多角色剧本|会议笔记应用|兼容运行时|Figma 桌面|Spotify 客户端|桌面宠物|多设备同步剪贴板|自托管本地音乐|本地音乐生成|Markdown 笔记、电子书|Gmail 桌面化|游戏移植|音箱|第三方网易云|代码解释器/.test(text)) return [];
  return operations.filter(([, pattern]) => pattern.test(text)).map(([task]) => task);
}

export function inferredTask(a: Tool & { keys: string[] }, b: Tool & { keys: string[] }) {
  // Preserve specialized workflows that a generic task match loses.
  if (["edgemark", "note-gen", "notesnook", "soranix", "netdata", "tidemail"].includes(a.slug)) return;
  if ((tasks.has(a.slug) && tasks.has(b.slug)) || a.slug === b.slug || !a.keys.length || !b.keys.length) return;
  const task = a.keys.find(k => b.keys.includes(k));
  if (!task || !platforms(a).some(os => platforms(b).includes(os))) return;
  return "auto:" + task;
}
