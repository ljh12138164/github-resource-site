const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpick-electron-cdp-'));
const sampleFile = path.join(tmpDir, 'sample-pkg.dmg');
fs.writeFileSync(sampleFile, 'hello-xunlei-cdp');
app.setPath('userData', path.join(tmpDir, 'userdata'));

const server = http.createServer((req, res) => {
  if (req.url === '/share' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        share_url: 'https://pan.xunlei.com/s/VsmokeTest123',
        pass_code: '9x8y',
      }),
    );
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html>
    <html><body>
      <input id="file" type="file" />
      <button id="shareBtn" onclick="fetch('/share', { method: 'POST' })">创建链接</button>
    </body></html>`);
});

app.whenReady().then(async () => {
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const win = new BrowserWindow({
      width: 1180,
      height: 780,
      show: false,
      webPreferences: {
        partition: 'persist:xunlei-pan',
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    await win.loadURL(baseUrl);
    const dbg = win.webContents.debugger;
    dbg.attach('1.3');
    assert.equal(dbg.isAttached(), true);

    const events = [];
    let shareReqId = null;
    const shareLoaded = new Promise((resolve) => {
      dbg.on('message', (_event, method, params) => {
        events.push(method);
        if (
          method === 'Network.requestWillBeSent' &&
          params?.request?.url?.endsWith('/share')
        ) {
          shareReqId = params.requestId;
        }
        if (
          method === 'Network.loadingFinished' &&
          params?.requestId === shareReqId
        ) {
          resolve(shareReqId);
        }
      });
    });

    await dbg.sendCommand('Runtime.enable');
    await dbg.sendCommand('DOM.enable');
    await dbg.sendCommand('Network.enable');

    // Verify Runtime.evaluate works even when BrowserWindow is hidden (show: false)
    const evalRes = await dbg.sendCommand('Runtime.evaluate', {
      expression: `(() => {
        const btn = document.getElementById('shareBtn');
        const rect = btn.getBoundingClientRect();
        return { text: btn.textContent, width: rect.width, height: rect.height };
      })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    assert.equal(evalRes.result.value.text, '创建链接');
    assert.ok(
      evalRes.result.value.width > 10,
      'hidden BrowserWindow must still compute layout width',
    );

    // Verify DOM.getDocument + DOM.querySelector + DOM.setFileInputFiles
    const doc = await dbg.sendCommand('DOM.getDocument', { depth: -1 });
    const q = await dbg.sendCommand('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector: 'input#file[type="file"]',
    });
    assert.ok(q.nodeId > 0);
    await dbg.sendCommand('DOM.setFileInputFiles', {
      nodeId: q.nodeId,
      files: [sampleFile],
    });
    const fileCheck = await dbg.sendCommand('Runtime.evaluate', {
      expression: `document.getElementById('file').files[0]?.name`,
      returnByValue: true,
    });
    assert.equal(fileCheck.result.value, 'sample-pkg.dmg');

    // Verify Network events + Network.getResponseBody capture POST /share JSON
    await dbg.sendCommand('Runtime.evaluate', {
      expression: `document.getElementById('shareBtn').click()`,
      returnByValue: true,
    });
    const capturedReqId = await Promise.race([
      shareLoaded,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Network share capture timeout')), 5000),
      ),
    ]);
    const bodyRes = await dbg.sendCommand('Network.getResponseBody', {
      requestId: capturedReqId,
    });
    const parsedShare = JSON.parse(bodyRes.body);
    assert.equal(
      parsedShare.share_url,
      'https://pan.xunlei.com/s/VsmokeTest123',
    );
    assert.equal(parsedShare.pass_code, '9x8y');

    // Verify Runtime.executionContextCreated fired
    assert.ok(events.includes('Runtime.executionContextCreated'));

    // Verify clean detach & re-attach on the exact same BrowserWindow
    dbg.detach();
    assert.equal(dbg.isAttached(), false);
    dbg.attach('1.3');
    assert.equal(dbg.isAttached(), true);
    await dbg.sendCommand('Runtime.enable');
    const evalAgain = await dbg.sendCommand('Runtime.evaluate', {
      expression: `21 * 2`,
      returnByValue: true,
    });
    assert.equal(evalAgain.result.value, 42);
    dbg.detach();

    console.log(
      'ELECTRON_CDP_SMOKE_OK',
      JSON.stringify({
        eventsCount: events.length,
        fileBound: fileCheck.result.value,
        shareUrl: parsedShare.share_url,
        reattachEval: evalAgain.result.value,
      }),
    );

    win.destroy();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    app.exit(0);
  } catch (err) {
    console.error('ELECTRON_CDP_SMOKE_FAIL', err);
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    app.exit(1);
  }
});
