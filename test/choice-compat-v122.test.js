import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, routes } from '../src/board.js';
import { createDirector } from '../src/director.js';
import { cleanDecision, cleanSettlement, settleBoard, transition } from '../src/transitions.js';
import { DEFAULTS } from '../src/types.js';
import { detail, fixture, verdict } from './fixture.js';

const judge = answer => createDirector(() => ({ chat: [] }), () => DEFAULTS, async () => answer);
const action = id => ({ id, actionTitle: '前往下一处', actionPrompt: '我沿石阶前进。', opportunityCost: '错过渡船。' });
const inn = () => verdict('skip', {
  target: 'inn', recap: '抵达驿站。', details: ['inn', 'beacon', 'cove'].map(detail),
  choices: ['inn_beacon', 'inn_cove'].map(action),
});

test('补判 align 兼容 n3_1-n4_1 的多余风味及附言，仅提交允许更新的行动字段', async () => {
  const raw = fixture();
  const rename = id => ({ watch: 'n3_1', gate: 'n4_1' })[id] ?? id;
  raw.nodes = Object.fromEntries(Object.values(raw.nodes).map(n => [rename(n.id), { ...n, id: rename(n.id) }]));
  raw.edges = raw.edges.map(e => ({ ...e, from: rename(e.from), to: rename(e.to), id: rename(e.from) + '-' + rename(e.to) }));
  const board = prepareBoard(raw);
  const expected = action('n3_1-n4_1');
  for (const extra of [{ flavor: 1 }, { flavor: '1' }, { flavor: 'aggressive' }, { note: '说明', score: 0.9 }]) {
    const answer = verdict('align', {
      target: 'n3_1', recap: '抵达钟楼。', details: ['n3_1', 'n4_1'].map(detail),
      choices: [{ ...expected, ...extra }],
    });
    const original = structuredClone(answer);
    const decision = await judge(answer).decide(board, '我去钟楼。', null, false, undefined, '已抵达钟楼。');
    assert.deepEqual(decision.choices, [expected]);
    const next = transition(board, decision);
    assert.equal(next.currentNodeId, 'n3_1');
    assert.deepEqual(routes(next), [{ ...board.edges.find(e => e.id === expected.id), ...expected }]);
    assert.deepEqual(answer, original);
  }
});

test('跳格、重推和楼后结算均保留隐藏路线原有风味与钥匙条件', async () => {
  let board = prepareBoard(fixture());
  for (const kind of ['skip', 'refresh', 'settle']) {
    const choices = inn().choices.map(c => ({ ...c, actionTitle: kind + c.id }));
    const answer = kind === 'skip' ? inn() : kind === 'refresh'
      ? verdict('refresh', { details: ['beacon', 'cove'].map(detail) })
      : { flags: [], recap: '等待渡船。' };
    answer.choices = choices.map(c => ({ ...c, flavor: 1, annotation: { source: 'model' } }));
    const original = structuredClone(answer);
    const d = judge(answer);
    const update = kind === 'settle' ? await d.settleReply(board, '等待渡船。')
      : await d.decide(board, '继续。', null, kind === 'refresh');
    assert.deepEqual(update.choices, choices);
    board = kind === 'settle' ? settleBoard(board, update) : transition(board, update);
    const hidden = board.edges.find(e => e.id === 'inn_cove');
    assert.deepEqual([hidden.actionTitle, hidden.flavor, hidden.conditionFlag], [kind + 'inn_cove', 'hidden', 'key']);
    assert.deepEqual(routes(board).map(e => e.to), ['beacon']);
    assert.deepEqual(answer, original);
  }
});

test('冗余字段不能改写起止点和解锁条件，也不能掩盖非法编号或缺失必填项', () => {
  const b = transition(prepareBoard(fixture()), inn());
  const choice = action('inn_cove');
  const apply = c => settleBoard(b, { flags: [], recap: '等候。', choices: [c] });
  const forged = { ...choice, from: 'dock', to: 'west', conditionFlag: 'weather', locked: false };
  assert.deepEqual(apply(forged), apply(choice));
  assert.throws(() => apply({ ...choice, flavor: 2, id: 'wrong' }), /choices\[0\].*wrong.*直连路线/);
  assert.throws(() => settleBoard(b, { flags: [], recap: '等候。', choices: [choice, forged] }),
    /choices\[1\].*inn_cove.*重复/);
  const missing = { id: choice.id, actionTitle: choice.actionTitle, flavor: 1 };
  for (const malformed of [missing, { ...missing, actionPrompt: 1 }, { ...missing, actionPrompt: '  ' }]) {
    assert.throws(() => apply(malformed), error => {
      assert.match(error.message, /choices\[0\]/);
      assert.match(error.message, /inn_cove/);
      assert.match(error.message, /actionPrompt/);
      assert.doesNotMatch(error.message, /actionTitle|未知字段/);
      assert.match(error.message, Object.hasOwn(malformed, 'actionPrompt') ? /非空文本/ : /缺少必填字段/);
      return true;
    });
  }
});

test('裁判和楼后结算丢弃附言与格子状态，不改变原始输入或放宽必填校验', () => {
  const board = prepareBoard(fixture());
  const fields = {
    recap: '船已靠岸。', flags: [{ id: 'tide', text: '退潮了。', kind: 'state' }],
    details: [detail('watch')], choices: [action('dock_watch')],
  };
  const annotated = {
    ...fields, confidence: 0.8, route: null, target: ' ', audit: { stage: true },
    flags: [{ ...fields.flags[0], source: '天气' }],
    details: [{ ...fields.details[0], layer: 99, type: 'ending', status: 'completed', hiddenEnding: true }],
    choices: [{ ...fields.choices[0], flavor: 3, pendingAction: true }],
  };
  const original = structuredClone(annotated);
  assert.deepEqual(cleanSettlement(annotated), fields);
  assert.deepEqual(settleBoard(board, annotated), settleBoard(board, fields));
  const stay = verdict('stay', { flags: annotated.flags, note: '留在原地' });
  stay.audit.explanation = false;
  assert.deepEqual(cleanDecision(stay), verdict('stay', { flags: fields.flags }));
  assert.deepEqual(transition(board, stay).flags, fields.flags);
  delete stay.audit.stage;
  assert.throws(() => transition(board, stay), /audit.*缺少必填字段.*stage/);
  assert.throws(() => settleBoard(board, { ...annotated, flags: [{ id: 'tide', kind: 'state', note: '退潮了。' }] }),
    /flags\[0\].*缺少必填字段.*text/);
  assert.deepEqual(annotated, original);
});
