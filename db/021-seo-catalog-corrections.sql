-- Correct explicit architecture markers without changing mirror URLs or package IDs.
UPDATE software_packages
SET arch = 'arm32'
WHERE arch IN ('x86', '')
  AND "fileName" ~* '(arm32|arm[-_]32|armeabi|armv[67]|armhf|armel)'
  AND "fileName" !~* '(universal|all-arch|arm64|arm[-_]64|aarch64|armv8|x86[-_]64|x64|amd64|win64)';

UPDATE software_packages
SET arch = 'x86'
WHERE arch IN ('x64', '')
  AND "fileName" ~* '(^|[-_.])i?[3-6]86([-_.]|$)'
  AND "fileName" !~* '(universal|all-arch|arm64|arm[-_]64|aarch64|x86[-_]64|x64|amd64|win64)';

UPDATE collections
SET filter_category = '', filter_tags = '{}',
    featured_slugs = ARRAY['localsend', 'flyingcarpet', 'altersend'],
    subtitle = '按设备与网络选局域网、热点或点对点传输工具',
    description = '需要在 iPhone 和 Windows 等设备间传文件，可先看 LocalSend：双方需在同一可互通网络，不必上传网盘。没有现成的局域网时，可查看 FlyingCarpet 的热点传输方式。AlterSend 提供点对点直连与加密。下载前请核对双方系统及发行页的连接要求。',
    updated_at = now()
WHERE slug = 'airdrop-alternatives';

UPDATE collections
SET filter_category = '', filter_tags = '{}', updated_at = now()
WHERE slug = '1password-alternatives';

UPDATE collections
SET filter_category = '', filter_tags = '{}',
    featured_slugs = ARRAY['siyuan', 'appflowy', 'trilium', 'colanode'],
    subtitle = '按个人知识库与自托管协作两种用途比较',
    description = '个人离线知识库可以先看思源或 Trilium，再核对导出格式和附件迁移。需要多人协作时，可了解 AppFlowy 或 Colanode 的自托管方式，事先验证导入和权限。不同项目的 Notion 数据库、附件与协作功能覆盖不同，建议先用一个小工作区试迁。',
    updated_at = now()
WHERE slug = 'notion-alternatives';
