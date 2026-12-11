import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DEFAULTS } from '../src/types.js';
import { prepareBoard, routes } from '../src/board.js';
import { transition } from '../src/transitions.js';
import {
  append,
  foldBoardState,
  metadata,
  operationId,
  replay,
  writeMetadata,
} from '../src/state.js';
import { requestMain, resolveHostModule } from '../src/main-request.js';
import { requestJSON, testConnection, listModels } from '../src/llm.js';
import { createDirector } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { mainConnection, fixture, detail, advance, wild, verdict, replan, node, edge, endingOutcome } from './fixture.js';

test('HTTP 局域网浏览器缺少 randomUUID 时仍能创建操作编号', () => {
  const random = { getRandomValues: (buffer) => buffer.fill(171) };
  assert.equal(operationId(random), 'ab'.repeat(16));
});
test('锚点判定随重绘和撤销一同回滚', () => {
  const msg = {};
  append(msg, { id: 'start', kind: 'start', board: fixture() });
  append(msg, { id: 'change', base: 'start', kind: 'turn', decision: replan() });
  assert.equal(replay([msg]).lastReview.audit.stage, false);
  assert.deepEqual(replay([msg]).lastReview.anchors, fixture().anchors);
  append(msg, { id: 'undo', base: 'change', kind: 'undo' });
  assert.equal(replay([msg]).lastReview, null);
});
test('填活奇招和重绘出边均不会改写传入 op 或 board', () => {
  for (const d of [wild(), replan()]) {
    const b = prepareBoard(fixture());
    const e = d.links?.[0] ?? d.replacement.edges[0];
    if (d.node) d.choices = [{ id: e.id, actionTitle: '新路线', actionPrompt: '我重新寻找线索。' }];
    else e.actionTitle = '新路线';
    const originals = structuredClone([b, d]);
    const first = transition(b, d);
    first.edges.at(-1).actionTitle = '测试读取结果的隔离';
    assert.deepEqual([b, d], originals);
    assert.deepEqual(transition(b, d), transition(...originals));
  }
});
test('重绘在第二层发生时保留此前战报与行动路径，封存旧下游', () => {
  const first = transition(prepareBoard(fixture()), advance()),
    r = replan('watch', 1);
  const next = transition(first, r);
  assert.deepEqual(next.nodes.dock, first.nodes.dock);
  assert.equal(next.nodes.watch.status, 'current');
  assert.equal(next.currentNodeId, 'watch');
  assert.deepEqual(next.endingNodeIds, ['isle', 'town']);
  assert.ok(next.archive[0].nodes.some((n) => n.id === 'beacon'));
  assert.equal(next.nodes.beacon, undefined);
});
test('同一 AI 楼两个 swipe 可以有不同的撤销历史，切换后续旧增量不会串支', () => {
  const chat = [{}, { swipe_id: 0, swipe_info: [{}, {}] }, {}],
    reply = chat[1];
  append(chat[0], { id: 'a', kind: 'start', board: fixture() });
  append(reply, { id: 'b', kind: 'turn', base: 'a', decision: advance() });
  append(chat[2], { id: 'c', kind: 'start', base: 'b', board: fixture() });
  reply.swipe_id = 1;
  append(reply, { id: 'w', kind: 'turn', base: 'a', decision: wild() });
  assert.equal(foldBoardState(chat).currentNodeId, 'cart');
  append(reply, { id: 'u', kind: 'undo', base: 'w' });
  assert.equal(foldBoardState(chat).currentNodeId, 'dock');
  reply.swipe_id = 0;
  assert.equal(foldBoardState(chat, 1).currentNodeId, 'watch');
  assert.equal(foldBoardState(chat).currentNodeId, 'dock');
});
test('所选 Swipe 独立保存棋盘元数据', () => {
  const m = { swipe_id: 3, extra: { storyGrid: { legacy: 1 }, other: 1 } };
  assert.deepEqual(metadata(m), {});
  writeMetadata(m, { test: true });
  assert.equal(m.extra.other, 1);
  assert.equal(m.swipe_info[3].extra.storyGridMap.test, true);
  m.swipe_id = 2;
  assert.deepEqual(metadata(m), {});
  delete m.swipe_info;
  assert.deepEqual(metadata(m), {});
});
test('未知格在入场时翻牌，条件标记点亮隐藏终点，结算后可撤销', () => {
  let b = prepareBoard(fixture());
  const action = verdict('align', {
    target: 'ferry',
    recap: '登舟',
    details: ['gate', 'inn'].map(detail),
  });
  assert.throws(() => transition(b, action), /翻牌/);
  action.details.push({ ...detail('ferry'), title: '渡船上的旧友' });
  b = transition(b, action);
  assert.equal(b.nodes.ferry.revealed, true);
  b = transition(
    b,
    verdict('align', { target: 'inn', recap: '抵达驿站', details: ['beacon', 'cove'].map(detail) }),
  );
  assert.deepEqual(
    routes(b).map((e) => e.to),
    ['beacon'],
  );
  b = transition(
    b,
    verdict('stay', { flags: [{ id: 'key', kind: 'hidden_key', text: '旧船长的信物' }] }),
  );
  assert.deepEqual(
    routes(b).map((e) => e.to),
    ['beacon', 'cove'],
  );
  assert.equal(
    transition(b, verdict('align', { target: 'cove', recap: '重订密约', outcome: endingOutcome() })).status,
    'completed',
  );
});
test('Schema 拒绝跨视野填活、错误 stay 字段、主键碰撞和无出口重绘', () => {
  const b = prepareBoard(fixture()),
    far = advance();
  far.details.push(detail('cove'));
  assert.throws(() => transition(b, far), /视野/);
  assert.throws(() => transition(b, verdict('stay', { target: 'watch' })));
  const w = wild();
  w.links[0].id = 'dock_watch';
  assert.throws(() => transition(b, w), /重复/);
  const r = replan();
  r.replacement.nodes.push(node('lost', 2, 'rest', '断线'));
  assert.throws(() => transition(b, r));
});
test('自定义模型列表使用同一 API 路径和 Key，拒绝错误响应', async () => {
  const settings = {
    ...DEFAULTS,
    url: ' \thttps://api.example.test/openai/v1/chat/completions \n',
    key: ' \tdemo \n',
  };
  const result = await listModels(settings, undefined, async (url, options) => {
    assert.equal(url, 'https://api.example.test/openai/v1/models');
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, 'Bearer demo');
    assert.equal(options.redirect, undefined);
    return { ok: true, json: async () => ({ data: [{ id: 'z' }, { id: 'a' }, { id: 'z' }] }) };
  });
  assert.deepEqual(result, ['a', 'z']);
  await assert.rejects(listModels(settings, undefined, async () => ({ ok: false, status: 401 })), /401/);
  await assert.rejects(listModels(settings, undefined, async () => ({ ok: true, json: async () => ({ data: [] }) })), /模型/);
});

test('独立接口与模型列表实际跟随本机 308 跳转，保留查询参数与 POST 请求体', { timeout: 10000 }, async t => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ method: req.method, path: req.url, body });
    if (!req.url.includes('/?')) {
      res.writeHead(308, { Location: req.url.replace('?', '/?') });
      return res.end();
    }
    const reply = req.method === 'GET' ? { data: [{ id: 'local' }] }
      : { choices: [{ message: { content: '{"ok":true}' } }] };
    res.end(JSON.stringify(reply));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const query = '?api-version=2024-06-01&route=a%2Fb';
  const url = 'http://127.0.0.1:' + server.address().port + '/v1' + query;
  const s = { ...DEFAULTS, mode: 'custom', model: 'local', chatPreset: '', url };
  assert.deepEqual(await listModels(s), ['local']);
  assert.deepEqual(await requestJSON({}, s, '演练'), { ok: true });
  assert.deepEqual(calls.map(c => c.method + ' ' + c.path), [
    'GET /v1/models' + query, 'GET /v1/models/' + query,
    'POST /v1/chat/completions' + query, 'POST /v1/chat/completions/' + query,
  ]);
  assert.equal(calls[2].body, calls[3].body);
  assert.equal(JSON.parse(calls[3].body).messages[0].content, '演练');
});

test('独立裁判请求清理旧设置中的空白，拒绝空白模型名', async () => {
  const settings = {
    ...DEFAULTS,
    mode: 'custom',
    url: ' \thttps://api.example.test/v1 \n',
    key: ' \tdemo \n',
    model: ' fixture ',
  };
  const result = await requestJSON({}, settings, 'test', async (url, options) => {
    assert.equal(url, 'https://api.example.test/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer demo');
    assert.equal(JSON.parse(options.body).model, 'fixture');
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
  });
  assert.deepEqual(result, { ok: true });
  await assert.rejects(requestJSON({}, { ...settings, model: ' ' }, 'test', assert.fail), /模型名/);
});

test('输出上限为 0 时沿用接口默认，显式整数在三种连接中生效', async () => {
  const settings = { ...DEFAULTS, model: 'fixture', url: 'https://api.example.test/v1' };
  assert.equal(settings.tokens, 0);
  for (const tokens of [0, 32, 131072]) {
    const s = { ...settings, tokens };
    const expected = tokens || undefined;
    await requestJSON(mainConnection((_prompt, payload) => {
      assert.equal(payload.max_tokens, expected);
      return '{}';
    }), s, 'test');
    await requestJSON({
      ConnectionManagerRequestService: {
        sendRequest: async (_id, _prompt, maxTokens) => {
          assert.equal(maxTokens, expected);
          return { content: '{}' };
        },
      },
    }, { ...s, mode: 'profile', profile: 'p' }, 'test');
    await requestJSON({}, { ...s, mode: 'custom' }, 'test', async (_url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(Object.hasOwn(body, 'max_tokens'), tokens > 0);
      assert.equal(body.max_tokens, expected);
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }] }) };
    });
  }
  for (const tokens of [1, 31, 32.5, 131073])
    await assert.rejects(requestJSON({}, { ...settings, tokens }, 'test'), /输出 Token/);
});

test('主连接手动取消和超时均断开各自的 HTTP 请求，随后可重试', { timeout: 10000 }, async t => {
  let arrived, closed;
  const server = createServer((req, res) => {
    if (req.url === '/retry') return res.end('{}');
    res.once('close', () => closed());
    arrived();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const ctx = mainConnection(async (prompt, _payload, signal) =>
    (await fetch(origin + prompt, { signal })).text());
  const settings = { ...DEFAULTS, chatPreset: '', timeout: 1 };
  for (const timeout of [false, true]) {
    const controller = new AbortController();
    const started = new Promise(resolve => { arrived = resolve; });
    const stopped = new Promise(resolve => { closed = resolve; });
    const result = requestJSON(ctx, settings, '/pending', undefined, controller.signal);
    const rejected = assert.rejects(result, timeout ? /超时/ : { name: 'AbortError' });
    await started;
    if (!timeout) controller.abort();
    await rejected;
    await stopped;
    assert.deepEqual(await requestJSON(ctx, settings, '/retry'), {});
  }
});

test('主连接隔离正文钩子和宏，在预设、请求和最终载荷上关闭流式', async () => {
  const signal = new AbortController().signal;
  const text = '资料 {{setvar::x::1}} {{incvar::y}}';
  const ctx = mainConnection(prompt => {
    assert.equal(prompt, text);
    return '{"ok":true}';
  });
  ctx.substituteParams = assert.fail;
  ctx.eventTypes = { CHAT_COMPLETION_PROMPT_READY: 'prompt', CHAT_COMPLETION_SETTINGS_READY: 'settings' };
  ctx.eventSource = { emit: assert.fail };
  const service = ctx.ChatCompletionService;
  const build = service.presetToGeneratePayload;
  service.presetToGeneratePayload = async (settings, overrides, request) => {
    assert.equal(settings.stream_openai, true);
    assert.deepEqual(overrides, { stream_openai: false, openai_max_tokens: 128 });
    assert.equal(request.stream, false);
    assert.deepEqual(request.messages, [{ role: 'user', content: text }]);
    return { ...await build(settings, overrides, request), stream: true };
  };
  const run = () => requestMain(ctx, text, 128, signal);
  assert.deepEqual(JSON.parse(await run()), { ok: true });
  service.sendRequest = async () => '{}';
  assert.equal(await run(), '{}');
  service.sendRequest = async () => async function* () {};
  await assert.rejects(run(), /返回了流式响应/);
  for (const override of [{ ChatCompletionService: undefined }, { ChatCompletionService: {} }, { getChatCompletionModel: null }]) {
    await assert.rejects(requestMain({ ...ctx, ...override }, text, 0, signal), /升级酒馆或改用独立兼容端点/);
  }
});

test('宿主模块按页面根目录或部署子路径解析', t => {
  for (const base of ['https://example.test/', 'https://example.test/st/']) {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: base } });
    assert.equal(resolveHostModule('/scripts/textgen-settings.js'), base + 'scripts/textgen-settings.js');
  }
  t.after(() => { delete globalThis.document; });
});

test('主连接在酒馆组装提示词期间取消，不派发迟到请求', async () => {
  let release, began;
  const ready = new Promise(resolve => { began = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const ctx = mainConnection(() => { calls++; return '{}'; });
  const build = ctx.ChatCompletionService.presetToGeneratePayload;
  ctx.ChatCompletionService.presetToGeneratePayload = async (...args) => {
    began();
    await gate;
    return build(...args);
  };
  const controller = new AbortController();
  const request = requestJSON(ctx, DEFAULTS, 'test', undefined, controller.signal);
  await ready;
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
});

test('文本类主连接保留宿主格式与输出上限，按请求传递取消信号', async () => {
  for (const api of ['textgenerationwebui', 'novel', 'kobold', 'koboldhorde']) {
    const signal = new AbortController().signal;
    const text = '任务 {{setvar::x::1}} $&';
    const expectedPrompt = '宿主格式 ' + text;
    const modules = {
      '/script.js': { createRawPrompt: slot => {
        assert.ok(!slot.includes('{{'), '宿主的宏处理器只能接触占位符');
        return '宿主格式 ' + slot;
      }, amount_gen: 432, getGenerateUrl: name => '/' + name },
      '/scripts/textgen-settings.js': { getTextGenGenerationData: (prompt, length) => ({ prompt, length, stream: true, streaming: true }) },
      '/scripts/nai-settings.js': { nai_settings: {}, novelai_settings: [], novelai_setting_names: {},
        getNovelGenerationData: (prompt, _preset, length) => ({ prompt, length }) },
      '/scripts/kai-settings.js': { kai_settings: {}, koboldai_settings: [], koboldai_setting_names: {},
        getKoboldGenerationData: (prompt, _preset, length) => ({ prompt, length }) },
      '/scripts/horde.js': { generateHorde: (_prompt, data, received) => {
        assert.equal(received, signal);
        assert.deepEqual(data, { prompt: expectedPrompt, length: 432 });
        return { text: '{}' };
      } },
    };
    const ctx = { mainApi: api, eventTypes: { GENERATE_AFTER_COMBINE_PROMPTS: 'combine' },
      eventSource: { emit: assert.fail }, getRequestHeaders: () => ({}), extractMessageFromData: result => result.text };
    const fetcher = (url, options) => {
      assert.equal(url, '/' + api);
      assert.equal(options.signal, signal);
      assert.deepEqual(JSON.parse(options.body), { prompt: expectedPrompt, length: 432, stream: false,
        ...(api === 'textgenerationwebui' && { streaming: false }) });
      return Response.json({ text: '{}' });
    };
    assert.equal(await requestMain(ctx, text, 0, signal, fetcher, path => modules[path]), '{}');
  }
});

test('独立接口报告模型输出截断，普通格式错误保留 JSON 诊断', async () => {
  const s = { ...DEFAULTS, mode: 'custom', model: 'logic', url: 'https://example.test/v1' };
  const call = (reason, content) => requestJSON({}, s, '任务', async () =>
    Response.json({ choices: [{ finish_reason: reason, message: { content } }] }));
  await assert.rejects(call('length', '{"recommendations":['), /Token 上限.*截断.*finish_reason=length/);
  await assert.rejects(call('stop', '{"recommendations":['), /括号不完整/);
  assert.deepEqual(await call('stop', '{}'), {});
  assert.deepEqual(await call('length', '{}'), {});
});

test('独立接口报错附带 JSON 消息、截断纯文本，或在读取失败时保留状态码', async () => {
  const settings = { ...DEFAULTS, mode: 'custom', model: 'fixture', url: 'https://api.example.test/v1' };
  for (const call of [
    (fetcher) => requestJSON({}, settings, 'test', fetcher),
    (fetcher) => listModels(settings, undefined, fetcher),
  ]) {
    await assert.rejects(
      call(async () => ({ ok: false, status: 400, text: async () => '{"error":{"message":"模型输出上限为 8192"}}' })),
      /HTTP 400.*模型输出上限为 8192/,
    );
    await assert.rejects(
      call(async () => ({ ok: false, status: 502, text: async () => '故障'.repeat(90) + '超长末尾' })),
      (error) => error.message.endsWith('故障'.repeat(80)),
    );
    await assert.rejects(
      call(async () => ({ ok: false, status: 503, text: async () => { throw new Error('stream'); } })),
      /HTTP 503/,
    );
  }
});

test('真实本机 HTTP 兼容接口的 Content-Type、地址、模型、JSON 校验与连接测试', async () => {
  let requests = 0;
  const api = createServer(async (req, res) => {
    requests++;
    let text = '';
    for await (const c of req) text += c;
    const body = JSON.parse(text);
    assert.equal(req.headers['content-type'], 'application/json');
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(body.model, 'fixture');
    assert.equal(body.stream, false);
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }));
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  try {
    await testConnection(
      {},
      {
        ...DEFAULTS,
        mode: 'custom',
        model: 'fixture',
        url: 'http://127.0.0.1:' + api.address().port + '/v1',
      },
    );
    assert.equal(requests, 1);
  } finally {
    api.close();
    await once(api, 'close');
  }
});
test('主连接超时放行，世界书读取超时不会发起迟到的裁判请求', async () => {
  const forever = new Promise(() => {}),
    s = { ...DEFAULTS, timeout: 1 };
  let calls = 0;
  const director = createDirector(
    () => ({ chat: [], getWorldInfoPrompt: () => forever }),
    () => s,
    () => {
      calls++;
      return {};
    },
  );
  await Promise.all([
    assert.rejects(requestJSON(mainConnection(() => forever), s, 'test'), /超时/),
    assert.rejects(director.start(), /上下文超时/),
  ]);
  assert.equal(calls, 0);
});
test('裁判快照临时保存失败时正文仍取得同一个剧本，回复收到后补写', async () => {
  const ctx = { chat: [{}, { is_user: true, mes: '向守卫问路' }], chatId: 'a' };
  append(ctx.chat[0], { kind: 'start', id: 'a', board: fixture() });
  let tries = 0,
    error,
    prompt;
  const e = createEngine({
    context: () => ctx,
    settings: () => DEFAULTS,
    director: { decide: async () => advance() },
    inject: (p) => (prompt = p),
    save: async () => {
      if (!tries++) throw Error('暂时离线');
    },
    onPersistenceError: (e) => (error = e.message),
    uid: () => 'b',
    changed() {},
  });
  await e.intercept();
  assert.equal(error, '暂时离线');
  assert.match(prompt, /钟楼守卫/);
  ctx.chat.push({ mes: '守卫接过信件，指向钟楼内的台阶。' });
  await e.received(2);
  assert.equal(foldBoardState(ctx.chat).currentNodeId, 'watch');
});
