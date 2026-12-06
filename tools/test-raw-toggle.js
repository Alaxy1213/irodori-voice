/**
 * 「原文/收起原文」切换自测：防止「点原文后整张卡片被藏掉、收不回去」回归。
 *   node tools/test-raw-toggle.js
 *
 * 之前的问题：Gemini 上点「原文」时 JS 直接 card.style.display='none'，
 * 把「收起原文」按钮一起藏没了，没有任何入口切回译文。
 * 正确做法：只藏 .irodori-card-text（译文主体），按钮行始终可见。
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const js = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'content.css'), 'utf8');

let fails = 0;
const ok = (name, cond) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) fails += 1;
};

// JS：rawBtn 处理器里不再整卡隐藏
const btnStart = js.indexOf("rawBtn.className = 'irodori-chip'");
const btnEnd = js.indexOf('const status = document.createElement', btnStart);
const handler = btnStart >= 0 && btnEnd > btnStart ? js.slice(btnStart, btnEnd) : '';
ok('找到了 rawBtn 创建代码', !!handler);
ok('点原文时不再 card.style.display = "none"（整卡隐藏）', !/card\.style\.display\s*=\s*['"]none['"]/.test(handler));
ok('点原文时仍切换 data-irodori-raw', /data-irodori-raw/.test(handler));
ok('按钮初始标签与当前 raw 状态对齐（卡片重建不串状态）', /data-irodori-raw['"]\)\s*===\s*['"]1['"]\s*\?\s*['"]收起原文['"]/.test(handler));
// 展开原文时按钮条放原文下方（和 DeepSeek 一致）；收起时回顶部
ok('展开原文时卡片挪到 markdown 末尾（appendChild）', /appendChild\(card\);\s*\/\/\s*展开/.test(handler));
ok('收起原文时卡片挪回顶部（insertBefore firstChild）', /insertBefore\(card, container\.firstChild\);\s*\/\/\s*收起/.test(handler));
// 卡片被 Gemini 重建后（raw 标记还在），新卡片也要放到底部
ok('重建卡片时尊重当前 raw 状态（raw=1 放底部）', /data-irodori-raw['"]\)\s*===\s*['"]1['"]\)\s*\{\s*container\.appendChild\(card\);/.test(js));

// CSS：raw='1' 时只藏译文主体，不藏整卡
ok('CSS：raw=1 放出原文子节点', /\.irodori-md-hidden\[data-irodori-raw='1'\] > \*:not\(\.irodori-card\)\s*\{[^}]*display:\s*revert/.test(css));
ok('CSS：raw=1 只藏 .irodori-card-text（保留按钮行）', /\.irodori-md-hidden\[data-irodori-raw='1'\] \.irodori-card-text\s*\{[^}]*display:\s*none/.test(css));
ok('CSS：raw=1 没有把整张 .irodori-card 藏掉', !/\.irodori-md-hidden\[data-irodori-raw='1'\] \.irodori-card\s*[,{][^}]*display:\s*none/.test(css));
ok('CSS：默认状态隐藏 markdown 原有子节点（保留卡片）', /\.irodori-md-hidden > \*:not\(\.irodori-card\)\s*\{[^}]*display:\s*none/.test(css));

if (fails) {
  console.error(`\n${fails} 项失败`);
  process.exit(1);
}
console.log('\n全部通过：点「原文」后按钮行保留，可以「收起原文」切回译文。');
