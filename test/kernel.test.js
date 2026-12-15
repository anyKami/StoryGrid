import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, validateBoardGraph, routes } from '../src/board.js';
import { foldBoardState, append, metadata, replay } from '../src/state.js';
import { transition } from '../src/transitions.js';
import { buildPrompt } from '../src/prompt.js';
import { fixture, advance, verdict, detail, wild, replan, edge, endingOutcome } from './fixture.js';

const start = { id: 'one', kind: 'start', board: fixture() };
function board() {
  return prepareBoard(fixture());
}
test('多终点、隐藏线、两段迷雾与断路校验', () => {
  const b = fixture();
  b.edges = b.edges.filter((e) => e.from !== 'inn' && e.to !== 'gate');
  assert.throws(() => validateBoardGraph(b));
  assert.throws(() => prepareBoard(b));
  const s = board();
  assert.equal(s.nodes.gate.hydrated, false);
  assert.equal(s.nodes.watch.hydrated, true);
});
test('拒绝同层环、倒向边及无终点', () => {
  const b = fixture();
  b.edges.push(edge('watch', 'ferry'), edge('ferry', 'watch'));
  assert.throws(() => prepareBoard(b), /路线/);
  b.edges = [edge('watch', 'dock')];
  assert.throws(() => prepareBoard(b));
  b.endingNodeIds = [];
  assert.throws(() => validateBoardGraph(b));
});
for (const [name, decision, to] of [
  [
    'stay',
    verdict('stay', { flags: [{ id: 'key', text: '潮汐钥匙', kind: 'hidden_key' }] }),
    'dock',
  ],
  ['align', advance(), 'watch'],
  ['wildcard', wild(), 'cart'],
  [
    'skip',
    verdict('skip', {
      target: 'gate',
      details: ['gate', 'beacon'].map(detail),
      recap: '绕开警戒线。',
    }),
    'gate',
  ],
  ['replan', replan(), 'dock'],
]) {
  test(name + ' 的确定性重放、撤销、删楼与分支', () => {
    const first = {},
      reply = { swipe_id: 0, swipe_info: [{}, {}] },
      chat = [first, reply];
    append(first, start);
    append(reply, { id: 'two', base: 'one', kind: 'turn', decision });
    const s = foldBoardState(chat);
    assert.equal(s.currentNodeId, to);
    if (name === 'wildcard') {
      assert.equal(s.nodes.watch.status, 'missed');
      assert.ok(s.edges.some((e) => e.from === 'cart' && e.to === 'gate'));
    }
    if (name === 'replan') {
      assert.ok(s.archive[0].nodes.some((n) => n.id === 'watch'));
      assert.equal(s.nodes.dock.recap, decision.recap);
      assert.equal(s.replanCount, 1);
    }
    if (name === 'align') {
      assert.equal(s.nodes.ferry.status, 'missed');
      assert.ok(s.flags.some((f) => f.text.includes('离岸')));
    }
    assert.deepEqual(foldBoardState(structuredClone(chat)), s);
    reply.swipe_id = 1;
    assert.deepEqual(foldBoardState(chat), board());
    reply.swipe_id = 0;
    assert.deepEqual(foldBoardState(chat, 0), board());
    assert.deepEqual(foldBoardState(chat.slice(0, -1)), board());
    if (name !== 'stay') {
      append(reply, { id: 'three', kind: 'undo', base: 'two' });
      assert.deepEqual(foldBoardState(chat), board());
    }
  });
}
test('解锁前拒绝跳入隐藏终点，无法伪造锚点断裂或挪用下游节点', () => {
  assert.throws(
    () => transition(board(), verdict('skip', { target: 'cove', recap: '跳跃' })),
    /不可达/,
  );
  const w = wild();
  w.audit.stage = false;
  assert.throws(() => transition(board(), w));
  const r = replan();
  r.replacement.nodes[0].id = 'watch';
  assert.throws(() => transition(board(), r));
});
test('迷雾、未知格、隐藏结局与远方剧本不会进入正文提示', () => {
  const b = board(),
    p = buildPrompt(b, { genreTemplates: { adventure: { story: '自订导演' } }, length: 'epic', notes: '使用第一人称' });
  for (const v of ['自订导演', '2500 字左右', '第一人称', '声响watch', '点亮海灯', '严禁替主角决定'])
    assert.ok(p.includes(v));
  for (const v of ['蒙面渡客', '声响ferry', '旧闸门', '沉船密约', '声响gate'])
    assert.ok(!p.includes(v));
});
test('走到终点后结算、锁定完成态', () => {
  const b = transition(board(), advance()),
    mid = transition(
      b,
      verdict('align', { target: 'gate', recap: '通过守卫', details: [detail('beacon')] }),
    );
  const end = transition(mid, verdict('align', { target: 'beacon', recap: '灯塔在即', outcome: endingOutcome() }));
  assert.equal(end.status, 'completed');
  assert.deepEqual(routes(end), []);
  assert.throws(() => transition(end, advance()));
  assert.equal(metadata({ extra: { storyGridMap: { a: 1 } } }).a, 1);
});

test('校验棋盘宽度、题材、列坐标及相邻规划边', () => {
  for (const mutate of [
    b => { delete b.genre; }, b => { delete b.maxPerLayer; }, b => { b.maxPerLayer = 4; },
    b => { delete b.nodes.watch.col; }, b => { b.nodes.watch.col = 1.5; },
    b => { b.nodes.watch.col = b.nodes.ferry.col; }, b => { b.nodes.watch.col = 5; },
    b => { b.edges.push(edge('path', 'inn')); },
  ]) {
    const raw = fixture();
    mutate(raw);
    assert.throws(() => prepareBoard(raw));
  }
});

test('终点楼层随 Swipe、撤销、删楼和新章节确定性回放', () => {
  const first = {}, approach = {}, end = { swipe_id: 0, swipe_info: [{}, {}] };
  const user = { is_user: true }, reply = {};
  const chat = [first, approach, end, user, reply];
  append(first, start);
  const middle = verdict('skip', { target: 'gate', recap: '抵达闸门。', details: ['gate', 'beacon'].map(detail) });
  append(approach, { kind: 'turn', id: 'middle', base: start.id, decision: middle });
  append(end, { kind: 'turn', id: 'end', base: 'middle',
    decision: verdict('align', { target: 'beacon', recap: '灯塔在即。', outcome: endingOutcome() }) });
  assert.equal(replay(chat, 1).completedAt, null);
  assert.equal(replay(chat).completedAt, 2);
  assert.equal(replay(chat.slice(0, 2)).completedAt, null);
  end.swipe_id = 1;
  assert.equal(replay(chat).completedAt, null);
  assert.equal(replay(chat).board.status, 'active');
  end.swipe_id = 0;
  assert.equal(replay(chat).completedAt, 2);
  append(reply, { kind: 'undo', id: 'undo', base: 'end' });
  assert.equal(replay(chat).completedAt, null);
  assert.equal(replay(chat).board.currentNodeId, 'gate');
  const nextChapter = {};
  append(nextChapter, { ...start, id: 'next', base: 'end' });
  const next = replay([...chat.slice(0, -1), nextChapter]);
  assert.equal(next.completedAt, null);
  assert.equal(next.board.currentNodeId, 'dock');
  assert.equal(next.canUndo, false);
});

test('正文分开列出状态和代价，终点显式要求兑现每条因果及保留余波', () => {
  const b = transition(board(), {
    ...advance(),
    flags: [
      { id: 'lens', kind: 'clue', text: '找到能穿过海雾的镜片。' },
      { id: 'debts', kind: 'cost', text: '欠钟楼守卫一次人情。' },
    ],
  });
  const middle = buildPrompt(b);
  assert.match(middle, /已获得的状态与线索：找到能穿过海雾的镜片/);
  assert.match(middle, /已背负的未解代价：.*欠钟楼守卫一次人情/);
  assert.doesNotMatch(middle, /必兑现因果/);
  const chapter = transition(b, verdict('skip', {
    target: 'beacon', recap: '登塔。', details: [detail('beacon')], outcome: endingOutcome(),
  }));
  const prompt = buildPrompt(chapter);
  assert.match(prompt, /【本章终局定调与必兑现因果】/);
  assert.doesNotMatch(prompt, /【本章可能的结局】/);
  assert.ok(prompt.includes('⚖️ 带憾收束 —— ' + chapter.outcome.summary));
  chapter.outcome.payoffs.forEach((item, i) => assert.ok(prompt.includes((i + 1) + '、' + item)));
  assert.ok(prompt.includes('留给下一章的余波与钩子：' + chapter.outcome.aftermath));
});

test('旧终点记录仍能重放原局势，新裁决继续校验 outcome', () => {
  const first = {}, end = {};
  append(first, start);
  const decision = verdict('skip', { target: 'beacon', recap: '旧档登塔。', details: [detail('beacon')] });
  assert.throws(() => transition(board(), decision), /outcome/);
  append(end, { kind: 'turn', id: 'legacy-end', base: start.id, decision });
  const state = replay([first, end]);
  assert.equal(state.completedAt, 1);
  assert.equal(state.board.status, 'completed');
  assert.equal(state.board.outcome, undefined);
  assert.equal(state.board.nodes.beacon.situation, detail('beacon').situation);
});
