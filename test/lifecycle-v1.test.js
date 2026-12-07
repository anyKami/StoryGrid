import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTask } from 'node:timers/promises';
import { parseJSON, requestJSON } from '../src/llm.js';
import { createDirector } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay } from '../src/state.js';
import { prepareBoard, routes } from '../src/board.js';
import { DEFAULTS } from '../src/types.js';
import { fixture, node, edge, detail, replan, wild, verdict, advance } from './fixture.js';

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
  for (const decision of [wild(), replan()]) {
    raw = decision;
    delete raw.choices;
    const stored = await d.decide(board, '改变局势');
    assert.equal(stored.route, decision.route);
    const first = (decision.links ?? decision.replacement.edges)[0];
    raw.choices = [{ id: first.id, actionTitle: '新行动', actionPrompt: '我向前走。' }];
    assert.equal((await d.decide(board, '调整')).choices[0].actionTitle, '新行动');
  }
  raw = advance();
  await assert.rejects(d.decide(board, '上楼', board.edges[0]), /路线行动/);
});

function linearBoard(count) {
  const b = { ...fixture(), nodes: {}, edges: [], currentNodeId: 'n0', endingNodeIds: ['n' + (count - 1)] };
  for (let layer = 0; layer < count; layer++) {
    const id = 'n' + layer;
    b.nodes[id] = node(id, layer, layer === count - 1 ? 'ending' : 'story', '本层剧情');
    if (layer) b.edges.push(edge('n' + (layer - 1), id));
  }
  return b;
}
test('数字和字符串 0 采用中篇范围，空字符串和缺省使用设置', async () => {
  const d = createDirector(
    () => ({ chat: [] }),
    () => ({ ...DEFAULTS, layers: 7, endings: 3 }),
    async () => linearBoard(8),
  );
  for (const value of [0, '0'])
    assert.equal((await d.start({ layers: value, endings: value })).id, 'harbor');
  for (const value of ['', undefined])
    await assert.rejects(d.start({ layers: value, endings: value }), /层数/);
});

test('短中长篇校验实际层数上下限，手动 4–20 层按选定层数生成', async () => {
  let count, prompt;
  const director = createDirector(() => ({ chat: [] }), () => DEFAULTS, async (_ctx, _prefs, text) => {
    prompt = text;
    return linearBoard(count);
  });
  for (const [layers, min, max] of [[undefined, 7, 10], [0, 7, 10], ['0', 7, 10], ['short', 4, 7], ['medium', 7, 10], ['long', 10, 20]]) {
    for (count of [min, max]) {
      await director.start({ layers });
      assert.ok(prompt.includes(min + '–' + max));
    }
    for (count of [min - 1, max + 1]) await assert.rejects(director.start({ layers }), /层数/);
  }
  for (count of [4, 8, 13, 20]) await director.start({ layers: String(count) });
  count = 19;
  await assert.rejects(director.start({ layers: 20 }), /层数/);
});

function runGame({ postTurn = true } = {}) {
  const raw = fixture();
  // Shared successors already hydrated by the start node. The inn move is a zero-call route.
  raw.edges.push(edge('dock', 'inn'), edge('dock', 'beacon'), {
    ...edge('dock', 'cove', 'hidden'),
    conditionFlag: 'key',
  });
  const ctx = { chatId: 'port', chat: [{}] },
    prefs = { ...DEFAULTS, postTurn };
  append(ctx.chat[0], { id: 'start', kind: 'start', board: raw });
  const calls = [],
    post = [],
    errors = [];
  let sequence = 0;
  const ctxFn = () => ctx,
    s = () => prefs;
  const d = createDirector(ctxFn, s, async () => {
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

test('快路零发前请求；不阻塞正文，结算即时解锁并按 Swipe、撤销、删楼重放', async () => {
  const g = runGame();
  await g.send('去驿站', g.find('dock_inn'));
  const m = await g.receive('老船长交给我铜钥匙。');
  assert.deepEqual(g.calls, []);
  assert.equal(g.post.length, 1);
  assert.ok(g.engine.settling);
  assert.ok(!g.find('inn_cove'));
  g.post[0].resolve(keyResult);
  await nextTask();
  assert.ok(g.find('inn_cove'));
  assert.equal(g.state().board.nodes.inn.recap, keyResult.recap);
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
  assert.ok(!g.find('inn_cove'));
  g.post[1].resolve({ flags: [], recap: '空等一晚。' });
  await nextTask();
  m.swipe_id = 0;
  m.mes = '老船长交给我铜钥匙。';
  assert.ok(g.find('inn_cove'));
  append(m, { kind: 'undo', id: 'undo', base: g.state().revision });
  assert.equal(g.state().board.currentNodeId, 'dock');
  assert.equal(g.state().board.flags.length, 0);
  g.ctx.chat.pop();
  assert.equal(g.state().board.currentNodeId, 'dock');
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
  raw.edges.push({ ...edge('watch', 'inn', 'hidden'), conditionFlag: 'key' });
  const ctx = { chatId: 'c', chat: [{}] };
  append(ctx.chat[0], { kind: 'start', id: 'a', board: raw });
  let pre = 0, post = 0;
  const director = createDirector(() => ctx, () => DEFAULTS, async () => {
    pre++;
    return {
      ...advance(),
      details: ['gate', 'inn'].map(detail),
      choices: raw.edges
        .filter((e) => e.from === 'watch')
        .map(({ id, actionTitle, actionPrompt }) => ({ id, actionTitle, actionPrompt })),
    };
  });
  director.settleReply = async (board, text) => {
    post++;
    assert.equal(board.currentNodeId, 'watch');
    assert.equal(board.nodes.inn.hydrated, true);
    assert.ok(!routes(board).some((e) => e.id === 'watch_inn'));
    assert.equal(text, '守卫递来铜钥匙。');
    return keyResult;
  };
  const engine = createEngine({
    context: () => ctx, settings: () => DEFAULTS, director,
    inject() {}, save: async () => {}, changed() {},
    onError: assert.fail, onSettlementError: assert.fail,
  });
  const board = () => replay(ctx.chat).board;
  assert.equal(board().nodes.inn.hydrated, false);
  engine.select(routes(board()).find((e) => e.id === 'dock_watch'));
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
  assert.ok(routes(board()).some((e) => e.id === 'watch_inn'));
  assert.equal(board().flags.find((flag) => flag.id === 'key').kind, 'hidden_key');
});

test('发前裁判失败并选择跳过时，正文不补调楼后结算', async () => {
  const g = runGame();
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
    await g.send('出发', g.find('dock_inn'));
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
test('编辑锁定可取消、清空或改写会释放，保留原句加台词仍走快路', async () => {
  for (const mode of ['cancel', 'clear', 'rewrite', 'append']) {
    const g = runGame(),
      route = g.find('dock_inn');
    g.engine.select(route, true);
    assert.equal(g.engine.selectedEdge(g.state().board, g.state().revision).id, route.id);
    if (mode === 'cancel') g.engine.clearSelection();
    if (mode === 'clear') assert.ok(g.engine.updateDraft(''));
    await g.send(mode === 'append' ? route.actionPrompt + ' 我敲了三下门。' : '点燃狼烟');
    assert.equal(g.calls.length, mode === 'append' ? 0 : 1);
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
    await g.send(draft, { ...g.find('dock_inn'), actionPrompt: original }, true);
    assert.equal(g.calls.length, locked ? 0 : 1, draft);
    assert.equal(g.state().board.currentNodeId, 'dock');
    await g.receive('行动已记下。');
    assert.equal(g.state().board.currentNodeId, locked ? 'inn' : 'dock', draft);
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
