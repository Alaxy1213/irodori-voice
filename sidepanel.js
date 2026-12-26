/**
 * Side Panel 对话界面（v2.2）。
 * - 对话页顶部快速切换条：LLM / 角色 / 声音 + DeepSeek 思考开关
 * - 计费条：峰谷时段 + 本轮对话累计 token/费用
 * - 消息操作：重新生成、编辑重发、重播、思考过程折叠、单条 token/费用
 * - 设置页三栏目：LLM / 角色（含格式）/ 声音（含 TTS）
 */

const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((resolve) => {
  try { chrome.runtime.sendMessage(msg, resolve); }
  catch (err) { resolve({ ok: false, error: String(err && err.message ? err.message : err) }); }
});

let S = null;
let busy = false;
let catalog = { voices: [] };

const C = () => globalThis.IrodoriChat;

function setStatus(text, ok = false) {
  const el = $('status');
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = text;
  el.className = 'status' + (ok ? ' ok' : '');
}
function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function fmtMoney(n) {
  if (n === null || n === undefined) return '';
  return '¥' + Number(n).toFixed(4);
}
function fmtTokens(n) {
  if (!n) return '0';
  return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
}

function legacyVoices() { return (C() && C().LEGACY_VOICES) || []; }
function charName() {
  const c = (S.characterCards || []).find((x) => x.id === S.activeCharacterId);
  return c ? c.name : '默认';
}
function chatVoice() {
  const per = (S.siteVoices && S.siteVoices.chat) || {};
  return {
    voiceMode: per.voiceMode !== undefined ? per.voiceMode : (S.voiceMode || 'legacy'),
    voice: per.voice !== undefined ? per.voice : (S.voice || 'albion'),
    moearVoice: per.moearVoice !== undefined ? per.moearVoice : (S.moearVoice || ''),
    moearName: per.moearName !== undefined ? per.moearName : (S.moearName || ''),
    refWav: per.refWav !== undefined ? per.refWav : (S.refWav || ''),
    refStart: per.refStart !== undefined ? per.refStart : S.refStart,
    refEnd: per.refEnd !== undefined ? per.refEnd : S.refEnd
  };
}
async function setChatVoice(patch) {
  const next = { ...chatVoice(), ...patch };
  const siteVoices = { ...(S.siteVoices || {}), chat: next };
  const res = await send({ type: 'settings:set', patch: { siteVoices } });
  if (res.ok) S = res.settings;
  refreshQuickbar();
  fillVoicePane();
}

/* --------------------------------------------------------------- 计费条 */
function refreshBillbar() {
  const llm = C() ? C().resolveLlm(S) : {};
  const isDs = C() ? C().isDeepSeekLlm(llm) : false;
  const peakEl = $('billPeak');
  const totalEl = $('billTotal');
  if (!isDs) {
    peakEl.textContent = '非 DeepSeek · 仅统计 token';
    peakEl.className = 'bill-peak';
  } else {
    const peak = C().isDeepSeekPeak(new Date());
    peakEl.textContent = C().peakStatusText(new Date());
    peakEl.className = 'bill-peak' + (peak ? '' : ' off');
  }
  // 汇总本轮对话所有 assistant 的 usage 与费用
  const list = Array.isArray(S.chatHistory) ? S.chatHistory : [];
  let inTok = 0, outTok = 0, cost = 0, hasBill = false;
  for (const m of list) {
    if (m.role !== 'assistant') continue;
    if (m.usage) {
      inTok += Number(m.usage.prompt_tokens) || 0;
      outTok += Number(m.usage.completion_tokens) || 0;
    }
    if (m.bill && m.bill.cost !== null && m.bill.cost !== undefined) {
      cost += Number(m.bill.cost); hasBill = true;
    }
  }
  const money = hasBill ? fmtMoney(cost) + ' · ' : '';
  totalEl.textContent = '本轮 ' + money + fmtTokens(inTok + outTok) + ' tok';
}

/* --------------------------------------------------------------- 消息渲染 */
function renderMessages() {
  const chat = $('chat');
  const list = Array.isArray(S.chatHistory) ? S.chatHistory : [];
  $('empty').hidden = list.length > 0;
  [...chat.querySelectorAll('.msg')].forEach((n) => n.remove());
  list.forEach((m, idx) => chat.appendChild(msgNode(m, idx)));
  chat.scrollTop = chat.scrollHeight;
  refreshBillbar();
}

function usageHtml(m) {
  const u = m.usage, b = m.bill;
  if (!u) return '';
  const parts = [];
  parts.push('↑' + fmtTokens(u.prompt_tokens) + ' ↓' + fmtTokens(u.completion_tokens));
  if (b && b.cached) parts.push('缓存 ' + fmtTokens(b.cached));
  if (b && b.cost !== null && b.cost !== undefined) parts.push('<b>' + fmtMoney(b.cost) + '</b>');
  if (b && b.slot) parts.push(b.slot === 'peak' ? '高峰价' : '空闲价');
  return '<span class="usage">' + parts.join(' · ') + '</span>';
}

function msgNode(m, idx) {
  const div = document.createElement('div');
  div.className = 'msg ' + (m.role === 'assistant' ? 'assistant' : 'user');
  div.dataset.idx = String(idx);
  if (m.role === 'assistant') {
    const p = m.parsed || globalThis.IrodoriProtocol.parseProtocol(m.text);
    const zh = p.zh || m.text || '';
    const ja = p.ja || '';
    const reasoning = m.reasoning
      ? '<details class="reasoning"><summary>💭 查看思考过程</summary><div class="reasoning-body">' + esc(m.reasoning) + '</div></details>'
      : '';
    div.innerHTML =
      '<div class="bubble">' +
        reasoning +
        '<div class="zh">' + esc(zh) + '</div>' +
        (ja ? '<div class="ja">' + esc(ja) + '</div>' : '') +
      '</div>' +
      '<div class="meta">' +
        (ja ? '<button class="act replay" type="button">🔊 重播</button>' : '') +
        '<button class="act ghost regen" type="button">↻ 重新生成</button>' +
        (p.speed ? '<span class="speed-tag">语速 ' + esc(p.speed) + '×</span>' : '') +
        usageHtml(m) +
      '</div>';
    div.querySelector('.replay')?.addEventListener('click', () => replay(m));
    div.querySelector('.regen')?.addEventListener('click', () => runChat('chat:regenerate', '', idx));
  } else {
    div.innerHTML =
      '<div class="bubble"><div class="zh">' + esc(m.text) + '</div></div>' +
      '<div class="meta"><button class="act ghost edit" type="button">✎ 编辑重发</button></div>';
    div.querySelector('.edit')?.addEventListener('click', () => startEdit(idx, m.text, div));
  }
  return div;
}

function startEdit(idx, text, node) {
  if (busy) return;
  const bubble = node.querySelector('.bubble');
  bubble.innerHTML =
    '<textarea id="editInput" class="edit-box" rows="3"></textarea>' +
    '<div class="edit-actions">' +
      '<button id="editCancel" class="btn small ghost" type="button">取消</button>' +
      '<button id="editSend" class="btn small primary" type="button">重新发送</button>' +
    '</div>';
  const ta = $('editInput');
  ta.value = text;
  ta.focus();
  $('editCancel').addEventListener('click', () => renderMessages());
  $('editSend').addEventListener('click', () => {
    const v = ta.value.trim();
    if (!v) return;
    runChat('chat:edit', v, idx);
  });
}

async function replay(m) {
  const res = await send({ type: 'chat:replay', text: m.text, parsed: m.parsed });
  if (!res.ok) setStatus('重播失败：' + (res.error || '未知错误'));
  else setStatus('', true);
}

/* 统一发送：send / regenerate / edit */
async function runChat(type, text, idx) {
  if (busy) return;
  busy = true;
  $('btnSend').disabled = true;
  if (type === 'chat:send') $('input').value = '';
  setStatus(type === 'chat:regenerate' ? '正在重新生成…' : '正在生成…');

  const rid = 'r' + Date.now() + Math.random().toString(36).slice(2, 7);
  // 流式临时气泡（edit/regen 时先截断本地历史显示，等真实结果回来再整体重绘）
  const tmp = document.createElement('div');
  tmp.className = 'msg assistant';
  tmp.innerHTML = '<div class="bubble"><div class="zh">…</div></div>';
  $('empty').hidden = true;
  $('chat').appendChild(tmp);
  const setTmp = (t) => {
    tmp.querySelector('.zh').textContent = t;
    $('chat').scrollTop = $('chat').scrollHeight;
  };
  const onDelta = (m) => {
    if (m.type === 'chat:delta' && m.requestId === rid && typeof m.text === 'string') setTmp(m.text);
  };
  chrome.runtime.onMessage.addListener(onDelta);

  try {
    const payload = { type, requestId: rid };
    if (type === 'chat:send') payload.text = text;
    else if (type === 'chat:edit') { payload.text = text; payload.index = idx; }
    else if (type === 'chat:regenerate') payload.index = idx;
    const res = await send(payload);
    chrome.runtime.onMessage.removeListener(onDelta);
    tmp.remove();
    if (!res.ok) {
      setStatus('出错：' + (res.error || '未知错误'));
      if (type === 'chat:send') $('input').value = text;
      return;
    }
    const fresh = await send({ type: 'settings:get' });
    if (fresh.ok) S = fresh.settings;
    renderMessages();
    setStatus(res.ttsError ? '文字已生成，语音合成失败：' + res.ttsError : '', !res.ttsError);
  } finally {
    busy = false;
    $('btnSend').disabled = false;
  }
}

/* --------------------------------------------------------------- 视图 & 栏目 */
let view = 'chat';
let tab = 'llm';
function setView(next) {
  view = next;
  const inSettings = next === 'settings';
  $('settings').hidden = !inSettings;
  $('chatView').hidden = inSettings;
  $('btnSettings').textContent = inSettings ? '💬' : '⚙';
  $('btnSettings').title = inSettings ? '返回对话' : '设置';
}
function setTab(next) {
  tab = next;
  $('paneLlm').hidden = next !== 'llm';
  $('paneChar').hidden = next !== 'char';
  $('paneVoice').hidden = next !== 'voice';
  ['tabLlm', 'tabChar', 'tabVoice'].forEach((id) => {
    $(id).classList.toggle('active', id === 'tab' + next.charAt(0).toUpperCase() + next.slice(1));
  });
}

/* --------------------------------------------------------------- 快速切换条 */
function llmProviderList() { return (C() && C().LLM_PROVIDERS) || []; }
function currentProfile() {
  const profiles = S.llmProfiles || [];
  return profiles.find((p) => p.id === S.activeLlmId) || profiles[0] || S.llm || {};
}
function thinkingOn() { return currentProfile().thinking === true; }
async function setThinking(on) {
  const profiles = [...(S.llmProfiles || [])];
  const idx = profiles.findIndex((p) => p.id === S.activeLlmId);
  if (idx >= 0) {
    profiles[idx] = { ...profiles[idx], thinking: on };
    const res = await send({ type: 'settings:set', patch: { llmProfiles: profiles, thinkingEnabled: on } });
    if (res.ok) S = res.settings;
  }
  refreshThinkingUI();
}
function refreshThinkingUI() {
  const isDs = C() ? C().isDeepSeekLlm(C().resolveLlm(S)) : false;
  const on = thinkingOn();
  $('quickThink').hidden = !isDs;
  $('quickThink').className = 'think-chip ' + (on ? 'on' : 'off');
  $('quickThinkLabel').textContent = on ? '思考开' : '思考关';
  $('llmThinking').checked = on;
  $('llmThinking').disabled = !isDs;
  $('thinkHint').textContent = isDs ? (on ? '思考模式（更准，更慢/贵）' : '非思考模式（更快/省）') : '仅 DeepSeek 支持';
}

function quickVoiceOptions() {
  const out = legacyVoices().map((v) => ({ key: 'legacy:' + v.id, label: v.name }));
  const favs = Array.isArray(S.favVoices) ? S.favVoices : [];
  const voices = (catalog && catalog.voices) || [];
  for (const id of favs) {
    const v = voices.find((x) => x.id === id || x.id_ja === id);
    if (v) out.push({ key: 'moear:' + id, label: v.name_zh || v.name || v.id });
  }
  const cur = chatVoice();
  if (cur.voiceMode === 'moear' && cur.moearVoice && !out.some((o) => o.key === 'moear:' + cur.moearVoice)) {
    out.push({ key: 'moear:' + cur.moearVoice, label: cur.moearName || cur.moearVoice });
  }
  if (cur.voiceMode === 'clone') out.push({ key: 'clone', label: '克隆' });
  return out;
}
function quickVoiceKey() {
  const v = chatVoice();
  if (v.voiceMode === 'clone') return 'clone';
  if (v.voiceMode === 'moear') return 'moear:' + v.moearVoice;
  return 'legacy:' + v.voice;
}
function refreshQuickbar() {
  const profiles = Array.isArray(S.llmProfiles) ? S.llmProfiles : [];
  $('quickLlm').innerHTML = profiles.map((p) =>
    '<option value="' + esc(p.id) + '">' + esc(p.name || p.model || 'LLM') + '</option>'
  ).join('');
  $('quickLlm').value = S.activeLlmId || (profiles[0] && profiles[0].id) || '';

  const cards = Array.isArray(S.characterCards) ? S.characterCards : [];
  $('quickChar').innerHTML = cards.map((c) =>
    '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>'
  ).join('');
  $('quickChar').value = S.activeCharacterId || (cards[0] && cards[0].id) || '';

  const vopts = quickVoiceOptions();
  $('quickVoice').innerHTML = vopts.map((o) =>
    '<option value="' + esc(o.key) + '">' + esc(o.label) + '</option>'
  ).join('');
  $('quickVoice').value = quickVoiceKey();
  $('charBadge').textContent = charName();
  refreshThinkingUI();
  refreshBillbar();
}

/* --------------------------------------------------------------- LLM 栏目 */
function fillLLMUI() {
  $('llmProvider').innerHTML = llmProviderList()
    .map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');
  const profiles = Array.isArray(S.llmProfiles) ? S.llmProfiles : [];
  $('llmProfileSelect').innerHTML = profiles
    .map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');
  $('llmProfileSelect').value = S.activeLlmId || (profiles[0] && profiles[0].id) || '';
  fillLLMForm(currentProfile());
}
function fillLLMForm(p) {
  $('llmBase').value = p.baseUrl || '';
  $('llmKey').value = p.apiKey || '';
  $('llmModel').value = p.model || '';
  $('llmTemp').value = p.temperature ?? 0.8;
  $('llmStream').checked = p.stream !== false;
  $('llmProvider').value = p.provider || matchProviderByUrl(p.baseUrl) || 'custom';
  updateModelList();
  updateKeyHint();
  refreshThinkingUI();
}
function matchProviderByUrl(url) {
  const u = String(url || '').toLowerCase();
  const p = llmProviderList().find((x) => x.baseUrl && u.includes(x.baseUrl.replace(/^https?:\/\//, '').split('/')[0]));
  return p ? p.id : 'custom';
}
function updateModelList() {
  const p = llmProviderList().find((x) => x.id === $('llmProvider').value);
  $('llmModelList').innerHTML = (p && p.models || [])
    .map((m) => '<option value="' + esc(m) + '"></option>').join('');
}
function updateKeyHint() {
  const p = llmProviderList().find((x) => x.id === $('llmProvider').value);
  $('llmKeyHint').textContent = p ? p.keyHint || '' : '';
}
function readLLMForm() {
  return {
    baseUrl: $('llmBase').value.trim().replace(/\/+$/, ''),
    apiKey: $('llmKey').value.trim(),
    model: $('llmModel').value.trim() || 'local-model',
    temperature: Number($('llmTemp').value),
    stream: $('llmStream').checked,
    thinking: $('llmThinking').checked
  };
}
async function saveCurrentProfile() {
  const form = readLLMForm();
  const profiles = [...(S.llmProfiles || [])];
  const idx = profiles.findIndex((p) => p.id === S.activeLlmId);
  if (idx >= 0) {
    profiles[idx] = { ...profiles[idx], ...form, provider: $('llmProvider').value };
    const res = await send({ type: 'settings:set', patch: { llmProfiles: profiles, llm: form, thinkingEnabled: form.thinking } });
    if (res.ok) S = res.settings;
    refreshQuickbar();
  }
}
async function switchLlm(id) {
  await saveCurrentProfile();
  const res = await send({ type: 'settings:set', patch: { activeLlmId: id } });
  if (res.ok) S = res.settings;
  fillLLMForm(currentProfile());
  $('llmProfileSelect').value = id;
  $('llmTest').textContent = '';
  refreshQuickbar();
}

/* --------------------------------------------------------------- 角色栏目 */
function fillCharPane() {
  const cards = Array.isArray(S.characterCards) ? S.characterCards : [];
  $('charSelect').innerHTML = cards.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('');
  $('charSelect').value = S.activeCharacterId || (cards[0] && cards[0].id) || '';
  loadCharText();
  const presets = Array.isArray(S.formatPresets) ? S.formatPresets : [];
  $('fmtSelect').innerHTML = presets.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');
  $('fmtSelect').value = S.activeFormatId || (presets[0] && presets[0].id) || '';
  loadFmtText();
}
function loadCharText() {
  const c = (S.characterCards || []).find((x) => x.id === $('charSelect').value);
  $('charSystem').value = c ? c.system || '' : '';
}
function loadFmtText() {
  const p = (S.formatPresets || []).find((x) => x.id === $('fmtSelect').value);
  $('fmtExample').value = p ? p.example || '' : '';
}
async function switchChar(id) {
  const res = await send({ type: 'settings:set', patch: { activeCharacterId: id } });
  if (res.ok) S = res.settings;
  $('charSelect').value = id;
  loadCharText();
  refreshQuickbar();
}

/* --------------------------------------------------------------- 声音栏目 */
async function loadCatalog(force = false) {
  const res = await send({ type: 'catalog', force });
  const errEl = $('catalogErr');
  if (res && res.ok && Array.isArray(res.voices) && res.voices.length) {
    catalog = res;
    errEl.hidden = true;
    // 服务刚就绪时也顺带刷新连接状态
    checkSvc();
  } else {
    errEl.hidden = false;
    errEl.textContent = '音色列表拉取失败：' + (res && res.error ? res.error : 'TTS 服务未就绪') + '。启动服务后点「↻ 刷新音色」。';
    // 服务加载模型期间可能还没起，5 秒后自动重试一次
    if (!force) setTimeout(() => loadCatalog(true), 5000);
  }
  fillVoicePane();
  refreshQuickbar();
}
function fillVoicePane() {
  const v = chatVoice();
  $('chatAutoSpeak').checked = S.chatAutoSpeak !== false;
  $('endpoint').value = S.endpoint || 'http://127.0.0.1:7860';
  document.querySelectorAll('#voiceModeGroup .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.mode === v.voiceMode));
  $('legacyVoiceLabel').hidden = v.voiceMode !== 'legacy';
  $('moearBox').hidden = v.voiceMode !== 'moear';
  $('cloneBox').hidden = v.voiceMode !== 'clone';
  $('legacyVoice').innerHTML = legacyVoices()
    .map((x) => '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>').join('');
  $('legacyVoice').value = v.voice;
  const voices = (catalog && catalog.voices) || [];
  $('moearVoice').innerHTML = voices.map((x) =>
    '<option value="' + esc(x.id) + '">' + esc(x.name_zh || x.name || x.id) + '</option>'
  ).join('');
  if (v.moearVoice) $('moearVoice').value = v.moearVoice;
  $('cloneInfo').textContent = v.refWav ? '当前参考音频：' + v.refWav : '尚未设置参考音频，请在完整音色库里上传。';
}
async function checkSvc() {
  const res = await send({ type: 'health', endpoint: $('endpoint').value.trim() });
  $('svcText').textContent = res.ok
    ? '已连接 · ' + res.endpoint + ' · ' + (res.device || '') + '/' + (res.precision || '')
    : '连接失败：' + (res.error || '未知错误');
}
function fillSettings() {
  fillLLMUI();
  fillCharPane();
  fillVoicePane();
  refreshQuickbar();
  checkSvc();
}

/* --------------------------------------------------------------- 事件绑定 */
function bind() {
  $('btnSettings').addEventListener('click', () => setView(view === 'settings' ? 'chat' : 'settings'));
  $('emptySettings').addEventListener('click', () => setView('settings'));
  $('btnCloseSettings').addEventListener('click', () => setView('chat'));
  document.querySelectorAll('.tabs .tab').forEach((b) =>
    b.addEventListener('click', () => setTab(b.dataset.tab)));

  $('btnClear').addEventListener('click', async () => {
    if (!confirm('清空全部对话记录？')) return;
    const res = await send({ type: 'chat:clear' });
    if (res.ok) {
      const fresh = await send({ type: 'settings:get' });
      if (fresh.ok) S = fresh.settings;
      renderMessages();
      setStatus('已清空', true);
    }
  });
  $('btnSend').addEventListener('click', () => runChat('chat:send', $('input').value.trim()));
  $('input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runChat('chat:send', $('input').value.trim()); }
  });

  // 快速切换条
  $('quickLlm').addEventListener('change', () => switchLlm($('quickLlm').value));
  $('quickChar').addEventListener('change', () => switchChar($('quickChar').value));
  $('quickThink').addEventListener('click', () => setThinking(!thinkingOn()));
  $('llmThinking').addEventListener('change', () => setThinking($('llmThinking').checked));
  $('quickVoice').addEventListener('change', () => {
    const key = $('quickVoice').value;
    if (key === 'clone') setChatVoice({ voiceMode: 'clone' });
    else if (key.startsWith('moear:')) {
      const id = key.slice(6);
      const v = (catalog.voices || []).find((x) => x.id === id);
      setChatVoice({ voiceMode: 'moear', moearVoice: id, moearName: v ? (v.name_zh || v.name || id) : '' });
    } else if (key.startsWith('legacy:')) setChatVoice({ voiceMode: 'legacy', voice: key.slice(7) });
  });

  // LLM 栏目
  ['llmBase', 'llmKey', 'llmModel', 'llmTemp', 'llmStream', 'llmThinking'].forEach((id) =>
    $(id).addEventListener('change', saveCurrentProfile));
  $('llmProvider').addEventListener('change', () => {
    const p = llmProviderList().find((x) => x.id === $('llmProvider').value);
    if (p && p.baseUrl) $('llmBase').value = p.baseUrl;
    if (p && p.model) $('llmModel').value = p.model;
    updateModelList();
    updateKeyHint();
    saveCurrentProfile();
  });
  $('llmProfileSelect').addEventListener('change', () => switchLlm($('llmProfileSelect').value));
  $('btnProfileSave').addEventListener('click', async () => {
    await saveCurrentProfile();
    const active = currentProfile();
    const name = prompt('配置名称：', active.name || '我的 API');
    if (!name) return;
    const profiles = [...(S.llmProfiles || [])];
    const idx = profiles.findIndex((p) => p.id === S.activeLlmId);
    if (idx >= 0) {
      profiles[idx].name = name.trim();
      const res = await send({ type: 'settings:set', patch: { llmProfiles: profiles } });
      if (res.ok) S = res.settings;
      fillLLMUI(); refreshQuickbar();
      $('llmTest').textContent = '已保存配置「' + name.trim() + '」';
    }
  });
  $('btnProfileNew').addEventListener('click', async () => {
    const name = prompt('新配置名称：', '新 API 配置');
    if (!name) return;
    const form = readLLMForm();
    const item = { id: 'llm' + Date.now(), name: name.trim(), provider: $('llmProvider').value, ...form };
    const profiles = [...(S.llmProfiles || []), item];
    const res = await send({ type: 'settings:set', patch: { llmProfiles: profiles, activeLlmId: item.id, llm: form, thinkingEnabled: form.thinking } });
    if (res.ok) S = res.settings;
    fillLLMUI(); refreshQuickbar();
    $('llmTest').textContent = '已新建并切换到「' + name.trim() + '」';
  });
  $('btnProfileDelete').addEventListener('click', async () => {
    const profiles = (S.llmProfiles || []).filter((p) => p.id !== S.activeLlmId);
    if (!profiles.length) { alert('至少保留一套配置'); return; }
    const next = profiles[0];
    const res = await send({ type: 'settings:set', patch: { llmProfiles: profiles, activeLlmId: next.id, llm: next } });
    if (res.ok) S = res.settings;
    fillLLMUI(); refreshQuickbar();
    $('llmTest').textContent = '已删除';
  });
  $('btnTestLLM').addEventListener('click', async () => {
    await saveCurrentProfile();
    $('llmTest').textContent = '正在测试…';
    const res = await send({ type: 'chat:test' });
    $('llmTest').textContent = res.ok ? '连接成功：' + (res.text || '有响应') : '连接失败：' + (res.error || '未知错误');
  });

  // 角色栏目
  $('charSelect').addEventListener('change', () => switchChar($('charSelect').value));
  $('btnCharSave').addEventListener('click', async () => {
    const cards = [...(S.characterCards || [])];
    const id = $('charSelect').value;
    const idx = cards.findIndex((c) => c.id === id);
    const name = prompt('角色名：', idx >= 0 ? cards[idx].name : '新角色');
    if (!name) return;
    const item = { id: id || ('c' + Date.now()), name: name.trim(), system: $('charSystem').value.trim() };
    if (idx >= 0) cards[idx] = item; else cards.push(item);
    const res = await send({ type: 'settings:set', patch: { characterCards: cards, activeCharacterId: item.id } });
    if (res.ok) S = res.settings;
    fillCharPane(); refreshQuickbar();
  });
  $('btnCharAdd').addEventListener('click', async () => {
    const name = prompt('新角色名：', '新角色');
    if (!name) return;
    const cards = [...(S.characterCards || [])];
    const item = { id: 'c' + Date.now(), name: name.trim(), system: '' };
    cards.push(item);
    const res = await send({ type: 'settings:set', patch: { characterCards: cards, activeCharacterId: item.id } });
    if (res.ok) S = res.settings;
    fillCharPane(); refreshQuickbar();
    $('charSystem').focus();
  });
  $('btnCharDelete').addEventListener('click', async () => {
    const cards = (S.characterCards || []).filter((c) => c.id !== $('charSelect').value);
    if (!cards.length) { alert('至少保留一个角色卡'); return; }
    const res = await send({ type: 'settings:set', patch: { characterCards: cards, activeCharacterId: cards[0].id } });
    if (res.ok) S = res.settings;
    fillCharPane(); refreshQuickbar();
  });
  $('fmtSelect').addEventListener('change', async () => {
    const res = await send({ type: 'settings:set', patch: { activeFormatId: $('fmtSelect').value } });
    if (res.ok) S = res.settings;
    loadFmtText();
  });
  $('btnFmtSave').addEventListener('click', async () => {
    const presets = [...(S.formatPresets || [])];
    const idx = presets.findIndex((p) => p.id === $('fmtSelect').value);
    if (idx >= 0) {
      presets[idx].example = $('fmtExample').value;
      const res = await send({ type: 'settings:set', patch: { formatPresets: presets } });
      if (res.ok) S = res.settings;
      setStatus('格式已保存', true);
    }
  });

  // 声音栏目
  $('chatAutoSpeak').addEventListener('change', async () => {
    const res = await send({ type: 'settings:set', patch: { chatAutoSpeak: $('chatAutoSpeak').checked } });
    if (res.ok) S = res.settings;
  });
  document.querySelectorAll('#voiceModeGroup .seg-btn').forEach((b) =>
    b.addEventListener('click', () => setChatVoice({ voiceMode: b.dataset.mode })));
  $('legacyVoice').addEventListener('change', () => setChatVoice({ voiceMode: 'legacy', voice: $('legacyVoice').value }));
  $('moearVoice').addEventListener('change', () => {
    const id = $('moearVoice').value;
    const v = (catalog.voices || []).find((x) => x.id === id);
    setChatVoice({ voiceMode: 'moear', moearVoice: id, moearName: v ? (v.name_zh || v.name || id) : '' });
  });
  $('btnSaveEndpoint').addEventListener('click', async () => {
    const endpoint = $('endpoint').value.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(endpoint)) { $('svcText').textContent = '地址格式不对'; return; }
    const probe = await send({ type: 'health', endpoint });
    if (!probe.ok) { $('svcText').textContent = '连接失败：' + (probe.error || '未知错误'); return; }
    const res = await send({ type: 'settings:set', patch: { endpoint } });
    if (res.ok) S = res.settings;
    checkSvc();
    loadCatalog(true);
  });
  $('btnVoices').addEventListener('click', () => send({ type: 'open-voices', site: 'chat' }));
  $('btnRefreshCatalog').addEventListener('click', () => loadCatalog(true));
  $('btnLegacy').addEventListener('click', () => send({ type: 'open-legacy-console' }));

  // 备份与恢复：导出/导入全部设置（含 API Key、角色卡、聊天记录）
  $('btnExport').addEventListener('click', async () => {
    const res = await send({ type: 'settings:get' });
    if (!res.ok) { $('backupMsg').textContent = '读取设置失败'; return; }
    const data = { app: 'Irodori Voice', version: 1, exportedAt: new Date().toISOString(), settings: res.settings };
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'irodori-voice-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('backupMsg').textContent = '已导出备份文件（含 API Key，请妥善保管）。';
  });
  $('btnImport').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const obj = JSON.parse(text);
      const patch = obj && obj.settings ? obj.settings : obj;
      if (!patch || typeof patch !== 'object' || !('llmProfiles' in patch || 'chatHistory' in patch || 'characterCards' in patch)) {
        $('backupMsg').textContent = '不是有效的 Irodori Voice 备份文件';
        return;
      }
      if (!confirm('导入会覆盖当前设置与聊天记录，确定继续？')) return;
      const res = await send({ type: 'settings:set', patch });
      if (res.ok) {
        S = res.settings;
        fillSettings();
        renderMessages();
        $('backupMsg').textContent = '导入成功，已恢复 API 配置、角色卡与聊天记录。';
        setStatus('备份已恢复', true);
      } else {
        $('backupMsg').textContent = '导入失败：' + (res.error || '未知错误');
      }
    } catch (err) {
      $('backupMsg').textContent = '导入失败：文件格式不对';
    } finally {
      $('importFile').value = '';
    }
  });
}

(async function init() {
  try {
    bind();
    setView('chat');
    setTab('llm');
    const res = await send({ type: 'settings:get' });
    if (res.ok) S = res.settings;
    fillSettings();
    renderMessages();
    loadCatalog();
    // 每分钟刷新一次峰谷时段显示
    setInterval(refreshBillbar, 60000);
  } catch (err) {
    console.warn('[Irodori] sidepanel init failed', err);
  }
})();
