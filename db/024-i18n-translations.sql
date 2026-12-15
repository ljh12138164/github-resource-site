-- Add multi-language translations and optional display_name columns for full-site i18n.

ALTER TABLE software
  ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE collections
  ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Fix well-known generic repository names so titles and cards surface the actual product name.
UPDATE software
SET display_name = 'Station'
WHERE slug = 'desktop-app' AND display_name = '';

-- Backfill English metadata for seed entries on existing databases (fresh DBs receive these from seed.json).
UPDATE software
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  coalesce(translations->'en', '{}'::jsonb) || jsonb_build_object(
    'summary', 'Share files and text across devices on your local network without internet servers.',
    'shortRole', 'LAN File Transfer'
  ),
  true
)
WHERE slug = 'localsend' AND coalesce(translations->'en'->>'summary', '') = '';

UPDATE software
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  coalesce(translations->'en', '{}'::jsonb) || jsonb_build_object(
    'summary', 'Keyboard-driven quick launcher to search apps, files, and community plugins on Windows.',
    'shortRole', 'Windows App Launcher'
  ),
  true
)
WHERE slug = 'flow-launcher' AND coalesce(translations->'en'->>'summary', '') = '';

UPDATE software
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  coalesce(translations->'en', '{}'::jsonb) || jsonb_build_object(
    'summary', 'Lightweight native Windows text and source code editor with syntax highlighting and encoding tools.',
    'shortRole', 'Lightweight Code Editor'
  ),
  true
)
WHERE slug = 'notepad4' AND coalesce(translations->'en'->>'summary', '') = '';

-- Populate English translations for curated collections and alternatives.
UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Open-Source AirDrop Alternatives',
    'subtitle', 'Local LAN, hotspot, and peer-to-peer file sharing across Windows, macOS, Linux, Android, and iOS',
    'description', 'Compare cross-platform open-source file transfer tools that work without cloud accounts: LocalSend for same-LAN transfers, FlyingCarpet for ad-hoc Wi-Fi hotspot sharing, and AlterSend for encrypted peer-to-peer delivery.',
    'replacesName', 'AirDrop'
  ),
  true
)
WHERE slug = 'airdrop-alternatives';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Open-Source Alfred & Spotlight Alternatives',
    'subtitle', 'Keyboard-first app launchers and instant local file search across desktop platforms',
    'description', 'Replace proprietary launcher paywalls with fast open-source desktop launchers and indexed file search tools for Windows, macOS, and Linux.',
    'replacesName', 'Alfred / Spotlight'
  ),
  true
)
WHERE slug = 'spotlight-alfred-alternatives';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Open-Source Notepad++ & Sublime Alternatives',
    'subtitle', 'Fast native text editors and modern Markdown & code workbenches',
    'description', 'Curated lightweight native text editors and modern Markdown workspaces without adware or subscription prompts.',
    'replacesName', 'Notepad++'
  ),
  true
)
WHERE slug = 'notepad-plus-alternatives';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Open-Source Notion Alternatives (Offline-First)',
    'subtitle', 'Compare local-first personal knowledge bases and self-hosted team collaboration tools',
    'description', 'Keep your notes in portable Markdown or SQLite files with offline-first personal PKM tools or self-hosted collaborative workspaces.',
    'replacesName', 'Notion'
  ),
  true
)
WHERE slug = 'notion-alternatives';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Open-Source TeamViewer Alternatives',
    'subtitle', 'Remote desktop support with optional self-hosted relay servers and zero commercial popups',
    'description', 'Connect across desktops or deploy your own private relay server using open-source remote desktop tools without session time limits.',
    'replacesName', 'TeamViewer'
  ),
  true
)
WHERE slug = 'teamviewer-alternatives';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Open-Source 1Password Alternatives',
    'subtitle', 'Auditable local vaults and cross-platform encrypted password managers',
    'description', 'Transparent, community-audited password managers and 2FA authenticators with local database control and cross-device sync options.',
    'replacesName', '1Password'
  ),
  true
)
WHERE slug = '1password-alternatives';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Open-Source Screen Recording & Screenshot Tools',
    'subtitle', 'Watermark-free HD screen recording, pinning, scrolling capture, and offline OCR',
    'description', 'High-frame-rate screen recorders, livestream studios, and lightweight screenshot annotation tools free from watermarks or duration caps.',
    'replacesName', 'Snagit / Bandicam'
  ),
  true
)
WHERE slug = 'snipaste-obs-alternatives';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Fresh PC Essential Open-Source Stack',
    'subtitle', 'Bootable USB, package managers, LAN file transfer, launcher, clipboard, and sync essentials',
    'description', 'A clean starting stack for any new machine: bootable media creation, bulk package installers, local file sharing, quick launchers, and clipboard utilities.'
  ),
  true
)
WHERE slug = 'fresh-pc-essentials';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Developer Desktop Workbench',
    'subtitle', 'GPU terminals, SSH/SFTP clients, API testing, database GUIs, and Git productivity tools',
    'description', 'A fast, keyboard-friendly open-source toolkit covering terminals, SSH connections, API clients, database browsers, and Git workflows.'
  ),
  true
)
WHERE slug = 'developer-workbench';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Local AI Desktop Clients & Workspaces',
    'subtitle', 'Open-source AI desktop apps with local model support, RAG knowledge bases, and API routing',
    'description', 'Privacy-focused AI desktop clients, local meeting transcribers, RAG knowledge systems, and multi-provider gateways.'
  ),
  true
)
WHERE slug = 'local-ai-desktop';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Open-Source Media Players & Tools',
    'subtitle', 'Ad-free music players, offline media downloaders, transcoders, and self-hosted servers',
    'description', 'Clean open-source audio and video utilities for playback, downloading, compression, and self-hosted music streaming.'
  ),
  true
)
WHERE slug = 'media-players-tools';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Android Screen Mirroring & Desktop Control',
    'subtitle', 'View and control Android devices directly from your desktop over USB or Wi-Fi',
    'description', 'Compare low-latency Android screen mirroring tools like scrcpy and GUI wrappers with USB/wireless debugging support.'
  ),
  true
)
WHERE slug = 'android-screen-control';

UPDATE collections
SET translations = jsonb_set(
  coalesce(translations, '{}'::jsonb),
  '{en}',
  jsonb_build_object(
    'title', 'Cross-Device Keyboard & Mouse Sharing',
    'subtitle', 'Control multiple computers seamlessly with one keyboard and mouse (Software KVM)',
    'description', 'Compare open-source software KVM tools for sharing one keyboard, mouse, and clipboard across adjacent computers.'
  ),
  true
)
WHERE slug = 'keyboard-mouse-sharing';
