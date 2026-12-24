/**
 * 共享协议模块：四段式（情绪描述 / 台词 / 翻译 / 语速）的解析与组装。
 * 同时被 content.js（网页劫持模式）、background.js + sidepanel.js（直接对话模式）使用。
 * 挂到 globalThis.IrodoriProtocol，兼容 content script / service worker / 扩展页面三种环境。
 */
(function (root) {
  const DEFAULT_CAPTION = '落ち着いた声で、淡々と、話す。';

  function stripMd(text) {
    return String(text || '')
      .replace(/\r/g, '')
      .replace(/\*\*/g, '')
      .replace(/^[ \t]*[-*•][ \t]+/gm, '')
      .trim();
  }

  function grabTag(text, tags) {
    for (const tag of tags) {
      const closed = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>', 'i');
      const m1 = text.match(closed);
      if (m1 && m1[1] && m1[1].trim()) return stripMd(m1[1]);
      const open = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)(?=<[a-z_]+\\b|$)', 'i');
      const m2 = text.match(open);
      if (m2 && m2[1] && m2[1].trim()) return stripMd(m2[1]);
    }
    return '';
  }

  const LABEL_RE =
    /(情绪描述|情緒描述|情緒|情绪|台词|台詞|日语台词|日語台詞|翻译|翻譯|中文翻译|中文翻譯|中文|语速|語速|speed)[：:]\s*/gi;
  const NEXT_LABEL_RE =
    /(?:情绪描述|情緒描述|情緒|情绪|台词|台詞|日语台词|日語台詞|翻译|翻譯|中文翻译|中文翻譯|中文|语速|語速|speed)[：:]/i;

  const numOfSpeed = (s) => {
    const n = Number(String(s || '').replace(/[^\d.]/g, ''));
    return Number.isFinite(n) && n >= 0.5 && n <= 1.5 ? n : null;
  };

  function parseLabeledLines(text) {
    const out = { caption: '', ja: '', zh: '', speed: null };
    const clean = String(text || '')
      .replace(/\r/g, '')
      .replace(/\*\*(?=情绪|情緒|台词|台詞|翻译|翻譯|中文)/g, '')
      .replace(/(?<=情绪描述|情緒描述|情绪|情緒|台词|台詞|翻译|翻譯|中文)\*\*[：:]/g, '：');

    const hits = [];
    let m;
    LABEL_RE.lastIndex = 0;
    while ((m = LABEL_RE.exec(clean)) !== null) {
      const rest = clean.slice(m.index + m[0].length);
      const next = rest.search(NEXT_LABEL_RE);
      let value = next >= 0 ? rest.slice(0, next) : rest;
      const nl = value.search(/\n/);
      if (nl >= 0) value = value.slice(0, nl);
      value = stripMd(value.trim());
      if (value) hits.push({ label: m[1], value });
    }

    for (const hit of hits) {
      if (/情绪|情緒/.test(hit.label)) out.caption = hit.value;
      else if (/台词|台詞/.test(hit.label)) out.ja = hit.value;
      else if (/语速|語速|speed/i.test(hit.label)) out.speed = numOfSpeed(hit.value);
      else out.zh = hit.value;
    }
    return out;
  }

  function parseProtocol(raw) {
    const text = String(raw || '').replace(/\u200b/g, '');
    let caption = grabTag(text, ['caption_ja', 'caption_jp', 'caption', 'emotion_ja']);
    let ja = grabTag(text, ['text_ja', 'text_jp', 'japanese', 'ja']);
    let zh = grabTag(text, ['text_zh', 'text_cn', 'translation', 'zh', 'cn']);
    let speed = null;
    const speedRaw = grabTag(text, ['speed', '语速', '語速']);
    if (speedRaw) speed = numOfSpeed(speedRaw);

    const labeled = parseLabeledLines(text);
    caption = caption || labeled.caption;
    ja = ja || labeled.ja;
    zh = zh || labeled.zh;
    speed = speed || labeled.speed;
    if (!ja && !zh) zh = text.slice(0, 2000);
    return { caption, ja, zh, speed };
  }

  function protocolComplete(raw) {
    const text = String(raw || '').replace(/\u200b/g, '');
    if (/<text_ja\b/i.test(text) || /<text_zh\b/i.test(text)) {
      return /<\/text_ja\s*>/i.test(text) && /<\/text_zh\s*>/i.test(text);
    }
    const done = /(台词|台詞|日语台词|日語台詞)[：:]/.test(text) && /(翻译|翻譯|中文)[：:]/.test(text);
    if (!done) return false;
    return !/(语速|語速|speed)[：:]/i.test(text) || /(语速|語速|speed)[：:]\s*[\d.]+/i.test(text);
  }

  function buildReply(parsed) {
    const cap = parsed.caption || DEFAULT_CAPTION;
    return (
      '<caption_ja>' + cap + '</caption_ja>' +
      '<text_ja>' + (parsed.ja || '') + '</text_ja>' +
      '<text_zh>' + (parsed.zh || parsed.ja || '') + '</text_zh>'
    );
  }

  /** 提示词里的示例台词/译文，防止流式中间态把示例当回复念出来 */
  function hintExamples(hint) {
    const out = [];
    const re = /(?:台词|台詞)[：:]\s*([^\n]+)/g;
    let m;
    while ((m = re.exec(String(hint || ''))) !== null) {
      const ja = m[1].trim();
      if (ja && ja.length > 2 && !/下面三行|格式示例/.test(ja)) out.push(ja);
    }
    const zre = /(?:翻译|翻譯)[：:]\s*([^\n]+)/g;
    while ((m = zre.exec(String(hint || ''))) !== null) {
      const zh = m[1].trim();
      if (zh && zh.length > 2 && !/下面三行|格式示例/.test(zh)) out.push(zh);
    }
    return out;
  }

  function isHintEcho(parsed, hint) {
    if (!parsed || !parsed.ja) return false;
    const ex = hintExamples(hint);
    if (!ex.length) return false;
    const ja = String(parsed.ja || '').trim();
    const zh = String(parsed.zh || '').trim();
    return ex.some(
      (x) =>
        x.length >= 4 &&
        (ja === x || zh === x ||
          (ja.length < x.length + 6 && ja.includes(x)) ||
          (zh.length < x.length + 6 && zh.includes(x)))
    );
  }

  root.IrodoriProtocol = {
    DEFAULT_CAPTION,
    stripMd,
    grabTag,
    parseLabeledLines,
    parseProtocol,
    protocolComplete,
    buildReply,
    hintExamples,
    isHintEcho
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
