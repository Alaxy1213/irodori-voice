/**
 * 验证扩展内部的三种模式：catalog / legacy / moear / clone / 参考音频上传。
 *   node tools/test-ext-modes.js <port> <extId>
 */
const PORT = process.argv[2] || 9338;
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
  const REPLY = '<caption_ja>落ち着いた声で、淡々と、話す。</caption_ja><text_ja>テストです。</text_ja><text_zh>这是测试。</text_zh>';

  // 1) 音色目录
  const cat = await call({ type: 'catalog' });
  out.catalog = cat.ok ? { count: cat.voices.length, cached: cat.cached } : 'ERR ' + cat.error;

  // 2) 经典
  await call({ type: 'settings:set', patch: { voiceMode: 'legacy', voice: 'taihou' } });
  const a = await call({ type: 'tts', reply: REPLY });
  out.legacy = a.ok ? { voice: a.voice, label: a.label, sec: a.seconds, kb: Math.round((a.audio || '').length / 1024 / 1.4) } : 'ERR ' + a.error;

  // 3) 音色库
  await call({ type: 'settings:set', patch: { voiceMode: 'moear', moearVoice: 'al-ship-10000-ja', moearName: '测试角色' } });
  const b = await call({ type: 'tts', reply: REPLY });
  out.moear = b.ok ? { voice: b.voice, label: b.label, sec: b.seconds } : 'ERR ' + b.error;

  // 4) 参考音频上传（读扩展目录里的测试文件）
  let uploadedPath = '';
  try {
    const buf = await (await fetch(chrome.runtime.getURL('test-ref.flac'))).arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    const up = await call({ type: 'upload-ref', data: btoa(bin), name: 'test-ref.flac', mime: 'audio/flac' });
    out.upload = up.ok ? { path: up.path, kb: Math.round(up.size / 1024) } : 'ERR ' + up.error;
    if (up.ok) uploadedPath = up.path;
  } catch (e) {
    out.upload = 'EXC ' + e.message;
  }

  // 5) 克隆（用刚上传的路径）
  if (uploadedPath) {
    await call({ type: 'settings:set', patch: { voiceMode: 'clone', refWav: uploadedPath } });
    const c = await call({ type: 'tts', reply: REPLY });
    out.clone = c.ok ? { voice: c.voice, label: c.label, sec: c.seconds } : 'ERR ' + c.error;
  } else {
    out.clone = 'SKIP 没有上传路径';
  }

  // 恢复
  await call({
    type: 'settings:set',
    patch: { voiceMode: 'legacy', voice: 'albion', refWav: '', moearVoice: '', moearName: '', refStart: null, refEnd: null }
  });

  return JSON.stringify(out, null, 2);
})()`;

(async () => {
  // 优先复用已经打开的 popup 页面，没有再建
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

  if (!page) throw new Error('没有可用的 popup 页面');

  const p = await connect(page.webSocketDebuggerUrl);
  const res = await p.send('Runtime.evaluate', {
    expression: EXPR,
    awaitPromise: true,
    returnByValue: true
  });
  if (res.exceptionDetails) {
    console.error('异常:', JSON.stringify(res.exceptionDetails, null, 2).slice(0, 800));
    process.exit(1);
  }
  console.log(res.result.value);
  p.close();
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
