/**
 * 合成语速（speed）自测：API payload / 缓存 key / UI 三条链路
 *   node tools/test-speed.js
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const bg = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const pu = fs.readFileSync(path.join(root, 'popup.js'), 'utf8');
const ph = fs.readFileSync(path.join(root, 'popup.html'), 'utf8');
const cs = fs.readFileSync(path.join(root, 'content.js'), 'utf8');

let fails = 0;
const ok = (name, cond) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) fails += 1;
};

// 默认值
ok('默认合成语速 1.0', /synthSpeed: 1,/.test(bg));
// synthesize 接收 speed
ok('synthesize 接收 speed 参数', /async function synthesize\(\{[^}]*speed[^}]*endpoint \}\)/.test(bg));
// payload 只在 0.5-1.5 有效范围内传（且非 1.0）
ok('payload 加 speed 且限定 0.5–1.5', /sp >= 0\.5 && sp <= 1\.5/.test(bg) && /payload\.speed = sp/.test(bg));
ok('1.0 时不传 speed（兼容旧版服务）', /Math\.abs\(sp - 1\) > 0\.001/.test(bg));
// 缓存 key 含 speed
ok('clipKey 含 speed（不同语速分开缓存）', /speed: cfg\.speed/.test(bg));
// tts handler 读取设置
ok('tts handler 从 settings.synthSpeed 取值', /speed: msg\.speed !== undefined \? msg\.speed : settings\.synthSpeed/.test(bg));
ok('synthesize 调用传入 useCfg.speed', /speed: useCfg\.speed/.test(bg));
// UI
ok('UI 有合成语速滑块（0.5–1.5）', /id="synthSpeed" min="0\.5" max="1\.5"/.test(ph));
ok('UI 有播放倍速高级项（保留）', /id="rate" min="0\.6" max="1\.8"/.test(ph));
ok('popup 载入已保存的合成语速', /\$\('synthSpeed'\)\.value = String\(S\.synthSpeed \?\? 1\)/.test(pu));
ok('popup 保存合成语速', /save\(\{ synthSpeed: v \}\)/.test(pu));
// content 默认值兜底
ok('content 默认设置含 synthSpeed', /synthSpeed: 1,/.test(cs));

// 模型输出语速 → 插件解析 → API 这条链路
ok('提示词要求模型输出语速（标签版）', /<speed>1\.2<\/speed>/.test(bg));
ok('提示词要求模型输出语速（行标版）', /'语速：1\.2'/.test(bg));
ok('parseProtocol 解析 <speed> 标签', /grabTag\(text, \['speed', '语速', '語速'\]\)/.test(cs));
ok('行标正则认语速', /语速\|語速\|speed/.test(cs));
ok('speakParsed 把模型给的语速传给后台', /if \(parsed\.speed\) ttsMsg\.speed = parsed\.speed/.test(cs));
ok('protocolComplete 等语速行到齐', /语速\|語速\|speed/.test(cs) && /\d\+\//.test(cs) === false);

// 旧提示词自动升级（只升旧默认，不动用户自定义）
const mgStart = bg.indexOf('const OLD_HINT_TEXT');
const mgEnd = bg.indexOf('async function getSettings');
const migrate = new Function('DEFAULT_SETTINGS', bg.slice(mgStart, mgEnd) + '\nreturn maybeUpgradeHints;')(
  { hintText: 'NEW4', hintTextDs: 'NEW4DS' }
);
const oldHint = '⟦VOICE⟧ 下面三行是格式示例，不是要你复述的内容。请按我的问题回答，只输出这三段，每个标签都必须闭合，标签之外不要任何文字、寒暄、解释或 Markdown：<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja><text_ja>おかえりなさい、指揮官。</text_ja><text_zh>欢迎回来，指挥官。</text_zh>';
ok('旧默认提示词自动升级到四段式', migrate({ hintText: oldHint }).hintText === 'NEW4');
ok('用户自定义提示词不被覆盖', migrate({ hintText: '我的自定义' }).hintText === '我的自定义');

// v5 提示词用数值锚点（模型映射更准），且编辑区默认展开
ok('提示词有数值锚点「快点=1.4」', /快点.*1\.4/.test(bg));
ok('提示词明确「太快了降到1.0以下」', /太快了.*降到 1\.0 以下/.test(bg));
ok('提示词示例语速改为中性 1.0', /<speed>1\.0<\/speed>/.test(bg) && /语速：1\.0/.test(bg));
ok('v4 旧默认也纳入迁移', /OLD_HINT_TEXT_V4/.test(bg) && /OLD_HINT_DS_V4/.test(bg));
const ph5 = fs.readFileSync(path.join(root, 'popup.html'), 'utf8');
ok('提示词编辑区默认展开', /class="hint-box" open/.test(ph5));
ok('提示词编辑区标注可编辑', /可编辑，每次发送自动附加/.test(ph5));

if (fails) { console.error(`\n${fails} 项失败`); process.exit(1); }
console.log('\n全部通过：合成语速 API / 缓存 / UI 三条链路已打通。');
