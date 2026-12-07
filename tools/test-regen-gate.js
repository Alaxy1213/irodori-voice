/**
 * 重新生成自动朗读闸门的自测：直接从 content.js 抠代码跑，保证测的是线上那份。
 *   node tools/test-regen-gate.js
 *
 * 覆盖用户反馈：Gemini 重新生成/切版本后只出卡片、要点「重播」才念。
 * 根因是"回复区点击 → noteSend() → 打开朗读闸门"的监听器以前被 !IS_DS 挡住，
 * 只对 DeepSeek 生效。这里验证：
 *   1) isReplyNode 在 Gemini(IS_DS=false) 下能认出 model-response；DeepSeek 下认 .ds-message；
 *   2) 点击监听器不再有 !IS_DS 的前置拦截；
 *   3) 监听器命中后会调 noteSend()，而 noteSend 会把 allowAutoSpeak 打开。
 */
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
let fails = 0;
function ok(name, cond) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) fails += 1;
}

// ---- 1) 抽 isReplyNode 真身，分别用两个站点跑 ----
const s = src.indexOf('function isReplyNode(node)');
const e = src.indexOf('/**', s);
if (s < 0 || e < 0) {
  console.error('找不到 isReplyNode，content.js 结构改了？');
  process.exit(1);
}
const body = src.slice(s, e);
const make = (isDs, isGoogle) =>
  new Function('IS_DS', 'IS_GOOGLE', body + '\nreturn isReplyNode;')(isDs, isGoogle);

function nodeWith(opts) {
  return {
    nodeName: opts.nodeName || 'DIV',
    classList: { contains: (c) => (opts.classes || []).includes(c) }
  };
}

const geminiFn = make(false, false);
const dsFn = make(true, false);
const googleFn = make(false, true);
ok('Gemini: <model-response> 被识别为回复节点', geminiFn(nodeWith({ nodeName: 'MODEL-RESPONSE' })) === true);
ok('Gemini: class=model-response 也被识别', geminiFn(nodeWith({ classes: ['model-response'] })) === true);
ok('Gemini: 普通 div 不是回复节点', geminiFn(nodeWith({ nodeName: 'DIV' })) === false);
ok('DeepSeek: .ds-message 被识别为回复节点', dsFn(nodeWith({ classes: ['ds-message'] })) === true);
ok('DeepSeek: <model-response> 不算回复节点', dsFn(nodeWith({ nodeName: 'MODEL-RESPONSE' })) === false);
ok('Google AI: .tonYlb 被识别为回复节点', googleFn(nodeWith({ classes: ['tonYlb'] })) === true);
ok('Google AI: .ds-message 不算回复节点', googleFn(nodeWith({ classes: ['ds-message'] })) === false);

// ---- 2) 点击监听器不再被 !IS_DS 挡住 ----
const clickStart = src.indexOf("document.addEventListener(\n    'click',");
const clickEnd = src.indexOf('/* -------------------------------------------------- 隐藏气泡里的提示词段 */');
if (clickStart < 0 || clickEnd < 0) {
  console.error('找不到点击监听器区段，content.js 结构改了？');
  process.exit(1);
}
const clickSrc = src.slice(clickStart, clickEnd);
ok('点击监听器开头没有 !IS_DS 前置拦截', !/\(\)\s*=>\s*\{\s*if\s*\(\s*!IS_DS/.test(clickSrc));
ok('点击监听器用 isReplyNode 判断回复节点', clickSrc.includes('isReplyNode(node)'));
ok('点击监听器命中后调用 noteSend()', /noteSend\(\)/.test(clickSrc));
ok('监听器覆盖"重新生成/版本"语义', /regenerat|重新生成|version|版本/.test(clickSrc));
// DeepSeek 回复操作栏的图标按钮：不在 .ds-message 内、无语义关键词，点击也要开闸
ok('识别点击的是 button（图标按钮兜底）', /node\.tagName === 'BUTTON'/.test(clickSrc));
ok('textarea 类站点（含 Google AI）非输入区按钮点击也开闸', /IS_TA && clickedButton && !inEditorArea/.test(clickSrc));
ok('排除输入框区域的按钮（发送按钮另走 noteSend）', /inEditorArea/.test(clickSrc));

// ---- 3) noteSend 确实打开闸门 ----
const nsStart = src.indexOf('function noteSend()');
const nsEnd = src.indexOf('/*', nsStart);
const nsSrc = src.slice(nsStart, nsEnd);
ok('noteSend 把 allowAutoSpeak 置为 true', /allowAutoSpeak\s*=\s*true/.test(nsSrc));

// ---- 4) 闸门生命周期：路由跳转关闸要看发送时间、兜底计时器够长 ----
// DeepSeek 新会话发第一条消息后 URL 立刻带上会话 id，也是一次 route change；
// 以前无条件 allowAutoSpeak=false，把刚开的闸门又关了 → 回复只出卡片不念。
const tickStart = src.indexOf('function tick()');
const routeEnd = src.indexOf("return;\n    }\n    if (!S.enabled)", tickStart);
const routeSrc = routeEnd > tickStart ? src.slice(tickStart, routeEnd) : '';
ok('路由分支存在', !!routeSrc);
ok(
  '路由分支只在"距上次发送超过 15 秒"才动基线/关闸（Google 流式多次改URL 不打断）',
  /const justSent = Date\.now\(\) - lastSendAt <= 15000/.test(routeSrc) && /if \(!justSent\)/.test(routeSrc)
);
ok('兜底计时器放宽到 180 秒（深度思考可能超 1 分钟）', /180000/.test(nsSrc) && !/60000\)/.test(nsSrc));

// ---- 5) Gemini 重建 DOM 后快速补卡片（防"回复闪一下"） ----
ok('存在 MutationObserver 补卡片', /new MutationObserver\(/.test(src) && /renderHistoryCards\(\);/.test(src.split('new MutationObserver')[1] || ''));
ok('init 里启动了 cardObserver', /startCardObserver\(\);/.test(src));
ok(
  'renderHistoryCards 对已有卡片的回复跳过（除最后一条）',
  /querySelector\('\.irodori-card'\) && i !== lastIdx/.test(src)
);
// observer 必须在回调里"同步"补卡（绘制前），不能用 setTimeout 防抖——防抖期间裸露会被画出来
const obsSrc = src.slice(src.indexOf('new MutationObserver'), src.indexOf('function startCardObserver'));
ok('observer 回调同步调 renderHistoryCards（无防抖定时器）', !!obsSrc && !/setTimeout/.test(obsSrc) && /renderHistoryCards\(\)/.test(obsSrc));
ok('observer 在"缺卡片且正文带协议标记"时补卡', /text_zh\|翻译\[:：\]/.test(obsSrc));
// 流式期间持续同步最后一条卡片文字（用户反馈：DeepSeek 没输出完就显示完成/半截）
ok('observer 对已有卡片会同步最新译文（不只补卡）', /已有卡片 → 把流式增长的最新译文同步进去/.test(obsSrc) && /renderZhCard\(last, parsed\)/.test(obsSrc));
ok('卡片文字按最新 extractText 解析结果同步', /const raw = extractText\(last\);[\s\S]*?parseProtocol\(raw\);[\s\S]*?renderZhCard\(last, parsed\)/.test(obsSrc));

// ---- 6) extractText 新鲜值优先，缓存只作兜底（修"卡片显示不全"） ----
const extSrc = src.slice(src.indexOf('function extractText(el)'), src.indexOf('// 改版时最容易变的就是这层容器'));
ok('extractText 先取新鲜值', /const fresh = extractTextFresh\(el\);\s*if \(fresh\) return fresh;/.test(extSrc));
ok('缓存只在活取不到时兜底', /return rawTextCache\.get\(el\) \|\| '';/.test(extSrc));
ok('Gemini 用克隆提取（隐藏后照样取得到）', /cloneNode\(true\)/.test(extSrc));


// 刷新/重开页面、点侧边栏历史对话都不该自动念最后一条（启动基线 + 侧边栏排除）
const fullSrc = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
ok('存在启动基线 bootRaw', /let bootRaw = '';/.test(fullSrc));
ok('init 里把最后一条设为启动基线', /bootRaw = spokenText; \/\/ 启动基线/.test(fullSrc));
ok('init 里同时设台词基线', /spokenJa = last \? \(parseProtocol\(spokenText\)\.ja \|\| ''\)/.test(fullSrc));
ok('切对话时更新启动基线', /bootRaw = spokenText; \/\/ 切到历史对话/.test(fullSrc));
ok('tick 里挡住启动基线的自动朗读', /if \(bootRaw && raw === bootRaw\) \{[\s\S]{0,120}return;/.test(fullSrc));
ok('click 监听排除侧边栏（历史会话点击不开闸）', /inSidebar = !!sidebar/.test(fullSrc) && /!inSidebar/.test(fullSrc));

if (fails) {
  console.error(`\n${fails} 项失败`);
  process.exit(1);
}
console.log('\n全部通过：重新生成开闸 + 刷新/历史不自动念。');
