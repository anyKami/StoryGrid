import test from 'node:test';
import assert from 'node:assert/strict';
import { requestJSON, parseJSON, endpoint } from '../src/llm.js';
import { createDirector, storyContext } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { DEFAULTS } from '../src/types.js';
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
    ctx.chat.push({ swipe_id: 0, swipe_info: [{}] });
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
  const s = { ...DEFAULTS, model: 'mock', url: 'https://example.test/v1' };
  assert.deepEqual(await requestJSON({ generateRaw: async ({ prompt }) => prompt }, s, '{}'), {});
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
