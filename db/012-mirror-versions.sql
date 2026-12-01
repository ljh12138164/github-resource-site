ALTER TABLE software ADD COLUMN IF NOT EXISTS "mirrorVersions" jsonb NOT NULL DEFAULT '{}';
ALTER TABLE software ADD COLUMN IF NOT EXISTS "baiduRejectedVersion" text;

UPDATE software
SET "mirrorVersions" = jsonb_strip_nulls(jsonb_build_object(
  'baidu', CASE WHEN "baiduUrl" <> '' THEN version END,
  'pan123', CASE WHEN "pan123Url" <> '' THEN version END,
  'xunlei', CASE WHEN "xunleiUrl" <> '' THEN version END
))
WHERE "mirrorVersions" = '{}'::jsonb
  AND ("baiduUrl" <> '' OR "pan123Url" <> '' OR "xunleiUrl" <> '');
