const WORKER_ENV_KEY_PATTERNS = [
  /^SITE_URL$/,
  /^LLM_URL$/,
  /^EMBED_URL$/,
  /^LLM_API_KEY$/,
  /^LLM_MODEL$/,
  /^WORKER_TOKEN$/,
  /^WORKER_MEDIA_LIMIT_CONCURRENCY$/,
  /^WORKER_SUMMARY_LOCALES$/,
  /^WEEKLY_CONSUMER_ENABLED$/,
  /^GEMINI_EDGE_URL$/,
  /^WEEKLY_GEMINI_MODEL$/,
  /^WEEKLY_GEMINI_TOKEN$/,
  /^DATABASE_URL$/,
  /^GITHUB_TOKEN$/,
  /^AI_/,
  /^PHOENIX_COLLECTOR_ENDPOINT$/,
  /^PHOENIX_API_KEY$/,
];

export function isWorkerEnvKey(key: string): boolean {
  if (/^(?:AI_)?(?:BAIDU|XUNLEI|PAN123|BYPY)_/.test(key)) return false;
  return WORKER_ENV_KEY_PATTERNS.some((re) => re.test(key));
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
