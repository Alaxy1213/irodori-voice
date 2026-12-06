/** 用真实 storage 数据复现主 Chrome 的 SW 错误（独立 Chrome，不碰主浏览器） */
const { spawn } = require('child_process');
const path = require('path');
const PORT = 9341;
const CHROME = 'C://Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = 'G://ChromeExtensions//GeminiIrodori//.diag-profile';
const EXT = 'G://ChromeExtensions//GeminiIrodori';
const EXTID = 'anlljgnilkpihbaicpdffojabookbchc';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0; const pending = new Map(); const events = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
      else if (m.method) events.push(m);
    };
    const send = (method, params = {}) => { const id = ++seq; return new Promise((res, rej) => { pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); } }, 15000); }); };
    ws.onopen = () => resolve({ send, close: () => ws.close(), events });
    ws.onerror = () => reject(new Error('ws error'));
  });
}
async function waitPort() { for (let i = 0; i < 60; i++) { try { return await fetch(`http://127.0.0.1:${PORT}/json/version`).then(r => r.json()); } catch {} await sleep(250); } throw new Error('CDP not ready'); }
const targets = () => fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json());

(async () => {
  const chrome = spawn(CHROME, [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`, '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', 'about:blank'], { stdio: 'ignore' });
  const stop = () => { try { chrome.kill(); } catch {} try { require('child_process').execSync(`taskkill /PID ${chrome.pid} /T /F >nul 2>&1`); } catch {} };
  process.on('exit', stop);
  const info = await waitPort();
  const bws = await connect(info.webSocketDebuggerUrl);
  const loaded = await bws.send('Extensions.loadUnpacked', { path: EXT });
  bws.close();
  console.log('loaded extension id:', loaded.id);
  await sleep(3000);
  const list = await targets();
  const sw = list.find(t => t.type === 'service_worker' && t.url && t.url.includes(EXTID));
  if (!sw) { console.log('SW target not found. targets:', list.map(t => `${t.type}:${(t.url||'').slice(-45)}`).join(' | ')); stop(); return; }
  console.log('SW target:', sw.url);
  const c = await connect(sw.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Log.enable');
  await sleep(500);

  // 打开 popup 发消息
  await fetch(`http://127.0.0.1:${PORT}/json/new?chrome-extension://${EXTID}/popup.html`, { method: 'PUT' });
  await sleep(1500);
  const popup = (await targets()).find(t => (t.url||'').includes('popup.html'));
  const pc = await connect(popup.webSocketDebuggerUrl);
  await pc.send('Runtime.enable');
  const evalIn = async (expr) => { const r = await pc.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); return r; };

  // 读真实设置，确认 storage 被带过来了
  await evalIn(`chrome.runtime.sendMessage({type:'settings:get'},r=>console.log('REAL SETTINGS', JSON.stringify({enabled:r.settings.enabled, voiceMode:r.settings.voiceMode, deepseekVoice:r.settings.siteVoices&&r.settings.siteVoices.deepseek&&r.settings.siteVoices.deepseek.moearVoice})))`);
  await sleep(500);
  // 触发 DeepSeek 站点 TTS（用真实配置）
  await evalIn(`chrome.runtime.sendMessage({type:'tts',site:'deepseek',reply:'<caption_ja>明るく話す。</caption_ja><text_ja>おかえりなさい。</text_ja><text_zh>欢迎回来。</text_zh>'},r=>console.log('REAL TTS', r&&r.ok, !!(r&&r.audio), r&&r.error))`);
  await sleep(1500);
  // 播放
  await evalIn(`chrome.runtime.sendMessage({type:'play',audio:'',mime:'audio/wav'},r=>console.log('PLAY', r&&r.ok, r&&r.error))`);
  await sleep(800);

  console.log('\n=== popup console ===');
  for (const e of pc.events) if (e.method === 'Runtime.consoleAPICalled') console.log('POPUP', e.params.args.map(a => a.value || a.description || '').join(' '));
  console.log('\n=== SW errors ===');
  let found = 0;
  for (const e of c.events) {
    if (e.method === 'Runtime.exceptionThrown') { found++; console.log('SW EXCEPTION:', JSON.stringify(e.params.exceptionDetails).slice(0, 1200)); }
    if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') { found++; console.log('SW LOG ERROR:', e.params.entry.text, '|', e.params.entry.url || ''); }
  }
  if (!found) console.log('(未捕获到异常)');
  stop(); process.exit(0);
})().catch(e => { console.error('诊断失败:', e.message); process.exit(1); });
