import { z } from "zod";
import { DEFAULT_WORKER_SUMMARY_LOCALES, isSupportedLocale, type SupportedLocale } from "@openpick/shared/i18n";
import { workerLocaleSchema } from "@openpick/shared/worker";

/** Worker 运行时配置校验模型，所有参数支持 CLI 传参与环境变量覆盖 */
const workerConfigSchema = z.object({
  once: z.boolean(),
  discover: z.boolean(),
  discoverLimit: z.number().int().min(1).max(20),
  summarizeLimit: z.number().int().min(1).max(20),
  baidu: z.boolean(),
  baiduLimit: z.number().int().min(1).max(10),
  checkBaidu: z.boolean(),
  baiduCheckIntervalMs: z.number().int().min(0).max(7 * 24 * 3600_000),
  versionCheckIntervalMs: z.number().int().min(0).max(7 * 24 * 3600_000),
  intervalMs: z.number().int().min(5_000).max(3_600_000),
  dryRun: z.boolean(),
  targetSlug: z.string().trim().optional(),
  siteUrl: z.string().trim().url().optional(),
  workerToken: z.string().trim().min(1).optional(),
  reviewDryRun: z.boolean(),
  reviewLimit: z.number().int().min(1).max(200),
  reviewOutDir: z.string().trim().min(1),
  reviewBuckets: z.array(z.string().trim().min(1)),
  forceRecheck: z.boolean(),
  statusHost: z.string().trim().min(1),
  statusPort: z.number().int().min(0).max(65535),
  stateDbPath: z.string().trim(),
  summaryLocales: z.array(workerLocaleSchema).min(1),
});

export type WorkerConfig = z.infer<typeof workerConfigSchema>;

/** 同时兼容 `--flag=value` 与 `--flag value` 两种 CLI 传参写法 */
function readFlagValue(argv: string[], prefix: string): string | undefined {
  const inline = argv.find((a) => a.startsWith(`${prefix}=`));
  if (inline) return inline.slice(prefix.length + 1);
  const idx = argv.indexOf(prefix);
  if (idx !== -1 && idx + 1 < argv.length && !argv[idx + 1].startsWith("--")) {
    return argv[idx + 1];
  }
  return undefined;
}

function parseSummaryLocalesConfig(raw: string | undefined): SupportedLocale[] {
  const source = raw?.trim();
  if (!source) return [...DEFAULT_WORKER_SUMMARY_LOCALES];
  const list = Array.from(
    new Set(
      source
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(isSupportedLocale),
    ),
  );
  return list.length > 0 ? list : [...DEFAULT_WORKER_SUMMARY_LOCALES];
}

/** 解析并校验 `ai-worker` 启动参数；默认仅在常驻循环模式启用自动发现，单次执行可用 `--discover` 手动开启 */
export function loadWorkerConfig(argv = process.argv.slice(2)): WorkerConfig {
  const once = argv.includes("--once");
  const discoverFlag = argv.includes("--discover");
  const noDiscoverFlag = argv.includes("--no-discover");
  const discover = noDiscoverFlag ? false : discoverFlag || !once;
  const baidu = !argv.includes("--no-baidu");
  const checkBaidu = argv.includes("--check-baidu");
  const dryRun = argv.includes("--dry-run");

  const discoverLimit = Number(readFlagValue(argv, "--discover-limit") ?? process.env.AI_DISCOVER_LIMIT ?? 2);
  const summarizeLimit = Number(readFlagValue(argv, "--summarize-limit") ?? process.env.AI_SUMMARIZE_LIMIT ?? 5);
  const baiduLimit = Number(readFlagValue(argv, "--baidu-limit") ?? process.env.AI_BAIDU_LIMIT ?? 2);
  const baiduCheckIntervalMs = Number(
    readFlagValue(argv, "--baidu-check-interval") ?? process.env.AI_BAIDU_CHECK_INTERVAL_MS ?? 6 * 3600_000,
  );
  const versionCheckIntervalMs = Number(
    readFlagValue(argv, "--version-check-interval") ?? process.env.AI_VERSION_CHECK_INTERVAL_MS ?? 6 * 3600_000,
  );
  const intervalMs = Number(readFlagValue(argv, "--interval") ?? process.env.AI_WORKER_INTERVAL_MS ?? 30_000);
  const targetSlug = readFlagValue(argv, "--slug");
  const rawSiteUrl = (readFlagValue(argv, "--site-url") ?? process.env.SITE_URL)?.trim().replace(/\/+$/, "");
  const siteUrl = rawSiteUrl || undefined;
  const workerToken =
    (readFlagValue(argv, "--token") ?? process.env.WORKER_TOKEN)?.trim() || undefined;
  const reviewDryRun = argv.includes("--review-dry-run");
  const reviewLimit = Number(readFlagValue(argv, "--review-limit") ?? process.env.AI_REVIEW_LIMIT ?? 21);
  const reviewOutDir = (readFlagValue(argv, "--review-out") ?? process.env.AI_REVIEW_OUT ?? ".review-cache").trim();
  const rawBuckets = readFlagValue(argv, "--review-buckets") ?? process.env.AI_REVIEW_BUCKETS ?? "";
  const reviewBuckets = rawBuckets
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const forceRecheck = argv.includes("--force-recheck");
  const statusHost = (readFlagValue(argv, "--status-host") ?? process.env.AI_WORKER_STATUS_HOST ?? "127.0.0.1").trim();
  const explicitStatusPort = readFlagValue(argv, "--status-port") ?? process.env.AI_WORKER_STATUS_PORT;
  const defaultStatusPort = once || reviewDryRun ? 0 : 3810;
  const statusPort = explicitStatusPort !== undefined ? Number(explicitStatusPort) : defaultStatusPort;
  const stateDbPath = argv.includes("--no-state-db")
    ? ""
    : (readFlagValue(argv, "--state-db") ?? process.env.AI_WORKER_STATE_DB ?? "data/worker-state.sqlite").trim();
  const summaryLocales = parseSummaryLocalesConfig(
    readFlagValue(argv, "--summary-locales") ?? process.env.WORKER_SUMMARY_LOCALES,
  );

  return workerConfigSchema.parse({
    once,
    discover,
    discoverLimit,
    summarizeLimit,
    baidu,
    baiduLimit,
    checkBaidu,
    baiduCheckIntervalMs,
    versionCheckIntervalMs,
    intervalMs,
    dryRun,
    targetSlug,
    siteUrl,
    workerToken,
    reviewDryRun,
    reviewLimit,
    reviewOutDir,
    reviewBuckets,
    forceRecheck,
    statusHost,
    statusPort,
    stateDbPath,
    summaryLocales,
  });
}
