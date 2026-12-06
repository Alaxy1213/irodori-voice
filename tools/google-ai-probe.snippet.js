/* Google 搜索 AI 页诊断：在已登录页面的 DevTools Console 粘贴运行，结果会复制到剪贴板 */
(() => {
  const $$ = (s) => [...document.querySelectorAll(s)];
  const vis = (e) => e.offsetParent !== null;
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // 生成相对稳定的 CSS 选择器（id / class / nth-of-type）
  const sel = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
      let p = n.tagName.toLowerCase();
      if (n.id) { p += '#' + n.id; parts.unshift(p); break; }
      const cls = (typeof n.className === 'string' ? n.className : '').trim().split(/\s+/).filter(Boolean);
      if (cls.length) p += '.' + cls.slice(0, 2).join('.');
      const par = n.parentElement;
      if (par) {
        const sib = [...par.children].filter((x) => x.tagName === n.tagName);
        if (sib.length > 1) p += ':nth-of-type(' + (sib.indexOf(n) + 1) + ')';
      }
      parts.unshift(p);
      if (parts.length >= 5) break;
    }
    return parts.join(' > ');
  };

  const body = document.body.innerText || '';
  const out = {
    url: location.href,
    title: document.title,
    aiMode: /udm=48/.test(location.href),
    inputs: $$('textarea, input[type=text], [contenteditable="true"]').filter(vis).slice(0, 10).map((e) => ({
      tag: e.tagName, name: e.name || '', ph: e.placeholder || '',
      aria: e.getAttribute('aria-label') || '', role: e.getAttribute('role') || '',
      cls: clean(e.className).slice(0, 80), id: e.id || '', sel: sel(e)
    })),
    buttons: $$('button, [role="button"]').filter(vis).slice(0, 30).map((e) => ({
      tag: e.tagName, aria: e.getAttribute('aria-label') || '',
      txt: clean(e.innerText).slice(0, 30), cls: clean(e.className).slice(0, 60), sel: sel(e)
    })),
    // 回复正文候选：可见的、无子元素的、有一定长度的叶子节点
    textBlocks: $$('div, p, li, span').filter(
      (e) => vis(e) && e.children.length === 0 && clean(e.innerText).length > 15
    ).slice(0, 30).map((e) => ({
      sel: sel(e), cls: clean(e.className).slice(0, 60),
      len: e.innerText.trim().length, txt: clean(e.innerText).slice(0, 60)
    })),
    marks: {
      hasCaptionJa: body.includes('caption_ja'),
      hasTextJa: body.includes('text_ja'),
      hasTextZh: body.includes('text_zh'),
      hasLabeled: /情绪描述|台词|翻译/.test(body),
      hasHintMark: body.includes('⟦VOICE⟧')
    },
    // 如果插件已注入提示词，这些是用户消息里的标记节点
    voiceNodes: $$('div, p, span, li').filter(
      (e) => vis(e) && e.children.length === 0 && (e.innerText || '').includes('⟦VOICE⟧')
    ).slice(0, 5).map((e) => ({ sel: sel(e), txt: clean(e.innerText).slice(0, 80) }))
  };

  const json = JSON.stringify(out, null, 2);
  try { navigator.clipboard.writeText(json); } catch {}
  console.log('=== GOOGLE AI PROBE（已尝试复制到剪贴板）===');
  console.log(json);
  return json;
})();
