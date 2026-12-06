/**
 * 三种音色模式的接口验证：legacy / moear / clone。
 *   node tools/test-modes.js
 */
const BASE = process.env.IRODORI_BASE || 'http://127.0.0.1:7860';

const REPLY =
  '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
  '<text_ja>モードのテストです。よく聞こえますか？</text_ja>' +
  '<text_zh>模式测试，听得到吗？</text_zh>';

const REF =
  'F:/TTS/AzurLane-Irodori-TTS-main/models/AzurLane-Moear-v4.1-Small-LoRA/runtime/voices/al-ship-10000-ja/reference.flac';

async function call(label, payload) {
  const t0 = Date.now();
  const resp = await fetch(BASE + '/tts/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reply: REPLY, response_format: 'json', ...payload })
  });
  const text = await resp.text();
  const ms = Date.now() - t0;

  if (!resp.ok) {
    let detail = text.slice(0, 200);
    try {
      detail = JSON.parse(text).detail || detail;
    } catch {
      /* ignore */
    }
    console.log(`✗ ${label}  HTTP ${resp.status}  ${detail}`);
    return false;
  }

  const d = JSON.parse(text);
  if (d.audio_url) {
    const audio = await fetch(BASE + d.audio_url);
    const buf = await audio.arrayBuffer();
    console.log(
      `✓ ${label}  ${ms}ms  voice=${d.voice}  ${d.seconds}s  ${(buf.byteLength / 1024).toFixed(0)}KB`
    );
    return true;
  }
  console.log(`✗ ${label}  没有 audio_url`);
  return false;
}

(async () => {
  const health = await fetch(BASE + '/health').then((r) => r.json());
  console.log('服务:', health.device, health.precision, 'legacy=' + health.voices.join(','),
    'moear=' + health.moear_voice_count);
  console.log('');

  let bad = 0;
  if (!(await call('legacy  albion', { backend: 'legacy', voice: 'albion' }))) bad++;
  if (!(await call('moear   al-ship-10000-ja', { backend: 'moear', voice: 'al-ship-10000-ja' }))) bad++;
  if (!(await call('clone   reference.flac', { backend: 'clone', voice: 'clone', ref_wav: REF }))) bad++;

  console.log(bad ? `\n${bad} 个模式失败` : '\n三种模式全部可用');
  process.exit(bad ? 1 : 0);
})();
