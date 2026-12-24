/**
 * 直接对话模式（Side Panel）：调 OpenAI 兼容 LLM → 解析四段式 → 送 Irodori-TTS 合成。
 * 由 background.js importScripts 加载，复用全局的 IrodoriProtocol / log / getSettings /
 * setSettings / synthesize / cacheGet / cachePut / clipKey / resolveVoiceConfig / voiceLabel。
 */

/* 知名 OpenAI 兼容 API 预设：选供应商即预填 Base URL 与模型，用户只需填 API Key */
const LLM_PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro'], keyHint: '在 platform.deepseek.com 充值后创建 API Key' },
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
      thinking: active.thinking !== undefined ? active.thinking : (settings.thinkingEnabled !== undefined ? settings.thinkingEnabled : false),
      name: active.name || '',
      provider: active.provider || ''
    };
  }
  return settings.llm || {};
}

/* 是否 DeepSeek 官方端点（只有它支持 thinking 参数与峰谷计费） */
function isDeepSeekLlm(llm) {
  const base = String((llm && llm.baseUrl) || '').toLowerCase();
  return base.includes('api.deepseek.com');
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

/* ------------------------------------------------------------------ 峰谷计费 */

/* DeepSeek 定价（元 / 百万 tokens），2026-08-17 生效；空闲 = 高峰的一半 */
const DEEPSEEK_PRICING = {
  flash: { cacheHit: { peak: 0.04, off: 0.02 }, cacheMiss: { peak: 2.0, off: 1.0 }, output: { peak: 8.0, off: 4.0 } },
  pro:   { cacheHit: { peak: 0.30, off: 0.15 }, cacheMiss: { peak: 9.0, off: 4.5 }, output: { peak: 27.0, off: 13.5 } }
};

/* 简洁的中国法定节假日（月-日），用于峰谷判断；未覆盖的调休以官方为准 */
const CN_HOLIDAYS = new Set([
  '01-01', '05-01', '05-02', '05-03', '10-01', '10-02', '10-03'
]);

function beijingParts(date) {
  const d = new Date((date ? date.getTime() : Date.now()) + 8 * 3600 * 1000);
  return {
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(), // 0=周日
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes()
  };
}

/* 高峰：北京时间周一~周五（不含法定节假日）9:00-12:00、14:00-18:00；其余为空闲 */
function isDeepSeekPeak(date) {
  const b = beijingParts(date);
  if (b.weekday === 0 || b.weekday === 6) return false;
  const md = String(b.month).padStart(2, '0') + '-' + String(b.day).padStart(2, '0');
  if (CN_HOLIDAYS.has(md)) return false;
  const m = b.minutes;
  return (m >= 9 * 60 && m < 12 * 60) || (m >= 14 * 60 && m < 18 * 60);
}

/* 距离下一次峰谷切换的提示（用于界面显示） */
function peakStatusText(date) {
  const b = beijingParts(date);
  const peak = isDeepSeekPeak(date);
  const m = b.minutes;
  let next;
  if (peak) {
    next = (m < 12 * 60 ? '12:00' : '18:00') + ' 转空闲（半价）';
  } else {
    next = (b.weekday === 0 || b.weekday === 6) ? '周末全天空闲' :
      (m < 9 * 60 ? '09:00 转高峰' : (m < 14 * 60 ? '14:00 转高峰' : '次日 09:00 转高峰'));
  }
  return (peak ? '高峰时段' : '空闲时段 · 半价') + ' · ' + next;
}

function priceTierFor(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('v4-pro') || m.includes('r1') || m.includes('reasoner')) return 'pro';
  return 'flash'; // deepseek-flash / deepseek-chat（已下线，按 flash 计费）
}

/* 按 usage 与当前时段算 DeepSeek 费用（元）；非 DeepSeek 返回 null */
function calcDeepSeekCost(usage, model, peak) {
  if (!usage) return null;
  const cached = Number(usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) || 0;
  const prompt = Number(usage.prompt_tokens) || 0;
  const completion = Number(usage.completion_tokens) || 0;
  const total = Number(usage.total_tokens) || (prompt + completion);
  const p = DEEPSEEK_PRICING[priceTierFor(model)];
  const slot = peak ? 'peak' : 'off';
  const miss = Math.max(0, prompt - cached);
  const cost = (cached * p.cacheHit[slot] + miss * p.cacheMiss[slot] + completion * p.output[slot]) / 1e6;
  return { cost, cached, miss, prompt, completion, total, slot, tier: priceTierFor(model) };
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

/**
 * 调 OpenAI 兼容 /chat/completions，支持流式（SSE）与非流式。
 * 返回 { content, usage, reasoning }。
 * DeepSeek 专属：thinking 开关（enabled/disabled）、stream_options.include_usage、reasoning_content。
 */
async function callLLM({ llm, messages, onDelta }) {
  const base = String(llm.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('请在设置里填写 LLM 服务地址（Base URL）');
  const url = /\/chat\/completions$/i.test(base) ? base : base + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (llm.apiKey) headers.Authorization = 'Bearer ' + String(llm.apiKey).trim();

  const ds = isDeepSeekLlm(llm);
  const thinkingOn = ds && llm.thinking === true;
  const wantStream = !!llm.stream && typeof onDelta === 'function';
  const body = {
    model: llm.model || 'local-model',
    messages,
    stream: wantStream
  };
  // DeepSeek 思考模式忽略 temperature，传了也不生效；非思考模式才传
  if (!thinkingOn && Number.isFinite(Number(llm.temperature))) {
    body.temperature = Number(llm.temperature);
  }
  if (ds) {
    // OpenAI 兼容格式：{"thinking":{"type":"enabled"|"disabled"}}
    body.thinking = { type: thinkingOn ? 'enabled' : 'disabled' };
    if (wantStream) body.stream_options = { include_usage: true };
  }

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
    const msg = data?.choices?.[0]?.message || {};
    const content = msg.content;
    if (typeof content !== 'string') throw new Error('LLM 返回格式不对（没有 choices[0].message.content）');
    if (onDelta) onDelta(content);
    return { content, usage: data.usage || null, reasoning: msg.reasoning_content || '' };
  }

  // 流式 SSE
  const reader = resp.body && resp.body.getReader();
  if (!reader) {
    clearTimeout(timer);
    const data = await resp.json();
    const msg = data?.choices?.[0]?.message || {};
    return { content: msg.content || '', usage: data.usage || null, reasoning: msg.reasoning_content || '' };
  }
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let full = '';
  let reasoning = '';
  let usage = null;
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
        if (obj.usage) usage = obj.usage; // 通常最后一个 chunk 带总用量
        const d0 = obj?.choices?.[0]?.delta || {};
        const r = d0.reasoning_content || '';
        const delta = d0.content || obj?.choices?.[0]?.text || '';
        if (r) reasoning += r;
        if (delta) {
          full += delta;
          onDelta(full);
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }
  return { content: full, usage, reasoning };
}

/**
 * 一条完整对话：LLM → 解析 → TTS → 存历史。
 * baseHistory：本次请求之前的历史（已按发送/重生成/编辑截断好）
 * appendUser：是否把 text 作为新 user 消息追加（新发送/编辑=true，重新生成=false）
 * onUsage：拿到 usage 时回调，便于界面实时显示
 */
async function chatSend({ text, baseHistory, appendUser = true, settings, onDelta, onUsage }) {
  const userText = String(text || '').trim();
  if (appendUser && !userText) return { ok: false, error: '消息不能为空' };

  const llm = resolveLlm(settings);
  const system = buildChatSystem(settings);
  const history = Array.isArray(baseHistory) ? baseHistory : (Array.isArray(settings.chatHistory) ? settings.chatHistory : []);
  const recent = history.slice(-20).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: String(m.text || '')
  }));
  const messages = [{ role: 'system', content: system }, ...recent];
  if (appendUser) messages.push({ role: 'user', content: userText });

  let result;
  try {
    result = await callLLM({ llm, messages, onDelta });
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
  const { content, usage, reasoning } = result;
  const replyText = String(content || '').trim();
  if (!replyText) return { ok: false, error: 'LLM 返回了空回复' };

  // 计费：仅 DeepSeek 官方端点按峰谷算钱；其它供应商只记 token
  const bill = isDeepSeekLlm(llm)
    ? calcDeepSeekCost(usage, llm.model, isDeepSeekPeak(new Date()))
    : (usage ? { cost: null, cached: Number(usage.prompt_tokens_details?.cached_tokens) || 0, miss: 0, prompt: Number(usage.prompt_tokens) || 0, completion: Number(usage.completion_tokens) || 0, total: Number(usage.total_tokens) || 0, slot: null } : null);
  if (onUsage) onUsage(usage, bill);

  const P = globalThis.IrodoriProtocol;
  const parsed = P.parseProtocol(replyText);

  // 送 TTS 合成日语台词（复用站点音色与缓存链路；site='chat' 走独立音色槽位，缺省回退默认）
  let audio = null, mime = null, seconds = null, ttsError = null;
  if (parsed.ja && !P.isHintEcho(parsed, (settings.formatPresets || []).find((p) => p.id === settings.activeFormatId)?.example || '')) {
    const cfg = resolveVoiceConfig(settings, 'chat');
    const useCfg = { ...cfg, speed: parsed.speed || settings.synthSpeed };
    const key = clipKey('chat', useCfg, replyText);
    const cached = await cacheGet(key);
    if (cached) {
      audio = cached.audio; mime = cached.mime; seconds = cached.seconds;
    } else {
      const res = await synthesize({
        reply: P.buildReply(parsed),
        voice: useCfg.voice, backend: useCfg.backend,
        refWav: useCfg.refWav, refStart: useCfg.refStart, refEnd: useCfg.refEnd,
        speed: useCfg.speed, endpoint: settings.endpoint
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
  const newMessages = [];
  if (appendUser) newMessages.push({ role: 'user', text: userText, ts: now });
  newMessages.push({
    role: 'assistant', text: replyText, ts: now + 1,
    parsed: { caption: parsed.caption, ja: parsed.ja, zh: parsed.zh, speed: parsed.speed },
    speed: parsed.speed || settings.synthSpeed,
    usage: usage || null,
    bill: bill || null,
    reasoning: reasoning || '',
    thinking: !!llm.thinking
  });
  const nextHistory = [...history, ...newMessages].slice(-100);
  await setSettings({ chatHistory: nextHistory });

  // 自动朗读：直接对话里用户刚发消息，打断当前语音立即播（interrupt=true）
  if (audio && settings.chatAutoSpeak !== false) {
    try {
      await ensureOffscreen();
      await chrome.runtime.sendMessage({
        type: 'offscreen-play', audio, mime: mime || 'audio/wav',
        rate: 1, volume: typeof settings.volume === 'number' ? settings.volume : 1, interrupt: true
      });
    } catch (err) {
      log('chat auto-play failed', String(err && err.message ? err.message : err));
    }
  }

  return {
    ok: true,
    reply: replyText,
    parsed: { caption: parsed.caption, ja: parsed.ja, zh: parsed.zh, speed: parsed.speed },
    audio, mime, seconds, ttsError,
    usage: usage || null, bill: bill || null, reasoning: reasoning || '',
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

globalThis.IrodoriChat = {
  LLM_PROVIDERS, LEGACY_VOICES, DEEPSEEK_PRICING,
  resolveLlm, isDeepSeekLlm, explainHttpError, buildChatSystem,
  isDeepSeekPeak, peakStatusText, priceTierFor, calcDeepSeekCost,
  callLLM, chatSend
};
