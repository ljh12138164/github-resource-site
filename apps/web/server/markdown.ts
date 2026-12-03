import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";

const MAX_CACHE_ENTRIES = 200;
const renderedHtmlCache = new Map<string, string>();

const sanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    p: [...(defaultSchema.attributes?.p ?? []), "align"],
    div: [...(defaultSchema.attributes?.div ?? []), "align"],
    img: [...(defaultSchema.attributes?.img ?? []), "align"],
  },
};

export function resolveGithubAsset(
  url: string | undefined,
  repositoryUrl: string,
  kind: "raw" | "blob",
): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("mailto:") || /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(repositoryUrl);
    if (parsed.hostname !== "github.com") return trimmed;
    const parts = parsed.pathname.replace(/\.git$/i, "").split("/").filter(Boolean);
    if (parts.length < 2) return trimmed;
    const cleanPath = trimmed.replace(/^\.?\//, "");
    if (kind === "raw") {
      return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/HEAD/${cleanPath}`;
    }
    return `https://github.com/${parts[0]}/${parts[1]}/blob/HEAD/${cleanPath}`;
  } catch {
    return trimmed;
  }
}

function markdownImageReferrerPolicy(
  src: string | undefined,
): "strict-origin-when-cross-origin" | "no-referrer" {
  if (!src) return "no-referrer";
  if (src.startsWith("/")) return "strict-origin-when-cross-origin";
  try {
    const { hostname } = new URL(src);
    if (hostname === "ljhboard.cn" || hostname.endsWith(".ljhboard.cn")) {
      return "strict-origin-when-cross-origin";
    }
  } catch {
    // ignore malformed URL
  }
  return "no-referrer";
}

export function renderSafeMarkdownHtml(content: string, repositoryUrl: string): string {
  if (!content || !content.trim()) return "";

  const cacheKey = `${repositoryUrl}\0${content}`;
  const cached = renderedHtmlCache.get(cacheKey);
  if (cached !== undefined) {
    renderedHtmlCache.delete(cacheKey);
    renderedHtmlCache.set(cacheKey, cached);
    return cached;
  }

  const components: Components = {
    h1: ({ node: _node, ...props }) => createElement("h3", props),
    a: ({ node: _node, href, children, ...props }) => {
      const resolved = resolveGithubAsset(href, repositoryUrl, "blob");
      const isHash = resolved?.startsWith("#");
      return createElement(
        "a",
        {
          ...props,
          href: resolved,
          target: isHash ? undefined : "_blank",
          rel: isHash ? undefined : "noopener noreferrer",
        },
        children,
      );
    },
    img: ({ node: _node, src, alt, ...props }) => {
      const resolvedSrc = resolveGithubAsset(src, repositoryUrl, "raw");
      return createElement("img", {
        ...props,
        src: resolvedSrc,
        alt: alt ?? "",
        loading: "lazy",
        decoding: "async",
        referrerPolicy: markdownImageReferrerPolicy(resolvedSrc),
      });
    },
  };

  const html = renderToStaticMarkup(
    createElement(
      Markdown,
      {
        remarkPlugins: [remarkGfm],
        rehypePlugins: [rehypeRaw, [rehypeSanitize, sanitizeSchema]],
        components,
      },
      content,
    ),
  );

  if (renderedHtmlCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = renderedHtmlCache.keys().next().value;
    if (oldestKey !== undefined) renderedHtmlCache.delete(oldestKey);
  }
  renderedHtmlCache.set(cacheKey, html);
  return html;
}
