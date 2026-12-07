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

if (fails) { console.error(`\n${fails} 项失败`); process.exit(1); }
console.log('\n全部通过：合成语速 API / 缓存 / UI 三条链路已打通。');
