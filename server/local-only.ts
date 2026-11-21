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

interface RuntimeServerRequest extends Request {
  ip?: string;
  runtime?: {
    name?: string;
    node?: {
      req?: {
        socket?: {
          remoteAddress?: string;
        };
      };
    };
    bun?: {
      server?: {
        requestIP?: (req: Request) => { address?: string } | null;
      };
    };
  };
}

export function isLocalSocketAddress(addr: string | null | undefined): boolean {
  if (!addr) return false;
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

/** 从 Nitro/srvx（Bun 或 Node）请求对象提取真实 TCP 对端地址，不可用时返回 undefined */
export function extractPeerAddress(req: Request): string | undefined {
  const serverReq = req as RuntimeServerRequest;
  if (typeof serverReq.ip === "string" && serverReq.ip.trim()) {
    return serverReq.ip.trim();
  }
  const nodeAddr = serverReq.runtime?.node?.req?.socket?.remoteAddress;
  if (typeof nodeAddr === "string" && nodeAddr.trim()) {
    return nodeAddr.trim();
  }
  try {
    const bunAddr = serverReq.runtime?.bun?.server?.requestIP?.(req)?.address;
    if (typeof bunAddr === "string" && bunAddr.trim()) {
      return bunAddr.trim();
    }
  } catch {
    // 忽略底层运行时异常，由调用方按缺省拒绝策略处理
  }
  return undefined;
}

/** Rejects proxied or non-loopback requests unless ADMIN_ALLOW_REMOTE=true. */
export function isLocalDirectRequest(
  req: Request,
  options?: { requirePeerIp?: boolean },
): boolean {
  if (process.env.ADMIN_ALLOW_REMOTE === "true") return true;
  for (const header of PROXY_HEADERS) {
    if (req.headers.get(header)) return false;
  }
  const peerIp = extractPeerAddress(req);
  const hasNetworkRuntime = Boolean((req as RuntimeServerRequest).runtime);
  if (peerIp !== undefined) {
    if (!isLocalSocketAddress(peerIp)) return false;
  } else if (options?.requirePeerIp || hasNetworkRuntime) {
    return false;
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
