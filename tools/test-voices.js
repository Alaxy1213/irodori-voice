/**
 * 音色库悬浮窗测试：node tools/test-voices.js <port> <extId>
 * 验证：目录加载、卡片渲染、筛选、选择写回 siteVoices。
 */
const PORT = process.argv[2] || 9337;
const EXT = process.argv[3];
if (!EXT) throw new Error('需要扩展 ID');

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
        }, 30000);
      });
    };
    ws.onopen = () => resolve({ send, close: () => ws.close() });
    ws.onerror = () => reject(new Error('ws error'));
  });
}

async function evalIn(c, expr) {
  const r = await c.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}

(async () => {
  const info = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json());
  const bws = await connect(info.webSocketDebuggerUrl);
  const created = await bws.send('Target.createTarget', {
    url: `chrome-extension://${EXT}/voices.html`
  });
  bws.close();
  await sleep(2500);

  const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const page = targets.find((t) => (t.url || '').includes('voices.html'));
  if (!page) throw new Error('voices.html 没打开');
  const c = await connect(page.webSocketDebuggerUrl);

  const out = {};

  // 1) 基本渲染
  out.basic = await evalIn(c, `JSON.stringify({
    subtitle: document.getElementById('subtitle').textContent,
    cards: document.querySelectorAll('.card').length,
    groups: document.querySelectorAll('.group-title').length,
    factionOpts: document.getElementById('filterFaction').options.length,
    rarityOpts: document.getElementById('filterRarity').options.length,
    hullOpts: document.getElementById('filterHull').options.length
  })`);

  // 2) 搜索筛选
  out.search = await evalIn(c, `(() => {
    const s = document.getElementById('search');
    s.value = '信浓';
    s.dispatchEvent(new Event('input', { bubbles: true }));
    return JSON.stringify({ cards: document.querySelectorAll('.card').length,
      subtitle: document.getElementById('subtitle').textContent });
  })()`);

  // 3) 阵营筛选（清空搜索后选“重樱”）
  out.faction = await evalIn(c, `(() => {
    const s = document.getElementById('search'); s.value=''; s.dispatchEvent(new Event('input',{bubbles:true}));
    const f = document.getElementById('filterFaction');
    const opt = [...f.options].find(o=>o.value==='重樱');
    if(!opt) return JSON.stringify({error:'没有重樱选项'});
    f.value='重樱'; f.dispatchEvent(new Event('change',{bubbles:true}));
    return JSON.stringify({ cards: document.querySelectorAll('.card').length,
      groups: document.querySelectorAll('.group-title').length,
      subtitle: document.getElementById('subtitle').textContent });
  })()`);

  // 4) 重置 + 点选一个音色，验证写回
  out.pick = await evalIn(c, `(async () => {
    document.getElementById('resetBtn').click();
    await new Promise(r=>setTimeout(r,100));
    const card = document.querySelector('.card');
    if(!card) return JSON.stringify({error:'无卡片'});
    const title = card.title;
    card.click();
    await new Promise(r=>setTimeout(r,300));
    const res = await chrome.runtime.sendMessage({type:'settings:get'});
    const sv = (res.settings.siteVoices||{}).gemini||{};
    return JSON.stringify({ clicked: title, voiceMode: sv.voiceMode,
      moearVoice: sv.moearVoice, moearName: sv.moearName,
      selected: document.querySelectorAll('.card.sel').length,
      pickedBar: document.getElementById('pickedBar').textContent });
  })()`);

  console.log(JSON.stringify(out, null, 2));
  c.close();
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
