import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { imageReferrerPolicy } from "../lib/format.ts";

export { imageReferrerPolicy };

/** Derives the GitHub owner avatar URL directly from a canonical repository URL. */
function githubAvatarUrl(repositoryUrl: string): string | null {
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
  avatarUrl?: string;
  avatarProxyUrl?: string;
  name: string;
  className?: string;
  eager?: boolean;
}

export function ProjectAvatar({
  repositoryUrl,
  avatarUrl,
  avatarProxyUrl,
  name,
  className = "",
  eager = false,
}: ProjectAvatarProps) {
  const { t } = useTranslation();
  const originalSrc = githubAvatarUrl(repositoryUrl);
  const normalizedAvatar = avatarUrl?.trim() || null;
  const normalizedProxy = avatarProxyUrl?.trim() || null;
  const candidates = [normalizedAvatar, normalizedProxy, originalSrc].filter(
    (value, index, list): value is string => Boolean(value) && list.indexOf(value) === index,
  );
  const [failedSources, setFailedSources] = useState<string[]>([]);

  useEffect(() => {
    setFailedSources([]);
  }, [normalizedAvatar, normalizedProxy, originalSrc]);

  const src = candidates.find((candidate) => !failedSources.includes(candidate)) ?? null;

  return (
    <div
      className={`flex items-center justify-center rounded-xl border border-ink-faint overflow-hidden ${className}`}
      style={{ backgroundColor: "var(--avatar-ground)" }}
    >
      {src ? (
        <img
          src={src}
          alt={t("avatar.iconAlt", { name })}
          width={44}
          height={44}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy={imageReferrerPolicy(src)}
          className="block w-full h-full object-contain rounded-[7px]"
          onError={() =>
            setFailedSources((prev) => (prev.includes(src) ? prev : [...prev, src]))
          }
        />
      ) : (
        <span className="font-mono text-sm font-semibold tracking-wider text-[#111827] select-none">
          {monogram(name)}
        </span>
      )}
    </div>
  );
}
