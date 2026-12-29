import type { SupportedLocale } from "@openpick/shared/i18n";
import { extractExplicitSupportedOs, isGenericCrossPlatformLabel } from "@openpick/shared/selection";
import type { SoftwarePackage } from "@openpick/shared/software";

export type DeviceOs = "Windows" | "macOS" | "Linux" | "Android" | "iOS" | "Unknown";
type DeviceArch = "x64" | "arm64" | "arm32" | "x86" | "";

export interface DetectedDevice {
  os: DeviceOs;
  arch: DeviceArch;
  label: string;
  packageHint: string;
  ambiguousMacArch: boolean;
}

interface NavigatorUADataLike {
  platform?: string;
  mobile?: boolean;
  getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; bitness?: string; platform?: string }>;
}

function hintFor(os: DeviceOs, arch: DeviceArch, locale: SupportedLocale = "zh"): string {
  if (locale === "en") {
    switch (os) {
      case "Windows":
        if (arch === "arm64") return "Windows arm64 installer (.exe / .msi / arm64.zip)";
        return "Windows 64-bit (x64 / x86_64 .exe or .msi) installer";
      case "macOS":
        if (arch === "arm64") return "macOS Apple Silicon (arm64 / universal .dmg)";
        if (arch === "x64") return "macOS Intel (x86_64 / universal .dmg)";
        return "macOS (.dmg — choose Apple Silicon arm64, Intel, or universal)";
      case "Linux":
        if (arch === "arm64") return "Linux arm64 / aarch64 (.AppImage / .deb / .tar.gz)";
        return "Linux x86_64 (.AppImage / .deb / .rpm / .tar.gz)";
      case "Android":
        return arch === "arm32" ? "Android ARM32 (armeabi-v7a .apk)" : "Android (.apk — match your device ABI)";
      case "iOS":
        return "iOS (App Store / .ipa)";
      default:
        return "Verify your OS and CPU architecture before downloading";
    }
  }
  switch (os) {
    case "Windows":
      if (arch === "arm64") return "Windows arm64 安装包（.exe / .msi / arm64.zip）";
      return "Windows 64位（x64 / x86_64 .exe 或 .msi）安装包";
    case "macOS":
      if (arch === "arm64") return "macOS Apple Silicon（arm64 / universal .dmg）";
      if (arch === "x64") return "macOS Intel（x86_64 / universal .dmg）";
      return "macOS（.dmg，按芯片选择 Apple Silicon arm64 / Intel 或 universal）";
    case "Linux":
      if (arch === "arm64") return "Linux arm64 / aarch64（.AppImage / .deb / .tar.gz）";
      return "Linux x86_64（.AppImage / .deb / .rpm / .tar.gz）";
    case "Android":
      return arch === "arm32" ? "Android ARM32（armeabi-v7a .apk）" : "Android（.apk，按设备架构选择）";
    case "iOS":
      return "iOS（App Store / .ipa）";
    default:
      return "请按你当前系统架构核对官方发行文件";
  }
}

function detectSync(locale: SupportedLocale = "zh"): DetectedDevice {
  if (typeof navigator === "undefined") {
    return {
      os: "Unknown",
      arch: "",
      label: locale === "en" ? "Unknown device" : "未识别设备",
      packageHint: hintFor("Unknown", "", locale),
      ambiguousMacArch: false,
    };
  }
  const ua = navigator.userAgent || "";
  const nav = navigator as Navigator & { userAgentData?: NavigatorUADataLike };
  const rawPlat = (nav.userAgentData?.platform || navigator.platform || "").toLowerCase();

  let os: DeviceOs = "Unknown";
  if (/iphone|ipad|ipod/i.test(ua) || (/mac/i.test(rawPlat) && navigator.maxTouchPoints > 1)) {
    os = "iOS";
  } else if (/android/i.test(ua)) {
    os = "Android";
  } else if (rawPlat.includes("win") || /windows/i.test(ua)) {
    os = "Windows";
  } else if (rawPlat.includes("mac") || /macintosh|mac os/i.test(ua)) {
    os = "macOS";
  } else if (rawPlat.includes("linux") || /linux/i.test(ua)) {
    os = "Linux";
  }

  let arch: DeviceArch = "";
  let ambiguousMacArch = false;
  if (/armv[67]|arm32/i.test(ua + rawPlat)) {
    arch = "arm32";
  } else if (/aarch64|arm64/i.test(ua) || rawPlat.includes("arm")) {
    arch = "arm64";
  } else if (os === "macOS" && !nav.userAgentData?.getHighEntropyValues) {
    // Safari and Firefox on Apple Silicon report "Intel Mac OS X", so arch is ambiguous without Client Hints.
    arch = "";
    ambiguousMacArch = true;
  } else if (/win64|wow64|x86_64|x64|amd64/i.test(ua) || rawPlat.includes("x86_64") || rawPlat.includes("win64")) {
    arch = "x64";
  }

  const label = arch ? `${os} (${arch})` : os === "Unknown" ? (locale === "en" ? "Unknown OS" : "未识别系统") : os;
  return { os, arch, label, packageHint: hintFor(os, arch, locale), ambiguousMacArch };
}

export async function detectClientDevice(locale: SupportedLocale = "zh"): Promise<DetectedDevice> {
  const base = detectSync(locale);
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { userAgentData?: NavigatorUADataLike }) : undefined;
  if (!nav?.userAgentData?.getHighEntropyValues) return base;

  try {
    const values = await nav.userAgentData.getHighEntropyValues(["architecture", "bitness", "platform"]);
    let arch = base.arch;
    const rawArch = (values.architecture || "").toLowerCase();
    const bitness = values.bitness || "";
    if (rawArch === "arm" && bitness === "64") arch = "arm64";
    else if (rawArch === "arm" && bitness === "32") arch = "arm32";
    else if (rawArch === "x86" && bitness === "64") arch = "x64";
    else if (rawArch === "x86" && bitness === "32") arch = "x86";
    const label = arch && base.os !== "Unknown" ? `${base.os} (${arch})` : base.label;
    return {
      os: base.os,
      arch,
      label,
      packageHint: hintFor(base.os, arch, locale),
      ambiguousMacArch: base.os === "macOS" && !arch,
    };
  } catch {
    return base;
  }
}

/** Return true (explicitly supported), false (explicit mismatch), or null (unknown / generic cross-platform). */
export function platformMatchesDevice(
  platformField: string,
  os: DeviceOs,
  supportedOs?: readonly string[] | null,
): boolean | null {
  if (os === "Unknown") return null;
  if (supportedOs && supportedOs.length > 0) {
    if (supportedOs.some((entry) => entry.toLowerCase() === os.toLowerCase())) {
      return true;
    }
    return isGenericCrossPlatformLabel(platformField) ? null : false;
  }
  if (isGenericCrossPlatformLabel(platformField)) return null;
  const explicit = extractExplicitSupportedOs(platformField);
  if (!explicit.length) return null;
  return explicit.some((entry) => entry.toLowerCase() === os.toLowerCase());
}

function scorePackageForDevice(pkg: SoftwarePackage, device: DetectedDevice): number {
  let score = 0;
  const lower = pkg.fileName.toLowerCase();
  if (device.arch && pkg.arch === device.arch) score += 20;
  else if (pkg.arch === "universal") score += 15;
  else if (!device.arch) score += 10;

  if (/zh-cn|zh-hans/i.test(lower)) score += 12;
  if (!/avx512/i.test(lower)) score += 4;
  if (/unsigned/i.test(lower)) score -= 8;
  if (/(?:^|[-_.])cli(?:[-_.]|$)/i.test(lower)) score -= 10;
  if (pkg.format === "EXE" || pkg.format === "MSI" || pkg.format === "DMG" || pkg.format === "APK" || pkg.format === "DEB" || pkg.format === "AppImage") {
    score += 6;
  }
  return score;
}

export function matchPackagesForDevice(packages: SoftwarePackage[], device: DetectedDevice): SoftwarePackage[] {
  if (device.os === "Unknown" || !packages.length) return [];
  const sameOs = packages.filter((pkg) => pkg.os.toLowerCase() === device.os.toLowerCase());
  if (!sameOs.length) return [];

  const filtered = device.arch
    ? sameOs.filter((pkg) => pkg.arch === device.arch || pkg.arch === "universal" || pkg.arch === "")
    : sameOs;
  return filtered.sort((a, b) => scorePackageForDevice(b, device) - scorePackageForDevice(a, device)).slice(0, 3);
}
