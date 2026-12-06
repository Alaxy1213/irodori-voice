/**
 * CDP 测试：连到扩展的 service worker，在它自己的上下文里发请求。
 * 这能验证扩展权限下的 fetch 是否被 PNA / CORS 拦住。
 *
 *   node tools/cdp-test.js [port]
 */
const PORT = process.argv[2] || 9333;
const EXT_ID = process.argv[3] || '';

async function list() {
  const resp = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return resp.json();
}

function evaluate(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('timeout'));
    }, 60000);

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true }
        })
      );
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.result && msg.result.exceptionDetails) {
        reject(new Error(JSON.stringify(msg.result.exceptionDetails)));
      } else {
        resolve(msg.result && msg.result.result ? msg.result.result.value : null);
      }
    };
    ws.onerror = (err) => {
      clearTimeout(timer);
      reject(new Error('ws error'));
    };
  });
}

const EXPR = `(async () => {
  const out = { step: [] };
  try {
    const m = chrome.runtime.getManifest();
    out.name = m.name;
    out.version = m.version;
    out.step.push('manifest ok');
  } catch (e) { out.step.push('manifest fail: ' + e); }

  try {
    const r = await fetch('http://127.0.0.1:7860/health');
    const j = await r.json();
    out.health = { status: r.status, loaded: j.loaded, voices: j.voices };
    out.step.push('health ok');
  } catch (e) { out.health = { error: String(e) }; out.step.push('health fail'); }

  try {
    const r = await fetch('http://127.0.0.1:7860/tts/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reply: '<caption_ja>落ち着いた声で、淡々と、話す。</caption_ja><text_ja>通信テストです。</text_ja><text_zh>这是通信测试。</text_zh>',
        voice: 'albion',
        response_format: 'json'
      })
    });
    const j = await r.json();
    out.tts = { status: r.status, zh: j.zh, audio_url: j.audio_url };
    if (j.audio_url) {
      const ar = await fetch('http://127.0.0.1:7860' + j.audio_url);
      const buf = await ar.arrayBuffer();
      out.tts.audioBytes = buf.byteLength;
    }
    out.step.push('tts ok');
  } catch (e) { out.tts = { error: String(e) }; out.step.push('tts fail'); }

  return JSON.stringify(out, null, 2);
})()`;

(async () => {
  const targets = await list();
  const sw = targets.find(
    (t) =>
      t.type === 'service_worker' &&
      /background\.js/.test(t.url) &&
      (!EXT_ID || t.url.includes(EXT_ID))
  );
  if (!sw) {
    console.error('没有找到扩展的 service worker，目标列表：');
    targets.forEach((t) => console.error(' ', t.type, t.url));
    process.exit(1);
  }
  console.log('SW:', sw.url);
  const result = await evaluate(sw.webSocketDebuggerUrl, EXPR);
  console.log(result);
})();
