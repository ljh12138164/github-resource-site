-- 清理软件安装包表中的历史版本残留，仅保留每个软件当前最新版本
DELETE FROM software_packages sp
USING software s
WHERE sp."softwareId" = s.id
  AND sp.version <> s.version
  AND EXISTS (
    SELECT 1
    FROM software_packages cur
    WHERE cur."softwareId" = s.id
      AND cur.version = s.version
  );
