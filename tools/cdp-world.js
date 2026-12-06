/**
 * 在扩展的 isolated world 里执行表达式（content script 就住在那儿）。
 *   node tools/cdp-world.js <port> <url片段> <表达式文件>
 */
const fs = require('fs');

const PORT = process.argv[2] || 9335;
const MATCH = process.argv[3] || 'gemini.google.com';
const EXPR_FILE = process.argv[4];
const EXPR = EXPR_FILE ? fs.readFileSync(EXPR_FILE, 'utf8') : 'document.title';

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const contexts = [];
    let targetCtx = null;
    let sent = false;

    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('timeout; contexts=' + JSON.stringify(contexts.map((c) => c.name))));
    }, 25000);

    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }));

    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);

      if (msg.method === 'Runtime.executionContextCreated') {
        const ctx = msg.params.context;
        contexts.push({ id: ctx.id, name: ctx.name, origin: ctx.origin });
        if (!targetCtx && /Irodori|chrome-extension/i.test(ctx.name || ctx.origin || '')) {
          targetCtx = ctx.id;
          if (!sent) {
            sent = true;
            setTimeout(() => {
              ws.send(
                JSON.stringify({
                  id: 2,
                  method: 'Runtime.evaluate',
                  params: {
                    expression: EXPR,
                    contextId: targetCtx,
                    awaitPromise: true,
                    returnByValue: true
                  }
                })
              );
            }, 300);
          }
        }
      }

      if (msg.id === 2) {
        clearTimeout(timer);
        ws.close();
        if (msg.result && msg.result.exceptionDetails) {
          reject(new Error(JSON.stringify(msg.result.exceptionDetails, null, 2)));
        } else {
          resolve(msg.result && msg.result.result ? msg.result.result.value : null);
        }
      }
    };

    ws.onerror = () => reject(new Error('ws error'));
  });
}

(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const pages = targets.filter((t) => t.type === 'page' && (t.url || '').includes(MATCH));
  if (!pages.length) {
    console.error('没有匹配页面');
    process.exit(1);
  }
  const page = pages[pages.length - 1];
  console.log('页面:', page.url);
  const result = await connect(page.webSocketDebuggerUrl);
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
})().catch((err) => {
  console.error('失败:', err.message);
  process.exit(1);
});
