/**
 * popup 截图：node tools/shot.js <port> <mode> [out]
 * mode: legacy | moear | clone
 */
const fs = require('fs');
const path = require('path');

const PORT = process.argv[2] || 9338;
const MODE = process.argv[3] || 'legacy';
const OUT = process.argv[4] || `popup-${MODE}.png`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      }
    };
    const send = (method, params = {}) => {
      const id = ++seq;
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            rej(new Error('timeout ' + method));
          }
        }, 30000);
      });
    };
    ws.onopen = () => resolve({ send, close: () => ws.close() });
    ws.onerror = () => reject(new Error('ws error'));
  });
}

(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const page = targets.find((t) => (t.url || '').includes('popup.html'));
  if (!page) throw new Error('popup 页面没开');

  const p = await connect(page.webSocketDebuggerUrl);
  await p.send('Page.enable');
  await p.send('Emulation.setDeviceMetricsOverride', {
    width: 352,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false
  });

  await p.send('Runtime.evaluate', {
    expression: `document.querySelector('#modeTabs button[data-mode="${MODE}"]').click(); 'ok'`,
    awaitPromise: true,
    returnByValue: true
  });

  await sleep(MODE === 'moear' ? 2500 : 900);

  if (MODE === 'moear') {
    await p.send('Runtime.evaluate', {
      expression: `document.querySelector('#moearSearch').value='信浓'; document.querySelector('#moearSearch').dispatchEvent(new Event('input')); 'ok'`,
      awaitPromise: true,
      returnByValue: true
    });
    await sleep(1200);
  }

  const shot = await p.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  const out = path.join(__dirname, '..', OUT);
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('写入', out, (fs.statSync(out).size / 1024).toFixed(0), 'KB');
  p.close();
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
