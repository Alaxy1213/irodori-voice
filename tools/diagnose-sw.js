/**
 * 诊断 Service Worker 运行时错误：启动临时 Chrome 加载扩展，捕获异常并触发各类消息。
 *   node tools/diagnose-sw.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 9337;
const EXT_PATH = 'G:\\ChromeExtensions\\GeminiIrodori';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(EXT_PATH, '.test-profile-diag');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const events = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      } else if (msg.method) {
        events.push(msg);
      }
    };
    const send = (method, params = {}) => {
      const id = ++seq;
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        ws.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); }
        }, 15000);
      });
    };
    ws.onopen = () => resolve({ send, close: () => ws.close(), events });
    ws.onerror = () => reject(new Error('ws error'));
  });
}

async function waitPort() {
  for (let i = 0; i < 60; i++) {
    try { return await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()); } catch {}
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}
const targets = () => fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());

(async () => {
  try { if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, [
    `--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`,
    '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', 'about:blank'
  ], { stdio: 'ignore' });
  const stop = () => {
    try { chrome.kill(); } catch {}
    try { require('child_process').execSync(`taskkill /PID ${chrome.pid} /T /F >nul 2>&1`); } catch {}
  };
  process.on('exit', stop);

  const info = await waitPort();
  const bws = await connect(info.webSocketDebuggerUrl);
  const loaded = await bws.send('Extensions.loadUnpacked', { path: EXT_PATH });
  const ext = loaded.id;
  bws.close();
  console.log('extension:', ext);
  await sleep(2500);

  // 找 Service Worker target
  const list = await targets();
  console.log('targets:', list.map((t) => `${t.type}:${(t.url || '').slice(-40)}`).join(' | '));
  const sw = list.find((t) => t.type === 'service_worker');
  if (!sw) { console.log('没找到 Service Worker target'); stop(); return; }

  const swc = await connect(sw.webSocketDebuggerUrl);
  await swc.send('Runtime.enable');
  await swc.send('Log.enable');
  await sleep(500);

  // 打开 popup 用于发消息
  await fetch(`http://127.0.0.1:${PORT}/json/new?chrome-extension://${ext}/popup.html`, { method: 'PUT' });
  await sleep(1500);
  const popup = (await targets()).find((t) => (t.url || '').includes('popup.html'));
  const pc = await connect(popup.webSocketDebuggerUrl);
  await pc.send('Runtime.enable');
  await pc.send('Log.enable');
  const evalIn = async (c, expr) => {
    const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return { value: r.result.value, exception: r.exceptionDetails && r.exceptionDetails.text };
  };

  const msgs = [
    "chrome.runtime.sendMessage({type:'settings:get'},r=>console.log('settings:get',r&&r.ok,chrome.runtime.lastError&&chrome.runtime.lastError.message))",
    "chrome.runtime.sendMessage({type:'catalog'},r=>console.log('catalog',r&&r.ok,chrome.runtime.lastError&&chrome.runtime.lastError.message))",
    "chrome.runtime.sendMessage({type:'voice:use',id:'test'},r=>console.log('voice:use',r&&r.ok,chrome.runtime.lastError&&chrome.runtime.lastError.message))",
    "chrome.runtime.sendMessage({type:'voice:fav',id:'test'},r=>console.log('voice:fav',r&&r.ok,chrome.runtime.lastError&&chrome.runtime.lastError.message))",
    "chrome.runtime.sendMessage({type:'cache:count'},r=>console.log('cache:count',r&&r.ok,chrome.runtime.lastError&&chrome.runtime.lastError.message))",
    "chrome.runtime.sendMessage({type:'health'},r=>console.log('health',r&&r.ok,chrome.runtime.lastError&&chrome.runtime.lastError.message))",
    "chrome.runtime.sendMessage({type:'tts',site:'deepseek',reply:'<caption_ja>明るく</caption_ja><text_ja>おかえり</text_ja><text_zh>欢迎回来</text_zh>'},r=>console.log('tts',r&&r.ok,!!(r&&r.audio),r&&r.error,chrome.runtime.lastError&&chrome.runtime.lastError.message))",
    "chrome.runtime.sendMessage({type:'cache:clear'},r=>console.log('cache:clear',r&&r.ok,chrome.runtime.lastError&&chrome.runtime.lastError.message))"
  ];
  for (const m of msgs) { await evalIn(pc, m); await sleep(700); }

  console.log('\n=== popup console (via Log/Runtime events) ===');
  // 从 popup 连接里取 console 事件
  for (const e of pc.events) {
    if (e.method === 'Runtime.consoleAPICalled') {
      console.log('POPUP', e.params.args.map((a) => a.value || a.description || '').join(' '));
    }
    if (e.method === 'Runtime.exceptionThrown') {
      console.log('POPUP EXCEPTION', JSON.stringify(e.params.exceptionDetails).slice(0, 500));
    }
  }
  console.log('\n=== service worker exceptions ===');
  let found = 0;
  for (const e of swc.events) {
    if (e.method === 'Runtime.exceptionThrown') {
      found++;
      console.log('SW EXCEPTION:', JSON.stringify(e.params.exceptionDetails).slice(0, 800));
    }
    if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') {
      found++;
      console.log('SW LOG ERROR:', e.params.entry.text, '|', e.params.entry.url || '');
    }
  }
  if (!found) console.log('(未捕获到异常)');

  stop();
  process.exit(0);
})().catch((e) => { console.error('诊断失败:', e.message); process.exit(1); });
