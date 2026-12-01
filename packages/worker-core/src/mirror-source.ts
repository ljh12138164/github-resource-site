const SOURCE_COOLDOWN_MS = 24 * 3600_000;
const RESCAN_INTERVAL_MS = 60 * 60_000;

export class PackageDownloadHttpError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(status: number, url: string) {
    super(`下载失败 (${status}): ${url}`);
    this.status = status;
    this.url = url;
  }
}

interface MissingSource {
  version: string;
  urls: Set<string>;
  expiresAt: number;
  nextScanAt: number;
}

const missingSources = new Map<string, MissingSource>();

export function getMissingPackageSource(slug: string, now = Date.now()): MissingSource | undefined {
  const source = missingSources.get(slug);
  if (source && source.expiresAt <= now) {
    missingSources.delete(slug);
    return undefined;
  }
  return source;
}

export function recordMissingPackageSource(slug: string, version: string, error: unknown, now = Date.now()): number {
  if (!(error instanceof PackageDownloadHttpError) || (error.status !== 404 && error.status !== 410)) return 0;
  const current = getMissingPackageSource(slug, now);
  const source = current?.version === version
    ? current
    : { version, urls: new Set<string>(), expiresAt: now + SOURCE_COOLDOWN_MS, nextScanAt: now };
  source.urls.add(error.url);
  missingSources.set(slug, source);
  return source.expiresAt - now;
}

export function listMissingPackageSlugs(): string[] {
  return [...missingSources.keys()].filter((slug) => getMissingPackageSource(slug));
}

export function claimMissingPackageRescan(source: MissingSource | undefined, now = Date.now()): boolean {
  if (!source || source.nextScanAt > now) return false;
  source.nextScanAt = now + RESCAN_INTERVAL_MS;
  return true;
}

export function clearMissingPackageSource(slug: string, source: MissingSource): void {
  if (missingSources.get(slug) === source) missingSources.delete(slug);
}
