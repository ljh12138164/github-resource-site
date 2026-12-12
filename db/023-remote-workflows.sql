UPDATE collections
SET featured_slugs = ARRAY['rustdesk', 'rustdesk-server'],
    subtitle = '远程协助与自建 RustDesk 服务',
    description = '想远程操作另一台电脑，先在两端查看 RustDesk 客户端的系统支持。需要自己维护连接和中继服务时，再查看 RustDesk Server。服务端不能替代被控设备上的客户端。',
    updated_at = now()
WHERE slug = 'teamviewer-alternatives';

INSERT INTO collections (slug, title, subtitle, description, featured_slugs, sort_order)
VALUES
  ('android-screen-control', 'Android 投屏与电脑控制', '用电脑查看和操作安卓手机',
   '需要把安卓屏幕显示到电脑上，可从 scrcpy 开始。习惯图形界面时可查看 scrcpy-gui 的依赖与兼容版本。连接前先核对桌面系统、手机系统和设备授权要求。',
   ARRAY['scrcpy', 'scrcpy-gui'], 61),
  ('keyboard-mouse-sharing', '跨设备键鼠共享', '用一套键鼠在多台设备间切换',
   '多台电脑放在同一张桌上时，可以先对照 TwinDesk 和 Oink 的系统支持，再按是否需要跨设备剪贴板、触控板和手机协作选择。',
   ARRAY['twindesk', 'oink'], 62)
ON CONFLICT (slug) DO NOTHING;
