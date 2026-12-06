/**
 * 在指定页面 target 里执行一段 JS，用来验证 content script 的注入情况。
 *   node tools/cdp-eval.js <port> <url片段> <表达式> [--file 表达式从文件读]
 */
const fs = require('fs');

const PORT = process.argv[2] || 9335;
const MATCH = process.argv[3] || 'gemini.google.com';
let EXPR = process.argv[4] || 'document.title';

const useFileIdx = process.argv.indexOf('--file');
if (useFileIdx > 0 && process.argv[useFileIdx + 1]) {
  EXPR = fs.readFileSync(process.argv[useFileIdx + 1], 'utf8');
}

async function main() {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const pages = targets.filter((t) => t.type === 'page' && (t.url || '').includes(MATCH));
  if (!pages.length) {
    console.error('没有匹配的页面。当前页面：');
    targets.filter((t) => t.type === 'page').forEach((t) => console.error(' ', t.url));
    process.exit(1);
  }
  const page = pages[pages.length - 1];
  console.log('页面:', page.url);

  const result = await new Promise((resolve, reject) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    const timer = setTimeout(() => reject(new Error('timeout')), 30000);
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression: EXPR, awaitPromise: true, returnByValue: true }
        })
      );
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.result && msg.result.exceptionDetails) {
        reject(new Error(JSON.stringify(msg.result.exceptionDetails, null, 2)));
      } else {
        resolve(msg.result && msg.result.result ? msg.result.result.value : null);
      }
    };
    ws.onerror = () => reject(new Error('ws error'));
  });

  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error('失败:', err.message);
  process.exit(1);
});
