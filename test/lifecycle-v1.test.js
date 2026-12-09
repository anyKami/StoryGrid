import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTask } from 'node:timers/promises';
import { parseJSON, requestJSON } from '../src/llm.js';
import { createDirector } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay } from '../src/state.js';
import { prepareBoard, routes } from '../src/board.js';
import { DEFAULTS } from '../src/types.js';
import { fixture, edge, detail, wild, verdict, advance, endingOutcome } from './fixture.js';

import { chapterAnswer } from './writing-fixture.js';

test('提取推理块后的对象、说明中的代码块，保留正文内括号、引号和标签', () => {
  const expected = { recap: '交出 "{信}" 和 <think>原文</think>。' };
  const json = JSON.stringify(expected);
  assert.deepEqual(
    parseJSON('<THINK>{"猜想":1}</THINK>\n<thinking>[0]</thinking>结算如下 ' + json + '。'),
    expected,
  );
  assert.deepEqual(parseJSON('[说明] 以下是结果：```json\n' + json + '\n```。'), expected);
  for (const bad of [
    '[1]',
    '[{"ok":1}]',
    '{} [1, 2]',
    '{}\n{}',
    '{"a":{"constructor":"no"}}',
    '{"prototype":null}',
    '```json\n{}\n```\n[]',
    '说明 {"nested":{',
    '[{}] {}',
    '```json\n{}\n```\n```json\n{}\n```',
  ]) {
    assert.throws(() => parseJSON(bad));
  }
});

test('说明文字的数字脚注不算额外的 JSON，正文中的脚注保留', () => {
  const json = '{"recap":"获得钥匙[1]"}';
  for (const output of [
    '结果见[1]：' + json + '。参见[ 2 ]',
    '结果见[1]：\n```json\n' + json + '\n```\n参见[ 2 ]',
  ]) {
    assert.deepEqual(parseJSON(output), { recap: '获得钥匙[1]' });
  }
});

test('导演允许新建边省略 choices 或只提供覆盖，普通路线仍须给出行动', async () => {
  const board = prepareBoard(fixture()),
    ctx = { chat: [] };
  let raw;
  const d = createDirector(
    () => ctx,
    () => DEFAULTS,
    async () => structuredClone(raw),
  );
  raw = wild();
  delete raw.choices;
  assert.equal((await d.decide(board, '改变局势')).route, 'wildcard');
  raw.choices = [{ id: raw.links[0].id, actionTitle: '新行动', actionPrompt: '我向前走。' }];
  assert.equal((await d.decide(board, '调整')).choices[0].actionTitle, '新行动');
  raw = advance();
  await assert.rejects(d.decide(board, '上楼', board.edges[0]), /路线行动/);
});

test('分档在指定范围内生成，精确层数与手动终点数量严格生效', async () => {
  const director = createDirector(() => ({ chat: [] }), () => ({ ...DEFAULTS, layers: 7, endings: 3 }),
    async (_ctx, _prefs, prompt) => chapterAnswer(prompt));
  for (const [layers, min, max] of [[undefined, 7, 7], ['', 7, 7], [0, 7, 10], ['0', 7, 10],
    ['short', 4, 7], ['medium', 7, 10], ['long', 10, 20], [4, 4, 4], ['8', 8, 8], [13, 13, 13], [20, 20, 20]]) {
    const b = await director.start({ layers });
    const height = b.nodes[b.endingNodeIds[0]].layer + 1;
    assert.ok(height >= min && height <= max);
    assert.equal(b.endingNodeIds.length, 3);
  }
  for (const endings of [0, '0'])
    assert.ok([2, 3].includes((await director.start({ endings })).endingNodeIds.length));
});

function runGame({ postTurn = true, startAtInn = true } = {}) {
  const raw = fixture();
  const ctx = { chatId: 'port', chat: [{}] },
    prefs = { ...DEFAULTS, postTurn };
  append(ctx.chat[0], { id: 'start', kind: 'start', board: raw });
  if (startAtInn) append(ctx.chat[0], {
    id: 'arrive', kind: 'turn', base: 'start',
    decision: verdict('skip', { target: 'inn', recap: '玩家赶到了驿站。',
      details: ['inn', 'beacon', 'cove'].map(detail) }),
  });
  const calls = [],
    post = [],
    errors = [];
  let sequence = 0;
  const ctxFn = () => ctx,
    s = () => prefs;
  const d = createDirector(ctxFn, s, async (_context, _settings, prompt) => {
    if (prompt.includes('玩家已锁定路线，强制 route=align、target=beacon')) {
      calls.push('pre:ending');
      return verdict('align', { target: 'beacon', recap: '抵达海灯。', outcome: endingOutcome() });
    }
    calls.push('pre');
    return verdict('stay');
  });
  d.settleReply = (board, text, signal) =>
    new Promise((resolve, reject) => post.push({ board, text, signal, resolve, reject }));
  const engine = createEngine({
    context: ctxFn,
    settings: s,
    director: d,
    inject() {},
    save: async () => {},
    changed() {},
    onError: () => 'skip',
    onSettlementError: (e) => errors.push(e),
    uid: () => 'op' + ++sequence,
  });
  const state = () => replay(ctx.chat);
  const find = (id) => routes(state().board).find((e) => e.id === id);
  async function send(text, route, edit = false) {
    if (route) engine.select(route, edit);
    ctx.chat.push({ is_user: true, mes: text });
    await engine.intercept();
  }
  async function receive(text) {
    const m = { mes: text, swipe_id: 0, swipe_info: [{}] };
    ctx.chat.push(m);
    await engine.received(ctx.chat.length - 1, 'normal');
    return m;
  }
  return { ctx, prefs, engine, state, find, send, receive, calls, post, errors };
}
const keyResult = {
  flags: [{ id: 'key', kind: 'hidden_key', text: '获得铜钥匙' }],
  recap: '老船长把铜钥匙交给玩家。',
};
test('楼后请求明确约束 JSON、叙事语言和标记字段', async () => {
  let prompt;
  const director = createDirector(
    () => ({ chat: [] }), () => DEFAULTS,
    async (_ctx, _settings, text) => {
      prompt = text;
      return keyResult;
    },
  );
  await director.settleReply(prepareBoard(fixture()), '老船长交给我铜钥匙。');
  assert.match(prompt, /只返回单个 JSON 对象/);
  assert.match(prompt, /叙事文本用中文/);
  assert.match(prompt, /flag\.id[^。\n]*简短[^。\n]*字母[^。\n]*数字[^。\n]*下划线/);
  assert.match(prompt, /flag\.kind[^。\n]*只能[^。\n]*state[^。\n]*cost[^。\n]*clue[^。\n]*hidden_key/);
});

test('终点走发前裁决；楼后结算不阻塞正文，所得按 Swipe、撤销、删楼重放', async () => {
  const g = runGame();
  await g.send('点亮海灯', g.find('inn_beacon'));
  const m = await g.receive('老船长交给我铜钥匙。');
  assert.deepEqual(g.calls, ['pre:ending']);
  assert.equal(g.state().completedAt, 2);
  assert.deepEqual(g.state().board.outcome, endingOutcome());
  assert.equal(g.post.length, 1);
  assert.ok(g.engine.settling);
  assert.ok(!g.state().board.flags.some(f => f.id === 'key'));
  g.post[0].resolve(keyResult);
  await nextTask();
  assert.ok(g.state().board.flags.some(f => f.id === 'key'));
  assert.equal(g.state().board.nodes.beacon.recap, keyResult.recap);
  assert.deepEqual(
    metadata(m).ops.map((x) => x.kind),
    ['turn', 'settle'],
  );
  await g.engine.received(2, 'normal');
  assert.equal(g.post.length, 1);
  m.swipe_id = 1;
  m.swipe_info.push({});
  m.mes = '老船长未归。';
  await g.engine.intercept('swipe');
  await g.engine.received(2, 'swipe');
  assert.ok(!g.state().board.flags.some(f => f.id === 'key'));
  g.post[1].resolve({ flags: [], recap: '空等一晚。' });
  await nextTask();
  m.swipe_id = 0;
  m.mes = '老船长交给我铜钥匙。';
  assert.ok(g.state().board.flags.some(f => f.id === 'key'));
  append(m, { kind: 'undo', id: 'undo', base: g.state().revision });
  assert.equal(g.state().board.currentNodeId, 'inn');
  assert.equal(g.state().board.flags.length, 0);
  g.ctx.chat.pop();
  assert.equal(g.state().board.currentNodeId, 'inn');
});
test('相同正文重生成复用结算，关闭开关或没有正文时不做楼后请求', async () => {
  const g = runGame();
  await g.send('我观察房间');
  await g.receive('获得铜钥匙');
  g.post[0].resolve(keyResult);
  await nextTask();
  assert.equal(g.calls.length, 1);
  g.ctx.chat.pop();
  await g.engine.intercept('regenerate');
  await g.receive('获得铜钥匙');
  await nextTask();
  assert.equal(g.calls.length, 1);
  assert.equal(g.post.length, 1);
  assert.equal(g.state().board.flags[0].id, 'key');
  for (const [setting, text] of [
    [false, '得到钥匙'],
    [true, '   '],
  ]) {
    const game = runGame({ postTurn: setting });
    await game.send('听');
    await game.receive(text);
    assert.equal(game.post.length, 0);
  }
});
test('常规迷雾路线发前填活，正文中的钥匙在同楼解锁隐藏出口', async () => {
  const raw = fixture();
  raw.edges.push({ ...edge('path', 'gate', 'hidden'), conditionFlag: 'key' });
  const ctx = { chatId: 'c', chat: [{}] };
  append(ctx.chat[0], { kind: 'start', id: 'a', board: raw });
  let pre = 0, post = 0;
  const director = createDirector(() => ctx, () => DEFAULTS, async () => {
    pre++;
    return {
      ...advance(), target: 'path',
      details: ['gate', 'ridge'].map(detail),
      choices: raw.edges
        .filter((e) => e.from === 'path')
        .map(({ id, actionTitle, actionPrompt }) => ({ id, actionTitle, actionPrompt })),
    };
  });
  director.settleReply = async (board, text) => {
    post++;
    assert.equal(board.currentNodeId, 'path');
    assert.equal(board.nodes.gate.hydrated, true);
    assert.ok(!routes(board).some((e) => e.id === 'path_gate'));
    assert.equal(text, '守卫递来铜钥匙。');
    return keyResult;
  };
  const engine = createEngine({
    context: () => ctx, settings: () => DEFAULTS, director,
    inject() {}, save: async () => {}, changed() {},
    onError: assert.fail, onSettlementError: assert.fail,
  });
  const board = () => replay(ctx.chat).board;
  assert.equal(board().nodes.gate.hydrated, false);
  engine.select(routes(board()).find((e) => e.id === 'dock_path'));
  ctx.chat.push({ is_user: true, mes: '去钟楼' });
  await engine.intercept();
  assert.equal(pre, 1);
  assert.equal(post, 0);
  const reply = { mes: '守卫递来铜钥匙。' };
  ctx.chat.push(reply);
  await engine.received(2);
  await nextTask();
  assert.equal(post, 1);
  assert.deepEqual(metadata(reply).ops.map((op) => op.kind), ['turn', 'settle']);
  assert.ok(routes(board()).some((e) => e.id === 'path_gate'));
  assert.equal(board().flags.find((flag) => flag.id === 'key').kind, 'hidden_key');
});

test('发前裁判失败并选择跳过时，正文不补调楼后结算', async () => {
  const g = runGame({ startAtInn: false });
  // The mock returns stay for a locked fog route, so the director rejects it.
  await g.send('去钟楼', g.find('dock_watch'));
  assert.equal(g.calls.length, 1);
  assert.equal(metadata(g.ctx.chat.at(-1)).receipt.op, null);
  await g.receive('守卫递来铜钥匙。');
  await nextTask();
  assert.equal(g.post.length, 0);
  assert.equal(g.state().board.flags.length, 0);
});
test('结算期间切聊天、Swipe、更换正文、写入新 revision 或继续发送均不会落入旧分支', async () => {
  for (const change of ['chat', 'swipe', 'text', 'revision', 'next', 'reset']) {
    const g = runGame();
    await g.send('出发', g.find('inn_beacon'));
    const m = await g.receive('得到铜钥匙');
    if (change === 'chat') g.ctx.chatId = 'elsewhere';
    if (change === 'swipe') m.swipe_id++;
    if (change === 'text') m.mes = '正文被重写';
    if (change === 'revision') append(m, { kind: 'undo', id: 'undo', base: g.state().revision });
    if (change === 'next') await g.send('现在离开');
    if (change === 'reset') g.engine.reset();
    g.post[0].resolve(keyResult);
    await nextTask();
    assert.ok(!metadata(m).ops?.some((op) => op.kind === 'settle'));
    assert.equal(g.engine.settling, false);
    if (['next', 'reset'].includes(change)) assert.equal(g.post[0].signal.aborted, true);
  }
});
test('编辑锁定可取消、清空或改写会释放，保留原句加台词仍按锁定路线裁决', async () => {
  for (const mode of ['cancel', 'clear', 'rewrite', 'append']) {
    const g = runGame(),
      route = g.find('inn_beacon');
    g.engine.select(route, true);
    assert.equal(g.engine.selectedEdge(g.state().board, g.state().revision).id, route.id);
    if (mode === 'cancel') g.engine.clearSelection();
    if (mode === 'clear') assert.ok(g.engine.updateDraft(''));
    await g.send(mode === 'append' ? route.actionPrompt + ' 我敲了三下门。' : '点燃狼烟');
    assert.deepEqual(g.calls, [mode === 'append' ? 'pre:ending' : 'pre']);
  }
});
test('改写行动仅重合「前往」会走自由输入，四字连续或三成双字重合仍锁定', async () => {
  const cases = [
    ['我决定前往码头寻找船长', '前往山寺敲钟', false],
    ['我决定前往北边的旧码头寻找船长', '现在寻找船长', true],
    ['甲乙丙丁戊己庚辛壬癸子', '甲乙与丁戊和庚辛', true],
    ['甲乙丙丁戊己庚辛壬癸子', '甲乙与丁戊', false],
    ['前往码头前往驿站前往钟楼', '前往山寺', false],
  ];
  for (const [original, draft, locked] of cases) {
    const g = runGame();
    await g.send(draft, { ...g.find('inn_beacon'), actionPrompt: original }, true);
    assert.deepEqual(g.calls, [locked ? 'pre:ending' : 'pre'], draft);
    assert.equal(g.state().board.currentNodeId, 'inn');
    await g.receive('行动已记下。');
    assert.equal(g.state().board.currentNodeId, locked ? 'beacon' : 'inn', draft);
  }
});

test('重置终止发前在途 fetch，跳过恢复窗，不写 receipt', async () => {
  const ctx = { chat: [{}], chatId: 'c' },
    prefs = { ...DEFAULTS, mode: 'custom', model: 'test', url: 'http://localhost/v1' };
  append(ctx.chat[0], { id: 'a', kind: 'start', board: fixture() });
  let started,
    requestSignal,
    alerts = 0;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const fetcher = async (_url, { signal }) =>
    new Promise((_, reject) => {
      requestSignal = signal;
      started();
      signal.addEventListener('abort', () => reject(signal.reason));
    });
  const director = createDirector(
    () => ctx,
    () => prefs,
    (c, s, p, _f, signal) => requestJSON(c, s, p, fetcher, signal),
  );
  const engine = createEngine({
    context: () => ctx,
    settings: () => prefs,
    director,
    inject() {},
    save: async () => {},
    onError() {
      alerts++;
    },
    changed() {},
  });
  ctx.chat.push({ is_user: true, mes: '观察' });
  const job = engine.intercept();
  await ready;
  engine.reset();
  await job;
  assert.equal(requestSignal.aborted, true);
  assert.equal(alerts, 0);
  assert.equal(metadata(ctx.chat[1]).receipt, undefined);
});


test('记忆包装和引用内的本轮指令不参与路线裁决，角色正文仍可用于补判', async () => {
  const action = '让她进来，给菲碧微弱引导。\n第二天再去。';
  const input = '以下是用户的本轮输入：\n<本轮用户输入>\n' + action +
    '\n\n> **本轮指令**\n> 角色说话遵循标签规则\n</本轮用户输入>\n历史记忆索引';
  const ctx = { chat: [{ is_user: true, mes: input }] };
  const director = createDirector(() => ctx, () => DEFAULTS, async (_ctx, _s, prompt) => {
    assert.ok(prompt.includes('玩家输入：' + action));
    assert.ok(prompt.includes('正文：她进屋之后，你们约好天亮出发。'));
    assert.doesNotMatch(prompt, /历史记忆索引|标签规则/);
    return verdict('stay');
  });
  await director.decide(prepareBoard(fixture()), input, null, false, undefined, '她进屋之后，你们约好天亮出发。');
});
