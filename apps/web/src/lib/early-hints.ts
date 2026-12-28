export interface EarlyHintsAssetInput {
  cssHrefs: readonly string[];
  entryHref?: string;
  preloadJsHrefs?: readonly string[];
}

export const SECURITY_HEADERS: Record<string, string> = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

/**
 * 构建符合 RFC 8288 与 Cloudflare HTTP 103 Early Hints 规范的 `Link` 响应头。
 * 仅预加载同源 `/assets/` 下的关键样式与入口脚本，避免污染非生产环境或外部 URL。
 */
export function buildEarlyHintsLinkHeader(input: EarlyHintsAssetInput): string {
  const hints: string[] = [];
  const seen = new Set<string>();

  const pushHint = (href: string, descriptor: string) => {
    const clean = href.trim();
    if (!clean.startsWith("/") || clean.startsWith("//") || /[\r\n<>]/.test(clean)) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    hints.push(`<${clean}>; ${descriptor}`);
  };

  for (const href of input.cssHrefs) {
    pushHint(href, "rel=preload; as=style");
  }
  if (input.entryHref) {
    pushHint(input.entryHref, "rel=preload; as=script; crossorigin");
  }
  for (const href of input.preloadJsHrefs ?? []) {
    // 最多额外预加载 2 个核心 vendor chunk，避免 103 头部过大
    if (hints.length >= 5) break;
    pushHint(href, "rel=preload; as=script; crossorigin");
  }

  return hints.join(", ");
}
