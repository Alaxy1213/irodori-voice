/**
 * 计费 / 思考开关 / 重新生成 / 编辑重发 自测。
 *   node tools/test-billing.js
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const chat = fs.readFileSync(path.join(root, 'chat.js'), 'utf8');
const bg = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const ph = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const ps = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');

let fails = 0;
const ok = (name, cond) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) fails += 1;
};

globalThis.IrodoriProtocol = null;
require(path.join(root, 'protocol.js'));
const C = new Function('globalThis', chat + '\nreturn globalThis.IrodoriChat;')({ IrodoriProtocol: globalThis.IrodoriProtocol });

// 1) 峰谷判断（北京时间）
ok('高峰·周三 10:00', C.isDeepSeekPeak(new Date('2026-12-23T02:00:00Z')) === true);  // 北京 10:00
ok('高峰·周三 15:00', C.isDeepSeekPeak(new Date('2026-12-23T07:00:00Z')) === true);  // 北京 15:00
ok('空闲·周三 13:00 午休', C.isDeepSeekPeak(new Date('2026-12-23T05:00:00Z')) === false); // 北京 13:00
ok('空闲·周三 20:00', C.isDeepSeekPeak(new Date('2026-12-23T12:00:00Z')) === false); // 北京 20:00
ok('空闲·周六 10:00（周末）', C.isDeepSeekPeak(new Date('2026-12-26T02:00:00Z')) === false);
ok('空闲·法定节假日 10-01 10:00', C.isDeepSeekPeak(new Date('2026-10-01T02:00:00Z')) === false);
ok('峰谷文案含空闲/高峰', /空闲时段|高峰时段/.test(C.peakStatusText(new Date())));

// 2) 定价与费用计算（2026-08-17 生效价格）
ok('flash 高峰输出 8 元/百万', C.DEEPSEEK_PRICING.flash.output.peak === 8);
ok('flash 空闲输出 4 元/百万（半价）', C.DEEPSEEK_PRICING.flash.output.off === 4);
ok('pro 高峰输出 27 元/百万', C.DEEPSEEK_PRICING.pro.output.peak === 27);
const usage = { prompt_tokens: 1000000, completion_tokens: 1000000, total_tokens: 2000000,
  prompt_tokens_details: { cached_tokens: 500000 } };
const peakBill = C.calcDeepSeekCost(usage, 'deepseek-flash', true);
// 高峰：缓存命中 50万×0.04 + 未命中 50万×2 + 输出 100万×8 = 20 + 1000 + 8000 = 9020元/百万... 但这里是 1M 量级
ok('高峰费用计算正确', Math.abs(peakBill.cost - (0.5*0.04 + 0.5*2 + 1*8)) < 1e-6);
const offBill = C.calcDeepSeekCost(usage, 'deepseek-flash', false);
ok('空闲费用为高峰一半', Math.abs(offBill.cost - peakBill.cost / 2) < 1e-6);
ok('缓存命中 token 被识别', offBill.cached === 500000 && offBill.miss === 500000);
const proBill = C.calcDeepSeekCost(usage, 'deepseek-v4-pro', true);
ok('pro 按 pro 价算', Math.abs(proBill.cost - (0.5*0.30 + 0.5*9 + 1*27)) < 1e-6);
ok('无 usage 返回 null', C.calcDeepSeekCost(null, 'deepseek-flash', true) === null);

// 3) 思考开关与 API 参数
const dsLlm = { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', temperature: 0.8, stream: true };
ok('识别 DeepSeek 官方端点', C.isDeepSeekLlm(dsLlm) === true);
ok('识别非 DeepSeek 端点', C.isDeepSeekLlm({ baseUrl: 'https://api.openai.com/v1' }) === false);

let capturedBody = null;
const makeApi = (thinking) => new Function(
  'globalThis', 'fetch',
  chat + '\nreturn globalThis.IrodoriChat;'
)({ IrodoriProtocol: globalThis.IrodoriProtocol }, async (url, opt) => {
  capturedBody = JSON.parse(opt.body);
  return {
    ok: true,
    json: async () => ({
      choices: [{ message: { content: '情绪描述：明るく\n台词：こんにちは\n翻译：你好\n语速：1.1', reasoning_content: '先想想…' } }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, prompt_tokens_details: { cached_tokens: 20 } }
    })
  };
});

(async () => {
  const apiOn = makeApi(true);
  const r1 = await apiOn.callLLM({
    llm: { ...dsLlm, thinking: true },
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: () => {}
  });
  ok('思考开→thinking.enabled', capturedBody.thinking.type === 'enabled');
  ok('思考开→不传 temperature', capturedBody.temperature === undefined);
  ok('思考开→流式带 include_usage', capturedBody.stream_options.include_usage === true);
  ok('返回 usage 与 reasoning', r1.usage.total_tokens === 150 && r1.reasoning === '先想想…');

  const apiOff = makeApi(false);
  await apiOff.callLLM({ llm: { ...dsLlm, thinking: false }, messages: [{ role: 'user', content: 'hi' }] });
  ok('思考关→thinking.disabled', capturedBody.thinking.type === 'disabled');
  ok('思考关→传 temperature', capturedBody.temperature === 0.8);

  const apiOther = makeApi(false);
  await apiOther.callLLM({ llm: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', temperature: 0.7 }, messages: [] });
  ok('非 DeepSeek 不传 thinking', capturedBody.thinking === undefined);

  // 4) 三种发送模式：background 截断逻辑 + UI 操作入口
  ok('background 支持 send/regenerate/edit',
    /msg\.type === 'chat:send' \|\| msg\.type === 'chat:regenerate' \|\| msg\.type === 'chat:edit'/.test(bg));
  ok('regenerate 截到 assistant 之前、不追加 user',
    /if \(msg\.type === 'chat:regenerate'\)[\s\S]{0,200}appendUser = false/.test(bg));
  ok('edit 截到 user 之前、追加编辑后文本',
    /if \(msg\.type === 'chat:edit'\)[\s\S]{0,160}appendUser = true/.test(bg));
  ok('消息记录保存 usage / bill / reasoning',
    /usage: usage \|\| null/.test(chat) && /bill: bill \|\| null/.test(chat) && /reasoning: reasoning \|\| ''/.test(chat));

  // 5) UI 元素
  ok('有思考开关（快速条 + LLM 栏）', /id="quickThink"/.test(ph) && /id="llmThinking"/.test(ph));
  ok('有计费条', /id="billbar"/.test(ph) && /id="billPeak"/.test(ph) && /id="billTotal"/.test(ph));
  ok('消息有重新生成/编辑/重播/思考过程',
    /重新生成/.test(ps) && /编辑重发/.test(ps) && /查看思考过程/.test(ps) && /重播/.test(ps));
  ok('本轮累计计费统计', /本轮 /.test(ps) && /cost \+= Number\(m\.bill\.cost\)/.test(ps));

  if (fails) { console.error(`\n${fails} 项失败`); process.exit(1); }
  console.log('\n全部通过：思考开关 + 峰谷计费 + 重新生成 + 编辑重发。');
})();
