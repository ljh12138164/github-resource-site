// 一级分类只描述软件的主要用途。旧名称用于数据归并和目录链接 301 重定向。
export const catalogCategoryGroups = {
  开发工具: ["API 管理", "CI/CD", "命令行工具", "终端管理", "终端命令行", "版本管理", "代码管理", "测试工具", "调试工具"],
  "AI 工具": ["AI", "AI 智能体", "AI 编程工具", "个人智能体"],
  系统工具: ["桌面工具", "桌面工具箱", "桌面环境", "快捷启动", "应用启动器", "插件管理", "工具箱"],
  文件管理: ["文件管理器", "文件搜索", "文件转换", "备份工具", "网盘客户端", "网盘管理"],
  文件传输: ["文件同步"],
  下载管理: [],
  笔记与知识库: ["知识管理", "Markdown 工具", "思维导图"],
  办公效率: ["办公自动化", "任务管理", "效率工具", "剪贴板管理", "翻译工具", "个人理财", "文本编辑器", "PDF 工具", "文档生成", "小说创作", "自动化"],
  设计工具: ["三维建模", "可视化编辑器", "动画软件"],
  图片工具: ["图像查看", "图像压缩"],
  视频工具: ["视频编辑", "截图工具", "录屏工具", "截图与录屏", "媒体转换", "FFmpeg 工具"],
  音频工具: ["音频处理", "语音输入"],
  影音媒体: ["音乐播放", "音乐播放器"],
  游戏工具: ["游戏引擎", "游戏模组", "游戏移植", "模拟器", "三维引擎"],
  网络工具: ["VPN", "代理管理", "反向代理", "内网穿透"],
  安全工具: ["安全审计", "密码管理", "隐私保护", "安全与密码"],
  浏览器与扩展: ["浏览器", "浏览器管理", "浏览器扩展"],
  即时通讯: ["通讯工具", "邮件客户端"],
  远程控制: ["远程桌面"],
  数据库与分析: ["数据库管理", "数据分析", "数据采集"],
  后端与运维: ["后端服务", "容器管理", "运维工具", "GPU 加速", "个人云"],
  阅读与资讯: ["漫画阅读", "资讯聚合", "内容管理"],
  教育与科学: ["教育平台", "科学计算", "GIS平台"],
} as const;

export type CatalogCategory = keyof typeof catalogCategoryGroups;
const groups = Object.entries(catalogCategoryGroups) as [CatalogCategory, readonly string[]][];
export const catalogCategories = groups.map(([category]) => category);
export const legacyTagCategories = new Set(["开源软件", "桌面应用", "桌面客户端", "第三方应用"]);
const categoryByName = new Map(
  groups.flatMap(([category, aliases]) => [category, ...aliases].map((name) => [name, category] as const)),
);

export function findCatalogCategory(name: string): CatalogCategory | undefined {
  return categoryByName.get(name.trim());
}

export function resolveCatalogCategory(name: string, tags: readonly string[]): CatalogCategory {
  return findCatalogCategory(name) ?? tags.map(findCatalogCategory).find(Boolean) ?? "系统工具";
}
