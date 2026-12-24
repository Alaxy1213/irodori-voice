/**
 * Side Panel 对话界面。
 * 全部请求走 background：LLM 对话 / TTS 合成 / 音色库 / 服务健康检查。
 */

const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((resolve) => {
  try { chrome.runtime.sendMessage(msg, resolve); }
  catch (err) { resolve({ ok: false, error: String(err && err.message ? err.message : err) }); }
});

let S = null;
let busy = false;

function setStatus(text, ok = false) {
  const el = $('status');
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = text;
  el.className = 'status' + (ok ? ' ok' : '');
}

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function charName() {
  const c = (S.characterCards || []).find((x) => x.id === S.activeCharacterId);
  return c ? c.name : '默认';
}

function renderMessages() {
  const chat = $('chat');
  const list = Array.isArray(S.chatHistory) ? S.chatHistory : [];
  $('empty').hidden = list.length > 0;
  // 清空除 empty 外的消息节点
  [...chat.querySelectorAll('.msg')].forEach((n) => n.remove());
  for (const m of list) {
    chat.appendChild(msgNode(m));
  }
  chat.scrollTop = chat.scrollHeight;
}

function msgNode(m) {
  const div = document.createElement('div');
  div.className = 'msg ' + (m.role === 'assistant' ? 'assistant' : 'user');
  if (m.role === 'assistant') {
    const p = m.parsed || globalThis.IrodoriProtocol.parseProtocol(m.text);
    const zh = p.zh || m.text || '';
    const ja = p.ja || '';
    div.innerHTML =
      '<div class="bubble">' +
        '<div class="zh">' + esc(zh) + '</div>' +
        (ja ? '<div class="ja">' + esc(ja) + '</div>' : '') +
      '</div>' +
      '<div class="meta">' +
        (ja ? '<button class="replay" type="button">🔊 重播</button>' : '') +
        (p.speed ? '<span class="speed-tag">语速 ' + esc(p.speed) + '×</span>' : '') +
      '</div>';
    const btn = div.querySelector('.replay');
    if (btn) btn.addEventListener('click', () => replay(m));
  } else {
    div.innerHTML = '<div class="bubble">' + esc(m.text) + '</div>';
  }
  return div;
}

async function replay(m) {
  const res = await send({ type: 'chat:replay', text: m.text, parsed: m.parsed });
  if (!res.ok) setStatus('重播失败：' + (res.error || '未知错误'));
  else setStatus('', true);
}

async function doSend() {
  if (busy) return;
  const text = $('input').value.trim();
  if (!text) return;
  busy = true;
  $('btnSend').disabled = true;
  $('input').value = '';
  setStatus('正在生成…');

  const rid = 'r' + Date.now() + Math.random().toString(36).slice(2, 7);
  // 流式增量显示：临时气泡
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
    if (m.type === 'chat:delta' && m.requestId === rid && typeof m.text === 'string') {
      setTmp(m.text);
    }
  };
  chrome.runtime.onMessage.addListener(onDelta);

  try {
    const res = await send({ type: 'chat:send', text, requestId: rid });
    chrome.runtime.onMessage.removeListener(onDelta);
    tmp.remove();
    if (!res.ok) {
      setStatus('出错：' + (res.error || '未知错误'));
      $('input').value = text; // 发失败把输入还回去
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

/* --------------------------------------------------------------- 设置 UI */

function llmProviderList() {
  return (globalThis.IrodoriChat && globalThis.IrodoriChat.LLM_PROVIDERS) || [];
}
function currentProfile() {
  const profiles = S.llmProfiles || [];
  return profiles.find((p) => p.id === S.activeLlmId) || profiles[0] || S.llm || {};
}

function fillLLMUI() {
  const providers = llmProviderList();
  $('llmProvider').innerHTML = providers
    .map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');

  const profiles = Array.isArray(S.llmProfiles) ? S.llmProfiles : [];
  $('llmProfileSelect').innerHTML = profiles
    .map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');
  const active = currentProfile();
  $('llmProfileSelect').value = active.id || '';

  fillLLMForm(active);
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
    stream: $('llmStream').checked
  };
}

function fillSettings() {
  fillLLMUI();
  $('chatAutoSpeak').checked = S.chatAutoSpeak !== false;
  $('endpoint').value = S.endpoint || 'http://127.0.0.1:7860';
  $('charBadge').textContent = charName();

  const cards = Array.isArray(S.characterCards) ? S.characterCards : [];
  $('charSelect').innerHTML = cards
    .map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('');
  $('charSelect').value = S.activeCharacterId || (cards[0] && cards[0].id) || '';
  loadCharText();

  const presets = Array.isArray(S.formatPresets) ? S.formatPresets : [];
  $('fmtSelect').innerHTML = presets
    .map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');
  $('fmtSelect').value = S.activeFormatId || (presets[0] && presets[0].id) || '';
  loadFmtText();

  checkSvc();
}

function loadCharText() {
  const c = (S.characterCards || []).find((x) => x.id === $('charSelect').value);
  $('charSystem').value = c ? c.system || '' : '';
}

function loadFmtText() {
  const p = (S.formatPresets || []).find((x) => x.id === $('fmtSelect').value);
  $('fmtExample').value = p ? p.example || '' : '';
}

async function saveCurrentProfile() {
  const form = readLLMForm();
  const profiles = [...(S.llmProfiles || [])];
  const idx = profiles.findIndex((p) => p.id === S.activeLlmId);
  if (idx >= 0) {
    profiles[idx] = { ...profiles[idx], ...form, provider: $('llmProvider').value };
    const res = await send({
      type: 'settings:set',
      patch: { llmProfiles: profiles, llm: form }
    });
    if (res.ok) S = res.settings;
  }
}

async function checkSvc() {
  const res = await send({ type: 'health', endpoint: $('endpoint').value.trim() });
  $('svcText').textContent = res.ok
    ? '已连接 · ' + res.endpoint + ' · ' + (res.device || '') + '/' + (res.precision || '')
    : '连接失败：' + (res.error || '未知错误');
}

// 单一视图状态：设置 ↔ 对话，三个区域一起切换，杜绝 hidden 不同步导致输入框消失
let view = 'chat';
function setView(next) {
  view = next;
  const inSettings = next === 'settings';
  $('settings').hidden = !inSettings;
  $('chat').hidden = inSettings;
  $('composer').hidden = inSettings;
  $('btnSettings').textContent = inSettings ? '💬' : '⚙';
  $('btnSettings').title = inSettings ? '返回对话' : '设置';
}

function bind() {
  // ⚙ 变成真正的切换按钮：设置↔对话，配完点它就能回到输入框
  $('btnSettings').addEventListener('click', () => setView(view === 'settings' ? 'chat' : 'settings'));
  $('emptySettings').addEventListener('click', () => setView('settings'));
  $('btnCloseSettings').addEventListener('click', () => setView('chat'));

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

  $('btnSend').addEventListener('click', doSend);
  $('input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); }
  });

  // LLM 设置：字段改动自动存到当前配置
  ['llmBase', 'llmKey', 'llmModel', 'llmTemp', 'llmStream'].forEach((id) => {
    $(id).addEventListener('change', saveCurrentProfile);
  });

  // 供应商预设：一键预填 Base URL + 模型（API Key 不动，用户只需补填）
  $('llmProvider').addEventListener('change', () => {
    const p = llmProviderList().find((x) => x.id === $('llmProvider').value);
    if (p && p.baseUrl) $('llmBase').value = p.baseUrl;
    if (p && p.model) $('llmModel').value = p.model;
    updateModelList();
    updateKeyHint();
    saveCurrentProfile();
  });

  // 切换已保存配置
  $('llmProfileSelect').addEventListener('change', async () => {
    await saveCurrentProfile(); // 先存当前编辑
    const res = await send({ type: 'settings:set', patch: { activeLlmId: $('llmProfileSelect').value } });
    if (res.ok) S = res.settings;
    fillLLMForm(currentProfile());
    $('llmTest').textContent = '';
  });

  // 保存当前配置（改名字）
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
      fillLLMUI();
      $('llmTest').textContent = '已保存配置「' + name.trim() + '」';
    }
  });

  // 另存为新配置
  $('btnProfileNew').addEventListener('click', async () => {
    const name = prompt('新配置名称：', '新 API 配置');
    if (!name) return;
    const form = readLLMForm();
    const item = {
      id: 'llm' + Date.now(), name: name.trim(),
      provider: $('llmProvider').value, ...form
    };
    const profiles = [...(S.llmProfiles || []), item];
    const res = await send({ type: 'settings:set', patch: { llmProfiles: profiles, activeLlmId: item.id, llm: form } });
    if (res.ok) S = res.settings;
    fillLLMUI();
    $('llmTest').textContent = '已新建并切换到「' + name.trim() + '」';
  });

  // 删除当前配置
  $('btnProfileDelete').addEventListener('click', async () => {
    const profiles = (S.llmProfiles || []).filter((p) => p.id !== S.activeLlmId);
    if (!profiles.length) { alert('至少保留一套配置'); return; }
    const next = profiles[0];
    const res = await send({
      type: 'settings:set',
      patch: { llmProfiles: profiles, activeLlmId: next.id, llm: next }
    });
    if (res.ok) S = res.settings;
    fillLLMUI();
    $('llmTest').textContent = '已删除';
  });

  $('btnTestLLM').addEventListener('click', async () => {
    await saveCurrentProfile();
    $('llmTest').textContent = '正在测试…';
    const res = await send({ type: 'chat:test' });
    $('llmTest').textContent = res.ok
      ? '连接成功：' + (res.text || '有响应')
      : '连接失败：' + (res.error || '未知错误');
  });

  // 角色卡
  $('charSelect').addEventListener('change', async () => {
    const res = await send({ type: 'settings:set', patch: { activeCharacterId: $('charSelect').value } });
    if (res.ok) S = res.settings;
    loadCharText();
    $('charBadge').textContent = charName();
  });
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
    fillSettings();
  });
  $('btnCharAdd').addEventListener('click', async () => {
    const name = prompt('新角色名：', '新角色');
    if (!name) return;
    const cards = [...(S.characterCards || [])];
    const item = { id: 'c' + Date.now(), name: name.trim(), system: '' };
    cards.push(item);
    const res = await send({ type: 'settings:set', patch: { characterCards: cards, activeCharacterId: item.id } });
    if (res.ok) S = res.settings;
    fillSettings();
    $('charSystem').focus();
  });
  $('btnCharDelete').addEventListener('click', async () => {
    const cards = (S.characterCards || []).filter((c) => c.id !== $('charSelect').value);
    if (!cards.length) { alert('至少保留一个角色卡'); return; }
    const res = await send({ type: 'settings:set', patch: { characterCards: cards, activeCharacterId: cards[0].id } });
    if (res.ok) S = res.settings;
    fillSettings();
  });

  // 格式预设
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

  // 语音与 TTS
  $('chatAutoSpeak').addEventListener('change', async () => {
    const res = await send({ type: 'settings:set', patch: { chatAutoSpeak: $('chatAutoSpeak').checked } });
    if (res.ok) S = res.settings;
  });
  $('btnSaveEndpoint').addEventListener('click', async () => {
    const endpoint = $('endpoint').value.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(endpoint)) { $('svcText').textContent = '地址格式不对'; return; }
    const probe = await send({ type: 'health', endpoint });
    if (!probe.ok) { $('svcText').textContent = '连接失败：' + (probe.error || '未知错误'); return; }
    const res = await send({ type: 'settings:set', patch: { endpoint } });
    if (res.ok) S = res.settings;
    checkSvc();
  });
  $('btnVoices').addEventListener('click', () => {
    send({ type: 'open-voices', site: 'chat' });
  });
  $('btnLegacy').addEventListener('click', () => send({ type: 'open-legacy-console' }));
}

(async function init() {
  bind();
  setView('chat');
  const res = await send({ type: 'settings:get' });
  if (res.ok) S = res.settings;
  fillSettings();
  renderMessages();
})();
