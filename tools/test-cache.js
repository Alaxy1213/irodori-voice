/**
 * 验证语音缓存：连发两次同一段台词，第二次应命中缓存（cached:true，且快）。
 *   node tools/test-cache.js <port> <extId>
 */
const PORT = process.argv[2] || 9336;
const EXT_ID = process.argv[3];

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
        }, 40000);
      });
    };
    ws.onopen = () => resolve({ send, close: () => ws.close() });
    ws.onerror = () => reject(new Error('ws error'));
  });
}

const REPLY =
  '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
  '<text_ja>キャッシュの再生テストです。二回目は早いはずです。</text_ja>' +
  '<text_zh>缓存播放测试。第二次应该很快。</text_zh>';

const EXPR = `(async () => {
  const call = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (res) => r(res)));
  const before = await call({ type: 'cache:count' });
  await call({ type: 'cache:clear' });

  const t0 = Date.now();
  const a = await call({ type: 'tts', reply: ${JSON.stringify(REPLY)}, site: 'deepseek' });
  const ms1 = Date.now() - t0;
  if (!a || !a.ok) return JSON.stringify({ stage: 'first', error: a && a.error });

  const t1 = Date.now();
  const b = await call({ type: 'tts', reply: ${JSON.stringify(REPLY)}, site: 'deepseek' });
  const ms2 = Date.now() - t1;
  if (!b || !b.ok) return JSON.stringify({ stage: 'second', error: b && b.error });

  // 换个台词，应该 miss
  const other = ${JSON.stringify(REPLY)}.replace('二回目', '別の文');
  const c = await call({ type: 'tts', reply: other, site: 'deepseek' });

  const after = await call({ type: 'cache:count' });
  return JSON.stringify({
    first: { ms: ms1, cached: !!a.cached, b64Len: (a.audio || '').length },
    second: { ms: ms2, cached: !!b.cached, b64Len: (b.audio || '').length },
    secondFaster: ms2 < ms1,
    otherCached: !!c.cached,
    cacheBefore: before.count,
    cacheAfter: after.count
  });
})()`;

(async () => {
  const info = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json());
  const bws = await connect(info.webSocketDebuggerUrl);
  const created = await bws.send('Target.createTarget', {
    url: `chrome-extension://${EXT_ID}/popup.html`
  });
  bws.close();
  await sleep(1800);

  const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const page = targets.find((t) => (t.url || '').includes('popup.html'));
  if (!page) throw new Error('popup 页面没开起来');

  const p = await connect(page.webSocketDebuggerUrl);
  const res = await p.send('Runtime.evaluate', {
    expression: EXPR,
    awaitPromise: true,
    returnByValue: true
  });
  if (res.exceptionDetails) {
    console.error('异常:', JSON.stringify(res.exceptionDetails, null, 2));
    process.exit(1);
  }
  console.log(res.result.value);
  p.close();
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
