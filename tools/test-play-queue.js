/**
 * 播放队列自测：自动播放排队不打断，手动重播打断并清队列。
 *   node tools/test-play-queue.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const off = fs.readFileSync(path.join(root, 'offscreen.js'), 'utf8');
const bg = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const cs = fs.readFileSync(path.join(root, 'content.js'), 'utf8');

let fails = 0;
const ok = (name, cond) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) fails += 1;
};

// offscreen：队列机制
ok('播放器有队列变量', /let queue = \[\];/.test(off));
ok('有 playing 状态', /let playing = false;/.test(off));
ok('interrupt=true 时 stop() 并清空队列', /if \(msg\.interrupt\) \{[\s\S]*?stop\(\);[\s\S]*?return startOne\(msg\);/.test(off));
ok('stop() 清空队列', /function stop\(\) \{[\s\S]*?queue = \[\];/.test(off));
ok('忙时自动播放进队列不打断', /if \(playing \|\| queue\.length\) \{[\s\S]*?queue\.push\(msg\);[\s\S]*?queued: true/.test(off));
ok('播完后 pump 播下一段', /'ended'[\s\S]*?pump\(\)/.test(off) && /function pump\(\)[\s\S]*?queue\.shift\(\)/.test(off));
const playFn = off.slice(off.indexOf('function play(msg)'), off.indexOf('chrome.runtime.onMessage'));
ok('排队路径不调用 stop（不打断当前）', !/stop\(\)/.test(playFn.slice(playFn.indexOf('if (playing || queue.length)'))));

// background 透传 interrupt
ok('background 透传 interrupt 给 offscreen', /interrupt: !!msg\.interrupt/.test(bg));

// content：手动重播传 manual=true，自动播放不传
ok('playBase64 带 interrupt 参数', /function playBase64\(b64, mime, rate, interrupt\)/.test(cs) && /interrupt: !!interrupt/.test(cs));
ok('speakParsed 有 manual 参数', /async function speakParsed\(el, parsed, manual\)/.test(cs));
ok('重播按钮传 manual=true', /replay\.addEventListener[\s\S]*?speakParsed\(el, nowParsed, true\)/.test(cs));
ok('重播前重新解析当前正文（防播到旧台词）', /replay\.addEventListener[\s\S]*?const nowRaw = extractText\(el\);[\s\S]*?parseProtocol\(nowRaw\)/.test(cs));
ok('replay-last 传 manual=true', /speakParsed\(last, parsed, true\)/.test(cs));
ok('自动播放（handleResponse）不传 manual（走排队）', /await speakParsed\(el, parsed\);/.test(cs));

if (fails) {
  console.error(`\n${fails} 项失败`);
  process.exit(1);
}
console.log('\n全部通过：自动播放排队、手动重播打断并清队列。');
