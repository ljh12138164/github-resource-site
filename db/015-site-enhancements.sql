-- 1. Release Notes & AI Chinese changelog summary columns on software
ALTER TABLE software
  ADD COLUMN IF NOT EXISTS "releaseNotes" text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "releaseNotesSummary" text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "releaseNotesVersion" text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "releaseNotesUpdatedAt" timestamptz;

-- 2. Daily click aggregation table for 7-day / 30-day trending rankings
CREATE TABLE IF NOT EXISTS software_daily_clicks (
  software_id integer NOT NULL REFERENCES software(id) ON DELETE CASCADE,
  click_date date NOT NULL DEFAULT CURRENT_DATE,
  clicks integer NOT NULL DEFAULT 0,
  PRIMARY KEY (software_id, click_date)
);

CREATE INDEX IF NOT EXISTS software_daily_clicks_date_idx
  ON software_daily_clicks (click_date, software_id);

-- 3. Curated collections & commercial software alternatives
CREATE TABLE IF NOT EXISTS collections (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  subtitle text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'collection' CHECK (kind IN ('alternative', 'collection')),
  replaces_name text NOT NULL DEFAULT '',
  filter_category text NOT NULL DEFAULT '',
  filter_tags text[] NOT NULL DEFAULT '{}'::text[],
  featured_slugs text[] NOT NULL DEFAULT '{}'::text[],
  sort_order integer NOT NULL DEFAULT 100,
  published boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO collections (slug, title, subtitle, description, kind, replaces_name, filter_category, filter_tags, featured_slugs, sort_order, published)
VALUES
  (
    'airdrop-alternatives',
    'AirDrop 跨平台开源平替',
    'Windows / macOS / Linux / 手机局域网高速互传，免登录不限速',
    '苹果 AirDrop 仅限于苹果生态内使用。本专题精选支持跨系统局域网直传的开源文件传输工具，无需上传云端、不限文件大小，在 Windows、macOS、Linux、Android 与 iOS 之间均可一键互传。',
    'alternative',
    'AirDrop',
    '文件传输',
    ARRAY['文件传输']::text[],
    ARRAY['localsend']::text[],
    10,
    true
  ),
  (
    'spotlight-alfred-alternatives',
    'Alfred / Spotlight 开源平替',
    '键盘流快捷启动、本地文件秒搜与插件扩展工具',
    '精选高口碑开源快捷启动器与全局搜索工具，替代商业版 Alfred、Raycast 付费功能或系统自带慢速搜索，支持快捷键呼出应用、计算器、剪贴板与丰富社区插件。',
    'alternative',
    'Alfred / Spotlight',
    '',
    ARRAY['快捷启动', '文件搜索']::text[],
    ARRAY['flow-launcher']::text[],
    20,
    true
  ),
  (
    'notepad-plus-alternatives',
    'Notepad++ / Sublime 开源平替',
    '秒开大文件、原生轻量且界面现代的代码与文本编辑器',
    '收录原生编译、启动极快、无广告捆绑的开源文本与代码编辑器，支持多编码识别、语法高亮、正则替换与代码折叠，适合替代传统商业编辑器处理日常配置与源码阅读。',
    'alternative',
    'Notepad++',
    '',
    ARRAY['文本编辑器']::text[],
    ARRAY['notepad4']::text[],
    30,
    true
  ),
  (
    'notion-alternatives',
    'Notion 离线开源平替',
    '本地优先、数据自主掌控的开源笔记与知识库软件',
    '担心云端笔记厂商涨价、限流或停服？这里整理了支持本地 Markdown / SQLite 存储、双向链接、白板与离线编辑的开源知识库工具，让笔记数据完全掌握在自己手里。',
    'alternative',
    'Notion',
    '',
    ARRAY['笔记与知识库']::text[],
    ARRAY['siyuan', 'logseq', 'appflowy', 'affine', 'joplin']::text[],
    40,
    true
  ),
  (
    'teamviewer-alternatives',
    'TeamViewer / 向日葵开源平替',
    '无商业弹窗、支持自建中继的开源远程桌面控制方案',
    '远离商业远程控制软件的限速、断连与商业用途误判。本合集收录可开箱直连、也支持私有部署中继服务器的开源远程控制与低延迟串流软件。',
    'alternative',
    'TeamViewer',
    '',
    ARRAY['远程控制']::text[],
    ARRAY['rustdesk', 'sunshine', 'moonlight-qt']::text[],
    50,
    true
  ),
  (
    '1password-alternatives',
    '1Password 开源密码管理平替',
    '透明可审计、本地加密库与跨端自动填充的安全工具',
    '密码与双因素密钥属于核心隐私资产。本专题精选开源社区长期审计的本地密码库、加密同步与认证工具，无需年费订阅即可保障多端账号安全。',
    'alternative',
    '1Password',
    '',
    ARRAY['安全与密码']::text[],
    ARRAY['keepassxc', 'clients']::text[],
    60,
    true
  ),
  (
    'snipaste-obs-alternatives',
    '商业录屏与截图工具开源平替',
    '无水印高清录屏、贴图、长截图与标注开源软件',
    '收录社区广泛使用的开源截图、屏幕录制与推流工具，告别商业录屏软件的水印与时长限制，覆盖日常办公标注、教学演示与高清录屏需求。',
    'alternative',
    'Snagit / Bandicam',
    '',
    ARRAY['截图与录屏']::text[],
    ARRAY['obs-studio', 'sharex', 'flameshot']::text[],
    70,
    true
  ),
  (
    'fresh-pc-essentials',
    '新机装机必备开源软件清单',
    '重装系统或换新电脑后第一批值得安装的纯净开源工具',
    '精选日常高频刚需的跨平台与桌面开源工具，覆盖局域网传文件、快捷启动、轻量文本编辑与系统实用增强，全部源自 GitHub 官方发布，纯净无捆绑广告。',
    'collection',
    '',
    '',
    ARRAY['文件传输', '快捷启动', '文件搜索', '文本编辑器', '系统工具']::text[],
    ARRAY['localsend', 'flow-launcher', 'notepad4']::text[],
    110,
    true
  ),
  (
    'developer-workbench',
    '开发者桌面效率工具箱',
    '现代终端、轻量编辑器、接口调试与日常研发辅助神器',
    '面向程序员与运维工程师的开源桌面工具合集，聚焦启动速度、键盘操作效率与跨平台一致性，减少臃肿依赖，提升本地开发体验。',
    'collection',
    '',
    '开发工具',
    ARRAY['开发工具', '终端命令行', '文本编辑器']::text[],
    ARRAY['notepad4']::text[],
    120,
    true
  ),
  (
    'local-ai-desktop',
    '本地 AI 桌面客户端合集',
    '支持本地大模型与多厂商 API 的开源 AI 聊天与知识工具',
    '汇聚高星开源 AI 桌面应用，支持接入 Ollama / LM Studio 等本地推理引擎及自定义 OpenAI 兼容接口，兼顾隐私安全与多模型切换效率。',
    'collection',
    '',
    '',
    ARRAY['AI 工具']::text[],
    ARRAY['cherry-studio', 'jan', 'chatbox', 'anything-llm']::text[],
    130,
    true
  ),
  (
    'media-players-tools',
    '开源影音播放与媒体处理精选',
    '无广告全格式本地播放器、音频与视频转码开源工具',
    '精选口碑极佳的开源音视频播放器与媒体处理软件，支持硬解高码率视频、外挂字幕、格式转换与轻量剪辑，告别商业播放器的弹窗广告。',
    'collection',
    '',
    '',
    ARRAY['影音媒体']::text[],
    ARRAY['mpv', 'iina', 'vlc', 'handbrake']::text[],
    140,
    true
  )
ON CONFLICT (slug) DO NOTHING;

-- 4. Fuzzy search support via pg_trgm (safe fallback if extension is unavailable)
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS software_name_trgm_idx ON software USING gin (name gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS software_summary_trgm_idx ON software USING gin (summary gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS software_slug_trgm_idx ON software USING gin (slug gin_trgm_ops);
EXCEPTION
  WHEN insufficient_privilege OR undefined_file OR feature_not_supported THEN
    NULL;
END
$$;
