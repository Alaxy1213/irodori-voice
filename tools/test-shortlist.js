/**
 * 自包含测试：收藏 / 最近使用 / 点选即确认并关闭。
 *
 * 它会启动一个独立的临时 profile Chrome（不会碰用户主 Chrome），
 * 通过 CDP 装载扩展，跑完测试后只结束自己启动的进程。
 *
 *   node tools/test-shortlist.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 9337;
const EXT_PATH = 'G:\\ChromeExtensions\\GeminiIrodori';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = path.join(EXT_PATH, '.test-profile-shortlist');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanupProfile() {
  try {
    if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true });
  } catch {}
  try { fs.mkdirSync(PROFILE, { recursive: true }); } catch {}
}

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
    ws.onerror = () => reject(new Error('ws error: ' + wsUrl));
  });
}

async function evalIn(c, expr) {
  const r = await c.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true
  });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
}

async function waitPort() {
  for (let i = 0; i < 60; i++) {
    try {
      const info = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json());
      return info;
    } catch {}
    await sleep(250);
  }
  throw new Error('CDP 端口未就绪');
}

async function targets() {
  return fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
}

(async () => {
  cleanupProfile();
  let chrome = spawn(
    CHROME,
    [
      `--user-data-dir=${PROFILE}`,
      `--remote-debugging-port=${PORT}`,
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      'about:blank'
    ],
    { stdio: 'ignore' }
  );
  const stopChrome = () => {
    try { chrome.kill(); } catch {}
    // Windows 上补一刀，严格限定到本次启动的 PID
    try { require('child_process').execSync(`taskkill /PID ${chrome.pid} /T /F >nul 2>&1`); } catch {}
  };
  process.on('exit', stopChrome);

  const info = await waitPort();
  console.log('browser:', info.Browser);
  const bws = await connect(info.webSocketDebuggerUrl);
  const loaded = await bws.send('Extensions.loadUnpacked', { path: EXT_PATH });
  const ext = loaded && loaded.id;
  if (!ext) throw new Error('扩展装载失败: ' + JSON.stringify(loaded));
  console.log('extension id:', ext);
  bws.close();

  // 打开 popup.html（用于验证短列表）与 voices.html（用于验证星标/关闭）
  const pTarget = await fetch(
    `http://127.0.0.1:${PORT}/json/new?chrome-extension://${ext}/popup.html`,
    { method: 'PUT' }
  ).then((r) => r.json()).catch(() => null);
  await sleep(1500);

  const out = {};

  // 0) 先清掉旧的收藏/最近，避免历史状态干扰
  console.log('step 0: reset');
  {
    const list = await targets();
    const p = list.find((t) => (t.url || '').includes('popup.html'));
    if (!p) throw new Error('popup.html 未打开');
    const pc = await connect(p.webSocketDebuggerUrl);
    out.reset = await evalIn(pc, `(async () => {
      const s = await chrome.runtime.sendMessage({type:'settings:get'});
      await chrome.runtime.sendMessage({type:'settings:set', patch:{favVoices:[], recentVoices:[]}});
      return JSON.stringify({beforeFav:(s.settings.favVoices||[]).length, beforeRecent:(s.settings.recentVoices||[]).length});
    })()`);
    pc.close();
  }

  // 1) popup：预置 2 个收藏 + 3 个最近，验证两个分区渲染
  console.log('step 1: preset fav/recent');
  {
    const list = await targets();
    const p = list.find((t) => (t.url || '').includes('popup.html'));
    const pc = await connect(p.webSocketDebuggerUrl);
    out.shortlist = await evalIn(pc, `(async () => {
      const cat = await chrome.runtime.sendMessage({type:'catalog'});
      const s = await chrome.runtime.sendMessage({type:'settings:get'});
      const ids = (cat.voices||[]).slice(0,5).map(v=>v.id);
      if (ids.length < 5) return JSON.stringify({error:'目录音色不足'});
      const sv = (s.settings.siteVoices||{}).gemini||{};
      await chrome.runtime.sendMessage({type:'settings:set', patch:{
        favVoices:[ids[0],ids[1]], recentVoices:[ids[2],ids[3],ids[4]],
        siteVoices:{...(s.settings.siteVoices||{}), gemini:{...sv, voiceMode:'moear'}}
      }});
      return JSON.stringify({ids});
    })()`);
    // 通过 CDP reload，避免在 eval 内 reload 把执行上下文销毁导致超时
    await pc.send('Page.reload', { ignoreCache: false });
    pc.close();
    await sleep(1800);
    const list2 = await targets();
    const p2 = list2.find((t) => (t.url || '').includes('popup.html'));
    const pc2 = await connect(p2.webSocketDebuggerUrl);
    out.shortlistDom = await evalIn(pc2, `JSON.stringify({
      titles: [...document.querySelectorAll('.short-title')].map(e=>e.textContent),
      rows: document.querySelectorAll('.voice-item.short').length,
      favStarsOn: document.querySelectorAll('.fav-star.on').length,
      count: document.getElementById('moearCount').textContent
    })`);

    // 2) popup 星标切换：点第一个最近行的星标，它应进入收藏
    out.popupStar = await evalIn(pc2, `(async () => {
      const rows = [...document.querySelectorAll('.voice-item.short')];
      const target = rows.find(r=>{
        const st=r.querySelector('.fav-star'); return st && st.textContent==='☆';
      });
      if(!target) return JSON.stringify({error:'没有可收藏的行'});
      const name = target.querySelector('.vi-name').textContent;
      target.querySelector('.fav-star').click();
      await new Promise(r=>setTimeout(r,400));
      const s = await chrome.runtime.sendMessage({type:'settings:get'});
      return JSON.stringify({clicked:name, favCount:(s.settings.favVoices||[]).length,
        titles:[...document.querySelectorAll('.short-title')].map(e=>e.textContent)});
    })()`);
    pc2.close();
  }

  // 3) voices.html：星标切换不关闭窗口；点头像确认并关闭窗口
  console.log('step 3: voices star + pick');
  {
    // 用 newWindow 创建一个独立窗口，和生产里 chrome.windows.create(type:'popup') 行为一致；
    // 否则 voices.html 会和 CDP 的 browser target 同窗，关闭它会导致整个浏览器退出。
    const bw2 = await connect(info.webSocketDebuggerUrl);
    await bw2.send('Target.createTarget', {
      url: `chrome-extension://${ext}/voices.html`,
      newWindow: true
    });
    bw2.close();
    await sleep(2200);
    let list = await targets();
    let v = list.find((t) => (t.url || '').includes('voices.html'));
    if (!v) throw new Error('voices.html 未打开');
    const vc = await connect(v.webSocketDebuggerUrl);

    out.voicesStar = await evalIn(vc, `(async () => {
      const card = document.querySelector('.card');
      const star = card.querySelector('.card-star');
      const before = star.textContent;
      star.click();
      await new Promise(r=>setTimeout(r,400));
      const s = await chrome.runtime.sendMessage({type:'settings:get'});
      return JSON.stringify({before, after:star.textContent, stillOpen:!!document.getElementById('grid'),
        favCount:(s.settings.favVoices||[]).length});
    })()`);

    // 记录点选前窗口数量
    list = await targets();
    const windowsBefore = list.filter((t) => (t.url || '').includes('voices.html')).length;

    // 不在页面内 await 点击后的延时：点击会关闭窗口，销毁页面 timer 导致 evaluate 超时
    out.voicesPick = await evalIn(vc, `(() => {
      const card = [...document.querySelectorAll('.card')].find(c=>!c.classList.contains('sel')) || document.querySelector('.card');
      const title = card.title;
      card.click();
      return JSON.stringify({clicked:title});
    })()`);
    vc.close();

    await sleep(900);
    list = await targets();
    const voicesAfter = list.filter((t) => (t.url || '').includes('voices.html'));
    out.voicesClosed = JSON.stringify({ windowsBefore, windowsAfter: voicesAfter.length });

    // 从 popup 页读取写回结果
    const p = list.find((t) => (t.url || '').includes('popup.html'));
    if (p) {
      const pc = await connect(p.webSocketDebuggerUrl);
      out.afterPick = await evalIn(pc, `(async () => {
        const s = await chrome.runtime.sendMessage({type:'settings:get'});
        const sv = (s.settings.siteVoices||{}).gemini||{};
        return JSON.stringify({voiceMode:sv.voiceMode, moearVoice:sv.moearVoice, moearName:sv.moearName,
          recentCount:(s.settings.recentVoices||[]).length});
      })()`);
      pc.close();
    }
  }

  console.log(JSON.stringify(out, null, 2));
  stopChrome();
  process.exit(0);
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
