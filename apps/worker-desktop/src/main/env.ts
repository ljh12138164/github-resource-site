import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadBaiduWebCookie } from '@openpick/server-core/baidu';
import { hasBypyAuth } from '@openpick/worker-core/baidu';
import { hasPan123Config } from '@openpick/worker-core/pan123';
import { isAllowedBundledEnvKey, parseDotEnvContent } from '../../env-loader.mts';
import type { BundledEnvSummary } from '../shared/ipc.ts';

declare const __OPENPICK_BUNDLED_ENV__: Record<string, string> | undefined;
declare const __OPENPICK_BUNDLED_ENV_META__:
  | { bundledAt: string; sourceFound: boolean; keys: string[] }
  | undefined;

function maskAccount(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  if (value.length <= 4) return '****';
  if (value.includes('@')) {
    const [user, domain] = value.split('@');
    const safeUser =
      user.length <= 2 ? `${user[0] ?? '*'}*` : `${user.slice(0, 2)}***`;
    return `${safeUser}@${domain}`;
  }
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

/**
 * macOS Finder/Dock 双击打开的 .app 仅有最小化 PATH，补全 Homebrew / Python / Bun / Vite+ / ~/.local/bin
 * 确保打包后调用 bypy / python3 / Chrome 等子进程始终可用。
 */
export function enrichMacOsPath(env: NodeJS.ProcessEnv = process.env): void {
  if (process.platform !== 'darwin') return;
  const home = os.homedir();
  const extraDirs = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.local', 'share', 'vite-plus', 'bin'),
    path.join(home, '.bun', 'bin'),
    ...['3.9', '3.10', '3.11', '3.12', '3.13', '3.14'].map((ver) =>
      path.join(home, 'Library', 'Python', ver, 'bin'),
    ),
  ];

  const existing = (env.PATH ?? '').split(':').filter(Boolean);
  const merged = new Set<string>(existing);
  for (const dir of extraDirs) {
    if (fs.existsSync(dir)) {
      merged.add(dir);
    }
  }
  env.PATH = [...merged].join(':');
}

/**
 * 在应用启动第一时间将构建期内置的环境变量注入 `process.env`（实现 0 配置开箱运行）。
 * 若用户从终端显式传入环境变量，则保留外部显式覆盖。
 */
export function applyBundledEnv(
  bundled: Record<string, string> = typeof __OPENPICK_BUNDLED_ENV__ !==
    'undefined' && __OPENPICK_BUNDLED_ENV__
    ? __OPENPICK_BUNDLED_ENV__
    : {},
  targetEnv: NodeJS.ProcessEnv = process.env,
): string[] {
  const applied: string[] = [];
  for (const [key, value] of Object.entries(bundled)) {
    if (!value) continue;
    if (!targetEnv[key]?.trim()) {
      targetEnv[key] = value;
      applied.push(key);
    }
  }
  return applied;
}

export function applyLocalWorkerEnv(
  filePath = path.join(os.homedir(), '.config', 'openpick', 'worker.env'),
  targetEnv: NodeJS.ProcessEnv = process.env,
): void {
  if (!fs.existsSync(filePath)) return;
  const entries = Object.entries(parseDotEnvContent(fs.readFileSync(filePath, 'utf8')));
  applyBundledEnv(Object.fromEntries(entries.filter(([key]) => isAllowedBundledEnvKey(key) || key === 'EMBED_URL')), targetEnv);
}

/**
 * 返回严格脱敏的内置环境概览，仅用于控制台展示配置就绪状态，绝不向渲染进程暴露明文密码或 Token。
 */
export function getBundledEnvSummary(
  env: NodeJS.ProcessEnv = process.env,
): BundledEnvSummary {
  const meta =
    typeof __OPENPICK_BUNDLED_ENV_META__ !== 'undefined' &&
    __OPENPICK_BUNDLED_ENV_META__
      ? __OPENPICK_BUNDLED_ENV_META__
      : { bundledAt: '', sourceFound: false, keys: [] };

  const timeoutRaw = Number(env.XUNLEI_AGY_LOGIN_TIMEOUT_MS ?? 600_000);

  return {
    bundledAt: meta.bundledAt,
    sourceFound: meta.sourceFound,
    bundledKeyCount: meta.keys.length,
    bundledKeys: [...meta.keys],
    siteUrl: env.SITE_URL?.trim() || '',
    llmUrl: env.LLM_URL?.trim() || '',
    xunleiLoginTimeoutMs:
      Number.isFinite(timeoutRaw) && timeoutRaw >= 30_000
        ? timeoutRaw
        : 600_000,
    xunleiPhoneMasked: maskAccount(env.XUNLEI_LOGIN_PHONE),
    pan123AccountMasked: maskAccount(env.PAN123_PASSPORT),
    flags: {
      workerToken: Boolean(env.WORKER_TOKEN?.trim()),
      llmApiKey: Boolean(env.LLM_API_KEY?.trim()),
      githubToken: Boolean(env.GITHUB_TOKEN?.trim()),
      pan123: hasPan123Config(env),
      xunleiLogin: Boolean(
        env.XUNLEI_LOGIN_PHONE?.trim() && env.XUNLEI_LOGIN_PASSWORD?.trim(),
      ),
      bypyAuth: hasBypyAuth(),
      baiduCookie: Boolean(env.BAIDU_COOKIE?.trim() || loadBaiduWebCookie()),
    },
  };
}
