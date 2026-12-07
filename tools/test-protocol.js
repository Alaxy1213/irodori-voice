/**
 * 协议解析自测：直接从 content.js 里抠出解析函数跑，保证测的是线上那份代码。
 *   node tools/test-protocol.js
 */
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
const start = src.indexOf('function stripMd');
const end = src.indexOf('/* --------------------------------------------------------------- 渲染中文 */');
if (start < 0 || end < 0) {
  console.error('找不到解析函数区段，content.js 结构改了？');
  process.exit(1);
}

const factory = new Function(
  src.slice(start, end) + '\nreturn { parseProtocol, grabTag, stripMd, parseLabeledLines };'
);
const { parseProtocol } = factory();

const cases = [
  {
    name: '标准三段式',
    input:
      '<caption_ja>明るく弾んだ声で、早口に、話す。</caption_ja>' +
      '<text_ja>指揮官、おかえりなさい！</text_ja>' +
      '<text_zh>指挥官，欢迎回来！</text_zh>',
    want: {
      caption: '明るく弾んだ声で、早口に、話す。',
      ja: '指揮官、おかえりなさい！',
      zh: '指挥官，欢迎回来！'
    }
  },
  {
    name: '带换行与缩进',
    input:
      '<caption_ja>\n  声を潜めて、囁くように、囁く。\n</caption_ja>\n' +
      '<text_ja>\n  ねえ、内緒の話をしていい？\n</text_ja>\n' +
      '<text_zh>\n  呐，能说个悄悄话吗？\n</text_zh>',
    want: {
      caption: '声を潜めて、囁くように、囁く。',
      ja: 'ねえ、内緒の話をしていい？',
      zh: '呐，能说个悄悄话吗？'
    }
  },
  {
    name: 'Markdown 包裹',
    input:
      '**<caption_ja>落ち着いた声で、淡々と、話す。</caption_ja>**\n' +
      '**<text_ja>今日はいい天気ですね。</text_ja>**\n' +
      '**<text_zh>今天天气真好呢。</text_zh>**',
    want: {
      caption: '落ち着いた声で、淡々と、話す。',
      ja: '今日はいい天気ですね。',
      zh: '今天天气真好呢。'
    }
  },
  {
    name: '行标写法',
    input: '情绪描述：小さな声で、語尾を消え入るように、話す。\n台词：ちょっと、恥ずかしいです……\n翻译：有、有点害羞呢……',
    want: {
      caption: '小さな声で、語尾を消え入るように、話す。',
      ja: 'ちょっと、恥ずかしいです……',
      zh: '有、有点害羞呢……'
    }
  },
  {
    name: '行标挤在一行（DeepSeek 实测：标签间只有空格）',
    input:
      '情绪描述: 明るく落ち着いた声で、ゆっくり話す。台词: こんにちは、お元気ですか。翻译: 你好，你好吗？',
    want: {
      caption: '明るく落ち着いた声で、ゆっくり話す。',
      ja: 'こんにちは、お元気ですか。',
      zh: '你好，你好吗？'
    }
  },
  {
    name: '行标 + Markdown 加粗（DeepSeek 常见）',
    input:
      '**情绪描述：**明るく弾んだ声で、早口に、話す。\n\n**台词：**おかえりなさい、指揮官。\n\n**翻译：**欢迎回来，指挥官。',
    want: {
      caption: '明るく弾んだ声で、早口に、話す。',
      ja: 'おかえりなさい、指揮官。',
      zh: '欢迎回来，指挥官。'
    }
  },
  {
    name: '行标 + 列表符号',
    input: '- 情绪描述：落ち着いた声で、淡々と、話す。\n- 台词：そうですか。\n- 翻译：是这样吗。',
    want: { caption: '落ち着いた声で、淡々と、話す。', ja: 'そうですか。', zh: '是这样吗。' }
  },
  {
    name: '英文标签',
    input:
      '<caption>落ち着いた声で、淡々と、話す。</caption>\n' +
      '<japanese>そうですか。</japanese>\n' +
      '<translation>是这样吗。</translation>',
    want: { caption: '落ち着いた声で、淡々と、話す。', ja: 'そうですか。', zh: '是这样吗。' }
  },
  {
    name: '漏了闭合标签（Gemini 真实踩到的情况）',
    input:
      '<caption_ja>落ち着いた声で、一定のテンポで、はっきりと発音する。<text_ja>これはテストです。</text_ja><text_zh>这是测试。</text_zh>',
    want: {
      caption: '落ち着いた声で、一定のテンポで、はっきりと発音する。',
      ja: 'これはテストです。',
      zh: '这是测试。'
    }
  },
  {
    name: '标签间有换行',
    input:
      '<caption_ja>\n小さな声で、語尾を消え入るように、話す。\n<text_ja>\nちょっと待ってください。\n</text_ja>\n<text_zh>\n请等一下。\n</text_zh>',
    want: {
      caption: '小さな声で、語尾を消え入るように、話す。',
      ja: 'ちょっと待ってください。',
      zh: '请等一下。'
    }
  },
  {
    name: '完全没按格式（兜底成中文）',
    input: '好的，我来解释一下这个问题。',
    want: { caption: '', ja: '', zh: '好的，我来解释一下这个问题。' }
  },
  {
    name: '标签版带语速 <speed>',
    input:
      '<caption_ja>明るく話す。</caption_ja>' +
      '<text_ja>こんにちは。</text_ja>' +
      '<text_zh>你好。</text_zh>' +
      '<speed>1.3</speed>',
    want: { caption: '明るく話す。', ja: 'こんにちは。', zh: '你好。' },
    wantSpeed: 1.3
  },
  {
    name: '行标版四行带语速',
    input: '情绪描述：明るく話す。\n台词：こんにちは。\n翻译：你好。\n语速：0.8',
    want: { caption: '明るく話す。', ja: 'こんにちは。', zh: '你好。' },
    wantSpeed: 0.8
  }
];

let failed = 0;
for (const c of cases) {
  const got = parseProtocol(c.input);
  const diffs = [];
  if (c.wantSpeed !== undefined && got.speed !== c.wantSpeed) {
    diffs.push(`  speed: 期望 ${c.wantSpeed} / 实际 ${got.speed}`);
  }
  for (const key of ['caption', 'ja', 'zh']) {
    if ((got[key] || '') !== (c.want[key] || '')) {
      diffs.push(`  ${key}: 期望 ${JSON.stringify(c.want[key])} / 实际 ${JSON.stringify(got[key])}`);
    }
  }
  if (diffs.length) {
    failed += 1;
    console.error(`✗ ${c.name}\n${diffs.join('\n')}`);
  } else {
    console.log(`✓ ${c.name}`);
  }
}

// 空输入不该炸
try {
  parseProtocol('');
  console.log('✓ 空输入不抛异常');
} catch (err) {
  failed += 1;
  console.error('✗ 空输入抛异常：' + err.message);
}

console.log(failed ? `\n${failed} 个用例失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
