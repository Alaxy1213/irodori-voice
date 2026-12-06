/**
 * DeepSeek 重新生成回归测试：文字显示不全 / 不自动朗读（要点重播）。
 *   node tools/test-ds-regen.js
 *
 * 覆盖三处修复：
 *   A. 原文被 data-irodori-zh 隐藏后活取不到新文本 → readLiveText 临时放出来读
 *   B. source 被站点换成新节点后，旧隐藏标记不在新节点上 → 每次渲染都重新盖
 *   C. 流式中途的半截台词会把朗读闸门消耗掉 → protocolComplete 判断"写完没有"
 */
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
let fails = 0;
const ok = (name, cond) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) fails += 1;
};

// ---- A. readBlockText：克隆 + textContent，隐藏/流式都能读到完整文字 ----
const rlStart = src.indexOf('function readBlockText(node)');
const rlEnd = src.indexOf('// 改版时最容易变的就是这层容器');
const rlSrc = rlStart >= 0 && rlEnd > rlStart ? src.slice(rlStart, rlEnd) : '';
ok('找到 readBlockText', !!rlSrc);
ok('用 cloneNode 脱离文档读取（不依赖布局）', /cloneNode\(true\)/.test(rlSrc));
ok('用 textContent 而非 innerText（隐藏时也能读到全文）', /clone\.textContent/.test(rlSrc) && !/node\.innerText/.test(rlSrc));
ok('从克隆里剔除自己的卡片', /querySelectorAll\('\.irodori-card'\)\.forEach\(\(c\) => c\.remove\(\)\)/.test(rlSrc));
ok(
  'DeepSeek 提取改用 readBlockText（块与兜底都走它）',
  /function extractTextFresh[\s\S]*?\.map\(\(b\) => readBlockText\(b\)\)[\s\S]*?return readBlockText\(el\);/.test(src)
);

// ---- B. 隐藏标记每次都重新盖 ----
ok('隐藏标记在"每次渲染"路径上盖（注释标记存在）', /每次都重新盖一次隐藏标记/.test(src));
ok(
  'data-irodori-zh 只盖一次且不在建卡分支里',
  (src.match(/source\.setAttribute\('data-irodori-zh', '1'\)/g) || []).length === 1 &&
    !/container\.appendChild\(card\);\s*source\.setAttribute\('data-irodori-zh', '1'\);/.test(src)
);
ok(
  'irodori-md-hidden 同样每次重盖',
  (src.match(/source\.classList\.add\('irodori-md-hidden'\)/g) || []).length === 1
);

// ---- C. protocolComplete：写完没有 ----
const pcStart = src.indexOf('function protocolComplete(raw)');
const pcEnd = src.indexOf('/* --------------------------------------------------------------- 渲染中文 */');
if (pcStart < 0 || pcEnd < pcStart) {
  console.error('找不到 protocolComplete');
  process.exit(1);
}
const protocolComplete = new Function(src.slice(pcStart, pcEnd) + '\nreturn protocolComplete;')();

ok('标签版：两个闭合标签都到 → 写完', protocolComplete('<text_ja>こんにちは</text_ja><text_zh>你好</text_zh>') === true);
ok('标签版：text_zh 未闭合（流式中）→ 没写完', protocolComplete('<text_ja>こんにちは</text_ja><text_zh>你') === false);
ok('标签版：两个都没闭合 → 没写完', protocolComplete('<text_ja>こん') === false);
ok('行标版：台词+翻译都有 → 写完', protocolComplete('情绪描述：笑\n台词：こんにちは\n翻译：你好') === true);
ok('行标版：只有台词行 → 没写完', protocolComplete('情绪描述：笑\n台词：こんにちは') === false);

// C2. 台词级去重：解析成功后原文没变也能朗读（用户实测：parsedJa 正确但 spokenText=整段原文挡住）
ok('存在独立台词去重键 spokenJa', /let spokenJa = '';/.test(src));
ok('noteSend 每次主动操作清空台词去重', /function noteSend\(\)[\s\S]{0,400}spokenJa = '';/.test(src));
// C3. 上一段语音没播完就发下一条：闸门不能被旧回复消耗掉（sentSnapshot 新鲜度）
ok('存在 isFreshReply 新鲜度判断', /function isFreshReply\(el, raw\)/.test(src));
ok('新鲜度按快照节点+文本判断', /sentSnapshot\.nodes\.has\(el\)/.test(src) && /sentSnapshot\.texts\.get\(el\)/.test(src));
const tickSrc = src.slice(src.indexOf('function tick()'), src.indexOf('function startLoop'));
ok('关闸前检查回复新鲜度', /if \(!isFreshReply\(el, raw\)\) return;[\s\S]*?allowAutoSpeak = false/.test(tickSrc));
ok(
  '台词变了就算原文没变也放行（raw===spokenText 时不直接 return）',
  /if \(raw === spokenText\) \{[\s\S]*?already\.ja === spokenJa\) return;[\s\S]*?\}/.test(tickSrc)
);
ok('朗读后写入台词去重键', /spokenJa = parsed\.ja;/.test(tickSrc));
ok('诊断框输出 spokenJa', /spokenJa: \(spokenJa \|\| ''\)\.slice/.test(src));
ok(
  'tick 里没写完就不消耗闸门（2.5 秒兜底）',
  /if \(!protocolComplete\(raw\) && Date\.now\(\) - prev\.at < 2500\) return;/.test(tickSrc)
);
ok(
  '该判断在"关闸朗读"之前（取最后一处 allowAutoSpeak=false，即念完关闸那处）',
  tickSrc.indexOf('protocolComplete(raw)') < tickSrc.lastIndexOf('allowAutoSpeak = false')
);

if (fails) {
  console.error(`\n${fails} 项失败`);
  process.exit(1);
}
console.log('\n全部通过：DeepSeek 重新生成能读到新文本、隐藏标记不会丢、半截台词不会抢掉朗读闸门。');
