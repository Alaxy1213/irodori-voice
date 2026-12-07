/**
 * Gemini / DeepSeek 页面内容脚本。
 *
 * 三件事：
 *  1. 发送前把格式约束追加到输入框（发送后把气泡里那段提示词藏起来）；
 *  2. 监听模型回复，解析 <caption_ja>/<text_ja>/<text_zh> 三段（也认行标写法）；
 *  3. 只显示中文，日语台词交给后台调 Irodori-TTS，合成完直接播。
 *
 * 两个站点的编辑器差别很大：
 *  - Gemini 是 Quill（contenteditable），插入要靠 paste / execCommand；
 *  - DeepSeek 是原生 textarea 的 React 受控组件，必须用 native setter + input 事件，
 *    而且发送按钮是 div[role=button]，不是 <button>。
 */
(() => {
  'use strict';
  if (window.__irodoriVoiceLoaded) return;
  window.__irodoriVoiceLoaded = true;

  const HOST = location.hostname;
  const IS_DS = /(^|\.)deepseek\.com$/.test(HOST);
  // Google 搜索的 AI 模式：google.com/search ... udm=48/50，必须是 AI 模式（udm 参数）
  // 才启用插件——普通搜索结果页不碰。
  const IS_GOOGLE =
    /(^|\.)google\.com$/.test(HOST) &&
    /\/search/.test(location.pathname) &&
    /[?&]udm=(48|50)(&|$)/.test(location.search);
  const SITE_NAME = IS_DS ? 'deepseek' : IS_GOOGLE ? 'google' : 'gemini';
  // textarea 类站点（DeepSeek / Google AI）：输入、发送、隐藏提示词等逻辑共用
  const IS_TA = IS_DS || IS_GOOGLE;

  const HINT_MARK = '⟦VOICE⟧';
  const DEFAULT_CAPTION = '落ち着いた声で、淡々と、話す。';
  const LOG_PREFIX = '[Irodori]';

  let S = {
    enabled: true,
    voice: 'albion',
    formatEnabled: true,
    hintText: '',
    hintTextDs: '',
    zhOnly: true,
    autoPlay: true,
    playbackRate: 1,
    synthSpeed: 1,
    volume: 1
  };

  let sending = false;
  let bypassOnce = false; // 发送失败时放行一次 Enter，避免卡在拦截里
  let contextGone = false; // 扩展被重载后，旧脚本失去连接
  let lastHref = location.href;
  let tickTimer = null;
  let lastSendAt = 0; // 用户最后一次发消息的时间，只有这之后的回复才朗读
  let sentSnapshot = null; // 发送瞬间已有的回复节点/文本，用来识别"这次的新回复"
  // 自动朗读闸门：默认关。页面刚打开/刷新时绝不自作主张念历史；
  // 只有用户主动操作（Enter 发送、点发送、重新生成、切版本）才打开一次。
  // 重播按钮直接调 speakParsed，不走这个闸门，所以任何时候都能手动播。
  let allowAutoSpeak = false;

  const debugEvents = [];
  const stableState = new WeakMap(); // model-response -> {text, at}
  const freshNodes = new WeakSet(); // 页面加载后才插入的 model-response
  const spokenState = new WeakMap(); // 回复节点 -> 已经朗读过的文本（按文本去重，兼容节点复用）

  /**
   * 记下"用户刚发了一条消息"：除了时间点，还把此刻已有的回复节点和文本拍个快照。
   *
   * 为什么不能只靠 freshNodes（MutationObserver 的 addedNodes）：
   * DeepSeek 关掉「智能搜索」后回复没有思维链，结构简单，React 往往复用已有的
   * .ds-message 节点、只把文本换掉，根本不会产生 addedNodes。结果就是模型明明
   * 按三行格式回了，插件却因为 freshNodes.has(el) === false 一行都不念。
   * 用快照对比就能同时覆盖「新节点」和「复用节点但内容变了」两种情况。
   */
  /**
   * 这条回复是不是"发送/重新生成之后才出现的新内容"？
   * tick 里用它防止闸门被上一条旧回复消耗掉——典型场景：上一段语音还在播，
   * 用户接着发下一条；noteSend 开了闸并清了台词去重，旧回复此刻仍稳定地挂在那，
   * 不验证新鲜度就会被再念一次、闸门关掉，真正的新回复反而不生成不播放。
   */
  function isFreshReply(el, raw) {
    if (!sentSnapshot) return true; // 没快照（首次加载等）不挡
    if (!sentSnapshot.nodes.has(el)) return true; // 新节点
    const before = sentSnapshot.texts.get(el);
    return before !== raw; // 复用节点但文本变了
  }

  function noteSend() {
    lastSendAt = Date.now();
    allowAutoSpeak = true; // 用户主动操作了，允许接下来这条新回复自动念
    // 用户每次主动操作（发送/重新生成/切版本）都是"想听这条"，清空台词去重，
    // 这样即使模型和上一条生成了相同的台词也会念。
    spokenJa = '';
    // 兜底：3 分钟内没等到新回复就自动关闸，避免发送失败后闸门一直开着误念别的。
    // 以前是 60 秒——开「深度思考」+ 联网搜索时经常超过一分钟，回复还没稳定闸门
    // 就被这个计时器关了，表现也是"只出卡片不念"。放宽到 180 秒。
    clearTimeout(noteSend._timer);
    noteSend._timer = setTimeout(() => {
      allowAutoSpeak = false;
    }, 180000);
    try {
      const nodes = allResponses();
      sentSnapshot = {
        nodes: new Set(nodes),
        texts: new Map(nodes.map((el) => [el, extractText(el)]))
      };
    } catch {
      sentSnapshot = null;
    }
  }

  /* ------------------------------------------------------------- utilities */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function log(...args) {
    const line =
      new Date().toISOString().slice(11, 23) +
      ' ' +
      args
        .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
        .join(' ')
        .slice(0, 300);
    debugEvents.push(line);
    if (debugEvents.length > 120) debugEvents.shift();
    console.log(LOG_PREFIX, ...args);
  }

  /**
   * DeepSeek 的 markdown 渲染器可能把 <caption_ja> 这类未知标签吃掉，
   * 所以它默认用行标版提示词；Gemini 继续用标签版。
   */
  function currentHint() {
    // textarea 类站点的 markdown 渲染器可能吃掉 <caption_ja> 这类未知标签，统一用行标版
    if (IS_TA) return String(S.hintTextDs || S.hintText || '').trim();
    return String(S.hintText || '').trim();
  }

  /**
   * 提示词里的示例台词（"台词：おかえりなさい、指揮官 / 翻译：欢迎回来，指挥官"）。
   * Google AI 流式过程中会短暂把示例显示成回复，曾被当成台词合成（用户实测：
   * 时不时就播"欢迎回来，指挥官"）。解析结果只要命中示例就坚决不念。
   */
  function hintExamples() {
    const hint = currentHint();
    const out = [];
    const re = /(?:台词|台詞)[：:]\s*([^\n]+)/g;
    let m;
    while ((m = re.exec(hint)) !== null) {
      const ja = m[1].trim();
      if (ja && ja.length > 2 && !/下面三行|格式示例/.test(ja)) out.push(ja);
    }
    const zre = /(?:翻译|翻譯)[：:]\s*([^\n]+)/g;
    while ((m = zre.exec(hint)) !== null) {
      const zh = m[1].trim();
      if (zh && zh.length > 2 && !/下面三行|格式示例/.test(zh)) out.push(zh);
    }
    return out;
  }

  function isHintEcho(parsed) {
    if (!parsed || !parsed.ja) return false;
    const ex = hintExamples();
    if (!ex.length) return false;
    const ja = String(parsed.ja || '').trim();
    const zh = String(parsed.zh || '').trim();
    return ex.some(
      (x) =>
        x.length >= 4 &&
        (ja === x || zh === x || (ja.length < x.length + 6 && ja.includes(x)) || (zh.length < x.length + 6 && zh.includes(x)))
    );
  }

  /**
   * 扩展被重载/更新/卸载之后，页面里这份旧脚本就和扩展断开连接了。
   * 两种表现都要认：reload 抛 "Extension context invalidated"，
   * uninstall 则整个 chrome.runtime 变 undefined，抛 "reading 'sendMessage'"。
   */
  function runtimeAlive() {
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function looksLikeContextGone(text) {
    return (
      /context invalidated/i.test(text) ||
      /reading '(sendMessage|runtime)'/i.test(text) ||
      /chrome\.runtime/i.test(text)
    );
  }

  function sendMsg(msg) {
    if (!runtimeAlive()) {
      markContextGone();
      return Promise.resolve({ ok: false, code: 'CONTEXT_GONE', error: '扩展上下文已失效' });
    }

    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            const text = chrome.runtime.lastError.message || '';
            if (looksLikeContextGone(text)) markContextGone();
            resolve({ ok: false, code: contextGone ? 'CONTEXT_GONE' : 'RUNTIME', error: text });
          } else {
            resolve(res || { ok: false, error: '后台没有响应' });
          }
        });
      } catch (err) {
        const text = String(err && err.message ? err.message : err);
        if (looksLikeContextGone(text)) markContextGone();
        resolve({ ok: false, code: contextGone ? 'CONTEXT_GONE' : 'EXCEPTION', error: text });
      }
    });
  }

  /**
   * 扩展被重载（chrome://extensions 点了刷新、或者版本更新）之后，页面里这份旧脚本
   * 就和扩展断开连接了，任何 chrome.* 调用都会抛 Extension context invalidated。
   * 这时候要做两件事：停掉 Enter 拦截（别把用户消息卡住），并提示刷新。
   */
  function markContextGone() {
    if (contextGone) return;
    contextGone = true;
    log('扩展上下文已失效，需要刷新页面');
    toast('扩展刚更新过，页面里的旧脚本已失效。按 F5 刷新后即可恢复朗读。', 'warn', 8000);
    // 已经渲染出来的卡片也补一个刷新入口
    document.querySelectorAll('.irodori-card').forEach((card) => addReloadChip(card));
  }

  function pick(selectors, root = document) {
    for (const sel of selectors) {
      let el = null;
      try {
        el = root.querySelector(sel);
      } catch {
        el = null;
      }
      if (el) return el;
    }
    return null;
  }

  /* --------------------------------------------------------------- toast UI */

  function toast(text, kind = 'info', ms = 3600) {
    let host = document.getElementById('irodori-toast-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'irodori-toast-host';
      document.documentElement.appendChild(host);
    }
    const item = document.createElement('div');
    item.className = 'irodori-toast irodori-toast-' + kind;
    item.textContent = text;
    host.appendChild(item);
    setTimeout(() => {
      item.classList.add('irodori-toast-out');
      setTimeout(() => item.remove(), 320);
    }, ms);
  }

  /* ----------------------------------------------------------------- editor */

  function editor() {
    if (IS_GOOGLE) {
      // Google AI 模式：textarea.ITIRGe（placeholder "尽情提问"）
      const list = [
        ...document.querySelectorAll(
          'textarea.ITIRGe, textarea[placeholder="尽情提问"], textarea[placeholder*="提问"]'
        )
      ].filter((el) => el.offsetParent !== null && !el.disabled && !el.readOnly);
      return list[0] || null;
    }
    if (IS_DS) {
      // DeepSeek 是原生 textarea：优先 id，再按 placeholder 兜底
      const list = [
        ...document.querySelectorAll(
          'textarea#chat-input, textarea[placeholder*="DeepSeek"], textarea[name="search"], textarea'
        )
      ].filter((el) => el.offsetParent !== null && !el.disabled && !el.readOnly);
      return list[0] || null;
    }

    const all = [...document.querySelectorAll('div[contenteditable="true"]')].filter(
      (el) => el.offsetParent !== null
    );
    return (
      all.find((el) => el.classList.contains('ql-editor')) ||
      all.find((el) => el.getAttribute('role') === 'textbox') ||
      all[0] ||
      null
    );
  }

  function editorText(ed) {
    if (!ed) return '';
    if (ed.tagName === 'TEXTAREA' || ed.tagName === 'INPUT') {
      return String(ed.value || '').replace(/\u200b/g, '').trim();
    }
    return (ed.innerText || ed.textContent || '').replace(/\u200b/g, '').trim();
  }

  /** 按钮是否真的可点：DeepSeek 用 opacity / pointer-events 表示禁用，不看 disabled 属性 */
  function buttonUsable(btn) {
    if (!btn) return false;
    if (btn.disabled === true) return false;
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    const st = getComputedStyle(btn);
    if (st.pointerEvents === 'none') return false;
    if (parseFloat(st.opacity || '1') < 0.5) return false;
    return true;
  }

  /** DeepSeek 的发送按钮是输入区旁边那个 ds-button--primary（div[role=button]） */
  function dsSendButton() {
    const ed = editor();
    const scopes = [];
    if (ed) {
      let p = ed.parentElement;
      for (let i = 0; i < 6 && p; i += 1) {
        scopes.push(p);
        p = p.parentElement;
      }
    }
    scopes.push(document);

    for (const scope of scopes) {
      const list = [
        ...scope.querySelectorAll('.ds-button--primary'),
        ...scope.querySelectorAll('div[role="button"].ds-button'),
        ...scope.querySelectorAll('div[role="button"][class*="ds-button--circle"]')
      ].filter((b) => b.offsetParent !== null);
      if (list.length) {
        // 输入区通常只有一个；多个时取最靠下的（离输入框最近）
        return list[list.length - 1];
      }
    }
    return null;
  }

  function findSendButton() {
    if (IS_GOOGLE) return null; // Google AI 模式没有发送按钮，靠 Enter 提交
    if (IS_DS) return dsSendButton();

    const selectors = [
      'button[aria-label*="Send"]',
      'button[aria-label*="发送"]',
      'button[aria-label*="傳送"]',
      'button.send-button',
      'button[data-test-id="send-button"]'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null) return btn;
    }
    const icon = document.querySelector(
      'mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="send"], mat-icon[svgicon="send"]'
    );
    if (icon) {
      const btn = icon.closest('button');
      if (btn) return btn;
    }
    return null;
  }

  function caretToEnd(ed) {
    ed.focus();
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(ed);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function insertPlainText(ed, text) {
    const before = editorText(ed).length;

    // 1) execCommand：Quill 系编辑器最认这个
    try {
      if (document.execCommand('insertText', false, text)) {
        if (editorText(ed).length > before) return true;
      }
    } catch {
      /* 继续下一个 */
    }

    // 2) 模拟粘贴：Lexical / Slate / ProseMirror 都能吃
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      ed.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true
        })
      );
      if (editorText(ed).length > before) return true;
    } catch {
      /* 继续下一个 */
    }

    // 3) insertHTML：最后兜底
    try {
      const html = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>');
      if (document.execCommand('insertHTML', false, html)) {
        if (editorText(ed).length > before) return true;
      }
    } catch {
      /* 放弃 */
    }

    return false;
  }

  /**
   * 给 textarea 赋值。DeepSeek 是 React 受控组件，直接改 value 不会触发它的 onChange，
   * 必须用原型上的 setter 绕过 React 的 value tracker，再补一个 input 事件。
   */
  function setTextareaValue(ed, text) {
    try {
      ed.focus();
      const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ed), 'value');
      if (ed._valueTracker) {
        try {
          ed._valueTracker.setValue('');
        } catch {
          /* ignore */
        }
      }
      if (desc && desc.set) desc.set.call(ed, text);
      else ed.value = text;

      ed.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })
      );
      ed.dispatchEvent(new Event('change', { bubbles: true }));
      return ed.value === text;
    } catch {
      return false;
    }
  }

  /**
   * DeepSeek 的输入框是自动撑高的：我们塞进去几百字的提示词，它会被拉到很高；
   * 发送后内容清空，但它自己的 resize 逻辑不一定把内联 height 收回原位，
   * 结果就是输入区被压扁、下面的「深度思考 / 智能搜索」叠到 placeholder 上。
   * 这里在发送完成后主动把高度样式清掉，并补一个 input 让它重算。
   */
  function resetTextareaLayout(ed) {
    if (!ed || ed.tagName !== 'TEXTAREA') return;
    try {
      ed.style.height = '';
      ed.style.minHeight = '';
      ed.style.overflowY = '';
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    } catch {
      /* ignore */
    }
  }

  /**
   * 用「全选 + 粘贴」整体替换编辑器内容。
   * 为什么不用光标插入：Quill 的 selection 是异步同步的，caretToEnd 之后立刻插入，
   * 经常会插到中间、甚至把原文复制一份。整体替换不依赖光标位置，稳得多。
   */
  function replaceEditorContent(ed, text) {
    if (ed.tagName === 'TEXTAREA' || ed.tagName === 'INPUT') {
      return setTextareaValue(ed, text);
    }
    try {
      ed.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(ed);
      sel.removeAllRanges();
      sel.addRange(range);
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      ed.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 把格式提示词追加到用户输入后面。带内容校验：只要结果是「原文 + 提示词」就收工，
   * 不对就换下一种办法重来。
   */
  async function appendHint(ed, hint) {
    const before = editorText(ed);
    const target = before + '\n' + hint;
    const limit = before.length + hint.length + 80;

    const good = (text) =>
      !!text && text.includes(HINT_MARK) && text.length <= limit && text.length >= before.length;

    // DeepSeek：textarea 直接赋值就完事，没有 Quill 那套异步 selection 问题
    if (ed.tagName === 'TEXTAREA' || ed.tagName === 'INPUT') {
      setTextareaValue(ed, target);
      await sleep(180);
      return good(editorText(ed));
    }

    // 方案 A：全选 + 粘贴整段
    replaceEditorContent(ed, target);
    await sleep(150);
    if (good(editorText(ed))) return true;

    // 方案 B：光标移到末尾再插（多等一会儿让 Quill 同步选区）
    caretToEnd(ed);
    await sleep(160);
    insertPlainText(ed, '\n' + hint);
    await sleep(150);
    if (good(editorText(ed))) return true;

    // 方案 C：全选后直接 execCommand 覆盖
    try {
      ed.focus();
      document.execCommand('selectAll');
      await sleep(60);
      document.execCommand('insertText', false, target);
      await sleep(150);
      if (good(editorText(ed))) return true;
    } catch {
      /* 放弃 */
    }

    return good(editorText(ed));
  }

  function synthEnter(ed) {
    noteSend(); // 合成 Enter 也是一次发送，同样要拍基线
    ed.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
        composed: true
      })
    );
  }

  /**
   * 点发送。这里最关键的教训是：点完不能马上判断失败。
   * Gemini 发送要走网络，编辑器可能要 2 秒以上才清空；之前 800ms 就重复点击，
   * 等于每次都在打断上一次发送，所以永远发不出去。
   */
  async function clickSendWhenReady() {
    if (IS_GOOGLE) return false; // 没发送按钮，直接让调用方走 synthEnter（Enter 提交）
    const beforeUsers = document.querySelectorAll('user-query').length;

    // 等按钮可用 + 内容长度稳定（Quill 的 model 同步完）
    let btn = null;
    let lastLen = -1;
    let stableSince = Date.now();
    const ready = Date.now() + 3000;

    while (Date.now() < ready) {
      const ed = editor();
      const len = ed ? editorText(ed).length : 0;
      if (len !== lastLen) {
        lastLen = len;
        stableSince = Date.now();
      }
      const b = findSendButton();
      if (buttonUsable(b) && Date.now() - stableSince > 200) {
        btn = b;
        break;
      }
      await sleep(100);
    }

    if (!btn) {
      log('send: 找不到可点的发送按钮');
      return false;
    }

    // 快照必须在真正点击前拍：这一刻回复还没进来，才能当"发送前基线"。
    noteSend();
    btn.click();
    log('send: 已点击', btn.getAttribute('aria-label') || '');

    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      await sleep(150);
      const users = document.querySelectorAll('user-query').length;
      const ed = editor();
      const text = ed ? editorText(ed) : '';
      if (users > beforeUsers) {
        log('send: ok（新消息已出现）');
        return true;
      }
      if (!text) {
        log('send: ok（输入框已清空）');
        return true;
      }
    }

    log('send: 12 秒内没有看到发送结果');
    return false;
  }

  /**
   * 拦截到的发送：先把提示词追加进去，再触发真正的发送。
   * 注意时序——必须等 Quill 把新内容同步进它的 model，按钮才会从 disabled 变回可用，
   * 所以这里用轮询等按钮，而不是固定 sleep。
   */
  async function sendWithHint(ed) {
    if (sending) return;
    sending = true;
    try {
      const hint = currentHint();
      if (!hint) {
        log('send: 没配提示词，直接发');
        synthEnter(ed);
        return;
      }
      const before = editorText(ed);
      if (before.includes(HINT_MARK)) {
        // 已经带了提示词（比如手动粘贴过），直接发
        log('send: 已含提示词，直接发送');
        if (!(await clickSendWhenReady())) synthEnter(ed);
        return;
      }

      const appended = await appendHint(ed, hint);
      log('send: appendHint =', appended);
      if (!appended) {
        toast('没能把格式约束插进输入框，这条按原样发送', 'warn');
        if (!(await clickSendWhenReady())) synthEnter(ed);
        return;
      }

      await sleep(60);
      const ok = await clickSendWhenReady();
      if (ok) {
        resetTextareaLayout(ed);
      }
      if (!ok) {
        log('send: 点击后仍未发送，改用合成 Enter');
        synthEnter(ed);
        await sleep(2500);
        if (editorText(ed).includes(HINT_MARK)) {
          // 确实没发出去：撤掉提示词，放行下一次 Enter，别让用户卡死在拦截里
          replaceEditorContent(ed, before);
          bypassOnce = true;
          log('send: 失败，已还原输入框');
          toast('这条没发出去，输入框已还原，再按一次 Enter', 'warn', 5000);
        }
      }
    } finally {
      setTimeout(() => {
        sending = false;
      }, 420);
    }
  }

  /* ------------------------------------------------------- keydown capture */

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter' || e.shiftKey) return;
      if (!e.isTrusted) return; // 自己合成的 Enter 不再拦
      if (e.isComposing || e.keyCode === 229) return; // 输入法选词
      if (sending) return;
      if (contextGone) return; // 扩展已重载，别再拦，让 Gemini 自己发

      const ed = editor();
      if (!ed) return;
      if (e.target !== ed && !ed.contains(e.target)) return;
      if (!S.enabled || !S.formatEnabled) return;
      if (!editorText(ed)) return;

      if (bypassOnce) {
        bypassOnce = false;
        log('send: 放行一次 Enter');
        return;
      }

      e.preventDefault();
      e.stopImmediatePropagation();
      sendWithHint(ed);
    },
    true
  );

  /** 判断某个节点是不是"助手回复"本体（DeepSeek=.ds-message，Gemini=model-response 自定义元素） */
  function isReplyNode(node) {
    if (!node) return false;
    if (IS_DS) return !!(node.classList && node.classList.contains('ds-message'));
    if (IS_GOOGLE) {
      // Google AI 模式：一轮对话是 .tonYlb（包含用户消息 + 模型回复）
      return !!(node.classList && node.classList.contains('tonYlb'));
    }
    // model-response 是自定义标签，nodeName 大写；也可能带同名的 class
    return (
      (node.nodeName && node.nodeName.toLowerCase() === 'model-response') ||
      !!(node.classList && node.classList.contains('model-response'))
    );
  }

  /**
   * 「重新生成」和版本切换（Gemini 截图里的 ‹ 3/3 ›、DeepSeek 的 ‹ 2/2 ›）都不走
   * 输入框发送，Enter 拦截和发送按钮监听都管不到。其实质也是"这条回复要换新内容了"，
   * 所以点回复区里的按钮（重新生成 / 版本箭头 / 复制 / 点赞…）都拍一次基线、
   * 打开朗读窗口。误点无害：文本没变的话 tick 里会被 spokenText 去重挡掉。
   * 两个站点都要开闸：以前只认 DeepSeek，导致 Gemini 重新生成只出卡片、不自动念。
   * 只认用户真实点击，避免我们自己的 btn.click() 重复触发。
   */
  document.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted) return;
      if (!S.enabled || !S.formatEnabled || contextGone) return;
      if (!e.target || !e.target.closest) return;
      if (e.target.closest('.irodori-card')) return; // 我们自己的卡片按钮（重播/原文/刷新）

      // 从点击点往上找几层，认三种：
      // ① 落在回复节点里（两个站点各不同）；
      // ② 按钮/祖先带"重新生成/版本"语义；
      // ③ DeepSeek 的回复操作栏：一排图标按钮（重新生成/复制/点赞/朗读…），
      //    既可能不在 .ds-message 内、aria-label/class 也没有语义关键词——
      //    只要点的是个 button、且不在输入框区域，就当"要换这条回复了"开闸。
      //    误点无害：文本没变 tick 会被台词去重挡掉。
      let node = e.target;
      let inReply = false;
      let semantic = false;
      let clickedButton = false;
      for (let i = 0; node && i < 10; i += 1, node = node.parentElement) {
        if (isReplyNode(node)) inReply = true;
        if (!clickedButton && (node.tagName === 'BUTTON' || node.getAttribute?.('role') === 'button')) {
          clickedButton = true;
        }
        const label =
          (node.getAttribute && (node.getAttribute('aria-label') || node.getAttribute('title') || '')) ||
          '';
        const cls = (node.className && typeof node.className === 'string' ? node.className : '') || '';
        if (/regenerat|重新生成|重新回答|retry|refresh|换一个|version|版本|variants?|迭代/i.test(label + ' ' + cls)) {
          semantic = true;
        }
      }
      let inEditorArea = false;
      if (clickedButton) {
        const ed = editor();
        if (ed) inEditorArea = !!(ed.closest('form') && e.target.closest('form') === ed.closest('form'));
      }
      // 侧边栏的历史会话/导航点击也会命中 button，但它们不是"重新生成"，
      // 不能开闸——否则点开一个历史对话就会自动念它的最后一条（用户实测）。
      let inSidebar = false;
      if (IS_TA) {
        const sidebar = e.target.closest(
          'nav, aside, [class*="sidebar"], [class*="side-bar"], [class*="conversation-list"], [class*="history-list"]'
        );
        inSidebar = !!sidebar;
      }
      const dsToolbarClick = IS_TA && clickedButton && !inEditorArea && !inSidebar;
      if (!inReply && !semantic && !dsToolbarClick) return;
      // 同样：落在侧边栏的 inReply/semantic 也不开闸（历史列表项可能带 reply class）
      if (inSidebar && !semantic) return;
      log('send: 回复区点击，重开朗读窗口');
      noteSend();
    },
    true
  );

  /* -------------------------------------------------- 隐藏气泡里的提示词段 */

  function hideHints() {
    // 只在"消息区"里找，别扫全页：DeepSeek 的输入区也有一堆 div/span。
    const scope = IS_DS
      ? '.ds-message div, .ds-message p, .ds-message span, .ds-message li'
      : IS_GOOGLE
      ? '.ilZyRc div, .ilZyRc p, .ilZyRc span'
      : 'user-query p, user-query div, user-query span';
    const nodes = document.querySelectorAll(scope);

    for (const node of nodes) {
      if (node.childElementCount > 0) continue;
      if (node.hasAttribute('data-irodori-hint')) continue;
      const text = node.textContent || '';
      if (!text.includes(HINT_MARK)) continue;
      if (IS_DS && node.closest('.ds-markdown')) continue;
      if (IS_GOOGLE && node.closest('.CKgc1d')) continue; // 别动模型回复正文

      const idx = text.indexOf(HINT_MARK);
      const before = text.slice(0, idx).trim();

      if (before) {
        // 用户的话和提示词挤在同一个块里：只把提示词那段切掉，别动正文
        node.textContent = before;
        node.setAttribute('data-irodori-trimmed', '1');
      } else {
        // 这一块里只有提示词，整块藏掉
        const block = node.closest('p') || node;
        block.style.display = 'none';
        block.setAttribute('data-irodori-hint', '1');
      }
    }
  }

  /* ------------------------------------------------------------ 回复抓取 */

  function isGenerating() {
    if (IS_DS) {
      const btn = dsSendButton();
      if (btn) {
        const label = (btn.getAttribute('aria-label') || '') + (btn.getAttribute('title') || '');
        if (/stop|停止|中止/i.test(label)) return true;
        // DeepSeek 的停止图标是圆角方块，path 以 M2 开头；发送是箭头，M 后面不是 2
        const d = btn.querySelector('svg path')?.getAttribute('d') || '';
        if (/^M2/.test(d)) return true;
      }
      return false;
    }

    const buttons = document.querySelectorAll('button');
    for (const btn of buttons) {
      const label =
        (btn.getAttribute('aria-label') || '') +
        ' ' +
        (btn.getAttribute('data-test-id') || '') +
        ' ' +
        (btn.getAttribute('title') || '');
      if (/(stop\s*response|stop\s*generating|停止|中止|停止生成)/i.test(label)) {
        if (btn.offsetParent !== null) return true;
      }
    }
    return false;
  }

  // 渲染卡片会把 DeepSeek 的原文容器 display:none，之后活取 innerText 就空了。
  // 这里缓存渲染前的原文，只作为"活取不到"时的兜底——见 extractText。
  const rawTextCache = new WeakMap();

  function extractText(el) {
    // 新鲜值优先！以前是"缓存优先"，流式生成时卡片带着半截原文先创建出来
    // （<text_zh> 还没闭合就靠兜底解析出了半截中文），rawTextCache 从此把半截
    // 文本永久钉死：卡片显示不全、 regenerate 换新文本也读不到。
    // Gemini 走克隆提取永远取得到完整原文；缓存只给 DeepSeek 隐藏后的活取兜底。
    const fresh = extractTextFresh(el);
    if (fresh) return fresh;
    return rawTextCache.get(el) || '';
  }

  function extractTextFresh(el) {
    if (IS_GOOGLE) {
      // Google AI：一轮 .tonYlb 里，模型回复正文在 .CKgc1d 内的 .n6owBd.awi2gc
      // 段落。绝对不能 fallback 到整个 .tonYlb——那里面有用户消息+提示词示例
      // （"おかえりなさい、指揮官 / 欢迎回来，指挥官"），第一次发送时回复容器
      // 还没出现，旧代码 fallback 到整轮，把示例当台词合成（用户实测踩到）。
      const reply = el.querySelector('.CKgc1d');
      if (!reply) return ''; // 回复还没开始，宁可不念也别念提示词示例
      const blocks = [...reply.querySelectorAll('.n6owBd.awi2gc')].filter(
        (b) => !b.closest('.irodori-card')
      );
      if (blocks.length) {
        return blocks.map((b) => readBlockText(b)).filter(Boolean).join('\n').trim();
      }
      // 兜底：.CKgc1d 里没有那些 class 时只取它的文字，绝不含用户消息
      const clone = reply.cloneNode(true);
      clone.querySelectorAll('.irodori-card').forEach((c) => c.remove());
      return (clone.textContent || '').replace(/\u200b/g, '').trim();
    }
    if (IS_DS) {
      // .ds-think-content 是 DeepSeek 的思维链，不能混进台词里
      const blocks = [...el.querySelectorAll('.ds-markdown')].filter(
        (b) => !b.closest('.ds-think-content')
      );
      if (blocks.length) {
        return blocks
          .map((b) => readBlockText(b))
          .filter(Boolean)
          .join('\n')
          .trim();
      }
      return readBlockText(el);
    }

    // 卡片插在 .markdown 内部，所以无论取哪层都要把卡片排除掉，否则译文混进原文。
    // 用克隆取：脱离文档的克隆不受 display:none 影响，原文隐藏后照样取得到。
    let host = el.querySelector('message-content .markdown') || el.querySelector('.markdown');
    if (!host) host = el.querySelector('message-content') || el;
    const clone = host.cloneNode(true);
    clone.querySelectorAll('.irodori-card').forEach((c) => c.remove());
    return (clone.innerText || clone.textContent || '').replace(/\u200b/g, '').trim();
  }

  /**
   * 读一个回复块（.ds-markdown 或整条消息）的完整文字。
   *
   * 关键：绝不能用 innerText。innerText 依赖布局，被 data-irodori-zh 隐藏
   * （display:none）时返回空；以前靠"临时移除隐藏标记再读"来绕过，但同一
   * tick 里浏览器布局可能还没更新，innerText 会返回**半截旧文本**——这正是
   * 卡片只显示"……呵呵，那"、要点「原文」把原文显示出来才补全、才朗读的原因。
   *
   * 改用克隆 + textContent：脱离文档的克隆不受 display:none 影响，textContent
   * 不依赖布局，永远返回 DOM 里当下的全部文字（含流式新增长的部分）。
   * 我们自己插入的中文卡片要从克隆里剔除，免得译文混进原文。
   */
  function readBlockText(node) {
    const clone = node.cloneNode(true);
    clone.querySelectorAll('.irodori-card').forEach((c) => c.remove());
    // DeepSeek 的思维链即使混进来了也排除掉
    clone.querySelectorAll('.ds-think-content').forEach((c) => c.remove());
    return (clone.textContent || '').replace(/\u200b/g, '').trim();
  }

  // 改版时最容易变的就是这层容器，按优先级试；DeepSeek 用 .ds-message（只留带 markdown 的助手消息）
  const RESPONSE_SELECTORS = IS_DS
    ? ['.ds-message']
    : IS_GOOGLE
    ? ['.tonYlb']
    : ['model-response', 'response-container', '.model-response-text'];

  function allResponses() {
    if (IS_GOOGLE) {
      // 一轮对话 = .tonYlb；必须严格有回复容器 .CKgc1d 才算。
      // 不能用 .n6owBd.awi2gc 兜底——用户消息里的提示词示例也可能带这个 class，
      // 会把"欢迎回来，指挥官"当成回复。
      return [...document.querySelectorAll('.tonYlb')].filter((n) => n.querySelector('.CKgc1d'));
    }
    if (IS_DS) {
      const withMd = [...document.querySelectorAll('.ds-message')].filter((m) =>
        m.querySelector('.ds-markdown')
      );
      if (withMd.length) return withMd;
      // 兜底：关掉「智能搜索」后个别版本的回复不再用 .ds-markdown 渲染，
      // 这时只要是有文本的 .ds-message 都算候选（后面的解析会挡住非台词内容）。
      return [...document.querySelectorAll('.ds-message')].filter(
        (m) => !m.closest('.ds-think-content') && (m.innerText || '').trim().length > 1
      );
    }
    for (const sel of RESPONSE_SELECTORS) {
      const list = document.querySelectorAll(sel);
      if (list.length) return [...list];
    }
    return [];
  }

  function indexOfLastResponse() {
    const nodes = allResponses();
    return nodes.length ? nodes[nodes.length - 1] : null;
  }

  function markAllDone() {
    allResponses().forEach((el) => {
      el.dataset.irodoriDone = '1';
    });
  }

  // 全局"这段回复已经念过了"的去重键。用文本而不是节点身份：
  // DeepSeek 关搜索/重新生成/切版本时都复用同一个 .ds-message，只换文本，
  // 任何基于节点是否新插入、dataset 标记、是否刚发过消息的判断都会漏。
  let spokenText = '';
  // 去重改用"日语台词"而不是整段原文：解析从失败变成功、或重新生成时原文
  // 可能没变但台词变了，用整段原文会把朗读挡掉（用户实测：修好解析仍不念）。
  let spokenJa = '';
  // 页面加载时的最后一条回复原文（"启动基线"）。刷新/重开看到的这条语音
  // 永远不自动念——即使闸门被意外打开（如 SPA 自动触发的 click）也挡住。
  let bootRaw = '';
  let lastCardScan = 0;

  /**
   * 给所有"三段式"回复补上中文卡片和重播按钮，但不自动朗读。
   * 这样刷新页面 / 切回历史对话后，每条台词都能点「重播」——
   * 重播走 tts 消息，后台命中缓存直接放音频，不会重新合成。
   * renderZhCard 本身幂等（已有卡片就只更新文本），重复扫描无害。
   *
   * 有卡片的回复直接跳过，只有最后一条例外（流式生成时让译文跟着长）。
   * 这个判断必须准：Gemini 的卡片埋在 .markdown 深处，旧的"父节点直接子级"
   * 检查永远不命中，导致每次扫描都把所有回复 DOM 克隆一遍（extractText），
   * 长对话很伤性能——现在有了 MutationObserver 触发的快速扫描更要注意。
   */
  function renderHistoryCards() {
    if (!S.enabled || !S.zhOnly) return;
    const responses = allResponses();
    const lastIdx = responses.length - 1;
    for (let i = 0; i < responses.length; i += 1) {
      const el = responses[i];
      if (el.querySelector('.irodori-card') && i !== lastIdx) continue;
      const raw = extractText(el);
      if (!raw || raw.length < 2) continue;
      const parsed = parseProtocol(raw);
      if (!parsed.ja || !parsed.zh) continue;
      renderZhCard(el, parsed);
    }
  }

  // 一个 observer 管两件事，都在本帧绘制前同步执行：
  // ① Gemini 生成结束连续重建 DOM（挂操作栏/引注/分享菜单）会销毁卡片和隐藏标记，
  //    原文裸露就是"闪烁"——缺卡片时立刻补回，裸露根本不会被画出来。
  // ② 流式输出期间持续同步最后一条卡片的文字。以前 observer 见到卡片有就 continue，
  //    卡片文字只靠 1.5 秒一次的低频扫描更新，DeepSeek 没输出完就显示半截/完成，
  //    要点「原文」再折叠赶上一次扫描才显示全——现在每条 DOM 变化都同步最新文字。
  // renderZhCard 幂等且只在文字真变了才写 textContent，所以不会自触发死循环。
  const cardObserver = new MutationObserver(() => {
    try {
      if (!S.enabled || !S.zhOnly) return;
      const responses = allResponses();
      if (!responses.length) return;

      // ① 有回复缺卡片且正文带协议标记 → 补卡
      for (const el of responses) {
        if (!el.querySelector('.irodori-card') && /(text_zh|翻译[:：])/.test(el.textContent || '')) {
          renderHistoryCards();
          return;
        }
      }

      // ② 最后一条已有卡片 → 把流式增长的最新译文同步进去
      const last = responses[responses.length - 1];
      if (!last.querySelector('.irodori-card')) return;
      const raw = extractText(last);
      if (!raw || raw.length < 2) return;
      const parsed = parseProtocol(raw);
      if (parsed.ja && parsed.zh) renderZhCard(last, parsed);
    } catch {}
  });

  function startCardObserver() {
    try {
      cardObserver.observe(document.body, { childList: true, subtree: true });
    } catch (err) {
      log('card observer 启动失败: ' + err);
    }
  }

  function tick() {
    if (location.href !== lastHref) {
      lastHref = location.href;
      // 切到新对话：把当时那条最后回复设为已念，避免页面刚进来就念历史。
      // 之后模型真正生成的新文本和它不同，照样会念。
      // Google AI 模式在流式生成过程中会多次改URL（带 mtid/mstk 等参数），
      // 每次都重设基线会把正在生成的那条回复的 spokenText 钉死→后面不朗读。
      // 所以：发送后 15 秒内的 route change 一律不动基线、不动闸门。
      const justSent = Date.now() - lastSendAt <= 15000;
      if (!justSent) {
        const first = indexOfLastResponse();
        spokenText = first ? extractText(first) : '';
        bootRaw = spokenText; // 切到历史对话：这条也设为基线，绝不自动念
        spokenJa = first ? (parseProtocol(spokenText).ja || '') : ''; // 台词基线，别念历史
        allowAutoSpeak = false; // 真正的切对话不算"发消息"，别自动念
      }
      log('route changed' + (justSent ? '（刚发送，保留闸门和基线）' : '，基线已重设'));
      // 切到历史对话：给已有台词补卡片，方便点重播（不朗读）
      renderHistoryCards();
      return;
    }
    if (!S.enabled) return;

    hideHints();

    // 低频扫描：给历史回复补卡片+重播按钮（不朗读）。1.5 秒一次，开销可忽略。
    if (Date.now() - lastCardScan > 1500) {
      lastCardScan = Date.now();
      renderHistoryCards();
    }

    const el = indexOfLastResponse();
    if (!el) return;

    const raw = extractText(el);
    if (!raw || raw.length < 2) return;

    // 这段台词念过了就用整段原文预判一下（快速跳过完全没变的流式中间态），
    // 但最终以台词为准——见下面 parsed.ja 与 spokenJa 的比较。
    // 注意：不能在这里直接 return，否则"原文没变但解析终于成功"会被挡掉。
    if (raw === spokenText) {
      const already = parseProtocol(raw);
      if (!already.ja || already.ja === spokenJa) return;
    }

    // 文本稳定 800ms 再读，避免流式渲染念半截
    const prev = stableState.get(el) || { text: '', at: 0 };
    if (raw !== prev.text) {
      stableState.set(el, { text: raw, at: Date.now() });
      return;
    }
    if (Date.now() - prev.at < 800) return;
    if (isGenerating()) return;

    const parsed = parseProtocol(raw);
    if (!parsed.ja) {
      // 还不像三段式：可能模型正在改格式，或这条不是台词回复。
      // 不设为已念，等它稳定成正确格式再判断。
      return;
    }
    // 提示词示例被当成回复（流式中间态偶发）：跳过，且不能消耗朗读闸门
    if (isHintEcho(parsed)) return;
    // 台词级去重：同一段台词只自动念一次。台词变了（重新生成新版本）就放行。
    if (parsed.ja === spokenJa && allowAutoSpeak !== true) return;

    // 流式中途别消耗朗读闸门：半截台词一旦被念掉，闸门就关了，
    // 整条回复反而永远不会自动朗读（表现：要点「重播」才出声）。
    // 判定"写完了"：标签版看 text_zh/text_ja 的闭合标签；行标版看台词+翻译两行都到。
    // 模型偶尔漏写闭合标签，所以再给个时间兜底：稳定满 2.5 秒就当它写完了。
    if (!protocolComplete(raw) && Date.now() - prev.at < 2500) return;

    // 没有用户主动操作（发送/重新生成/切版本）就不自动念。
    // 刷新页面、切到历史对话都走不到这里，只会渲染卡片等用户点重播。
    if (!allowAutoSpeak) {
      spokenText = raw; // 记住它，避免后续误判
      return;
    }
    // 双保险：如果这条就是页面加载时看到的那条（启动基线），无论闸门
    // 因为什么被打开（DeepSeek SPA 自动 click / 恢复焦点等），都不自动念。
    // 真正的朗读必须发生在本页面会话里"发送后出现的新回复"上。
    if (bootRaw && raw === bootRaw) {
      log('blocked auto-speak on boot baseline');
      return;
    }
    // 用户刚操作过，但这条还是发送前的旧回复（上一条语音没播完就发下一条时常见）：
    // 不能消耗闸门，否则新回复来了闸门已关。等真正的新内容出现再念。
    if (!isFreshReply(el, raw)) return;
    allowAutoSpeak = false; // 一次操作只自动念一条，念完立刻关闸

    spokenText = raw;
    spokenJa = parsed.ja; // 台词级去重键
    spokenState.set(el, raw);
    el.dataset.irodoriDone = '1';
    handleResponse(el, raw);
  }

  function startLoop() {
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(tick, 450);
  }

  /* ------------------------------------------------------------- 三段式解析 */

  function stripMd(text) {
    return text
      .replace(/\r/g, '')
      .replace(/\*\*/g, '')
      .replace(/^[ \t]*[-*•][ \t]+/gm, '')
      .trim();
  }

  function grabTag(text, tags) {
    for (const tag of tags) {
      // 正常闭合
      const closed = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>', 'i');
      const m1 = text.match(closed);
      if (m1 && m1[1] && m1[1].trim()) return stripMd(m1[1]);

      // 漏了闭合标签（Gemini 偶尔会这样），取到下一个标签开始为止
      const open = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)(?=<[a-z_]+\\b|$)', 'i');
      const m2 = text.match(open);
      if (m2 && m2[1] && m2[1].trim()) return stripMd(m2[1]);
    }
    return '';
  }

  /**
   * 行标版解析（情绪描述：/台词：/翻译：）。
   *
   * 不能只按行 ^...$ 匹配：DeepSeek 有时把三段**挤在一行**、标签之间只有空格：
   *   情绪描述: 明るく話す。台词: こんにちは。翻译: 你好。
   * 那样一个标签都匹配不上 → parsedJa/parsedZh 空 → 没卡片、没朗读（用户实测踩到）。
   * 改成在整段文字里全局找所有"标签：内容"，每个标签的内容截止到下一个标签或行尾，
   * 分行 / 同行两种写法都能解析。
   */
  const LABEL_RE =
    /(情绪描述|情緒描述|情緒|情绪|台词|台詞|日语台词|日語台詞|翻译|翻譯|中文翻译|中文翻譯|中文|语速|語速|speed)[：:]\s*/gi;
  const NEXT_LABEL_RE =
    /(?:情绪描述|情緒描述|情緒|情绪|台词|台詞|日语台词|日語台詞|翻译|翻譯|中文翻译|中文翻譯|中文|语速|語速|speed)[：:]/i;

  function parseLabeledLines(text) {
    const out = { caption: '', ja: '', zh: '', speed: null };
    const clean = String(text || '')
      .replace(/\r/g, '')
      // 去掉 markdown 加粗标记，否则 "**台词：**" 里的星号会干扰
      .replace(/\*\*(?=情绪|情緒|台词|台詞|翻译|翻譯|中文)/g, '')
      .replace(/(?<=情绪描述|情緒描述|情绪|情緒|台词|台詞|翻译|翻譯|中文)\*\*[：:]/g, '：');

    const hits = [];
    let m;
    LABEL_RE.lastIndex = 0;
    while ((m = LABEL_RE.exec(clean)) !== null) {
      // 值 = 标签后到下一个标签之前；换行也算结束（但同行时用下一个标签截断）
      const rest = clean.slice(m.index + m[0].length);
      const next = rest.search(NEXT_LABEL_RE);
      let value = next >= 0 ? rest.slice(0, next) : rest;
      // 若值里跨了换行且下一行不是新标签，只取到第一处换行，避免把后面的文字吞进来
      const nl = value.search(/\n/);
      if (nl >= 0) value = value.slice(0, nl);
      value = stripMd(value.trim());
      if (value) hits.push({ label: m[1], value });
    }

    for (const hit of hits) {
      if (/情绪|情緒/.test(hit.label)) out.caption = hit.value;
      else if (/台词|台詞/.test(hit.label)) out.ja = hit.value;
      else if (/语速|語速|speed/i.test(hit.label)) {
        const n = Number(String(hit.value).replace(/[^\d.]/g, ''));
        if (Number.isFinite(n) && n >= 0.5 && n <= 1.5) out.speed = n;
      } else out.zh = hit.value;
    }
    return out;
  }

  function parseProtocol(raw) {
    const text = raw.replace(/\u200b/g, '');
    let caption = grabTag(text, ['caption_ja', 'caption_jp', 'caption', 'emotion_ja']);
    let ja = grabTag(text, ['text_ja', 'text_jp', 'japanese', 'ja']);
    let zh = grabTag(text, ['text_zh', 'text_cn', 'translation', 'zh', 'cn']);
    // 模型给出的语速：标签版 <speed> 或行标版「语速：」
    let speed = null;
    const speedRaw = grabTag(text, ['speed', '语速', '語速']);
    const numOf = (s) => {
      const n = Number(String(s || '').replace(/[^\d.]/g, ''));
      return Number.isFinite(n) && n >= 0.5 && n <= 1.5 ? n : null;
    };
    if (speedRaw) speed = numOf(speedRaw);

    const labeled = parseLabeledLines(text);
    caption = caption || labeled.caption;
    ja = ja || labeled.ja;
    zh = zh || labeled.zh;
    speed = speed || labeled.speed;
    if (!ja && !zh) {
      // 完全没按格式：整段当中文，只朗读不了，但至少能显示
      zh = text.slice(0, 2000);
    }
    return { caption, ja, zh, speed };
  }

  /**
   * 三段式写完了吗？用于"流式中途别消耗朗读闸门"。
   * 标签版：text_ja 和 text_zh 的闭合标签都到了；行标版：台词行和翻译行都到了。
   * 注意 parseProtocol 对未闭合标签有兜底（否则卡片永远出不来），
   * 所以"能不能解析"和"写完没有"必须分开判断。
   */
  function protocolComplete(raw) {
    const text = String(raw || '').replace(/\u200b/g, '');
    if (/<text_ja\b/i.test(text) || /<text_zh\b/i.test(text)) {
      return /<\/text_ja\s*>/i.test(text) && /<\/text_zh\s*>/i.test(text);
    }
    const done = /(台词|台詞|日语台词|日語台詞)[：:]/.test(text) && /(翻译|翻譯|中文)[：:]/.test(text);
    if (!done) return false;
    // 模型若在翻译之后还写了「语速：」，等它到齐再念——否则会用默认语速先播，
    // 模型给的语速就白写了。但若模型压根没写语速，2.5 秒兜底（见 tick）照常播。
    return !/(语速|語速|speed)[：:]/i.test(text) || /(语速|語速|speed)[：:]\s*[\d.]+/i.test(text);
  }

  /* --------------------------------------------------------------- 渲染中文 */

  function setCardStatus(card, text, kind = '') {
    if (!card) return;
    const el = card.querySelector('.irodori-status');
    if (!el) return;
    el.textContent = text;
    el.dataset.kind = kind;
  }

  function addReloadChip(card) {
    if (!card || card.querySelector('.irodori-reload')) return;
    const foot = card.querySelector('.irodori-card-foot');
    if (!foot) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'irodori-chip irodori-reload';
    btn.textContent = '刷新页面';
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      location.reload();
    });
    const status = foot.querySelector('.irodori-status');
    foot.insertBefore(btn, status || null);
  }

  function renderZhCard(el, parsed) {
    // 隐藏原文前先把原文存进缓存（重复渲染时 extractText 会返回上一次的缓存值）
    const rawNow = extractText(el);
    if (rawNow) rawTextCache.set(el, rawNow);

    // source = 要隐藏的原文容器；container = 卡片要放进去的父节点。
    // DeepSeek：.ds-markdown 自己管布局，卡片只能当它的兄弟（放父级），否则布局乱。
    // Gemini：正文在 message-content 里，宽度/边距约束也在这层。卡片必须塞进
    // message-content 内部、和正文同级，才能跟正常文本一样有限宽、左对齐；
    // 放父级（通栏容器）就会从左到右铺满。
    let source, container;
    if (IS_GOOGLE) {
      // Google AI：卡片作为回复正文 .CKgc1d 的兄弟，隐藏它（同 DeepSeek 的兄弟布局）
      source = el.querySelector('.CKgc1d') || el.querySelector('.n6owBd.awi2gc')?.parentElement || el;
      container = source.parentElement || el;
    } else if (IS_DS) {
      const blocks = [...el.querySelectorAll('.ds-markdown')].filter(
        (b) => !b.closest('.ds-think-content')
      );
      source = blocks[blocks.length - 1] || el;
      container = source.parentElement || el;
    } else {
      // Gemini：卡片直接放进正文 .markdown 内部，继承它的一切布局（宽度/缩进/对齐）。
      // 隐藏的不再是 .markdown 本身，而是它的原有子节点——这样卡片位置和正文完全一致。
      const md = el.querySelector('.markdown') || el.querySelector('[class*="markdown"]');
      if (md) {
        source = md;
        container = md;
      } else {
        const mc = el.querySelector('message-content') || el;
        source = mc;
        container = mc.parentElement || el;
      }
    }

    let card = container.querySelector(':scope > .irodori-card');
    if (!card) {
      card = document.createElement('div');
      card.className = 'irodori-card';

      const main = document.createElement('div');
      main.className = 'irodori-card-text';

      const foot = document.createElement('div');
      foot.className = 'irodori-card-foot';

      const replay = document.createElement('button');
      replay.type = 'button';
      replay.className = 'irodori-chip';
      replay.textContent = '重播';
      replay.addEventListener('click', (ev) => {
        ev.preventDefault();
        // 关键：卡片是幂等的——正文 textEl 会被更新成最新译文，但这里的 parsed
        // 是创建卡片那一刻捕获的旧值。重播必须重新读当前回复正文、重新解析，
        // 否则重新生成/切版本后点重播，播的还是旧台词（用户实测：播成提示词示例）。
        const nowRaw = extractText(el);
        const nowParsed = (nowRaw && parseProtocol(nowRaw).ja) ? parseProtocol(nowRaw) : parsed;
        // 手动重播：打断当前语音，立即播这一段（自动播放才排队）
        speakParsed(el, nowParsed, true);
      });

      const rawBtn = document.createElement('button');
      rawBtn.type = 'button';
      rawBtn.className = 'irodori-chip';
      // 初始标签跟当前状态对齐（卡片被重建时 markdown 上的 raw 标记可能还留着）
      rawBtn.textContent = source.getAttribute('data-irodori-raw') === '1' ? '收起原文' : '原文';
      rawBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        const showing = source.getAttribute('data-irodori-raw') === '1';
        source.setAttribute('data-irodori-raw', showing ? '0' : '1');
        rawBtn.textContent = showing ? '原文' : '收起原文';
        // Gemini：显示原文时不能把整张卡片藏掉——按钮行也跟着没了，「收起原文」
        // 就再也点不到，永远回不去。只藏译文主体（.irodori-card-text，见 content.css）。
        // 另外，展开原文时把卡片挪到 markdown 末尾——按钮条在原文下方，
        // 和 DeepSeek（卡片是原文容器的兄弟、天然在下方）的布局保持一致。
        if (!IS_DS && container === source) {
          if (showing) {
            container.insertBefore(card, container.firstChild); // 收起：回顶部
          } else {
            container.appendChild(card); // 展开：到底部
          }
        }
      });

      const status = document.createElement('span');
      status.className = 'irodori-status';

      foot.append(replay, rawBtn, status);
      card.append(main, foot);

      // Gemini：容器本身是通栏的（model-response / message-content 都 2248px 宽），
      // 正文之所以有限宽，是因为套了 Gemini 的内容宽度约束。
      // 直接抄 user-query 的 max-width（诊断实测 708px）给卡片，左对齐即可，
      // 不要再实测 .markdown——它被隐藏后宽度是 0，没隐藏时又可能是通栏。
      // Gemini 卡片对齐方案见 renderZhCard 里给卡片套用的 markdown class，
      // 这里不再手动设 maxWidth/margin（试过：抄 user-query 会把卡片推到右列，错）。

      if (IS_TA) {
        // DeepSeek / Google AI：都是兄弟布局，卡片放回复正文后面
        container.appendChild(card);
      } else {
        // 若当前正展开着原文（Gemini 重建 DOM 后卡片丢了、标记还留在 markdown 上），
        // 新卡片要放到底部，和点「原文」时的布局一致。
        if (source.getAttribute('data-irodori-raw') === '1') {
          container.appendChild(card);
        } else {
          container.insertBefore(card, container.firstChild);
        }
      }
    }

    // 每次都重新盖一次隐藏标记（幂等）。source 可能被站点换成了新节点——
    // 之前盖在旧节点上的标记不会跟过来，只在"首次建卡"时盖的话，
    // 重新生成之后原文会直接裸露在卡片旁边（DeepSeek 重新生成就是复用/换节点）。
    // 「原文」展开状态不受影响：CSS 里 raw='1' 的规则优先级更高。
    if (IS_TA) {
      // DeepSeek / Google AI：卡片是 source 的兄弟，用 data-irodori-zh 隐藏 source
      source.setAttribute('data-irodori-zh', '1');
    } else {
      // Gemini：标记这个 markdown，用 CSS 隐藏它的原有子节点（不含卡片），
      // markdown 容器本身保持可见 → 卡片继承其布局。
      source.classList.add('irodori-md-hidden');
    }

    const textEl = card.querySelector('.irodori-card-text');
    // 只在内容真的变了时才写 textContent：重复赋值同样会触发 childList mutation，
    // 会让 MutationObserver → 扫描 → 写 DOM → MutationObserver 空转打环。
    if (textEl && parsed.zh && textEl.textContent !== parsed.zh) textEl.textContent = parsed.zh;
    return card;
  }

  /* ------------------------------------------------------------------ 播放 */

  function stopAudio() {
    sendMsg({ type: 'stop' });
  }

  /**
   * 音频交给后台的 offscreen 播放器放：页面里直接 new Audio() 会被 Gemini 的 CSP
   * 和自动播放策略拦住，点了按钮也未必放得出来。
   */
  async function playBase64(b64, mime, rate, interrupt) {
    const res = await sendMsg({
      type: 'play',
      audio: b64,
      mime: mime || 'audio/wav',
      rate: Number(rate) || 1,
      volume: typeof S.volume === 'number' ? S.volume : 1,
      // 手动重播=true → 打断当前、清空队列、立即播；自动播放=false → 排队
      interrupt: !!interrupt
    });
    if (!res || !res.ok) {
      log('play failed', res && res.error);
      toast('播放失败：' + shortErr(res && res.error), 'warn', 6000);
      return false;
    }
    return true;
  }

  function buildReply(parsed) {
    const cap = parsed.caption || DEFAULT_CAPTION;
    return (
      '<caption_ja>' +
      cap +
      '</caption_ja>' +
      '<text_ja>' +
      parsed.ja +
      '</text_ja>' +
      '<text_zh>' +
      (parsed.zh || parsed.ja) +
      '</text_zh>'
    );
  }

  /** manual=true：手动重播，打断当前语音立即播；默认自动播放，排队等上一段播完 */
  async function speakParsed(el, parsed, manual) {
    const card = el.querySelector('.irodori-card');
    // 双重保险：卡片是幂等的（正文会被更新成最新译文），传进来的 parsed 可能是
    // 建卡那刻的旧值。朗读前一律重新读当前回复正文再解析，确保念的是屏幕上的文字。
    const nowRaw = extractText(el);
    const fresh = nowRaw ? parseProtocol(nowRaw) : null;
    if (fresh && fresh.ja) parsed = fresh;
    if (!parsed.ja) {
      setCardStatus(card, '缺少日语台词，无法合成', 'warn');
      return;
    }
    // 防呆：解析出来的是提示词示例（流式中间态偶尔会把它显示成回复），绝不合成
    if (isHintEcho(parsed)) {
      log('skip hint example', parsed.ja.slice(0, 40));
      return;
    }
    setCardStatus(card, '合成中…', 'busy');
    // 模型给出的语速优先；没给就用控制台里手动设的合成语速。
    // background 收到 msg.speed 会覆盖设置值，并把它计入缓存 key。
    const ttsMsg = { type: 'tts', reply: buildReply(parsed), site: SITE_NAME };
    if (parsed.speed) ttsMsg.speed = parsed.speed;
    const res = await sendMsg(ttsMsg);
    if (!res || !res.ok) {
      if (res && res.code === 'CONTEXT_GONE') {
        setCardStatus(card, '扩展已更新，请刷新页面', 'err');
        addReloadChip(card);
        return;
      }
      const isFormat = res && res.status === 400;
      setCardStatus(
        card,
        (isFormat ? '格式未通过：' : '朗读失败：') + shortErr(res && res.error),
        'err'
      );
      return;
    }
    if (!res.audio) {
      setCardStatus(card, '合成成功但没取到音频', 'err');
      return;
    }
    const played = await playBase64(res.audio, res.mime, S.playbackRate, manual);
    const stamp = (res.seconds ? res.seconds.toFixed(1) + ' 秒' : '') + ' · ' + (res.label || res.voice || S.voice);
    if (played) {
      setCardStatus(card, stamp, 'ok');
    } else {
      setCardStatus(card, '合成好了，播放失败', 'err');
    }
  }

  function shortErr(text) {
    const s = String(text || '未知错误').replace(/\s+/g, ' ').trim();
    return s.length > 120 ? s.slice(0, 120) + '…' : s;
  }

  async function handleResponse(el, raw) {
    const parsed = parseProtocol(raw);
    const card = S.zhOnly && parsed.zh ? renderZhCard(el, parsed) : null;

    if (!parsed.ja) {
      setCardStatus(card, '格式未命中：没有日语台词', 'warn');
      log('no japanese line', raw.slice(0, 120));
      return;
    }
    if (!S.autoPlay) {
      setCardStatus(card, '已就绪，点重播播放', '');
      return;
    }
    await speakParsed(el, parsed);
  }

  /* ---------------------------------------------------------- 页面级诊断 */

  function probe() {
    const responses = allResponses();
    const last = indexOfLastResponse();
    const btn = findSendButton();
    const raw = last ? extractText(last) : '';
    const parsed = raw ? parseProtocol(raw) : { caption: '', ja: '', zh: '' };
    return {
      build: '1.2.1', // 用来确认页面跑的是不是最新版（改动后 F5 才会更新）
      site: SITE_NAME,
      editor: !!editor(),
      editorTag: editor() ? editor().tagName : null,
      sendButton: !!btn,
      sendButtonLabel: (btn && (btn.getAttribute('aria-label') || btn.className)) || '',
      sendButtonUsable: buttonUsable(btn),
      responses: responses.length,
      lastTextLength: raw.length,
      lastRaw: raw.slice(0, 300),
      parsedJa: parsed.ja.slice(0, 120),
      parsedZh: parsed.zh.slice(0, 120),
      lastDone: last ? last.dataset.irodoriDone === '1' : null,
      lastFresh: last ? freshNodes.has(last) : null,
      spokenText: (spokenText || '').slice(0, 120),
      spokenJa: (spokenJa || '').slice(0, 120),
      allowAutoSpeak, // true=朗读闸门已开（点过发送/重新生成），false=关着（只显示不念）
      spokenOpen: !!allowAutoSpeak,
      generating: isGenerating(),
      contextGone,
      url: location.href,
      layout: layoutProbe(),
      events: debugEvents.slice(-16)
    };
  }

  /** Gemini 对齐排查：输出最后一条回复里各层的宽度和关键 CSS */
  function layoutProbe() {
    if (IS_TA) return 'skip (' + SITE_NAME + ')';
    const last = indexOfLastResponse();
    if (!last) return 'no response';
    const info = (el) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        cls: String(el.className || '').slice(0, 60),
        w: Math.round(r.width),
        left: Math.round(r.left),
        maxW: cs.maxWidth,
        padL: cs.paddingLeft,
        padR: cs.paddingRight,
        marL: cs.marginLeft,
        marR: cs.marginRight,
        display: cs.display
      };
    };
    const card = last.querySelector('.irodori-card');
    const mc = last.querySelector('message-content');
    const md = mc && (mc.querySelector('.markdown') || last.querySelector('.markdown'));
    return {
      modelResponse: info(last),
      responseContainer: info(last.querySelector('.response-container')),
      messageContent: info(mc),
      markdown: info(md),
      card: info(card),
      cardParent: card ? info(card.parentElement) : null,
      // 正常用户气泡/其它正文作对照
      userQuery: info(last.closest('model-response')?.parentElement?.querySelector('user-query'))
    };
  }

  /** Ctrl+Shift+V：把诊断直接弹在页面上，方便没有 CDP 时也能一次看全 */
  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.ctrlKey || !e.shiftKey || e.key.toLowerCase() !== 'v') return;
      e.preventDefault();
      const p = probe();
      const box = document.createElement('pre');
      box.style.cssText =
        'position:fixed;left:16px;bottom:16px;z-index:2147483647;max-width:560px;max-height:60vh;' +
        'overflow:auto;background:#111;color:#0f0;padding:14px;font:12px/1.5 monospace;' +
        'border:2px solid #0f0;border-radius:8px;white-space:pre-wrap;box-shadow:0 8px 32px #0008';
      box.textContent = '=== Irodori 诊断 ===\n' + JSON.stringify(p, null, 2);
      const old = document.getElementById('irodori-probe-box');
      if (old) old.remove();
      box.id = 'irodori-probe-box';
      document.documentElement.appendChild(box);
    },
    true
  );

  /* ------------------------------------------------------------------ 启动 */

  function observeNewNodes() {
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          for (const sel of RESPONSE_SELECTORS) {
            if (node.matches && node.matches(sel)) freshNodes.add(node);
            if (node.querySelectorAll) {
              node.querySelectorAll(sel).forEach((x) => freshNodes.add(x));
            }
          }
        }
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'probe') {
      sendResponse(probe());
      return;
    }
    if (msg && msg.type === 'stop') {
      stopAudio();
      sendResponse({ ok: true });
      return;
    }
    if (msg && msg.type === 'replay-last') {
      const last = indexOfLastResponse();
      if (last) {
        const raw = extractText(last);
        const parsed = parseProtocol(raw);
        speakParsed(last, parsed, true); // 手动触发，打断当前语音
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false });
      }
      return;
    }
    if (msg && msg.type === 'ping') {
      sendResponse({ ok: true });
      return;
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, value] of Object.entries(changes)) {
      S[key] = value.newValue;
    }
    log('settings updated', Object.keys(changes).join(','));
  });

  async function init() {
    const res = await sendMsg({ type: 'settings:get' });
    if (res && res.settings) S = { ...S, ...res.settings };
    observeNewNodes();
    markAllDone(); // 只是打标记，不影响 tick（tab 切换的基线靠下面的 spokenText）
    // 基线 = 当前最后一条回复。页面刚打开/扩展刚重载时不会念历史；
    // 之后用户发送、重新生成、切版本产生的新文本与它不同，就会被念。
    const last = indexOfLastResponse();
    spokenText = last ? extractText(last) : '';
    bootRaw = spokenText; // 启动基线：这条永远不自动念，刷新/重开页面的最后一条
    spokenJa = last ? (parseProtocol(spokenText).ja || '') : ''; // 台词基线也要设，否则漏挡
    // 立刻给历史回复（含最后一条）补卡片+重播按钮，不等第一次 tick
    renderHistoryCards();
    startLoop();
    startCardObserver(); // DOM 一变就快速补卡片，压住 Gemini 生成结束时的重建闪烁
    log('ready', S.voice, S.enabled ? 'on' : 'off');
  }

  init();
})();
