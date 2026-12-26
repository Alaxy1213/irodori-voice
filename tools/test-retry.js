const fs=require('fs');
const bg=fs.readFileSync(require('path').join(__dirname, '..', 'background.js'),'utf8');
// 抽出 fetchJson 真身
const s=bg.indexOf('async function fetchJson(');
const e=bg.indexOf('/* ------------------------------------------------------------------- health */');
const body=bg.slice(s,e);
const fn=new Function('fetch','log','setTimeout', body+'\nreturn fetchJson;');
(async()=>{
  // 前两次 Failed to fetch，第三次成功
  let calls=0;
  const fakeFetch=async()=>{
    calls++;
    if(calls<3) throw new TypeError('Failed to fetch');
    return { ok:true, text: async()=>'{"ok":true}' };
  };
  const fj=fn(fakeFetch,()=>{},(r)=>setImmediate(r)); // 加速重试延时
  const res=await fj('http://127.0.0.1:7860/health',{},5000);
  const ok1 = res.data.ok===true && calls===3; console.log((ok1?'PASS ':'FAIL ')+'网络层重试后成功', '| 调用次数:', calls);
  // 4 次全失败应抛出
  calls=0;
  const failFetch=async()=>{ calls++; throw new TypeError('Failed to fetch'); };
  const fj2=fn(failFetch,()=>{},(r)=>setImmediate(r));
  let threw=false;
  try{ await fj2('http://127.0.0.1:7860/health',{},5000); }catch(e){ threw=/failed to fetch/i.test(e.message); }
  console.log((threw&&calls===4?'PASS ':'FAIL ')+'耗尽重试后抛错', '| 调用次数:', calls);
  // HTTP 500 不重试
  calls=0;
  const httpErr=async()=>{ calls++; return { ok:false, status:500, text: async()=>'err' }; };
  const fj3=fn(httpErr,()=>{},(r)=>setImmediate(r));
  await fj3('http://x',{},5000);
  console.log((calls===1?'PASS ':'FAIL ')+'HTTP 500 不重试');
  if(!(ok1 && threw && calls===1)) process.exit(1);

// 未捕获异常防护（避免扩展页挂「错误」红标）
const bgAll = fs.readFileSync(require('path').join(__dirname, '..', 'background.js'), 'utf8');
const sp = fs.readFileSync(require('path').join(__dirname, '..', 'sidepanel.js'), 'utf8');
const guards = [
  ['unhandledrejection 兜底', /addEventListener\('unhandledrejection'/.test(bgAll)],
  ['uncaught error 兜底', /addEventListener\('error'/.test(bgAll)],
  ['onInstalled 包 try', /onInstalled\.addListener\(async \(\) => \{[\s\S]{0,40}try/.test(bgAll)],
  ['chat:delta sendMessage 接住 reject', /chat:delta'[\s\S]{0,120}\.catch\(\(\) => \{\}\)/.test(bgAll)],
  ['sidepanel init 包 try', /async function init\(\) \{[\s\S]{0,20}try/.test(sp)]
];
for (const [name, ok] of guards) console.log((ok ? 'PASS ' : 'FAIL ') + name);
if (guards.some(([, ok]) => !ok)) process.exit(1);

// 备份与恢复
const ph = fs.readFileSync(require('path').join(__dirname, '..', 'sidepanel.html'), 'utf8');
const sp2 = fs.readFileSync(require('path').join(__dirname, '..', 'sidepanel.js'), 'utf8');
const backupChecks = [
  ['有导出/导入按钮与文件选择器', /id="btnExport"/.test(ph) && /id="btnImport"/.test(ph) && /id="importFile"/.test(ph)],
  ['导出含 settings 的完整 JSON', /settings: res\.settings/.test(sp2) && /irodori-voice-backup-/.test(sp2)],
  ['导入校验备份格式', /'llmProfiles' in patch \|\| 'chatHistory' in patch/.test(sp2)],
  ['导入后恢复 UI 与消息', /fillSettings\(\);[\s\S]{0,40}renderMessages\(\)/.test(sp2)]
];
for (const [name, ok] of backupChecks) console.log((ok ? 'PASS ' : 'FAIL ') + name);
if (backupChecks.some(([, ok]) => !ok)) process.exit(1);

})();
