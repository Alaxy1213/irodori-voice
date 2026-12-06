/**
 * 捕获 Service Worker 启动期错误：先开 Target.setAutoAttach，再加载扩展。
 *   node tools/diagnose-startup.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const PORT = 9343;
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EXT = 'G:\\ChromeExtensions\\GeminiIrodori';
const PROFILE = path.join(EXT, '.test-profile-startup');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const events = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      } else {
        events.push(m); // 所有事件（含 sessionId）
      }
    };
    const send = (method, params = {}, sessionId) => {
      const id = ++seq;
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        const msg = { id, method, params };
        if (sessionId) msg.sessionId = sessionId;
        ws.send(JSON.stringify(msg));
        setTimeout(() => { if (pending.has(id)) { pending.delete(id); res(null); } }, 8000);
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

(async () => {
  try { if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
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
  const c = await connect(info.webSocketDebuggerUrl);
  // 关键：在加载扩展前就开自动挂接，SW 一启动就 attach 上
  await c.send('Target.setAutoAttach', {
    autoAttach: true, waitForDebuggerOnStart: false, flatten: true
  });
  await sleep(300);
  const loaded = await c.send('Extensions.loadUnpacked', { path: EXT });
  console.log('extension id:', loaded && loaded.id);
  await sleep(4000);

  // 对所有已 attach 的 session 开启 Runtime/Log 并重新读取早期错误
  const attached = c.events.filter((e) => e.method === 'Target.attachedToTarget');
  console.log('attached sessions:', attached.length);
  for (const a of attached) {
    const sid = a.params.sessionId;
    const ti = a.params.targetInfo;
    if (ti.type !== 'service_worker') continue;
    console.log('SW session:', ti.url);
    await c.send('Runtime.enable', {}, sid);
    await c.send('Log.enable', {}, sid);
    await c.send('Runtime.evaluate', { expression: '1+1' }, sid); // 触发一次以刷新
  }
  await sleep(1500);

  console.log('\n=== 捕获到的错误 ===');
  let found = 0;
  for (const e of c.events) {
    const t = e.params && e.params.targetInfo;
    if (e.method === 'Runtime.exceptionThrown') {
      found++;
      const d = e.params.exceptionDetails;
      console.log(`[${e.sessionId ? 'session' : 'browser'}] EXCEPTION:`,
        (d.exception && d.exception.description) || d.text, '|',
        d.url || '', 'line', d.lineNumber);
    }
    if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') {
      found++;
      console.log(`[${e.sessionId ? 'session' : 'browser'}] LOG ERROR:`,
        e.params.entry.text, '|', e.params.entry.url || '');
    }
    if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') {
      found++;
      console.log(`[${e.sessionId ? 'session' : 'browser'}] CONSOLE ERROR:`,
        e.params.args.map((x) => x.value || x.description || '').join(' '));
    }
  }
  if (!found) console.log('(未捕获到异常)');
  stop();
  process.exit(0);
})().catch((e) => { console.error('诊断失败:', e.message); process.exit(1); });
