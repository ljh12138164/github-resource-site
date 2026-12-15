import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

assert.ok(process.argv[2], 'Pass the compiled Worker sidecar path');
const data = mkdtempSync(path.join(tmpdir(), 'openpick-transport-'));
const token = 'synthetic-worker-token';
let writes = 0;
let pendingReply;
let uploadStarted;
const arrived = new Promise((resolve) => { uploadStarted = resolve; });
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (request.method === 'PATCH' && request.url === '/api/worker/software/1') {
    writes++;
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    pendingReply = () => response.end(JSON.stringify({ item: { id: 1, name: 'Updated' } }));
    uploadStarted();
  } else {
    response.end(JSON.stringify({ ok: true, items: [], existingSlugs: [], existingRepos: [], tagPool: [], syncPackageTargets: [], missingReadmeTargets: [], summarizeTargets: [] }));
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
writeFileSync(path.join(data, 'desktop-settings.json'), JSON.stringify({ discover: false }));
const child = spawn(path.resolve(process.argv[2]), [data, 'packaged', '1.0.0'], {
  env: { HOME: data, PATH: process.env.PATH, SITE_URL: `http://127.0.0.1:${server.address().port}`, WORKER_TOKEN: token },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const exited = once(child, 'exit');
const watchdog = setTimeout(() => {
  child.kill();
  server.closeAllConnections();
}, 15_000);
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
function send(id, method, ...args) {
  child.stdin.write(JSON.stringify({ id, method, args }) + '\n');
}
async function read(id) {
  const { value } = await lines.next();
  assert.match(value ?? '', /^OPENPICK1 /);
  assert.ok(!value.includes(token));
  const frame = JSON.parse(value.slice('OPENPICK1 '.length));
  assert.equal(frame.id, id);
  return frame;
}
try {
  send(1, 'getState');
  assert.equal((await read(1)).result.worker.running, true);
  send(2, 'updateCatalogSoftware', 1, { name: 'Updated' });
  await arrived;
  // Status IPC stays live even though the catalog write response is still blocked.
  send(3, 'getState');
  assert.equal((await read(3)).result.worker.running, true);
  send(4, 'updateCatalogSoftware', 1, { name: 'Updated' });
  assert.match((await read(4)).error, /already in progress/);
  pendingReply();
  assert.equal((await read(2)).result.item.id, 1);
  assert.equal(writes, 1);
  send(5, 'getState');
  assert.equal((await read(5)).result.worker.running, true);
  child.stdin.end();
  assert.deepEqual(await exited, [0, null]);
  console.log('Worker remained active while delayed catalog RPC was handled once');
} finally {
  clearTimeout(watchdog);
  child.kill();
  server.closeAllConnections();
  server.close();
  rmSync(data, { recursive: true, force: true });
}
