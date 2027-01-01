import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCustomParams, parseJSON, requestJSON } from '../src/llm.js';
import { prepareBoard, routes, visibleEnding } from '../src/board.js';
import { createDirector } from '../src/director.js';
import { DEFAULTS } from '../src/types.js';
import { settleBoard, transition } from '../src/transitions.js';
import { afterOpening, advance, audit, detail, fixture, mainConnection, verdict } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';
import { renderSettings } from '../src/ui-settings.js';
import { judgeError } from '../src/dom.js';
import { installDOM } from './dom-fixture.js';

function judge(answers, settings = {}) {
  const calls = [];
  const director = createDirector(() => ({ chat: [] }), () => ({ ...DEFAULTS, ...settings }),
    async (_, __, prompt) => {
      calls.push(prompt);
      assert.ok(calls.length <= answers.length, '不应额外请求');
      return answers[calls.length - 1];
    });
  return { director, calls };
}
const board = prepareBoard(fixture());
const action = id => ({ id, actionPrompt: '我沿石阶前进。', actionTitle: '踏上石阶' });
const coop = { characters: Object.fromEntries(['alice', 'bob'].map(id => [id, { id, name: id, rankPlan: 4 }])) };
const score = (id, delta) => ({ id, delta, reason: '共同修灯' });

test('只修正 JSON 结构标点、文本内换行和尾逗号，保持叙事及自定义参数的语义', () => {
  const raw = '{"text"："逗号，冒号：保留，}与\\"引号\\"\\n下一行"，"list":[1，2，]，}'.replace('\\n', '\n');
  const expected = { text: '逗号，冒号：保留，}与"引号"\n下一行', list: [1, 2] };
  assert.deepEqual(parseJSON(raw), expected);
  assert.deepEqual(parseJSON(JSON.stringify(raw)), expected);
  assert.deepEqual(parseJSON('[1] ' + raw), expected);
  assert.throws(() => parseCustomParams('{"a":1,}'));
  for (const bad of [raw + '{}', raw + '[1,2,]', '[{},]', '{"x":[,]}', '{"x":[1,,]}',
    '{"x":1', JSON.stringify('{}{}'), JSON.stringify('[{}]'), '{"__proto__":{},}'])
    assert.throws(() => parseJSON(bad), bad);
});

// Android judge output closed the root object after details, then continued with choices.
function earlyClose(id = 'watch_gate') {
  const raw = {
    route: 'align', audit: true, target: 'watch', recap: '收到密信。',
    entryModifier: '绕过守卫', details: [{...detail('gate'), script: '保留字面量 ]}, "choices": [ 和引号'}],
    choices: [action(id)], flags: [],
  };
  const broken = JSON.stringify(raw).replace('],"choices":', ']}\n\n,"choices":');
  return {raw, broken};
}

test('裁判在 details 后提前闭合，保留完整 choices、后续字段和字符串原文', () => {
  const {raw, broken} = earlyClose();
  for (const source of [broken, JSON.stringify(broken), '```json\n' + broken + '\n```',
    '<think>核对</think>' + broken.replace('}\n\n,', '} , ')])
    assert.deepEqual(parseJSON(source), raw);
  const trailing = { ...raw, achievements:{updates:[]}, echoPick:null, coopPlan:{hints:[]} };
  const expanded = JSON.stringify(trailing).replace('],"choices":', ']}\n\n,"choices":');
  assert.deepEqual(parseJSON(expanded), trailing);
  const nested = '{"wrapped":' + broken;
  assert.deepEqual(parseJSON(nested), JSON.parse(nested));
  assert.throws(() => parseCustomParams(broken));
});

test('修复仅限同一裁决的顶层 details 与 choices 之间，仍拦截缺损、多对象与字段冲突', () => {
  const {broken} = earlyClose();
  const split = broken.indexOf('\n\n,');
  for (const bad of [
    broken.slice(0, split) + ',"choices":', broken.slice(0, split) + ',"choices":[',
    broken.slice(0, -1), broken + '{}', broken + '\n[{}]', '{}\n' + broken,
    broken.replace(',"choices":', ',{"choices":'), broken.replace('"details":','"flags":'),
    broken.replace('"route":','"other":'), broken.replace('"details":','"choices":[],"details":'),
    broken.replace('"flags":[]','"constructor":{}'), broken.replace('"flags":[]','"route":"skip"'),
    broken.slice(0, split) + '\n{"choices":[]}',
  ]) assert.throws(() => parseJSON(bad), bad);
});

test('主连接一次返回即可修复并推进，非法下游编号仍由判路校验拒绝', async () => {
  let calls = 0;
  const ctx = {chat:[], ...mainConnection(() => earlyClose(++calls === 1 ? 'watch_gate' : 'invented').broken)};
  const director = createDirector(() => ctx, () => ({ ...DEFAULTS, mode:'main', chatPreset:'' }));
  const decision = await director.decide(board, '叩响钟楼');
  const after = transition(board, decision);
  assert.equal(after.currentNodeId, 'watch');
  assert.equal(routes(after)[0].actionTitle, '踏上石阶');
  assert.equal(calls, 1);
  await assert.rejects(director.decide(board, '叩响钟楼'), /路线|出口|行动|编号/);
  assert.equal(calls, 2);
});

test('重复 JSON 键在对象各层独立核对，拒绝转义同名键冲突', () => {
  assert.deepEqual(parseJSON('{"a":{"id":1,"id":1},"b":[{"id":2},{"id":3}]}'),
    { a: { id: 1 }, b: [{ id: 2 }, { id: 3 }] });
  for (const raw of ['{"route":"stay","route":"skip"}', '{"a":[{"id":"A","\\u0069d":"B"}]}',
    '{"a":{"x":1},"a":{"x":2}}', '{"a":[1],"a":[2]}'])
    assert.throws(() => parseJSON(raw), /重复字段值冲突/);
});

test('留格可清洗布尔字符串、空 flags 与多余小结，绝不放行移动或伪布尔值', async () => {
  const raw = { route: ' STAY ', flags: null, recap: '一句寒暄', audit: { ...audit, stage: ' true ' } };
  const original = structuredClone(raw);
  const { director } = judge([{ preThink: '交流', decision: raw }]);
  assert.deepEqual(await director.decide(board, '问好'), verdict('stay'));
  assert.deepEqual(raw, original);
  for (const invalid of [{ ...raw, target: 'watch' }, { ...raw, audit: { ...audit, stage: 'yes' } },
    { ...raw, choices: [action('dock_watch')] }, { decision: raw, route: 'stay' }, { ...raw, flags: undefined }])
    await assert.rejects(judge([invalid]).director.decide(board, '问好'));
  assert.throws(() => transition(board, raw));
});

test('裁决按编号还原字典，排除旧出口回显，去重相同行动并保留原图', async () => {
  const raw = { ...advance(), target: ' watch ', edgeId: ' dock_watch ', details: { ' gate ': detail('gate') },
    flags: [{ id: ' token ', kind: ' CLUE ', text: '一枚铜牌' }],
    choices: [action('dock_watch'), action('watch_gate'), action(' watch_gate ')] };
  const original = structuredClone(raw);
  const { director, calls } = judge([raw]);
  const result = await director.decide(board, '叩响钟楼');
  assert.deepEqual(result.choices, [action('watch_gate')]);
  assert.deepEqual(result.flags, []);
  const retrospective = await judge([raw]).director.decide(board, '叩响钟楼', null, false, undefined, '我接过一枚铜牌。');
  assert.deepEqual(retrospective.flags, [{ id: 'token', kind: 'clue', text: '一枚铜牌' }]);
  assert.equal(transition(board, result).currentNodeId, 'watch');
  assert.deepEqual(raw, original);
  assert.match(calls[0], /自由 align.*ferry_gate.*ferry_inn/);
  assert.match(calls[0], /details 和 choices.*并列数组/);
  for (const patch of [{ details: { gate: detail('inn') } }, { choices: [action('watch_gate'), { ...action('watch_gate'), actionTitle: '换路' }] },
    { choices: [action('invented')] }, { target: 'ferry' }]) {
    const m = judge([{ ...raw, ...patch }], { repairWriting: true });
    await assert.rejects(m.director.decide(board, '叩响钟楼'));
    assert.equal(m.calls.length, 1);
  }
});

test('结算字典仅更新已有出口，保持条件与角色演出校验', async () => {
  const { director } = judge([{ preThink: '靠岸', settlement: { recap: '渡船靠岸', flags: null,
    choices: { ' dock_watch ': { actionTitle: '去钟楼', actionPrompt: '我走向钟楼。' } } } }]);
  const result = await director.settleReply(board, '渡船靠岸');
  assert.equal(routes(settleBoard(board, result))[0].actionTitle, '去钟楼');
  assert.equal(routes(board)[0].actionTitle, '叩响钟楼');
});

test('锁定多出口与重推的结构示例列出全部实际编号，直接照抄示例无法落盘', async () => {
  for (const refresh of [true, false]) {
    const chosen = refresh ? null : routes(board)[1];
    const m = judge([{}]);
    await assert.rejects(m.director.decide(board, '出发', chosen, refresh));
    const example = JSON.parse(m.calls[0].split('\n').find(line => line.startsWith('{"route":')));
    assert.deepEqual(example.choices.map(e => e.id), refresh ? routes(board).map(e => e.id) : ['ferry_gate', 'ferry_inn']);
    assert.ok(example.choices.every(e => e.actionPrompt.startsWith('《SG填写：')));
    const copy = judge([example], { repairWriting: true });
    await assert.rejects(copy.director.decide(board, '出发', chosen, refresh), /照抄/);
    assert.equal(copy.calls.length, 1);
  }
});

test('同名普通标记不能开隐藏终点，得到钥匙后更新标记不再上锁', () => {
  const update = (b,kind) => settleBoard(b,{flags:[{id:'key',kind,text:'钥匙状态'}],recap:'核对'});
  const first = update(board,'state');
  const opened = update(first,'hidden_key');
  const changed = update(opened,'state');
  assert.equal(visibleEnding(first,first.nodes.cove),false);
  assert.equal(visibleEnding(opened,opened.nodes.cove),true);
  assert.equal(visibleEnding(changed,changed.nodes.cove),true);
  assert.equal(changed.flags.find(f=>f.id==='key').kind,'state');
});

test('局部补写默认关闭，开启只请求缺失文本，保留第一次的行动与裁决', async () => {
  const raw = { ...advance(), details: [{ ...detail('gate'), script: ' ' }], choices: [{ id: 'watch_gate', actionTitle: '原行动' }] };
  const original = structuredClone(raw);
  assert.equal(DEFAULTS.repairWriting, false);
  const off = judge([raw]);
  await assert.rejects(off.director.decide(board, '前进'), /script/);
  assert.equal(off.calls.length, 1);
  const m = judge([raw, { preThink: '说明', details: [{ id: 'gate', script: '共同推门', comment: '备注' }],
    choices: { watch_gate: { actionTitle: '原行动', actionPrompt: '我推开大门。', flavor: '额外标签' } } }], { repairWriting: true });
  const result = await m.director.decide(board, '前进');
  assert.equal(m.calls.length, 2);
  assert.match(m.calls[1], /仅补写.*缺失文本/);
  assert.doesNotMatch(m.calls[1], /重绘候选|角色、世界书及近期对话|沉船密约/);
  assert.equal(result.details[0].script, '共同推门');
  assert.equal(result.choices[0].actionTitle, '原行动');
  assert.equal(transition(board, result).currentNodeId, 'watch');
  assert.deepEqual(raw, original);
});

test('补写不能换边、改判、覆盖已有内容或反复调用，不给非法裁决补写', async () => {
  const raw = { ...advance(), choices: [{ id: 'watch_gate', actionTitle: '已确定' }] };
  for (const patch of [{ choices: [action('watch_gate')] }, { choices: [action('dock_path')] },
    { route: 'stay', choices: [] }, {}, { choices: [{ id: 'watch_gate', actionPrompt: ' ' }] }]) {
    const m = judge([raw, patch], { repairWriting: true });
    await assert.rejects(m.director.decide(board, '出发'));
    assert.equal(m.calls.length, 2);
  }
  for (const invalid of [{ ...raw, audit: { ...audit, goal: false } }, { ...raw, target: 'west' },
    { ...raw, choices: [action('invented')] }, { ...raw, flags: [{}] }]) {
    const m = judge([invalid], { repairWriting: true });
    await assert.rejects(m.director.decide(board, '出发'));
    assert.equal(m.calls.length, 1);
  }
});

test('好感仅复核冲突、非法或超出标尺的角色，合法分数不丢失、不重算', async () => {
  for (const bad of [[score('bob', 2), score('bob', 3)], [score('bob', 9)], [score('bob', -16)], [score('bob', '2.2')]]) {
    const raw = { flags: [], recap: '修灯', coopAffinity: [score(' alice ', '+2'), score('alice', 2), ...bad] };
    const m = judge([raw, { coopAffinity: [score('bob', -1), score('alice', 7)] }]);
    const result = await m.director.settleReply(board, '共同修灯', undefined, coop);
    assert.deepEqual(result.coopAffinity, [score('alice', 2), score('bob', -1)]);
    assert.equal(m.calls.length, 2);
    assert.match(m.calls[1], /bob/);
    assert.doesNotMatch(m.calls[1], /alice/);
  }
});

test('章间好感复核失败不取第一条、不截断分数、不猜零，合法上下限无需额外请求', async () => {
  for (const repair of [[], [score('bob', 9)], [score('alice', 2)]]) {
    const m = judge([{ coopAffinity: [score('bob', 88)] }, { coopAffinity: repair }]);
    await assert.rejects(m.director.settleIdle(coop, '修灯'), /coopAffinity.*bob/);
    assert.equal(m.calls.length, 2);
  }
  const scores = [score('alice', 8), score('bob', -15)];
  const m = judge([{ coopAffinity: scores }]);
  assert.deepEqual(await m.director.settleIdle(coop, '修灯'), { coopAffinity: scores });
  assert.equal(m.calls.length, 1);
});

test('解析和字段错误均可按需查看回复，内容只作文本，重试仍可用', async t => {
  const { find } = installDOM(t);
  const raw = '{"route":"<img src=x>"}';
  const ctx = { ConnectionManagerRequestService: { sendRequest: async () => raw.slice(0, -1) } };
  await assert.rejects(requestJSON(ctx, { ...DEFAULTS, chatPreset: '', mode: 'profile', profile: 'p' }, '问好'),
    error => error.rawReply === raw.slice(0, -1) && !JSON.stringify(error).includes('img'));
  let error;
  try { await judge([JSON.parse(raw)]).director.decide(board, '问好'); } catch (e) { error = e; }
  const result = judgeError(error);
  const details = find(e => e.className === 'sg-reply-details');
  const pre = find(e => e.tagName === 'PRE');
  assert.ok(!pre.textContent);
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
  assert.equal(pre.textContent, raw);
  assert.equal(pre.children.length, 0);
  find(e => e.textContent === '重试').click();
  assert.equal(await result, 'retry');
});

test('开局与重绘兼容带编号数组，不按数组顺序猜测，不接受重复编号或图结构变更', async () => {
  function asArrays(writing) {
    for (const key of ['nodes', 'choices']) {
      writing[key] = Object.entries(writing[key]).reverse().map(([id, row]) => ({ id: ' ' + id + ' ', ...row }));
    }
    return writing;
  }
  const director = createDirector(() => ({ chat: [] }), () => DEFAULTS, async (_, __, prompt) => {
    if (prompt.includes('开局骨架：')) return asArrays(chapterAnswer(prompt));
    const map = promptSkeleton(prompt, '重绘候选：');
    return verdict('replan', { audit: { ...audit, goal: false }, recap: '港口已被封锁',
      replacement: asArrays(writeSkeleton(map, false)) });
  });
  const start = afterOpening(await director.start({ layers: 5, endings: 4, seed: 42 }));
  assert.equal(start.endingNodeIds.length, 4);
  assert.ok(routes(start).every(edge => edge.actionTitle === '潮路' + edge.to));
  const replanned = transition(start, await director.decide(start, '绕行'));
  assert.ok(routes(replanned).every(edge => edge.actionTitle === '潮路' + edge.to));
  for (const corrupt of [w => w.nodes.push(w.nodes[0]), w => delete w.choices[0].id, w => w.choices[0].to = 'no']) {
    const invalid = createDirector(() => ({ chat: [] }), () => DEFAULTS, async (_, __, prompt) => {
      const w = asArrays(chapterAnswer(prompt));
      corrupt(w);
      return w;
    });
    await assert.rejects(invalid.start({ layers: 5, endings: 4, seed: 42 }), /编号无效或重复|不能改写骨架/);
  }
});

test('重推与跳格仅补遗漏的出口，合法响应不额外补判', async () => {
  for (const refresh of [true, false]) {
    const raw = refresh ? verdict('refresh', {
      details: ['watch', 'path', 'ferry'].map(detail), choices: [action('dock_watch'), action('dock_path')],
    }) : verdict('skip', { target: 'inn', recap: '绕道驿站',
      details: ['inn', 'beacon', 'cove'].map(detail), choices: [action('inn_beacon')] });
    const missing = action(refresh ? 'dock_ferry' : 'inn_cove');
    const m = judge([raw, { choices: [missing] }], { repairWriting: true });
    const result = await m.director.decide(board, '探路', null, refresh);
    assert.equal(m.calls.length, 2);
    assert.deepEqual(result.choices.at(-1), missing);
    if (refresh) {
      assert.match(m.calls[1], /"revealed":false/);
      assert.doesNotMatch(m.calls[1], /蒙面渡客|场景ferry/);
    }
    const next = transition(board, result);
    assert.equal(next.currentNodeId, refresh ? 'dock' : 'inn');
    const complete = judge([result], { repairWriting: true });
    await complete.director.decide(board, '探路', null, refresh);
    assert.equal(complete.calls.length, 1);
  }
});

test('局部补写支持一次补齐整行，补写中断时原棋盘不变', async () => {
  const raw = { ...advance(), details: [] };
  const patch = { details: [detail('gate')], choices: [action('watch_gate')] };
  const m = judge([raw, patch], { repairWriting: true });
  const result = await m.director.decide(board, '前进');
  assert.equal(transition(board, result).currentNodeId, 'watch');
  const original = structuredClone(board);
  const controller = new AbortController();
  let calls = 0;
  const director = createDirector(() => ({ chat: [] }), () => ({ ...DEFAULTS, repairWriting: true }), async () => {
    if (++calls === 1) return raw;
    controller.abort();
    return patch;
  });
  await assert.rejects(director.decide(board, '前进', null, false, controller.signal), { name: 'AbortError' });
  assert.deepEqual(board, original);
  assert.equal(calls, 2);
});

test('设置页补写默认关闭，可独立持久化并显示成本说明', t => {
  const { body, find } = installDOM(t);
  const settings = structuredClone(DEFAULTS);
  let saved;
  renderSettings(body, settings, { save: () => { saved = settings.repairWriting; }, profiles: () => [] });
  const input = find(e => e.textContent === '裁判漏写格子或行动时自动补写').parentNode.children[1];
  assert.equal(input.checked, false);
  assert.ok(find(e => e.textContent?.includes('最多额外请求一次')));
  input.checked = true;
  input.dispatchEvent(new Event('change'));
  assert.equal(saved, true);
});

test('忽略模型附言中的示例引用，保留 JSON 内原始文本预览，下一次失败不串回复', async () => {
  const ctx = { chat: [], ConnectionManagerRequestService: { sendRequest: async () => text } };
  let text = JSON.stringify({ ...verdict('stay'), reasoning: '参考《SG填写：…》' });
  const director = createDirector(() => ctx, () => ({ ...DEFAULTS, mode: 'profile', profile: 'p', chatPreset: '' }));
  const signal = new AbortController().signal;
  const decide = () => director.decide(board, '等船', null, false, signal);
  assert.deepEqual(await decide(), verdict('stay'));
  text = '{"route"： "wrong"，}';
  await assert.rejects(decide(), error => error.rawReply === text && /未知路由/.test(error.message));
  ctx.ConnectionManagerRequestService.sendRequest = async () => { throw new Error('网络中断'); };
  await assert.rejects(decide(), error => !error.rawReply && /网络中断/.test(error.message));
});

test('全员锁定时异常好感不发补判，也不将非法类型记作空数组', async () => {
  const frozen = { characters: { alice: { ...coop.characters.alice, locked: true } } };
  for (const coopAffinity of ['bad', [score('alice', 12)]]) {
    const m = judge([{ coopAffinity }]);
    await assert.rejects(m.director.settleIdle(frozen, '值夜'), /coopAffinity/);
    assert.equal(m.calls.length, 1);
  }
});

test('自定义评分仍遵守单次增量边界', async () => {
  const {inspectScores} = await import('../src/model-output.js');
  for (const [delta, ok] of [[-16,false],[-15,true],[0,true],[8,true],[9,false]]) {
    const {scores, disputed} = inspectScores([{id:'a',delta,reason:'示例'}],[{id:'a'}]);
    assert.equal(scores.has('a'),ok);
    assert.equal(disputed.has('a'),!ok);
  }
});
