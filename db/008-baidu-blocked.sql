ALTER TABLE software
  ADD COLUMN IF NOT EXISTS "baiduBlocked" boolean NOT NULL DEFAULT false;

-- 清理线上已触发百度网盘资源违规/失效的 clash-verge-rev 链接，并标记跳过百度网盘同步
UPDATE software_packages
  SET "baiduUrl" = '', "updatedAt" = now()
  WHERE "softwareId" IN (SELECT id FROM software WHERE slug = 'clash-verge-rev');

UPDATE software
  SET "baiduUrl" = '', "baiduBlocked" = true, "updatedAt" = now()
  WHERE slug = 'clash-verge-rev';
