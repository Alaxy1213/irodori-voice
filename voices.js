/* 音色库悬浮窗：搜索 + 阵营/稀有度/型号筛选 + 头像网格 + 选择写回 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const send = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(res || { ok: false, error: '后台无响应' });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });

  let S = null;
  let activeSite = 'gemini';
  let V = {};
  let catalog = [];

  // ---- 初始化 ----
  async function init() {
    activeSite = await detectSite();
    const res = await send({ type: 'settings:get' });
    if (res.ok) S = res.settings;
    loadVoice();

    const cat = await send({ type: 'catalog' });
    if (!cat.ok) {
      $('subtitle').textContent = '音色目录加载失败：' + (cat.error || '未知错误');
      return;
    }
    catalog = cat.voices || [];
    $('subtitle').textContent = `${catalog.length} 个音色 · 三个条件可叠加筛选${cat.cached ? ' · 缓存' : ''}`;

    fillFilters();
    bindEvents();
    render();
  }

  async function detectSite() {
    // 悬浮窗是独立 window，chrome.tabs.query(active+currentWindow) 只会拿到
    // voices.html 自己，识别不出真正站点——所以 background 打开时把站点写进
    // URL(?site=)，这里优先读它。下面的 tab 探测只作兜底（例如直接打开本页）。
    const fromUrl = new URLSearchParams(location.search).get('site');
    if (['gemini', 'deepseek', 'google', 'chat'].includes(fromUrl)) return fromUrl;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = (tabs && tabs[0] && tabs[0].url) || '';
      if (/^https:\/\/chat\.deepseek\.com\//.test(url)) return 'deepseek';
      // Google AI 模式：和 popup.js 的 detectSite 保持一致，
      // 否则悬浮窗里选的音色会存到 gemini 槽位，Google 站点不生效。
      if (/^https:\/\/www\.google\.com\/search\?/.test(url) && /[?&]udm=(48|50)(&|$)/.test(url)) {
        return 'google';
      }
    } catch {}
    return 'gemini';
  }

  function loadVoice() {
    const per = (S && S.siteVoices && S.siteVoices[activeSite]) || {};
    const pick = (k, fb) => (per[k] !== undefined ? per[k] : fb);
    V = {
      voiceMode: pick('voiceMode', S && S.voiceMode) || 'legacy',
      moearVoice: pick('moearVoice', S && S.moearVoice) || '',
      moearName: pick('moearName', S && S.moearName) || ''
    };
  }

  async function saveChoice(v) {
    V.voiceMode = 'moear';
    V.moearVoice = v.id;
    V.moearName = v.name_zh || v.id;
    const per = (S && S.siteVoices && S.siteVoices[activeSite]) || {};
    const merged = { ...per, ...V };
    const next = { ...((S && S.siteVoices) || {}), [activeSite]: merged };
    const res = await send({ type: 'settings:set', patch: { siteVoices: next } });
    if (res.ok) S = res.settings;
    // 记入最近使用（popup 的「最近使用」分区读取这个列表）
    if (res.ok) {
      const use = await send({ type: 'voice:use', id: v.id });
      if (use.ok && use.recentVoices) S.recentVoices = use.recentVoices;
    }
    return res;
  }

  /** 确认音色后关闭悬浮窗；优先用 windows API，兜底 window.close() */
  async function closeSelf() {
    try {
      const w = await chrome.windows.getCurrent();
      if (w && w.id != null) {
        await chrome.windows.remove(w.id);
        return;
      }
    } catch {}
    try { window.close(); } catch {}
  }

  // ---- 筛选下拉 ----
  function uniqueSorted(field) {
    const set = new Set();
    catalog.forEach((v) => {
      const val = v[field];
      if (val) set.add(val);
    });
    return [...set].sort((a, b) => String(a).localeCompare(String(b), 'zh-CN'));
  }

  function fillSelect(el, values) {
    values.forEach((val) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val;
      el.appendChild(opt);
    });
  }

  function fillFilters() {
    fillSelect($('filterFaction'), uniqueSorted('faction'));
    // 稀有度按固定顺序排，观感更好
    const rarityOrder = ['海上传奇', '最高方案', '决战方案', '超稀有', '精锐', '稀有', '普通', '其他'];
    const rarities = uniqueSorted('rarity');
    rarities.sort((a, b) => {
      const ia = rarityOrder.indexOf(a);
      const ib = rarityOrder.indexOf(b);
      if (ia === -1 && ib === -1) return a.localeCompare(b, 'zh-CN');
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
    fillSelect($('filterRarity'), rarities);
    fillSelect($('filterHull'), uniqueSorted('hull_type'));
  }

  // ---- 筛选逻辑 ----
  function filtered() {
    const q = $('search').value.trim().toLowerCase();
    const f = $('filterFaction').value;
    const r = $('filterRarity').value;
    const h = $('filterHull').value;
    return catalog.filter((v) => {
      if (f && v.faction !== f) return false;
      if (r && v.rarity !== r) return false;
      if (h && v.hull_type !== h) return false;
      if (q) {
        const hay = [v.name_zh, v.name_ja, v.name_en, v.id, v.faction, v.hull_type, v.rarity]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  // ---- 渲染 ----
  function render() {
    const list = filtered();
    const grid = $('grid');
    grid.innerHTML = '';
    $('empty').hidden = list.length > 0;

    // 已选提示
    const siteLabel = activeSite === 'chat' ? '直接对话' : activeSite === 'deepseek' ? 'DeepSeek' : activeSite === 'google' ? 'Google AI' : 'Gemini';
    const picked = catalog.find((v) => v.id === V.moearVoice);
    $('pickedBar').innerHTML = picked
      ? `当前站点（<b>${siteLabel}</b>）已选：<b>${esc(picked.name_zh || picked.id)}</b> · ${esc(picked.id)}`
      : `当前站点（<b>${siteLabel}</b>）尚未选择音色，点下方角色即可设置`;

    // 按阵营分组
    const groups = new Map();
    list.forEach((v) => {
      const key = v.faction || '未分类';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v);
    });
    // 按 catalog 里 factions 的顺序分组，观感与 Irodori 一致
    const order = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN'));

    const frag = document.createDocumentFragment();
    order.forEach((gname) => {
      const items = groups.get(gname);
      const title = document.createElement('div');
      title.className = 'group-title';
      title.textContent = gname;
      const cnt = document.createElement('span');
      cnt.className = 'count';
      cnt.textContent = `${items.length}`;
      title.appendChild(cnt);
      frag.appendChild(title);

      const cards = document.createElement('div');
      cards.className = 'cards';
      items.forEach((v) => cards.appendChild(makeCard(v)));
      frag.appendChild(cards);
    });
    grid.appendChild(frag);

    $('subtitle').textContent =
      `${catalog.length} 个音色 · 当前显示 ${list.length} 个` +
      (list.length !== catalog.length ? ` · 三个条件可叠加筛选` : '');
  }

  function makeCard(v) {
    const card = document.createElement('div');
    card.className = 'card' + (v.id === V.moearVoice ? ' sel' : '');
    card.title = `点选即确认音色 · ${v.name_zh || v.id} · ${v.id}`;

    // 收藏星标：点星标只切换收藏，不触发确认、不关闭窗口
    const faved = ((S && S.favVoices) || []).includes(v.id);
    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'card-star' + (faved ? ' on' : '');
    star.textContent = faved ? '★' : '☆';
    star.title = faved ? '取消收藏' : '收藏';
    star.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const res = await send({ type: 'voice:fav', id: v.id });
      if (res.ok) {
        S.favVoices = res.favVoices;
        star.classList.toggle('on', res.faved);
        star.textContent = res.faved ? '★' : '☆';
        star.title = res.faved ? '取消收藏' : '收藏';
      }
    });
    card.appendChild(star);

    if (v.avatar) {
      const img = document.createElement('img');
      img.className = 'avatar';
      img.src = v.avatar;
      img.loading = 'lazy';
      img.alt = '';
      img.addEventListener('error', () => {
        const ph = document.createElement('div');
        ph.className = 'avatar-ph';
        ph.textContent = '?';
        img.replaceWith(ph);
      });
      card.appendChild(img);
    } else {
      const ph = document.createElement('div');
      ph.className = 'avatar-ph';
      ph.textContent = '?';
      card.appendChild(ph);
    }

    const info = document.createElement('div');
    info.className = 'info';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = v.name_zh || v.id;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = [v.rarity, v.faction, v.hull_type].filter(Boolean).join(' · ');
    const ja = document.createElement('div');
    ja.className = 'name-ja';
    ja.textContent = v.name_ja || v.name_en || '';
    info.append(name, meta, ja);
    card.appendChild(info);

    card.addEventListener('click', async () => {
      const res = await saveChoice(v);
      if (res.ok) {
        V.moearVoice = v.id;
        V.moearName = v.name_zh || v.id;
        // 点头像/卡片 = 确认音色，直接关闭完整音色库悬浮窗
        await closeSelf();
      } else {
        alert('保存失败：' + (res.error || '未知错误'));
      }
    });
    return card;
  }

  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  }

  function bindEvents() {
    $('search').addEventListener('input', render);
    ['filterFaction', 'filterRarity', 'filterHull'].forEach((id) =>
      $(id).addEventListener('change', render)
    );
    $('resetBtn').addEventListener('click', () => {
      $('search').value = '';
      $('filterFaction').value = '';
      $('filterRarity').value = '';
      $('filterHull').value = '';
      render();
    });
    $('closeBtn').addEventListener('click', () => closeSelf());
  }

  init();
})();
