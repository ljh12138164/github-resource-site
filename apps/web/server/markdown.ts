import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";

const MAX_CACHE_ENTRIES = 200;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
let cachedBytes = 0;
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
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("mailto:") || /^(?:https?:|data:)/i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`;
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

export function resolveGithubSrcSet(
  srcSet: string | undefined,
  repositoryUrl: string,
): string | undefined {
  if (!srcSet) return undefined;
  return srcSet
    .split(",")
    .map((candidate) => {
      const trimmed = candidate.trim();
      if (!trimmed) return "";
      const match = /^(\S+)([\s\S]*)$/.exec(trimmed);
      if (!match) return trimmed;
      const resolved = resolveGithubAsset(match[1], repositoryUrl, "raw") ?? match[1];
      return `${resolved}${match[2]}`;
    })
    .filter(Boolean)
    .join(", ");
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

  const cacheKey = createHash("sha256").update(repositoryUrl).update("\0").update(content).digest("hex");
  const cached = renderedHtmlCache.get(cacheKey);
  if (cached !== undefined) {
    renderedHtmlCache.delete(cacheKey);
    renderedHtmlCache.set(cacheKey, cached);
    return cached;
  }

  const components: Components = {
    h1: ({ node: _node, ...props }) => createElement("h3", props),
    h2: ({ node: _node, ...props }) => createElement("h4", props),
    h3: ({ node: _node, ...props }) => createElement("h5", props),
    h4: ({ node: _node, ...props }) => createElement("h6", props),
    h5: ({ node: _node, ...props }) => createElement("h6", props),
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
    img: ({ node: _node, src, srcSet, alt, ...props }) => {
      const resolvedSrc = resolveGithubAsset(src, repositoryUrl, "raw");
      return createElement("img", {
        ...props,
        src: resolvedSrc,
        srcSet: resolveGithubSrcSet(srcSet, repositoryUrl),
        alt: alt ?? "",
        loading: "lazy",
        decoding: "async",
        referrerPolicy: markdownImageReferrerPolicy(resolvedSrc),
      });
    },
    source: ({ node: _node, src, srcSet, ...props }) =>
      createElement("source", {
        ...props,
        src: resolveGithubAsset(src, repositoryUrl, "raw"),
        srcSet: resolveGithubSrcSet(srcSet, repositoryUrl),
      }),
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

  // Account for up to two bytes per UTF-16 code unit, including the digest.
  const bytes = (cacheKey.length + html.length) * 2;
  if (bytes > MAX_CACHE_BYTES) return html;
  while (renderedHtmlCache.size >= MAX_CACHE_ENTRIES || cachedBytes + bytes > MAX_CACHE_BYTES) {
    const oldest = renderedHtmlCache.entries().next().value;
    if (!oldest) break;
    cachedBytes -= (oldest[0].length + oldest[1].length) * 2;
    renderedHtmlCache.delete(oldest[0]);
  }
  renderedHtmlCache.set(cacheKey, html);
  cachedBytes += bytes;
  return html;
}
