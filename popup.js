/* Irodori Voice —— popup 控制台 */

const $ = (id) => document.getElementById(id);

const LEGACY_NAMES = {
  albion: '阿尔比恩',
  taihou: '大凤',
  shinano: '信浓',
  brest: '布雷斯特',
  jinshi: '金狮'
};

const FALLBACK_VOICES = ['albion', 'taihou', 'shinano', 'brest', 'jinshi'];

const DEFAULT_HINT =
  '⟦VOICE⟧ 下面三行是格式示例，不是要你复述的内容。请按我的问题回答，' +
  '只输出这三段，每个标签都必须闭合，标签之外不要任何文字、寒暄、解释或 Markdown：' +
  '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
  '<text_ja>おかえりなさい、指揮官。</text_ja>' +
  '<text_zh>欢迎回来，指挥官。</text_zh>';

// DeepSeek 的 markdown 渲染器可能吞掉 <caption_ja> 这类未知标签，所以用行标版
const DEFAULT_HINT_DS =
  '⟦VOICE⟧ 下面三行是格式示例，不是要你复述的内容。请按我的问题回答，' +
  '只输出这三行，每行以固定词开头，不要任何其他文字、寒暄、解释或 Markdown：\n' +
  '情绪描述：明るく弾んだ声で、早口に、話す。\n' +
  '台词：おかえりなさい、指揮官。\n' +
  '翻译：欢迎回来，指挥官。';

let S = null;
let V = null; // 当前站点的音色配置（siteVoices[activeSite] + 顶层默认的回退）
let catalog = [];
let catalogById = new Map();
let catalogLoading = false;
let activeSite = 'gemini';

/**
 * 每个站点各记一套音色：siteVoices[site]。没配过的字段回退到顶层默认值，
 * 这样第一次在 DeepSeek 上打开时会继承你原来的全局设置。
 */
function loadVoice() {
  const per = (S.siteVoices && S.siteVoices[activeSite]) || {};
  const pick = (k, fb) => (per[k] !== undefined ? per[k] : fb);
  V = {
    voiceMode: pick('voiceMode', S.voiceMode) || 'legacy',
    voice: pick('voice', S.voice) || 'albion',
    moearVoice: pick('moearVoice', S.moearVoice) || '',
    moearName: pick('moearName', S.moearName) || '',
    refWav: pick('refWav', S.refWav) || '',
    refStart: pick('refStart', S.refStart),
    refEnd: pick('refEnd', S.refEnd)
  };
}

/** 只写当前站点的音色，不碰另一个站点 */
async function saveVoice(patch) {
  Object.assign(V, patch);
  const next = { ...(S.siteVoices || {}), [activeSite]: { ...V } };
  const res = await send({ type: 'settings:set', patch: { siteVoices: next } });
  if (res.ok) S = res.settings;
  return res;
}

function hintKey() {
  // Google AI 页和 DeepSeek 一样用行标版（markdown 会吃掉未知标签）
  return activeSite === 'gemini' ? 'hintText' : 'hintTextDs';
}

function hintDefault() {
  return activeSite === 'gemini' ? DEFAULT_HINT : DEFAULT_HINT_DS;
}

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(res || { ok: false, error: '后台无响应' });
      }
    });
  });
}

function diag(text) {
  const el = $('diag');
  el.hidden = false;
  el.textContent = text;
}

function numOrNull(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/* ------------------------------------------------------------------ 渲染 */

function fillLegacyVoices(voices) {
  const sel = $('voice');
  const current = V.voice || 'albion';
  const list = [...new Set([...FALLBACK_VOICES, ...(voices || [])])];
  if (!list.includes(current)) list.unshift(current);

  sel.innerHTML = '';
  for (const v of list) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = LEGACY_NAMES[v] ? `${LEGACY_NAMES[v]} · ${v}` : v;
    sel.appendChild(opt);
  }
  sel.value = current;
}

function renderMode() {
  const mode = V.voiceMode || 'legacy';
  document.querySelectorAll('#modeTabs button').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  document.querySelectorAll('.pane').forEach((p) => {
    p.hidden = p.dataset.pane !== mode;
  });
  if (mode === 'moear' && !catalog.length && !catalogLoading) loadCatalog(false);
}

function fill() {
  $('enabled').checked = !!S.enabled;
  $('formatEnabled').checked = !!S.formatEnabled;
  $('zhOnly').checked = !!S.zhOnly;
  $('autoPlay').checked = !!S.autoPlay;
  // 语速滑块已移除（语速由模型在回复里给出）；后台默认值保留作兜底。
  // 元素可能不存在（旧缓存），所有访问都要保护。
  if ($('rate')) {
    $('rate').value = String(S.playbackRate ?? 1);
    $('rateVal').textContent = Number(S.playbackRate ?? 1).toFixed(2) + '×';
  }
  if ($('synthSpeed')) {
    $('synthSpeed').value = String(S.synthSpeed ?? 1);
    $('synthSpeedVal').textContent = Number(S.synthSpeed ?? 1).toFixed(2) + '×';
  }
  if ($('endpoint')) $('endpoint').value = S.endpoint || 'http://127.0.0.1:7860';

  // 提示词按站点分开：Gemini 用标签版，DeepSeek / Google AI 用行标版
  $('hint').value = S[hintKey()] || hintDefault();
  const siteLabel = activeSite === 'deepseek' ? 'DeepSeek' : activeSite === 'google' ? 'Google AI' : 'Gemini';
  const siteEl = $('hintSite');
  if (siteEl) siteEl.textContent = ' · ' + siteLabel;

  fillLegacyVoices(FALLBACK_VOICES);
  renderMode();

  const badge = $('siteBadge');
  if (badge) {
    badge.textContent = siteLabel;
    badge.dataset.site = activeSite;
  }

  $('refPath').textContent = V.refWav || '未选择参考音频';
  $('refStart').value = V.refStart == null ? '' : String(V.refStart);
  $('refEnd').value = V.refEnd == null ? '' : String(V.refEnd);

  if (V.moearVoice) {
    $('moearPicked').textContent = `已选：${V.moearName || V.moearVoice}（${V.moearVoice}）`;
  }
}

async function save(patch) {
  const res = await send({ type: 'settings:set', patch });
  if (res.ok) S = res.settings;
  return res;
}

/* --------------------------------------------------------------- 音色库 */

async function loadCatalog(force) {
  if (catalogLoading) return;
  catalogLoading = true;
  $('moearCount').textContent = '加载音色目录…';

  const res = await send({ type: 'catalog', force: !!force });
  catalogLoading = false;

  if (!res.ok) {
    $('moearCount').textContent = res.error || '加载失败';
    return;
  }
  catalog = res.voices || [];
  catalogById = new Map(catalog.map((v) => [v.id, v]));
  renderShortlist();
}

/** 从 id 列表取出音色详情（按列表顺序），过滤掉目录里已不存在的 */
function voicesFromIds(ids) {
  const out = [];
  for (const id of ids || []) {
    const v = catalogById.get(id);
    if (v) out.push(v);
  }
  return out;
}

/** 渲染「收藏」+「最近使用」两个分区 */
function renderShortlist() {
  const box = $('voiceShortlist');
  box.innerHTML = '';

  const favs = voicesFromIds(S.favVoices);
  const recents = voicesFromIds(S.recentVoices).filter((v) => !favs.some((f) => f.id === v.id));

  if (!catalog.length) {
    box.textContent = '音色目录未加载，点上方「刷新列表」重试。';
    $('moearCount').textContent = '';
    return;
  }

  const frag = document.createDocumentFragment();
  if (favs.length) {
    frag.appendChild(sectionTitle('★ 收藏', favs.length));
    const g = document.createElement('div');
    g.className = 'voice-list';
    favs.forEach((v) => g.appendChild(shortRow(v)));
    frag.appendChild(g);
  }
  if (recents.length) {
    frag.appendChild(sectionTitle('最近使用', recents.length));
    const g = document.createElement('div');
    g.className = 'voice-list';
    recents.forEach((v) => g.appendChild(shortRow(v)));
    frag.appendChild(g);
  }
  if (!favs.length && !recents.length) {
    const hint = document.createElement('div');
    hint.className = 'short-empty';
    hint.textContent = '还没有收藏或最近使用的音色。打开完整音色库挑一个吧。';
    frag.appendChild(hint);
  }
  box.appendChild(frag);

  $('moearCount').textContent = `音色库共 ${catalog.length} 个 · 收藏 ${favs.length} · 最近 ${recents.length}`;
}

function sectionTitle(text, count) {
  const t = document.createElement('div');
  t.className = 'short-title';
  t.textContent = `${text}（${count}）`;
  return t;
}

/** 收藏/最近列表里的一行：头像 + 名字 + 星标；点行=选用，点星标=取消收藏 */
function shortRow(v) {
  const row = document.createElement('div');
  row.className = 'voice-item short' + (v.id === V.moearVoice ? ' sel' : '');
  row.title = `${v.name_zh || v.id} · ${v.id}`;

  if (v.avatar) {
    const img = document.createElement('img');
    img.src = v.avatar;
    img.loading = 'lazy';
    img.alt = '';
    img.addEventListener('error', () => img.remove());
    row.appendChild(img);
  }

  const name = document.createElement('div');
  name.className = 'vi-name';
  name.textContent = v.name_zh || v.id;
  row.appendChild(name);

  const meta = document.createElement('div');
  meta.className = 'vi-meta';
  meta.textContent = [v.rarity, v.faction].filter(Boolean).join(' · ');
  row.appendChild(meta);

  // 星标：收藏状态 / 点击切换
  const star = document.createElement('button');
  star.type = 'button';
  star.className = 'fav-star' + ((S.favVoices || []).includes(v.id) ? ' on' : '');
  star.textContent = (S.favVoices || []).includes(v.id) ? '★' : '☆';
  star.title = star.textContent === '★' ? '取消收藏' : '收藏';
  star.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    const res = await send({ type: 'voice:fav', id: v.id });
    if (res.ok) {
      S.favVoices = res.favVoices;
      renderShortlist();
    }
  });
  row.appendChild(star);

  row.addEventListener('click', () => pickMoear(v));
  return row;
}

async function pickMoear(v) {
  V.moearVoice = v.id;
  V.moearName = v.name_zh || v.id;
  await saveVoice({ moearVoice: v.id, moearName: V.moearName });
  // 记入最近使用
  const use = await send({ type: 'voice:use', id: v.id });
  if (use.ok) S.recentVoices = use.recentVoices;
  const extra = [v.rarity, v.hull_type].filter(Boolean).join(' · ');
  $('moearPicked').textContent = `已选：${v.name_zh || v.id}${extra ? '（' + extra + '）' : ''}`;
  renderShortlist();
}

/* ----------------------------------------------------------------- 克隆 */

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      resolve(s.includes(',') ? s.split(',')[1] : s);
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

async function handleRefFile(file) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) {
    diag('参考音频太大（' + (file.size / 1024 / 1024).toFixed(1) + 'MB），限制 12MB。\n建议剪 10–30 秒。');
    return;
  }

  const btn = $('refPick');
  btn.disabled = true;
  btn.textContent = '上传中…';

  try {
    const b64 = await fileToBase64(file);
    const res = await send({ type: 'upload-ref', data: b64, name: file.name, mime: file.type });
    if (!res.ok) {
      diag('上传失败：' + (res.error || '未知错误'));
      return;
    }
    V.refWav = res.path;
    await saveVoice({ refWav: res.path });
    $('refPath').textContent = res.path;
    diag(`已上传：${res.name}（${(res.size / 1024).toFixed(0)} KB）\n服务端路径：\n${res.path}`);
  } catch (err) {
    diag('上传失败：' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '选择参考音频…';
    $('refFile').value = '';
  }
}

/* ------------------------------------------------------------------- 绑定 */

function bind() {
  const toggles = [
    ['enabled', 'enabled'],
    ['formatEnabled', 'formatEnabled'],
    ['zhOnly', 'zhOnly'],
    ['autoPlay', 'autoPlay']
  ];
  for (const [id, key] of toggles) {
    $(id).addEventListener('change', () => save({ [key]: $(id).checked }));
  }

  document.querySelectorAll('#modeTabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      V.voiceMode = btn.dataset.mode;
      saveVoice({ voiceMode: V.voiceMode });
      renderMode();
    });
  });

  $('voice').addEventListener('change', () => {
    V.voice = $('voice').value;
    saveVoice({ voice: V.voice });
  });

  $('openVoices').addEventListener('click', async () => {
    // 把当前站点传给悬浮窗：它是独立 window，自己 query active tab 只会拿到
    // voices.html，识别不出站点，音色会存错槽位。
    const res = await send({ type: 'open-voices', site: activeSite });
    if (!res.ok) alert('打开音色库失败：' + (res.error || '未知错误'));
    else window.close(); // 让出空间给大窗口
  });

  $('refPick').addEventListener('click', () => $('refFile').click());
  $('refFile').addEventListener('change', () => {
    const file = $('refFile').files && $('refFile').files[0];
    if (file) handleRefFile(file);
  });

  $('refStart').addEventListener('change', () => {
    const v = numOrNull($('refStart').value);
    V.refStart = v;
    saveVoice({ refStart: v });
  });
  $('refEnd').addEventListener('change', () => {
    const v = numOrNull($('refEnd').value);
    V.refEnd = v;
    saveVoice({ refEnd: v });
  });

  if ($('rate')) {
    $('rate').addEventListener('input', () => {
      const v = Number($('rate').value);
      $('rateVal').textContent = v.toFixed(2) + '×';
      save({ playbackRate: v });
    });
  }
  if ($('synthSpeed')) {
    $('synthSpeed').addEventListener('input', () => {
      const v = Number($('synthSpeed').value);
      $('synthSpeedVal').textContent = v.toFixed(2) + '×';
      save({ synthSpeed: v });
    });
  }

  $('hint').addEventListener('change', () => save({ [hintKey()]: $('hint').value }));
  $('resetHint').addEventListener('click', () => {
    $('hint').value = hintDefault();
    save({ [hintKey()]: hintDefault() });
  });

  $('refresh').addEventListener('click', async (e) => {
    e.preventDefault();
    if (V.voiceMode === 'moear') await loadCatalog(true);
    checkHealth(true);
  });

  // TTS 服务地址：本机默认 127.0.0.1；另一台电脑可指向这台电脑的局域网地址
  $('endpointSave').addEventListener('click', async (e) => {
    e.preventDefault();
    const raw = $('endpoint').value.trim();
    const endpoint = /^https?:\/\/[^\s]+$/i.test(raw) ? raw.replace(/\/+$/, '') : '';
    if (!endpoint) {
      $('svc-text').textContent = '地址格式不对，要像 http://192.168.1.10:7860 这样';
      $('dot').className = 'dot bad';
      return;
    }
    // 先用这个地址探活，通了才写进设置（避免存一个连不上的地址）
    $('svc-text').textContent = '正在连接 ' + endpoint + ' …';
    const probeRes = await send({ type: 'health', endpoint });
    if (!probeRes.ok) {
      $('svc-text').textContent = '连接失败：' + (probeRes.error || '未知错误') + ' · ' + endpoint;
      $('dot').className = 'dot bad';
      return;
    }
    await save({ endpoint });
    // 地址换了，音色目录要重新拉（不同服务的音色列表可能不同）
    catalog = [];
    checkHealth(true);
  });

  $('test').addEventListener('click', testVoice);
  $('probe').addEventListener('click', probe);
  $('sidebar').addEventListener('click', async () => {
    const res = await send({ type: 'open-side-window', width: 460 });
    if (res.ok) window.close();
  });
  $('open').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://gemini.google.com/app' });
  });
}

/* ------------------------------------------------------------------ 健康 */

async function checkHealth(refreshVoices = false) {
  $('dot').className = 'dot';
  $('svc-text').textContent = '正在检查本地服务…';

  const res = await send({ type: 'health' });
  if (res.ok) {
    $('dot').className = 'dot ok';
    const parts = [
      res.endpoint,
      `${res.device}/${res.precision}`,
      res.loaded ? '已加载' : '未加载',
      `经典 ${res.voices.length}`,
      `音色库 ${res.moearVoiceCount}`
    ];
    $('svc-text').textContent = parts.join(' · ');
    fillLegacyVoices(res.voices);
  } else {
    $('dot').className = 'dot bad';
    $('svc-text').textContent = (res.error || '连接失败') + ' · ' + res.endpoint;
    fillLegacyVoices(FALLBACK_VOICES);
  }
  if (refreshVoices && S?.voiceMode === 'moear' && !catalog.length) {
    loadCatalog(false);
  }
}

/* -------------------------------------------------------------------- 测试 */

async function testVoice() {
  const btn = $('test');
  btn.disabled = true;
  btn.textContent = '合成中…';
  const started = Date.now();

  const res = await send({
    type: 'tts',
    site: activeSite,
    reply:
      '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
      '<text_ja>指揮官、おかえりなさい！</text_ja>' +
      '<text_zh>指挥官，欢迎回来！</text_zh>'
  });

  btn.disabled = false;
  btn.textContent = '测试朗读';

  if (!res.ok) {
    diag('测试失败：\n' + (res.error || '未知错误'));
    return;
  }

  diag(
    `成功（${Date.now() - started}ms）\n中文：${res.zh}\n日语：${res.ja}\n` +
      `情绪：${res.caption}\n音色：${res.label || res.voice} · ${res.seconds}s`
  );

  if (res.audio) {
    const played = await send({
      type: 'play',
      audio: res.audio,
      mime: res.mime,
      rate: 1,
      volume: 0.8
    });
    if (!played || !played.ok) {
      diag('合成成功，但播放失败：' + ((played && played.error) || '未知'));
    }
  }
}

/* ------------------------------------------------------------------- 诊断 */

async function probe() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs && tabs[0];
  if (!tab) {
    diag('拿不到当前标签页');
    return;
  }
  if (
    !/^https:\/\/gemini\.google\.com\//.test(tab.url || '') &&
    !/^https:\/\/chat\.deepseek\.com\//.test(tab.url || '') &&
    !/^https:\/\/www\.google\.com\/search\?/.test(tab.url || '')
  ) {
    diag('当前标签页不是 Gemini / DeepSeek / Google AI 模式页面\n\n请在这些页面打开对话，再点诊断。');
    return;
  }
  chrome.tabs.sendMessage(tab.id, { type: 'probe' }, (res) => {
    if (chrome.runtime.lastError) {
      diag('内容脚本没有响应：\n' + chrome.runtime.lastError.message + '\n\n刷新一下页面再试。');
      return;
    }
    if (!res) {
      diag('内容脚本返回空');
      return;
    }
    diag(JSON.stringify(res, null, 2));
  });
}

/* -------------------------------------------------------------------- init */

async function detectSite() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = (tabs && tabs[0] && tabs[0].url) || '';
    if (/^https:\/\/chat\.deepseek\.com\//.test(url)) return 'deepseek';
    if (/^https:\/\/www\.google\.com\/search\?/.test(url) && /[?&]udm=(48|50)(&|$)/.test(url)) return 'google';
    return 'gemini';
  } catch {
    return 'gemini';
  }
}

(async function init() {
  activeSite = await detectSite();

  const res = await send({ type: 'settings:get' });
  if (res.ok) {
    S = res.settings;
  } else {
    S = {
      voiceMode: 'legacy',
      voice: 'albion',
      siteVoices: {},
      playbackRate: 1,
      synthSpeed: 1,
      hintText: DEFAULT_HINT,
      hintTextDs: DEFAULT_HINT_DS
    };
  }
  loadVoice();
  fill();
  bind();
  checkHealth();
})();
