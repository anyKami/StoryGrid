import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTask } from 'node:timers/promises';
import { parseJSON, requestJSON } from '../src/llm.js';
import { presentation } from '../src/ui-map.js';
import { buildPrompt } from '../src/prompt.js';
import { createDirector } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay, selectReplyBody } from '../src/state.js';
import { prepareBoard, routes } from '../src/board.js';
import { DEFAULTS } from '../src/types.js';
import { fixture, node, edge, detail, wild, verdict, advance, endingOutcome } from './fixture.js';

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
  const director = createDirector(() => ({ chat: [] }), () => ({ ...DEFAULTS, layers: 7, endings: 4 }),
    async (_ctx, _prefs, prompt) => chapterAnswer(prompt));
  for (const [layers, min, max] of [[undefined, 7, 7], ['', 7, 7], [0, 7, 10], ['0', 7, 10],
    ['short', 4, 7], ['medium', 7, 10], ['long', 10, 20], [4, 4, 4], ['8', 8, 8], [13, 13, 13], [20, 20, 20]]) {
    const b = await director.start({ layers });
    const height = b.nodes[b.endingNodeIds[0]].layer + 1;
    assert.ok(height >= min && height <= max);
    assert.equal(b.endingNodeIds.length, 4);
  }
  for (const endings of [0, '0'])
    assert.ok([2, 3, 4].includes((await director.start({ endings })).endingNodeIds.length));
});

function runGame({ postTurn = true, startAtInn = true, raw = fixture() } = {}) {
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
test('默认智能节省：微调路线本地入场，正文后一次填活、兑现代价、刷新行动并立即解锁，回放不重复', async () => {
  assert.equal(DEFAULTS.judgeMode, 'smart');
  const raw = fixture(), ctx = { chatId: 'port', chat: [{}] };
  raw.edges.push({ ...edge('path', 'gate', 'hidden'), conditionFlag: 'key' });
  const exits = raw.edges.filter(e => e.from === 'path');
  for (const exit of exits) Object.assign(exit, { pendingAction: true, actionTitle: '探明前路', actionPrompt: '占位行动' });
  const entry = raw.edges.find(e => e.id === 'dock_path');
  Object.assign(entry, { actionPrompt: '我沿小路走到山崖，寻找守卫。', opportunityCost: '错过末班渡船' });
  append(ctx.chat[0], { kind: 'start', id: 'a', board: raw });
  const prompts = [], errors = [];
  const prefs = { ...DEFAULTS };
  let finish;
  const director = createDirector(() => ctx, () => prefs, async (_ctx, _s, p) => {
    prompts.push(p);
    return new Promise(resolve => { finish = resolve; });
  });
  const engine = createEngine({
    context: () => ctx, settings: () => prefs, director, inject() {}, save: async () => {}, changed() {},
    onError: assert.fail, onSettlementError: error => errors.push(error),
  });
  const state = () => replay(ctx.chat);
  engine.select(entry, true);
  const user = { is_user: true, mes: entry.actionPrompt + '我轻声问候。' };
  ctx.chat.push(user);
  await engine.intercept();
  const { op, prompt } = metadata(user).receipt;
  assert.equal(prompts.length, 0);
  assert.equal(op.deferExits, true);
  assert.equal(op.decision.entryModifier, user.mes);
  assert.match(prompt, /剧本：path/);
  assert.match(prompt, /声响path/);
  assert.doesNotMatch(prompt, /本楼收束，无需铺新路线|占位行动|沉船密约/);
  assert.equal(state().board.currentNodeId, 'dock');
  const reply = { mes: '守卫递来铜钥匙。', swipe_id: 0, swipe_info: [{}] };
  ctx.chat.push(reply);
  await engine.received(2);
  await nextTask();
  assert.equal(state().board.currentNodeId, 'path');
  assert.equal(state().board.pendingRoutes, true);
  assert.deepEqual(routes(state().board), []);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /推演下一步行动/);
  assert.match(prompts[0], /守卫递来铜钥匙/);
  assert.match(prompts[0], /path_gate/);
  assert.doesNotMatch(prompts[0], /占位行动|普通对话、回忆或设想/);
  finish({ ...keyResult, details: [detail('gate'), detail('ridge')],
    choices: exits.map(e => ({ id: e.id, actionTitle: '新行动' + e.to, actionPrompt: '我朝山下走。' })) });
  await nextTask();
  assert.deepEqual(errors, []);
  const { board, revision } = state();
  assert.equal(prompts.length, 1);
  assert.equal(board.pendingRoutes, undefined);
  assert.equal(board.nodes.gate.hydrated, true);
  assert.equal(board.nodes.path.recap, keyResult.recap);
  assert.deepEqual(routes(board).map(e => e.actionTitle), ['新行动ridge', '新行动gate']);
  assert.equal(board.flags.filter(f => f.kind === 'cost').length, 1);
  assert.deepEqual(metadata(reply).ops.map(x => x.kind), ['turn', 'settle']);
  assert.deepEqual(replay(structuredClone(ctx.chat)).board, board);
  append(reply, { kind: 'undo', base: revision, id: 'u' });
  assert.equal(state().board.currentNodeId, 'dock');
  append(reply, { kind: 'redo', base: 'u', id: 'r' });
  assert.deepEqual(state().board, board);
});

test('极简模式和旧版关闭结算均须在发前填活普通迷雾路线，不遗留待推演行动', async () => {
  for (const override of [{ judgeMode: 'minimal' }, { postTurn: false }]) {
    const prefs = { ...DEFAULTS, ...override };
    const ctx = { chatId: 'port', chat: [{}] };
    append(ctx.chat[0], { kind: 'start', id: 'a', board: fixture() });
    const calls = [];
    const director = createDirector(() => ctx, () => prefs, async (_ctx, _s, prompt) => {
      calls.push(prompt);
      return { ...advance(), choices: [{ id: 'watch_gate', actionTitle: '启闸', actionPrompt: '我去开闸。' }] };
    });
    const engine = createEngine({ context: () => ctx, settings: () => prefs, director,
      inject() {}, save: async () => {}, changed() {}, onError: assert.fail, onSettlementError: assert.fail });
    const edge = routes(replay(ctx.chat).board)[0];
    engine.select(edge);
    ctx.chat.push({ is_user: true, mes: edge.actionPrompt });
    await engine.intercept();
    assert.equal(calls.length, 1);
    assert.match(calls[0], /强制 route=align/);
    const reply = { mes: '守卫交出钥匙。' };
    ctx.chat.push(reply);
    await engine.received(2);
    await nextTask();
    assert.equal(calls.length, 1);
    assert.equal(metadata(reply).turn.op.postDisabled, true);
    assert.equal(routes(replay(ctx.chat).board)[0].actionTitle, '启闸');
  }
});

test('智能节省：改道与自由输入保留发前判路，绝不猜测玩家选择', async () => {
  for (const selected of [false, true]) {
    const g = runGame({ startAtInn: false });
    await g.send('我不去钟楼，改走西坡。', selected ? g.find('dock_watch') : null, true);
    assert.deepEqual(g.calls, ['pre']);
    const reply = await g.receive('船长让我稍等片刻。');
    assert.equal(metadata(reply).turn.op.decision.route, 'stay');
    assert.equal(g.post.length, 1);
    g.post[0].resolve(keyResult);
    await nextTask();
    assert.equal(g.state().board.currentNodeId, 'dock');
    assert.equal(g.state().board.flags[0].id, 'key');
  }
});

test('智能节省：切换极简不丢失已延后的任务，续写与 Swipe 各用本楼正文重新推演', async () => {
  const g = runGame({ startAtInn: false });
  const selected = g.find('dock_watch');
  await g.send(selected.actionPrompt, selected);
  g.prefs.judgeMode = 'minimal';
  const m = await g.receive('钟楼外风平浪静。');
  const settle = async (i, title) => {
    assert.equal(g.post.length, i + 1);
    assert.equal(g.post[i].text, m.mes);
    assert.equal(g.post[i].board.pendingRoutes, true);
    g.post[i].resolve({ flags: [], recap: m.mes, details: [detail('gate')],
      choices: [{ id: 'watch_gate', actionTitle: title, actionPrompt: '我穿过闸门。' }] });
    await nextTask();
    assert.equal(g.find('watch_gate').actionTitle, title);
    assert.equal(g.state().board.walkedEdges.length, 1);
    assert.deepEqual(g.errors, []);
  };
  await settle(0, '问守卫');
  await g.engine.intercept('continue');
  m.mes += '守卫走了。';
  await g.engine.received(2, 'continue');
  await nextTask();
  await settle(1, '绕门');
  const previous = m.mes;
  m.swipe_id = 1;
  m.swipe_info.push({});
  m.mes = '守卫急忙把门打开。';
  await g.engine.intercept('swipe');
  await g.engine.received(2, 'swipe');
  await nextTask();
  await settle(2, '进门');
  m.swipe_id = 0;
  m.mes = previous;
  assert.equal(g.find('watch_gate').actionTitle, '绕门');
  assert.deepEqual(g.calls, []);
});

test('精准模式常规迷雾路线发前填活，正文中的钥匙在同楼解锁隐藏出口', async () => {
  const prefs = { ...DEFAULTS, judgeMode: 'precise' };
  const raw = fixture();
  raw.edges.push({ ...edge('path', 'gate', 'hidden'), conditionFlag: 'key' });
  const ctx = { chatId: 'c', chat: [{}] };
  append(ctx.chat[0], { kind: 'start', id: 'a', board: raw });
  let pre = 0, post = 0;
  const director = createDirector(() => ctx, () => prefs, async () => {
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
    context: () => ctx, settings: () => prefs, director,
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

test('手机复现：自由输入留在旧货摊格，楼后只改写已经失效的行动', async (t) => {
  const oldTitle = '清账收货并顺东侧灰篷车辙撤往雾线边缘';
  const newTitle = '避开茶棚眼线，沿木栅栏外的坡道接近日晷';
  const plotAdvance = '卡米已买下青铜护腕和弩矢，带菲碧离开旧货摊，抵达营地东侧木栅栏。茶棚的眼线正在逼近，栅栏外有通往日晷方尖碑的坡道和一座坍塌涵洞。';
  const situations = [
    { label: '买下护腕并离开后改写旧路线', text: plotAdvance, changed: true },
    { label: '未执行原行动但阻碍已改变时改写', text: '茶棚眼线已经封锁灰篷车辙，退到东侧木栅栏后只剩通往日晷方尖碑的坡道可走。', changed: true },
    { label: '只讨论菲碧的目的时保留原路线', text: '菲碧解释她仍是为探查遗物而来。两人仍在旧货摊，交易尚未开始，东侧去路未变。', changed: false },
  ];
  for (const sample of situations) await t.test(sample.label, async () => {
    const raw = fixture();
    raw.title = '雾起阿莫迪亚：外郭迷踪';
    raw.nodes.n2_4 = { ...raw.nodes.inn, id: 'n2_4', title: '旧货摊角的断纹交易', situation: '旧货摊上摆着待出售的青铜护腕。' };
    delete raw.nodes.inn;
    for (const e of raw.edges) {
      if (e.from === 'inn') e.from = 'n2_4';
      if (e.to === 'inn') e.to = 'n2_4';
    }
    const exit = raw.edges.find(e => e.id === 'inn_beacon');
    Object.assign(exit, {
      id: 'n2_4-beacon',
      actionTitle: oldTitle,
      actionPrompt: '我付清护腕的账款，收货后带菲碧沿东侧灰篷车辙离开旧货摊。',
      opportunityCost: '在摊位等候交货会被茶棚眼线盯上。',
    });
    const ctx = { chatId: 'amodia', chat: [{}] };
    append(ctx.chat[0], { kind: 'start', id: 'start', board: raw });
    const previousReply = { mes: sample.text === plotAdvance
      ? '两人收好买下的青铜护腕，已经到了营地东侧木栅栏。'
      : '菲碧和卡米在旧货摊查看青铜护腕。' };
    ctx.chat.push(previousReply);
    append(previousReply, {
      kind: 'turn', id: 'arrive', base: 'start',
      decision: verdict('skip', {
        target: 'n2_4', recap: '从雾线抵达旧货摊。', details: [detail('n2_4'), detail('beacon'), detail('cove')]
          .map(d => d.id === 'n2_4' ? { ...d, title: raw.nodes.n2_4.title, situation: raw.nodes.n2_4.situation } : d),
      }),
    });
    const initial = replay(ctx.chat).board;
    assert.deepEqual(routes(initial).map(e => e.actionTitle), [oldTitle]);
    const topology = board => board.edges.map(({ id, from, to, flavor, conditionFlag }) => ({ id, from, to, flavor, conditionFlag }));

    const report = { recap: sample.text, flags: [] };
    const actionPrompt = '我带菲碧从东侧木栅栏撤开，避开茶棚眼线，沿坡道朝日晷方尖碑探路。';
    const player = '（菲碧的目的是不是变了？我记得之前说的是要看看阿莫迪亚遗迹里出现的遗物，没有说要来找人啊）';
    const calls = [], errors = [];
    const d = createDirector(() => ctx, () => DEFAULTS, async (_ctx, _s, prompt) => {
      const prefix = '当前局势：';
      const scene = prompt.split('\n').find(line => line.startsWith(prefix));
      if (!scene) {
        calls.push('turn');
        assert.ok(prompt.includes('玩家输入：' + player));
        return verdict('stay', { flags: sample.text === plotAdvance
          ? [{ id: 'bought_bracers', kind: 'state', text: '已购得青铜护腕与弩矢，并退至东侧木栅栏。' }] : [] });
      }
      calls.push('settle');
      const { current, exits } = JSON.parse(scene.slice(prefix.length));
      assert.equal(current.id, 'n2_4');
      assert.equal(exits.find(({ edge }) => edge.id === exit.id).edge.actionTitle, oldTitle);
      assert.ok(prompt.includes(sample.text));
      assert.match(prompt, /已完成旧行动.*改变局势.*choices/);
      assert.match(prompt, /普通对话.*保留原选项/);
      return sample.changed ? {
        ...report, choices: [{ id: exit.id, actionTitle: newTitle, actionPrompt, opportunityCost: null }],
      } : report;
    });
    let sequence = 0;
    const engine = createEngine({
      context: () => ctx, settings: () => DEFAULTS, director: d,
      inject() {}, save: async () => {}, changed() {},
      onError: assert.fail, onSettlementError: err => errors.push(err),
      uid: () => 'op' + ++sequence,
    });
    ctx.chat.push({ is_user: true, mes: player });
    await engine.intercept();
    const reply = { mes: sample.text, swipe_id: 0, swipe_info: [{}, {}] };
    ctx.chat.push(reply);
    await engine.received(ctx.chat.length - 1, 'normal');
    await nextTask();
    assert.deepEqual(calls, ['turn', 'settle']);
    if (errors.length) throw errors[0];
    const ops = metadata(reply).ops;
    assert.deepEqual(ops.map(op => op.kind), ['turn', 'settle']);
    assert.equal(ops[0].decision.route, 'stay');
    assert.deepEqual(ops[0].decision.choices, []);
    const { board } = replay(ctx.chat);
    assert.equal(board.currentNodeId, 'n2_4');
    assert.deepEqual(board.walkedEdges, initial.walkedEdges);
    assert.deepEqual(topology(board), topology(initial));
    assert.deepEqual(board.anchors, initial.anchors);
    assert.equal(board.nodes.n2_4.recap, sample.text);
    const [next] = routes(board);
    if (sample.changed) {
      assert.equal(next.actionTitle, newTitle);
      assert.equal(next.actionPrompt, actionPrompt);
      assert.doesNotMatch(next.actionTitle + next.actionPrompt, /清账|付清|收货/);
      assert.equal(Object.hasOwn(next, 'opportunityCost'), false);
      reply.swipe_id = 1;
      assert.deepEqual(routes(replay(ctx.chat).board), routes(initial));
    } else {
      assert.deepEqual(routes(board), routes(initial));
    }
  });
});

test('手机回归：苍鹰徽下的八日秘约 n4_4 → n5_3 已有完整剧本，本地翻牌后楼后一次填活危机格', async () => {
  const raw = fixture();
  raw.title = '苍鹰徽下的八日秘约';
  const chain = ['n0_2', 'n1_2', 'n2_2', 'n3_3', 'n4_4', 'n5_3', 'n6_3', 'n7_2'];
  const ids = [...chain, 'n5_4', 'n7_4'];
  raw.nodes = Object.fromEntries(ids.map(id => {
    const [layer, col] = id.slice(1).split('_').map(Number);
    const type = ({ 5: 'mystery', 6: 'crisis', 7: 'ending' })[layer] ?? 'story';
    return [id, node(id, layer, type, '地点' + id, col)];
  }));
  raw.endingNodeIds = ['n7_2', 'n7_4'];
  raw.currentNodeId = chain[0];
  raw.edges = chain.slice(1).map((to, i) => edge(chain[i], to));
  raw.edges.push(edge('n4_4', 'n5_4'), edge('n5_4', 'n6_3'), edge('n6_3', 'n7_4'));
  raw.edges[5].pendingAction = true;
  const g = runGame({ startAtInn: false, raw });
  const secret = { ...detail('n5_3'), title: '苍鹰密函', script: '认出印章的主人。' };
  append(g.ctx.chat[0], { kind: 'turn', id: 'arrive', base: 'start',
    decision: verdict('skip', { target: 'n4_4', recap: '抵达营地。', details: [detail('n4_4'), secret, detail('n5_4')] }) });
  const selected = g.find('n4_4_n5_3');
  const before = g.state().board;
  assert.equal(presentation(before, before.nodes.n5_3).title, '???');
  assert.doesNotMatch(buildPrompt(before), /苍鹰密函|印章的主人|剧本：n5_4/);
  await g.send(selected.actionPrompt, selected);
  assert.deepEqual(g.calls, []);
  const receipt = metadata(g.ctx.chat.at(-1)).receipt;
  assert.match(receipt.prompt, /苍鹰密函/);
  assert.match(receipt.prompt, /印章的主人/);
  assert.doesNotMatch(receipt.prompt, /剧本：n5_4/);
  assert.equal(receipt.op.deferExits, true);
  assert.equal(g.state().board.currentNodeId, 'n4_4');
  assert.ok(!g.state().board.nodes.n5_3.revealed);
  const reply = await g.receive('印章来自失踪的信使。');
  assert.equal(g.post.length, 1);
  assert.equal(g.post[0].board.nodes.n5_3.revealed, true);
  assert.deepEqual(routes(g.state().board), []);
  const result = { ...keyResult, details: [detail('n6_3')],
    choices: [{ id: 'n5_3_n6_3', actionTitle: '拦下信使', actionPrompt: '我追上信使。' }] };
  g.post[0].resolve(result);
  await nextTask();
  assert.deepEqual(g.errors, []);
  const { board, revision } = g.state();
  assert.equal(board.currentNodeId, 'n5_3');
  assert.equal(presentation(board, board.nodes.n5_3).title, secret.title);
  assert.equal(presentation(board, board.nodes.n5_4).title, '???');
  assert.equal(g.find('n5_3_n6_3').actionTitle, '拦下信使');
  assert.deepEqual(replay(structuredClone(g.ctx.chat)).board, board);
  reply.swipe_id = 1;
  reply.swipe_info.push({});
  reply.mes = '这枚印章已经破损。';
  await g.engine.intercept('swipe');
  await g.engine.received(2, 'swipe');
  assert.equal(g.post.length, 2);
  g.post[1].resolve({ ...result, flags: [], recap: reply.mes });
  await nextTask();
  assert.equal(g.state().board.nodes.n5_3.revealed, true);
  assert.equal(g.state().board.flags.length, 0);
  assert.deepEqual(g.calls, []);
  reply.swipe_id = 0;
  reply.mes = '印章来自失踪的信使。';
  assert.deepEqual(g.state().board, board);
  append(reply, { kind: 'undo', id: 'undo', base: revision });
  assert.deepEqual(g.state().board, before);
  append(reply, { kind: 'redo', id: 'redo', base: 'undo' });
  assert.deepEqual(g.state().board, board);
});

test('未知格保留锁定的微调可预演，取消或空正文不提交翻牌', async () => {
  for (const cancel of [true, false]) {
    const g = runGame({ startAtInn: false });
    const selected = g.find('dock_ferry');
    const input = selected.actionPrompt + '我压低声音。';
    await g.send(input, selected, true);
    assert.deepEqual(g.calls, []);
    const { prompt, op } = metadata(g.ctx.chat.at(-1)).receipt;
    assert.match(prompt, /蒙面渡客/);
    assert.equal(op.decision.entryModifier, input);
    if (cancel) g.engine.reset();
    await g.receive(cancel ? '迟到的正文' : '...');
    assert.equal(g.post.length, 0);
    const { board } = g.state();
    assert.equal(board.currentNodeId, 'dock');
    assert.ok(!board.nodes.ferry.revealed);
  }
});

test('精准与极简仍由发前裁判翻牌，智能模式下自由输入或迷雾占位也保留判路', async () => {
  for (const mode of ['precise', 'minimal', 'free', 'placeholder']) {
    const raw = fixture();
    if (mode === 'placeholder') raw.nodes.ferry.title = '迷雾中的未知格';
    const g = runGame({ startAtInn: false, raw });
    if (['precise', 'minimal'].includes(mode)) g.prefs.judgeMode = mode;
    const selected = g.find('dock_ferry');
    await g.send(selected.actionPrompt, mode === 'free' ? null : selected);
    assert.deepEqual(g.calls, ['pre'], mode);
    assert.ok(!g.state().board.nodes.ferry.revealed);
  }
});

test('发前裁判失败并选择跳过时，正文不补调楼后结算', async () => {
  const g = runGame({ startAtInn: false });
  g.prefs.judgeMode = 'precise'; // The mock returns stay, which violates the route lock.
  await g.send('随雾登舟', g.find('dock_ferry'));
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
    if (change === 'text') {
      m.mes = '正文被重写';
      selectReplyBody(m);
    }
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

test('选卡后的轻微调整保留锁定，明确拒绝或替换行动交给自由裁判', async () => {
  const original = '我走上石阶，向守卫出示封着火漆的信。';
  const cases = [
    [original, '我缓步走上石阶，向守卫出示封着火漆的信，再问起潮汐。', true],
    [original, '我不打扰巡逻的人，走上石阶，向守卫出示封着火漆的信。', true],
    [original, original + ' 我低声提醒菲碧：「别走西坡。」', true],
    ['我不走正门，改走侧路前往海灯。', '我不走正门，改走侧路前往海灯，顺便留意脚印。', true],
    ['我前往钟楼，查看守卫的情况。', '我现在前往钟楼，查看守卫的情况。', true],
    ['我前往钟楼，查看守卫的情况。', '我赶往钟楼，查看守卫的情况。', true],
    ['我前往钟楼。', '我奔向钟楼。', true],
    ['我沿着石阶前往海灯，查看守卫的情况。', '我沿着石阶前往北塔，查看守卫的情况。', false],
    ['我前往城门，查看北塔大桥的图纸。', '我前往北塔大桥，查看北塔大桥的图纸。', false],
    ['我前往“海灯”遗址，寻找守灯人。', '我前往“北塔”遗址，寻找守灯人。', false],
    ['我沿石阶前往海灯。', '我改从侧门前往海灯。', true],
    ['我前往钟楼，查看守卫的情况。', '我改走西坡，查看守卫的情况。', false],
    ['我沿石阶前往海灯。', '我改从侧门前往西坡。', false],
    ['我前往钟楼，查看守卫的情况。', '我现在前往北塔，查看守卫的情况。', false],
    ['我沿石阶前往点亮海灯。', '我改从侧门前往点亮海灯。', true],
    ['我沿石阶前往点亮海灯。', '我改走侧门前往点亮海灯。', true],
    [original, '不要走上石阶，也不向守卫出示封着火漆的信，我改走西坡。', false],
    [original, '我不再走上石阶，留下来等菲碧。', false],
    [original, '我走上石阶，然后转而前往山寺敲钟。', false],
    [original, '我走上石阶，前往西坡采药。', false],
    [original, '我走上石阶，改去西坡向守卫出示封着火漆的信。', false],
    ['清账收货并顺东侧灰篷车辙撤往雾线边缘。', '不走灰篷车辙。', false],
    ['先去西岸探路，再回营地向船长报告。', '先去西岸探路，再改去城里的铁匠铺。', false],
    ['I head to the lighthouse and signal the ferry.', 'I will not head to the lighthouse. Instead I go to the market.', false],
  ];
  for (const [actionPrompt, draft, locked] of cases) {
    const g = runGame();
    const edge = { ...g.find('inn_beacon'), actionPrompt };
    g.engine.select(edge, true);
    assert.equal(g.engine.updateDraft(draft), !locked, '编辑时：' + draft);
    assert.equal(g.engine.selectedEdge(g.state().board, g.state().revision)?.id, locked ? edge.id : undefined, draft);
    await g.send(draft);
    assert.deepEqual(g.calls, [locked ? 'pre:ending' : 'pre'], '发送时：' + draft);
  }
  const g = runGame();
  const edge = { ...g.find('inn_beacon'), actionPrompt: original };
  await g.send('我走上石阶，后来决定改走西坡。', edge, true);
  assert.deepEqual(g.calls, ['pre'], '没有输入事件时，发送前也会复核');
});

test('带引号的地名原样发送，追加台词逐字输入和整句粘贴都保留选择', async () => {
  const actionPrompt = '我前往“海灯”遗址，寻找守灯人。';
  for (const dialogue of ['', '我说：“改走西坡。”', '我说：「改走西坡。」', '我说："改走西坡。"']) {
    const g = runGame();
    g.engine.select({ ...g.find('inn_beacon'), actionPrompt }, true);
    let draft = actionPrompt;
    for (const char of dialogue) {
      draft += char;
      assert.equal(g.engine.updateDraft(draft), false, draft);
    }
    await g.send(draft);
    assert.deepEqual(g.calls, ['pre:ending']);
  }
});

test('修改目的地后改回原稿可恢复锁定，清空或主动取消后不再恢复', async () => {
  const actionPrompt = '我沿着石阶前往海灯，查看守卫的情况。';
  for (const action of ['restore', 'clear', 'cancel']) {
    const g = runGame();
    g.engine.select({ ...g.find('inn_beacon'), actionPrompt }, true);
    assert.ok(g.engine.updateDraft(actionPrompt.replace('海灯', '北塔')));
    if (action === 'clear') g.engine.updateDraft('  ');
    if (action === 'cancel') g.engine.clearSelection();
    assert.equal(g.engine.updateDraft(actionPrompt), action === 'restore');
    await g.send(actionPrompt);
    assert.deepEqual(g.calls, [action === 'restore' ? 'pre:ending' : 'pre']);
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
    assert.match(prompt, /route 必须原样使用以下英文值之一：stay、align、wildcard、skip、replan/);
    assert.match(prompt, /“补判”是本次任务名称/);
    return verdict(' STAY ');
  });
  const board = prepareBoard(fixture());
  const result = await director.decide(board, input, null, false, undefined, '她进屋之后，你们约好天亮出发。');
  assert.equal(result.route, 'stay');
  const invalid = createDirector(() => ctx, () => DEFAULTS, async () => verdict('move'));
  await assert.rejects(invalid.decide(board, input, null, false, undefined, '她进屋了。'),
    /未知路由（收到 "move"）.*stay/);
});
