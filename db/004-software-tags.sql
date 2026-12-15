CREATE TABLE IF NOT EXISTS tags (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL UNIQUE,
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO tags (name, sort_order) VALUES
  ('文件传输', 10),
  ('快捷启动', 20),
  ('文件搜索', 30),
  ('文本编辑器', 40),
  ('开发工具', 50),
  ('终端命令行', 60),
  ('远程控制', 70),
  ('笔记与知识库', 80),
  ('影音媒体', 90),
  ('截图与录屏', 100),
  ('系统工具', 110),
  ('安全与密码', 120),
  ('网络工具', 130),
  ('AI 工具', 140)
ON CONFLICT (name) DO NOTHING;

ALTER TABLE software
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[];

CREATE INDEX IF NOT EXISTS software_tags_gin_idx ON software USING gin (tags);

UPDATE software
SET tags = ARRAY['文件传输', '网络工具']::text[]
WHERE slug = 'localsend' AND cardinality(tags) = 0;

UPDATE software
SET tags = ARRAY['快捷启动', '文件搜索', '系统工具']::text[]
WHERE slug = 'flow-launcher' AND cardinality(tags) = 0;

UPDATE software
SET tags = ARRAY['文本编辑器', '开发工具']::text[]
WHERE slug = 'notepad4' AND cardinality(tags) = 0;
