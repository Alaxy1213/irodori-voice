/**
 * 后台 service worker：所有对本地 Irodori-TTS 的请求都从这里发出。
 *
 * 为什么不在页面里直接 fetch：127.0.0.1:7860 没有返回 CORS 头，
 * 从 https://gemini.google.com 直接请求会被浏览器拦掉。
 * 扩展的 service worker 带 host_permissions，不受同源策略限制。
 */

importScripts('protocol.js', 'chat.js');

// 四段式输出格式示例（标签版 / 行标版），提示词、格式预设、角色卡共用
const HINT_TAG_BODY =
  '⟦VOICE⟧ 下面四行是格式示例，不是要你复述的内容。请按我的问题回答，' +
  '只输出这四段，每个标签都必须闭合，标签之外不要任何文字、寒暄、解释或 Markdown。' +
  '语速按用户的话选：没提速度=1.0；“慢一点/轻声/疲惫/难过”=0.7；“稍快/兴奋”=1.2；' +
  '“快点/再快”=1.4；“最快/超速”=1.5；“太快了/慢些”=0.8。' +
  '用户说“太快了”就一定要降到 1.0 以下，不要只降到 0.9；不要凭情绪自己加减。' +
  '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
  '<text_ja>おかえりなさい、指揮官。</text_ja>' +
  '<text_zh>欢迎回来，指挥官。</text_zh>' +
  '<speed>1.0</speed>';
const HINT_DS_BODY =
  '⟦VOICE⟧ 下面四行是格式示例，不是要你复述的内容。请按我的问题回答，' +
  '只输出这四行，每行以固定词开头，不要任何其他文字、寒暄、解释或 Markdown。' +
  '语速按用户的话选：没提速度=1.0；“慢一点/轻声/疲惫/难过”=0.7；“稍快/兴奋”=1.2；' +
  '“快点/再快”=1.4；“最快/超速”=1.5；“太快了/慢些”=0.8。' +
  '用户说“太快了”就一定要降到 1.0 以下，不要只降到 0.9；不要凭情绪自己加减。\n' +
  '情绪描述：明るく弾んだ声で、早口に、話す。\n' +
  '台词：おかえりなさい、指揮官。\n' +
  '翻译：欢迎回来，指挥官。\n' +
  '语速：1.0';

const DEFAULT_SETTINGS = {
  enabled: true,
  endpoint: 'http://127.0.0.1:7860',

  // 三种音色模式：legacy=五个经典角色，moear=912 个音色库，clone=参考音频克隆
  voiceMode: 'legacy',
  voice: 'albion',
  moearVoice: '',
  moearName: '',
  refWav: '',
  refStart: null,
  refEnd: null,

  // 按站点分别记住音色：{ gemini: {...}, deepseek: {...} }
  // 某个站点没配过的字段，回退到上面那套默认值
  siteVoices: {},

  // 音色收藏 / 最近使用（跨站点，按音色 id 存，详情从 catalog 查）
  favVoices: [],
  recentVoices: [],

  version: 5, // 提示词协议版本：5=带数值锚点的语速（比 v4 的模糊描述准确）。
  formatEnabled: true,
  hintText: HINT_TAG_BODY,
  // DeepSeek 用行标版：它的 markdown 渲染器可能把 <caption_ja> 这种未知标签吃掉
  hintTextDs: HINT_DS_BODY,
  zhOnly: true,
  autoPlay: true,
  playbackRate: 1,
  // 合成语速：0.5–1.5 倍，传给后端 /tts/reply 的 speed 参数（1.0 原速）
  synthSpeed: 1,
  volume: 1,

  // ---- 直接对话模式（Side Panel）----
  llm: {
    baseUrl: 'http://127.0.0.1:8085/v1', // OpenAI 兼容端点，如本地 llama.cpp / DeepSeek / OpenAI
    apiKey: '',
    model: 'local-model',
    temperature: 0.8,
    stream: true
  },
  // 多套已保存的 API 配置，方便一键切换模型；activeLlmId 指向当前生效的一套
  llmProfiles: [
    { id: 'local', name: '本地 llama.cpp', provider: 'local', baseUrl: 'http://127.0.0.1:8085/v1', apiKey: '', model: 'local-model', temperature: 0.8, stream: true },
    { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', temperature: 0.8, stream: true },
    { id: 'openai', name: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini', temperature: 0.8, stream: true }
  ],
  activeLlmId: 'local',
  // 角色卡：system 提示词定义人设与说话风格；可编辑/新增/删除
  characterCards: [
    {
      id: 'energetic',
      name: '元气少女',
      system: '你是活泼开朗、元气满满的少女，说话明快、带点俏皮和感叹，语气亲昵地称呼对方「指挥官」。'
    },
    {
      id: 'elegant',
      name: '知性姐姐',
      system: '你是温柔知性、从容优雅的大姐姐，语调舒缓、用词文雅，偶尔带一点意味深长的调侃，称呼对方「指挥官」。'
    },
    {
      id: 'cool',
      name: '冷艳舰长',
      system: '你是冷静凛然、气场强大的舰长，话不多但字字有分量，语气淡定中透着一丝慵懒的威严，称呼对方「指挥官」。'
    },
    {
      id: 'shy',
      name: '害羞小恶魔',
      system: '你是容易害羞却爱故作镇定的小恶魔，说话时断面红心跳、时又故作大胆地逗弄对方，语气忽紧忽慢，称呼对方「指挥官」。'
    }
  ],
  activeCharacterId: 'energetic',
  // 输出格式预设：决定发给 LLM 的格式约束与解析方式
  formatPresets: [
    { id: 'four-tag', name: '四段·标签版', example: HINT_TAG_BODY },
    { id: 'four-line', name: '四段·行标版', example: HINT_DS_BODY }
  ],
  activeFormatId: 'four-line',
  chatHistory: [], // [{ role:'user'|'assistant', text, ts, parsed?, audio?, speed? }]
  chatAutoSpeak: true // 直接对话里收到回复是否自动朗读
};

const LEGACY_NAMES = {
  albion: '阿尔比恩',
  taihou: '大凤',
  shinano: '信浓',
  brest: '布雷斯特',
  jinshi: '金狮'
};

const VOICE_FIELDS = [
  'voiceMode',
  'voice',
  'moearVoice',
  'moearName',
  'refWav',
  'refStart',
  'refEnd'
];

/**
 * 每个站点各记一套音色。siteVoices[site] 里没写的字段，回退到顶层默认值，
 * 这样老版本存的设置不用迁移也能继续用。
 */
function voiceSource(settings, site) {
  const per = (settings.siteVoices && settings.siteVoices[site]) || {};
  const pick = (key, fallback) => (per[key] !== undefined ? per[key] : fallback);
  return {
    voiceMode: pick('voiceMode', settings.voiceMode) || 'legacy',
    voice: pick('voice', settings.voice) || 'albion',
    moearVoice: pick('moearVoice', settings.moearVoice) || '',
    moearName: pick('moearName', settings.moearName) || '',
    refWav: pick('refWav', settings.refWav) || '',
    refStart: pick('refStart', settings.refStart),
    refEnd: pick('refEnd', settings.refEnd)
  };
}

function voiceLabel(settings, site) {
  const v = voiceSource(settings, site);
  if (v.voiceMode === 'clone') return '克隆';
  if (v.voiceMode === 'moear') return v.moearName || v.moearVoice || 'moear';
  return LEGACY_NAMES[v.voice] || v.voice || 'albion';
}

/**
 * 把当前设置翻译成 /tts/reply 需要的三个字段。
 * clone 模式的 voice 只是个标签（服务端用 ref_wav 决定音色），传什么都行。
 */
function resolveVoiceConfig(settings, site) {
  const v = voiceSource(settings, site);
  if (v.voiceMode === 'clone') {
    return {
      voice: 'clone',
      backend: 'clone',
      refWav: v.refWav,
      refStart: v.refStart,
      refEnd: v.refEnd
    };
  }
  if (v.voiceMode === 'moear') {
    return { voice: v.moearVoice, backend: 'moear' };
  }
  return { voice: v.voice, backend: 'legacy' };
}

const debugLog = [];
function log(...args) {
  const line = new Date().toISOString().slice(11, 19) + ' ' + args.map(String).join(' ');
  debugLog.push(line);
  if (debugLog.length > 200) debugLog.shift();
  console.log('[Irodori]', ...args);
}

/* ---------------------------------------------------------------- settings */

// 旧版默认提示词（v3 三段式、v4 四段式模糊语速）。只在"原封不动的旧默认"上
// 自动升级到 v5（带数值锚点），用户自己改过的提示词绝不动。
const OLD_HINT_TEXT_V4 =
  '⟦VOICE⟧ 下面四行是格式示例，不是要你复述的内容。请按我的问题回答，' +
  '只输出这四段，每个标签都必须闭合，标签之外不要任何文字、寒暄、解释或 Markdown。' +
  '语速根据你的回答内容决定（兴奋/快=数字大，平静/慢=数字小），范围 0.5–1.5：' +
  '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
  '<text_ja>おかえりなさい、指揮官。</text_ja>' +
  '<text_zh>欢迎回来，指挥官。</text_zh>' +
  '<speed>1.2</speed>';
const OLD_HINT_DS_V4 =
  '⟦VOICE⟧ 下面四行是格式示例，不是要你复述的内容。请按我的问题回答，' +
  '只输出这四行，每行以固定词开头，不要任何其他文字、寒暄、解释或 Markdown。' +
  '语速根据你的回答内容决定（兴奋/快=数字大，平静/慢=数字小），范围 0.5–1.5：\n' +
  '情绪描述：明るく弾んだ声で、早口に、話す。\n' +
  '台词：おかえりなさい、指揮官。\n' +
  '翻译：欢迎回来，指挥官。\n' +
  '语速：1.2';
const OLD_HINT_TEXT =
  '⟦VOICE⟧ 下面三行是格式示例，不是要你复述的内容。请按我的问题回答，' +
  '只输出这三段，每个标签都必须闭合，标签之外不要任何文字、寒暄、解释或 Markdown：' +
  '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
  '<text_ja>おかえりなさい、指揮官。</text_ja>' +
  '<text_zh>欢迎回来，指挥官。</text_zh>';
const OLD_HINT_DS =
  '⟦VOICE⟧ 下面三行是格式示例，不是要你复述的内容。请按我的问题回答，' +
  '只输出这三行，每行以固定词开头，不要任何其他文字、寒暄、解释或 Markdown：\n' +
  '情绪描述：明るく弾んだ声で、早口に、話す。\n' +
  '台词：おかえりなさい、指揮官。\n' +
  '翻译：欢迎回来，指挥官。';

function maybeUpgradeHints(settings) {
  // 只有整段等于旧默认（或末尾只差标点空白）才升级；自定义提示词保持原样。
  const norm = (s) => String(s || '').replace(/\s+/g, '').trim();
  const patch = {};
  const isOld = (v, a, b) => v && (norm(v) === norm(a) || (b && norm(v) === norm(b)));
  if (isOld(settings.hintText, OLD_HINT_TEXT, OLD_HINT_TEXT_V4)) {
    patch.hintText = DEFAULT_SETTINGS.hintText;
  }
  if (isOld(settings.hintTextDs, OLD_HINT_DS, OLD_HINT_DS_V4)) {
    patch.hintTextDs = DEFAULT_SETTINGS.hintTextDs;
  }
  return Object.keys(patch).length ? { ...settings, ...patch } : settings;
}

function maybeUpgradeLlm(settings) {
  // 老用户只有 settings.llm（可能已手填 DeepSeek 等），一次性转成 llmProfiles 里的一条，别丢配置
  if (Array.isArray(settings.llmProfiles) && settings.llmProfiles.length) return settings;
  const llm = settings.llm || {};
  if (!llm.baseUrl) return settings;
  const provider = (globalThis.IrodoriChat && globalThis.IrodoriChat.LLM_PROVIDERS || [])
    .find((p) => llm.baseUrl.toLowerCase().includes(p.baseUrl.replace(/^https?:\/\//, '').split('/')[0]));
  const profile = {
    id: 'imported', name: (provider && provider.name) || '我的 API',
    provider: (provider && provider.id) || 'custom',
    baseUrl: llm.baseUrl,
    apiKey: llm.apiKey || '',
    model: llm.model || 'local-model',
    temperature: llm.temperature ?? 0.8,
    stream: llm.stream !== false
  };
  return { ...settings, llmProfiles: [profile], activeLlmId: profile.id };
}

async function getSettings() {
  const stored = await chrome.storage.local.get(null);
  return maybeUpgradeLlm(maybeUpgradeHints({ ...DEFAULT_SETTINGS, ...stored }));
}

async function setSettings(patch) {
  await chrome.storage.local.set(patch);
  return getSettings();
}

async function setupSidePanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    log('sidePanel behavior failed', String(err && err.message ? err.message : err));
  }
}

// 兜底：任何未捕获的 Promise 拒绝都记录下来，避免 Chrome 在扩展页挂「错误」红标
self.addEventListener('unhandledrejection', (ev) => {
  log('unhandled rejection', String(ev && ev.reason ? (ev.reason.message || ev.reason) : ev));
  if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
});
self.addEventListener('error', (ev) => {
  log('uncaught error', String(ev && ev.message ? ev.message : ev));
  if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
});

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const stored = await chrome.storage.local.get(null);
    if (!Object.keys(stored).length) {
      await chrome.storage.local.set(DEFAULT_SETTINGS);
    }
    await setupSidePanel();
  } catch (err) {
    log('onInstalled failed', String(err && err.message ? err.message : err));
  }
});
chrome.runtime.onStartup.addListener(() => { setupSidePanel().catch(() => {}); });
setupSidePanel();

/* ------------------------------------------------------------------ helpers */

function trimBase(endpoint) {
  return String(endpoint || DEFAULT_SETTINGS.endpoint).replace(/\/+$/, '');
}

function bufToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * 带网络层重试的 JSON fetch。
 * TTS 服务刚开机加载模型时，端口可能还没监听，会短暂报 TypeError: Failed to fetch；
 * 只针对这种网络层错误重试（不重试 HTTP 4xx/5xx，也不重试超时），覆盖启动窗口。
 */
async function fetchJson(url, options = {}, timeoutMs = 10000) {
  const delays = [700, 1500, 2500]; // 累计约 4.7s，覆盖服务启动瞬间
  let lastErr = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { ...options, signal: ctrl.signal });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { detail: text.slice(0, 400) };
      }
      return { resp, data };
    } catch (err) {
      lastErr = err;
      const msg = String(err && err.message ? err.message : err);
      const isNetErr = /failed to fetch|networkerror|load failed/i.test(msg);
      if (!isNetErr || attempt >= delays.length) throw err;
      log('tts fetch retry', attempt + 1, url);
      await new Promise((r) => setTimeout(r, delays[attempt]));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/* ------------------------------------------------------------------- health */

async function health(endpoint) {
  const base = trimBase(endpoint);
  try {
    const { resp, data } = await fetchJson(base + '/health', {}, 5000);
    if (!resp.ok) {
      return { ok: false, error: `HTTP ${resp.status}`, endpoint: base };
    }
    return {
      ok: true,
      endpoint: base,
      loaded: !!data.loaded,
      status: data.status || '',
      device: data.device || '',
      precision: data.precision || '',
      voices: Array.isArray(data.voices) ? data.voices : [],
      moearVoiceCount: data.moear_voice_count || 0
    };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    return {
      ok: false,
      endpoint: base,
      error: /abort/i.test(msg)
        ? '连接超时'
        : /failed to fetch|networkerror/i.test(msg)
          ? '连不上 TTS 服务（服务可能未启动或正在加载模型，请双击整合包「一键启动.bat」，等托盘出现后再点「保存并连接」）'
          : '连不上本地服务：' + msg
    };
  }
}

/* ---------------------------------------------------------------- audio cache */

/**
 * 合成过的语音存 IndexedDB，key = 音色配置 + 台词。这样：
 *  - 重播、切历史、刷新页面后再读同一段，直接命中缓存，不再重新合成；
 *  - 换个音色/台词就是新 key，不会串音。
 * 只存音频 base64 和元信息，体量可控；超过上限时按时间淘汰最旧的。
 */
const AUDIO_DB = 'irodori-audio-cache';
const AUDIO_STORE = 'clips';
const CACHE_MAX = 300; // 最多缓存多少段，够用又不会无限涨
let audioDbPromise = null;

function openAudioDb() {
  if (audioDbPromise) return audioDbPromise;
  audioDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(AUDIO_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AUDIO_STORE)) {
        const store = db.createObjectStore(AUDIO_STORE, { keyPath: 'key' });
        store.createIndex('at', 'at');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      audioDbPromise = null;
      reject(req.error);
    };
  });
  return audioDbPromise;
}

function idbDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function cacheGet(key) {
  try {
    const db = await openAudioDb();
    const tx = db.transaction(AUDIO_STORE, 'readonly');
    const req = tx.objectStore(AUDIO_STORE).get(key);
    const entry = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return entry && entry.audio ? entry : null;
  } catch {
    return null; // 缓存坏了就当没有，走正常合成
  }
}

async function cachePut(key, result) {
  try {
    const db = await openAudioDb();
    const tx = db.transaction(AUDIO_STORE, 'readwrite');
    tx.objectStore(AUDIO_STORE).put({
      key,
      audio: result.audio,
      mime: result.mime,
      seconds: result.seconds,
      label: result.label,
      voice: result.voice,
      at: Date.now()
    });
    await idbDone(tx);
    trimCache(db).catch(() => {});
  } catch (err) {
    log('cache put failed', String(err));
  }
}

async function trimCache(db) {
  const tx = db.transaction(AUDIO_STORE, 'readonly');
  const countReq = tx.objectStore(AUDIO_STORE).count();
  const count = await new Promise((resolve, reject) => {
    countReq.onsuccess = () => resolve(countReq.result);
    countReq.onerror = () => reject(countReq.error);
  });
  if (count <= CACHE_MAX) return;

  const del = db.transaction(AUDIO_STORE, 'readwrite');
  const store = del.objectStore(AUDIO_STORE);
  let n = 0;
  const need = count - CACHE_MAX;
  await new Promise((resolve, reject) => {
    const req = store.index('at').openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur || n >= need) return resolve();
      cur.delete();
      n += 1;
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
  await idbDone(del);
}

/** 一段语音的唯一键：站点 + 音色配置 + 台词。用短哈希避免超长 key。 */
function clipKey(site, cfg, reply) {
  const hash = (s) => {
    let h = 5381;
    const str = String(s || '');
    for (let i = 0; i < str.length; i += 1) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  };
  const base = JSON.stringify({
    site,
    voiceMode: cfg.voiceMode,
    voice: cfg.voice,
    backend: cfg.backend,
    refWav: cfg.refWav,
    refStart: cfg.refStart,
    refEnd: cfg.refEnd,
    // 合成语速不同 → 音频完全不同，必须分开缓存
    speed: cfg.speed
  });
  return hash(base) + ':' + hash(reply);
}

/* ---------------------------------------------------------------------- tts */

/**
 * 把 Gemini 的整段回复交给 /tts/reply，拿回中文译文 + wav 字节。
 * 返回的 audio 是 base64，播放端用 blob URL，避免二级请求再踩一次跨域。
 */
async function synthesize({ reply, voice, backend, refWav, refStart, refEnd, speed, endpoint }) {
  const base = trimBase(endpoint);
  const started = Date.now();
  let resp, data;

  const payload = {
    reply,
    voice: voice || 'albion',
    backend: backend || 'legacy',
    response_format: 'json'
  };

  // 合成语速（0.5–1.5）：后端 /tts/reply 的 speed，1.0 为原速。
  // 只在有效范围内传，避免旧版服务收到未知/越界参数报错。
  const sp = Number(speed);
  if (Number.isFinite(sp) && sp >= 0.5 && sp <= 1.5 && Math.abs(sp - 1) > 0.001) {
    payload.speed = sp;
  }

  // clone 模式必须带参考音频；moear 模式下如果带了 ref_wav 会覆盖清单音色
  if (refWav) {
    payload.ref_wav = refWav;
    if (refStart !== null && refStart !== undefined && refStart !== '') {
      payload.ref_start = Number(refStart);
    }
    if (refEnd !== null && refEnd !== undefined && refEnd !== '') {
      payload.ref_end = Number(refEnd);
    }
  }

  try {
    ({ resp, data } = await fetchJson(
      base + '/tts/reply',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      },
      300000
    ));
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    log('tts request failed', msg);
    return {
      ok: false,
      error: /abort/i.test(msg) ? '合成超时（5 分钟）' : '请求本地服务失败：' + msg
    };
  }

  if (!resp.ok) {
    const detail =
      (data && (data.detail || data.error || data.message)) || `HTTP ${resp.status}`;
    log('tts bad format', resp.status, detail);
    return { ok: false, error: String(detail), status: resp.status };
  }

  if (!data || !data.ok) {
    return { ok: false, error: 'TTS 返回了空结果' };
  }

  // 音频单独再取一次：/outputs/<file>.wav
  let audioB64 = null;
  if (data.audio_url) {
    try {
      const audioResp = await fetch(base + data.audio_url);
      if (audioResp.ok) {
        audioB64 = bufToBase64(await audioResp.arrayBuffer());
      } else {
        log('audio fetch failed', audioResp.status);
      }
    } catch (err) {
      log('audio fetch threw', String(err));
    }
  }

  log('tts ok', data.ja, `${Date.now() - started}ms`);

  return {
    ok: true,
    zh: data.zh || '',
    ja: data.ja || '',
    caption: data.caption_ja || '',
    seconds: data.seconds || 0,
    seed: data.seed || null,
    voice: data.voice || voice,
    audio: audioB64,
    mime: 'audio/wav'
  };
}

/* ------------------------------------------------------------ moear 目录 */

const CATALOG_TTL = 24 * 3600 * 1000;

/**
 * 912 个音色的目录有 300KB 左右，缓存一天；点「刷新列表」可以强制重取。
 */
async function fetchCatalog(endpoint, force) {
  const base = trimBase(endpoint);

  if (!force) {
    const { catalogCache } = await chrome.storage.local.get('catalogCache');
    if (
      catalogCache &&
      catalogCache.at &&
      Date.now() - catalogCache.at < CATALOG_TTL &&
      Array.isArray(catalogCache.voices) &&
      catalogCache.voices.length
    ) {
      return {
        ok: true,
        cached: true,
        at: catalogCache.at,
        voices: catalogCache.voices,
        factions: catalogCache.factions || [],
        hullTypes: catalogCache.hullTypes || []
      };
    }
  }

  try {
    const { resp, data } = await fetchJson(base + '/catalog', {}, 20000);
    if (!resp.ok) {
      return { ok: false, error: `获取音色目录失败：HTTP ${resp.status}` };
    }
    const voices = Array.isArray(data.voices) ? data.voices : [];
    const payload = {
      at: Date.now(),
      voices,
      factions: data.factions || [],
      hullTypes: data.hull_types || []
    };
    try {
      await chrome.storage.local.set({ catalogCache: payload });
    } catch (err) {
      log('catalog cache write failed', String(err));
    }
    return { ok: true, cached: false, at: payload.at, ...payload };
  } catch (err) {
    const m = String(err && err.message ? err.message : err);
    return { ok: false, error: '获取音色目录失败：' + m };
  }
}

/* ------------------------------------------------------- 参考音频上传 */

const MAX_REF_BYTES = 12 * 1024 * 1024;

/**
 * clone 模式要把参考音频交给服务端，服务端只吃本地路径。
 * 浏览器拿不到真实路径，所以走它现成的 /api/upload/ref，传完拿回服务端路径。
 */
async function uploadRef({ data, name, mime, endpoint }) {
  const base = trimBase(endpoint);
  if (!data) return { ok: false, error: '没有收到文件内容' };

  let bytes;
  try {
    const bin = atob(data);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  } catch (err) {
    return { ok: false, error: '文件解码失败' };
  }

  if (bytes.length > MAX_REF_BYTES) {
    return { ok: false, error: '参考音频太大（超过 12MB），先用一段 10–30 秒的就好' };
  }

  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime || 'application/octet-stream' }), name || 'reference.wav');

  try {
    const resp = await fetch(base + '/api/upload/ref', { method: 'POST', body: form });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { detail: text.slice(0, 300) };
    }
    if (!resp.ok) {
      return { ok: false, error: (json && json.detail) || `上传失败 HTTP ${resp.status}` };
    }
    return {
      ok: true,
      path: json.path,
      url: json.url,
      name: json.name,
      size: json.size
    };
  } catch (err) {
    const m = String(err && err.message ? err.message : err);
    return { ok: false, error: '上传失败：' + m };
  }
}

/* ---------------------------------------------------------------- offscreen */

let creatingOffscreen = null;

/**
 * 确保 offscreen 播放器存在。页面里的 audio 会被 Gemini 的 CSP / 自动播放策略拦掉，
 * 所以播放统一交给扩展自己的 offscreen 文档。
 */
async function ensureOffscreen() {
  if (!chrome.offscreen) {
    throw new Error('当前 Chrome 不支持 offscreen');
  }
  if (chrome.offscreen.hasDocument) {
    const exists = await chrome.offscreen.hasDocument();
    if (exists) return;
  }
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['AUDIO_PLAYBACK'],
    justification: '播放本地 Irodori-TTS 合成的语音'
  });

  try {
    await creatingOffscreen;
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    // 并发创建时 Chrome 会报「已存在」，当作成功
    if (!/single offscreen|already/i.test(msg)) throw err;
  } finally {
    creatingOffscreen = null;
  }
}

/* ----------------------------------------------------------------- messaging */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'settings:get') {
        sendResponse({ ok: true, settings: await getSettings() });
        return;
      }
      if (msg.type === 'chat:send' || msg.type === 'chat:regenerate' || msg.type === 'chat:edit') {
        const settings = await getSettings();
        const rid = msg.requestId || String(Date.now());
        const onDelta = (full) => {
          try {
            // 侧边栏可能已关闭，sendMessage 会 reject，必须接住避免未捕获异常
            const p = chrome.runtime.sendMessage({ type: 'chat:delta', requestId: rid, text: full });
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {}
        };
        const history = Array.isArray(settings.chatHistory) ? settings.chatHistory : [];
        // 三种模式统一截断历史：
        //  send       → 保留全部历史，追加新 user 消息
        //  regenerate → 截到该 assistant 之前（含它对应的 user），不追加 user，只重算 assistant
        //  edit       → 截到该 user 之前，用编辑后的文本追加新 user
        let baseHistory = history;
        let appendUser = true;
        let text = msg.text;
        if (msg.type === 'chat:regenerate') {
          const idx = Number(msg.index);
          baseHistory = history.slice(0, idx);
          appendUser = false;
          const prevUser = [...baseHistory].reverse().find((m) => m.role === 'user');
          text = prevUser ? prevUser.text : '';
        } else if (msg.type === 'chat:edit') {
          const idx = Number(msg.index);
          baseHistory = history.slice(0, idx);
          appendUser = true;
        }
        const result = await chatSend({ text, baseHistory, appendUser, settings, onDelta });
        sendResponse({ ...result, requestId: rid });
        return;
      }
      if (msg.type === 'chat:test') {
        const settings = await getSettings();
        const system = IrodoriChat.buildChatSystem(settings);
        const res = await IrodoriChat.callLLM({
          llm: IrodoriChat.resolveLlm(settings),
          messages: [{ role: 'system', content: system }, { role: 'user', content: '请只回复：测试通过' }]
        }).then(
          (r) => ({ ok: true, text: String((r && r.content) || '').slice(0, 120) }),
          (err) => ({ ok: false, error: String(err && err.message ? err.message : err) })
        );
        sendResponse(res);
        return;
      }
      if (msg.type === 'chat:clear') {
        await setSettings({ chatHistory: [] });
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === 'chat:replay') {
        // 重播某条历史 assistant 语音：按它存的台词/语速重新合成并打断播放
        const settings = await getSettings();
        const parsed = msg.parsed || {};
        if (!parsed.ja) { sendResponse({ ok: false, error: '这条没有日语台词' }); return; }
        const cfg = resolveVoiceConfig(settings, 'chat');
        const useCfg = { ...cfg, speed: parsed.speed || settings.synthSpeed };
        const key = clipKey('chat', useCfg, msg.text || '');
        let cached = await cacheGet(key);
        if (!cached) {
          const res = await synthesize({
            reply: IrodoriProtocol.buildReply(parsed),
            voice: useCfg.voice, backend: useCfg.backend,
            refWav: useCfg.refWav, refStart: useCfg.refStart, refEnd: useCfg.refEnd,
            speed: useCfg.speed, endpoint: settings.endpoint
          });
          if (res && res.ok) { await cachePut(key, res); cached = res; }
          else { sendResponse({ ok: false, error: res?.error || '合成失败' }); return; }
        }
        await ensureOffscreen();
        const p = await chrome.runtime.sendMessage({
          type: 'offscreen-play', audio: cached.audio, mime: cached.mime || 'audio/wav',
          rate: 1, volume: typeof settings.volume === 'number' ? settings.volume : 1, interrupt: true
        });
        sendResponse({ ok: true, play: p });
        return;
      }
      if (msg.type === 'settings:set') {
        sendResponse({ ok: true, settings: await setSettings(msg.patch || {}) });
        return;
      }
      if (msg.type === 'health') {
        const settings = await getSettings();
        sendResponse(await health(msg.endpoint || settings.endpoint));
        return;
      }
      if (msg.type === 'tts') {
        const settings = await getSettings();
        const site = msg.site || 'gemini';
        const cfg = resolveVoiceConfig(settings, site);
        // 页面端不指定音色，统一按当前模式走；显式传了才覆盖（测试脚本用）
        const useCfg = {
          ...cfg,
          voice: msg.voice || cfg.voice,
          backend: msg.backend || cfg.backend,
          refWav: msg.refWav !== undefined ? msg.refWav : cfg.refWav,
          refStart: msg.refStart !== undefined ? msg.refStart : cfg.refStart,
          refEnd: msg.refEnd !== undefined ? msg.refEnd : cfg.refEnd,
          // 合成语速：全局设置；msg.speed 可覆盖（测试/手动指定）
          speed: msg.speed !== undefined ? msg.speed : settings.synthSpeed
        };
        const key = clipKey(site, useCfg, msg.reply);

        // 命中缓存：直接把音频还回去，不再请求本地 TTS
        const cached = await cacheGet(key);
        if (cached) {
          log('tts cache hit', key);
          sendResponse({
            ok: true,
            audio: cached.audio,
            mime: cached.mime,
            seconds: cached.seconds,
            voice: cached.voice,
            label: cached.label,
            cached: true
          });
          return;
        }

        const result = await synthesize({
          reply: msg.reply,
          voice: useCfg.voice,
          backend: useCfg.backend,
          refWav: useCfg.refWav,
          refStart: useCfg.refStart,
          refEnd: useCfg.refEnd,
          speed: useCfg.speed,
          endpoint: settings.endpoint
        });
        if (result && result.ok) {
          result.label = voiceLabel(settings, site);
          if (result.audio) await cachePut(key, result);
        }
        sendResponse(result);
        return;
      }
      if (msg.type === 'cache:clear') {
        try {
          const db = await openAudioDb();
          const tx = db.transaction(AUDIO_STORE, 'readwrite');
          tx.objectStore(AUDIO_STORE).clear();
          await idbDone(tx);
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
        }
        return;
      }
      if (msg.type === 'cache:count') {
        try {
          const db = await openAudioDb();
          const tx = db.transaction(AUDIO_STORE, 'readonly');
          const req = tx.objectStore(AUDIO_STORE).count();
          const count = await new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          sendResponse({ ok: true, count });
        } catch (err) {
          sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
        }
        return;
      }
      if (msg.type === 'catalog') {
        const settings = await getSettings();
        sendResponse(await fetchCatalog(settings.endpoint, !!msg.force));
        return;
      }
      if (msg.type === 'voice:use') {
        // 记录最近使用：去重置顶，保留 RecentVoices.MAX 个
        const settings = await getSettings();
        const id = String(msg.id || '');
        if (!id) {
          sendResponse({ ok: false, error: '缺少音色 id' });
          return;
        }
        const prev = Array.isArray(settings.recentVoices) ? settings.recentVoices : [];
        const next = [id, ...prev.filter((x) => x !== id)].slice(0, 12);
        const s = await setSettings({ recentVoices: next });
        sendResponse({ ok: true, recentVoices: s.recentVoices });
        return;
      }
      if (msg.type === 'voice:fav') {
        // 收藏切换：返回切换后的列表
        const settings = await getSettings();
        const id = String(msg.id || '');
        if (!id) {
          sendResponse({ ok: false, error: '缺少音色 id' });
          return;
        }
        const prev = Array.isArray(settings.favVoices) ? settings.favVoices : [];
        const has = prev.includes(id);
        const next = has ? prev.filter((x) => x !== id) : [id, ...prev];
        const s = await setSettings({ favVoices: next });
        sendResponse({ ok: true, faved: !has, favVoices: s.favVoices });
        return;
      }
      if (msg.type === 'upload-ref') {
        const settings = await getSettings();
        sendResponse(
          await uploadRef({
            data: msg.data,
            name: msg.name,
            mime: msg.mime,
            endpoint: settings.endpoint
          })
        );
        return;
      }
      if (msg.type === 'play') {
        try {
          await ensureOffscreen();
          const result = await chrome.runtime.sendMessage({
            type: 'offscreen-play',
            audio: msg.audio,
            mime: msg.mime,
            rate: msg.rate,
            volume: msg.volume,
            // 手动「重播」要打断当前语音；自动播放走排队，不打断
            interrupt: !!msg.interrupt
          });
          sendResponse(result || { ok: false, error: '播放器没有返回结果' });
        } catch (err) {
          sendResponse({
            ok: false,
            error: String(err && err.message ? err.message : err)
          });
        }
        return;
      }
      if (msg.type === 'stop') {
        try {
          await chrome.runtime.sendMessage({ type: 'offscreen-stop' });
        } catch {
          /* 播放器还没创建过，忽略 */
        }
        sendResponse({ ok: true });
        return;
      }
      if (msg.type === 'open-side-window') {
        const width = Math.max(360, Math.min(520, msg.width || 460));
        let win = null;
        try {
          win = await chrome.windows.getLastFocused();
        } catch {
          win = null;
        }
        const screenW = (win && win.width) || 1440;
        const screenH = (win && win.height) || 900;
        const left = Math.max(0, ((win && win.left) || 0) + screenW - width);
        const created = await chrome.windows.create({
          url: 'https://gemini.google.com/app',
          type: 'popup',
          width,
          height: Math.max(600, screenH),
          left,
          top: (win && win.top) || 0,
          focused: true
        });
        sendResponse({ ok: true, windowId: created.id, width });
        return;
      }
      if (msg.type === 'open-voices') {
        try {
          // 已经开过就聚焦，不重复开一堆窗口
          const existing = await chrome.windows.getAll({ populate: true });
          const found = existing.find(
            (w) => w.tabs && w.tabs.some((t) => (t.url || '').includes('voices.html'))
          );
          if (found) {
            // 复用旧窗口时也要把站点刷新成当前请求的值，否则在 A 站点打开、
            // 到 B 站点再打开会沿用 A 的站点，音色又存错槽位。
            const reusedSite = ['gemini', 'deepseek', 'google', 'chat'].includes(msg.site) ? msg.site : 'gemini';
            const voicesTab = found.tabs.find((t) => (t.url || '').includes('voices.html'));
            if (voicesTab && voicesTab.id != null) {
              const sep = (voicesTab.url || '').includes('?') ? '&' : '?';
              const target = voicesTab.url.split('?')[0] + sep + 'site=' + encodeURIComponent(reusedSite);
              if (voicesTab.url !== target) {
                try { await chrome.tabs.update(voicesTab.id, { url: target }); } catch {}
              }
            }
            await chrome.windows.update(found.id, { focused: true });
            sendResponse({ ok: true, windowId: found.id, reused: true });
            return;
          }
          // 悬浮窗是独立 window，自己查 active tab 只会拿到 voices.html，
          // 识别不出站点。把 popup 传来的站点写进 URL，voices.js 优先读它。
          const site = ['gemini', 'deepseek', 'google', 'chat'].includes(msg.site) ? msg.site : 'gemini';
          const created = await chrome.windows.create({
            url: chrome.runtime.getURL('voices.html') + '?site=' + encodeURIComponent(site),
            type: 'popup',
            width: 980,
            height: 760,
            focused: true
          });
          sendResponse({ ok: true, windowId: created.id });
        } catch (err) {
          sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
        }
        return;
      }
      if (msg.type === 'open-legacy-console') {
        try {
          const existing = await chrome.windows.getAll({ populate: true });
          const found = existing.find(
            (w) => w.tabs && w.tabs.some((t) => (t.url || '').includes('popup.html'))
          );
          if (found) {
            await chrome.windows.update(found.id, { focused: true });
            sendResponse({ ok: true, reused: true });
            return;
          }
          const created = await chrome.windows.create({
            url: chrome.runtime.getURL('popup.html'),
            type: 'popup',
            width: 380,
            height: 680,
            focused: true
          });
          sendResponse({ ok: true, windowId: created.id });
        } catch (err) {
          sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
        }
        return;
      }
      if (msg.type === 'log') {
        log('[page]', msg.text || '');
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, error: 'unknown message: ' + msg.type });
    } catch (err) {
      sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  })();
  return true; // 异步响应
});
