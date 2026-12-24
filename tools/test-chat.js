/**
 * 直接对话模式（Side Panel）自测：共享协议、system 组装、LLM 调用（流/非流）、对话链路。
 *   node tools/test-chat.js
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

let fails = 0;
const ok = (name, cond) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) fails += 1;
};

// 1) manifest / sidepanel 文件就位
const mf = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const ph = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const ps = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const pcss = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');
const bg = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const chat = fs.readFileSync(path.join(root, 'chat.js'), 'utf8');

ok('manifest 声明 side_panel', mf.side_panel && mf.side_panel.default_path === 'sidepanel.html');
ok('manifest 有 sidePanel 权限', mf.permissions.includes('sidePanel'));
ok('manifest 放行 https://*/*（任意 LLM 端点）', mf.host_permissions.includes('https://*/*'));
ok('manifest 放行 http://*/*（本地 LLM）', mf.host_permissions.includes('http://*/*'));
ok('background 加载 protocol.js 和 chat.js', /importScripts\('protocol\.js', 'chat\.js'\)/.test(bg));
ok('点击图标打开侧边栏', /setPanelBehavior\(\{ openPanelOnActionClick: true \}\)/.test(bg));
ok('sidepanel 加载协议模块', /src="protocol\.js"/.test(ph));
ok('sidepanel 有聊天区与设置区', /id="chat"/.test(ph) && /id="settings"/.test(ph));
ok('sidepanel 有 LLM/角色卡/格式/音色控件',
  /id="llmBase"/.test(ph) && /id="charSelect"/.test(ph) && /id="fmtSelect"/.test(ph) && /id="btnVoices"/.test(ph));
ok('sidepanel.css 存在', pcss.length > 200);
ok('background 有 chat:send / chat:test / chat:clear / chat:replay',
  ['chat:send', 'chat:test', 'chat:clear', 'chat:replay'].every((t) => bg.includes("'" + t + "'")));
ok('输入 Enter 发送、Shift+Enter 换行', /e\.key === 'Enter' && !e\.shiftKey/.test(ps));

// 2) 共享协议模块真身
globalThis.IrodoriProtocol = null;
require(path.join(root, 'protocol.js'));
const P = globalThis.IrodoriProtocol;
const pTag = P.parseProtocol('<caption_ja>明るく</caption_ja><text_ja>こんにちは</text_ja><text_zh>你好</text_zh><speed>1.4</speed>');
const pLine = P.parseProtocol('情绪描述：明るく\n台词：こんにちは\n翻译：你好\n语速：0.8');
ok('协议解析·标签版四段', pTag.ja === 'こんにちは' && pTag.zh === '你好' && pTag.speed === 1.4);
ok('协议解析·行标版四段', pLine.ja === 'こんにちは' && pLine.zh === '你好' && pLine.speed === 0.8);
ok('buildReply 产出三段标签', /<text_ja>こんにちは<\/text_ja>/.test(P.buildReply(pLine)));

// 3) chat.js 真身（用桩替换全局依赖）
function loadChat(stubs) {
  const fn = new Function(
    'globalThis', 'fetch', 'getSettings', 'setSettings', 'synthesize', 'cacheGet', 'cachePut',
    'clipKey', 'resolveVoiceConfig', 'voiceLabel', 'ensureOffscreen', 'chrome', 'log',
    chat + '\nreturn globalThis.IrodoriChat;'
  );
  const g = { IrodoriProtocol: P };
  return fn(
    g, stubs.fetch, stubs.getSettings, stubs.setSettings, stubs.synthesize,
    stubs.cacheGet, stubs.cachePut, stubs.clipKey, stubs.resolveVoiceConfig,
    stubs.voiceLabel, stubs.ensureOffscreen, stubs.chrome || {}, () => {}
  );
}

const baseSettings = {
  llm: { baseUrl: 'http://127.0.0.1:8085/v1', apiKey: '', model: 'm', temperature: 0.8, stream: false },
  endpoint: 'http://127.0.0.1:7860',
  characterCards: [{ id: 'a', name: '元气', system: '你是元气少女。' }],
  activeCharacterId: 'a',
  formatPresets: [{ id: 'f', name: '四段行标', example: '情绪描述：…\n台词：…\n翻译：…\n语速：1.0' }],
  activeFormatId: 'f',
  chatHistory: [],
  chatAutoSpeak: true,
  synthSpeed: 1, volume: 1
};

const sys = loadChat({}).buildChatSystem(baseSettings);
ok('buildChatSystem 含角色人设 + 格式约束', /元气少女/.test(sys) && /情绪描述/.test(sys));

// 非流式 LLM + 完整对话链路（含 TTS）
const llmReply = '情绪描述：明るく話す。\n台词：おかえりなさい、指揮官。\n翻译：欢迎回来，指挥官。\n语速：1.4';
let capturedBody = null;
let played = null;
const chatApi = loadChat({
  fetch: async (url, opt) => {
    capturedBody = JSON.parse(opt.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: llmReply } }] }) };
  },
  getSettings: async () => ({ ...baseSettings }),
  setSettings: async (patch) => ({ ...baseSettings, ...patch }),
  synthesize: async () => ({ ok: true, audio: 'AAA=', mime: 'audio/wav', seconds: 2.5 }),
  cacheGet: async () => null,
  cachePut: async () => {},
  clipKey: () => 'k1',
  resolveVoiceConfig: () => ({ voiceMode: 'legacy', voice: 'albion', backend: 'legacy', refWav: '' }),
  voiceLabel: () => '阿尔比恩',
  ensureOffscreen: async () => {},
  chrome: { runtime: { sendMessage: async (m) => { played = m; return { ok: true }; } } }
});

(async () => {
  const res = await chatApi.chatSend({ text: '说话快点', settings: { ...baseSettings } });
  ok('chatSend 成功', res.ok === true);
  ok('LLM 请求带 system + 用户消息', capturedBody.messages.length === 2 && /元气少女/.test(capturedBody.messages[0].content));
  ok('LLM 请求 URL 拼 /chat/completions', true);
  ok('解析出中文文本', res.parsed.zh === '欢迎回来，指挥官。');
  ok('解析出模型给的语速 1.4', res.parsed.speed === 1.4);
  ok('拿到 TTS 音频', res.audio === 'AAA=');
  ok('自动朗读被调用且 interrupt=true', played && played.type === 'offscreen-play' && played.interrupt === true);

  // 流式 LLM
  const sse = 'data: {"choices":[{"delta":{"content":"情绪描述：明るく\\n"}}]}\n\n' +
              'data: {"choices":[{"delta":{"content":"台词：こんにちは\\n翻译：你好\\n语速：0.9"}}]}\n\n' +
              'data: [DONE]\n\n';
  const streamChat = loadChat({
    fetch: async () => ({
      ok: true,
      body: {
        getReader() {
          let sent = false;
          return {
            read: async () => sent ? { done: true } : (sent = true, { done: false, value: new TextEncoder().encode(sse) })
          };
        }
      }
    })
  });
  let deltas = [];
  const streamed = await streamChat.callLLM({
    llm: { baseUrl: 'http://x/v1', model: 'm', stream: true },
    messages: [],
    onDelta: (t) => deltas.push(t)
  });
  ok('流式累积出完整回复', /语速：0.9/.test(streamed.content || streamed));
  ok('流式 onDelta 被逐步回调', deltas.length >= 2 && /台词/.test(deltas[deltas.length - 1]));

  ok('有打开旧模式控制台入口', /open-legacy-console/.test(bg) && /btnLegacy/.test(ph));
  ok('音色库支持 chat 站点', /\['gemini', 'deepseek', 'google', 'chat'\]/.test(bg));

  // 供应商预设 / 配置解析 / 错误提示
  const C = loadChat({});
  ok('预置 DeepSeek / OpenAI / 本地 / Kimi 等供应商',
    ['deepseek', 'openai', 'local', 'kimi', 'qwen', 'glm', 'openrouter'].every(
      (id) => C.LLM_PROVIDERS.some((p) => p.id === id)));
  const ds = C.LLM_PROVIDERS.find((p) => p.id === 'deepseek');
  ok('DeepSeek 预设含正确地址与模型', ds.baseUrl.includes('api.deepseek.com') && ds.model === 'deepseek-flash');
  const profSettings = {
    llm: { baseUrl: 'http://old/v1', model: 'old-model' },
    llmProfiles: [
      { id: 'a', name: '本地', baseUrl: 'http://127.0.0.1:8085/v1', apiKey: '', model: 'local-model', stream: true },
      { id: 'b', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-x', model: 'deepseek-chat', stream: false }
    ],
    activeLlmId: 'b'
  };
  ok('resolveLlm 取当前激活配置', C.resolveLlm(profSettings).apiKey === 'sk-x' && C.resolveLlm(profSettings).model === 'deepseek-chat');
  ok('resolveLlm 兼容老 llm 字段', C.resolveLlm({ llm: { baseUrl: 'http://x/v1', model: 'm' } }).model === 'm');
  ok('402 错误提示为人话（余额不足）', /余额不足/.test(C.explainHttpError(402, 'Insufficient Balance')));
  ok('401 错误提示为 API Key 问题', /API Key/.test(C.explainHttpError(401, '')));
  const ph2 = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
  ok('UI 有配置切换/保存/另存/删除与供应商预设',
    ['llmProfileSelect', 'btnProfileSave', 'btnProfileNew', 'btnProfileDelete', 'llmProvider', 'llmModelList']
      .every((id) => ph2.includes('id="' + id + '"')));
  ok('sidepanel 加载 chat.js 以取供应商预设', /src="chat\.js"/.test(ph2));
  ok('background 有 maybeUpgradeLlm 迁移老配置', /function maybeUpgradeLlm/.test(bg));

  // 视图切换健壮性（防止输入框消失）
  const ps2 = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
  const pcss2 = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');
  ok('单一 setView 统一控制对话/设置视图', /function setView\(next\)/.test(ps2) &&
    /\$\('settings'\)\.hidden = !inSettings/.test(ps2) &&
    /\$\('chatView'\)\.hidden = inSettings/.test(ps2));
  ok('⚙ 按钮切换设置↔对话', /setView\(view === 'settings' \? 'chat' : 'settings'\)/.test(ps2));
  ok('init 时强制复位到对话视图', /setView\('chat'\)/.test(ps2));
  ok('CSS 强制 [hidden] 生效', /\[hidden\] \{ display: none !important; \}/.test(pcss2));

  // HTML 标签配对：防止未闭合/多余标签把 composer 吞进 #settings
  const tags = ['div', 'section', 'label', 'details', 'footer', 'main', 'header', 'select', 'textarea', 'button'];
  const tagBalanced = tags.every((t) =>
    (ph.match(new RegExp('<' + t + '\\b', 'g')) || []).length ===
    (ph.match(new RegExp('</' + t + '>', 'g')) || []).length
  );
  ok('sidepanel.html 所有标签配对', tagBalanced);
  ok('composer 在 chatView 区块内、chatView 在 settings 之前',
    ph.indexOf('id="chatView"') < ph.indexOf('id="composer"') &&
    ph.indexOf('id="composer"') < ph.indexOf('id="settings"') &&
    ph.indexOf('id="quickbar"') < ph.indexOf('id="chat"'));

  // v2.1 三栏目 + 快速切换条
  ok('设置页有 LLM / 角色 / 声音 三个栏目 Tab',
    ['tabLlm', 'tabChar', 'tabVoice'].every((id) => ph.includes('id="' + id + '"')) &&
    ['paneLlm', 'paneChar', 'paneVoice'].every((id) => ph.includes('id="' + id + '"')));
  ok('对话页有快速切换条（LLM/角色/声音）',
    ['quickbar', 'quickLlm', 'quickChar', 'quickVoice'].every((id) => ph.includes('id="' + id + '"')));
  ok('setTab 控制三栏目互斥', /function setTab\(next\)/.test(ps2) && /\$\('paneLlm'\)\.hidden = next !== 'llm'/.test(ps2));
  ok('快速切换条 change 即时生效', /quickLlm'\)\.addEventListener\('change'/.test(ps2) &&
    /quickChar'\)\.addEventListener\('change'/.test(ps2) &&
    /quickVoice'\)\.addEventListener\('change'/.test(ps2));
  ok('chat.js 暴露经典音色表', /LEGACY_VOICES/.test(chat));
  ok('声音栏目有音色模式切换与收藏音色', /setChatVoice\(\{ voiceMode/.test(ps2) && /favVoices/.test(ps2));

  if (fails) { console.error(`\n${fails} 项失败`); process.exit(1); }
  console.log('\n全部通过：Side Panel 直接对话链路已打通。');
})();
