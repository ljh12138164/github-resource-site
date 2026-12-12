export const MAX_COMPARE_ITEMS = 3;

export function buildCompareHref(slugs: readonly string[]): string {
  const clean = Array.from(
    new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
  ).slice(0, MAX_COMPARE_ITEMS).sort();
  if (clean.length >= 2) {
    return `/compare/${clean.map((s) => encodeURIComponent(s)).join("-vs-")}`;
  }
  return "/compare";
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
  },
  {
    slugs: ["cerebro", "flow-launcher", "ueli"],
    guide: "只在 Windows 上用键盘启动应用，可以先试 Flow Launcher。还要在 macOS 或 Linux 上使用时，可比较 ueli 与 Cerebro 的快捷键、插件和对应系统的安装包。",
  },
  {
    slugs: ["esearch", "obs-studio", "recordly"],
    guide: "直播和多场景录制可选 OBS Studio。需要滚动截图或离线文字识别时，优先看 eSearch。制作操作演示视频时，可以先试 Recordly。",
  },
];

export function comparisonGuide(slugs: readonly string[]) {
  const key = [...slugs].sort().join("/");
  return curatedComparisons.find((entry) => entry.slugs.join("/") === key)?.guide;
}
