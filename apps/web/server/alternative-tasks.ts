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
