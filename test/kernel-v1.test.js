import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, routes, validateBoardGraph } from '../src/board.js';
import { cleanDecision, settleBoard, transition } from '../src/transitions.js';
import { buildPrompt } from '../src/prompt.js';
import { advance, detail, edge, fixture, replan, verdict, wild, endingOutcome } from './fixture.js';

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
    if (r.node) {
      n.unlockHint = null;
      e.conditionFlag = ' ';
      r.details[0].title = null;
    }
    delete r.choices;
    const next = transition(b, r);
    const option = routes(next)[0];
    assert.equal(option.actionPrompt, e.actionPrompt);
    assert.ok(!('conditionFlag' in option));
    assert.ok(!('unlockHint' in next.nodes[n.id]));
    if (r.replacement) {
      r.replacement.edges[0].actionTitle = '寻路';
      assert.equal(routes(transition(b, r))[0].actionTitle, '寻路');
      continue;
    }
    r.choices = [
      { id: e.id, actionTitle: '寻路', actionPrompt: '我循水声前进。', opportunityCost: ' ' },
    ];
    assert.equal(routes(transition(b, r))[0].actionTitle, '寻路');
  }
});

test('严格拒绝锁死的规划边和无出口层', () => {
  const raw = fixture();
  raw.edges = raw.edges.filter(e => e.id !== 'inn_beacon');
  assert.throws(() => prepareBoard(raw), /普通路线/);
});
test('推进一次就置灰整条错失路线的迷雾，包括更远的隐藏终点', () => {
  const b = prepareBoard(fixture());
  const cost = { id: 'debt', kind: 'cost', text: '向守卫支付了两枚银币。' };
  const next = transition(b, { ...advance(), flags: [cost] });
  assert.deepEqual(next.flags, [cost, { id: 'cost_0_0', kind: 'cost', text: b.edges[0].opportunityCost }]);
  assert.deepEqual(settleBoard(next, { recap: '丢失罗盘。', flags: [{ ...cost, id: 'compass', text: '丢失罗盘。' }] })
    .flags.map(f => f.id), ['debt', 'cost_0_0', 'compass']);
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
  assert.equal(next.nodes.cove.title, '沉船密约');
  assert.equal(settleBoard(next, result).nodes.cove.title, '沉船暗舱');
  assert.equal(next.currentNodeId, 'inn');
  assert.deepEqual(next.walkedEdges, b.walkedEdges);
  assert.deepEqual(next.nodes.dock, b.nodes.dock);
  const end = transition(next, verdict('align', { target: 'cove', recap: '前往暗舱。', outcome: endingOutcome() }));
  assert.equal(end.nodes.inn.recap, result.recap);
  assert.equal(end.status, 'completed');
  assert.ok(validateBoardGraph(end));
  const final = settleBoard(end, { flags: [], recap: '兑现密约。', details: null, choices: '' });
  assert.equal(final.nodes.cove.recap, '兑现密约。');
  assert.deepEqual(final.nodes.inn, end.nodes.inn);
});

test('楼后改写可以明确移除旧代价，省略代价仍保留原值', () => {
  const b = prepareBoard(fixture());
  const exit = routes(b)[0];
  const choice = { id: exit.id, actionTitle: '从侧门前往钟楼', actionPrompt: '我从侧门绕向钟楼。' };
  const result = { recap: '新路口已经打开。', flags: [], choices: [choice] };
  assert.equal(routes(settleBoard(b, result))[0].opportunityCost, exit.opportunityCost);
  for (const opportunityCost of [null, '', '   ']) {
    const action = { ...choice, opportunityCost };
    const cleared = settleBoard(b, { ...result, choices: [action] });
    assert.equal(Object.hasOwn(routes(cleared)[0], 'opportunityCost'), false, JSON.stringify(opportunityCost));
    assert.equal(action.opportunityCost, opportunityCost);
    const refresh = transition(b, verdict('refresh', { choices: [action] }));
    assert.equal(routes(refresh)[0].opportunityCost, exit.opportunityCost);
  }
  assert.equal(routes(b)[0].opportunityCost, '渡船会在交涉时离岸。');
  for (const opportunityCost of [false, 10, {}])
    assert.throws(() => settleBoard(b, { ...result, choices: [{ ...choice, opportunityCost }] }), /路线填活内容无效/);
});

test('继续留格时正文提示在旧局势后直接承接本格最新摘要', () => {
  const b = transition(prepareBoard(fixture()), advance());
  const n = b.nodes[b.currentNodeId];
  const header = '本格最新进展（以本段为准承接）：';
  const entryPrompt = buildPrompt(b);
  assert.ok(!entryPrompt.includes(header));
  assert.equal(buildPrompt({ ...b, nodes: { ...b.nodes, [n.id]: { ...n, recap: '   ' } } }), entryPrompt);

  const initial = settleBoard(b, { flags: [], recap: '众人还在旧街。' });
  const latest = '玩家已经离开旧街，正躲在木栅栏后。';
  const settled = settleBoard(transition(initial, verdict('stay')), { flags: [], recap: latest });
  const prompt = buildPrompt(transition(settled, verdict('stay')));
  assert.ok(prompt.includes(n.situation + '\n' + header + latest + '\n' + n.script));
  assert.ok(!prompt.includes(initial.nodes[n.id].recap));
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
  const d = replan('watch', 1);
  const next = transition(b, d);
  assert.ok(validateBoardGraph(next));
  assert.ok(next.archive[0].edges.some((e) => e.id === 'dock_ferry'));
  assert.equal(next.nodes.dock.status, 'completed');
});

test('普通裁决清理空 outcome 且不修改模型原始结果', () => {
  const b = prepareBoard(fixture());
  for (const decision of [verdict('stay'), advance(), wild(), replan()]) {
    const expected = transition(b, decision);
    for (const outcome of [null, '', ' \t']) {
      const raw = { ...decision, outcome };
      assert.equal(Object.hasOwn(cleanDecision(raw), 'outcome'), false, decision.route);
      assert.equal(raw.outcome, outcome);
      assert.deepEqual(transition(b, raw), expected);
    }
  }
});

test('终点裁决必填且仅终点可用，清洗可选空值但拒绝非法成色和因果', () => {
  const first = prepareBoard(fixture());
  const b = transition(first, verdict('skip', {
    target: 'gate', recap: '抵达旧闸门。', details: ['gate', 'beacon'].map(detail),
  }));
  const move = verdict('align', { target: 'beacon', recap: '进入海灯。' });
  assert.throws(() => transition(b, move), /outcome|终局/);
  for (const outcome of [null, '', '  ']) {
    assert.throws(() => transition(b, { ...move, outcome }), /outcome|终局/);
    assert.throws(() => transition(b, { ...move, outcome }, { fromHistory: true }), /outcome|终局/);
  }
  assert.throws(() => transition(first, { ...advance(), outcome: endingOutcome() }), /outcome|终点/);
  for (const patch of [{ tone: 'mixed' }, { tone: ['complete'] }, { payoffs: ['', null] }, { payoffs: [42] }, { payoffs: ['1', '2', '3', '4'] },
    { summary: ' ' }, { aftermath: false }]) {
    assert.throws(() => transition(b, { ...move, outcome: { ...endingOutcome(), ...patch } }));
  }
  for (const aftermath of [null, '  ']) {
    const raw = { ...move, outcome: { ...endingOutcome(), extra: '附言', aftermath, payoffs: [null, ' ', '海灯重亮。'] } };
    const snapshot = structuredClone(raw);
    const done = transition(b, raw);
    assert.deepEqual(done.outcome, { tone: 'bittersweet', summary: endingOutcome().summary, payoffs: ['海灯重亮。'] });
    assert.deepEqual(raw, snapshot);
    assert.equal(b.outcome, undefined);
  }
});
