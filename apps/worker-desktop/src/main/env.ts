import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWorkerEnvKey, parseDotEnvContent } from '../../env-loader.mts';
import type { WorkerEnvSummary } from '../shared/ipc.ts';

/**
 * macOS Finder/Dock 双击打开的 .app 仅有最小化 PATH，补全 Homebrew / Python / Bun / Vite+ / ~/.local/bin
 * 确保打包后调用本机工具子进程始终可用。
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

export function applyLocalWorkerEnv(
  filePath = path.join(os.homedir(), '.config', 'openpick', 'worker.env'),
  targetEnv: NodeJS.ProcessEnv = process.env,
): void {
  if (!fs.existsSync(filePath)) return;
  const entries = Object.entries(parseDotEnvContent(fs.readFileSync(filePath, 'utf8')));
  for (const [key, value] of entries) {
    if (isWorkerEnvKey(key) && !targetEnv[key]?.trim()) targetEnv[key] = value;
  }
}

export function getWorkerEnvSummary(env: NodeJS.ProcessEnv = process.env): WorkerEnvSummary {
  return {
    keyCount: Object.keys(env).filter((key) => isWorkerEnvKey(key) && env[key]?.trim()).length,
    siteUrl: env.SITE_URL?.trim() || '',
    llmUrl: env.LLM_URL?.trim() || '',
    flags: {
      workerToken: Boolean(env.WORKER_TOKEN?.trim()),
      llmApiKey: Boolean(env.LLM_API_KEY?.trim()),
      githubToken: Boolean(env.GITHUB_TOKEN?.trim()),
    },
  };
}
