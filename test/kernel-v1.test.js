import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, repairGraph, routes, validateBoardGraph } from '../src/board.js';
import { cleanDecision, settleBoard, transition } from '../src/transitions.js';
import { append, replay } from '../src/state.js';
import { advance, detail, edge, fixture, replan, verdict, wild } from './fixture.js';

test('开局清洗可选空值并保留严格的必填及未知字段校验', () => {
  const raw = fixture();
  Object.assign(raw, { reasoning: '补充', comment: '说明', status: null, replanCount: '  ' });
  Object.assign(raw.nodes.watch, { entryModifier: null, unlockHint: '\t', recap: ' ' });
  Object.assign(raw.edges[0], { opportunityCost: null, conditionFlag: '', locked: '  ' });
  const original = structuredClone(raw);
  const b = prepareBoard(raw);
  for (const k of ['entryModifier', 'unlockHint', 'recap']) assert.ok(!(k in b.nodes.watch));
  for (const k of ['opportunityCost', 'conditionFlag', 'locked']) assert.ok(!(k in b.edges[0]));
  assert.ok(!('reasoning' in b || 'comment' in b));
  assert.deepEqual(raw, original);
  assert.throws(() => prepareBoard({ ...raw, extra: null }));
  raw.edges[0].actionPrompt = ' ';
  assert.throws(() => prepareBoard(raw), /路线格式/);
});

test('留格容忍模型空位，移动仍需明确目标和战报', () => {
  const b = prepareBoard(fixture());
  const stay = verdict('stay', { target: null, recap: ' ', entryModifier: null, comment: '观察' });
  assert.deepEqual(cleanDecision(stay), verdict('stay'));
  assert.deepEqual(transition(b, stay), b);
  assert.throws(() => transition(b, { ...stay, target: 'watch' }));
  assert.throws(() => transition(b, { ...advance(), recap: '  ' }));
  assert.throws(() => transition(b, { ...advance(), target: null }));
  assert.throws(() => transition(b, { ...stay, choices: null }));
});

test('奇招和重绘省略重复 choices，清洗节点、出边、填活文本与覆盖项', () => {
  const b = prepareBoard(fixture());
  for (const r of [wild(), replan()]) {
    const n = r.node ?? r.replacement.nodes[0];
    const e = r.links?.[0] ?? r.replacement.edges[0];
    n.unlockHint = null;
    e.conditionFlag = ' ';
    r.details[0].title = null;
    delete r.choices;
    const next = transition(b, r);
    const option = routes(next)[0];
    assert.equal(option.actionPrompt, e.actionPrompt);
    assert.ok(!('conditionFlag' in option));
    assert.ok(!('unlockHint' in next.nodes[n.id]));
    r.choices = [
      { id: e.id, actionTitle: '寻路', actionPrompt: '我循水声前进。', opportunityCost: ' ' },
    ];
    assert.equal(routes(transition(b, r))[0].actionTitle, '寻路');
  }
});

test('仅通隐藏终点或锁定边的格子补至下一层公开路线，重复修复结果稳定', () => {
  const raw = fixture();
  raw.edges = raw.edges.filter((e) => e.id !== 'inn_beacon');
  raw.edges.find((e) => e.id === 'watch_gate').locked = true;
  assert.throws(() => validateBoardGraph(raw), /普通路线/);
  const fixed = repairGraph(raw);
  assert.ok(validateBoardGraph(fixed));
  assert.deepEqual(repairGraph(fixed), fixed);
  for (const k of ['watch', 'inn']) {
    assert.ok(
      fixed.edges.some(
        (e) =>
          e.from === k &&
          !e.conditionFlag &&
          !e.locked &&
          !fixed.nodes[e.to].hiddenEnding &&
          fixed.nodes[e.to].layer === fixed.nodes[k].layer + 1,
      ),
    );
  }
});

test('推进一次就置灰整条错失路线的迷雾，包括更远的隐藏终点', () => {
  const b = prepareBoard(fixture());
  const next = transition(b, advance());
  for (const k of ['inn', 'cove']) {
    assert.equal(b.nodes[k].status, 'fog');
    assert.equal(next.nodes[k].status, 'missed');
  }
  assert.equal(next.nodes.beacon.status, 'fog');
});

test('正文结算即时解锁，允许补直接后继并保留战报直至隐藏结局', () => {
  const b = transition(
    prepareBoard(fixture()),
    verdict('skip', {
      target: 'inn',
      recap: '来自码头。',
      details: ['inn', 'beacon', 'cove'].map(detail),
    }),
  );
  const result = {
    recap: '从旅店柜台拿到了铜钥匙。',
    flags: [{ id: 'key', kind: 'hidden_key', text: '铜钥匙' }],
    details: [{ ...detail('cove'), title: '沉船暗舱' }],
    choices: [{ id: 'inn_cove', actionTitle: '开启暗舱', actionPrompt: '我把铜钥匙插入锁孔。' }],
  };
  const original = structuredClone([b, result]);
  const next = settleBoard(b, result);
  assert.deepEqual([b, result], original);
  assert.deepEqual(settleBoard(b, result), next);
  assert.deepEqual(
    routes(b).map((e) => e.to),
    ['beacon'],
  );
  assert.deepEqual(
    routes(next).map((e) => e.to),
    ['beacon', 'cove'],
  );
  assert.equal(routes(next)[1].actionTitle, '开启暗舱');
  assert.equal(next.nodes.cove.title, '沉船暗舱');
  assert.equal(next.currentNodeId, 'inn');
  assert.deepEqual(next.walkedEdges, b.walkedEdges);
  assert.deepEqual(next.nodes.dock, b.nodes.dock);
  const end = transition(next, verdict('align', { target: 'cove', recap: '前往暗舱。' }));
  assert.equal(end.nodes.inn.recap, result.recap);
  assert.equal(end.status, 'completed');
  assert.ok(validateBoardGraph(end));
  const final = settleBoard(end, { flags: [], recap: '兑现密约。', details: null, choices: '' });
  assert.equal(final.nodes.cove.recap, '兑现密约。');
  assert.deepEqual(final.nodes.inn, end.nodes.inn);
});

test('楼后结算不能改写当前位置、历史、远端节点或外层出边', () => {
  const b = transition(prepareBoard(fixture()), advance());
  const base = { flags: [], recap: '守卫作出了让步。' };
  for (const bad of [
    { target: 'gate' },
    { details: [detail('watch')] },
    { details: [detail('dock')] },
    { details: [detail('beacon')] },
    { flags: null },
    { recap: ' ' },
    { choices: [{ id: 'gate_beacon', actionTitle: '越界', actionPrompt: '我越界。' }] },
  ])
    assert.throws(() => settleBoard(b, { ...base, ...bad }));
  assert.deepEqual(settleBoard(b, { ...base, reasoning: '模型说明' }), settleBoard(b, base));
});

test('从隐藏边入场再重绘仍能校验，历史普通分岔可被封存', () => {
  const raw = fixture();
  raw.edges[0] = { ...edge('dock', 'watch', 'hidden'), conditionFlag: 'key' };
  raw.flags.push({ id: 'key', kind: 'hidden_key', text: '印记' });
  const b = transition(prepareBoard(raw), advance());
  const d = replan();
  d.replacement.nodes.forEach((n) => n.layer++);
  const next = transition(b, d);
  assert.ok(validateBoardGraph(next));
  assert.ok(next.archive[0].edges.some((e) => e.id === 'dock_ferry'));
  assert.equal(next.nodes.dock.status, 'completed');
});

test('旧记录保持原拓扑，仅隐藏终点的旧副本可以重放并继续，新重绘仍须有普通出口', () => {
  const raw = fixture();
  delete raw.nodes.beacon;
  raw.endingNodeIds = ['cove'];
  raw.edges = raw.edges.filter((e) => e.to !== 'beacon');
  raw.edges.push({ ...edge('gate', 'cove', 'hidden'), conditionFlag: 'key' });
  assert.throws(() => prepareBoard(raw), /死胡同/);
  const old = prepareBoard(raw, { legacy: true });
  assert.deepEqual(old.edges, raw.edges);
  const first = transition(old, advance(), { legacy: true });
  const next = transition(
    first,
    verdict('align', {
      target: 'gate',
      recap: '守卫让路。',
      details: [detail('cove')],
      flags: [{ id: 'key', kind: 'hidden_key', text: '港口印信' }],
    }),
  );
  assert.equal(
    transition(next, verdict('align', { target: 'cove', recap: '穿过闸门。' })).status,
    'completed',
  );
  const d = replan();
  d.replacement.nodes[1].hiddenEnding = true;
  d.replacement.edges[0].conditionFlag = 'key';
  assert.throws(() => transition(old, d), /普通路线/);
  d.flags = [{ id: 'key', kind: 'hidden_key', text: '港口印信' }];
  assert.equal(transition(old, d, { legacy: true }).currentNodeId, 'sea');
});

test('聊天原有未带版本的记录按旧邻接关系重放，再接上新版行动', () => {
  const raw = fixture();
  raw.edges = raw.edges.filter((e) => e.id !== 'inn_beacon');
  const oldMove = verdict('skip', {
    target: 'inn',
    recap: '直达旅社。',
    details: ['inn', 'cove'].map(detail),
    flags: [{ id: 'key', kind: 'hidden_key', text: '港口印信' }],
  });
  const chat = [
    {
      extra: {
        storyGrid: {
          ops: [
            { id: 'a', kind: 'start', board: raw },
            { id: 'b', kind: 'turn', base: 'a', decision: oldMove },
          ],
        },
      },
    },
    {},
  ];
  assert.deepEqual(
    routes(replay(chat).board).map((e) => e.to),
    ['cove'],
  );
  append(chat[1], {
    id: 'c',
    kind: 'turn',
    base: 'b',
    decision: verdict('align', { target: 'cove', recap: '登船。' }),
  });
  assert.equal(replay(chat).board.status, 'completed');
  assert.deepEqual(replay(chat), replay(structuredClone(chat)));
});
