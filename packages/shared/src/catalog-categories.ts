import type { SupportedLocale } from "./i18n.ts";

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

export interface CatalogCategoryMeta {
  slug: string;
  labels: Record<SupportedLocale, string>;
  roleLabels: Record<SupportedLocale, string>;
  intros?: Partial<Record<SupportedLocale, string>>;
}

export const CATALOG_CATEGORY_META: Record<CatalogCategory, CatalogCategoryMeta> = {
  开发工具: {
    slug: "dev-tools",
    labels: {
      en: "Developer Tools",
      zh: "开发工具",
      ja: "開発ツール",
      ko: "개발자 도구",
      es: "Herramientas de desarrollo",
      de: "Entwicklertools",
    },
    roleLabels: {
      en: "Developer Tool",
      zh: "开发工具",
      ja: "開発ツール",
      ko: "개발 도구",
      es: "Herramienta de desarrollo",
      de: "Entwicklertool",
    },
  },
  "AI 工具": {
    slug: "ai-tools",
    labels: {
      en: "AI Tools",
      zh: "AI 工具",
      ja: "AI ツール",
      ko: "AI 도구",
      es: "Herramientas de IA",
      de: "KI-Tools",
    },
    roleLabels: {
      en: "AI Assistant & Tool",
      zh: "AI 工具",
      ja: "AI アシスタント",
      ko: "AI 도구",
      es: "Herramienta de IA",
      de: "KI-Assistent",
    },
  },
  系统工具: {
    slug: "system-tools",
    labels: {
      en: "System Utilities",
      zh: "系统工具",
      ja: "システムユーティリティ",
      ko: "시스템 유틸리티",
      es: "Utilidades del sistema",
      de: "Systemwerkzeuge",
    },
    roleLabels: {
      en: "System Utility",
      zh: "系统工具",
      ja: "システムツール",
      ko: "시스템 유틸리티",
      es: "Utilidad del sistema",
      de: "Systemprogramm",
    },
  },
  文件管理: {
    slug: "file-management",
    labels: {
      en: "File Management",
      zh: "文件管理",
      ja: "ファイル管理",
      ko: "파일 관리",
      es: "Gestión de archivos",
      de: "Dateiverwaltung",
    },
    roleLabels: {
      en: "File Manager",
      zh: "文件管理工具",
      ja: "ファイル管理ツール",
      ko: "파일 관리자",
      es: "Gestor de archivos",
      de: "Dateimanager",
    },
    intros: {
      zh: "选型关注索引速度、全文检索能力与系统资源占用，优先选择持续维护的轻量桌面客户端。",
      en: "Compare indexing speed, search filters, batch operations, and disk footprint across actively maintained file utilities.",
      ja: "インデックス速度、全文検索性能、リソース消費量を基準に、継続保守されている軽量クライアントを比較できます。",
      ko: "인덱싱 속도, 검색 필터, 일괄 처리 및 메모리 점유율을 기준으로 꾸준히 유지보수되는 파일 유틸리티를 비교하세요.",
      es: "Compara velocidad de indexación, búsqueda avanzada y consumo de memoria en utilidades de archivos activamente mantenidas.",
      de: "Vergleichen Sie Indexierungsgeschwindigkeit, Suchfilter und Ressourcenbedarf aktiv gepflegter Datei-Werkzeuge.",
    },
  },
  文件传输: {
    slug: "file-transfer",
    labels: {
      en: "File Transfer",
      zh: "文件传输",
      ja: "ファイル転送",
      ko: "파일 전송",
      es: "Transferencia de archivos",
      de: "Dateiübertragung",
    },
    roleLabels: {
      en: "File Transfer Tool",
      zh: "文件传输工具",
      ja: "ファイル転送ツール",
      ko: "파일 전송 도구",
      es: "Herramienta de transferencia",
      de: "Dateiübertragungstool",
    },
    intros: {
      zh: "选型关注局域网直传、跨端互通与大文件断点续传，优先对比支持免登录配对与开源协议透明的工具。",
      en: "Look for local-network discovery, cross-platform support, encryption, and zero-account transfer between desktop and mobile.",
      ja: "ローカルネットワーク直接転送、クロスプラットフォーム対応、暗号化、アカウント不要のデバイス間共有を比較できます。",
      ko: "로컬 네트워크 직접 전송, 크로스 플랫폼 호환, 암호화 및 계정 없는 기기 간 파일 공유 도구를 확인하세요.",
      es: "Prioriza descubrimiento en red local, cifrado, compatibilidad multiplataforma y envío directo sin cuentas en la nube.",
      de: "Achten Sie auf LAN-Erkennung, plattformübergreifende Kompatibilität, Verschlüsselung und Direktaustausch ohne Cloud-Konto.",
    },
  },
  下载管理: {
    slug: "download-managers",
    labels: {
      en: "Download Managers",
      zh: "下载管理",
      ja: "ダウンロード管理",
      ko: "다운로드 관리자",
      es: "Gestores de descargas",
      de: "Download-Manager",
    },
    roleLabels: {
      en: "Download Manager",
      zh: "下载管理器",
      ja: "ダウンローダー",
      ko: "다운로드 도구",
      es: "Gestor de descargas",
      de: "Download-Manager",
    },
  },
  笔记与知识库: {
    slug: "notes-knowledge",
    labels: {
      en: "Notes & Knowledge",
      zh: "笔记与知识库",
      ja: "ノート・ナレッジベース",
      ko: "노트 및 지식 관리",
      es: "Notas y conocimiento",
      de: "Notizen & Wissensbasis",
    },
    roleLabels: {
      en: "Notes & Knowledge App",
      zh: "笔记与知识库",
      ja: "ノート・ナレッジアプリ",
      ko: "노트 앱",
      es: "App de notas",
      de: "Notiz- & Wissens-App",
    },
    intros: {
      zh: "选型关注本地 Markdown 存储、双向链接与离线可用性，避免被单一云服务格式锁定。",
      en: "Prioritize local-first Markdown or SQLite storage, bi-directional linking, and portable export formats.",
      ja: "ローカル優先の Markdown/SQLite 保存、双方向リンク、オフライン利用とベンダーロックイン回避を重視して選べます。",
      ko: "로컬 우선 Markdown·SQLite 저장, 양방향 링크, 오프라인 지원과 자유로운 내보내기 포맷을 비교하세요.",
      es: "Prioriza almacenamiento local en Markdown o SQLite, enlaces bidireccionales y formatos abiertos sin bloqueo de proveedor.",
      de: "Setzen Sie auf lokale Markdown-/SQLite-Speicherung, bidirektionale Verlinkung und offene Exportformate ohne Vendor-Lock-in.",
    },
  },
  办公效率: {
    slug: "productivity",
    labels: {
      en: "Productivity",
      zh: "办公效率",
      ja: "仕事効率化",
      ko: "생산성",
      es: "Productividad",
      de: "Produktivität",
    },
    roleLabels: {
      en: "Productivity App",
      zh: "办公效率工具",
      ja: "効率化アプリ",
      ko: "생산성 앱",
      es: "App de productividad",
      de: "Produktivitäts-App",
    },
  },
  设计工具: {
    slug: "design-tools",
    labels: {
      en: "Design Tools",
      zh: "设计工具",
      ja: "デザインツール",
      ko: "디자인 도구",
      es: "Herramientas de diseño",
      de: "Design-Tools",
    },
    roleLabels: {
      en: "Design Tool",
      zh: "设计工具",
      ja: "デザインツール",
      ko: "디자인 도구",
      es: "Herramienta de diseño",
      de: "Design-Werkzeug",
    },
  },
  图片工具: {
    slug: "image-tools",
    labels: {
      en: "Image Tools",
      zh: "图片工具",
      ja: "画像ツール",
      ko: "이미지 도구",
      es: "Herramientas de imagen",
      de: "Bildwerkzeuge",
    },
    roleLabels: {
      en: "Image Utility",
      zh: "图像处理工具",
      ja: "画像処理ツール",
      ko: "이미지 유틸리티",
      es: "Utilidad de imagen",
      de: "Bildbearbeitungstool",
    },
  },
  视频工具: {
    slug: "video-tools",
    labels: {
      en: "Video Tools",
      zh: "视频工具",
      ja: "動画・録画ツール",
      ko: "비디오 도구",
      es: "Herramientas de vídeo",
      de: "Videotools",
    },
    roleLabels: {
      en: "Video & Capture Tool",
      zh: "视频与录屏工具",
      ja: "動画・画面録画ツール",
      ko: "비디오·캡처 도구",
      es: "Herramienta de vídeo",
      de: "Video- & Aufnahmetool",
    },
  },
  音频工具: {
    slug: "audio-tools",
    labels: {
      en: "Audio Tools",
      zh: "音频工具",
      ja: "オーディオツール",
      ko: "오디오 도구",
      es: "Herramientas de audio",
      de: "Audiotools",
    },
    roleLabels: {
      en: "Audio Utility",
      zh: "音频处理工具",
      ja: "音声処理ツール",
      ko: "오디오 유틸리티",
      es: "Utilidad de audio",
      de: "Audiowerkzeug",
    },
  },
  影音媒体: {
    slug: "media-players",
    labels: {
      en: "Media Players",
      zh: "影音媒体",
      ja: "メディアプレイヤー",
      ko: "미디어 플레이어",
      es: "Reproductores multimedia",
      de: "Medienplayer",
    },
    roleLabels: {
      en: "Media Player",
      zh: "影音播放工具",
      ja: "メディアプレイヤー",
      ko: "미디어 플레이어",
      es: "Reproductor multimedia",
      de: "Medienplayer",
    },
  },
  游戏工具: {
    slug: "gaming-tools",
    labels: {
      en: "Gaming Tools",
      zh: "游戏工具",
      ja: "ゲームツール",
      ko: "게이밍 도구",
      es: "Herramientas de juegos",
      de: "Gaming-Tools",
    },
    roleLabels: {
      en: "Gaming Utility",
      zh: "游戏辅助工具",
      ja: "ゲームユーティリティ",
      ko: "게임 유틸리티",
      es: "Utilidad de juegos",
      de: "Gaming-Hilfsprogramm",
    },
  },
  网络工具: {
    slug: "network-tools",
    labels: {
      en: "Network Tools",
      zh: "网络工具",
      ja: "ネットワークツール",
      ko: "네트워크 도구",
      es: "Herramientas de red",
      de: "Netzwerktools",
    },
    roleLabels: {
      en: "Network Tool",
      zh: "网络工具",
      ja: "ネットワークツール",
      ko: "네트워크 도구",
      es: "Herramienta de red",
      de: "Netzwerkwerkzeug",
    },
  },
  安全工具: {
    slug: "security-tools",
    labels: {
      en: "Security & Privacy",
      zh: "安全工具",
      ja: "セキュリティ・プライバシー",
      ko: "보안 및 개인정보",
      es: "Seguridad y privacidad",
      de: "Sicherheit & Datenschutz",
    },
    roleLabels: {
      en: "Security Tool",
      zh: "安全隐私工具",
      ja: "セキュリティツール",
      ko: "보안 도구",
      es: "Herramienta de seguridad",
      de: "Sicherheitstool",
    },
  },
  浏览器与扩展: {
    slug: "browsers-extensions",
    labels: {
      en: "Browsers & Extensions",
      zh: "浏览器与扩展",
      ja: "ブラウザ・拡張機能",
      ko: "브라우저 및 확장",
      es: "Navegadores y extensiones",
      de: "Browser & Erweiterungen",
    },
    roleLabels: {
      en: "Browser Tool",
      zh: "浏览器与扩展",
      ja: "ブラウザ関連ツール",
      ko: "브라우저 도구",
      es: "Herramienta de navegador",
      de: "Browser-Erweiterung",
    },
  },
  即时通讯: {
    slug: "communication",
    labels: {
      en: "Communication",
      zh: "即时通讯",
      ja: "コミュニケーション",
      ko: "커뮤니케이션",
      es: "Comunicación",
      de: "Kommunikation",
    },
    roleLabels: {
      en: "Messaging Client",
      zh: "通讯与邮件客户端",
      ja: "メッセージングツール",
      ko: "메시징 클라이언트",
      es: "Cliente de mensajería",
      de: "Messaging-Client",
    },
  },
  远程控制: {
    slug: "remote-desktop",
    labels: {
      en: "Remote Desktop",
      zh: "远程控制",
      ja: "リモートデスクトップ",
      ko: "원격 데스크톱",
      es: "Escritorio remoto",
      de: "Fernwartung & Remote",
    },
    roleLabels: {
      en: "Remote Desktop Tool",
      zh: "远程控制工具",
      ja: "リモート制御ツール",
      ko: "원격 제어 도구",
      es: "Escritorio remoto",
      de: "Fernwartungstool",
    },
  },
  数据库与分析: {
    slug: "database-analytics",
    labels: {
      en: "Database & Analytics",
      zh: "数据库与分析",
      ja: "データベース・分析",
      ko: "데이터베이스 및 분석",
      es: "Bases de datos y analítica",
      de: "Datenbanken & Analyse",
    },
    roleLabels: {
      en: "Database Client",
      zh: "数据库与分析工具",
      ja: "データベースツール",
      ko: "데이터베이스 도구",
      es: "Cliente de base de datos",
      de: "Datenbank-Client",
    },
  },
  后端与运维: {
    slug: "devops-backend",
    labels: {
      en: "DevOps & Backend",
      zh: "后端与运维",
      ja: "バックエンド・運用",
      ko: "백엔드 및 DevOps",
      es: "Backend y DevOps",
      de: "DevOps & Backend",
    },
    roleLabels: {
      en: "DevOps & Self-Hosted",
      zh: "后端与运维工具",
      ja: "サーバー・運用ツール",
      ko: "DevOps 도구",
      es: "Herramienta DevOps",
      de: "DevOps- & Servertool",
    },
  },
  阅读与资讯: {
    slug: "reading-feeds",
    labels: {
      en: "Reading & Feeds",
      zh: "阅读与资讯",
      ja: "リーダー・RSS",
      ko: "리더 및 뉴스 피드",
      es: "Lectura y feeds",
      de: "Lesen & Feeds",
    },
    roleLabels: {
      en: "Reader & Feed App",
      zh: "阅读与资讯工具",
      ja: "リーダーアプリ",
      ko: "리더 앱",
      es: "Lector de feeds",
      de: "Reader-App",
    },
  },
  教育与科学: {
    slug: "science-education",
    labels: {
      en: "Science & Education",
      zh: "教育与科学",
      ja: "科学・教育",
      ko: "교육 및 과학",
      es: "Ciencia y educación",
      de: "Wissenschaft & Bildung",
    },
    roleLabels: {
      en: "Science & Education App",
      zh: "教育与科学工具",
      ja: "科学・教育ソフト",
      ko: "교육·과학 앱",
      es: "Software científico",
      de: "Bildungs- & Wissenschafts-App",
    },
  },
};

const categoryBySlug = new Map<string, CatalogCategory>(
  (Object.entries(CATALOG_CATEGORY_META) as [CatalogCategory, CatalogCategoryMeta][]).map(([name, meta]) => [
    meta.slug,
    name,
  ]),
);

const DEFAULT_ROLE_BY_LOCALE: Record<SupportedLocale, string> = {
  en: "Open-Source App",
  zh: "开源软件",
  ja: "オープンソースソフト",
  ko: "오픈소스 앱",
  es: "App de código abierto",
  de: "Open-Source-App",
};

export function findCatalogCategory(name: string): CatalogCategory | undefined {
  return categoryByName.get(name.trim());
}

export function resolveCatalogCategory(name: string, tags: readonly string[]): CatalogCategory {
  return findCatalogCategory(name) ?? tags.map(findCatalogCategory).find(Boolean) ?? "系统工具";
}

export function getCategorySlug(name: string): string | undefined {
  const canonical = findCatalogCategory(name) ?? (name.trim() as CatalogCategory);
  return (CATALOG_CATEGORY_META as Record<string, CatalogCategoryMeta | undefined>)[canonical]?.slug;
}

export function findCategoryBySlug(slug: string): CatalogCategory | undefined {
  return categoryBySlug.get(slug.trim().toLowerCase());
}

export function getCategoryLabel(name: string, locale: SupportedLocale): string {
  const canonical = findCatalogCategory(name) ?? (name.trim() as CatalogCategory);
  const meta = (CATALOG_CATEGORY_META as Record<string, CatalogCategoryMeta | undefined>)[canonical];
  return meta ? meta.labels[locale] : name;
}

export function getCategoryRoleLabel(name: string, locale: SupportedLocale): string {
  const canonical = findCatalogCategory(name) ?? (name.trim() as CatalogCategory);
  const meta = (CATALOG_CATEGORY_META as Record<string, CatalogCategoryMeta | undefined>)[canonical];
  return meta ? meta.roleLabels[locale] : DEFAULT_ROLE_BY_LOCALE[locale] ?? name;
}

export function getCategoryIntro(name: string, locale: SupportedLocale): string | undefined {
  const canonical = findCatalogCategory(name) ?? (name.trim() as CatalogCategory);
  const meta = (CATALOG_CATEGORY_META as Record<string, CatalogCategoryMeta | undefined>)[canonical];
  return meta?.intros?.[locale] ?? (locale === "zh" ? meta?.intros?.zh : meta?.intros?.en);
}

/** 按任意语种分类名称（含历史别名）匹配规范中文一级分类 */
export function findCatalogCategoriesByQuery(query: string): CatalogCategory[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const matched = new Set<CatalogCategory>();
  for (const [category, aliases] of groups) {
    const meta = CATALOG_CATEGORY_META[category];
    if (
      Object.values(meta.labels).some((label) => label.toLowerCase().includes(q)) ||
      aliases.some((alias) => alias.toLowerCase().includes(q))
    ) {
      matched.add(category);
    }
  }
  return Array.from(matched);
}
