/**
 * offscreen 播放器。
 *
 * 为什么不在页面里放音频：Gemini 页面的 CSP 和自动播放策略会拦掉 content script 里的
 * `new Audio(...).play()`，即使点了按钮也可能被拒。扩展自己的 offscreen 文档带
 * AUDIO_PLAYBACK 权限，不受页面策略约束，而且切标签页也能继续播。
 *
 * 播放策略（用户明确要求）：
 * - 自动播放：排队，等上一段播完再播下一段，绝不打断当前语音；
 * - 手动「重播」：带 interrupt=true，立刻停掉当前语音、清空队列、直接播这一段。
 */

let current = null;
let queue = []; // 自动播放队列（先进先出）
let playing = false; // 当前是否有音频在播（含刚 start、ended 前的状态）

function b64ToBlob(b64, mime) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime || 'audio/wav' });
}

/** 释放当前 audio（不碰队列）——播完了或被手动打断时调用 */
function releaseCurrent() {
  if (!current) return;
  try {
    current.pause();
    current.src = '';
  } catch {
    /* ignore */
  }
  if (current.__blobUrl) {
    try {
      URL.revokeObjectURL(current.__blobUrl);
    } catch {
      /* ignore */
    }
  }
  current = null;
}

/** 完全停止：当前语音 + 队列都清掉 */
function stop() {
  releaseCurrent();
  playing = false;
  queue = [];
}

/** 播放队列里的下一段（当前空闲时才调用） */
function pump() {
  if (playing || !queue.length) return;
  const msg = queue.shift();
  startOne(msg).catch(() => {});
}

/** 真正开始播放一段，返回 Promise（play() resolve 即"开始播了"，不等播完） */
function startOne(msg) {
  if (!msg.audio) return Promise.resolve({ ok: false, error: '没有音频数据' });

  let url;
  try {
    url = URL.createObjectURL(b64ToBlob(msg.audio, msg.mime));
  } catch (err) {
    return Promise.resolve({ ok: false, error: '音频解码失败：' + (err && err.message ? err.message : err) });
  }

  const audio = new Audio();
  audio.__blobUrl = url;
  audio.src = url;
  audio.playbackRate = Number(msg.rate) || 1;
  audio.volume = typeof msg.volume === 'number' ? msg.volume : 1;
  current = audio;
  playing = true;

  audio.addEventListener('ended', () => {
    if (current !== audio) return; // 已经被手动打断，别再动状态
    releaseCurrent();
    playing = false;
    pump(); // 播下一段排队的
  });

  return audio.play().then(
    () => ({ ok: true, duration: audio.duration || null }),
    (err) => {
      if (current === audio) {
        releaseCurrent();
        playing = false;
      }
      const name = err && err.name ? err.name : 'Error';
      const text = err && err.message ? err.message : String(err);
      return { ok: false, error: name + ': ' + text };
    }
  );
}

/** 收到一段要播的音频：排队 or 立即播（手动重播） */
function play(msg) {
  if (msg.interrupt) {
    // 手动「重播」：打断当前、清空队列、直接播这一段
    stop();
    return startOne(msg);
  }
  if (playing || queue.length) {
    // 自动播放且正忙：进队列，等当前（及前面排队的）播完，不打断
    queue.push(msg);
    return Promise.resolve({ ok: true, queued: true });
  }
  return startOne(msg);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return undefined;

  if (msg.type === 'offscreen-play') {
    play(msg).then(sendResponse);
    return true;
  }
  if (msg.type === 'offscreen-stop') {
    stop();
    sendResponse({ ok: true });
    return undefined;
  }
  return undefined;
});
