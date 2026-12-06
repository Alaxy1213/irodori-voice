/**
 * 验证「按站点记忆音色」：同一个 reply，site 不同应该用不同音色。
 *   node tools/test-site-voice.js <port> <extId>
 */
const PORT = process.argv[2] || 9340;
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
        }, 120000);
      });
    };
    ws.onopen = () => resolve({ send, close: () => ws.close() });
    ws.onerror = () => reject(new Error('ws error'));
  });
}

const EXPR = `(async () => {
  const call = (m) => new Promise((r) => chrome.runtime.sendMessage(m, r));
  const out = {};

  // 给两个站点配不同音色
  await call({ type: 'settings:set', patch: { siteVoices: {
    gemini:   { voiceMode: 'legacy', voice: 'albion' },
    deepseek: { voiceMode: 'legacy', voice: 'taihou' }
  }}});

  const REPLY = '<caption_ja>落ち着いた声で、淡々と、話す。</caption_ja><text_ja>テストです。</text_ja><text_zh>测试。</text_zh>';

  const g = await call({ type: 'tts', site: 'gemini', reply: REPLY });
  out.gemini = g.ok ? { voice: g.voice, label: g.label, sec: g.seconds } : 'ERR ' + g.error;

  const d = await call({ type: 'tts', site: 'deepseek', reply: REPLY });
  out.deepseek = d.ok ? { voice: d.voice, label: d.label, sec: d.seconds } : 'ERR ' + d.error;

  // 读回，确认落盘
  const s = await call({ type: 'settings:get' });
  out.saved = s.settings.siteVoices;

  // 换 moear 只影响 deepseek，gemini 应该还是 albion
  await call({ type: 'settings:set', patch: { siteVoices: {
    gemini:   { voiceMode: 'legacy', voice: 'albion' },
    deepseek: { voiceMode: 'moear', moearVoice: 'al-ship-10000-ja', moearName: '测试角色' }
  }}});
  const g2 = await call({ type: 'tts', site: 'gemini', reply: REPLY });
  out.geminiAfterDsChange = g2.ok ? { voice: g2.voice, label: g2.label } : 'ERR ' + g2.error;

  // 清理
  await call({ type: 'settings:set', patch: { siteVoices: {} } });
  return JSON.stringify(out, null, 2);
})()`;

(async () => {
  let targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  let page = targets.find((t) => (t.url || '').includes('popup.html'));

  if (!page) {
    const info = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json());
    const bws = await connect(info.webSocketDebuggerUrl);
    await bws.send('Target.createTarget', { url: `chrome-extension://${EXT_ID}/popup.html` });
    bws.close();
    await sleep(2000);
    targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    page = targets.find((t) => (t.url || '').includes('popup.html'));
  }
  if (!page) throw new Error('没有 popup 页面');

  const p = await connect(page.webSocketDebuggerUrl);
  const res = await p.send('Runtime.evaluate', {
    expression: EXPR,
    awaitPromise: true,
    returnByValue: true
  });
  if (res.exceptionDetails) {
    console.error('异常:', JSON.stringify(res.exceptionDetails, null, 2).slice(0, 600));
    process.exit(1);
  }
  console.log(res.result.value);
  p.close();
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
