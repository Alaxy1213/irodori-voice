/**
 * 验证 offscreen 播放链路：在扩展页面里合成一句，再让后台播放。
 *   node tools/test-offscreen.js <port> <extId>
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

const EXPR = `(async () => {
  const call = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (res) => r(res)));
  const t = await call({
    type: 'tts',
    reply: '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja><text_ja>再生テストです。聞こえていますか？</text_ja><text_zh>这是播放测试，听得到吗？</text_zh>'
  });
  if (!t || !t.ok) return JSON.stringify({ stage: 'tts', error: t && t.error });
  const p = await call({ type: 'play', audio: t.audio, mime: t.mime, rate: 1, volume: 0.35 });
  return JSON.stringify({
    stage: 'play',
    zh: t.zh,
    seconds: t.seconds,
    b64Len: t.audio.length,
    play: p
  });
})()`;

(async () => {
  const info = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json());
  const bws = await connect(info.webSocketDebuggerUrl);
  const url = `chrome-extension://${EXT_ID}/popup.html`;
  const created = await bws.send('Target.createTarget', { url });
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
