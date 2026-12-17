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
  if (locale !== "zh" || !hasComparableCollectionItems(collection)) return;
  const guide = Object.hasOwn(chineseGuides, collection.slug) ? chineseGuides[collection.slug] : undefined;
  if (!guide) return;
  const choices = guide.choices.filter(({ slug }) => collection.items.some((item) => item.slug === slug));
  // Keep the heading and intro aligned with the recommendations they promise.
  if (choices.length !== guide.choices.length) return;
  return guide;
}
