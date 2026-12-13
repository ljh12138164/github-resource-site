import { localizePathname, type SupportedLocale } from "@openpick/shared/i18n";

export const MAX_COMPARE_ITEMS = 3;

export function buildCompareHref(slugs: readonly string[], locale: SupportedLocale = "en"): string {
  const clean = Array.from(
    new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
  ).slice(0, MAX_COMPARE_ITEMS).sort();
  const base = clean.length >= 2
    ? `/compare/${clean.map((s) => encodeURIComponent(s)).join("-vs-")}`
    : "/compare";
  return localizePathname(base, locale);
}

export function parseComparePairParam(pair: string | undefined): string[] {
  if (!pair) return [];
  try {
    const slugs = pair.split("-vs-").map((slug) => decodeURIComponent(slug).toLowerCase());
    if (slugs.length < 2 || slugs.length > MAX_COMPARE_ITEMS ||
      new Set(slugs).size !== slugs.length ||
      slugs.some((slug) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))) return [];
    return slugs.sort();
  } catch {
    return [];
  }
}

export const curatedComparisons = [
  {
    slugs: ["altersend", "flyingcarpet", "localsend"],
    guide: "同一局域网内互传文件可选 LocalSend。没有现成的 Wi-Fi 时，先看 FlyingCarpet 的热点模式。两台设备相隔较远时，可查看 AlterSend 的互联网直连要求。",
    guides: {
      zh: "同一局域网内互传文件可选 LocalSend。没有现成的 Wi-Fi 时，先看 FlyingCarpet 的热点模式。两台设备相隔较远时，可查看 AlterSend 的互联网直连要求。",
      en: "Pick LocalSend for transfers on the same LAN. Use FlyingCarpet's ad-hoc hotspot mode when no Wi-Fi network is available. Check AlterSend for encrypted peer-to-peer transfers across separate networks.",
      ja: "同一LAN内での高速転送なら LocalSend、Wi-Fi環境がない場合はアドホック接続の FlyingCarpet、別ネットワーク間の暗号化P2P転送なら AlterSend が向いています。",
      ko: "동일 LAN 전송에는 LocalSend를, Wi-Fi 공유기가 없을 때는 FlyingCarpet 핫스팟 모드를, 원격지 P2P 암호화 전송에는 AlterSend를 선택하세요.",
      es: "Elige LocalSend en la misma red local, FlyingCarpet si no tienes router Wi-Fi mediante punto de acceso directo, y AlterSend para envíos P2P cifrados entre redes distintas.",
      de: "Wähle LocalSend im selben LAN, FlyingCarpet für Direktverbindungen ohne WLAN-Router oder AlterSend für verschlüsselten P2P-Versand über getrennte Netze.",
    },
  },
  {
    slugs: ["cerebro", "flow-launcher", "ueli"],
    guide: "只在 Windows 上用键盘启动应用，可以先试 Flow Launcher。还要在 macOS 或 Linux 上使用时，可比较 ueli 与 Cerebro 的快捷键、插件和对应系统的安装包。",
    guides: {
      zh: "只在 Windows 上用键盘启动应用，可以先试 Flow Launcher。还要在 macOS 或 Linux 上使用时，可比较 ueli 与 Cerebro 的快捷键、插件和对应系统的安装包。",
      en: "Start with Flow Launcher if you only need a fast keyboard launcher on Windows. Compare ueli and Cerebro for cross-platform shortcuts, plugins, and native macOS or Linux builds.",
      ja: "Windows専用なら軽快な Flow Launcher、macOS や Linux でも共通操作で使いたい場合は ueli と Cerebro のプラグイン・配布パッケージを比較するのがおすすめです。",
      ko: "Windows에서만 사용한다면 Flow Launcher가 가볍고 빠르며, macOS·Linux까지 함께 쓴다면 ueli와 Cerebro의 단축키 및 플러그인 생태계를 비교해 보세요.",
      es: "Prueba Flow Launcher si solo usas Windows; si necesitas lanzar aplicaciones también en macOS o Linux, compara ueli y Cerebro por sus atajos y complementos.",
      de: "Für Windows allein ist Flow Launcher ideal; wer denselben Schnellstarter auch auf macOS oder Linux nutzen möchte, vergleicht Plugins und Builds von ueli und Cerebro.",
    },
  },
  {
    slugs: ["esearch", "obs-studio", "recordly"],
    guide: "直播和多场景录制可选 OBS Studio。需要滚动截图或离线文字识别时，优先看 eSearch。制作操作演示视频时，可以先试 Recordly。",
    guides: {
      zh: "直播和多场景录制可选 OBS Studio。需要滚动截图或离线文字识别时，优先看 eSearch。制作操作演示视频时，可以先试 Recordly。",
      en: "Choose OBS Studio for live streaming and multi-scene recording, eSearch for scrolling screenshots and offline OCR, or Recordly for polished product walkthrough recordings.",
      ja: "配信や複数シーンの本格録画には OBS Studio、スクロール撮影やオフライン文字認識(OCR)には eSearch、手早い操作デモ動画には Recordly が適しています。",
      ko: "라이브 방송과 다중 장면 녹화에는 OBS Studio, 스크롤 캡처와 오프라인 OCR에는 eSearch, 제품 시연 영상 제작에는 Recordly를 추천합니다.",
      es: "Elige OBS Studio para retransmisiones y escenas complejas, eSearch para capturas con desplazamiento y OCR sin conexión, o Recordly para demostraciones rápidas.",
      de: "Nutze OBS Studio für Streaming und Mehr-Szenen-Aufnahmen, eSearch für Scroll-Screenshots mit Offline-OCR oder Recordly für kompakte Produkt-Demos.",
    },
  },
] as const;

export function comparisonGuide(slugs: readonly string[], locale: SupportedLocale = "zh"): string | undefined {
  const key = [...slugs].sort().join("/");
  const found = curatedComparisons.find((entry) => entry.slugs.join("/") === key);
  if (!found) return undefined;
  return found.guides[locale] ?? found.guides.en;
}
