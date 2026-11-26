import fs from 'node:fs';
import path from 'node:path';
import type { DesktopSettings } from '../shared/ipc.ts';

export function getDefaultDesktopSettings(
  env: NodeJS.ProcessEnv = process.env,
): DesktopSettings {
  const num = (
    raw: string | undefined,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const parsed = raw ? Number(raw) : fallback;
    return Number.isFinite(parsed) && parsed >= min && parsed <= max
      ? Math.round(parsed)
      : fallback;
  };

  return {
    autoStartWorker: true,
    autoStartXunlei: true,
    discover: true,
    baidu: true,
    pan123: true,
    dryRun: false,
    minimizeToTray: true,
    intervalMs: num(env.AI_WORKER_INTERVAL_MS, 30_000, 5_000, 3_600_000),
    xunleiIntervalMs: num(
      env.XUNLEI_INTERVAL_MS,
      30 * 60_000,
      60_000,
      24 * 3600_000,
    ),
    versionCheckIntervalMs: num(
      env.AI_VERSION_CHECK_INTERVAL_MS,
      6 * 3600_000,
      0,
      7 * 24 * 3600_000,
    ),
    baiduCheckIntervalMs: num(
      env.AI_BAIDU_CHECK_INTERVAL_MS,
      6 * 3600_000,
      0,
      7 * 24 * 3600_000,
    ),
  };
}

export function sanitizeDesktopSettings(
  input: Partial<DesktopSettings>,
  base: DesktopSettings,
): DesktopSettings {
  const clamp = (val: unknown, fallback: number, min: number, max: number) => {
    const n = typeof val === 'number' ? val : Number(val);
    return Number.isFinite(n)
      ? Math.max(min, Math.min(max, Math.round(n)))
      : fallback;
  };
  return {
    autoStartWorker:
      typeof input.autoStartWorker === 'boolean'
        ? input.autoStartWorker
        : base.autoStartWorker,
    autoStartXunlei:
      typeof input.autoStartXunlei === 'boolean'
        ? input.autoStartXunlei
        : base.autoStartXunlei,
    discover:
      typeof input.discover === 'boolean' ? input.discover : base.discover,
    baidu: typeof input.baidu === 'boolean' ? input.baidu : base.baidu,
    pan123: typeof input.pan123 === 'boolean' ? input.pan123 : base.pan123,
    dryRun: typeof input.dryRun === 'boolean' ? input.dryRun : base.dryRun,
    minimizeToTray:
      typeof input.minimizeToTray === 'boolean'
        ? input.minimizeToTray
        : base.minimizeToTray,
    intervalMs: clamp(input.intervalMs, base.intervalMs, 5_000, 3_600_000),
    xunleiIntervalMs: clamp(
      input.xunleiIntervalMs,
      base.xunleiIntervalMs,
      60_000,
      24 * 3600_000,
    ),
    versionCheckIntervalMs: clamp(
      input.versionCheckIntervalMs,
      base.versionCheckIntervalMs,
      0,
      7 * 24 * 3600_000,
    ),
    baiduCheckIntervalMs: clamp(
      input.baiduCheckIntervalMs,
      base.baiduCheckIntervalMs,
      0,
      7 * 24 * 3600_000,
    ),
  };
}

export class DesktopSettingsStore {
  private readonly filePath: string;
  private current: DesktopSettings;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, 'desktop-settings.json');
    const defaults = getDefaultDesktopSettings();
    this.current = defaults;
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.filePath, 'utf8'),
        ) as Partial<DesktopSettings>;
        this.current = sanitizeDesktopSettings(parsed, defaults);
      }
    } catch {
      this.current = defaults;
    }
  }

  get(): DesktopSettings {
    return { ...this.current };
  }

  update(patch: Partial<DesktopSettings>): DesktopSettings {
    this.current = sanitizeDesktopSettings(patch, this.current);
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(
        this.filePath,
        JSON.stringify(this.current, null, 2) + '\n',
        'utf8',
      );
    } catch {
      // ignore disk write errors
    }
    return this.get();
  }
}
