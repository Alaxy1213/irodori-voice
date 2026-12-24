/**
 * 直接对话模式（Side Panel）：调 OpenAI 兼容 LLM → 解析四段式 → 送 Irodori-TTS 合成。
 * 由 background.js importScripts 加载，复用全局的 IrodoriProtocol / log / getSettings /
 * setSettings / synthesize / cacheGet / cachePut / clipKey / resolveVoiceConfig / voiceLabel。
 */

/* 知名 OpenAI 兼容 API 预设：选供应商即预填 Base URL 与模型，用户只需填 API Key */
const LLM_PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'], keyHint: '在 platform.deepseek.com 充值后创建 API Key' },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'], keyHint: '在 platform.openai.com 创建 API Key' },
  { id: 'local', name: '本地 llama.cpp', baseUrl: 'http://127.0.0.1:8085/v1', model: 'local-model',
    models: [], keyHint: '本地服务一般不需要 API Key' },
  { id: 'kimi', name: 'Moonshot Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-k2-0711-preview'], keyHint: '在 platform.moonshot.cn 创建 API Key' },
  { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus',
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max'], keyHint: '在 dashscope.console.aliyun.com 创建 API Key' },
  { id: 'glm', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash',
    models: ['glm-4-flash', 'glm-4-plus', 'glm-4.6'], keyHint: '在 bigmodel.cn 创建 API Key' },
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini',
    models: ['openai/gpt-4o-mini', 'deepseek/deepseek-chat', 'anthropic/claude-3.5-haiku'], keyHint: '在 openrouter.ai 创建 API Key' },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'], keyHint: '在 cloud.siliconflow.cn 创建 API Key' },
  { id: 'custom', name: '自定义', baseUrl: '', model: '', models: [], keyHint: '填任意 OpenAI 兼容端点' }
];

/* 从已保存的 API 配置里取当前生效的一套；老设置没有 llmProfiles 时回退到 settings.llm */
function resolveLlm(settings) {
  const profiles = Array.isArray(settings.llmProfiles) ? settings.llmProfiles : [];
  const active = profiles.find((p) => p.id === settings.activeLlmId) || profiles[0];
  if (active) {
    return {
      baseUrl: active.baseUrl || '',
      apiKey: active.apiKey || '',
      model: active.model || 'local-model',
      temperature: active.temperature ?? 0.8,
      stream: active.stream !== false,
      name: active.name || ''
    };
  }
  return settings.llm || {};
}

/* HTTP 状态码 → 人话提示，尤其 402 余额不足别让人误以为是插件坏了 */
function explainHttpError(status, detail) {
  const hint = {
    400: '请求参数不对（检查模型名是否与供应商匹配）',
    401: 'API Key 无效或没填',
    402: '账户余额不足，请到对应平台充值（请求其实已连通）',
    403: '没有权限访问该模型或地区受限',
    404: '接口地址或模型名不对',
    429: '请求太频繁或额度用尽，稍后再试',
    500: '服务端临时故障',
    502: '网关错误，稍后再试',
    503: '服务暂不可用'
  }[status] || '';
  return 'LLM 返回 HTTP ' + status + (hint ? '：' + hint : '') + (detail ? '（' + String(detail).slice(0, 160) + '）' : '');
}

/* 组装发给 LLM 的 system 提示词：角色卡人设 + 输出格式约束 */
function buildChatSystem(settings) {
  const cards = Array.isArray(settings.characterCards) ? settings.characterCards : [];
  const card = cards.find((c) => c.id === settings.activeCharacterId) || cards[0];
  const presets = Array.isArray(settings.formatPresets) ? settings.formatPresets : [];
  const preset = presets.find((p) => p.id === settings.activeFormatId) || presets[0];

  const parts = [];
  if (card && card.system) parts.push(String(card.system).trim());
  if (preset && preset.example) {
    parts.push('你必须严格按下面的格式回复，只输出格式要求的内容：\n' + String(preset.example).trim());
  }
  return parts.join('\n\n');
}

/* 调 OpenAI 兼容 /chat/completions，支持流式（SSE）与非流式 */
async function callLLM({ llm, messages, onDelta }) {
  const base = String(llm.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('请在设置里填写 LLM 服务地址（Base URL）');
  const url = /\/chat\/completions$/i.test(base) ? base : base + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (llm.apiKey) headers.Authorization = 'Bearer ' + String(llm.apiKey).trim();

  const wantStream = !!llm.stream && typeof onDelta === 'function';
  const body = {
    model: llm.model || 'local-model',
    messages,
    temperature: Number.isFinite(Number(llm.temperature)) ? Number(llm.temperature) : 0.8,
    stream: wantStream
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 300000);
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
  } catch (err) {
    clearTimeout(timer);
    const m = String(err && err.message ? err.message : err);
    throw new Error(/abort/i.test(m) ? 'LLM 请求超时（5 分钟）' : '连不上 LLM 服务：' + m);
  }

  if (!resp.ok) {
    clearTimeout(timer);
    let detail = '';
    try { detail = (await resp.json()).error?.message || (await resp.text()); } catch {}
    throw new Error(explainHttpError(resp.status, detail));
  }

  // 非流式
  if (!wantStream) {
    clearTimeout(timer);
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('LLM 返回格式不对（没有 choices[0].message.content）');
    if (onDelta) onDelta(content);
    return content;
  }

  // 流式 SSE
  const reader = resp.body && resp.body.getReader();
  if (!reader) {
    clearTimeout(timer);
    const data = await resp.json();
    return data?.choices?.[0]?.message?.content || '';
  }
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let full = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let obj;
        try { obj = JSON.parse(payload); } catch { continue; }
        const delta = obj?.choices?.[0]?.delta?.content || obj?.choices?.[0]?.text || '';
        if (delta) {
          full += delta;
          onDelta(full);
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return full;
}

/* 一条完整对话：用户消息 → LLM → 解析 → TTS → 存历史 */
async function chatSend({ text, settings, onDelta }) {
  const userText = String(text || '').trim();
  if (!userText) return { ok: false, error: '消息不能为空' };

  const system = buildChatSystem(settings);
  const history = Array.isArray(settings.chatHistory) ? settings.chatHistory : [];
  // 只带最近 20 条，避免上下文过长；只传文本，不传音频
  const recent = history.slice(-20).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: String(m.text || '')
  }));
  const messages = [{ role: 'system', content: system }, ...recent, { role: 'user', content: userText }];

  let replyText;
  try {
    replyText = await callLLM({ llm: resolveLlm(settings), messages, onDelta });
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
  replyText = String(replyText || '').trim();
  if (!replyText) return { ok: false, error: 'LLM 返回了空回复' };

  const P = globalThis.IrodoriProtocol;
  const parsed = P.parseProtocol(replyText);

  // 送 TTS 合成日语台词（复用站点音色与缓存链路；site='chat' 走独立音色槽位，缺省回退默认）
  let audio = null, mime = null, seconds = null, ttsError = null;
  if (parsed.ja && !P.isHintEcho(parsed, (settings.formatPresets || []).find((p) => p.id === settings.activeFormatId)?.example || '')) {
    const cfg = resolveVoiceConfig(settings, 'chat');
    const useCfg = {
      ...cfg,
      speed: parsed.speed || settings.synthSpeed
    };
    const key = clipKey('chat', useCfg, replyText);
    const cached = await cacheGet(key);
    if (cached) {
      audio = cached.audio; mime = cached.mime; seconds = cached.seconds;
    } else {
      const res = await synthesize({
        reply: P.buildReply(parsed),
        voice: useCfg.voice,
        backend: useCfg.backend,
        refWav: useCfg.refWav,
        refStart: useCfg.refStart,
        refEnd: useCfg.refEnd,
        speed: useCfg.speed,
        endpoint: settings.endpoint
      });
      if (res && res.ok) {
        audio = res.audio; mime = res.mime; seconds = res.seconds;
        await cachePut(key, res);
      } else {
        ttsError = res && res.error ? res.error : 'TTS 合成失败';
      }
    }
  }

  const now = Date.now();
  const newMessages = [
    { role: 'user', text: userText, ts: now },
    {
      role: 'assistant', text: replyText, ts: now + 1,
      parsed: { caption: parsed.caption, ja: parsed.ja, zh: parsed.zh, speed: parsed.speed },
      speed: parsed.speed || settings.synthSpeed
    }
  ];
  const nextHistory = [...history, ...newMessages].slice(-100);
  await setSettings({ chatHistory: nextHistory });

  // 自动朗读：直接对话里用户刚发消息，打断当前语音立即播（interrupt=true）
  if (audio && settings.chatAutoSpeak !== false) {
    try {
      await ensureOffscreen();
      await chrome.runtime.sendMessage({
        type: 'offscreen-play',
        audio,
        mime: mime || 'audio/wav',
        rate: 1,
        volume: typeof settings.volume === 'number' ? settings.volume : 1,
        interrupt: true
      });
    } catch (err) {
      log('chat auto-play failed', String(err && err.message ? err.message : err));
    }
  }

  return {
    ok: true,
    reply: replyText,
    parsed: { caption: parsed.caption, ja: parsed.ja, zh: parsed.zh, speed: parsed.speed },
    audio,
    mime,
    seconds,
    ttsError,
    label: voiceLabel(settings, 'chat')
  };
}

/* 经典五角色音色（与 background.js 的 LEGACY_NAMES 保持一致） */
const LEGACY_VOICES = [
  { id: 'albion', name: '阿尔比恩' },
  { id: 'taihou', name: '大凤' },
  { id: 'shinano', name: '信浓' },
  { id: 'brest', name: '布雷斯特' },
  { id: 'jinshi', name: '金狮' }
];

globalThis.IrodoriChat = { LLM_PROVIDERS, LEGACY_VOICES, resolveLlm, explainHttpError, buildChatSystem, callLLM, chatSend };
