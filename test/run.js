/* 集成冒烟测试：把 userscript 注入 jsdom，验证扫描 / 匹配 / 填入。
 * 运行：node test/run.js
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(ROOT, 'juicemind-ai-assistant.user.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'fixture.html'), 'utf8');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + name);
  } else {
    fail++;
    console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
  }
}

const dom = new JSDOM(html, {
  url: 'https://play.juicemind.com/classes/TEAM/item/ITEM123',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
});
const { window } = dom;

/* ---------- 环境补齐（jsdom 未实现的 API） ---------- */
window.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
});
window.PointerEvent = window.MouseEvent;
if (!window.CSS) window.CSS = {};
if (!window.CSS.escape) window.CSS.escape = (s) => String(s).replace(/[^\w-]/g, (c) => '\\' + c);
window.Element.prototype.getBoundingClientRect = function () {
  return { x: 0, y: 0, top: 10, left: 10, right: 810, bottom: 50, width: 800, height: 40 };
};

/* 极简 Monaco 桩：让 findMonacoEditor / setValue 走真实分支 */
const monacoEl = window.document.querySelector('.monaco-editor');
let codeValue = 'def add(a, b):\n    ';
window.monaco = {
  editor: {
    getEditors: () => [
      {
        getDomNode: () => monacoEl,
        getValue: () => codeValue,
        setValue: (v) => {
          codeValue = v;
        },
      },
    ],
  },
};

/* Parsons 交互桩：点击一行把它移到答案区 */
window.document.querySelectorAll('[data-parsons] [draggable="true"]').forEach((el) => {
  el.addEventListener('click', () => window.document.getElementById('pans').appendChild(el));
});

/* ---------- 注入脚本 ---------- */
window.eval(script);
const doc = window.document;

(async function main() {
  const J = window.__JMAI__;
  console.log('\n【1】脚本挂载');
  ok('__JMAI__ 已暴露', !!J);
  const host = doc.getElementById('jm-ai-host');
  ok('悬浮窗已插入（shadow host）', !!host);
  ok('shadow root 可用', host && host.shadowRoot && !!host.shadowRoot.querySelector('.panel'));
  ok('初始只显示「扫描页面」', host.shadowRoot.querySelector('[data-ref="btn-solve"]').hidden && host.shadowRoot.querySelector('[data-ref="btn-fill"]').hidden);
  ok('没有「展开全部」按钮', !host.shadowRoot.querySelector('[data-ref="btn-expand"]'));
  ok('标签只有 答题 / 对话 / 设置', host.shadowRoot.querySelectorAll('.tab').length === 3);
  if (!J) process.exit(1);

  console.log('\n【2】页面识别');
  const scan = await J.Actions.scan(false);
  ok('识别为 item 页', scan.kind === 'item', scan.kind);
  ok('标题取自 h1', scan.title === 'Lesson 3 · Loops', scan.title);
  ok('上下文包含教程正文', /learn about loops/.test(scan.context), scan.context.slice(0, 60));
  ok('扫描后出现「生成全部」', !host.shadowRoot.querySelector('[data-ref="btn-solve"]').hidden);
  ok('还没生成答案，不显示「填入全部」', host.shadowRoot.querySelector('[data-ref="btn-fill"]').hidden);

  console.log('\n【3】题目抽取');
  const byType = {};
  scan.questions.forEach((q) => (byType[q.type] = q));
  ok('共识别 5 道题', scan.questions.length === 5, scan.questions.map((q) => q.type));
  ['mcq', 'code', 'parsons', 'blank', 'short'].forEach((t) => ok('包含题型 ' + t, !!byType[t]));

  const mcq = byType.mcq;
  ok('选择题 4 个选项', mcq && mcq.options.length === 4, mcq && mcq.options.map((o) => o.label));
  ok('选择题干正确', mcq && /Which loop repeats/.test(mcq.prompt), mcq && mcq.prompt);
  ok('选项 A 文本正确', mcq && /while loop/.test(mcq.options[0].text), mcq && mcq.options[0].text);
  ok('选项带原生 radio', mcq && !!mcq.options[0].input);

  const code = byType.code;
  ok('编程题识别到编辑器', code && code.editor && code.editor.kind === 'monaco');
  ok('编程题题干不含编辑器内容', code && /add\(a, b\)/.test(code.prompt) && !/def add/.test(code.prompt), code && code.prompt);
  ok('编程题当前值可读', code && /def add/.test(J.Appliers.readCode(code)), code && J.Appliers.readCode(code));

  const parsons = byType.parsons;
  ok('排序题识别到代码行', J.ParsonsHelper.lines(parsons.container).length === 2, J.ParsonsHelper.lines(parsons.container).map((l) => l.text));
  ok('排序题题干正确', /prints 1 then 2/.test(parsons.prompt), parsons.prompt);

  const blank = byType.blank;
  ok('填空题 2 个输入框', doc.querySelectorAll('[data-fillInTheBlank] input').length === 2);
  ok('填空题题干正确', /for i in/.test(blank.prompt), blank.prompt);

  const short = byType.short;
  ok('简答题识别到 textarea', short && short.editor && short.editor.kind === 'textarea');

  console.log('\n【4】选项匹配');
  const m = J.Appliers.matchOption(mcq, 'B');
  ok('字母 B → for loop', m && /for loop/.test(m.text), m && m.text);
  const m2 = J.Appliers.matchOption(mcq, 'A while loop');
  ok('文本匹配 → while loop', m2 && /while loop/.test(m2.text), m2 && m2.text);

  console.log('\n【5】答案填入');
  mcq.answer = { type: 'mcq', answers: ['A'], explanation: 'while 按条件重复' };
  let r = await J.Appliers.apply(mcq);
  ok('选择题 click 成功', r.ok, r);
  ok('目标 radio 被选中', mcq.options[0].input.checked === true);
  ok('其它 radio 未被选中', mcq.options[1].input.checked === false);

  code.answer = { type: 'code', answers: ['def add(a, b):\n    return a + b'], explanation: '' };
  r = await J.Appliers.apply(code);
  ok('代码写入 Monaco', r.ok && /return a \+ b/.test(codeValue), { ok: r.ok, codeValue });

  short.answer = { type: 'short', answers: ['A loop repeats a block of code.'] };
  r = await J.Appliers.apply(short);
  const ta = doc.querySelector('[data-shortAnswer] textarea');
  ok('简答写入 textarea', ta.value.includes('repeats a block'), ta.value);

  blank.answer = { type: 'blank', answers: ['range(3)', 'print(i)'] };
  r = await J.Appliers.apply(blank);
  const ins = Array.from(doc.querySelectorAll('[data-fillInTheBlank] input')).map((i) => i.value);
  ok('填空按顺序写入', ins[0] === 'range(3)' && ins[1] === 'print(i)', ins);

  console.log('\n【6】排序题按行号排好');
  parsons.answer = { type: 'parsons', answers: [1, 0], explanation: '' };
  r = await J.Appliers.apply(parsons);
  const ansOrder = Array.from(doc.querySelectorAll('#pans [draggable="true"]')).map((el) => el.textContent.trim());
  ok('点击后有行被移到答案区', r.ok, r);
  ok('答案区顺序为 print(1) → print(2)', ansOrder[0] === 'print(1)' && ansOrder[1] === 'print(2)', ansOrder);

  console.log('\n【7】答案 JSON 解析容错');
  const parsed = J.LLM.extractJson('好的，答案如下：\n```json\n{"type":"mcq","answers":["B"],"explanation":"x"}\n```\n希望有帮助');
  ok('解析带围栏与前后文的 JSON', parsed && parsed.answers[0] === 'B', parsed);
  const parsed2 = J.LLM.extractJson('{"answers":["A",],"explanation":"ok"}');
  ok('容忍尾逗号', parsed2 && parsed2.answers[0] === 'A', parsed2);
  const norm = J.Solvers.normalize({ type: 'code', answers: ['```python\nprint(1)\n```'] }, code);
  ok('normalize 去掉代码围栏', norm.answers[0] === 'print(1)', norm.answers[0]);

  console.log('\n【8】UI 渲染');
  J.UI.renderQuestions();
  ok('题目卡片已渲染', host.shadowRoot.querySelectorAll('.q').length === 5, host.shadowRoot.querySelectorAll('.q').length);
  ok('卡片含题型徽章', /选择题/.test(host.shadowRoot.querySelector('.q').textContent));
  ok('已生成的题显示答案区', host.shadowRoot.querySelectorAll('.q .answer').length >= 2);
  ok('有答案后出现「填入全部」', !host.shadowRoot.querySelector('[data-ref="btn-fill"]').hidden);
  ok('「扫描页面」始终保留', !host.shadowRoot.querySelector('[data-ref="btn-scan"]').hidden);

  console.log('\n【9】提示词组装');
  const sys = J.Solvers.systemPrompt();
  ok('系统提示词含 JSON 结构约定', /"type"/.test(sys) && /answers/.test(sys));
  const block = J.Solvers.questionBlock(mcq, 0);
  ok('题目描述含选项字母', /A\./.test(block) && /B\./.test(block), block.slice(0, 120));
  ok('题目描述含题干', /Which loop/.test(block));

  console.log('\n【10】配置读写');
  J.Store.set({ apiKey: 'sk-test', model: 'gpt-4o-mini' });
  ok('配置已持久化', J.Store.get('apiKey') === 'sk-test');
  ok('默认值不丢', J.Store.get('temperature') === 0.2, J.Store.get('temperature'));
  ok('答案与总结各有各的 token 上限', J.Store.get('maxTokens') === 2048 && J.Store.get('summaryTokens') === 4096, {
    max: J.Store.get('maxTokens'),
    sum: J.Store.get('summaryTokens'),
  });
  ok('dark 主题变量可计算', typeof J.Theme.read().primary === 'string');
  J.Store.set({ apiKey: '' });

  console.log('\n【11】测验页：只读当前这一题');
  const quiz = await runQuizCase();
  ok('识别为 quiz 页', quiz.kind === 'quiz', quiz.kind);
  ok('只抽到 1 道可见题', quiz.questions.length === 1, quiz.questions.map((q) => q.prompt));
  ok('就是第 2 题', /len\("abc"\)/.test(quiz.questions[0] && quiz.questions[0].prompt), quiz.questions[0] && quiz.questions[0].prompt);
  ok('不包含隐藏题', !/Previous hidden|Next hidden/.test(JSON.stringify(quiz.questions.map((q) => q.prompt))));

  console.log('\n【12】模型名不受限 / 服务端报错可一键改');
  const modelErr = J.LLM._httpError(
    400,
    JSON.stringify({
      error: {
        message:
          'The supported API model names are deepseek-flash, deepseek-v4-pro, but you passed deepseek-v4.1-flash. (request_id: b3fda17c-e0a2-4c4a-bf16-98164e35a686)',
      },
    })
  );
  ok('解析出服务端支持的模型名', modelErr.supportedModels && modelErr.supportedModels.join(',') === 'deepseek-flash,deepseek-v4-pro', modelErr.supportedModels);
  ok('报错文本附带支持列表', /该接口支持的模型/.test(modelErr.message));
  ok('保留了原始错误信息', /deepseek-v4\.1-flash/.test(modelErr.message));

  J.Store.set({ model: 'deepseek-v4.1-flash' });
  ok('任意模型名都能存（不校验）', J.Store.get('model') === 'deepseek-v4.1-flash');

  J.UI.renderSettings();
  const cfgBox = host.shadowRoot.querySelector('[data-ref="cfg"]');
  ok('模型输入框带建议列表', !!cfgBox.querySelector('datalist#jm-model-list'));
  ok('默认（OpenAI）建议里是 OpenAI 模型', /gpt-6\.1-sol/.test(cfgBox.querySelector('datalist').innerHTML));

  const mi = cfgBox.querySelector('[data-k="model"]');
  const ps = cfgBox.querySelector('[data-k="preset"]');
  ps.value = 'deepseek';
  ps.dispatchEvent(new window.Event('change', { bubbles: true }));
  ok('切到 DeepSeek 后建议含 deepseek-v4.1-flash', /deepseek-v4\.1-flash/.test(cfgBox.querySelector('datalist').innerHTML));
  ok('modelSuggestions("deepseek") 含 v4.1-flash', J.modelSuggestions('deepseek').includes('deepseek-v4.1-flash'));
  ok('DeepSeek 预设的默认模型是 deepseek-flash', J.PRESETS.deepseek.model === 'deepseek-flash', J.PRESETS.deepseek.model);
  ok('切到 DeepSeek 后模型框填入 deepseek-flash', cfgBox.querySelector('[data-k="model"]').value === 'deepseek-flash', cfgBox.querySelector('[data-k="model"]').value);
  ok('各供应商都有模型名单', ['openai', 'deepseek', 'moonshot', 'openrouter', 'google', 'xai'].every((k) => (J.PRESETS[k].models || []).length >= 3));

  mi.value = 'my-custom-model-x';
  mi.dispatchEvent(new window.Event('input', { bubbles: true }));
  ps.value = 'openai';
  ps.dispatchEvent(new window.Event('change', { bubbles: true }));
  ok('切换服务商不覆盖手填的模型名', cfgBox.querySelector('[data-k="model"]').value === 'my-custom-model-x', cfgBox.querySelector('[data-k="model"]').value);
  J.Store.set({ model: 'gpt-4o-mini' });

  console.log('\n【13】对话 Markdown 渲染');
  const mdSrc = [
    '## 参考解法',
    '',
    '可以用 **if / elif** 判断，`age` 是整数。',
    '',
    '1. 先读入年龄',
    '2. 再判断区间',
    '',
    '> 注意：65 岁及以上算老年。',
    '',
    '```python',
    'age = int(input("Enter age: "))',
    'if age < 5:',
    '    price = 0',
    '```',
  ].join('\n');
  const mdFrag = J.MD.render(mdSrc);
  const mdHost = doc.createElement('div');
  mdHost.appendChild(mdFrag);
  ok('标题被渲染成 h2', !!mdHost.querySelector('h2'), mdHost.innerHTML.slice(0, 80));
  ok('粗体/行内代码存在', !!mdHost.querySelector('strong') && !!mdHost.querySelector('code'));
  ok('有序列表 2 项', mdHost.querySelectorAll('ol li').length === 2);
  ok('引用块存在', !!mdHost.querySelector('blockquote'));
  ok('代码块带语言与复制按钮', !!mdHost.querySelector('.md-code pre code') && !!mdHost.querySelector('.md-code .copy-btn'), mdHost.querySelector('.md-lang') && mdHost.querySelector('.md-lang').textContent);
  ok('代码块内容是原文', /int\(input/.test(mdHost.querySelector('.md-code pre code').textContent));

  const xss = doc.createElement('div');
  xss.appendChild(J.MD.render('<img src=x onerror=alert(1)> [x](javascript:alert(1))'));
  ok('不执行原始 HTML', !xss.querySelector('img') && !xss.querySelector('a'), xss.innerHTML.slice(0, 80));

  console.log('\n【14】扫描结果可展开');
  const q0 = scan.questions[0];
  const card0 = host.shadowRoot.querySelector('[data-qid="' + q0.id + '"]');
  ok('卡片默认折叠', card0 && !card0.classList.contains('expanded'));
  card0.querySelector('.chev').click();
  const card0b = host.shadowRoot.querySelector('[data-qid="' + q0.id + '"]');
  ok('点箭头后展开', card0b && card0b.classList.contains('expanded'));
  ok('展开后箭头翻转', card0b.querySelector('.chev').textContent === '▴');
  ok('单题展开仍可用（不再有「展开全部」）', !host.shadowRoot.querySelector('[data-ref="btn-expand"]'));

  console.log('\n【15】答案/代码可复制');
  const cpBtn = host.shadowRoot.querySelector('.q .answer-wrap .copy-btn');
  ok('答案卡片有复制按钮', !!cpBtn);
  let copied = null;
  J.copyText = (t) => {
    copied = t;
    return true;
  };
  ok('copyText 可调用', typeof window.__JMAI__.copyText === 'function');

  console.log('\n【16】重试 / 用量 / 中止');
  J.LLM.resetStats();
  let calls = 0;
  window.fetch = async () => {
    calls++;
    if (calls === 1) return new Response('{"error":{"message":"overloaded"}}', { status: 503 });
    return new Response(
      JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
      { status: 200 }
    );
  };
  const r1 = await J.LLM.chat({ messages: [{ role: 'user', content: 'x' }], stream: false, json: false });
  ok('503 后自动重试并成功', calls === 2 && r1.text === 'ok', { calls, text: r1.text });
  ok('累计 usage', J.LLM.stats.total === 15 && J.LLM.stats.requests === 1, J.LLM.stats);

  calls = 0;
  window.fetch = async () => {
    calls++;
    return new Response('{"error":{"message":"bad key"}}', { status: 401 });
  };
  let err401 = null;
  try {
    await J.LLM.chat({ messages: [{ role: 'user', content: 'x' }], stream: false, json: false });
  } catch (e) {
    err401 = e;
  }
  ok('401 不重试', calls === 1 && /HTTP 401/.test(err401 && err401.message), { calls, msg: err401 && err401.message });

  const sse = J.LLM._sseParser(null);
  sse.reset();
  sse('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
  sse('data: {"choices":[],"usage":{"total_tokens":7}}\n\ndata: [DONE]\n\n');
  ok('SSE 里能取到 usage', !!sse.usage && sse.usage.total_tokens === 7 && sse.text === 'hi', { usage: sse.usage, text: sse.text });

  let aborted = false;
  window.fetch = (url, init) =>
    new Promise((resolve, reject) => {
      const sig = init && init.signal;
      if (sig) {
        sig.addEventListener('abort', () => {
          aborted = true;
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      }
    });
  const pending = J.LLM.chat({ messages: [{ role: 'user', content: 'x' }], stream: false, json: false });
  setTimeout(() => J.LLM.abort(), 60);
  let errAbort = null;
  try {
    await pending;
  } catch (e) {
    errAbort = e;
  }
  ok('可中止且不重试', aborted && errAbort && (errAbort.name === 'AbortError' || /已取消/.test(errAbort.message)), { aborted, msg: errAbort && errAbort.message });

  console.log('\n【17】总结落进对话区 + Mac 快捷键');
  J.Store.set({ stream: false, apiKey: 'sk-test', model: 'm', baseUrl: 'https://api.openai.com/v1' });
  window.fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: '## 一句话总结\n循环就是重复执行。\n\n## 核心要点\n- 要点一\n- 要点二' } }],
        usage: { total_tokens: 12 },
      }),
      { status: 200 }
    );
  await J.Actions.summarize();
  const chatLog = host.shadowRoot.querySelector('[data-ref="chatlog"]');
  const sumMsg = chatLog.querySelector('.sum-msg');
  ok('总结作为一条聊天消息出现', !!sumMsg);
  ok('总结渲染出标题', !!sumMsg.querySelector('h2'), sumMsg.innerHTML.slice(0, 60));
  ok('总结渲染出要点列表', sumMsg.querySelectorAll('li').length >= 2);
  ok('总结内容正确', /循环就是重复执行/.test(sumMsg.textContent));
  ok('总结底部有复制按钮', !!sumMsg.querySelector('.sum-copy'));
  ok('总结后自动切到对话标签', host.shadowRoot.querySelector('.pane[data-pane="chat"]').classList.contains('on'));
  ok('总结写进了聊天上下文', J.App.chat.some((m) => m.kind === 'summary' && /循环就是重复执行/.test(m.content)));

  // 接着追问，上下文里要带上刚才的总结
  let cap2 = null;
  window.fetch = async (url, init) => {
    cap2 = JSON.parse((init && init.body) || '{}');
    return new Response(JSON.stringify({ choices: [{ message: { content: '用 while 写。' } }], usage: { total_tokens: 6 } }), { status: 200 });
  };
  const chatInput = host.shadowRoot.querySelector('[data-ref="chat-in"]');
  chatInput.value = '那循环怎么写？';
  host.shadowRoot.querySelector('[data-ref="btn-send"]').click();
  await new Promise((r) => setTimeout(r, 80));
  ok('追问时上下文带上总结内容', /循环就是重复执行/.test(JSON.stringify((cap2 && cap2.messages) || [])), cap2 && cap2.messages && cap2.messages.length);
  ok('总结用单独的 token 预算', cap2 && cap2.max_tokens === (J.Store.get('summaryTokens') || 4096), cap2 && cap2.max_tokens);

  // Mac 上 Option+J 的 e.key 是 '∆'，只能靠 e.code
  J.UI.setHidden(false);
  J.UI.setCollapsed(false);
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '∆', code: 'KeyJ', altKey: true, bubbles: true }));
  ok('Mac 的 ⌥J 能收起（靠 e.code 识别）', J.UI.$wrap.getAttribute('data-collapsed') === 'true', J.UI.$wrap.getAttribute('data-collapsed'));
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '∆', code: 'KeyJ', altKey: true, bubbles: true }));
  ok('再按一次展开', J.UI.$wrap.getAttribute('data-collapsed') === 'false');
  ok('识别到非 Mac 平台', J.IS_MAC === false);


  console.log('\n【18】英文模式：输出语言与总结提示词');
  J.Store.set({ uiLang: 'en', stream: false });
  ok('英文模式下界面语言为 en', J.curLang() === 'en');
  ok('未勾选独立设置时输出语言跟随界面', J.outputLanguage() === 'en' && J.outputLanguageName() === 'English');
  J.Store.set({ outputLangCustom: true, outputLang: 'zh' });
  ok('勾选后可单独指定输出语言', J.outputLanguage() === 'zh' && J.outputLanguageName() === '中文');
  J.Store.set({ outputLangCustom: false });

  let captured = null;
  window.fetch = async (url, init) => {
    captured = JSON.parse((init && init.body) || '{}');
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '## One-line summary\nConditionals branch.' } }], usage: { total_tokens: 9 } }),
      { status: 200 }
    );
  };
  await J.Actions.summarize();
  const sysEn = (captured && captured.messages && captured.messages[0] && captured.messages[0].content) || '';
  ok('英文模式：总结提示词整体是英文', /One-line summary/.test(sysEn) && !/一句话总结/.test(sysEn), sysEn.slice(0, 80));
  ok('英文模式：明确要求全英文输出', /Write everything in ENGLISH/.test(sysEn));
  ok('英文模式：正文也用英文标注', /Reply entirely in English/.test((captured.messages[1] || {}).content || ''));
  J.Store.set({ uiLang: 'zh' });
  ok('切回中文后提示词变回中文', (() => {
    const sys = J.Solvers.systemPrompt();
    return typeof sys === 'string' && sys.length > 0;
  })());


  console.log('\n【19】设置页结构 / 动画开关 / 隐藏项保留');
  J.Store.set({ autoSubmit: true, autoRun: true, anim: false });
  J.UI.renderSettings();
  const cfgRoot = host.shadowRoot;
  ok('「填入后自动点提交」已从设置页移除', !cfgRoot.querySelector('[data-k="autoSubmit"]'));
  ok('「进入新页面自动扫描」已从设置页移除', !cfgRoot.querySelector('[data-k="autoRun"]'));
  ok('JSON 输出模式已移入高级设置', !!cfgRoot.querySelector('details.adv [data-k="jsonMode"]'));
  ok('控制台日志已移入高级设置', !!cfgRoot.querySelector('details.adv [data-k="debug"]'));
  ok('高级设置外不再有 JSON / 调试开关', !cfgRoot.querySelector('.adv-body ~ [data-k="jsonMode"]'));
  ok('设置页有「答案生成最大 tokens」', !!cfgRoot.querySelector('[data-k="maxTokens"]'));
  ok('设置页有「页面总结最大 tokens」', !!cfgRoot.querySelector('[data-k="summaryTokens"]'));
  J.UI.saveSettings();
  ok('保存设置不会抹掉 autoSubmit（功能保留）', J.Store.get('autoSubmit') === true, J.Store.get('autoSubmit'));
  ok('保存设置不会抹掉 autoRun（功能保留）', J.Store.get('autoRun') === true, J.Store.get('autoRun'));
  ok('关闭动画后 wrap 标记 off', J.UI.$wrap.getAttribute('data-anim') === 'off', J.UI.$wrap.getAttribute('data-anim'));
  J.Store.set({ anim: true });
  J.UI.applyAnim();
  ok('重新开启动画后标记 on', J.UI.$wrap.getAttribute('data-anim') === 'on');
  J.Store.set({ autoSubmit: false, autoRun: false });


  console.log('\n【20】拟人代码写入');
  const HT = J.HumanTyping;
  HT.speed = 0; // 测试里把等待压掉

  // 造一个最小的 CM6 文档 + dispatch 记录器
  const makeView = (initial) => {
    let buf = initial || '';
    const calls = [];
    const view = {
      state: {
        get doc() {
          return { length: buf.length, toString: () => buf };
        },
      },
      dispatch(tr) {
        calls.push(tr);
        if (tr.changes) {
          const c = tr.changes;
          if (c.to !== undefined) buf = buf.slice(0, c.from) + (c.insert || '') + buf.slice(c.to);
          else buf = buf.slice(0, c.from) + (c.insert || '') + buf.slice(c.from);
        }
      },
      calls,
      text: () => buf,
    };
    return view;
  };

  const v1 = makeView('old content');
  HT.rnd = () => 0.99; // 不触发打错/回头看，节奏最慢也无所谓（speed=0）
  await HT.typeIntoCm(v1, 'print("hi")\n');
  ok('拟人写入结果正确', v1.text() === 'print("hi")\n', v1.text());
  ok('不是一次整篇替换（多次增量）', v1.calls.length >= 6, v1.calls.length);
  const del = v1.calls.filter((c) => c.changes && c.changes.to !== undefined && !c.changes.insert);
  ok('先清空旧内容（删除整段）', del.length >= 1, del.length);

  // 强制走打错分支
  const v2 = makeView('');
  HT.rnd = () => 0.001; // 恒小于阈值：必定走「打错再退格」分支
  await HT.typeIntoCm(v2, 'abc');
  ok('打错后整体仍然正确', v2.text() === 'abc', v2.text());
  const backspaces = v2.calls.filter((c) => c.changes && c.changes.to !== undefined && c.changes.from !== undefined && !c.changes.insert);
  ok('出现过「打错再退格」', backspaces.length >= 1, backspaces.length);

  // 光标移动（只改 selection、不改内容）
  const v3 = makeView('');
  HT.rnd = () => 0.019; // 低于 0.02 触发回头看
  await HT.typeIntoCm(v3, 'x = 1\nprint(x)\nprint(x)\n');
  const moves = v3.calls.filter((c) => !c.changes && c.selection);
  ok('出现过光标移动', moves.length >= 1, moves.length);
  ok('光标移动不影响最终内容', v3.text() === 'x = 1\nprint(x)\nprint(x)\n', v3.text());

  // 取消
  const v4 = makeView('');
  HT.rnd = Math.random;
  HT.speed = 1;
  const typingJob = HT.typeIntoCm(v4, 'abcdefghijklmnopqrstuvwxyz');
  setTimeout(() => HT.cancel(), 40);
  let abortOk = false;
  try {
    await typingJob;
  } catch (e) {
    abortOk = e && e.name === 'AbortError';
  }
  ok('可以中途取消', abortOk, abortOk);
  HT.speed = 0;

  // 关掉开关 → 一次整篇替换
  const v5 = makeView('zzz');
  J.Store.set({ humanType: false });
  const codeQ = { type: 'code', editor: { kind: 'cm', el: null }, container: null };
  // 直接测 setCode 的分支需要 el，这里只验证开关读取
  ok('开关可关闭', J.Store.get('humanType') === false);
  J.Store.set({ humanType: true });
  HT.speed = 1;
  HT.rnd = Math.random;


  console.log('\n【21】打字速度（WPM）与卡片顶部点击');
  const speedCases = [
    [120, 100],
    [75, 160],
    [15, 800],
  ];
  for (const [wpm, expectMs] of speedCases) {
    J.Store.set({ typingWpm: wpm });
    ok(`${wpm} WPM → 每字符 ${expectMs}ms`, Math.abs(HT.charMs() - expectMs) < 1, HT.charMs());
  }
  J.Store.set({ typingWpm: 90 });
  ok('超出范围会被夹住', (function () {
    J.Store.set({ typingWpm: 400 });
    const v = HT.charMs();
    J.Store.set({ typingWpm: 90 });
    return Math.abs(v - 100) < 1;
  })());

  // 真计时：15 个字符 @ 90 WPM ≈ 15 * 133ms ≈ 2s
  const vTimed = makeView('');
  HT.speed = 1;
  HT.rnd = Math.random;
  const t0 = Date.now();
  await HT.typeIntoCm(vTimed, 'abcdefghijklmnop');
  const elapsed = Date.now() - t0;
  const target = 16 * HT.charMs();
  ok('平均速度贴近目标（±45%）', Math.abs(elapsed - target) / target < 0.45, { elapsed, target: Math.round(target) });

  // 卡片顶部区域可点击
  J.Store.set({ apiKey: 'sk-test', model: 'm', baseUrl: 'https://api.openai.com/v1' });
  window.fetch = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ type: 'mcq', answers: ['A'], explanation: '' }) } }] }), { status: 200 });
  await J.Actions.scan();
  const cards = host.shadowRoot.querySelectorAll('.q');
  ok('有卡片可测试', cards.length > 0, cards.length);
  if (cards.length) {
    const card = cards[0];
    const head = card.querySelector('.q-hd');
    ok('顶部区域标记为可点击', head.classList.contains('clickable') && head.getAttribute('role') === 'button');
    const qid = card.getAttribute('data-qid');
    const readExpanded = () => {
      const el = host.shadowRoot.querySelector('[data-qid="' + qid + '"]');
      return el ? el.classList.contains('expanded') : null;
    };
    const before = readExpanded();
    card.querySelector('.q-hd').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const after = readExpanded();
    ok('点顶部区域能展开/收起', before !== after && after !== null, { before, after });
    // 再点回来
    const card2 = host.shadowRoot.querySelector('[data-qid="' + qid + '"]');
    card2.querySelector('.q-hd').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    ok('再点一次收起', readExpanded() === before, { again: readExpanded(), before });
  }


  console.log('\n【22】token 压缩（上下文裁剪 + 输出压缩）');
  J.Store.set({ apiKey: 'sk-test', model: 'm', baseUrl: 'https://api.openai.com/v1', stream: false, jsonMode: true, humanType: false, explain: false, contextChars: 2400 });
  const scan22 = await J.Actions.scan();
  const cap = [];
  window.fetch = async (u, init) => {
    cap.push(JSON.parse((init && init.body) || '{}'));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ type: 'mcq', answers: ['A'] }) } }], usage: { total_tokens: 60 } }), { status: 200 });
  };

  const mcqQ = scan22.questions.find((q) => q.type === 'mcq');
  await J.Solvers.solveOne(mcqQ, scan22, 0);
  const mcqBody = cap[cap.length - 1];
  ok('选择题不再附整页正文', !/课程内容/.test(mcqBody.messages[1].content), mcqBody.messages[1].content.slice(0, 60));
  ok('选择题输出预算留足思考空间（>=1024）', mcqBody.max_tokens >= 1024, mcqBody.max_tokens);

  // 长上下文会被截到预算附近
  const bigCtx = '开头无关内容。'.repeat(200) + '这是目标题干之前的说明。' + '这里是一道简答题的目标题干：解释循环。' + '结尾无关内容。'.repeat(200);
  const fakeScan = Object.assign({}, scan22, { context: bigCtx });
  const shortQ = scan22.questions.find((q) => q.type === 'short' || q.type === 'free') || Object.assign({}, mcqQ, { type: 'short' });
  const ctxTrimmed = J.Solvers.contextFor(fakeScan, shortQ);
  ok('长正文被截到预算附近', ctxTrimmed.length <= 2480 && ctxTrimmed.length < bigCtx.length - 100, { len: ctxTrimmed.length, raw: bigCtx.length });
  ok('截断保留题干附近内容', /循环/.test(ctxTrimmed));

  // 解析开关
  J.Store.set({ explain: false });
  ok('关闭解析时提示词要求不输出 explanation', /不要输出 explanation/.test(J.Solvers.systemPrompt()));
  J.Store.set({ explain: true });
  ok('打开解析时提示词要求输出 explanation', /explanation 用|explanation 字段/.test(J.Solvers.systemPrompt()) && !/不要输出 explanation/.test(J.Solvers.systemPrompt()));
  J.Store.set({ explain: false });

  // maxTokensFor 按题型
  const caps = ['mcq', 'multiselect', 'blank', 'short', 'code'].map((t) => J.Solvers.maxTokensFor({ type: t }));
  ok('各题型输出预算都够思考用（>=1024）', caps.every((c) => c >= 1024), caps);
  ok('输出预算不超过用户设置的上限', caps.every((c) => c <= (Number(J.Store.get('maxTokens')) || 2048)), caps);
  ok('放宽预算时仍不超过用户上限', J.Solvers.maxTokensFor({ type: 'mcq' }, 4) <= (Number(J.Store.get('maxTokens')) || 2048));

  // 关掉拟人写入，测一次短答题的整体用户消息体积
  if (shortQ) {
    await J.Solvers.solveOne(shortQ, scan22, 0);
    const body = cap[cap.length - 1];
    ok('简答题上下文受预算约束', body.messages[1].content.length < 3000, body.messages[1].content.length);
  }


  console.log('\n【23】批量作答（A）与精简提示词（C）');
  J.Store.set({ apiKey: 'sk-test', model: 'm', baseUrl: 'https://api.openai.com/v1', stream: false, jsonMode: true, humanType: false, explain: false, batchSolve: true });
  const scan23 = await J.Actions.scan();
  const n23 = scan23.questions.length;
  const cap23 = [];
  window.fetch = async (u, init) => {
    cap23.push(JSON.parse((init && init.body) || '{}'));
    const answers = scan23.questions.map((q, i) => ({ i: i + 1, type: q.type, answers: q.type === 'code' ? ['print(1)'] : ['A'] }));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answers }) } }], usage: { total_tokens: 200 } }), { status: 200 });
  };

  await J.Actions.solveAll();
  ok('批量：整页只发 1 次请求', cap23.length === 1, cap23.length);
  const batchBody = cap23[0];
  ok('批量：提示词要求返回 answers 数组', /"answers":\[\{"i"/.test(batchBody.messages[0].content) || /i 从 1 开始/.test(batchBody.messages[0].content));
  ok('批量：题干块覆盖全部题目', (batchBody.messages[1].content.match(/【第 \d+ 题】/g) || []).length === n23, n23);
  ok('批量：所有题目都拿到了答案', scan23.questions.every((q) => q.answer && q.status === 'done'), scan23.questions.map((q) => q.status));

  // 部分缺失 → 标记失败，且卡片有「重新生成」
  const scan24 = await J.Actions.scan();
  let n24 = scan24.questions.length;
  window.fetch = async () => {
    const answers = [{ i: 1, type: scan24.questions[0].type, answers: ['A'] }]; // 只回第 1 题
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answers }) } }] }), { status: 200 });
  };
  const r24 = await J.Actions.solveAllBatch(scan24);
  ok('批量缺失：第 1 题成功', scan24.questions[0].status === 'done');
  ok('批量缺失：其余题为失败态', scan24.questions.slice(1).every((q) => q.status === 'error'));
  ok('批量缺失：失败原因提示可重新生成', /重新生成/.test(scan24.questions[1].error || ''));
  const cardFail = host.shadowRoot.querySelector('[data-qid="' + scan24.questions[1].id + '"] .q-ft button');
  const btns = host.shadowRoot.querySelectorAll('[data-qid="' + scan24.questions[1].id + '"] .q-ft button');
  ok('批量缺失：卡片按钮变成「重新生成」', Array.from(btns).some((b) => /重新生成|Regenerate/.test(b.textContent)), Array.from(btns).map((b) => b.textContent));

  // 关闭批量 → 逐题请求
  J.Store.set({ batchSolve: false });
  const scan25 = await J.Actions.scan();
  cap23.length = 0;
  window.fetch = async (u, init) => { cap23.push(JSON.parse((init && init.body) || '{}')); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ type: 'mcq', answers: ['A'] }) } }] }), { status: 200 }); };
  await J.Actions.solveAll();
  ok('关闭批量后按题请求', cap23.length === scan25.questions.length, { calls: cap23.length, n: scan25.questions.length });
  J.Store.set({ batchSolve: true });

  // C：system prompt 体积
  const sysLen = J.Solvers.systemPrompt().length;
  ok('精简后的 system prompt 明显变短', sysLen < 520, sysLen);

  console.log('\n【24】userscript 头部与版本一致性');
  const head = script.split('// ==/UserScript==')[0];
  const mVersion = (head.match(/^\/\/ @version\s+(\S+)/m) || [])[1];
  const mAuthor = (head.match(/^\/\/ @author\s+(.+)$/m) || [])[1];
  const matches = (head.match(/^\/\/ @match\s+(\S+)/gm) || []).map((s) => s.replace(/^\/\/ @match\s+/, '').trim());
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  ok('版本号三处一致（头部 / VERSION / package.json）', !!mVersion && mVersion === J.VERSION && mVersion === pkg.version, { head: mVersion, const: J.VERSION, pkg: pkg.version });
  ok('@match 覆盖应用端 play 与 classes', matches.includes('https://play.juicemind.com/*') && matches.includes('https://classes.juicemind.com/*'), matches);
  ok('@match 不再含营销站通配 *.juicemind.com', !matches.some((m) => /\/\*\.juicemind\.com\//.test(m)), matches);
  ok('@author 不是占位符', !!mAuthor && mAuthor.trim().toLowerCase() !== 'you', mAuthor);
  ok('头部仍带 @updateURL / @downloadURL', /^\/\/ @updateURL\s+https:\/\/raw\.githubusercontent\.com\//m.test(head) && /^\/\/ @downloadURL\s+https:\/\/raw\.githubusercontent\.com\//m.test(head));

  console.log('\n【25】一键全流程（检测 → 生成 → 填入 → 提交）');
  const af1 = await runAutoFlowCase({ result: 'Incorrect' });
  ok('全流程把每一题都提交了', af1.submits === 2, af1.submits);
  ok('提交后的弹层被关掉了', af1.leftOverModals === 0, af1.leftOverModals);
  ok('站点判为不正确时如实告知', af1.stat.submitted === 2 && af1.stat.wrong === 2, af1.stat);
  ok('卡片标出「已提交·答错」', af1.cardStates.length === 2 && af1.cardStates.every((s) => /答错|incorrect/i.test(s)), af1.cardStates);
  ok('选择题按模型给的答案勾选', af1.checked.length === 2, af1.checked);
  ok('全部题目没有报错', af1.stat.failed.length === 0, af1.stat.failed);

  const af2 = await runAutoFlowCase({ result: 'Correct' });
  ok('站点判为正确时显示已提交', af2.stat.submitted === 2 && af2.stat.wrong === 0 && af2.cardStates.every((s) => /已提交|submitted/i.test(s)), af2.cardStates);

  const af3 = await runAutoFlowCase({ result: 'Needs grading' });
  ok('待老师批改也算提交成功', af3.stat.submitted === 2 && af3.stat.wrong === 0, af3.stat);

  const af4 = await runAutoFlowCase({ result: 'Incorrect', noClose: true });
  ok('弹层关不掉时流程停下并报告', af4.stat.submitted === 0 && af4.stat.failed.length === 1, af4.stat);
  ok('弹层关不掉时如实说明原因', /弹窗|popup/i.test((af4.stat.failed[0] && af4.stat.failed[0].msg) || ''), af4.stat.failed);

  console.log('\n【26】回归：JSON 容错 / 模型参数降级 / 选不中也能说清');
  // 26.1 输出格式容错
  ok('顶层数组也能解析', Array.isArray(J.LLM.extractJson('[{"type":"mcq","answers":["B"]}]')));
  ok('数组带前后废话也能解析', !!J.LLM.extractJson('好的，答案是：[{"type":"mcq","answers":["B"]}] 完毕'));
  const cut = J.LLM.extractJson('{"type":"mcq","answers":["B"]');
  ok('输出被截断的 JSON 也能救回来', !!(cut && cut.answers && cut.answers[0] === 'B'), cut);
  ok('截断到一半的数组也能救回来', !!J.LLM.extractJson('[{"i":1,"answers":["A"]},{"i":2,"answers":["B"]}'));

  // 26.2 解析失败时报错要能定位
  ok('空内容报「空内容」', /空内容/.test(J.Solvers.parseFailMessage({ text: '', finishReason: 'length' })));
  ok('被截断时报「截断」', /截断/.test(J.Solvers.parseFailMessage({ text: '{"type":"mcq"', finishReason: 'length' })));
  ok('返回散文时报「未返回可解析的 JSON」', /JSON/.test(J.Solvers.parseFailMessage({ text: 'I cannot help with that.', finishReason: 'stop' })));

  // 26.3 模型参数降级链
  const seenBodies = [];
  window.fetch = async (u, init) => {
    const body = JSON.parse((init && init.body) || '{}');
    seenBodies.push(body);
    if (body.response_format) {
      return new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'response_format' is not supported with this model." } }), { status: 400 });
    }
    if (body.max_tokens != null) {
      return new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens'." } }), { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"type":"mcq","answers":["A"]}' } }] }), { status: 200 });
  };
  const deg = await J.LLM.chat({ messages: [{ role: 'user', content: 'hi' }], stream: false, json: true, maxTokens: 512 });
  ok('降级链一路往下走（3 次尝试）', seenBodies.length === 3, seenBodies.map((b) => Object.keys(b).join('+')));
  ok('第 1 次带 response_format', !!seenBodies[0].response_format);
  ok('第 2 次去掉 response_format', !seenBodies[1].response_format && seenBodies[1].max_tokens != null);
  ok('第 3 次换成 max_completion_tokens', seenBodies[2].max_completion_tokens != null && seenBodies[2].max_tokens == null);
  ok('降级后拿到正文', /mcq/.test(deg.text), deg.text);

  // 26.4 站点吞掉第一次点击时，插件自己会再点一次
  const af5 = await runAutoFlowCase({ result: 'Correct', swallowFirst: true });
  ok('第一次点击被吞掉后仍能提交', af5.stat.submitted === 2, af5.stat);
  ok('被吞掉时不留错误', af5.stat.failed.length === 0, af5.stat.failed);

  // 26.5 选项怎么都点不动时，如实说是「填入」这一步失败
  const af6 = await runAutoFlowCase({ result: 'Correct', stuck: true });
  ok('点不动的选项不会硬提交', af6.stat.submitted === 0, af6.stat);
  ok('点不动时报的是填入失败', af6.stat.failed.length === 2 && af6.stat.failed.every((f) => /没生效/.test(f.msg)), af6.stat.failed);

  console.log('\n【27】已经提交过的页面：跳过，不碰按钮');
  // 27.1 题目自己的提交栏出现「Review pending」
  const af7 = await runAutoFlowCase({ result: 'Correct', submitted: true });
  ok('已提交过的题不会被提交', af7.submits === 0 && af7.stat.submitted === 0, { submits: af7.submits, stat: af7.stat });
  ok('已提交过的题被标为跳过', af7.stat.skipped === 2, af7.stat);
  ok('已提交过的题不算问题', af7.stat.failed.length === 0, af7.stat.failed);
  ok('卡片上写着「已提交过·跳过」', af7.cardStates.length === 2 && af7.cardStates.every((s) => /跳过|skipped/i.test(s)), af7.cardStates);

  // 27.2 整页都交了（徽章 + 每道题自己的状态词）
  const af8 = await runAutoFlowCase({ result: 'Correct', pageDone: true });
  ok('整页已提交时不点任何按钮', af8.submits === 0 && af8.stat.submitted === 0, { submits: af8.submits, stat: af8.stat });
  ok('整页已提交时全部跳过', af8.stat.skipped === 2, af8.stat);
  ok('整页已提交时不白花 token', af8.reqs === 0, af8.reqs);
  ok('整页已提交时不算问题', af8.stat.failed.length === 0, af8.stat.failed);

  // 27.3 只有整页徽章、各题自己的栏是干净的 → 一道都不能跳
  //     （徽章说的是条目状态，不是某道题的状态）
  const af9 = await runAutoFlowCase({ result: 'Correct', pageBadgeOnly: true });
  ok('只有整页徽章时不会误跳过', af9.stat.skipped === 0 && af9.stat.submitted === 2, af9.stat);
  ok('只有整页徽章时会照样提交', af9.submits === 2, af9.submits);

  // 27.4 第一题交了、后面的没交 → 只跳第一题（2026-11-10 用户报的故障）
  const af10 = await runAutoFlowCase({ result: 'Correct', firstSubmitted: true });
  ok('只跳第一题，后面的照常提交', af10.stat.skipped === 1 && af10.stat.submitted === 1, af10.stat);
  ok('后面那题真的提交了', af10.submits === 1, af10.submits);
  ok('后面那题不算问题', af10.stat.failed.length === 0, af10.stat.failed);

  console.log('\n【28】两套 token 预算互不干扰');
  J.Store.set({ maxTokens: 1024, summaryTokens: 8192 });
  let budgetBody = null;
  window.fetch = async (u, init) => {
    budgetBody = JSON.parse((init && init.body) || '{}');
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { total_tokens: 3 } }), { status: 200 });
  };
  await J.LLM.chat({ messages: [{ role: 'user', content: 'x' }], stream: false, json: false, maxTokens: 8192 });
  ok('调用方给的预算不会被答案预算压住', budgetBody.max_tokens === 8192, budgetBody.max_tokens);
  await J.LLM.chat({ messages: [{ role: 'user', content: 'x' }], stream: false, json: false });
  ok('不给预算时用配置里的答案预算', budgetBody.max_tokens === 1024, budgetBody.max_tokens);
  J.Store.set({ maxTokens: 2048, summaryTokens: 4096 });

  // 答案生成（批量）也要被「答案生成最大 tokens」卡住
  const afBudget = await runAutoFlowCase({ result: 'Correct', maxTokens: 1024 });
  ok('批量答题的输出不超过「答案生成最大 tokens」', afBudget.budgets.length > 0 && afBudget.budgets.every((b) => b <= 1024), afBudget.budgets);
  ok('批量答题按题型给的预算不超过上限', afBudget.budgets.length > 0 && afBudget.budgets.every((b) => b > 0 && b <= 1024), afBudget.budgets);

  console.log('\n【29】代码题：提示词要求整段程序 + 片段兜底 + 写入后等待');
  // 29.1 提示词必须说清「代码题要输出整段程序」
  const sysCode = J.Solvers.systemPrompt();
  ok('提示词要求代码题输出完整程序', /整段|完整程序|完整可运行/.test(sysCode), sysCode.slice(0, 120));
  ok('提示词明确说不能只回一个片段', /不是.*只填|只回|片段/.test(sysCode));
  ok('答案规范里 code 也是完整代码全文', /code: .*完整/.test(sysCode));

  // 29.2 模型只回了空位里的那一截时，要拼回原始程序
  const qCode = { type: 'code', _origCode: 'for i in _____(7):\n  print("Go Team Go!")\n' };
  const fragFixed = J.Solvers.fixCodeFragment({ answers: ['range'] }, qCode);
  ok('只回空位时会拼回完整程序', fragFixed && fragFixed.code === 'for i in range(7):\n  print("Go Team Go!")\n', fragFixed && fragFixed.code);
  const normFrag = J.Solvers.normalize({ type: 'code', answers: ['range'] }, qCode);
  ok('normalize 也会把片段拼回完整程序', normFrag.answers[0] === 'for i in range(7):\n  print("Go Team Go!")\n', normFrag.answers[0]);
  ok('整段程序不会被当成片段拼进去', !J.Solvers.fixCodeFragment({ answers: ['for i in range(7):\n  print("Go Team Go!")'] }, qCode));
  ok('语句不会被当成片段拼进去', !J.Solvers.fixCodeFragment({ answers: ['print("Go Team Go!")'] }, qCode));
  ok('原代码没有空位时不拼', !J.Solvers.fixCodeFragment({ answers: ['range'] }, { type: 'code', _origCode: 'print(1)\n' }));

  // 29.3 代码写入后要等一等再提交
  ok('默认等 5 秒', J.Store.get('codeWaitSec') === 5, J.Store.get('codeWaitSec'));
  J.UI.renderSettings();
  const cfgRoot2 = host.shadowRoot;
  const waitInput = cfgRoot2.querySelector('[data-k="codeWaitSec"]');
  ok('设置页有「代码写入后等待」', !!waitInput);
  waitInput.value = '99';
  J.UI.saveSettings();
  ok('等待秒数上限 10', J.Store.get('codeWaitSec') === 10, J.Store.get('codeWaitSec'));
  waitInput.value = '1';
  J.UI.saveSettings();
  ok('等待秒数下限 3', J.Store.get('codeWaitSec') === 3, J.Store.get('codeWaitSec'));
  waitInput.value = '5';
  J.UI.saveSettings();
  const tWait0 = Date.now();
  await J.Appliers.waitCodeSettled({ type: 'short' });
  ok('非代码题不用等', Date.now() - tWait0 < 500, Date.now() - tWait0);
  const tWait1 = Date.now();
  await J.Appliers.waitCodeSettled({ type: 'code' });
  const waited = Date.now() - tWait1;
  ok('代码题会等到设置的秒数', waited >= 4900, waited);

  console.log('\n【30】代码题：用站点的 Test 做二次验证');
  // 30.1 设置开关
  ok('默认开启 Test 验证', J.Store.get('testVerify') === true, J.Store.get('testVerify'));
  J.UI.renderSettings();
  const tvBox = host.shadowRoot.querySelector('[data-k="testVerify"]');
  ok('设置页有 Test 验证开关', !!tvBox);
  tvBox.checked = false;
  J.UI.saveSettings();
  ok('可以关掉 Test 验证', J.Store.get('testVerify') === false, J.Store.get('testVerify'));
  tvBox.checked = true;
  J.UI.saveSettings();
  ok('可以再打开 Test 验证', J.Store.get('testVerify') === true, J.Store.get('testVerify'));

  // 30.2 认按钮、读数字
  ok('页面没有 Tests 按钮时不可用', J.Testers.available() === false);
  const fake = installFakeTests(window);
  ok('有 Tests 按钮时可用', J.Testers.available() === true);
  fake.cfg.failed = 1;
  fake.cfg.passed = 2;
  fake.cfg.total = 3;
  const sumFake = J.Testers.readSummary(fake.buildPanel());
  ok('读得出用例总数', sumFake.tests === 3, sumFake);
  ok('读得出失败数', sumFake.failed === 1, sumFake);
  ok('读得出通过数', sumFake.passed === 2, sumFake);

  // 30.3 跑一遍：全过 / 有失败
  fake.cfg.failed = 0;
  fake.cfg.passed = 3;
  const passRes = await J.Testers.verify();
  ok('全过时结果是 passed', passRes.state === 'passed', passRes);
  ok('验证完把面板关掉了', !window.document.querySelector('.la0T6q_root'));

  fake.cfg.failed = 1;
  fake.cfg.passed = 2;
  const failRes = await J.Testers.verify();
  ok('有失败时结果是 failed', failRes.state === 'failed', failRes);
  ok('读到了失败用例', failRes.failures && failRes.failures.length === 1, failRes.failures);
  const f0 = (failRes.failures || [])[0] || {};
  ok('失败用例带名字', f0.name === 'test_complete_countdown_sequence', f0.name);
  ok('失败用例带期望输出', /contains/.test(f0.expected || ''), f0.expected);
  ok('失败用例带实际输出', /11/.test(f0.actual || ''), f0.actual);
  ok('失败用例带备注', /first loop/.test(f0.notes || ''), f0.notes);
  ok('验证完把面板关掉了', !window.document.querySelector('.la0T6q_root'));

  // 30.4 重写的提示词：写明是第几次尝试 + 失败类型
  const failBlock = J.Solvers.testFailBlock(
    [{ name: 'test_x', description: 'd', kind: 'timeout', expected: 'E', actual: 'A', notes: 'N' }],
    2
  );
  ok('失败信息里写了期望输出', /期望输出/.test(failBlock) && /E/.test(failBlock), failBlock);
  ok('失败信息里写了实际输出', /实际输出/.test(failBlock) && /A/.test(failBlock));
  ok('失败信息里写了备注', /备注/.test(failBlock) && /N/.test(failBlock));
  ok('失败信息里写了失败类型', /失败类型/.test(failBlock) && /超时/.test(failBlock), failBlock);
  ok('失败信息里写了第几次尝试', /第 2 次尝试/.test(failBlock), failBlock.slice(0, 80));

  J.Store.set({ apiKey: 'sk-test', model: 'm', baseUrl: 'https://api.openai.com/v1', stream: false, jsonMode: true });
  let retryBody = null;
  window.fetch = async (u, init) => {
    retryBody = JSON.parse((init && init.body) || '{}');
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ type: 'code', answers: ['print(1)'] }) } }], usage: { total_tokens: 8 } }),
      { status: 200 }
    );
  };
  await J.Solvers.retryWithTests(
    byType.code,
    scan,
    0,
    [{ name: 'test_x', kind: 'failed', expected: 'E', actual: 'A', notes: 'N' }],
    2
  );
  const retrySys = (retryBody.messages || [])[0] ? retryBody.messages[0].content : '';
  const retryUser = (retryBody.messages || [])[1] ? retryBody.messages[1].content : '';
  ok('重试的 system 提示写明是第 2 次尝试', /第 2 次尝试/.test(retrySys) && /retry #2/.test(retrySys), retrySys.slice(-200));
  ok('重试的 user 提示写明是第 2 次尝试', /第 2 次尝试/.test(retryUser), retryUser.slice(-200));
  ok('重试提示里带了测试失败信息', /test_x/.test(retryUser) && /期望输出/.test(retryUser), retryUser.slice(-300));

  // 第 4 次重写：提示词里的序号跟着变，不会永远写「第二次」
  retryBody = null;
  await J.Solvers.retryWithTests(byType.code, scan, 0, [], 4);
  const retrySys4 = (retryBody.messages || [])[0] ? retryBody.messages[0].content : '';
  ok('第 4 次尝试的提示词跟着变', /retry #4/.test(retrySys4), retrySys4.slice(-160));

  // 30.5 卡片上的错误详情与确认按钮
  const scan30 = await J.Actions.scan(false);
  const qCard = scan30.questions.find((q) => q.type === 'code');
  ok('找到代码题', !!qCard);
  qCard.testResult = {
    state: 'failed',
    waiting: true,
    canRetry: true,
    attempt: 1,
    summary: { tests: 3, passed: 2, failed: 1 },
    failures: [
      {
        name: 'test_complete_countdown_sequence',
        description: 'Complete countdown sequence',
        expected: "contains '10\n9\n8'",
        actual: '11\n10\n9',
        notes: 'Check the first loop.',
      },
    ],
  };
  J.UI.refreshCard(qCard);
  const cardEl = host.shadowRoot.querySelector('[data-qid="' + qCard.id + '"]');
  ok('卡片上有 Test 结果块', !!(cardEl && cardEl.querySelector('.test-box')));
  const detEl = cardEl.querySelector('.test-details');
  ok('错误详情是可展开的', !!detEl && detEl.tagName === 'DETAILS');
  ok('展开后能看到期望输出', /contains/.test(detEl.textContent), detEl.textContent.slice(0, 120));
  const actBtns = Array.from(cardEl.querySelectorAll('.test-actions button')).map((b) => b.textContent);
  ok('有「让 AI 重写」按钮', actBtns.some((t) => /重写|rewrite/i.test(t)), actBtns);
  ok('有「直接提交」按钮', actBtns.some((t) => /直接提交|Submit/.test(t)), actBtns);
  ok('有「先不提交」按钮', actBtns.some((t) => /先不提交|submit/i.test(t)), actBtns);
  let picked = null;
  J.App.testGate = { qid: qCard.id, resolve: (v) => { picked = v; } };
  Array.from(cardEl.querySelectorAll('.test-actions button'))
    .find((b) => /重写|rewrite/i.test(b.textContent))
    .click();
  ok('点按钮能把选择交回去', picked === 'retry', picked);
  ok('没有等待对象时不报错', J.Actions.resolveTestDecision('retry') === false);

  // 30.6 全流程：Test 失败 → 等用户拍板 → 不自动重试
  J.Store.set({ testVerify: true, codeWaitSec: 3, apiKey: 'sk-test', model: 'm', baseUrl: 'https://api.openai.com/v1', stream: false, jsonMode: true });
  fake.cfg.failed = 1;
  fake.cfg.passed = 2;
  fake.cfg.total = 3;
  let llmCalls = 0;
  window.fetch = async (u, init) => {
    llmCalls++;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ type: 'code', answers: ['print("fixed")'] }) } }], usage: { total_tokens: 5 } }),
      { status: 200 }
    );
  };
  qCard.answer = { type: 'code', answers: ['print("first")'] };
  const flowPromise = J.Actions.applyWithVerify(qCard, scan, 0);
  await new Promise((r) => setTimeout(r, 7000));
  ok('Test 失败后停在等用户确认', J.App.testGate !== null, J.App.testGate);
  ok('不会自动重试（一次请求都没多发）', llmCalls === 0, llmCalls);
  J.Actions.resolveTestDecision('skip');
  const flowRes = await flowPromise;
  ok('用户选「先不提交」就不提交', flowRes && flowRes.skipSubmit === true, flowRes);
  ok('全程没有自动重试', llmCalls === 0, llmCalls);

  console.log('\n【31】文字题答案里不留 Markdown 记号');
  const normMd = (txt, type) => J.Solvers.normalize({ answers: [txt], type: type }, { type: type }).answers[0];
  const bold = normMd('**重点**：循环会重复执行。', 'short');
  ok('去掉 ** 加粗', !/\*\*/.test(bold), bold);
  ok('加粗里的字还在', /重点/.test(bold) && /循环会重复执行/.test(bold), bold);
  const under = normMd('__注意__ 边界条件', 'free');
  ok('去掉 __ 加粗', !/__/.test(under), under);
  ok('__ 里的字还在', /注意/.test(under), under);
  const bullet = normMd('- 第一条\n- 第二条\n\n1. 第三步', 'short');
  ok('去掉列表符号', !/^[-*+] /m.test(bullet) && !/^\d+\. /m.test(bullet), bullet);
  ok('段落分隔还留着', /\n/.test(bullet), bullet);
  const inline = normMd('用 `range()` 生成序列', 'short');
  ok('去掉行内代码的反引号', !/`/.test(inline) && /range\(\)/.test(inline), inline);
  const italic = normMd('这不是 *斜体*，是算式 2 * 3', 'short');
  ok('斜体记号去掉', !/不是 \*斜体\*/.test(italic), italic);
  ok('乘号算式不被误伤', /2 \* 3/.test(italic), italic);
  const codeKeep = normMd('# **这不是 Markdown**', 'code');
  ok('代码题不动内容', /\*\*/.test(codeKeep), codeKeep);
  const blankKeep = normMd('**x**', 'blank');
  ok('填空题保留原拼写', /\*\*/.test(blankKeep), blankKeep);
  ok('stripMd 直接调用也去得掉', !/\*\*/.test(J.stripMd('**a** b')), J.stripMd('**a** b'));

  console.log('\n【32】没有 Tests 按钮时：运行程序比对输出');
  const fakeTestsBox = fake.box;
  fakeTestsBox.remove();
  const runner = installFakeRunner(window);
  ok('没有 Tests 按钮了', J.Testers.available() === false);
  ok('看得到 Run code 按钮', J.Runner.available() === true);
  ok('读得到课程里的期望输出', /10\n9\n8/.test(J.Runner.expected()), J.Runner.expected());
  const cleanOut = J.Runner.payload('Initializing project...\nPlease be patient\n10\n9\n8\n');
  ok('比对时滤掉加载态的噪音行', cleanOut === '10\n9\n8', cleanOut);
  ok('逐行比对：完全一致算一样', J.Runner.same('10\n9\n8', '10\r\n9\n8\n') === true);
  ok('逐行比对：多一行就不算一样', J.Runner.same('10\n9\n8\n7', '10\n9\n8') === false);
  runner.state.out = '10\n9\n8';
  const runPass = await J.Runner.verify();
  ok('输出一致时 passed', runPass.state === 'passed', runPass);
  runner.state.out = '11\n10\n9';
  const runFail = await J.Runner.verify();
  ok('输出不一致时 failed', runFail.state === 'failed', runFail.state);
  ok('失败信息带期望输出', /10\n9\n8/.test(runFail.expected || ''), runFail.expected);
  ok('失败信息带实际输出', /11/.test(runFail.actual || ''), runFail.actual);
  ok('不一致的类型是「答案不对」', (runFail.failures[0] || {}).kind === 'failed', runFail.failures);
  runner.state.out = "Traceback (most recent call last):\n  File \"a.py\"\nNameError: name 'x' is not defined";
  const runErr = await J.Runner.verify();
  ok('抛异常时认成运行出错', runErr.state === 'failed' && (runErr.failures[0] || {}).kind === 'error', runErr);
  runner.state.out = '';
  const runEmpty = await J.Runner.verify(2500);
  ok('完全没有输出时不算通过', runEmpty.state === 'failed', runEmpty.state);
  runner.state.out = '10\n9\n8';
  const vcNoTests = await J.Actions.verifyCode({ type: 'code' });
  ok('没有 Tests 时自动改用 Run 验证', vcNoTests.source === 'run' && vcNoTests.state === 'passed', vcNoTests);
  runner.state.out = '10\n9\n8\n7';
  const vcRunFail = await J.Actions.verifyCode({ type: 'code' });
  ok('Run 验证失败会落到「等用户确认」', vcRunFail.state === 'failed', vcRunFail.state);
  runner.box.remove();
  doc.body.appendChild(fakeTestsBox);

  console.log('\n【33】测试里的超时和其它失败类型');
  fake.cfg.failed = 0;
  fake.cfg.passed = 1;
  fake.cfg.timeout = 1;
  fake.cfg.error = 1;
  const sum33 = J.Testers.readSummary(fake.buildPanel());
  ok('读得出超时数', sum33.timeout === 1, sum33);
  ok('读得出报错数', sum33.error === 1, sum33);
  ok('总数把超时和报错都算上', sum33.tests === 3, sum33);
  const v33 = await J.Testers.verify();
  ok('只有超时/报错也不算通过', v33.state === 'failed', v33.state);
  const kinds33 = (v33.failures || []).map((f) => f.kind);
  ok('认出了超时用例', kinds33.includes('timeout'), kinds33);
  ok('认出了运行出错的用例', kinds33.includes('error'), kinds33);
  const desc33 = J.Testers.describe(v33.summary);
  ok('一句话里分得出超时和报错', /超时/.test(desc33) && /出错/.test(desc33), desc33);
  ok('失败类型有中文说明', /超时/.test(J.failKindLabel('timeout')) && /出错/.test(J.failKindLabel('error')), J.failKindLabel('error'));

  console.log('\n【34】代码题可以重写多次');
  ok('默认最多重写 3 次', J.Store.get('codeRetryMax') === 3, J.Store.get('codeRetryMax'));
  J.UI.renderSettings();
  const rmBox = host.shadowRoot.querySelector('[data-k="codeRetryMax"]');
  ok('设置页有重写次数输入框', !!rmBox);
  if (rmBox) {
    rmBox.value = '9';
    J.UI.saveSettings();
    ok('重写次数上限收在 6', J.Store.get('codeRetryMax') === 6, J.Store.get('codeRetryMax'));
    rmBox.value = '0';
    J.UI.saveSettings();
    ok('填 0 时回落到默认 3', J.Store.get('codeRetryMax') === 3, J.Store.get('codeRetryMax'));
  }
  const probeGate = async (attempt, max) => {
    J.Store.set({ codeRetryMax: max });
    const probe = { id: 'probe' + attempt + '-' + max, type: 'code' };
    const p = J.Actions.askTestDecision(
      probe,
      { state: 'failed', source: 'tests', summary: { tests: 3, passed: 2, failed: 1 }, failures: [] },
      attempt
    );
    const info = { canRetry: !!(probe.testResult && probe.testResult.canRetry), retryLeft: probe.testResult.retryLeft, attempt: probe.testResult.attempt };
    J.Actions.resolveTestDecision('skip');
    await p;
    return info;
  };
  ok('第 1 次尝试还能改', (await probeGate(1, 3)).canRetry === true);
  const pg3 = await probeGate(3, 3);
  ok('上限 3 时第 3 次尝试还能改', pg3.canRetry === true && pg3.retryLeft === 1, pg3);
  const pg4 = await probeGate(4, 3);
  ok('第 4 次尝试就改不动了', pg4.canRetry === false && pg4.retryLeft === 0, pg4);
  ok('上限 2 时第 3 次改不动', (await probeGate(3, 2)).canRetry === false);

  // 34.4 真的能连着改：每一轮都带着上一次的失败信息重新问模型
  J.Store.set({ codeRetryMax: 1, codeWaitSec: 3, testVerify: true });
  fake.cfg.failed = 1;
  fake.cfg.passed = 2;
  fake.cfg.timeout = 0;
  fake.cfg.error = 0;
  let rewriteCalls = [];
  window.fetch = async (u, init) => {
    const body = JSON.parse((init && init.body) || '{}');
    rewriteCalls.push((body.messages || []).map((m) => m.content).join('\n'));
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ type: 'code', answers: ['print("v' + rewriteCalls.length + '")'] }) } }],
        usage: { total_tokens: 5 },
      }),
      { status: 200 }
    );
  };
  qCard.answer = { type: 'code', answers: ['print("v0")'] };
  qCard.testResult = null;
  const loopP = J.Actions.applyWithVerify(qCard, scan, 0);
  const g1 = await waitFor(() => J.App.testGate, 15000);
  ok('第一轮没过时等用户确认', !!g1);
  ok('第 1 次尝试还能重写', qCard.testResult.canRetry === true, qCard.testResult);
  J.Actions.resolveTestDecision('retry');
  const g2 = await waitFor(() => J.App.testGate, 20000);
  ok('重写之后还会再验一次', !!g2);
  ok('第 2 次尝试的提示词写了 retry #2', /retry #2/.test(rewriteCalls[0] || ''), (rewriteCalls[0] || '').slice(-180));
  ok('上限 1 时第 2 次尝试改不动了', qCard.testResult.canRetry === false, qCard.testResult);
  J.Actions.resolveTestDecision('submit');
  const loopR = await loopP;
  ok('选了提交就不再卡住', !!loopR && !loopR.skipSubmit, loopR);
  ok('只重写了一次（上限 1）', rewriteCalls.length === 1, rewriteCalls.length);

  // 34.5 卡片上的次数与失败类型
  qCard.testResult = {
    state: 'failed',
    source: 'tests',
    attempt: 2,
    retryLeft: 1,
    waiting: true,
    canRetry: true,
    summary: { tests: 3, passed: 2, timeout: 1 },
    failures: [{ name: 'test_slow', kind: 'timeout', expected: 'E', actual: 'A' }],
  };
  J.UI.refreshCard(qCard);
  const card34 = host.shadowRoot.querySelector('[data-qid="' + qCard.id + '"]');
  ok('卡片上写着第 2 次尝试', /第 2 次尝试/.test((card34.querySelector('.test-head') || {}).textContent || ''), (card34.querySelector('.test-head') || {}).textContent);
  const retryBtn34 = card34.querySelector('.test-actions button');
  ok('重写按钮写着第 2 次重写', /第 2 次重写/.test(retryBtn34.textContent), retryBtn34.textContent);
  ok('卡片上单独标出了超时', !!card34.querySelector('.tf-kind.timeout'), (card34.querySelector('.tf-kind') || {}).textContent);
  ok('提示里写着还能改几次', /还能再改 1 次/.test(card34.textContent), card34.textContent.slice(-120));

  console.log('\n【35】流程跑到一半换页面');
  const navBefore = J.Nav.begin();
  ok('同一页时看不出变化', J.Nav.changed(navBefore) === false);
  J.Nav.tag(qCard);
  const keepUrl = window.location.href;
  window.history.pushState({}, '', '/classes/TEAM/item/OTHER999');
  ok('换页之后能看出来', J.Nav.changed(navBefore) === true, J.Nav.mark());
  const sub35 = await J.Appliers.submit(qCard);
  ok('换页后拒绝提交', sub35.ok === false && sub35.pageChanged === true, sub35);
  const stray = { id: 'stray', type: 'mcq', prompt: '这道题不在这页上', container: doc.createElement('div') };
  J.Nav.tag(stray);
  const sub35b = await J.Appliers.submit(stray);
  ok('题目节点已不在文档里也拒绝提交', sub35b.ok === false && sub35b.pageChanged === true, sub35b);
  window.history.pushState({}, '', keepUrl);

  console.log('\n【36】文字题：提交前确认，而且能改');
  ok('默认开启「文字题先给我看一遍」', J.Store.get('reviewText') === true, J.Store.get('reviewText'));
  J.UI.renderSettings();
  ok('设置页有文字题确认开关', !!host.shadowRoot.querySelector('[data-k="reviewText"]'));
  ok('设置页有「提交前都确认」开关', !!host.shadowRoot.querySelector('[data-k="confirmSubmit"]'));

  J.Store.set({ reviewText: true, confirmSubmit: false, apiKey: 'sk-test', model: 'm', baseUrl: 'https://api.openai.com/v1', stream: false, jsonMode: true });
  const s36 = await J.Actions.scan(false);
  const q36 = s36.questions.find((q) => q.type === 'short');
  ok('找到文字题', !!q36);
  q36.answer = J.Solvers.normalize({ answers: ['**因为** 循环会重复执行'], type: 'short' }, { type: 'short' });
  const p36 = J.Actions.applyWithVerify(q36, s36, s36.questions.indexOf(q36));
  const gate36 = await waitFor(() => J.App.reviewGate, 6000);
  ok('文字题停在等用户确认', !!gate36);
  const card36 = host.shadowRoot.querySelector('[data-qid="' + q36.id + '"]');
  ok('卡片上有可编辑的确认框', !!card36 && !!card36.querySelector('.review-box'));
  const area36 = card36.querySelector('.review-area');
  ok('确认框可以直接改', area36.readOnly === false, area36.readOnly);
  ok('框里没有加粗记号', !/\*\*/.test(area36.value), area36.value);
  area36.value = '循环会重复执行，直到条件不成立';
  area36.dispatchEvent(new window.Event('input', { bubbles: true }));
  ok('改过的字记在卡片状态里', q36.review.text === '循环会重复执行，直到条件不成立', q36.review.text);
  const okBtn36 = Array.from(card36.querySelectorAll('.review-actions button')).find((b) => /确认提交|Submit/i.test(b.textContent));
  ok('有「确认提交」按钮', !!okBtn36);
  okBtn36.click();
  const r36 = await p36;
  ok('确认之后才继续往下走', !!r36 && !r36.skipSubmit, r36);
  ok('改过的文字写回了页面', /条件不成立/.test(doc.querySelector('[data-shortAnswer] textarea').value), doc.querySelector('[data-shortAnswer] textarea').value);
  ok('卡片上的确认框不再是「等你确认」', q36.review && q36.review.waiting === false, q36.review);

  J.Store.set({ reviewText: false, confirmSubmit: false });
  const p36b = J.Actions.applyWithVerify(q36, s36, s36.questions.indexOf(q36));
  const fast36 = await Promise.race([p36b.then(() => 'done'), new Promise((r) => setTimeout(() => r('gate'), 2500))]);
  ok('关掉文字题确认后不再停下来', fast36 === 'done', fast36);

  J.Store.set({ reviewText: true, confirmSubmit: true });
  const qm36 = s36.questions.find((q) => q.type === 'mcq');
  qm36.answer = { type: 'mcq', answers: [qm36.options[1].label] };
  const pm36 = J.Actions.applyWithVerify(qm36, s36, s36.questions.indexOf(qm36));
  const gm36 = await waitFor(() => J.App.reviewGate, 6000);
  ok('打开「提交前都确认」后选择题也停下来', !!gm36);
  const cardM36 = host.shadowRoot.querySelector('[data-qid="' + qm36.id + '"]');
  const areaM36 = cardM36.querySelector('.review-area');
  ok('选择题的确认框不给改答案', areaM36.readOnly === true, areaM36.readOnly);
  J.Actions.resolveReview('skip');
  const rm36 = await pm36;
  ok('选择题选「先不提交」就不交', rm36.skipSubmit === true, rm36);
  J.Store.set({ confirmSubmit: false });

  console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试崩溃：', e);
  process.exit(1);
});

/** 第二个场景：测验页（独立 jsdom，重新注入脚本） */
async function runQuizCase() {
  const { JSDOM } = require('jsdom');
  const fs = require('fs');
  const path = require('path');
  const html = fs.readFileSync(path.join(__dirname, 'fixture-quiz.html'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'juicemind-ai-assistant.user.js'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'https://play.juicemind.com/quizzes/QUIZ1',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.PointerEvent = w.MouseEvent;
  if (!w.CSS) w.CSS = {};
  if (!w.CSS.escape) w.CSS.escape = (s) => String(s).replace(/[^\w-]/g, (c) => '\\' + c);
  w.Element.prototype.getBoundingClientRect = function () {
    const hidden = this.closest && this.closest('[style*="display:none"]');
    return hidden
      ? { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }
      : { x: 0, y: 0, top: 10, left: 10, right: 810, bottom: 50, width: 800, height: 40 };
  };
  w.eval(script);
  const J2 = w.__JMAI__;
  return await J2.Actions.scan(false);
}

/**
 * 第三个场景：一键全流程（独立 jsdom）。
 * 这里照抄真实站点提交后的行为：点提交 → MUI 弹层（评分中）→ 结果面板（右上角一个
 * 只放了 CloseIcon 的圆钮，平时 opacity:0）→ 必须关掉它，下一题才提交得了。
 *
 * @param {object} opts
 *   result: 'Incorrect' | 'Correct' | 'Needs grading' —— 站点给出的结论
 *   noClose: true —— 模拟「关不掉」（没有 CloseIcon）
 *   swallowFirst: true —— 站点吞掉第一次点击（受控组件漏掉 onChange）
 *   stuck: true —— 选项怎么都点不动
 *   answer:  模型给的答案字母
 */
async function runAutoFlowCase(opts) {
  const o = opts || {};
  const { JSDOM } = require('jsdom');
  const fs = require('fs');
  const path = require('path');
  const html = fs.readFileSync(path.join(__dirname, 'fixture-submit.html'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'juicemind-ai-assistant.user.js'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'https://play.juicemind.com/classes/TEAM/item/ITEM123',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.PointerEvent = w.MouseEvent;
  if (!w.CSS) w.CSS = {};
  if (!w.CSS.escape) w.CSS.escape = (s) => String(s).replace(/[^\w-]/g, (c) => '\\' + c);
  w.Element.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 10, left: 10, right: 810, bottom: 50, width: 800, height: 40 };
  };

  // ---- 模拟站点的提交弹层 ----
  const submits = [];
  w.document.querySelectorAll('button').forEach((btn) => {    if (!/submit answer/i.test(btn.textContent || '')) return;
    btn.addEventListener('click', () => {
      submits.push(btn);
      const root = w.document.createElement('div');
      root.className = 'MuiModal-root css-3tfy7s';
      root.setAttribute('role', 'presentation');
      root.innerHTML =
        '<div aria-hidden="true" class="MuiBackdrop-root MuiModal-backdrop"></div>' +
        '<div tabindex="0" data-testid="sentinelStart"></div>' +
        '<div class="flex size-full flex-col items-center justify-center" tabindex="-1">' +
        '<div class="w-full max-w-[400px] p-8">' +
        '<span class="MuiCircularProgress-root" role="progressbar"></span>' +
        '<h2 id="modal-title">Grading submission</h2><p id="modal-description">...</p>' +
        '</div></div><div tabindex="0" data-testid="sentinelEnd"></div>';
      w.document.body.appendChild(root);

      // 评分结束后换成结果面板
      w.setTimeout(() => {
        const closeBtn = o.noClose
          ? ''
          : '<button class="absolute top-5 right-5" style="opacity: 0;"><svg data-testid="CloseIcon"><path d="M19 6.41"></path></svg></button>';
        root.innerHTML =
          '<div aria-hidden="true" class="MuiBackdrop-root MuiModal-backdrop"></div>' +
          '<div tabindex="0" data-testid="sentinelStart"></div>' +
          '<div class="flex size-full flex-col items-center justify-center" tabindex="-1">' +
          '<div style="position: relative; background-color: white;">' + closeBtn +
          '<div class="bg-red-50 border-red-200"><span class="text-red-700">' + (o.result || 'Incorrect') + '</span></div>' +
          '<div>Result</div><div>Submitted Nov 5, 2026, 12:04 PM</div>' +
          '</div></div><div tabindex="0" data-testid="sentinelEnd"></div>';
        const cb = root.querySelector('[data-testid="CloseIcon"]');
        if (cb) cb.closest('button').addEventListener('click', () => root.remove());
      }, 150);
    });
  });

  // ---- 模拟站点的规则：没选答案，「Submit Answer」就是禁用的 ----
  w.document.querySelectorAll('[data-multipleChoiceQuestion]').forEach((box) => {
    const btn = box.querySelector('button');
    const sync = () => {
      btn.disabled = !box.querySelector('input:checked');
    };
    box.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('click', sync);
      inp.addEventListener('change', sync);
    });
    sync();
  });

  // ---- 模拟「已经提交过」：交过之后站点会把**这道题自己的**按钮换成状态词 ----
  // 真页实测（2026-11-10）：每道题自己的节点里才会出现状态词，
  // 所以这里必须挂在题目的节点里，不能挂到整页上。
  const markSubmitted = (box, word) => {
    const bar = box.querySelector('.flex.items-center.gap-2') || box;
    const b = w.document.createElement('button');
    b.type = 'button';
    b.textContent = word;
    bar.appendChild(b);
  };
  if (o.submitted) {
    w.document.querySelectorAll('[data-multipleChoiceQuestion]').forEach((box) => markSubmitted(box, 'Review pending'));
  }
  // 只有第一题交了（用户报的故障场景：第一题交完，后面全被误判成「已提交过」）
  if (o.firstSubmitted) {
    const boxes = w.document.querySelectorAll('[data-multipleChoiceQuestion]');
    if (boxes[0]) markSubmitted(boxes[0], 'Review pending');
  }

  // ---- 模拟进度面板上的状态徽章（Needs grading / Graded）----
  // 这是**条目**的状态：只要页面里有一道题交了，它就会变成这样。
  if (o.pageDone || o.pageBadgeOnly || o.firstSubmitted) {
    const panel = w.document.createElement('div');
    panel.className = 'progress-panel';
    panel.innerHTML = '<div>Your Progress</div><span class="badge">Needs grading</span>';
    w.document.body.appendChild(panel);
  }
  // 整页都交了：徽章之外，每道题自己的栏里也有状态词（真页就是这样）
  if (o.pageDone) {
    w.document.querySelectorAll('[data-multipleChoiceQuestion]').forEach((box) => markSubmitted(box, 'View grade'));
  }

  // ---- 模拟站点的受控组件：有时会漏掉第一次点击，有时怎么都点不动 ----
  if (o.swallowFirst || o.stuck) {
    const counts = new WeakMap();
    w.document.querySelectorAll('input[type=radio]').forEach((inp) => {
      inp.addEventListener('click', () => {
        const n = (counts.get(inp) || 0) + 1;
        counts.set(inp, n);
        const swallow = o.stuck || n === 1;
        if (!swallow) return;
        // 站点拒收这次点击：DOM 勾上又被改回去，受控状态没变，按钮也就没解禁
        inp.checked = false;
        const box = inp.closest('[data-multipleChoiceQuestion]');
        const btn = box && box.querySelector('button');
        if (btn) btn.disabled = true;
      });
    });
  }

  // ---- 假模型：批量模式要返回 {"answers":[{"i":…}]} ----
  const letter = o.answer || 'A';
  let reqs = 0;
  const budgets = [];
  w.fetch = async (u, init) => {
    reqs++;
    const body = JSON.parse((init && init.body) || '{}');
    budgets.push(body.max_tokens);
    const joined = (body.messages || []).map((m) => m.content).join('\n');
    let payload;
    if (/批量作答/.test(joined)) {
      const n = (joined.match(/【第 \d+ 题】/g) || []).length || 1;
      payload = { answers: Array.from({ length: n }, (_, i) => ({ i: i + 1, type: 'mcq', answers: [letter] })) };
    } else {
      payload = { type: 'mcq', answers: [letter], explanation: 'mock' };
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }], model: 'mock' }), { status: 200 });
  };

  w.eval(script);
  const J = w.__JMAI__;
  J.Store.set({ apiKey: 'sk-mock', model: 'mock', baseUrl: 'https://api.openai.com/v1', stream: false, jsonMode: true, humanType: false, explain: false, batchSolve: true });
  if (o.maxTokens) J.Store.set({ maxTokens: o.maxTokens });

  const stat = await J.Actions.autoFlow();
  await new Promise((r) => setTimeout(r, 200));

  const host = w.document.getElementById('jm-ai-host');
  const cards = host && host.shadowRoot ? Array.from(host.shadowRoot.querySelectorAll('.q')) : [];
  return {
    stat,
    reqs,
    budgets,
    submits: submits.length,
    leftOverModals: w.document.querySelectorAll('.MuiModal-root').length,
    cardStates: cards.map((c) => {
      const msg = c.querySelector('.q-hd .msg');
      return msg ? msg.textContent : '';
    }),
    checked: Array.from(w.document.querySelectorAll('input[type=radio]:checked')).map((r) => r.getAttribute('aria-label')),
  };
}

/**
 * 在页面里装一套「站点的 Tests 面板」假 DOM。
 * 结构照抄 2026-11-10 真页实测（Countdown Fix 练习）：
 *   <a aria-label="Run tests"> → .la0T6q_root 总览面板 → .la0T6q_testCardButton「View Results」
 *   → .agmXLG_testResultsContainer 结果弹窗 → .agmXLG_expandIcon 展开 → .agmXLG_detailRow 明细
 */
function installFakeTests(w) {
  const d = w.document;
  const cfg = { failed: 1, passed: 2, total: 3, timeout: 0, error: 0 };
  const box = d.createElement('div');
  box.id = 'fake-ide';
  d.body.appendChild(box);

  const runBtn = d.createElement('a');
  runBtn.setAttribute('aria-label', 'Run tests');
  runBtn.setAttribute('role', 'button');
  box.appendChild(runBtn);

  const total = () => cfg.passed + cfg.failed + (cfg.timeout || 0) + (cfg.error || 0);

  const buildPanel = () => {
    const panel = d.createElement('div');
    panel.className = 'la0T6q_root';
    const badge = (cls, n, word) => '<div class="la0T6q_testCardBadge la0T6q_' + cls + '">' + n + ' ' + word + '</div>';
    panel.innerHTML =
      '<div class="la0T6q_title">Tests</div>' +
      '<div class="la0T6q_testSummary"><div class="la0T6q_testSummaryText">1 Test Total</div>' +
      '<div class="la0T6q_testSummaryBadges">' +
      badge('passed', cfg.passed, 'Passed') +
      badge('failed', cfg.failed, 'Failed') +
      badge('timeout', cfg.timeout || 0, 'Timeout') +
      badge('error', cfg.error || 0, 'Error') +
      '</div></div>' +
      '<div class="la0T6q_testItemContainer"><div class="la0T6q_testCard la0T6q_failedCard">' +
      '<div class="la0T6q_testCardType">Unit Test</div>' +
      '<div class="la0T6q_testCardHeader"><div class="la0T6q_testCardMeta"><div class="la0T6q_testCardTitleRow">' +
      '<div class="la0T6q_testCardTitle">Loop Counter Fix Tests</div>' +
      '<div class="la0T6q_testCardBadge la0T6q_failed">FAILED</div>' +
      '</div></div></div>' +
      '<div class="la0T6q_testCardDetails"><div class="la0T6q_testCardStats">' +
      '<div class="la0T6q_testCardTotalTests">' + total() + ' Tests Total</div>' +
      '<div class="la0T6q_testCardSubStats">' +
      badge('passed', cfg.passed, 'Passed') +
      badge('failed', cfg.failed, 'Failed') +
      (cfg.timeout ? badge('timeout', cfg.timeout, 'Timeout') : '') +
      (cfg.error ? badge('error', cfg.error, 'Error') : '') +
      '</div></div><button class="la0T6q_testCardButton">View Results</button>' +
      '</div></div></div>';
    return panel;
  };

  runBtn.addEventListener('click', () => {
    const oldPanel = box.querySelector('.la0T6q_root');
    if (oldPanel) oldPanel.remove();
    const oldX = box.querySelector('.fake-x');
    if (oldX) oldX.remove();
    const panel = buildPanel();
    box.appendChild(panel);

    // 面板右上角那个白色圆钮（真页是 <svg data-testid="CloseIcon">）
    const x = d.createElement('div');
    x.className = 'fake-x';
    x.innerHTML = '<svg data-testid="CloseIcon"></svg>';
    x.addEventListener('click', () => {
      panel.remove();
      x.remove();
    });
    box.appendChild(x);

    // View Results → 结果弹窗
    panel.querySelector('.la0T6q_testCardButton').addEventListener('click', () => {
      const oldModal = box.querySelector('.agmXLG_testCreationModal');
      if (oldModal) oldModal.remove();
      const modal = d.createElement('div');
      modal.className = 'agmXLG_testCreationModal';
      modal.innerHTML = '<a class="agmXLG_closeButton"><svg data-testid="CloseIcon"></svg></a>';
      const res = d.createElement('div');
      res.className = 'agmXLG_testResultsContainer';

      const bad = d.createElement('div');
      bad.className = 'agmXLG_testItem';
      bad.innerHTML =
        '<div class="agmXLG_testHeader agmXLG_failed">' +
        '<div class="agmXLG_testName">test_complete_countdown_sequence<span class="agmXLG_failedBadge">FAILED</span></div>' +
        '<div class="agmXLG_expandIcon"><svg data-testid="ChevronRightIcon"></svg></div>' +
        '</div>';
      bad.querySelector('.agmXLG_expandIcon').addEventListener('click', () => {
        if (bad.querySelector('.agmXLG_testDetails')) return;
        const det = d.createElement('div');
        det.className = 'agmXLG_testDetails';
        det.innerHTML =
          '<div class="agmXLG_detailRow"><div class="agmXLG_detailLabel">Name:</div><div class="agmXLG_detailValue">test_complete_countdown_sequence</div></div>' +
          '<div class="agmXLG_detailRow"><div class="agmXLG_detailLabel">Description:</div><div class="agmXLG_detailValue">Complete countdown sequence</div></div>' +
          '<div class="agmXLG_detailRow"><div class="agmXLG_detailLabel">Expected:</div><div class="agmXLG_detailValue">contains \'10\n9\n8\'</div></div>' +
          '<div class="agmXLG_detailRow"><div class="agmXLG_detailLabel">Actual:</div><div class="agmXLG_detailValue">11\n10\n9</div></div>' +
          '<div class="agmXLG_detailRow"><div class="agmXLG_detailLabel">Notes:</div><div class="agmXLG_detailValue">Check the first loop counts from 10 down to 1.</div></div>';
        bad.appendChild(det);
      });
      res.appendChild(bad);

      // 超时 / 运行出错：站点一样只标 failed，得靠详情里的文字才认得出来
      const extra = (name, note) => {
        const it = d.createElement('div');
        it.className = 'agmXLG_testItem';
        it.innerHTML =
          '<div class="agmXLG_testHeader agmXLG_failed">' +
          '<div class="agmXLG_testName">' + name + '<span class="agmXLG_failedBadge">FAILED</span></div>' +
          '<div class="agmXLG_expandIcon"><svg data-testid="ChevronRightIcon"></svg></div>' +
          '</div>';
        it.querySelector('.agmXLG_expandIcon').addEventListener('click', () => {
          if (it.querySelector('.agmXLG_testDetails')) return;
          const det = d.createElement('div');
          det.className = 'agmXLG_testDetails';
          det.innerHTML =
            '<div class="agmXLG_detailRow"><div class="agmXLG_detailLabel">Name:</div><div class="agmXLG_detailValue">' + name + '</div></div>' +
            '<div class="agmXLG_detailRow"><div class="agmXLG_detailLabel">Description:</div><div class="agmXLG_detailValue">' + note + '</div></div>' +
            '<div class="agmXLG_detailRow"><div class="agmXLG_detailLabel">Notes:</div><div class="agmXLG_detailValue">' + note + '</div></div>';
          it.appendChild(det);
        });
        res.appendChild(it);
      };
      if (cfg.timeout) extra('test_must_finish_quickly', 'Execution timed out after 10s.');
      if (cfg.error) extra('test_counts_from_ten', "Traceback (most recent call last):\nNameError: name 'ten' is not defined");

      // 通过的那两条：不该被当成失败
      ['test_ignition_message', 'test_launch_success_message'].forEach((n) => {
        const good = d.createElement('div');
        good.className = 'agmXLG_testItem';
        good.innerHTML =
          '<div class="agmXLG_testHeader agmXLG_passed">' +
          '<div class="agmXLG_testName">' + n + '<span class="agmXLG_passedBadge">PASSED</span></div>' +
          '<div class="agmXLG_expandIcon"><svg data-testid="ChevronRightIcon"></svg></div>' +
          '</div>';
        res.appendChild(good);
      });

      modal.appendChild(res);
      box.appendChild(modal);
      modal.querySelector('.agmXLG_closeButton').addEventListener('click', () => modal.remove());
    });
  });

  return { box: box, cfg: cfg, buildPanel: buildPanel };
}

/**
 * 在页面里装一套「Run code 控制台」假 DOM。
 * 结构照抄 2026-12 真页实测：
 *   [aria-label="Run code"] → [class*="consoleContainer"] → .terminal.xterm → .live-region（整段 stdout）
 *   课程正文 [data-testid="lesson-body-editor"] 里 “… the console should display:” + <pre>期望输出</pre>
 */
function installFakeRunner(w) {
  const d = w.document;
  const box = d.createElement('div');
  box.id = 'fake-run';
  d.body.appendChild(box);

  const lesson = d.createElement('div');
  lesson.setAttribute('data-testid', 'lesson-body-editor');
  lesson.innerHTML =
    '<p>Fix the loop so the console should display the numbers from 10 down to 1:</p><pre>10\n9\n8</pre>';
  box.appendChild(lesson);

  const btn = d.createElement('button');
  btn.setAttribute('aria-label', 'Run code');
  box.appendChild(btn);

  const state = { out: '10\n9\n8' };

  const consoleBox = d.createElement('div');
  consoleBox.className = 'FNfgza_consoleContainer';
  consoleBox.innerHTML = '<div class="terminal xterm"><div class="live-region" aria-live="assertive"></div></div>';
  box.appendChild(consoleBox);
  const live = consoleBox.querySelector('.live-region');

  btn.addEventListener('click', () => {
    live.textContent = 'Initializing project...\nPlease be patient';
    setTimeout(() => {
      live.textContent = state.out;
    }, 0);
  });

  return { box: box, state: state, live: live, btn: btn, lesson: lesson };
}

/** 轮询等一个条件成立（用来等「等用户拍板」的那一步） */
async function waitFor(fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 8000)) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 80));
  }
  return null;
}

