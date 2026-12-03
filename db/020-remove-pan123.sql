-- Retiring 123云盘 (pan123): clear stored links, mirror metadata, and cleanup queue records.
-- Physical columns are kept intact for zero-downtime rollback safety; application code no longer reads or writes them.
UPDATE software
SET
  "pan123Url" = '',
  "mirrorVersions" = "mirrorVersions" - 'pan123',
  "mirrorFolders" = "mirrorFolders" - 'pan123'
WHERE "pan123Url" <> ''
   OR "mirrorVersions" ? 'pan123'
   OR "mirrorFolders" ? 'pan123';

UPDATE software_packages
SET "pan123Url" = ''
WHERE "pan123Url" <> '';

DELETE FROM mirror_cleanup_jobs WHERE provider = 'pan123';
DELETE FROM mirror_cleanup_checked WHERE provider = 'pan123';
DELETE FROM mirror_cleanup_history WHERE provider = 'pan123';
