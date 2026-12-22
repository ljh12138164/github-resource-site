import type { SupportedLocale } from "@openpick/shared/i18n";
import type { CollectionDetail } from "@openpick/shared/software";

interface GuideChoice {
  slug: string;
  audience: string;
  advice: string;
}

interface CollectionGuide {
  title: string;
  heading: string;
  intro: string;
  choices: readonly GuideChoice[];
}

// Editorial answers for real tasks, not a generated list of keyword variants.
// Only render recommendations whose published software is present in the collection.
const chineseGuides: Readonly<Partial<Record<string, CollectionGuide>>> = {
  "airdrop-alternatives": {
    title: "iPhone 和 Windows 互传文件：AirDrop 开源替代",
    heading: "iPhone 和 Windows 怎么互传文件？",
    intro: "找 AirDrop 的开源替代时，先看两台设备能不能连到同一局域网。不想把照片和文件上传网盘，有两种本地传输方式可选。",
    choices: [
      {
        slug: "localsend",
        audience: "iPhone 和 Windows 已连到同一个 Wi-Fi",
        advice: "两端都打开 LocalSend，从发送端选择照片或文件和接收设备。搜不到对方时，先确认没有连到隔离访客网络，再检查 iPhone 的本地网络权限和 Windows 的防火墙设置。",
      },
      {
        slug: "flyingcarpet",
        audience: "两端设备支持热点直连，但附近没有路由器",
        advice: "可以查看 FlyingCarpet 的设备热点模式，不需要上传云端。先在官方发行说明里确认双方系统及哪一端能创建热点；不要假定 iPhone 能自动创建热点。",
      },
    ],
  },
  "snipaste-obs-alternatives": {
    title: "免费开源录屏与截图软件怎么选",
    heading: "免费开源录屏与截图软件怎么选？",
    intro: "在 Windows、Mac 或 Linux 上做屏幕录制，先分清是要录教程、直播，还是只需长截图和提取图片上的文字。",
    choices: [
      {
        slug: "obs-studio",
        audience: "无水印录屏、直播或多场景切换",
        advice: "OBS Studio 可按场景组合屏幕、窗口、摄像头与音频。只录操作教程时，先设置一个捕获源和一个音频输入，录几秒确认画面和声音正常。",
      },
      {
        slug: "esearch",
        audience: "滚动截图、贴图或离线 OCR",
        advice: "不需要生成视频时，可用 eSearch 把长页面截成一张图，或直接从截图提取文字。离线 OCR 是文字识别，不等同于联网翻译。",
      },
      {
        slug: "recordly",
        audience: "录完要剪成短产品演示",
        advice: "Recordly 把屏幕录制和时间线剪辑放在一起，可按需要裁剪、加缩放效果或美化光标。安装前先看当前版本支持的系统。",
      },
    ],
  },
  "android-screen-control": {
    title: "安卓手机投屏到电脑并用键鼠控制",
    heading: "安卓手机怎么投屏到电脑并用键鼠控制？",
    intro: "这里对比的是 Android 手机投屏到 Windows、Mac 或 Linux 后的操作方式，不是投屏到电视，也不面向 iPhone。",
    choices: [
      {
        slug: "scrcpy",
        audience: "通过 USB 在电脑上操作手机",
        advice: "先用支持数据传输的 USB 线连接手机，在 Android 上开启开发者选项中的 USB 调试，并在手机端允许当前电脑。然后运行 scrcpy，用电脑显示和操作手机画面。",
      },
      {
        slug: "scrcpy-gui",
        audience: "不想用命令行配置 scrcpy",
        advice: "scrcpy-gui 是图形界面前端，不是另一套投屏协议。先确认对应系统的发行包和 scrcpy 依赖；图形界面并不会绕过手机端的连接授权。",
      },
    ],
  },
};

const localizedGuides: Readonly<Partial<Record<SupportedLocale, Readonly<Partial<Record<string, CollectionGuide>>>>>> = {
  zh: chineseGuides,
  en: {
    "airdrop-alternatives": {
      title: "Transfer Files Between iPhone and Windows: Open-Source AirDrop Alternatives",
      heading: "How to transfer files between iPhone and Windows?",
      intro: "When looking for open-source AirDrop alternatives, first check whether both devices can join the same local network.",
      choices: [
        { slug: "localsend", audience: "Both devices share the same Wi-Fi network", advice: "Open LocalSend on both devices and pick the recipient. If discovery fails, check guest Wi-Fi isolation, iOS local network permission, and Windows Firewall." },
        { slug: "flyingcarpet", audience: "No router available; direct hotspot transfer", advice: "Check FlyingCarpet's ad-hoc hotspot mode. Verify which OS can host the hotspot in upstream release notes before assuming iPhone hotspot creation." },
      ],
    },
    "snipaste-obs-alternatives": {
      title: "How to Choose Free Open-Source Screen Recorders and Screenshot Tools",
      heading: "Which open-source screenshot or recording tool fits your task?",
      intro: "Separate tutorials/livestreams from scrolling screenshots and offline OCR before picking an app.",
      choices: [
        { slug: "obs-studio", audience: "Watermark-free recording, streaming, or multi-scene setups", advice: "Configure one capture source and one audio input first, then run a short test clip to verify image and sound." },
        { slug: "esearch", audience: "Scrolling capture, pinned images, or offline OCR", advice: "Use eSearch when you need images and text recognition without recording video. Offline OCR extracts text locally and is separate from online translation." },
        { slug: "recordly", audience: "Recording short product walkthroughs with light editing", advice: "Recordly combines screen capture and timeline trimming. Confirm OS compatibility in the current release before installing." },
      ],
    },
    "android-screen-control": {
      title: "Mirror and Control an Android Phone From Your Computer",
      heading: "How to control Android from Windows, Mac, or Linux?",
      intro: "These tools mirror Android phones to desktop computers for mouse and keyboard control (not TV casting or iPhone).",
      choices: [
        { slug: "scrcpy", audience: "USB connection with low-latency desktop control", advice: "Connect with a data USB cable, enable USB debugging on Android, authorize the computer, then launch scrcpy." },
        { slug: "scrcpy-gui", audience: "Prefer a graphical launcher over CLI flags", advice: "scrcpy-gui is a GUI frontend for scrcpy, not a separate protocol. Verify the OS build and scrcpy dependency; authorization on the phone is still required." },
      ],
    },
  },
  ja: {
    "airdrop-alternatives": {
      title: "iPhone と Windows のファイル転送：AirDrop オープンソース代替",
      heading: "iPhone と Windows でファイルを転送する方法",
      intro: "まず両方の端末が同じローカルネットワークに接続できるか確認してください。",
      choices: [
        { slug: "localsend", audience: "同一 Wi-Fi 環境での転送", advice: "両端末で LocalSend を開いて送信します。見つからない場合はゲスト Wi-Fi の隔離やファイアウォール設定を確認してください。" },
        { slug: "flyingcarpet", audience: "ルーターがない環境での直接転送", advice: "FlyingCarpet のホットスポット接続を確認してください。どちらの OS がホストできるかは公式リリースノートで確認が必要です。" },
      ],
    },
    "snipaste-obs-alternatives": {
      title: "無料オープンソースの録画・スクリーンショットソフトの選び方",
      heading: "録画とスクリーンショット用途の選び方",
      intro: "動画録画・配信と、スクロール撮影・オフライン OCR を分けて選びます。",
      choices: [
        { slug: "obs-studio", audience: "透かしなし録画・配信・複数シーン", advice: "まずキャプチャソースと音声入力を1つずつ設定し、短くテスト録画して確認してください。" },
        { slug: "esearch", audience: "スクロール撮影・ピン留め・オフライン OCR", advice: "動画不要なら eSearch が適しています。オフライン OCR は文字認識でありオンライン翻訳とは異なります。" },
        { slug: "recordly", audience: "短い操作デモ動画の録画と編集", advice: "Recordly は録画と簡易タイムライン編集に対応します。導入前に対応 OS を確認してください。" },
      ],
    },
    "android-screen-control": {
      title: "Android スマホを PC にミラーリングして操作する",
      heading: "Android を PC から操作する方法",
      intro: "Android 端末をデスクトップで操作するツールです（テレビ出力や iPhone 向けではありません）。",
      choices: [
        { slug: "scrcpy", audience: "USB 接続での低遅延操作", advice: "データ転送対応 USB ケーブルで接続し、USB デバッグと PC 認証を許可して起動します。" },
        { slug: "scrcpy-gui", audience: "CLI ではなく GUI で操作したい場合", advice: "scrcpy-gui は scrcpy のフロントエンドです。対応ビルドと scrcpy 依存を確認してください。" },
      ],
    },
  },
  ko: {
    "airdrop-alternatives": {
      title: "iPhone과 Windows 파일 전송: 오픈소스 AirDrop 대안",
      heading: "iPhone과 Windows 간 파일 전송 방법",
      intro: "두 기기가 같은 로컬 네트워크에 연결 가능한지 먼저 확인하세요.",
      choices: [
        { slug: "localsend", audience: "같은 Wi-Fi 네트워크에서 전송", advice: "양쪽 기기에서 LocalSend를 실행해 대상을 선택하세요. 검색되지 않으면 게스트 Wi-Fi 격리 및 방화벽을 확인하세요." },
        { slug: "flyingcarpet", audience: "공유기 없이 직접 핫스팟 전송", advice: "FlyingCarpet의 핫스팟 모드를 확인하고, 어느 OS가 핫스팟을 생성할 수 있는지 릴리스 노트를 확인하세요." },
      ],
    },
    "snipaste-obs-alternatives": {
      title: "무료 오픈소스 화면 녹화 및 스크린샷 도구 선택 가이드",
      heading: "용도에 맞는 녹화·캡처 도구 선택",
      intro: "영상 녹화·방송과 스크롤 캡처·오프라인 OCR을 구분해 선택합니다.",
      choices: [
        { slug: "obs-studio", audience: "워터마크 없는 녹화·방송·다중 장면", advice: "캡처 소스와 오디오 입력을 하나씩 추가하고 짧게 테스트 녹화하세요." },
        { slug: "esearch", audience: "스크롤 캡처·고정·오프라인 OCR", advice: "영상이 필요 없다면 eSearch가 적합합니다. 오프라인 OCR은 텍스트 인식 기능이며 번역과는 별개입니다." },
        { slug: "recordly", audience: "짧은 제품 시연 영상 녹화·편집", advice: "Recordly는 녹화와 타임라인 편집을 함께 제공합니다. 설치 전 지원 OS를 확인하세요." },
      ],
    },
    "android-screen-control": {
      title: "Android 휴대폰을 PC에 미러링하고 제어하기",
      heading: "PC에서 Android를 제어하는 방법",
      intro: "Android 기기를 데스크톱 키보드와 마우스로 제어하는 도구입니다(TV 캐스팅·iPhone 제외).",
      choices: [
        { slug: "scrcpy", audience: "USB 연결 기반 저지연 제어", advice: "데이터 전송 USB 케이블로 연결하고 USB 디버깅 및 PC 인증 후 scrcpy를 실행하세요." },
        { slug: "scrcpy-gui", audience: "명령줄 대신 그래픽 인터페이스 선호", advice: "scrcpy-gui는 scrcpy의 GUI 프런트엔드입니다. 지원 빌드와 scrcpy 의존성을 확인하세요." },
      ],
    },
  },
  es: {
    "airdrop-alternatives": {
      title: "Transferir archivos entre iPhone y Windows: alternativas abiertas a AirDrop",
      heading: "¿Cómo transferir archivos entre iPhone y Windows?",
      intro: "Comprueba primero si ambos dispositivos pueden conectarse a la misma red local.",
      choices: [
        { slug: "localsend", audience: "Ambos dispositivos en la misma red Wi-Fi", advice: "Abre LocalSend en ambos equipos. Si no se detectan, revisa el aislamiento de red de invitados y el cortafuegos." },
        { slug: "flyingcarpet", audience: "Sin router; conexión directa por punto de acceso", advice: "Consulta el modo de punto de acceso de FlyingCarpet y verifica qué sistema puede crearlo en las notas oficiales." },
      ],
    },
    "snipaste-obs-alternatives": {
      title: "Cómo elegir software libre para grabar pantalla y hacer capturas",
      heading: "¿Qué herramienta de captura o grabación necesitas?",
      intro: "Separa grabación de vídeo y transmisión de capturas con desplazamiento y OCR sin conexión.",
      choices: [
        { slug: "obs-studio", audience: "Grabación sin marca de agua o retransmisión", advice: "Configura primero una fuente de pantalla y un audio y haz una prueba breve." },
        { slug: "esearch", audience: "Capturas largas y OCR sin conexión", advice: "Úsalo cuando solo necesites imágenes y reconocimiento de texto local." },
        { slug: "recordly", audience: "Demostraciones cortas con edición básica", advice: "Recordly integra captura y edición; verifica los sistemas compatibles antes de instalar." },
      ],
    },
    "android-screen-control": {
      title: "Duplicar y controlar un móvil Android desde el ordenador",
      heading: "¿Cómo controlar Android desde Windows, Mac o Linux?",
      intro: "Herramientas para controlar Android con ratón y teclado (no orientadas a TV ni iPhone).",
      choices: [
        { slug: "scrcpy", audience: "Conexión USB con baja latencia", advice: "Usa un cable USB de datos, activa la depuración USB y autoriza el equipo." },
        { slug: "scrcpy-gui", audience: "Interfaz gráfica en lugar de línea de comandos", advice: "scrcpy-gui es una interfaz para scrcpy; comprueba el paquete y la dependencia de scrcpy." },
      ],
    },
  },
  de: {
    "airdrop-alternatives": {
      title: "Dateien zwischen iPhone und Windows übertragen: Open-Source-Alternativen zu AirDrop",
      heading: "Wie überträgt man Dateien zwischen iPhone und Windows?",
      intro: "Prüfe zuerst, ob beide Geräte im selben lokalen Netzwerk sind.",
      choices: [
        { slug: "localsend", audience: "Beide Geräte im selben WLAN", advice: "Starte LocalSend auf beiden Geräten. Bei Problemen prüfe Gäste-WLAN-Isolierung und Firewall." },
        { slug: "flyingcarpet", audience: "Ohne Router per Direkt-Hotspot", advice: "Nutze den Hotspot-Modus von FlyingCarpet und prüfe in den Release-Notes, welches OS den Hotspot hosten kann." },
      ],
    },
    "snipaste-obs-alternatives": {
      title: "Freie Open-Source-Programme für Bildschirmaufnahme und Screenshots",
      heading: "Welches Aufnahme- oder Screenshot-Tool passt?",
      intro: "Trenne Videoaufnahme/Streaming von Scroll-Screenshots und Offline-OCR.",
      choices: [
        { slug: "obs-studio", audience: "Aufnahme ohne Wasserzeichen und Streaming", advice: "Richte zuerst eine Video- und Audioquelle ein und mache eine kurze Testaufnahme." },
        { slug: "esearch", audience: "Scroll-Screenshots und Offline-OCR", advice: "Geeignet für Bilder und lokale Texterkennung ohne Videoaufnahme." },
        { slug: "recordly", audience: "Kurze Produkt-Demos mit Schnitt", advice: "Recordly kombiniert Aufnahme und Zeitleiste; prüfe vorab die unterstützten Systeme." },
      ],
    },
    "android-screen-control": {
      title: "Android-Smartphone auf den PC spiegeln und steuern",
      heading: "Wie steuert man Android unter Windows, Mac oder Linux?",
      intro: "Für die Bedienung von Android per Maus und Tastatur (nicht für TV oder iPhone).",
      choices: [
        { slug: "scrcpy", audience: "USB-Verbindung mit geringer Latenz", advice: "Nutze ein Datenkabel, aktiviere USB-Debugging und autorisiere den Computer." },
        { slug: "scrcpy-gui", audience: "Grafische Oberfläche statt Kommandozeile", advice: "scrcpy-gui ist ein Frontend für scrcpy; prüfe Build und scrcpy-Abhängigkeit." },
      ],
    },
  },
};

export function hasComparableCollectionItems(
  collection: Pick<CollectionDetail, "slug" | "items">,
): boolean {
  return collection.items.length >= 2 &&
    !(collection.slug === "1password-alternatives" &&
      collection.items.every((entry) => entry.slug === "maigret"));
}

export function getCollectionGuide(
  collection: Pick<CollectionDetail, "slug" | "items">,
  locale: SupportedLocale,
): CollectionGuide | undefined {
  if (!hasComparableCollectionItems(collection)) return;
  const table = localizedGuides[locale];
  if (!table) return;
  const guide = Object.hasOwn(table, collection.slug) ? table[collection.slug] : undefined;
  if (!guide) return;
  const choices = guide.choices.filter(({ slug }) => collection.items.some((item) => item.slug === slug));
  // Keep the heading and intro aligned with the recommendations they promise.
  if (choices.length !== guide.choices.length) return;
  return guide;
}
