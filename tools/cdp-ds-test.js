/**
 * DeepSeek 发送链路测试：往 textarea 里打字 + 真实 Enter，看提示词有没有被追加、
 * 发送按钮有没有被点到。
 *   node tools/cdp-ds-test.js <port>
 */
const PORT = process.argv[2] || 9339;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.logs = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === 'Runtime.consoleAPICalled') {
        this.logs.push(
          (msg.params.args || []).map((a) => (a.value !== undefined ? a.value : a.description || '')).join(' ')
        );
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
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
      }, 30000);
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails).slice(0, 500));
    return res.result.value;
  }
}

(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const page = targets.find((t) => t.type === 'page' && (t.url || '').includes('deepseek.com'));
  if (!page) throw new Error('没有 deepseek 页面');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  const c = new CDP(ws);
  await c.send('Runtime.enable');
  // 关键：页面不在前台时 Input.dispatchKeyEvent 不会派发，必须先把它带到前台
  await c.send('Page.enable').catch(() => {});
  await c.send('Page.bringToFront').catch(() => {});
  await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});

  console.log('1) 聚焦 textarea');
  console.log('   ', await c.eval(`(() => {
    const ta = document.querySelector('textarea');
    if (!ta) return 'no textarea';
    ta.focus();
    return ta.id + ' visible=' + (ta.offsetParent !== null);
  })()`));

  console.log('2) 输入文字');
  await c.send('Input.insertText', { text: '你好呀，用一句话跟我打个招呼吧' });
  await sleep(300);
  console.log('   value:', JSON.stringify(await c.eval(`document.querySelector('textarea').value`)));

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

  await sleep(2500);

  const after = await c.eval(`JSON.stringify({
    value: document.querySelector('textarea').value,
    hasMark: document.querySelector('textarea').value.includes('⟦VOICE⟧'),
    clicked: window.__dsClicked || 0
  })`);
  console.log('4) 结果:', after);

  console.log('\n--- 插件日志 ---');
  const logs = c.logs.filter((l) => l.includes('[Irodori]'));
  if (!logs.length) console.log('(没有抓到)');
  logs.forEach((l) => console.log('  ' + l.slice(0, 200)));

  ws.close();
})().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
