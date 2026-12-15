import { createHash } from "node:crypto";
import { localizePathname, type SupportedLocale } from "@openpick/shared/i18n";
import { formatLicenseText, formatPlatformText } from "@openpick/shared/taxonomy-i18n";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { queryPublishedSoftwareItem } from "./catalog-queries.ts";
import { resolveGithubAsset } from "./markdown.ts";

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkStringify);
const fragments = new Map<string, string>();

// Cache only normalized public snippets, never publication state, response headers or host names.
export function publicMarkdown(content: string, repository: string, locale: SupportedLocale) {
  if (!content) return "";
  const key = createHash("sha256").update(JSON.stringify([locale, repository, content])).digest("hex");
  const cached = fragments.get(key);
  if (cached !== undefined) return cached;
  const tree = processor.parse(content);
  visit(tree, (node) => {
    if (node.type === "html") node.value = "";
    if (node.type === "image" || node.type === "link" || node.type === "definition") {
      if (/^[a-z][a-z0-9+.-]*:/i.test(node.url.trim()) && !/^(?:https?:\/\/|mailto:)/i.test(node.url.trim())) {
        node.url = "";
        return;
      }
      const url = resolveGithubAsset(node.url, repository, node.type === "image" ? "raw" : "blob");
      node.url = url && /^(?:https?:\/\/|#|mailto:)/i.test(url) ? url : "";
    }
  });
  const result = processor.stringify(tree).trim();
  if (Buffer.byteLength(result) <= 128 * 1024) {
    if (fragments.size >= 16) fragments.delete(fragments.keys().next().value!);
    fragments.set(key, result);
  }
  return result;
}

function plain(text: string) {
  return text.replace(/\s+/g, " ").replace(/[\\*_\x60[\]<>]/g, "\\$&").trim();
}

export async function softwareMarkdown(request: Request, origin: string, path: string, locale: SupportedLocale, standalone: boolean) {
  const headers = new Headers({
    "cache-control": "private, no-store",
    "cloudflare-cdn-cache-control": "no-store",
    "content-type": "text/markdown; charset=utf-8",
    "content-language": locale,
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, follow",
    vary: "Accept",
  });
  const missing = () => new Response(null, { status: 404, headers });
  const match = /^\/software\/([^/]+)$/.exec(path);
  if (!match) return missing();
  let slug: string;
  try {
    slug = decodeURIComponent(match[1]);
  } catch {
    return missing();
  }
  if (/[/\\\x00]/.test(slug)) return missing();
  try {
    const item = await queryPublishedSoftwareItem(slug, locale);
    if (!item) return missing();
    const localized = localizePathname(`/software/${encodeURIComponent(item.slug)}`, locale);
    const canonical = origin + localized;
    headers.set("link", `<${canonical}>; rel="canonical"`);
    headers.set("content-location", `${origin}/md${localized}.md`);
    if (!standalone) headers.delete("x-robots-tag");
    if (request.method === "HEAD") return new Response(null, { headers });
    const zh = locale === "zh";
    const format = (value: string) => publicMarkdown(value, item.repositoryUrl, locale);
    const text = [
      `# ${plain(item.name)}`,
      plain(item.summary),
      [item.version, formatPlatformText(item.platform, locale), formatLicenseText(item.license, locale)].filter(Boolean).map(plain).join(" · "),
      `[${zh ? "详情" : "Details"}](${canonical}) · [${zh ? "下载" : "Downloads"}](${canonical}#downloads)`,
      /^https?:\/\//i.test(item.repositoryUrl) && `GitHub: <${new URL(item.repositoryUrl).href}>`,
      item.aiSummary && "## AI " + (zh ? "摘要" : "summary"),
      format(item.aiSummary),
      "## README",
      format(item.readme || item.description),
      (item.releaseNotesSummary || item.releaseNotes) && (zh ? "## 版本更新" : "## Release notes"),
      format(item.releaseNotesSummary),
      format(item.releaseNotes),
    ].filter(Boolean).join("\n\n");
    return new Response(text + "\n", { headers });
  } catch {
    headers.set("x-robots-tag", "noindex");
    headers.set("retry-after", "60");
    return new Response(null, { status: 503, headers });
  }
}
