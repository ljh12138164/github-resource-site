const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const PROXY_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "forwarded",
  "cf-connecting-ip",
  "x-forwarded-host",
];

function stripPort(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end === -1 ? value : value.slice(0, end + 1);
  }
  const colon = value.indexOf(":");
  return colon === -1 ? value : value.slice(0, colon);
}

export function isLocalHostName(host: string | null | undefined): boolean {
  if (!host) return false;
  return LOCAL_HOSTS.has(stripPort(host));
}

export function isLocalSocketAddress(addr: string | null | undefined): boolean {
  if (!addr) return true;
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

/** Rejects proxied or non-loopback requests unless ADMIN_ALLOW_REMOTE=true. */
export function isLocalDirectRequest(req: Request): boolean {
  if (process.env.ADMIN_ALLOW_REMOTE === "true") return true;
  for (const header of PROXY_HEADERS) {
    if (req.headers.get(header)) return false;
  }
  try {
    if (!isLocalHostName(new URL(req.url).hostname)) return false;
  } catch {
    return false;
  }
  const hostHeader = req.headers.get("host");
  if (hostHeader && !isLocalHostName(hostHeader)) return false;
  return true;
}

export function isLocalNodeIncoming(
  headers: Record<string, string | string[] | undefined>,
  remoteAddress?: string,
): boolean {
  if (process.env.ADMIN_ALLOW_REMOTE === "true") return true;
  for (const header of PROXY_HEADERS) {
    if (headers[header]) return false;
  }
  if (!isLocalSocketAddress(remoteAddress)) return false;
  const rawHost = Array.isArray(headers.host) ? headers.host[0] : headers.host;
  return !rawHost || isLocalHostName(rawHost);
}
