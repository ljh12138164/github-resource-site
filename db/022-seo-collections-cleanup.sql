-- Curate collection membership using only published slugs and clear noisy tag filters.

UPDATE collections
SET filter_category = '',
    filter_tags = '{}',
    featured_slugs = ARRAY[
      'aingdesk',
      'open-cowork',
      'everywhere',
      'openclaw',
      'lobsterai',
      'minecontext',
      'liveagent',
      'omniroute',
      'meetily',
      'ragflow',
      'unsloth',
      'desktop-cc-gui',
      'note-gen'
    ],
    subtitle = '支持本地大模型、知识库与多模型 API 的开源 AI 桌面工具',
    description = '汇聚本地运行与离线优先的开源 AI 桌面客户端与工作台：涵盖 AingDesk、OpenClaw、Everywhere、RAGFlow 知识库、Meetily 本地会议纪要与 OmniRoute 多模型网关，兼顾数据隐私与多模型切换效率。',
    updated_at = now()
WHERE slug = 'local-ai-desktop';

UPDATE collections
SET filter_category = '',
    filter_tags = '{}',
    featured_slugs = ARRAY[
      'notepad4',
      'winc',
      'marktext',
      'markflowy',
      'markpad',
      'paperling',
      'moji',
      'zettlr',
      'yn',
      'openidea',
      'code-server'
    ],
    subtitle = '秒开大文件、原生轻量与现代 Markdown/代码编辑器精选',
    description = '精选原生轻量文本与代码编辑器，过滤非编辑器噪音工具：包含 Notepad4、Rust 编辑器 Winc、Markdown 桌面编辑器 MarkText / MarkFlowy / Markpad / Zettlr，以及远程浏览器版 VS Code 服务 code-server。',
    updated_at = now()
WHERE slug = 'notepad-plus-alternatives';

UPDATE collections
SET filter_category = '',
    filter_tags = '{}',
    featured_slugs = ARRAY[
      'obs-studio',
      'esearch',
      'recordly',
      'openscreen',
      'obslite',
      'kiri'
    ],
    subtitle = '无水印高清录屏、滚动截屏、离线 OCR 与贴图开源工具',
    description = '收录已稳定收录且面向桌面录屏与截图的专业开源方案：直播录屏核心 OBS Studio、轻量化录屏 Recordly / Openscreen / ObsLite，以及集截屏贴图与离线 OCR 文字识别于一体的 eSearch 与 Kiri。',
    updated_at = now()
WHERE slug = 'snipaste-obs-alternatives';

UPDATE collections
SET filter_category = '',
    filter_tags = '{}',
    featured_slugs = ARRAY[
      'flow-launcher',
      'ueli',
      'cerebro',
      'dawnlauncher',
      'asyar',
      'verve',
      'kensaku',
      'cardinal',
      'digup',
      'omni-search'
    ],
    subtitle = 'Windows / macOS 键盘快捷启动器与本地极速文件搜索',
    description = '专注真正的桌面启动器与本地文档检索工具：Windows 平台优选 Flow Launcher、DawnLauncher 与 Omni Search；macOS 与跨平台可选 Ueli、Cerebro、asyar、Verve、Cardinal 与基于本地索引的 Kensaku。',
    updated_at = now()
WHERE slug = 'spotlight-alfred-alternatives';

UPDATE collections
SET filter_category = '',
    filter_tags = '{}',
    featured_slugs = ARRAY[
      'rustdesk',
      'rustdesk-server',
      'airhand',
      'twindesk',
      'scrcpy',
      'scrcpy-gui',
      'moonlight-qt',
      'oink',
      'iphonemirror'
    ],
    subtitle = '开源远程桌面协助、自建中继与手机高帧率投屏控制',
    description = '覆盖桌面远程协助与移动设备控制：RustDesk 及其自建服务端适合企业与个人远程桌面；AirHand、TwinDesk 与 Oink 主打低延迟键鼠传输；Scrcpy 系列及 Moonlight Qt 专注高帧率手机投屏与游戏串流。',
    updated_at = now()
WHERE slug = 'teamviewer-alternatives';

UPDATE collections
SET filter_category = '',
    filter_tags = '{}',
    featured_slugs = ARRAY[
      'notepad4',
      'winc',
      'alacritty',
      'tabby',
      'electerm',
      'motty',
      'yazi',
      'lazygit',
      'fzf',
      'ripgrep',
      'insomnia',
      'yaak',
      'dbgate',
      'gitea',
      'code-server'
    ],
    subtitle = '终端模拟器、SSH/API 调试、数据库管理与 Git 效率核心套件',
    description = '精选日常高频开发桌面工具箱：Alacritty 与 Tabby 负责现代终端体验，electerm 与 motty 覆盖 SSH/SFTP 连接，Yazi、Lazygit、fzf、ripgrep 提升终端效率，配合 Insomnia、Yaak、DbGate 与 Gitea 完成全链路开发调试。',
    updated_at = now()
WHERE slug = 'developer-workbench';

UPDATE collections
SET filter_category = '',
    filter_tags = '{}',
    featured_slugs = ARRAY[
      'localsend',
      'flow-launcher',
      'notepad4',
      'powertoys',
      'unigetui',
      'clash-verge-rev',
      'ventoy',
      'rustdesk',
      'ecopaste',
      'syncthing',
      'esearch',
      'alacritty'
    ],
    subtitle = '从传文件、启动盘、包管理到剪贴板同步的新机必备开源栈',
    description = '新装电脑一站式开源软件起点：使用 Ventoy 制作启动盘、UniGetUI 批量安装常用软件、LocalSend 跨端互传、PowerToys 与 Flow Launcher 增强系统效率，搭配 EcoPaste 剪贴板、Syncthing 同步与 RustDesk 远程协助。',
    updated_at = now()
WHERE slug = 'fresh-pc-essentials';

UPDATE collections
SET filter_category = '',
    filter_tags = '{}',
    featured_slugs = ARRAY[
      'lx-music-desktop',
      'yesplaymusic',
      'pear-desktop',
      'musicfreedesktop',
      'yt-dlp',
      'ytdownloader',
      'mediago',
      'compresso',
      'frame',
      'navidrome',
      'nora',
      'petrichor'
    ],
    subtitle = '开源音乐播放器、离线流媒体下载、格式转码与个人音乐库',
    description = '聚合并清理杂项干扰后的纯净影音合集：桌面音乐播放推荐 LX Music、YesPlayMusic、MusicFreeDesktop 与 Nora；媒体下载覆盖 yt-dlp、ytDownloader 与 MediaGo；压缩转码与私有音乐服务器可选 CompressO、Frame 与 Navidrome。',
    updated_at = now()
WHERE slug = 'media-players-tools';
