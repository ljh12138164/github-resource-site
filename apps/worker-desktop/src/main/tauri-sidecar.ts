import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { workerSoftwareCreateInput, workerSoftwareListQuery, workerSoftwarePatchInput } from '@openpick/shared/worker';
import { loadWorkerConfig } from '@openpick/worker-core/config';
import { WorkerController } from '@openpick/worker-core/runner';
import { WorkerStateDb } from '@openpick/worker-core/state-db';
import { workerStatus } from '@openpick/worker-core/status';
import type { DesktopApi, DesktopPathsInfo, DesktopStateSnapshot } from '../shared/ipc.ts';
import { createCatalogSoftware, deleteCatalogSoftware, deleteCatalogSoftwarePackage, getCatalogSoftware, inspectGithubRepositoryForAdmin, listCatalogSoftware, updateCatalogSoftware } from './catalog-client.ts';
import { applyLocalWorkerEnv, enrichMacOsPath, getWorkerEnvSummary } from './env.ts';
import { DesktopSettingsStore } from './settings.ts';

const userDataDir = process.argv[2];
if (!userDataDir || !path.isAbsolute(userDataDir)) throw new Error('Expected an absolute application data directory');
const packaged = process.argv[3] === 'packaged';
const appVersion = process.argv[4] ?? '';
applyLocalWorkerEnv();
enrichMacOsPath();
// Stdout is reserved for the length-independent JSON-line protocol. Worker
// logs remain in the status history, with ordinary CLI diagnostics on stderr.
console.log = console.error.bind(console);

const configuredDb = process.env.AI_WORKER_STATE_DB?.trim();
const paths: DesktopPathsInfo = {
  userDataDir,
  stateDbPath: configuredDb && path.isAbsolute(configuredDb) ? configuredDb : path.join(userDataDir, 'worker-state.sqlite'),
  reviewCacheDir: path.join(userDataDir, 'review-cache'),
  isPackaged: packaged,
};
const settings = new DesktopSettingsStore(paths.userDataDir);
const controller = new WorkerController();
const sharedDb = await WorkerStateDb.open(paths.stateDbPath).catch(() => null);
if (sharedDb) {
  if (paths.stateDbPath === path.join(userDataDir, 'worker-state.sqlite')) sharedDb.recoverInterruptedSweeps();
  workerStatus.attachStateDb(sharedDb);
}

function snapshot(): DesktopStateSnapshot {
  return { appVersion, platform: process.platform, worker: controller.getState(), settings: settings.get(), env: getWorkerEnvSummary(), paths };
}

async function start(once: boolean) {
  const config = settings.get();
  fs.mkdirSync(paths.reviewCacheDir, { recursive: true });
  await controller.start({
    ...loadWorkerConfig([]),
    once,
    discover: config.discover,
    dryRun: config.dryRun,
    intervalMs: config.intervalMs,
    versionCheckIntervalMs: config.versionCheckIntervalMs,
    statusPort: 0,
    stateDbPath: paths.stateDbPath,
    reviewOutDir: paths.reviewCacheDir,
  }, { sharedStateDb: sharedDb });
}

const exec = promisify(execFile);
const handlers = {
  getState: async () => snapshot(),
  startWorker: () => start(false),
  stopWorker: () => controller.stop(),
  runWorkerOnce: () => start(true),
  updateSettings: async (patch) => settings.update(patch),
  clearLogs: async () => controller.clearLogs(),
  async openExternal(rawUrl) {
    const url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('仅允许打开 HTTP(S) 链接');
    await exec('/usr/bin/open', ['--', url.href]);
  },
  async openPath(rawPath) {
    const target = path.resolve(rawPath);
    if (target === path.resolve(paths.userDataDir)) {
      await exec('/usr/bin/open', ['--', target]);
    } else if (target === path.resolve(paths.stateDbPath) && fs.existsSync(target)) {
      await exec('/usr/bin/open', ['-R', '--', target]);
    } else {
      throw new Error('路径不可用，仅允许打开应用数据目录或定位历史数据库');
    }
  },
  listCatalogSoftware: (query) => listCatalogSoftware(workerSoftwareListQuery.parse(query ?? {})),
  getCatalogSoftware: (id) => getCatalogSoftware(requiredId(id)),
  createCatalogSoftware: (input) => createCatalogSoftware(workerSoftwareCreateInput.parse(input), { rehostMedia: true }),
  updateCatalogSoftware: (id, patch) => updateCatalogSoftware(requiredId(id), workerSoftwarePatchInput.parse(patch), { rehostMedia: true }),
  deleteCatalogSoftware: (id) => deleteCatalogSoftware(requiredId(id)),
  deleteCatalogSoftwarePackage: (id, packageId) => deleteCatalogSoftwarePackage(requiredId(id), requiredId(packageId)),
  inspectGithubRepository: (rawRepo) => inspectGithubRepositoryForAdmin(rawRepo),
} satisfies Omit<DesktopApi, 'onStateChange'>;

function requiredId(id: number): number {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('无效记录 ID');
  return id;
}

const restartMode = process.argv[5] ?? 'settings';
const autoStart = restartMode === 'resume' || (restartMode === 'settings' && settings.get().autoStartWorker);
if (autoStart && (process.env.SITE_URL || process.env.DATABASE_URL)) await start(false);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  workerStatus.markActiveSweepStopped();
  const timeout = setTimeout(() => process.exit(1), 8_000);
  timeout.unref();
  try {
    await controller.stop();
  } finally {
    controller.dispose();
    if (sharedDb) workerStatus.closeStateDb();
    process.exit(0);
  }
}

function reply(id: number, value: { result?: unknown; error?: string }) {
  process.stdout.write(`OPENPICK1 ${JSON.stringify({ id, ...value })}\n`);
}

const catalogMutations = new Set([
  'createCatalogSoftware', 'updateCatalogSoftware', 'deleteCatalogSoftware', 'deleteCatalogSoftwarePackage',
]);
let catalogMutationActive = false;
async function dispatch(id: number, method: string, args: unknown[]) {
  const catalogMutation = catalogMutations.has(method);
  if (catalogMutation && catalogMutationActive) {
    reply(id, { error: 'A catalog change is already in progress. Refresh and verify its result before retrying.' });
    return;
  }
  if (catalogMutation) catalogMutationActive = true;
  try {
    const fn = handlers[method as keyof typeof handlers] as (...values: unknown[]) => Promise<unknown>;
    reply(id, { result: (await fn(...args)) ?? null });
  } catch (error) {
    reply(id, { error: error instanceof Error ? error.message : 'Desktop operation failed' });
  } finally {
    if (catalogMutation) catalogMutationActive = false;
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
process.once('SIGTERM', () => void shutdown());
input.once('close', () => void shutdown());
for await (const line of input) {
  let frame: { id?: unknown; method?: unknown; args?: unknown[] };
  try {
    frame = JSON.parse(line);
  } catch {
    continue;
  }
  if (!frame || typeof frame.id !== 'number' || !Number.isSafeInteger(frame.id) || frame.id <= 0) continue;
  if (typeof frame.method !== 'string' || !Object.hasOwn(handlers, frame.method) || !Array.isArray(frame.args)) {
    reply(frame.id, { error: 'Unknown desktop operation' });
    continue;
  }
  // A catalog upload may still be waiting for the network; status and lifecycle IPC remain live.
  void dispatch(frame.id, frame.method, frame.args);
}
