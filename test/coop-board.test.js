import test from 'node:test';
import assert from 'node:assert/strict';
import { generateChapterSkeleton, hasEdgeCrossing } from '../src/mapgen.js';
import { nodeSchema, outgoing, prepareBoard, reachable, routes, validateBoardGraph } from '../src/board.js';
import { applyCoopControl, cleanSettlement, settleBoard, transition } from '../src/transitions.js';
import { buildPrompt } from '../src/prompt.js';
import { advance, detail, endingOutcome, fixture, replan, verdict } from './fixture.js';

function slot(i, totalTurns = 3, plan = 4) {
  return {
    characterId: 'person_' + i, characterName: '港口同伴' + i, targetRank: plan - 1,
    capsuleId: 'capsule_' + i, totalTurns,
    capsule: {
      title: '共同修理航灯', form: '生活合作', coreIssue: '能否交付备用钥匙',
      growthGoal: '信任同伴', promptDirection: '借眼前灯火展开',
      requiresRelationship: true, boonIdea: '港务许可',
      beatPlan: ['检查现场灯油', '交出备用钥匙', '协力点亮信标'].slice(-totalTurns),
    },
  };
}

const generated = (slots = [], seed = 27) => generateChapterSkeleton({
  layers: 6, width: 6, endings: 3, includeHidden: true, seed, coopSlots: slots,
});
function withCoop(totalTurns = 3, requiresRelationship = true, plan = 4) {
  const raw = fixture(), event = slot(1, totalTurns, plan);
  event.capsule.requiresRelationship = requiresRelationship;
  const placed = Object.values(generated([event]).nodes).find(n => n.type === 'coop');
  Object.assign(raw.nodes.watch, { type: 'coop', coop: placed.coop });
  return prepareBoard(raw);
}
const step = (board, patch = {}) => settleBoard(board, {
  recap: '同伴已交出备用钥匙。', flags: [], coopEvent: { progressed: true, completed: false }, ...patch,
});
const success = () => ({
  progressed: true, completed: true, boon: '港务互信许可',
  summary: { choice: '接受钥匙', result: '航灯重亮', change: '愿意托付', openHooks: ['另一艘船'], resolvedHooks: [] },
});
const control = (board, action, patch) => applyCoopControl(board, { nodeId: 'watch', action, ...patch });

test('羁绊格只在含起点的前半程，优先让玩家在事件完成后有多条可选路线', () => {
  for (let layers = 4; layers <= 20; layers++) {
    for (const width of [5, 6, 7]) for (const endings of [2, 3, 4]) {
      const opts = { layers, width, endings, includeHidden: true, seed: layers * width + endings };
      const base = generateChapterSkeleton(opts);
      const early = Object.values(base.nodes).filter(n => n.layer > 0 && (n.layer + 1) * 2 <= layers);
      const isFork = n => base.edges.filter(e => e.from === n.id && !e.conditionFlag).length > 1;
      const one = generateChapterSkeleton({ ...opts, coopSlots: [slot(1)] });
      const chosen = Object.values(one.nodes).find(n => n.coop);
      assert.ok(early.some(n => n.id === chosen.id));
      if (early.some(isFork)) assert.ok(isFork(chosen));
      const coopSlots = early.map((_, i) => slot(i));
      const full = generateChapterSkeleton({ ...opts, coopSlots });
      assert.deepEqual(Object.values(full.nodes).filter(n => n.coop).map(n => n.id), early.map(n => n.id));
      assert.deepEqual(full.edges, base.edges);
      assert.throws(() => generateChapterSkeleton({ ...opts, coopSlots: [...coopSlots, slot(999)] }), /前半程/);
    }
  }
});

test('羁绊槽可同层或相邻层，只占内部格并保留普通退路、完整连边和公开终点', () => {
  let sameLayer = false, direct = false;
  const slots = [1, 2, 3, 4].map(i => slot(i));
  for (let seed = 0; seed < 30; seed++) {
    const old = generated([], seed), b = generated(slots, seed);
    assert.deepEqual(Object.keys(old.nodes), Object.keys(b.nodes));
    assert.deepEqual(old.edges, b.edges);
    assert.deepEqual(b, generated(slots, seed));
    assert.equal(hasEdgeCrossing(b), false);
    const ns = Object.values(b.nodes), specials = ns.filter(n => n.coop);
    assert.equal(specials.length, slots.length);
    assert.equal(new Set(specials.map(n => n.coop.characterId)).size, slots.length);
    assert.ok(specials.every(n => n.layer >= 1 && n.layer <= 2 && n.type === 'coop'));
    assert.ok([1, 2, 3].every(layer => ns.some(n => n.layer === layer && !n.coop)));
    for (const n of ns.filter(n => !b.endingNodeIds.includes(n.id))) {
      const accessible = reachable({ ...b, flags: [] }, n.id, true);
      assert.ok(b.endingNodeIds.some(id => accessible.has(id) && !b.nodes[id].hiddenEnding));
    }
    sameLayer ||= new Set(specials.map(n => n.layer)).size < specials.length;
    direct ||= b.edges.some(e => b.nodes[e.from].coop && b.nodes[e.to].coop);
  }
  assert.ok(sameLayer && direct);
  const capacity = Object.values(generated().nodes).filter(n => n.layer > 0 && n.layer < 3).length;
  assert.equal(Object.values(generated(Array.from({ length: capacity }, (_, i) => slot(i))).nodes)
    .filter(n => n.coop).length, capacity);
  assert.throws(() => generated(Array.from({ length: capacity + 1 }, (_, i) => slot(i))), /前半程.*可用羁绊格位/);
  assert.throws(() => generated([slots[0], slots[0]]), /角色重复/);
});

test('4000 字档不在多轮羁绊中强写高潮或跨日，保留本轮落点和玩家回应机会', () => {
  const opening = withCoop();
  opening.chapterPlan = { acts: [{ from: 1, to: 4, goal: '远航寻找伙伴', turn: '船员失踪' }] };
  const first = transition(opening, advance());
  const next = step(first);
  for (const [board, route] of [[first, 'align'], [next, 'stay']]) {
    const prose = buildPrompt(board, { length: 'saga' }, {}, route);
    assert.match(prose, /4000 字以上.*不强求完成整件事/);
    assert.match(prose, /本轮羁绊演出的指定落点，等待玩家下一次回应/);
    assert.doesNotMatch(prose, /数周、数月|时间蒙太奇|阶段性高潮|远航寻找伙伴|船员失踪/);
    assert.equal(board.currentNodeId, 'watch');
    assert.deepEqual(routes(board), []);
  }
  assert.equal(next.nodes.watch.coop.turnsPlayed, 1);
});

test('羁绊元数据只允许在内部羁绊格，开局不能预写关系或进度', () => {
  const raw = fixture(), c = withCoop().nodes.watch.coop;
  assert.throws(() => nodeSchema({ ...raw.nodes.watch, coop: c }), /只有羁绊格/);
  assert.throws(() => nodeSchema({ ...raw.nodes.watch, type: 'coop' }), /羁绊格/);
  assert.throws(() => prepareBoard({ ...raw, nodes: { ...raw.nodes, watch: {
    ...raw.nodes.watch, type: 'coop', coop: { ...c, confirmedRelationship: 'friend' },
  } } }), /开局羁绊格/);
});

test('2、3 轮演出由楼后结算推进，提前报完成不会升阶，关系双闸门达成后只发一枚筹码', () => {
  for (const plan of [4, 7, 10]) for (const total of [2, 3]) {
    const start = withCoop(total, true, plan);
    let b = transition(start, advance());
    assert.equal(b.currentNodeId, 'watch');
    assert.equal(b.nodes.watch.coop.status, 'active');
    assert.deepEqual(routes(b), []);
    assert.equal(outgoing(b).length, 1);
    assert.throws(() => transition(b, verdict('skip', { target: 'beacon', recap: '离开' })), /留在本格/);
    assert.equal(transition(b, verdict('stay')).nodes.watch.coop.turnsPlayed, 0);
    assert.equal(step(b, { coopEvent: { progressed: false, completed: false } }).nodes.watch.coop.turnsPlayed, 0);
    for (let turn = 0; turn < total - 1; turn++) {
      assert.throws(() => control(b, 'confirm', { relationship: 'lover' }), /真实回应/);
      const prompt = buildPrompt(b);
      assert.ok(prompt.includes('第 ' + (turn + 1) + '/' + total + ' 轮'));
      assert.ok(prompt.includes(b.nodes.watch.coop.capsule.beatPlan[turn]));
      assert.doesNotMatch(prompt, /反常细节切入|明确向玩家提问|展开此前铺垫的困境|破局与局部结果/);
      const custom = buildPrompt(b, {}, {pacing:'用动作停笔', boon:'归还信物'});
      assert.match(custom, /用动作停笔/);
      assert.doesNotMatch(custom, /归还信物|协力点亮信标/);
      if (turn === total - 2) assert.match(custom, /留出回应/);
      b = step(b, { coopEvent: success(), coopPlayerResponded: true });
      assert.equal(b.nodes.watch.coop.playerResponded, false);
      assert.equal(b.nodes.watch.coop.status, 'active');
      assert.ok(!b.flags.some(f => f.id.startsWith('coop_boon_')));
    }
    assert.match(buildPrompt(b), /停在关系选择面前/);
    assert.throws(() => control(b, 'confirm', { relationship: 'lover' }), /真实回应/);
    assert.match(buildPrompt(b, {}, {boon:'归还信物'}), /归还信物/);
    assert.doesNotMatch(buildPrompt(b), /主线可用的具体帮助/);
    b = step(b, { coopEvent: success(), coopPlayerResponded: true });
    assert.equal(b.nodes.watch.coop.status, 'active');
    assert.throws(() => control(b, 'archive', { event: success() }), /关系确认/);
    b = control(b, 'confirm', { relationship: 'friend' });
    assert.match(buildPrompt(b), /已点击确认关系：挚友/);
    assert.throws(() => control(b, 'confirm', { relationship: 'lover' }), /确认关系/);
    const done = control(b, 'archive', { event: success() });
    assert.equal(done.nodes.watch.coop.status, 'completed');
    assert.equal(done.nodes.watch.coop.turnsPlayed, total); // Confirmation + archive use the same reply.
    assert.deepEqual(done.nodes.watch.coop.archive, success().summary);
    assert.equal(routes(done)[0].to, 'gate');
    assert.match(done.flags.find(f => f.id === done.nodes.watch.coop.boonId).text, /港口同伴1.*港务互信许可/);
    assert.equal(step(done, { coopEvent: success() }).flags.length, done.flags.length);
    assert.ok(validateBoardGraph(done));
    assert.deepEqual(done.edges, b.edges);
    assert.equal(start.nodes.watch.coop.turnsPlayed, 0);
  }
});

test('一般羁绊格自动收束，更新未来计划保留已演部分，失败归档放行出口并保留后果', () => {
  let b = transition(withCoop(2, false), advance());
  b = step(b);
  const original = structuredClone(b);
  const updated = control(b, 'regenerate', { beatPlan: ['被替换的开篇', '顺着暗礁找入口'] });
  assert.deepEqual(updated.nodes.watch.coop.capsule.beatPlan, [b.nodes.watch.coop.capsule.beatPlan[0], '顺着暗礁找入口']);
  assert.deepEqual(b, original);
  const done = step(updated, { coopEvent: success() });
  assert.equal(done.nodes.watch.coop.status, 'completed');
  assert.ok(transition(done, verdict('align', { target: 'gate', recap: '一起离开', details: [detail('beacon')] })));
  const failed = control(updated, 'fail', { reason: '被潮水冲散' });
  assert.equal(failed.nodes.watch.coop.failure, '被潮水冲散');
  assert.equal(failed.nodes.watch.coop.status, 'failed');
  assert.equal(failed.nodes.watch.coop.archive, undefined);
  assert.ok(!failed.nodes.watch.coop.boonId && routes(failed).length);
  assert.throws(() => control(failed, 'archive', { event: success() }), /可操作/);
});

test('旁路与重绘将未演出的格子标记为错失，无虚构升阶与筹码', () => {
  const b = withCoop();
  const bypass = transition(b, verdict('align', { target: 'path', recap: '改走山道', details: [detail('ridge')] }));
  const removed = transition(b, replan()).archive[0].nodes.find(n => n.id === 'watch');
  for (const n of [bypass.nodes.watch, removed]) {
    assert.equal(n.status, 'missed');
    assert.equal(n.coop.status, 'missed');
    assert.equal(n.coop.turnsPlayed, 0);
    assert.equal(n.coop.archive, undefined);
    assert.equal(n.coop.boonId, undefined);
  }
  assert.equal(b.nodes.watch.coop.status, 'pending');
});

test('连续羁绊格逐层从迷雾填活，完成两次并抵达公开终点，或重绘保留既得成果', () => {
  const options = [1, 2, 3, 4].map(i => {
    const s = slot(i, 2);
    s.capsule.requiresRelationship = false;
    return s;
  });
  let map, pair;
  for (let seed = 0; seed < 50 && !pair; seed++) {
    map = generated(options, seed);
    pair = map.edges.find(e => map.nodes[e.from].layer === 1 && map.nodes[e.from].coop && map.nodes[e.to].coop);
  }
  assert.ok(pair);
  const raw = { ...fixture(), ...map,
    nodes: Object.fromEntries(Object.values(map.nodes).map(n => [n.id, { ...detail(n.id), ...n }])),
    edges: map.edges.map(e => ({ ...e, flavor: e.conditionFlag ? 'hidden' : 'story',
      actionTitle: '沿岸前进', actionPrompt: '我沿岸前进。' })),
  };
  function move(b, to) {
    const target = b.nodes[to];
    return transition(b, verdict('align', { target: to, recap: '沿港边前进',
      details: [detail(to), ...outgoing(b, to).map(e => detail(e.to))],
      ...(target.type === 'ending' && { outcome: endingOutcome() }),
    }));
  }
  let b = prepareBoard(raw);
  assert.equal(b.nodes[pair.to].hydrated, false);
  b = move(b, pair.from);
  assert.equal(b.nodes[pair.to].hydrated, true);
  assert.equal(b.nodes[pair.to].coop.status, 'pending');
  assert.deepEqual(routes(b), []);
  b = step(step(b), { coopEvent: success() });
  const firstBoon = b.nodes[pair.from].coop.boonId;
  assert.ok(routes(b).some(e => e.id === pair.id));
  const rewritten = transition(b, replan(pair.from, 1));
  assert.equal(rewritten.nodes[pair.from].coop.status, 'completed');
  assert.ok(rewritten.flags.some(f => f.id === firstBoon));
  assert.equal(rewritten.archive[0].nodes.find(n => n.id === pair.to).coop.status, 'missed');
  b = move(b, pair.to);
  assert.equal(b.nodes[pair.to].coop.turnsPlayed, 0);
  assert.deepEqual(routes(b), []);
  b = step(step(b), { coopEvent: success() });
  const secondBoon = b.nodes[pair.to].coop.boonId;
  assert.notEqual(firstBoon, secondBoon);
  while (b.status === 'active') {
    const edge = routes(b).find(e => !e.conditionFlag);
    b = move(b, edge.to);
    if (b.nodes[b.currentNodeId].coop?.status === 'active') b = step(step(b), { coopEvent: success() });
  }
  assert.ok(!b.nodes[b.currentNodeId].hiddenEnding);
  assert.ok([firstBoon, secondBoon].every(id => b.flags.filter(f => f.id === id).length === 1));
  assert.ok(validateBoardGraph(b));
});

test('清洗楼后结算保留好感操作，同时验证归档结果的形状', () => {
  const delta = [{ id: 'person_1', delta: -4, reason: '扣留钥匙' }];
  const raw = { flags: [], recap: '提出质疑', coopAffinity: delta, coopEvent: success() };
  assert.deepEqual(cleanSettlement(raw).coopAffinity, delta);
  assert.throws(() => cleanSettlement({ ...raw, coopEvent: { progressed: true, completed: true } }), /完整归档/);
  assert.throws(() => cleanSettlement({ ...raw, coopAffinity: [{ id: 'x', delta: '3', reason: '错误' }] }), /好感变动/);
});

test('好感、羁绊事件及归档按各自字段清洗，不接受模型改写关系或阶级', () => {
  const change = { id: 'person_1', delta: 3, reason: '一起点亮信号灯' };
  const event = success();
  const raw = { flags: [], recap: '灯已亮起', coopAffinity: [{ ...change, rank: 9, name: '菲碧' }],
    coopEvent: { ...event, confirmedRelationship: 'lover', summary: { ...event.summary, rank: 9, note: '附注' } } };
  const original = structuredClone(raw);
  const cleaned = cleanSettlement(raw);
  assert.deepEqual(cleaned.coopAffinity, [change]);
  assert.deepEqual(cleaned.coopEvent, event);
  assert.deepEqual(raw, original);
  delete raw.coopEvent.summary.result;
  assert.throws(() => cleanSettlement(raw), /缺少必填字段.*result/);
});

test('羁绊进行中允许空的可选归档和筹码，已完成时仍要求两项齐全', () => {
  const base = { flags: [], recap: '等待回应' };
  for (const value of [null, '  ']) {
    const coopEvent = { progressed: true, completed: false, summary: value, boon: value, preThink: '说明' };
    assert.deepEqual(cleanSettlement({ ...base, coopEvent }).coopEvent, { progressed: true, completed: false });
    assert.throws(() => cleanSettlement({ ...base, coopEvent: { ...coopEvent, completed: true } }), /完整归档/);
  }
  for (const bad of [null, [], { progressed: 'true', completed: false }])
    assert.throws(() => cleanSettlement({ ...base, coopEvent: bad }), /羁绊/);
});
