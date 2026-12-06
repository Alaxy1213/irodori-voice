/**
 * 用 CDP 的 Extensions.loadUnpacked 把扩展装进测试用的 Chrome 实例。
 * （Chrome 137+ 移除了 --load-extension，这是官方给自动化留的口子）
 *
 *   node tools/load-ext.js [port] [path]
 */
const PORT = process.argv[2] || 9335;
const EXT_PATH = process.argv[3] || 'G:\\ChromeExtensions\\GeminiIrodori';

function cdp(wsUrl, method, params) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('timeout waiting for ' + method));
    }, 30000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params: params || {} }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('websocket error'));
    };
  });
}

(async () => {
  const info = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json());
  console.log('browser:', info.Browser);
  const res = await cdp(info.webSocketDebuggerUrl, 'Extensions.loadUnpacked', { path: EXT_PATH });
  console.log('loaded:', JSON.stringify(res, null, 2));
  const id = res && res.id;
  if (id) {
    console.log('\n扩展 ID:', id);
    console.log('打开:', `chrome-extension://${id}/popup.html`);
  }
})();
