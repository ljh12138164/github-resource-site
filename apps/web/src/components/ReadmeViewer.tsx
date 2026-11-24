import Markdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";

const sanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    p: [...(defaultSchema.attributes?.p ?? []), "align"],
    div: [...(defaultSchema.attributes?.div ?? []), "align"],
    img: [...(defaultSchema.attributes?.img ?? []), "align"],
  },
};

function resolveGithubAsset(url: string | undefined, repositoryUrl: string, kind: "raw" | "blob"): string | undefined {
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

interface ReadmeViewerProps {
  content: string;
  repositoryUrl: string;
}

export function ReadmeViewer({ content, repositoryUrl }: ReadmeViewerProps) {
  return (
    <div className="readme-prose">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, sanitizeSchema]]}
        components={{
          a: ({ href, children, ...props }) => {
            const resolved = resolveGithubAsset(href, repositoryUrl, "blob");
            const isHash = resolved?.startsWith("#");
            return (
              <a
                {...props}
                href={resolved}
                target={isHash ? undefined : "_blank"}
                rel={isHash ? undefined : "noopener noreferrer"}
              >
                {children}
              </a>
            );
          },
          img: ({ src, alt, ...props }) => (
            <img
              {...props}
              src={resolveGithubAsset(src, repositoryUrl, "raw")}
              alt={alt ?? ""}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
            />
          ),
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}
