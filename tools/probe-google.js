/** 探测 Google 搜索 AI 页的 DOM 结构（独立 Chrome，不碰主浏览器） */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const PORT = 9347;
const CHROME = 'C://Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(__dirname, '..', '.probe-google');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0; const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
    };
    const send = (method, params = {}) => { const id = ++seq; return new Promise((res, rej) => { pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (pending.has(id)) { pending.delete(id); res(null); } }, 15000); }); };
    ws.onopen = () => resolve({ send, close: () => ws.close() });
    ws.onerror = () => reject(new Error('ws error'));
  });
}
async function waitPort() { for (let i = 0; i < 60; i++) { try { return await fetch(`http://127.0.0.1:${PORT}/json/version`).then(r => r.json()); } catch {} await sleep(250); } throw new Error('CDP not ready'); }
const targets = () => fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json());

(async () => {
  try { if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
  const chrome = spawn(CHROME, [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
  const stop = () => { try { chrome.kill(); } catch {} try { require('child_process').execSync(`taskkill /PID ${chrome.pid} /T /F >nul 2>&1`); } catch {} };
  process.on('exit', stop);
  const info = await waitPort();
  const bws = await connect(info.webSocketDebuggerUrl);
  // AI Mode 通常是 udm=48
  await bws.send('Target.createTarget', { url: 'https://www.google.com/search?q=%E4%BA%BA%E7%94%9F%E5%B0%B1%E5%83%8F%E4%B8%80%E5%9C%BA%E6%B2%A1%E6%9C%89%E5%89%A7%E6%9C%AC%E7%9A%84%E5%8D%B3%E5%85%B4%E6%BC%94%E5%87%BA&udm=48' });
  bws.close();
  await sleep(8000);
  const list = await targets();
  const page = list.find(t => t.type === 'page' && (t.url || '').includes('google.com/search'));
  if (!page) { console.log('未找到 Google 搜索页。targets:', list.map(t => `${t.type}:${(t.url||'').slice(0,60)}`).join(' | ')); stop(); return; }
  const c = await connect(page.webSocketDebuggerUrl);
  const ev = async (expr) => { const r = await c.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r && r.exceptionDetails) return 'ERR: ' + JSON.stringify(r.exceptionDetails).slice(0,200); return r && r.result && r.result.value; };

  console.log('URL:', await ev('location.href'));
  console.log('TITLE:', await ev('document.title'));
  console.log('\n=== 输入框候选 ===');
  console.log(await ev(`JSON.stringify([...document.querySelectorAll('textarea, input[type=text], [contenteditable=true]')].filter(e=>e.offsetParent!==null).slice(0,15).map(e=>({tag:e.tagName,name:e.name||'',ph:e.placeholder||'',aria:e.getAttribute('aria-label')||'',role:e.getAttribute('role')||'',cls:(e.className&&e.className.toString().slice(0,80))||''})))`));
  console.log('\n=== 按钮候选（aria-label / 可见文本） ===');
  console.log(await ev(`JSON.stringify([...document.querySelectorAll('button,[role=button]')].filter(e=>e.offsetParent!==null).slice(0,40).map(e=>({tag:e.tagName,aria:e.getAttribute('aria-label')||'',txt:(e.innerText||'').trim().slice(0,25),cls:(e.className&&e.className.toString().slice(0,60))||''})))`));
  console.log('\n=== 可能的回复容器（含长文本的 div） ===');
  console.log(await ev(`JSON.stringify([...document.querySelectorAll('div')].filter(e=>e.offsetParent!==null && (e.innerText||'').length>60 && (e.innerText||'').length<3000).slice(0,20).map(e=>({tag:e.tagName,cls:(e.className&&e.className.toString().slice(0,100))||'',len:(e.innerText||'').length,txt:(e.innerText||'').trim().slice(0,50)})))`));
  console.log('\n=== 是否出现三段式标记 ===');
  console.log(await ev(`JSON.stringify({hasCaption:document.body.innerText.includes('caption_ja'),hasTextJa:document.body.innerText.includes('text_ja'),aiModeTab:[...document.querySelectorAll('*')].filter(e=>(e.innerText||'').trim()==='AI模式'||(e.innerText||'').trim()==='AI 模式').length})`));
  stop(); process.exit(0);
})().catch(e => { console.error('失败:', e.message); process.exit(1); });
