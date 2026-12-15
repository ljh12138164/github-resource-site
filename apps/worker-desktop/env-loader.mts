import fs from 'node:fs';
import path from 'node:path';

const BUNDLED_ENV_KEY_PATTERNS = [
  /^SITE_URL$/,
  /^LLM_URL$/,
  /^LLM_API_KEY$/,
  /^LLM_MODEL$/,
  /^WORKER_TOKEN$/,
  /^WORKER_MEDIA_LIMIT_CONCURRENCY$/,
  /^WORKER_SUMMARY_LOCALES$/,
  /^DATABASE_URL$/,
  /^GITHUB_TOKEN$/,
  /^GITHUB_DOWNLOAD_PROXY$/,
  /^CHROME_PATH$/,
  /^BAIDU_/,
  /^XUNLEI_/,
  /^AI_/,
  /^PHOENIX_COLLECTOR_ENDPOINT$/,
  /^PHOENIX_API_KEY$/,
];

export function isAllowedBundledEnvKey(key: string): boolean {
  return BUNDLED_ENV_KEY_PATTERNS.some((re) => re.test(key));
}

export function parseDotEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ')
      ? trimmed.slice(7).trim()
      : trimmed;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = withoutExport.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
    }
    if (value !== '') {
      result[key] = value;
    }
  }
  return result;
}

export interface BundledEnvPayload {
  values: Record<string, string>;
  meta: {
    bundledAt: string;
    sourceFound: boolean;
    keys: string[];
  };
}

/**
 * 在构建/启动阶段读取仓库根目录 `.env`（及可选的应用目录 `.env`），
 * 供 Vite 注入 Electron 主进程产物，实现 Mac 打包后 0 配置开箱即用，且绝不将明文凭据写入 Git 追踪文件。
 */
export function loadBundledEnvForBuild(appDir: string): BundledEnvPayload {
  const candidates = [
    path.resolve(appDir, '../../.env'),
    path.resolve(appDir, '.env'),
  ];
  const merged: Record<string, string> = {};
  let sourceFound = false;

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    sourceFound = true;
    const parsed = parseDotEnvContent(fs.readFileSync(filePath, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (isAllowedBundledEnvKey(k)) {
        merged[k] = v;
      }
    }
  }

  return {
    values: merged,
    meta: {
      bundledAt: new Date().toISOString(),
      sourceFound,
      keys: Object.keys(merged).sort(),
    },
  };
}
