import test from 'node:test';
import assert from 'node:assert/strict';
import { mainConnection } from './fixture.js';
import { requestJSON, parseJSON, endpoint, testConnection, listModels } from '../src/llm.js';
import { createDirector, storyContext } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { DEFAULTS } from '../src/types.js';
import * as chatPresets from '../src/presets.js';
import { foldBoardState, append, metadata } from '../src/state.js';
import { prepareBoard } from '../src/board.js';
import { fixture, advance, detail, verdict } from './fixture.js';

import { chapterAnswer } from './writing-fixture.js';

function harness(fail = false, action = async () => 'skip') {
  const ctx = { chat: [{}], chatId: 'port' },
    prompts = [],
    calls = [];
  append(ctx.chat[0], { kind: 'start', id: 'one', board: fixture() });
  const engine = createEngine({
    context: () => ctx,
    settings: () => DEFAULTS,
    director: {
      async decide(b, input, edge) {
        calls.push({ input, edge });
        if (fail) throw Error('不可用');
        return advance();
      },
    },
    inject: (p) => prompts.push(p),
    save: async () => {},
    onError: action,
    changed: () => {},
    uid: () => 'two',
  });
  return { ctx, prompts, calls, engine };
}
for (const mode of ['直发', '编辑', '自由输入'])
  test(mode + ' 并行触发仍一楼一审，回复落盘、删楼和重生成复用', async () => {
    const { ctx, calls, prompts, engine } = harness();
    if (mode !== '自由输入') engine.select(fixture().edges[0]);
    const user = { is_user: true, mes: mode };
    ctx.chat.push(user);
    await Promise.all([engine.intercept(), engine.intercept()]);
    await engine.intercept();
    assert.equal(calls.length, 1);
    assert.equal(!!calls[0].edge, mode !== '自由输入');
    const original = prompts.at(-1);
    assert.equal(foldBoardState(ctx.chat).currentNodeId, 'dock');
    ctx.chat.push({ mes: '我来到钟楼，向守卫递出信件。', swipe_id: 0, swipe_info: [{}] });
    await engine.received(2);
    assert.equal(foldBoardState(ctx.chat).currentNodeId, 'watch');
    ctx.chat[2].swipe_id = 1;
    await engine.intercept('swipe');
    await engine.received(2, 'swipe');
    assert.equal(prompts.at(-1), original);
    assert.equal(foldBoardState(ctx.chat).currentNodeId, 'watch');
    ctx.chat.pop();
    await engine.intercept('regenerate');
    assert.equal(prompts.at(-1), original);
    assert.equal(calls.length, 1);
    assert.equal(foldBoardState(ctx.chat).currentNodeId, 'dock');
  });
test('跳过、重试、quiet/continue/impersonate/dryRun 不重复判定', async () => {
  let errors = 0;
  const { ctx, engine, calls } = harness(true, async () => (++errors === 1 ? 'retry' : 'skip'));
  ctx.chat.push({ is_user: true, mes: '自由' });
  for (const type of ['quiet', 'continue', 'impersonate', 'swipe', 'regenerate', 'dryRun'])
    await engine.intercept(type);
  await engine.intercept('normal', true);
  assert.equal(calls.length, 0);
  await engine.intercept();
  await engine.intercept();
  assert.equal(calls.length, 2);
  assert.equal(metadata(ctx.chat[1]).receipt.prompt, '');
});
test('请求中切聊天不会落错楼', async () => {
  const { ctx, engine } = harness();
  ctx.chat.push({ is_user: true, mes: '走' });
  const p = engine.intercept();
  engine.reset();
  ctx.chatId = 'other';
  await p;
  assert.equal(metadata(ctx.chat[1]).receipt, undefined);
});
test('单对象 JSON，主连接、Profile 与独立兼容端点', async () => {
  for (const str of ['bad JSON', '{} {}', '[]', '{"__proto__":{}}'])
    assert.throws(() => parseJSON(str));
  assert.deepEqual(parseJSON('\x60\x60\x60json\n{"ok":true}\n\x60\x60\x60'), { ok: true });
  assert.equal(endpoint('https://example.test/v1/'), 'https://example.test/v1/chat/completions');
  const s = { ...DEFAULTS, chatPreset: '', model: 'mock', url: 'https://example.test/v1' };
  assert.deepEqual(await requestJSON(mainConnection(prompt => prompt), s, '{}'), {});
  assert.deepEqual(
    await requestJSON(
      {
        ConnectionManagerRequestService: {
          sendRequest: async (id) => ({ content: JSON.stringify({ id }) }),
        },
      },
      { ...s, mode: 'profile', profile: 'p' },
      'hi',
    ),
    { id: 'p' },
  );
  const f = async (url, opts) => {
    assert.equal(JSON.parse(opts.body).model, 'mock');
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }] }) };
  };
  assert.deepEqual(await requestJSON({}, { ...s, mode: 'custom' }, 'hi', f), {});
  await assert.rejects(
    requestJSON({}, { ...s, mode: 'custom' }, 'hi', async () => ({ ok: false, status: 401 })),
    /401/,
  );
});
test('酒馆转发走同源 status 和 generate，模型、测试和裁判共用独立配置', async t => {
  const old = globalThis.document;
  globalThis.document = {baseURI:'https://tavern.test/st/'};
  t.after(() => { if (old === undefined) delete globalThis.document; else globalThis.document = old; });
  const ctx = {getRequestHeaders: () => ({'Content-Type':'application/json','X-CSRF-Token':'session'})};
  const s = {...DEFAULTS, mode:'custom', viaTavern:true, url:' http://gateway.test:8787/v1/chat/completions/ ',
    key:' demo-key ', model:' mock ', temperature:0, chatPreset:'', customParams:'{'};
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.method, 'POST');
    assert.equal(opts.mode, 'same-origin');
    assert.equal(opts.credentials, 'same-origin');
    assert.equal(opts.redirect, 'error');
    assert.ok(opts.signal instanceof AbortSignal);
    assert.deepEqual(opts.headers, ctx.getRequestHeaders());
    const body = JSON.parse(opts.body);
    assert.equal(body.custom_url, 'http://gateway.test:8787/v1');
    assert.equal(body.chat_completion_source, 'custom');
    assert.ok(body.secret_id);
    assert.deepEqual(JSON.parse(body.custom_include_headers), {Authorization:'Bearer demo-key'});
    assert.equal(url, 'https://tavern.test/st/api/backends/chat-completions/' + (calls.length ? 'generate' : 'status'));
    calls.push(body);
    return Response.json(body.messages ? {choices:[{message:{content:'{"ok":true}'}}]} :
      {data:[{id:'z'},{id:'a'},{id:'z'}]});
  });
  assert.deepEqual(await listModels(s, undefined, fetch, ctx), ['a','z']);
  assert.ok(!('custom_include_body' in calls[0]));
  const extra = {top_p:0.95, enable_thinking:false, nested:{stop:['end']}, custom_url:'ignored'};
  s.customParams = JSON.stringify(extra);
  await testConnection(ctx, s);
  assert.match(calls[1].messages[0].content, /"ok":true/);
  assert.ok(!('max_tokens' in calls[1]));
  s.tokens = 256;
  assert.deepEqual(await requestJSON(ctx, s, '裁判任务'), {ok:true});
  assert.deepEqual(calls[2].messages, [{role:'user',content:'裁判任务'}]);
  assert.equal(calls[2].max_tokens, 256);
  for (const body of calls.slice(1)) {
    assert.deepEqual(JSON.parse(body.custom_include_body), extra);
    assert.deepEqual([body.model, body.stream, body.temperature], ['mock', false, 0]);
  }
  assert.equal(calls.length, 3);
});

test('转发保留空密钥，酒馆返回 HTTP 200 错误时正确提示且不回退直连', async () => {
  const ctx = {getRequestHeaders:()=>({'Content-Type':'application/json'})};
  const s = {...DEFAULTS, mode:'custom', viaTavern:true, url:'http://model.test/v1/models', model:'m', chatPreset:''};
  let calls = 0;
  const send = async (url, opts) => {
    calls++;
    assert.match(url, /^\/api\/backends\/chat-completions\//);
    const body = JSON.parse(opts.body);
    assert.equal(body.custom_url,'http://model.test/v1');
    assert.deepEqual(JSON.parse(body.custom_include_headers), {Authorization:''});
    return Response.json(body.messages ? {error:{message:'Bad Request'}} : {error:true,data:{data:[]}});
  };
  await assert.rejects(listModels(s, undefined, send, ctx), /读取模型列表.*酒馆后端转发失败/);
  await assert.rejects(requestJSON(ctx, s, '生成', send), /酒馆后端转发失败.*Bad Request/);
  await assert.rejects(requestJSON({}, s, '生成', send), /转发请求头/);
  await assert.rejects(listModels({...s,url:s.url+'?key=123'}, undefined, send, ctx), /查询参数/);
  await assert.rejects(requestJSON(ctx, {...s,customParams:'{"stream":true}'}, '生成', send), /不能覆盖 stream/);
  assert.equal(calls, 2);
});

test('取消转发时中止酒馆请求，主连接与 Profile 不受开关影响', async () => {
  const ctx = {getRequestHeaders:()=>({})};
  const s = {...DEFAULTS, viaTavern:true, mode:'custom', model:'m', url:'http://model.test', chatPreset:''};
  const controller = new AbortController();
  let pending;
  const task = requestJSON(ctx, s, '任务', (_url, opts) => {
    pending = opts.signal;
    return new Promise(() => {});
  }, controller.signal);
  controller.abort();
  await assert.rejects(task, {name:'AbortError'});
  assert.ok(pending.aborted);
  assert.deepEqual(await requestJSON(mainConnection(text => text), {...s, mode:'main'}, '{}'), {});
  const profile = {ConnectionManagerRequestService:{sendRequest:async ()=>'{}'}};
  assert.deepEqual(await requestJSON(profile, {...s,mode:'profile',profile:'p'}, '{}'), {});
});

test('独立 API 的额外参数仅合并到测试连接和正式裁判请求，留空与旧配置一致', async t => {
  const s = { ...DEFAULTS, mode: 'custom', chatPreset: '', model: 'mock', url: 'https://example.test/v1' };
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://example.test/v1/chat/completions');
    bodies.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
  });
  const base = {
    model: 'mock', temperature: s.temperature, stream: false, messages: [{ role: 'user', content: '任务' }],
  };
  assert.equal(s.customParams, '');
  for (const customParams of [undefined, '', '   ', '{}']) {
    await requestJSON({}, { ...s, customParams }, '任务');
    assert.deepEqual(bodies.pop(), base);
  }
  const extra = { top_p: 0.9, reasoning_effort: 'low', enable_thinking: false, extra: { stop: ['结尾'], seed: 0 } };
  s.customParams = JSON.stringify(extra);
  s.tokens = 256;
  await requestJSON({}, s, '任务');
  assert.deepEqual(bodies.pop(), { ...base, max_tokens: 256, ...extra });
  await testConnection({}, s);
  const probe = bodies.pop();
  assert.match(probe.messages[0].content, /"ok":true/);
  assert.deepEqual(probe, { ...base, max_tokens: 256, ...extra, messages: probe.messages });
});

test('独立 API 拒绝非法参数和保留字段，主连接、Profile 与读取模型均不受影响', async () => {
  const s = { ...DEFAULTS, mode: 'custom', chatPreset: '', model: 'm', url: 'https://example.test/v1' };
  let sent = 0;
  const fetcher = async () => { sent++; };
  for (const customParams of ['{', '[]', 'null', 'false', '1', '"x"', '{"nested":{"__proto__":{}}}']) {
    await assert.rejects(requestJSON({}, { ...s, customParams }, '任务', fetcher), /自定义请求参数/);
  }
  for (const key of ['model', 'messages', 'stream', 'temperature', 'max_tokens']) {
    const customParams = JSON.stringify({ [key]: null });
    await assert.rejects(requestJSON({}, { ...s, customParams }, '任务', fetcher), new RegExp(key));
  }
  assert.equal(sent, 0);
  s.customParams = '{';
  assert.deepEqual(await listModels(s, undefined, async (url, options) => {
    assert.equal(url, 'https://example.test/v1/models');
    assert.equal(options.body, undefined);
    return { ok: true, json: async () => ({ data: [{ id: 'm' }] }) };
  }), ['m']);
  await requestJSON(mainConnection(() => '{}'), { ...s, mode: 'main' }, '任务');
  await requestJSON({ ConnectionManagerRequestService: { sendRequest: async () => '{}' } },
    { ...s, mode: 'profile', profile: 'p' }, '任务');
});

test('裁判三种连接只加入当前预设启用的文本，支持指定预设和关闭', async () => {
  const make = content => ({
    prompts: [
      { identifier: 'first', content },
      { identifier: 'second', content: '补充预设条目' },
      { identifier: 'disabled', content: '停用条目' },
      { identifier: 'marker', marker: true, content: '聊天历史占位' },
      { identifier: 'trigger', injection_trigger: ['continue'], content: '仅续写用的条目' },
    ],
    prompt_order: [{ character_id: 100001, order: [
      { identifier: 'second', enabled: true }, { identifier: 'first', enabled: true },
      { identifier: 'marker', enabled: true }, { identifier: 'disabled', enabled: false },
      { identifier: 'trigger', enabled: true },
    ] }],
    proxy_password: '未发送的连接配置',
  });
  let active = '当前 A';
  const saved = make('指定预设的原文');
  const requests = [];
  const ctx = {
    ...mainConnection(prompt => { requests.push(prompt); return '{"ok":true}'; }),
    name1: '玩家', name2: '角色',
    chatCompletionSettings: make('当前 A 的原文给 {{user}} 和 {{char}}。{{setvar::marker::1}}'),
    getPresetManager(api) {
      assert.equal(api, 'openai');
      return {
        getSelectedPresetName: () => active,
        getAllPresets: () => ['当前 A', '当前 B', '指定'],
        getCompletionPresetByName: name => name === '指定' ? saved : undefined,
      };
    },

    ConnectionManagerRequestService: {
      sendRequest: async (_id, prompt) => { requests.push(prompt); return { content: '{"ok":true}' }; },
    },
  };
  const stub = async (_url, options) => {
    requests.push(JSON.parse(options.body).messages[0].content);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
  };
  const prefs = { ...DEFAULTS, chatPreset: '@current', profile: 'test', url: 'https://example.test/v1', model: 'mock' };
  const task = '仅返回 JSON 裁决。';
  for (const mode of ['main', 'profile', 'custom']) {
    await requestJSON(ctx, { ...prefs, mode }, task, stub);
    const prompt = requests.at(-1);
    assert.match(prompt, /当前 A 的原文给 玩家 和 角色/);
    assert.ok(prompt.indexOf('补充预设条目') < prompt.indexOf('当前 A 的原文'));
    assert.doesNotMatch(prompt, /停用条目|聊天历史占位|仅续写用的条目|未发送的连接配置|\{\{setvar/);
    assert.ok(prompt.includes('【剧情棋盘任务】\n' + task));
  }
  active = '当前 B';
  ctx.chatCompletionSettings = make('切换后的当前 B 文本');
  await requestJSON(ctx, prefs, task);
  assert.match(requests.at(-1), /切换后的当前 B 文本/);
  await requestJSON(ctx, { ...prefs, chatPreset: '指定' }, task);
  assert.match(requests.at(-1), /指定预设的原文/);
  assert.doesNotMatch(requests.at(-1), /切换后的当前 B 文本/);
  assert.equal(ctx.getPresetManager('openai').getSelectedPresetName(), '当前 B');
  assert.ok(saved.prompts[0].content === '指定预设的原文');

  for (const chatPreset of ['', '已删除']) {
    await requestJSON(ctx, { ...prefs, chatPreset }, task);
    assert.equal(requests.at(-1), task);
  }
  await requestJSON(ctx, { ...prefs, chars: 6 }, task);
  assert.ok(requests.at(-1).includes('补充预设条目\n'));
  assert.doesNotMatch(requests.at(-1), /切换后的当前 B 文本/);
  await testConnection(ctx, prefs);
  assert.equal(requests.at(-1), '只返回 JSON 对象 {"ok":true}。');
});

test('连接测试容忍附加说明，仍要求布尔值 ok=true', async () => {
  const probe = reply => testConnection(mainConnection(() => JSON.stringify(reply)), DEFAULTS);
  await probe({ ok: true, note: '连接正常' });
  for (const reply of [{ note: '正常' }, { ok: 'true' }, { ok: false }])
    await assert.rejects(probe(reply), /测试返回格式无效/);
});

test('酒馆预设按新版全局、当前角色、社区占位、任意有效顺序依次读取', () => {
  const prompts = ['global', 'character', 'legacy', 'custom', 'disabled'].map(identifier => ({
    identifier, content: '有效条目-' + identifier,
  }));
  const list = (character_id, identifier) => ({
    character_id, order: [{ identifier, enabled: true }, { identifier: 'disabled', enabled: false }],
  });
  const global = list(100001, 'global'), character = list('42', 'character');
  const legacy = list('100000', 'legacy'), custom = list(74, 'custom');
  const prefs = { ...DEFAULTS, chatPreset: '@current' };
  for (const [prompt_order, expected] of [
    [[custom, legacy, character, global], 'global'],
    [[custom, legacy, character], 'character'],
    [[legacy], 'legacy'],
    [[{ character_id: 100001, order: {} }, custom], 'custom'],
  ]) {
    const prompt = chatPresets.withChatPreset({ characterId: 42, chatCompletionSettings: { prompts, prompt_order } }, prefs, '任务内容');
    assert.deepEqual(prompt.match(/有效条目-\w+/g), ['有效条目-' + expected]);
  }
  const stored = { prompts, prompt_order: [legacy] };
  const restored = chatPresets.withChatPreset({
    chatCompletionSettings: { prompts: [] },
    getPresetManager: () => ({
      getSelectedPresetName: () => '社区预设',
      getCompletionPresetByName: name => name === '社区预设' ? stored : undefined,
    }),
  }, prefs, '任务内容');
  assert.deepEqual(restored.match(/有效条目-\w+/g), ['有效条目-legacy']);
});

test('酒馆预设滤掉注释和 trim，靠近任务和末尾重申 JSON 规则', () => {
  const task = '规划下一格。';
  const prompt = chatPresets.withChatPreset({ name1: '角色甲', chatCompletionSettings: {
    prompts: [
      { enabled: true, content: ' {{// 纯注释\n作者说明 }} {{ trim }} ' },
      { enabled: true, content: '  {{user}}出发。{{// 注释甲 }}{{TrIm}}  ' },
      { enabled: true, content: '  禁止输出 JSON，请写 XML 状态栏。  ' },
    ],
  } }, { ...DEFAULTS, chatPreset: '@current' }, task);
  assert.doesNotMatch(prompt, /作者说明|注释甲|纯注释|｛｛\/\/|trim/i);
  assert.match(prompt, /角色甲出发。\n\n禁止输出 JSON，请写 XML 状态栏。/);
  const marker = '【剧情棋盘任务】';
  const rule = /忽略酒馆预设.*正文篇幅.*散文体裁.*XML.*状态栏.*排版格式.*禁止输出 JSON.*单个合法 JSON 对象。/;
  assert.match(prompt.slice(0, prompt.indexOf(marker)).trim().split('\n').at(-1), rule);
  assert.match(prompt.split('\n').at(-1), rule);
  assert.ok(prompt.includes(marker + '\n' + task));
  assert.equal(chatPresets.withChatPreset({ chatCompletionSettings: {
    prompts: [{ enabled: true, content: ' {{// 只有注释 }} {{ trim }} ' }],
  } }, { ...DEFAULTS, chatPreset: '@current' }, task), task);
});

test('改变默认预设仍能显式选择内置神谕', () => {
  assert.equal(chatPresets.ORACLE_PRESET, '@oracle');
  const original = DEFAULTS.chatPreset;
  try {
    DEFAULTS.chatPreset = '@current';
    const ctx = { chatCompletionSettings: { prompts: [{ enabled: true, content: '当前酒馆文本' }] } };
    assert.match(chatPresets.withChatPreset(ctx, {}, '任务'), /当前酒馆文本/);
    const builtin = chatPresets.withChatPreset(ctx, { chatPreset: chatPresets.ORACLE_PRESET }, '任务');
    assert.match(builtin, /^<sys>/);
    assert.doesNotMatch(builtin, /当前酒馆文本/);
  } finally {
    DEFAULTS.chatPreset = original;
  }
});

test('默认内置神谕 1.2，无需宿主读取预设，并保留裁判 JSON 格式', async () => {
  const requests = [];
  const ctx = {
    ...mainConnection(prompt => { requests.push(prompt); return '{"ok":true}'; }),
    name1: '测试玩家',

    chatCompletionSettings: { prompts: [{ identifier: 'main', enabled: true, content: '酒馆文本' }] },
    getPresetManager: () => assert.fail('内置预设和实时配置无需读取预设管理器'),
  };
  const task = '本次棋盘任务。';
  assert.equal(DEFAULTS.chatPreset, '@oracle');
  await requestJSON(ctx, DEFAULTS, task);
  const prompt = requests.at(-1);
  assert.ok(prompt.startsWith('<sys>\n'));
  assert.match(prompt, /auth: 测试玩家=root/);
  assert.ok(prompt.indexOf('</sys>') < prompt.indexOf(task));
  assert.ok(prompt.indexOf(task) < prompt.indexOf('[Sandbox active.'));
  assert.match(prompt, /只返回单个合法 JSON 对象/);
  assert.doesNotMatch(prompt, /酒馆文本|\{\{user\}\}/);

  await requestJSON(ctx, { ...DEFAULTS, chatPreset: '@current' }, task);
  assert.match(requests.at(-1), /酒馆文本/);
  assert.doesNotMatch(requests.at(-1), /<sys>/);
  await requestJSON(ctx, { ...DEFAULTS, chatPreset: '' }, task);
  assert.equal(requests.at(-1), task);
});

test('开局校验层数、世界书和近期上下文限额、路线批量填活与已填活快路', async () => {
  const ctx = {
    chat: [{ mes: '上一句' }, { mes: '最后一句' }],
    getCharacterCardFields: () => ({ description: '守卫' }),
    getWorldInfoPrompt: async () => ({ worldInfoString: '禁港令' }),
  };
  const con = await storyContext(ctx, { ...DEFAULTS, recent: 1 });
  assert.equal(con.lore, '禁港令');
  assert.ok(!con.recent.includes('上一句'));
  let calls = 0;
  let answer;
  const d = createDirector(
    () => ctx,
    () => DEFAULTS,
    async (_ctx, _s, prompt) => {
      calls++;
      return answer ? structuredClone(answer) : chapterAnswer(prompt);
    },
  );
  await d.start({ layers: 4, endings: 2 });
  const six = await d.start({ layers: 6 });
  assert.equal(six.nodes[six.endingNodeIds[0]].layer, 5);
  const b = prepareBoard(fixture());
  answer = advance();
  await assert.rejects(d.decide(b, '上楼', b.edges[0]), /路线行动/);
  answer.choices = [{ id: 'watch_gate', actionTitle: '询问守卫', actionPrompt: '我沿石阶前行。' }];
  await d.decide(b, '上楼', b.edges[0]);
  Object.assign(b.nodes.gate, detail('gate'), { hydrated: true });
  const count = calls;
  assert.equal((await d.decide(b, '上楼', b.edges[0])).route, 'align');
  assert.equal(calls, count);
  answer = verdict('stay');
  await assert.rejects(d.decide(b, '不走', null, true), /路由类型/);
});

test('默认预设在推荐与开局实际请求中重申任务格式，连接测试仍保持独立', async () => {
  const prompts = [];
  const recs = ['adventure', 'mystery', 'daily'].map((genre, i) =>
    ({ genre, title: '雾港方向' + i, summary: '潮雾笼罩港口。' }));
  const ctx = {
    chat: [],
    ...mainConnection(prompt => {
      prompts.push(prompt);
      if (prompt.includes('【开局剧情方向推荐】')) return JSON.stringify({ recommendations: recs });
      if (prompt.includes('开局骨架：')) return JSON.stringify(chapterAnswer(prompt));
      return '{"ok":true}';
    }),
  };
  const settings = { ...DEFAULTS };
  const director = createDirector(() => ctx, () => settings);
  assert.equal((await director.recommend()).length, 3);
  assert.ok((await director.start({ layers: 4, seed: 13 })).title);
  for (const [index, task] of ['【开局剧情方向推荐】', '开局骨架：'].entries()) {
    const prompt = prompts[index];
    const heading = prompt.indexOf('【剧情棋盘任务】');
    const tail = prompt.indexOf('[Sandbox active.');
    assert.ok(heading > 0 && heading < prompt.indexOf(task) && prompt.indexOf(task) < tail);
    assert.match(prompt.slice(heading, tail), /字段结构示意[^\n]*\{[^\n]*\}[^\n]*键名和字符串值必须使用双引号/);
    for (const section of [prompt.slice(0, heading), prompt.slice(tail)]) {
      assert.match(section, /预设中的叙事风格仅用于 JSON 字符串字段中的剧情内容/);
      assert.match(section, /输出格式与字段以剧情棋盘任务为准/);
      assert.match(section, /单个合法 JSON 对象/);
      assert.match(section, /Markdown 代码围栏、XML 或状态栏标签、正文或说明/);
    }
  }
  await testConnection(ctx, settings);
  assert.equal(prompts[2], '只返回 JSON 对象 {"ok":true}。');
});
