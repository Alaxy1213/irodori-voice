/**
 * 测试「按 Enter 时自动附加格式约束」：用 CDP 派发真实键盘事件（isTrusted=true），
 * 因为 content script 只信任真实事件，合成事件会被忽略。
 *
 *   node tools/cdp-send-test.js <port>
 */
const PORT = process.argv[2] || 9335;

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.consoleLogs = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = (msg.params.args || [])
          .map((a) => (a.value !== undefined ? a.value : a.description || a.type))
          .join(' ');
        this.consoleLogs.push(text);
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    };
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('timeout ' + method));
        }
      }, 20000);
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
    return res.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const page = targets.find((t) => t.type === 'page' && (t.url || '').includes('gemini.google.com'));
  if (!page) throw new Error('没有 gemini 页面');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  const c = new CDP(ws);
  await c.send('Runtime.enable');

  console.log('1) 聚焦编辑器');
  const focused = await c.eval(`(() => {
    const ed = document.querySelector('.ql-editor');
    if (!ed) return 'no editor';
    ed.focus();
    ed.click();
    return ed.className;
  })()`);
  console.log('   ', focused);

  console.log('2) 输入文字');
  await c.send('Input.insertText', { text: '这是一条测试消息' });
  await sleep(200);
  console.log('   内容:', JSON.stringify(await c.eval(`document.querySelector('.ql-editor').innerText`)));

  console.log('3) 派发真实 Enter');
  await c.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  });
  await c.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13
  });

  console.log('4) 等待消息落地');
  let users = 0;
  for (let i = 0; i < 24; i += 1) {
    await sleep(500);
    users = await c.eval(`document.querySelectorAll('user-query').length`);
    if (users > 0) break;
  }

  const after = await c.eval(`(() => {
    const ed = document.querySelector('.ql-editor');
    const users = document.querySelectorAll('user-query');
    return JSON.stringify({
      editorText: ed ? ed.innerText.slice(0, 120) : null,
      hasMark: ed ? ed.innerText.includes('⟦VOICE⟧') : false,
      userQueries: users.length,
      lastUserParas: users.length
        ? [...users[users.length - 1].querySelectorAll('p')].map((p) => ({
            t: p.textContent.slice(0, 30),
            hidden: getComputedStyle(p).display === 'none'
          }))
        : null
    });
  })()`);
  console.log('   结果:', after);

  console.log('\n--- 插件日志 ---');
  const logs = c.consoleLogs.filter((l) => l.includes('[Irodori]'));
  if (!logs.length) console.log('(没有抓到 [Irodori] 日志)');
  logs.forEach((l) => console.log('  ' + l.slice(0, 220)));

  ws.close();
})().catch((err) => {
  console.error('失败:', err.message);
  process.exit(1);
});
