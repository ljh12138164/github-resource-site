import { useEffect, useState } from "react";

/** Derives the GitHub owner avatar URL directly from a canonical repository URL. */
export function githubAvatarUrl(repositoryUrl: string): string | null {
  try {
    const parsed = new URL(repositoryUrl);
    if (parsed.hostname !== "github.com") return null;
    const owner = parsed.pathname.split("/").filter(Boolean)[0];
    return owner ? `https://github.com/${encodeURIComponent(owner)}.png?size=256` : null;
  } catch {
    return null;
  }
}

function monogram(name: string): string {
  const parts = name.trim().split(/[\s-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return name.trim().slice(0, 2).toUpperCase() || "GH";
}

interface ProjectAvatarProps {
  repositoryUrl: string;
  name: string;
  className?: string;
  eager?: boolean;
}

export function ProjectAvatar({ repositoryUrl, name, className = "", eager = false }: ProjectAvatarProps) {
  const src = githubAvatarUrl(repositoryUrl);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div
      className={`flex items-center justify-center rounded-xl border border-ink-faint overflow-hidden ${className}`}
      style={{ backgroundColor: "var(--avatar-ground)" }}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={`${name} 项目图标`}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy="no-referrer"
          className="block w-full h-full object-contain rounded-[7px]"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="font-mono text-sm font-semibold tracking-wider text-[#111827] select-none">
          {monogram(name)}
        </span>
      )}
    </div>
  );
}
