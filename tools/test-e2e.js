/**
 * 端到端自测：完全照 background.js 的调用方式打本地服务。
 *   node tools/test-e2e.js [voice]
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.IRODORI_BASE || 'http://127.0.0.1:7860';
const VOICE = process.argv[2] || 'albion';

const REPLY =
  '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
  '<text_ja>指揮官、おかえりなさい！待ってたんですよ。</text_ja>' +
  '<text_zh>指挥官，欢迎回来！人家一直在等您哦。</text_zh>';

async function main() {
  console.log('1) /health');
  const h = await fetch(BASE + '/health').then((r) => r.json());
  console.log('   ', h.ok, h.device, h.precision, 'loaded=' + h.loaded, 'voices=' + h.voices.join(','));

  console.log('2) /tts/reply（json 模式）');
  const t0 = Date.now();
  const resp = await fetch(BASE + '/tts/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reply: REPLY, voice: VOICE, response_format: 'json' })
  });
  const raw = await resp.text();
  if (!resp.ok) {
    console.error('   失败 HTTP', resp.status, raw.slice(0, 400));
    process.exit(1);
  }
  const data = JSON.parse(raw);
  console.log('   耗时', Date.now() - t0, 'ms');
  console.log('   zh =', data.zh);
  console.log('   ja =', data.ja);
  console.log('   cap=', data.caption_ja, '| voice=', data.voice, '|', data.seconds, 's');

  if (!data.audio_url) {
    console.error('   没有 audio_url');
    process.exit(1);
  }

  console.log('3) 取音频', data.audio_url);
  const audio = await fetch(BASE + data.audio_url);
  if (!audio.ok) {
    console.error('   音频 HTTP', audio.status);
    process.exit(1);
  }
  const buf = Buffer.from(await audio.arrayBuffer());
  const out = path.join(__dirname, 'sample.wav');
  fs.writeFileSync(out, buf);
  console.log('   写入', out, (buf.length / 1024).toFixed(1), 'KB', '| magic=' + buf.slice(0, 4).toString('ascii'));

  console.log('\n通过：链路可用，扩展拿到的是同一份数据。');
}

main().catch((err) => {
  console.error('异常：', err.message);
  process.exit(1);
});
