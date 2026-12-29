import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import type { SupportedLocale } from "@openpick/shared/i18n";
import { escapeXml } from "./feeds.ts";

export interface OgCardPayload {
  locale?: SupportedLocale;
  title: string;
  subtitle: string;
  badge: string;
  statusText: string;
  statusVerified?: boolean;
  version?: string;
  category?: string;
  metrics: Array<{ label: string; value: string; accent?: "star" | "signal" | "verified" }>;
  footerLeft?: string;
  footerRight?: string;
}

const FONT_CANDIDATE_PATHS = [
  process.env.OG_FONT_PATH?.trim() || "",
  // Alpine Linux (Dockerfile: apk add font-wqy-zenhei)
  "/usr/share/fonts/wenquanyi/wqy-zenhei.ttc",
  "/usr/share/fonts/wqy-zenhei/wqy-zenhei.ttc",
  // Debian / Ubuntu Linux (CI)
  "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/TTF/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  // macOS local dev
  "/System/Library/Fonts/STHeiti Medium.ttc",
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
  "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
  "/System/Library/Fonts/SFNS.ttf",
].filter(Boolean);

let wasmInitPromise: Promise<void> | null = null;
let fontBuffersPromise: Promise<Uint8Array[]> | null = null;

function resolveWasmCandidates(): string[] {
  const candidates: string[] = [];
  try {
    const req = createRequire(import.meta.url);
    candidates.push(req.resolve("@resvg/resvg-wasm/index_bg.wasm"));
  } catch {
    // Fallback to filesystem search below.
  }
  const cwd = process.cwd();
  candidates.push(
    path.resolve(cwd, ".output/server/resvg.wasm"),
    path.resolve(cwd, "apps/web/.output/server/resvg.wasm"),
    path.resolve(cwd, "node_modules/@resvg/resvg-wasm/index_bg.wasm"),
    path.resolve(cwd, "apps/web/node_modules/@resvg/resvg-wasm/index_bg.wasm"),
  );
  return candidates;
}

async function ensureResvgInitialized(): Promise<void> {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      for (const candidate of resolveWasmCandidates()) {
        if (!existsSync(candidate)) continue;
        const buf = await readFile(candidate);
        await initWasm(buf);
        return;
      }
      throw new Error("Unable to locate @resvg/resvg-wasm index_bg.wasm");
    })().catch((err) => {
      wasmInitPromise = null;
      throw err;
    });
  }
  await wasmInitPromise;
}

async function loadOgFontBuffers(): Promise<Uint8Array[]> {
  if (!fontBuffersPromise) {
    fontBuffersPromise = (async () => {
      const buffers: Uint8Array[] = [];
      for (const candidate of FONT_CANDIDATE_PATHS) {
        if (!existsSync(candidate)) continue;
        try {
          const data = await readFile(candidate);
          if (data.byteLength > 0) {
            buffers.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
            break;
          }
        } catch {
          // Try next font candidate.
        }
      }
      if (buffers.length === 0) {
        fontBuffersPromise = null;
      }
      return buffers;
    })().catch((err) => {
      fontBuffersPromise = null;
      throw err;
    });
  }
  return fontBuffersPromise;
}

/** Measure visual width where CJK / fullwidth chars count as ~1.9 and ASCII as ~1.0 */
function charUnits(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef)
  ) {
    return 1.9;
  }
  return 1;
}

export function wrapTextLines(text: string, maxUnitsPerLine: number, maxLines: number): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const lines: string[] = [];
  let current = "";
  let units = 0;

  for (const ch of normalized) {
    const w = charUnits(ch);
    if (units + w > maxUnitsPerLine && current.length > 0) {
      lines.push(current.trim());
      if (lines.length >= maxLines) {
        const last = lines[maxLines - 1] ?? "";
        lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
        return lines;
      }
      current = ch === " " ? "" : ch;
      units = ch === " " ? 0 : w;
    } else {
      current += ch;
      units += w;
    }
  }
  if (current.trim()) lines.push(current.trim());
  return lines.slice(0, maxLines);
}

function estimateTextWidthPx(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) units += charUnits(ch);
  return Math.ceil(units * fontSize * 0.56);
}

function buildOgCardSvg(payload: OgCardPayload): string {
  const fontFamily =
    "WenQuanYi Zen Hei, Hiragino Sans GB, STHeiti, Noto Sans CJK SC, DejaVu Sans, Liberation Sans, sans-serif";
  const titleLines = wrapTextLines(payload.title, 30, 1);
  const titleText = titleLines[0] ?? "软架 SoftRack";
  const titleUnits = Array.from(titleText).reduce((acc, ch) => acc + charUnits(ch), 0);
  const titleFontSize = titleUnits > 24 ? 44 : titleUnits > 18 ? 50 : 56;

  const subtitleLines = wrapTextLines(payload.subtitle, 56, 2);
  const statusColor = payload.statusVerified ? "#4ade80" : "#ff6e3a";
  const statusBg = payload.statusVerified ? "rgba(22, 163, 74, 0.16)" : "rgba(255, 90, 31, 0.16)";
  const statusBorder = payload.statusVerified ? "rgba(74, 222, 128, 0.35)" : "rgba(255, 110, 58, 0.35)";
  const statusPillWidth = Math.min(340, Math.max(150, estimateTextWidthPx(payload.statusText, 18) + 46));

  const tags: Array<{ text: string; bg: string; border: string; color: string }> = [];
  if (payload.badge) {
    tags.push({
      text: payload.badge,
      bg: "rgba(255, 90, 31, 0.16)",
      border: "rgba(255, 90, 31, 0.42)",
      color: "#ff8c61",
    });
  }
  if (payload.version) {
    tags.push({
      text: payload.version.slice(0, 22),
      bg: "#0c0d10",
      border: "rgba(243, 239, 230, 0.16)",
      color: "#f3efe6",
    });
  }
  if (payload.category) {
    tags.push({
      text: payload.category,
      bg: "#22252c",
      border: "rgba(243, 239, 230, 0.12)",
      color: "#d4d0c7",
    });
  }

  let pillCursorX = 88;
  const tagSvg = tags
    .map((tag) => {
      const w = Math.min(260, Math.max(80, estimateTextWidthPx(tag.text, 18) + 32));
      const x = pillCursorX;
      pillCursorX += w + 12;
      return `
        <rect x="${x}" y="156" width="${w}" height="38" rx="9" fill="${tag.bg}" stroke="${tag.border}" stroke-width="1.2" />
        <text x="${x + 16}" y="181" font-family="${fontFamily}" font-size="18" font-weight="600" fill="${tag.color}">${escapeXml(tag.text)}</text>
      `;
    })
    .join("");

  const metrics = payload.metrics.slice(0, 4);
  const colWidth = metrics.length > 0 ? Math.floor(1024 / metrics.length) : 256;
  const metricsSvg = metrics
    .map((m, idx) => {
      const x = 88 + idx * colWidth;
      const valColor =
        m.accent === "star" ? "#f59e0b" : m.accent === "verified" ? "#4ade80" : m.accent === "signal" ? "#ff6e3a" : "#f3efe6";
      const divider =
        idx > 0
          ? `<line x1="${x - 16}" y1="436" x2="${x - 16}" y2="496" stroke="rgba(243, 239, 230, 0.1)" stroke-width="1" />`
          : "";
      const clippedVal = wrapTextLines(m.value, Math.max(12, Math.floor((colWidth - 28) / 13)), 1)[0] ?? m.value;
      return `
        ${divider}
        <text x="${x}" y="454" font-family="${fontFamily}" font-size="16" fill="#969aa3">${escapeXml(m.label)}</text>
        <text x="${x}" y="490" font-family="${fontFamily}" font-size="25" font-weight="700" fill="${valColor}">${escapeXml(clippedVal)}</text>
      `;
    })
    .join("");

  const subtitleSvg = subtitleLines
    .map(
      (line, idx) =>
        `<text x="88" y="${308 + idx * 38}" font-family="${fontFamily}" font-size="25" fill="#a8acb5">${escapeXml(line)}</text>`,
    )
    .join("\n");

  const locale = payload.locale ?? "zh";
  const ogBrandLabels: Record<SupportedLocale, { title: string; sub: string; footer: string }> = {
    zh: { title: "软架 SoftRack", sub: "开源软件精选", footer: "开源免费 · 纯净原包无捆绑" },
    en: { title: "SoftRack", sub: "Open-Source Directory", footer: "Open Source · Official Upstream Releases" },
    ja: { title: "SoftRack", sub: "オープンソース厳選集", footer: "Open Source · 公式配布リリース" },
    ko: { title: "SoftRack", sub: "오픈소스 큐레이션", footer: "Open Source · 공식 릴리스" },
    es: { title: "SoftRack", sub: "Directorio Open Source", footer: "Open Source · Lanzamientos Oficiales" },
    de: { title: "SoftRack", sub: "Open-Source-Verzeichnis", footer: "Open Source · Offizielle Releases" },
  };
  const brand = ogBrandLabels[locale] ?? ogBrandLabels.en;
  const brandTitle = brand.title;
  const brandSubtitle = brand.sub;
  const footerLeft = payload.footerLeft ?? "software.ljhboard.cn";
  const footerRight = payload.footerRight ?? brand.footer;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="og-glow" cx="85%" cy="15%" r="55%">
      <stop offset="0%" stop-color="#ff5a1f" stop-opacity="0.2" />
      <stop offset="100%" stop-color="#121316" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="panel-grad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1b1e24" />
      <stop offset="100%" stop-color="#15171c" />
    </linearGradient>
  </defs>

  <!-- Chassis background -->
  <rect width="1200" height="630" fill="#121316" />
  <rect width="1200" height="630" fill="url(#og-glow)" />

  <!-- Rack subtle corner screw ticks -->
  <rect x="36" y="36" width="1128" height="558" rx="26" fill="url(#panel-grad)" stroke="rgba(243, 239, 230, 0.13)" stroke-width="1.5" />
  <line x1="60" y1="37" x2="1140" y2="37" stroke="rgba(243, 239, 230, 0.22)" stroke-width="1" />

  <!-- Top Brand Header inside Rack -->
  <g transform="translate(88, 72)">
    <!-- 与 public/favicon.svg 同一 64 栅格 -->
    <g transform="scale(0.71875)">
      <rect width="64" height="64" rx="15" fill="#121316" stroke="rgba(243, 239, 230, 0.16)" stroke-width="1.5" />
      <rect x="12" y="14" width="32" height="9" rx="2.5" fill="#353942" />
      <circle cx="16.5" cy="18.5" r="1.6" fill="#4ade80" />
      <rect x="12" y="27.5" width="32" height="9" rx="2.5" fill="#0c0d10" />
      <rect x="21" y="27.5" width="31" height="9" rx="2.5" fill="#ff5a1f" />
      <rect x="44.5" y="30.5" width="4.5" height="3" rx="1.5" fill="#121316" fill-opacity="0.55" />
      <rect x="12" y="41" width="32" height="9" rx="2.5" fill="#353942" />
      <circle cx="16.5" cy="45.5" r="1.6" fill="#4ade80" />
    </g>
    <text x="62" y="23" font-family="${fontFamily}" font-size="22" font-weight="700" fill="#f3efe6">${brandTitle}</text>
    <text x="62" y="43" font-family="${fontFamily}" font-size="14" fill="#969aa3">${brandSubtitle}</text>
  </g>

  <!-- Right Hardware Status LED Pill -->
  <g transform="translate(${1112 - statusPillWidth}, 76)">
    <rect width="${statusPillWidth}" height="38" rx="19" fill="${statusBg}" stroke="${statusBorder}" stroke-width="1.2" />
    <circle cx="20" cy="19" r="5" fill="${statusColor}" />
    <text x="36" y="25" font-family="${fontFamily}" font-size="17" font-weight="600" fill="${statusColor}">${escapeXml(payload.statusText)}</text>
  </g>

  <!-- Category / Version / Badge Row -->
  ${tagSvg}

  <!-- Main Title -->
  <text x="88" y="260" font-family="${fontFamily}" font-size="${titleFontSize}" font-weight="700" fill="#f3efe6">${escapeXml(titleText)}</text>

  <!-- Summary Lines -->
  ${subtitleSvg}

  <!-- Hardware Telemetry Divider & Strip -->
  <line x1="88" y1="414" x2="1112" y2="414" stroke="rgba(243, 239, 230, 0.1)" stroke-width="1.2" />
  ${metricsSvg}

  <!-- Bottom Bar -->
  <rect x="37" y="532" width="1126" height="61" rx="0" fill="#0c0d10" opacity="0.65" />
  <line x1="37" y1="532" x2="1163" y2="532" stroke="rgba(243, 239, 230, 0.08)" stroke-width="1" />
  <text x="88" y="570" font-family="${fontFamily}" font-size="17" font-weight="600" fill="#d4d0c7">${escapeXml(footerLeft)}</text>
  <text x="1112" y="570" text-anchor="end" font-family="${fontFamily}" font-size="16" fill="#969aa3">${escapeXml(footerRight)}</text>
</svg>`;
}

const OG_CACHE_MAX = 32;
const ogPngCache = new Map<string, { png: Uint8Array; createdAt: number }>();
const OG_CACHE_TTL_MS = 10 * 60 * 1000;
const OG_MAX_WAITERS = 4;
const OG_WAIT_TIMEOUT_MS = 6_000;

export class OgRenderBusyError extends Error {
  constructor() {
    super("OG render queue busy");
    this.name = "OgRenderBusyError";
  }
}

// ponytail: serialize WASM renders so concurrent requests don't multiply 16MB font copies inside non-shrinking WASM linear memory
let ogActiveRenders = 0;
const ogWaitQueue: Array<{ grant: () => void; cancel: () => void }> = [];

async function acquireOgRenderLock(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (ogActiveRenders === 0) {
    ogActiveRenders = 1;
    return true;
  }
  if (ogWaitQueue.length >= OG_MAX_WAITERS) return false;
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      const idx = ogWaitQueue.indexOf(waiter);
      if (idx !== -1) ogWaitQueue.splice(idx, 1);
      clearTimeout(timer);
      resolve(false);
    };
    const waiter = {
      grant: () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(true);
      },
      cancel: () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(false);
      },
    };
    const timer = setTimeout(() => {
      const idx = ogWaitQueue.indexOf(waiter);
      if (idx !== -1) ogWaitQueue.splice(idx, 1);
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, OG_WAIT_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    ogWaitQueue.push(waiter);
  });
}

function releaseOgRenderLock(): void {
  const next = ogWaitQueue.shift();
  if (next) {
    next.grant();
  } else {
    ogActiveRenders = 0;
  }
}

async function withOgRenderLock<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const acquired = await acquireOgRenderLock(signal);
  if (!acquired) throw new OgRenderBusyError();
  try {
    return await fn();
  } finally {
    releaseOgRenderLock();
  }
}

export async function renderOgCardPng(cacheKey: string, payload: OgCardPayload, signal?: AbortSignal): Promise<Uint8Array> {
  const cached = ogPngCache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < OG_CACHE_TTL_MS) {
    return cached.png;
  }

  return withOgRenderLock(async () => {
    const again = ogPngCache.get(cacheKey);
    if (again && Date.now() - again.createdAt < OG_CACHE_TTL_MS) {
      return again.png;
    }

    await ensureResvgInitialized();
    const fontBuffers = await loadOgFontBuffers();
    const svg = buildOgCardSvg(payload);
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: 1200 },
      font: {
        fontBuffers,
        defaultFontFamily: "WenQuanYi Zen Hei",
        sansSerifFamily: "WenQuanYi Zen Hei",
      },
    });
    let rendered: ReturnType<typeof resvg.render> | undefined;
    let png: Uint8Array;
    try {
      rendered = resvg.render();
      png = rendered.asPng();
    } finally {
      rendered?.free();
      resvg.free();
    }

    if (ogPngCache.size >= OG_CACHE_MAX) {
      const oldestKey = ogPngCache.keys().next().value;
      if (oldestKey !== undefined) ogPngCache.delete(oldestKey);
    }
    ogPngCache.set(cacheKey, { png, createdAt: Date.now() });
    return png;
  }, signal);
}
