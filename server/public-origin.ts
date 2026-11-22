const ALLOWED_PROTOS = new Set(["http", "https"]);

function firstHeaderValue(value: string | null): string {
  return value?.split(",")[0]?.trim() ?? "";
}

export function resolvePublicOrigin(request: Request, fallbackUrl?: URL): string {
  const configured = process.env.PUBLIC_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed PUBLIC_URL and fall back to request headers.
    }
  }

  const url = fallbackUrl ?? new URL(request.url);
  const rawProto = firstHeaderValue(request.headers.get("x-forwarded-proto")).toLowerCase();
  const proto = ALLOWED_PROTOS.has(rawProto) ? `${rawProto}:` : url.protocol;
  const host =
    firstHeaderValue(request.headers.get("x-forwarded-host")) ||
    firstHeaderValue(request.headers.get("host")) ||
    url.host;

  return `${proto}//${host}`;
}
