/**
 * 卸载再装一遍扩展，让改动生效，然后刷新 Gemini 页面。
 *   node tools/reload-ext.js <port> <extId> [path]
 */
const PORT = process.argv[2] || 9335;
const EXT_ID = process.argv[3];
const EXT_PATH = process.argv[4] || 'G:\\ChromeExtensions\\GeminiIrodori';

if (!EXT_ID) {
  console.error('用法: node tools/reload-ext.js <port> <extId> [path]');
  process.exit(1);
}

function browserCdp(wsUrl, calls) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let i = 0;
    const results = [];
    const timer = setTimeout(() => reject(new Error('timeout')), 40000);

    const next = () => {
      if (i >= calls.length) {
        clearTimeout(timer);
        ws.close();
        resolve(results);
        return;
      }
      const { method, params } = calls[i];
      ws.send(JSON.stringify({ id: i + 1, method, params: params || {} }));
    };

    ws.onopen = next;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (typeof msg.id !== 'number') return;
      results.push(msg.error ? { error: msg.error } : msg.result);
      i += 1;
      next();
    };
    ws.onerror = () => reject(new Error('ws error'));
  });
}

(async () => {
  const info = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json());
  const results = await browserCdp(info.webSocketDebuggerUrl, [
    { method: 'Extensions.uninstall', params: { id: EXT_ID } },
    { method: 'Extensions.loadUnpacked', params: { path: EXT_PATH } }
  ]);
  console.log('uninstall:', JSON.stringify(results[0]));
  console.log('load:', JSON.stringify(results[1]));

  // 刷新 gemini 页面，让新的 content script 注入
  if (process.env.KEEP_PAGE === '1') {
    console.log('KEEP_PAGE=1，保留页面（模拟扩展更新后没刷新）');
    return;
  }

  const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const page = targets.find((t) => t.type === 'page' && (t.url || '').includes('gemini.google.com'));
  if (page) {
    await fetch(`http://127.0.0.1:${PORT}/json/close/${page.id}`).catch(() => {});
    console.log('已关闭旧页面，稍后重新打开');
  }

  const created = await browserCdp(info.webSocketDebuggerUrl, [
    { method: 'Target.createTarget', params: { url: 'https://gemini.google.com/app' } }
  ]);
  console.log('new target:', JSON.stringify(created[0]));
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
