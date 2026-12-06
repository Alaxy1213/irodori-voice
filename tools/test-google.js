/**
 * Google AI 模式适配自测（从真实源文件抽代码/断言，保证测的是线上那份）
 *   node tools/test-google.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const cs = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
const bg = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const pu = fs.readFileSync(path.join(root, 'popup.js'), 'utf8');
const mf = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

let fails = 0;
const ok = (name, cond) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) fails += 1;
};

// 站点识别
ok('content: IS_GOOGLE 限定 google.com/search + udm=48/50', /IS_GOOGLE =\s*\/\(Due/.test(cs) === false && /\/\[\?&\]udm=\(48\|50\)\(&\|\$\)\//.test(cs));
ok('content: SITE_NAME 含 google', /IS_GOOGLE \? 'google'/.test(cs));
ok('content: IS_TA = DS || Google（textarea 站点共用逻辑）', /const IS_TA = IS_DS \|\| IS_GOOGLE;/.test(cs));
const vo = fs.readFileSync(path.join(root, 'voices.js'), 'utf8');
ok('popup: detectSite 识别 Google AI', /udm=\(48\|50\)/.test(pu) && /return 'google'/.test(pu));
ok('voices: 悬浮窗 detectSite 也识别 Google AI（否则音色存错槽位）', /udm=\(48\|50\)/.test(vo) && /return 'google'/.test(vo));
ok('voices: 已选提示栏显示 Google AI 标签', /activeSite === 'google' \? 'Google AI'/.test(vo));
// 悬浮窗是独立 window，必须把站点通过 URL 参数传进去，否则一律存错槽位
ok('popup: 打开音色库时传 site', /type: 'open-voices', site: activeSite/.test(pu));
ok('background: voices.html URL 带 site 参数', /voices\.html'\) \+ '\?site='/.test(bg));
ok('background: 复用旧悬浮窗时也刷新 site 参数', /reusedSite[\s\S]{0,200}tabs\.update/.test(bg));
ok('voices: 优先读 URL 里的 site 参数', /URLSearchParams\(location\.search\)\.get\('site'\)/.test(vo));
ok('popup: Google 用行标版提示词', /activeSite === 'gemini' \? 'hintText' : 'hintTextDs'/.test(pu));
ok('popup: 站点标签含 Google AI', /'Google AI'/.test(pu));

// manifest 注入
ok('manifest: host_permissions 含 google.com/search', mf.host_permissions.some((h) => h.includes('www.google.com/search')));
ok('manifest: content_scripts 注入 google.com/search', mf.content_scripts[0].matches.some((m) => m.includes('www.google.com/search')));

// 输入 / 发送
ok('editor: 认 textarea.ITIRGe', /textarea\.ITIRGe/.test(cs));
ok('findSendButton: Google 返回 null（靠 Enter）', /if \(IS_GOOGLE\) return null; \/\/ Google AI 模式没有发送按钮/.test(cs));
ok('clickSendWhenReady: Google 直接走 synthEnter', /if \(IS_GOOGLE\) return false; \/\/ 没发送按钮/.test(cs));

// 回复抓取 / 卡片
ok('allResponses: Google 用 .tonYlb', /IS_GOOGLE[\s\S]{0,120}\.tonYlb/.test(cs));
ok('extractText: Google 严格只取 .CKgc1d，不 fallback 整轮（防念提示词示例）', /const reply = el\.querySelector\('\.CKgc1d'\);\s*if \(!reply\) return '';/.test(cs));
ok('extractText: Google 读正文 .n6owBd.awi2gc', /\.n6owBd\.awi2gc/.test(cs));
ok('renderZhCard: Google 卡片用兄弟布局（IS_TA）', /if \(IS_TA\) \{\s*\/\/ DeepSeek \/ Google AI/.test(cs));
ok('renderZhCard: Google 用 data-irodori-zh 隐藏正文', /if \(IS_TA\) \{\s*\/\/ DeepSeek \/ Google AI[\s\S]{0,200}data-irodori-zh/.test(cs));
ok('hideHints: Google 只裁剪用户消息 .ilZyRc', /\.ilZyRc div, \.ilZyRc p, \.ilZyRc span/.test(cs));

// 后台：音色按站点记忆是通用的（siteVoices[site]）
ok('background: voiceSource 按任意 site 取配置', /settings\.siteVoices && settings\.siteVoices\[site\]/.test(bg));

// ---- 提示词示例防呆：流式中间态把示例显示成回复时绝不合成 ----
const heStart = cs.indexOf('function hintExamples()');
const heEnd = cs.indexOf('/**', heStart + 10);
if (heStart < 0) {
  console.error('找不到 hintExamples/isHintEcho');
  process.exit(1);
}
// hintExamples + isHintEcho 依赖 currentHint；用桩替换
const hintSrc = cs.slice(heStart, cs.indexOf('/*', cs.indexOf('function isHintEcho')));
const HINT =
  '下面三行是格式示例，不是要你复述的内容。\n情绪描述：明るく話す。\n台词：おかえりなさい、指揮官。\n翻译：欢迎回来，指挥官。';
const isHintEcho = new Function(
  'currentHint',
  hintSrc + '\nreturn isHintEcho;'
)(() => HINT);
ok('提示词示例台词被识别为 echo（不合成）', isHintEcho({ ja: 'おかえりなさい、指揮官。', zh: '欢迎回来，指挥官。' }) === true);
ok('真实新台词不被误伤', isHintEcho({ ja: 'ふふっ……あらあら、こういうのが好みなの？', zh: '呼呼……哎呀哎呀' }) === false);
ok('speakParsed 有提示词示例防呆', /if \(isHintEcho\(parsed\)\) \{[\s\S]{0,120}return;/.test(cs));
ok('tick 里示例不消耗朗读闸门', /if \(isHintEcho\(parsed\)\) return;/.test(cs));


// ---- TTS 服务地址可配置（另一台电脑用这台电脑合成） ----
const ph = fs.readFileSync(path.join(root, 'popup.html'), 'utf8');
const pcss = fs.readFileSync(path.join(root, 'popup.css'), 'utf8');
ok('popup: 有服务地址输入框', /id="endpoint"/.test(ph) && /id="endpointSave"/.test(ph));
ok('popup: 保存地址前先 health 探活', /type: 'health', endpoint/.test(pu));
ok('popup: 探活通过才写入设置', /if \(!probeRes\.ok\)[\s\S]*?return;[\s\S]*?await save\(\{ endpoint \}\)/.test(pu));
ok('popup: 加载已保存地址到输入框', /\$\('endpoint'\)\.value = S\.endpoint/.test(pu));
ok('manifest: 允许局域网 http 地址', mf.host_permissions.includes('http://*/*'));
ok('popup.css: 地址行样式存在', /\.endpoint-row/.test(pcss));

if (fails) {
  console.error(`\n${fails} 项失败`);
  process.exit(1);
}
console.log('\n全部通过：Google AI 适配 + 示例防呆 + 远程 TTS 地址配置。');
