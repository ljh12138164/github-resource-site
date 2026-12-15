-- Add Japanese, Korean, Spanish, and German translations for seed apps and curated collections.

UPDATE software
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {"summary": "インターネットや外部サーバーを使わず、同一LAN内の端末間でファイルやテキストを共有できます。", "shortRole": "LANファイル共有"},
  "ko": {"summary": "인터넷이나 외부 서버 없이 로컬 네트워크에서 기기 간 파일과 텍스트를 공유합니다.", "shortRole": "LAN 파일 공유"},
  "es": {"summary": "Comparte archivos y texto entre dispositivos de tu red local sin internet ni servidores externos.", "shortRole": "Transferencia LAN"},
  "de": {"summary": "Dateien und Texte im lokalen Netzwerk direkt zwischen Geräten teilen – ohne Internet oder Cloud-Server.", "shortRole": "LAN-Dateitransfer"}
}'::jsonb
WHERE slug = 'localsend' AND coalesce(translations->'ja'->>'summary', '') = '';

UPDATE software
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {"summary": "キーボード操作でアプリ、ローカルファイル、コミュニティプラグインを素早く検索できるWindows向けランチャー。", "shortRole": "Windowsランチャー"},
  "ko": {"summary": "키보드 단축키로 앱, 로컬 파일, 플러그인을 빠르게 검색하는 Windows용 오픈소스 런처입니다.", "shortRole": "Windows 앱 런처"},
  "es": {"summary": "Lanzador rápido por teclado para buscar aplicaciones, archivos y complementos en Windows.", "shortRole": "Lanzador para Windows"},
  "de": {"summary": "Tastaturgestützter Schnellstarter zum Durchsuchen von Apps, Dateien und Community-Plugins unter Windows.", "shortRole": "Windows App-Launcher"}
}'::jsonb
WHERE slug = 'flow-launcher' AND coalesce(translations->'ja'->>'summary', '') = '';

UPDATE software
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {"summary": "シンタックスハイライトや文字コード変換に対応した軽快なWindows向けテキスト・コードエディタ。", "shortRole": "軽量コードエディタ"},
  "ko": {"summary": "구문 강조와 인코딩 변환을 지원하는 가벼운 네이티브 Windows 텍스트 및 코드 편집기입니다.", "shortRole": "경량 코드 편집기"},
  "es": {"summary": "Editor nativo ligero de texto y código para Windows con resaltado de sintaxis y herramientas de codificación.", "shortRole": "Editor de código ligero"},
  "de": {"summary": "Leichtgewichtiger nativer Windows-Text- und Code-Editor mit Syntaxhervorhebung und Kodierungstools.", "shortRole": "Schlanker Code-Editor"}
}'::jsonb
WHERE slug = 'notepad4' AND coalesce(translations->'ja'->>'summary', '') = '';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "クロスプラットフォーム AirDrop 代替オープンソース",
    "subtitle": "Windows・macOS・Linux・Android・iOS 間でクラウド不要のLAN/P2Pファイル共有",
    "description": "アカウント登録なしで使えるクロスプラットフォームのファイル転送ツールを比較できます。",
    "replacesName": "AirDrop"
  },
  "ko": {
    "title": "크로스 플랫폼 AirDrop 대체 오픈소스",
    "subtitle": "Windows·macOS·Linux·Android·iOS 간 클라우드 없는 LAN/P2P 파일 전송",
    "description": "계정 없이 로컬 네트워크나 핫스팟으로 바로 파일을 주고받는 오픈소스 대안을 모았습니다.",
    "replacesName": "AirDrop"
  },
  "es": {
    "title": "Alternativas Open Source a AirDrop",
    "subtitle": "Comparte archivos por red local y P2P entre Windows, macOS, Linux, Android e iOS",
    "description": "Herramientas multiplataforma para transferir archivos sin cuentas ni nube entre ordenadores y móviles.",
    "replacesName": "AirDrop"
  },
  "de": {
    "title": "Open-Source-Alternativen zu AirDrop",
    "subtitle": "Plattformübergreifender LAN- und P2P-Dateiaustausch zwischen Windows, macOS, Linux, Android & iOS",
    "description": "Vergleiche Open-Source-Tools für schnellen lokalen Dateiversand ohne Cloud-Konto.",
    "replacesName": "AirDrop"
  }
}'::jsonb
WHERE slug = 'airdrop-alternatives';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "Alfred / Spotlight 代替ランチャー",
    "subtitle": "キーボード主導でアプリとローカルファイルを瞬時に検索",
    "description": "有料ランチャーの代わりに使える軽量・拡張性の高いオープンソースランチャー特集です。",
    "replacesName": "Alfred / Spotlight"
  },
  "ko": {
    "title": "Alfred / Spotlight 대체 런처",
    "subtitle": "키보드 중심의 빠른 앱 실행기 및 로컬 파일 검색",
    "description": "유료 런처를 대체할 수 있는 가볍고 확장 가능한 오픈소스 데스크톱 런처 모음입니다.",
    "replacesName": "Alfred / Spotlight"
  },
  "es": {
    "title": "Alternativas Open Source a Alfred y Spotlight",
    "subtitle": "Lanzadores rápidos por teclado y búsqueda instantánea de archivos locales",
    "description": "Sustituye los lanzadores de pago con alternativas abiertas rápidas para Windows, macOS y Linux.",
    "replacesName": "Alfred / Spotlight"
  },
  "de": {
    "title": "Open-Source-Alternativen zu Alfred & Spotlight",
    "subtitle": "Tastatur-Launcher und blitzschnelle lokale Dateisuche für Desktop-Systeme",
    "description": "Ersetze kostenpflichtige Launcher durch erweiterbare Open-Source-Werkzeuge.",
    "replacesName": "Alfred / Spotlight"
  }
}'::jsonb
WHERE slug = 'spotlight-alfred-alternatives';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "Notepad++ 代替軽量テキストエディタ",
    "subtitle": "広告なし・高速起動のネイティブテキスト＆コードエディタ",
    "description": "日常の設定ファイル編集やソース閲覧に適したオープンソースの軽量エディタを集めました。",
    "replacesName": "Notepad++"
  },
  "ko": {
    "title": "Notepad++ 대체 경량 텍스트 편집기",
    "subtitle": "광고 없이 빠르게 실행되는 네이티브 코드·텍스트 에디터",
    "description": "설정 파일 편집과 코드 열람에 적합한 오픈소스 경량 편집기를 비교해 보세요.",
    "replacesName": "Notepad++"
  },
  "es": {
    "title": "Alternativas Open Source a Notepad++",
    "subtitle": "Editores nativos rápidos para texto, código y Markdown",
    "description": "Editores ligeros de código abierto sin anuncios ni suscripciones.",
    "replacesName": "Notepad++"
  },
  "de": {
    "title": "Open-Source-Alternativen zu Notepad++",
    "subtitle": "Schnelle native Text-, Code- und Markdown-Editoren ohne Werbung",
    "description": "Kuratiere schlanke Open-Source-Editoren für Konfigurationsdateien und Quellcode.",
    "replacesName": "Notepad++"
  }
}'::jsonb
WHERE slug = 'notepad-plus-alternatives';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "Notion 代替（ローカル優先・セルフホスト）",
    "subtitle": "オフラインMarkdownノートとチーム向けナレッジベース",
    "description": "データを手元のMarkdown/SQLiteで管理できるローカル優先PKMやセルフホストツールを比較。",
    "replacesName": "Notion"
  },
  "ko": {
    "title": "Notion 대체 (로컬 우선 · 셀프 호스트)",
    "subtitle": "오프라인 Markdown 노트 및 셀프 호스팅 협업 지식 베이스",
    "description": "특정 클라우드에 종속되지 않는 로컬 Markdown·SQLite 기반 지식 관리 도구 모음입니다.",
    "replacesName": "Notion"
  },
  "es": {
    "title": "Alternativas Open Source a Notion (Offline-First)",
    "subtitle": "Bases de conocimiento locales en Markdown y espacios autoalojados",
    "description": "Mantén tus notas portables con herramientas PKM locales o colaborativas autoalojadas.",
    "replacesName": "Notion"
  },
  "de": {
    "title": "Open-Source-Alternativen zu Notion (Offline-First)",
    "subtitle": "Lokale persönliche Wissensbasen und selbstgehostete Team-Workspaces",
    "description": "Behalte volle Datenkontrolle über portable Markdown- oder SQLite-Notizen.",
    "replacesName": "Notion"
  }
}'::jsonb
WHERE slug = 'notion-alternatives';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "TeamViewer 代替リモートデスクトップ",
    "subtitle": "時間制限なし・独自中継サーバー構築対応の遠隔サポート",
    "description": "商用ポップアップなしでデスクトップ間を接続できるオープンソースのリモートデスクトップ特集。",
    "replacesName": "TeamViewer"
  },
  "ko": {
    "title": "TeamViewer 대체 원격 데스크톱",
    "subtitle": "세션 시간 제한 없는 오픈소스 원격 제어 및 자가 릴레이 구축",
    "description": "상업용 팝업 없이 안정적으로 기기를 원격 지원·제어할 수 있는 오픈소스 도구를 비교하세요.",
    "replacesName": "TeamViewer"
  },
  "es": {
    "title": "Alternativas Open Source a TeamViewer",
    "subtitle": "Soporte remoto sin límites de sesión y con servidor de retransmisión propio",
    "description": "Conecta escritorios a distancia con software abierto libre de avisos comerciales.",
    "replacesName": "TeamViewer"
  },
  "de": {
    "title": "Open-Source-Alternativen zu TeamViewer",
    "subtitle": "Fernwartung ohne Zeitlimit mit optional eigenem Relay-Server",
    "description": "Verbinde Desktops sicher und ohne kommerzielle Sitzungsbeschränkungen.",
    "replacesName": "TeamViewer"
  }
}'::jsonb
WHERE slug = 'teamviewer-alternatives';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "1Password 代替パスワード管理",
    "subtitle": "監査可能なローカル暗号化ボールト＆マルチデバイス同期",
    "description": "暗号化データベースを自分で管理できる透明性の高いオープンソースパスワードマネージャー。",
    "replacesName": "1Password"
  },
  "ko": {
    "title": "1Password 대체 비밀번호 관리자",
    "subtitle": "투명한 코드 검증과 로컬 암호화 보관함을 지원하는 보안 도구",
    "description": "로컬 볼트 제어와 기기 간 동기화를 지원하는 신뢰할 수 있는 오픈소스 비밀번호 관리자 모음.",
    "replacesName": "1Password"
  },
  "es": {
    "title": "Alternativas Open Source a 1Password",
    "subtitle": "Bóvedas locales auditables y gestores cifrados multiplataforma",
    "description": "Gestores de contraseñas y autenticadores 2FA transparentes con control total de tus datos.",
    "replacesName": "1Password"
  },
  "de": {
    "title": "Open-Source-Alternativen zu 1Password",
    "subtitle": "Auditierbare lokale Tresore und verschlüsselte Passwort-Manager",
    "description": "Transparente Passwort-Manager und 2FA-Apps mit voller lokaler Datenhoheit.",
    "replacesName": "1Password"
  }
}'::jsonb
WHERE slug = '1password-alternatives';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "画面録画＆スクリーンショット定番ツール",
    "subtitle": "透かしなし高フレームレート録画、ピン留め、オフラインOCR",
    "description": "時間制限やロゴ透かしのないオープンソース録画・注釈ツールを厳選。",
    "replacesName": "Snagit / Bandicam"
  },
  "ko": {
    "title": "화면 녹화 및 스크린샷 필수 도구",
    "subtitle": "워터마크 없는 고화질 녹화, 화면 고정, 오프라인 OCR",
    "description": "시간 제한과 워터마크 없이 활용할 수 있는 오픈소스 화면 녹화·캡처 도구 모음입니다.",
    "replacesName": "Snagit / Bandicam"
  },
  "es": {
    "title": "Grabación de pantalla y capturas Open Source",
    "subtitle": "Grabación HD sin marcas de agua, fijado en pantalla y OCR sin conexión",
    "description": "Grabadores de pantalla, herramientas de streaming y captura ligera sin restricciones.",
    "replacesName": "Snagit / Bandicam"
  },
  "de": {
    "title": "Open-Source-Tools für Bildschirmaufnahme & Screenshots",
    "subtitle": "Wasserzeichenfreie HD-Aufnahmen, Anpinnen, Scroll-Screenshots & Offline-OCR",
    "description": "Leistungsstarke Bildschirmrekorder und kompakte Screenshot-Werkzeuge ohne Wasserzeichen.",
    "replacesName": "Snagit / Bandicam"
  }
}'::jsonb
WHERE slug = 'snipaste-obs-alternatives';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "新PCセットアップ必須オープンソース集",
    "subtitle": "USB起動メディア作成、一括導入、LAN転送、ランチャーとクリップボード管理",
    "description": "新しい端末の初期設定に役立つ信頼できる定番ツールを一式まとめました。"
  },
  "ko": {
    "title": "새 PC 세팅 필수 오픈소스 패키지",
    "subtitle": "부팅 USB 제작, 일괄 설치, LAN 파일 전송, 런처 및 클립보드 필수 앱",
    "description": "새 컴퓨터를 빠르게 셋업할 때 가장 유용한 검증된 오픈소스 도구 묶음입니다."
  },
  "es": {
    "title": "Kit esencial para PC nuevo (Open Source)",
    "subtitle": "USB de arranque, gestores de paquetes, transferencia LAN, lanzador y portapapeles",
    "description": "Una selección limpia para equipar cualquier ordenador nuevo con utilidades abiertas."
  },
  "de": {
    "title": "Open-Source-Grundausstattung für neue PCs",
    "subtitle": "Boot-Sticks, Paketmanager, LAN-Transfer, Schnellstarter und Zwischenablage",
    "description": "Ein sauberes Startpaket wichtiger Open-Source-Werkzeuge für frisch eingerichtete Rechner."
  }
}'::jsonb
WHERE slug = 'fresh-pc-essentials';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "開発者デスクトップワークベンチ",
    "subtitle": "GPUターミナル、SSH/SFTP、APIテスト、DB GUI、Git生産性ツール",
    "description": "ターミナルからデータベース管理まで開発フローを加速するオープンソースツール群。"
  },
  "ko": {
    "title": "개발자 데스크톱 워크벤치",
    "subtitle": "GPU 터미널, SSH/SFTP 클라이언트, API 테스트, DB GUI 및 Git 도구",
    "description": "터미널, 원격 접속, API 호출, DB 탐색을 빠르고 깔끔하게 처리하는 개발자 도구 모음입니다."
  },
  "es": {
    "title": "Entorno de trabajo para desarrolladores",
    "subtitle": "Terminales GPU, clientes SSH/SFTP, pruebas API, bases de datos y flujo Git",
    "description": "Herramientas abiertas orientadas al teclado para terminal, API y bases de datos."
  },
  "de": {
    "title": "Entwickler-Desktop-Workbench",
    "subtitle": "GPU-Terminals, SSH/SFTP-Clients, API-Tests, Datenbank-GUIs und Git-Helfer",
    "description": "Schnelles Open-Source-Toolkit für Terminal-, SSH-, API-, Datenbank- und Git-Workflows."
  }
}'::jsonb
WHERE slug = 'developer-workbench';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "ローカルAIクライアント＆ワークスペース",
    "subtitle": "ローカルLLM対応、RAGナレッジベース、マルチモデルAPIゲートウェイ",
    "description": "プライバシー重視のデスクトップAIクライアントや音声文字起こしツールを厳選。"
  },
  "ko": {
    "title": "로컬 AI 데스크톱 클라이언트 & 워크스페이스",
    "subtitle": "로컬 모델 실행, RAG 지식 베이스, 멀티 프로바이더 API 게이트웨이",
    "description": "프라이버시 중심의 로컬 AI 클라이언트, 회의록 전사 및 RAG 도구를 모았습니다."
  },
  "es": {
    "title": "Clientes IA locales y espacios de trabajo",
    "subtitle": "Apps de escritorio con modelos locales, bases RAG y enrutadores API",
    "description": "Clientes privados de IA, transcriptores locales y sistemas de conocimiento RAG."
  },
  "de": {
    "title": "Lokale KI-Desktop-Clients & Workspaces",
    "subtitle": "Open-Source-KI-Apps mit lokalen Modellen, RAG-Wissensbasen und API-Routing",
    "description": "Datenschutzfreundliche KI-Clients, lokale Transkription und RAG-Systeme."
  }
}'::jsonb
WHERE slug = 'local-ai-desktop';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "オープンソース・メディアプレイヤー集",
    "subtitle": "広告なし音楽プレイヤー、オフライン動画ダウンローダー、セルフホストサーバー",
    "description": "再生・ダウンロード・エンコードを快適にこなすクリーンなオーディオ/ビデオツール。"
  },
  "ko": {
    "title": "오픈소스 미디어 플레이어 & 유틸리티",
    "subtitle": "광고 없는 음악 플레이어, 오프라인 미디어 다운로더 및 셀프 호스팅 서버",
    "description": "재생, 다운로드, 변환 및 개인 스트리밍을 위한 깔끔한 오디오·비디오 도구 모음."
  },
  "es": {
    "title": "Reproductores y utilidades multimedia Open Source",
    "subtitle": "Música sin anuncios, descarga de medios sin conexión y servidores propios",
    "description": "Utilidades limpias de audio y vídeo para reproducción, descarga y streaming propio."
  },
  "de": {
    "title": "Open-Source-Mediaplayer & Werkzeuge",
    "subtitle": "Werbefreie Musikplayer, Offline-Downloader, Konverter & Self-Hosted-Streaming",
    "description": "Saubere Audio- und Videotools zum Abspielen, Herunterladen und Konvertieren."
  }
}'::jsonb
WHERE slug = 'media-players-tools';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "Android 画面ミラーリング＆PC操作",
    "subtitle": "USBまたはWi-Fi経由でPCからAndroid端末を表示・操作",
    "description": "scrcpyをはじめとする低遅延AndroidミラーリングとGUIラッパーを比較。"
  },
  "ko": {
    "title": "Android 화면 미러링 & PC 제어",
    "subtitle": "USB 또는 Wi-Fi로 PC에서 Android 화면을 보고 직접 조작",
    "description": "scrcpy 등 저지연 Android 미러링 도구와 GUI 프론트엔드를 비교해 보세요."
  },
  "es": {
    "title": "Duplicación y control Android desde escritorio",
    "subtitle": "Visualiza y controla dispositivos Android por USB o Wi-Fi con baja latencia",
    "description": "Compara utilidades como scrcpy y sus interfaces gráficas para depuración o control diario."
  },
  "de": {
    "title": "Android-Screen-Mirroring & Desktop-Steuerung",
    "subtitle": "Android-Geräte per USB oder WLAN direkt vom Desktop steuern",
    "description": "Vergleiche latenzarme Spiegelungstools wie scrcpy und GUI-Frontends."
  }
}'::jsonb
WHERE slug = 'android-screen-control';

UPDATE collections
SET translations = coalesce(translations, '{}'::jsonb) || '{
  "ja": {
    "title": "マルチPC キーボード・マウス共有 (Software KVM)",
    "subtitle": "1組のキーボードとマウス・クリップボードを隣接PC間でシームレス共有",
    "description": "複数台のPCを1セットの入力デバイスで操作できるオープンソースKVMツール特集。"
  },
  "ko": {
    "title": "다중 기기 키보드 · 마우스 공유 (소프트웨어 KVM)",
    "subtitle": "하나의 키보드와 마우스, 클립보드로 여러 컴퓨터를 자연스럽게 제어",
    "description": "여러 대의 PC를 하나의 입력 장치로 통합 제어할 수 있는 오픈소스 KVM 도구 모음."
  },
  "es": {
    "title": "Compartición de teclado y ratón (KVM por software)",
    "subtitle": "Controla varios equipos con un solo teclado, ratón y portapapeles",
    "description": "Herramientas KVM de código abierto para alternar sin esfuerzo entre ordenadores cercanos."
  },
  "de": {
    "title": "Tastatur- & Maus-Freigabe zwischen Rechnern (Software-KVM)",
    "subtitle": "Mehrere Computer nahtlos mit einer Tastatur, Maus und Zwischenablage steuern",
    "description": "Open-Source-KVM-Lösungen für flüssiges Arbeiten über benachbarte Rechner hinweg."
  }
}'::jsonb
WHERE slug = 'keyboard-mouse-sharing';
