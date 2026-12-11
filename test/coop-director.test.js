import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector, isFastRoute } from '../src/director.js';
import { outgoing, prepareBoard } from '../src/board.js';
import { DEFAULTS } from '../src/types.js';
import { detail, fixture, verdict } from './fixture.js';
import { chapterAnswer } from './writing-fixture.js';

const capsule = { title: '两人的旧约', form: '手艺修缮', coreIssue: '究竟修补还是替换', growthGoal: '商量责任边界',
  promptDirection: '先让对方开口', boonIdea: '修好的航灯', requiresRelationship: false, beatPlan: ['发现损伤', '等玩家决定', '共同修复'] };
const character = { id: 'phoebe', name: '菲碧', aliases: ['小菲'], notes: '会修航灯', rankPlan: 4, pendingTargetRank: 3,
  summaries: [{ rank: 1, floor: 9, form: '分工', coreIssue: '分配精力' }], failures: [], relationship: '' };
const slot = { characterId: character.id, characterName: character.name, targetRank: 3, capsuleId: 'cap1', totalTurns: 3,
  capsule: { ...capsule, requiresRelationship: true } };
const enabled = (key, content) => ({comment:'[' + key + ']', disable: false, content});
function model(entries = []) {
  const ctx = { chat: [{ mes: '现在的位置是东侧木栅栏。' }, { is_user: true, mes: '我愿意接过这盏灯。' }],
    name1: '旅行者', loadWorldInfo: async () => ({ entries }) };
  const mock = { ctx, calls: [], reply: () => ({}) };
  mock.director = createDirector(() => ctx, () => DEFAULTS, async (_ctx, _settings, prompt, _fetch, signal) => {
    mock.calls.push(prompt); return mock.reply(prompt, signal);
  });
  return mock;
}

test('胶囊只读该角色、本阶蓝图和同章避重，关系阶由本地决定', async () => {
  const m = model([enabled('sg_coop_forms', '自定义献礼'), enabled('sg_coop_rank_4', '## Rank 2\n相邻阶私文\n## Rank 3\n{{user}} 借灯'),
    enabled('sg_return_prethink_coop', '公开企划一句话'), enabled('sg_field_start_premise', '开局专用文风')]);
  m.reply = () => capsule;
  const result = await m.director.prepareCoopCapsule(character, { previous: [{ form: '一同做饭', coreIssue: '挑食' }] });
  assert.equal(result.requiresRelationship, true);
  const prompt = m.calls[0];
  for (const text of ['自定义献礼','旅行者 借灯','会修航灯','一同做饭','挑食','公开企划一句话']) assert.ok(prompt.includes(text), text);
  for (const text of ['东侧木栅栏','相邻阶私文','开局专用文风']) assert.ok(!prompt.includes(text), text);
  m.reply = () => ({ ...capsule, requiresRelationship: true });
  assert.equal((await m.director.prepareCoopCapsule({ ...character, rankPlan: 7 })).requiresRelationship, false);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(m.director.prepareCoopCapsule(character, {}, controller.signal), {name:'AbortError'});
  assert.equal(m.calls.length, 2);
});

test('重生成以现有事件和最新现场为基础，锁定已演拍、成长目标与关系闸门', async () => {
  const m = model();
  m.reply = () => ({ title: '模型试图重设计事件', beatPlan: ['商量照明优先次序', '把灯挂上木栅栏'] });
  const result = await m.director.prepareCoopCapsule(character,
    { turns: 3, currentCapsule: slot.capsule, played: 1, extra: '尊重现有锚点' });
  assert.deepEqual(result, {...slot.capsule, beatPlan:[capsule.beatPlan[0], '商量照明优先次序', '把灯挂上木栅栏']});
  for (const text of ['东侧木栅栏','发现损伤','商量责任边界','尊重现有锚点','数组长度必须为 2']) assert.ok(m.calls[0].includes(text));
  m.reply = () => ({ beatPlan: ['试图覆盖第一轮', '二', '三'] });
  await assert.rejects(m.director.prepareCoopCapsule(character, { turns: 3, currentCapsule: slot.capsule, played: 1 }), /未演轮数/);
});

test('开局携带人物及标题的轻摘要，附近判路读取完整胶囊与已确认关系', async () => {
  const m = model([enabled('sg_coop_forms', '只在胶囊调用的规则'),enabled('sg_field_start_premise', '贴住港口写'),
    enabled('sg_field_node_script', '格内专用文风'),enabled('sg_return_prethink_decide', '一句话方向')]);
  m.reply = chapterAnswer;
  const board = await m.director.start({seed:4, layers:4, endings:2, coopSlots:[slot]});
  const installed = Object.values(board.nodes).find(n => n.coop);
  assert.deepEqual(installed.coop.capsule, slot.capsule);
  for (const value of [capsule.title, slot.characterName,'贴住港口写']) assert.ok(m.calls[0].includes(value));
  for (const secret of [capsule.boonIdea,capsule.beatPlan[0],capsule.coreIssue,'只在胶囊调用的规则','一句话方向']) assert.ok(!m.calls[0].includes(secret), secret);
  const b = prepareBoard(fixture());
  const eventNode = b.nodes.watch;
  Object.assign(eventNode, { type:'coop', coop:structuredClone(installed.coop), hydrated:true });
  assert.equal(isFastRoute(b, outgoing(b).find(e => e.to === 'watch')), false);
  m.reply = () => verdict('stay');
  await m.director.decide(b, '先问问菲碧', null, false, undefined, undefined, undefined,
    { characters: {other:{name:'旧伙伴',relationship:'friend'}} });
  const prompt = m.calls.at(-1);
  for (const text of [capsule.boonIdea, '东侧木栅栏', '旧伙伴', 'friend', '一句话方向', '格内专用文风']) assert.ok(prompt.includes(text), text);
  assert.ok(!prompt.includes('只在胶囊调用的规则'));
  b.currentNodeId = eventNode.id; eventNode.coop.status = 'active'; eventNode.status = 'current';
  await m.director.decide(b, '我愿意', null);
  assert.match(m.calls.at(-1), /固定 route=stay/);
  m.reply = () => verdict('skip');
  await assert.rejects(m.director.decide(b, '走吧', null), /只能 stay/);
});

test('自由输入远跳羁绊格，锁定目标之后才读取远处胶囊并填活现场', async () => {
  const m = model();
  m.reply = chapterAnswer;
  let board, target;
  for (let seed = 0; seed < 12; seed++) {
    board = await m.director.start({seed, layers:10, endings:2, coopSlots:[slot]});
    target = Object.values(board.nodes).find(n => n.coop);
    if (target.layer > 2) break;
  }
  assert.ok(target.layer > 2);
  m.calls.length = 0;
  const exits = outgoing(board, target.id);
  m.reply = prompt => {
    if (prompt.includes('【跳格后的羁绊现场填活】'))
      return {details:[{...detail(target.id), script:'在东侧栅栏一起修理航灯。'}]};
    return verdict('skip', {target:target.id, recap:'到达了两人相约的位置。',
      details:[detail(target.id), ...exits.map(e => detail(e.to))],
      choices:exits.map(e => ({id:e.id, actionTitle:'查看前路', actionPrompt:'我查看前路。'}))});
  };
  const result = await m.director.decide(board, '我赶去赴约', null);
  assert.equal(result.target, target.id);
  assert.match(result.details.find(n => n.id === target.id).script, /东侧栅栏/);
  assert.equal(m.calls.length, 2);
  assert.ok(!m.calls[0].includes(capsule.coreIssue));
  assert.ok(m.calls[1].includes(capsule.coreIssue) && m.calls[1].includes('东侧木栅栏'));
});

test('同一楼后请求结算名单内好感，格外拒绝模型冒充真实回应或写入格内结果', async () => {
  const m = model([enabled('sg_return_prethink_settle', '公开结算格式'),enabled('sg_coop_forms', '只用于胶囊')]);
  const coop = {characters:{phoebe:character}};
  const b = prepareBoard(fixture());
  const row = {id:'phoebe',delta:1,reason:'实际接过灯'};
  m.reply = () => ({ recap: '接过了航灯。', flags: [], coopAffinity:[{id:'路人',delta:99,reason:'冒名'}, row, row],
    coopPlayerResponded:true, coopEvent:{completed:true} });
  const r = await m.director.settleReply(b, '菲碧把灯交给我。', undefined, coop);
  assert.deepEqual(r.coopAffinity, [row]);
  assert.ok(!('coopPlayerResponded' in r) && !('coopEvent' in r));
  assert.equal(m.calls.length, 1);
  assert.match(m.calls[0], /我愿意接过这盏灯/);
  assert.match(m.calls[0], /公开结算格式/);
  assert.doesNotMatch(m.calls[0], /只用于胶囊/);
  const plain = await m.director.settleReply(b, '等待。');
  assert.ok(!('coopAffinity' in plain));
  const idle = await m.director.settleIdle(coop, '菲碧把灯交给我。');
  assert.deepEqual(idle, {coopAffinity:[row]});
  assert.doesNotMatch(m.calls.at(-1), /开局骨架|当前局势|只用于胶囊/);
  assert.deepEqual(await m.director.settleIdle({characters:{}}, '无名路人经过'), {coopAffinity:[]});
  assert.equal(m.calls.length, 3);
});

test('已确认的关系路线按本楼回应与局部结果补档，无关闲聊仍可不完成', async () => {
  const m = model();
  const b = prepareBoard(fixture());
  const current = b.nodes[b.currentNodeId];
  current.type = 'coop';
  const roster = { characters: { phoebe: character } };
  m.reply = () => ({ recap: '交谈', flags: [], coopAffinity: [],
    coopEvent: { progressed: false, completed: false } });
  for (const [targetRank, confirmedRelationship, name] of [[3,'friend','挚友/伙伴'],[6,'lover','恋人'],[9,'friend','挚友/伙伴']]) {
    current.coop = { ...slot, targetRank, status:'active', requiresRelationship:true,
      confirmedRelationship, turnsPlayed:3, totalTurns:3 };
    const options = { archiveConfirmed:true, playerInput:'我愿意与你一同守夜。' };
    const settled = await m.director.settleReply(b, '今天的天气如何？', undefined, roster, options);
    assert.equal(settled.coopEvent.completed, false);
    const prompt = m.calls.at(-1);
    assert.ok(prompt.includes('玩家已通过面板正式确认关系为' + name));
    assert.match(prompt, /局部互动结果.*completed=true/);
    assert.match(prompt, /无关闲聊.*completed=false/);
    assert.match(prompt, /我愿意与你一同守夜/);
    assert.doesNotMatch(prompt, /我愿意接过这盏灯|只有最后一轮实际收束/);
  }
  current.coop.confirmedRelationship = '';
  await m.director.settleReply(b, '等候答复。', undefined, roster, { archiveConfirmed:true, playerInput:'' });
  assert.doesNotMatch(m.calls.at(-1), /玩家已通过面板正式确认关系|我愿意接过这盏灯/);
  await m.director.settleIdle(roster, '答应了。', undefined, { playerInput:'我会和你守夜。' });
  assert.match(m.calls.at(-1), /我会和你守夜/);
  assert.doesNotMatch(m.calls.at(-1), /我愿意接过这盏灯/);
});
