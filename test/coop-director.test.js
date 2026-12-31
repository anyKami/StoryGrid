import test from 'node:test';
import assert from 'node:assert/strict';
import { createPromptStats } from '../src/prompt-stats.js';
import { createDirector, isFastRoute } from '../src/director.js';
import { outgoing, prepareBoard } from '../src/board.js';
import { transition } from '../src/transitions.js';
import { DEFAULTS } from '../src/types.js';
import { afterOpening, detail, fixture, verdict } from './fixture.js';
import { chapterAnswer } from './writing-fixture.js';

const capsule = { title: '两人的旧约', form: '手艺修缮', coreIssue: '究竟修补还是替换', growthGoal: '商量责任边界',
  promptDirection: '先让对方开口', boonIdea: '修好的航灯', requiresRelationship: false, beatPlan: ['发现损伤', '等玩家决定', '共同修复'] };
const character = { id: 'phoebe', name: '菲碧', aliases: ['小菲'], notes: '会修航灯', rankPlan: 4, pendingTargetRank: 3,
  summaries: [{ rank: 1, floor: 9, form: '分工', coreIssue: '分配精力' }], failures: [], relationship: '' };
const slot = { characterId: character.id, characterName: character.name, targetRank: 3, capsuleId: 'cap1', totalTurns: 3,
  capsule: { ...capsule, requiresRelationship: true } };
const enabled = (key, content) => ({comment:'[' + key + ']', disable: false, content});
function model(entries = [], stats) {
  const ctx = { chat: [{ mes: '现在的位置是东侧木栅栏。' }, { is_user: true, mes: '我愿意接过这盏灯。' }],
    name1: '旅行者', loadWorldInfo: async () => ({ entries }) };
  const mock = { ctx, calls: [], reply: () => ({}) };
  mock.director = createDirector(() => ctx, () => DEFAULTS, async (_ctx, _settings, prompt, _fetch, signal) => {
    mock.calls.push(prompt); return mock.reply(prompt, signal);
  }, stats);
  return mock;
}

test('发前一次选择和企划，楼后只核对实际首轮，无首轮且关闭好感时不请求', async () => {
  const m = model([enabled('sg_coop_forms', '交还一件信物'), enabled('sg_coop_rank_4',
    '## Rank 2\n旧阶细节\n## Rank 3\n向{{user}}托付旧物\n## Rank 4\n未来细节')]);
  const coop = {characters:{phoebe:{...character, locked:true, affinity:90, rank:2}},pendingQueue:['phoebe']};
  const options = {candidates:[character], genre:'adventure', turns:3, adultMode:'off'};
  m.reply = () => ({coopPlan:{...capsule,characterId:'phoebe'}});
  const plan = await m.director.planCoop(options, '我愿意接过这盏灯。');
  assert.equal(plan.characterId,'phoebe');
  assert.equal(m.calls.length,1);
  for (const term of ['羁绊事件时机与企划','交还一件信物','向旅行者托付旧物','东侧木栅栏','我愿意接过这盏灯。','小菲','会修航灯','不代写正文'])
    assert.ok(m.calls[0].includes(term),term);
  assert.doesNotMatch(m.calls[0],/旧阶细节|未来细节|beatPlan,opening/);
  m.reply = () => ({coopOpened:true, triggerId:'unknown', flags:[], recap:'两人重逢。'});
  const idle = await m.director.settleIdle(coop,'菲碧带来了航灯。',undefined,{skipAffinity:true,opening:slot});
  assert.deepEqual(idle,{coopOpened:true,coopAffinity:[]});
  assert.match(m.calls.at(-1),/不结算好感/);
  const turn = await m.director.settleReply(prepareBoard(fixture()),'一起修灯。',undefined,coop,{opening:slot});
  assert.equal(turn.coopOpened,true);
  assert.equal(turn.triggerId,undefined);
  for(const prompt of m.calls.slice(1)) {
    assert.match(prompt,/coopOpened/);
    assert.match(prompt,/发现损伤/);
    assert.doesNotMatch(prompt,/触发时机|triggerId|共同修复|交还一件信物/);
  }
  await m.director.settleIdle(coop,'她离开了。',undefined,{skipAffinity:true});
  assert.equal(m.calls.length,3);
});

test('非地图模式不接受遗留的开局邀约参数', async () => {
  for (const coopTrigger of ['manual','auto','always']) {
    const director = createDirector(() => ({chat:[]}), () => ({...DEFAULTS,coopTrigger}),
      async (_ctx, _s, prompt) => chapterAnswer(prompt));
    const board = await director.start({seed:4, layers:4, endings:2, coopSlots:[slot]});
    assert.ok(Object.values(board.nodes).every(n => !n.coop));
  }
});

test('智能翻牌后遇到羁绊下格，留到本楼结算再根据现场编写伏笔', async () => {
  const m = model();
  m.reply = chapterAnswer;
  const chapter = await m.director.start({ seed: 4, layers: 4, endings: 2, coopSlots: [slot] });
  const b = prepareBoard(fixture());
  Object.assign(b.nodes.gate, { type: 'coop', coop: Object.values(chapter.nodes).find(n => n.coop).coop });
  const selected = outgoing(b).find(e => e.to === 'ferry');
  const local = m.director.localTurn(b, selected.actionPrompt, selected);
  assert.equal(local.deferExits, true);
  const next = transition(b, local.decision, local);
  assert.equal(next.nodes.ferry.revealed, true);
  assert.equal(next.nodes.gate.coop.status, 'pending');
  m.reply = () => ({ flags: [], recap: '登上小船。', details: ['gate', 'inn'].map(detail),
    choices: outgoing(next).map(({ id, actionTitle, actionPrompt }) => ({ id, actionTitle, actionPrompt })) });
  await m.director.settleReply(next, '登上小船。');
  assert.equal(m.calls.length, 2);
  assert.match(m.calls[1], /羁绊下格结合胶囊内核/);
  assert.ok(m.calls[1].includes(capsule.coreIssue));
});

test('成人向世界书偏好只在开启时参与企划与未演改写', async () => {
  const m = model([enabled('sg_adult_style', '风格覆写'), enabled('sg_adult_forms', '私下的笑话')]);
  m.reply = () => capsule;
  await m.director.prepareCoopCapsule(character);
  assert.doesNotMatch(m.calls[0], /风格覆写|私下的笑话|成人向/);
  const options = { adultMode: 'natural', genre: 'custom', genreRule: '故事发生在浮空港' };
  await m.director.prepareCoopCapsule(character, options);
  m.reply = () => ({ beatPlan: ['再见', '互道珍重'] });
  await m.director.prepareCoopCapsule(character, { ...options, currentCapsule: capsule, played: 1 });
  for (const prompt of m.calls.slice(1)) {
    assert.match(prompt, /故事发生在浮空港/);
    assert.match(prompt, /风格覆写/);
    assert.match(prompt, /私下的笑话/);
    assert.doesNotMatch(prompt, /成年|自愿参与/);
  }
});

test('胶囊只读该角色、本阶蓝图和同章避重，关系阶由本地决定', async () => {
  const m = model([enabled('sg_coop_forms', '自定义献礼'), enabled('sg_coop_rank_4', '## Rank 2\n相邻阶私文\n## Rank 3\n{{user}} 借灯'),
    enabled('sg_return_prethink_coop', '公开企划一句话'), enabled('sg_field_start_premise', '开局专用文风')]);
  m.reply = () => capsule;
  const result = await m.director.prepareCoopCapsule(character, { previous: [{ form: '一同做饭', coreIssue: '挑食' }] });
  assert.equal(result.requiresRelationship, true);
  const prompt = m.calls[0];
  for (const text of ['自定义献礼','旅行者 借灯','会修航灯','一同做饭','挑食','公开企划一句话']) assert.ok(prompt.includes(text), text);
  for (const text of ['相邻阶私文','开局专用文风']) assert.ok(!prompt.includes(text), text);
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
  const stats = createPromptStats(), m = model([], stats);
  m.reply = chapterAnswer;
  let board, target;
  for (let seed = 0; seed < 12; seed++) {
    board = afterOpening(await m.director.start({seed, layers:10, endings:2, coopSlots:[slot]}));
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
  assert.match(stats.read()[0].label, /跳格.*羁绊/);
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
  const m = model([enabled('sg_coop_boon', '一份默契')]);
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
    assert.match(prompt, /一份默契/);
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

test('主线与章间共用好感标尺、短设定、门槛和上一楼脉络，缺字段时只补判好感', async () => {
  const stats = createPromptStats(), m = model([], stats), board = prepareBoard(fixture());
  const coop = { characters: { phoebe: { ...character, notes:'冷傲' + '灯'.repeat(78) + '截断内容', rank:1, affinity:31, locked:false } } };
  const row = { id:'phoebe', delta:2, reason:'愿意托付航灯' };
  m.reply = () => m.calls.length === 1 ? { flags:[], recap:'接过航灯' } : { coopAffinity:[row] };
  const result = await m.director.settleReply(board, '她说谢谢。', undefined, coop);
  assert.equal(result.recap, '接过航灯');
  assert.deepEqual(result.coopAffinity, [row]);
  assert.equal(m.calls.length, 2);
  assert.deepEqual(stats.read().map(r => r.label), ['结算 · 好感补判','楼后结算']);
  assert.match(m.calls[0], /必填结构.*coopAffinity/);
  assert.doesNotMatch(m.calls[1], /当前局势/);
  await m.director.settleIdle(coop, '她说谢谢。');
  for (const prompt of m.calls) {
    for (const term of ['0～100','友善交流、日常关心 +1；','实际帮助、默契配合、理解对方 +1～2；','并肩解决重大困难、真诚交心 +2～3',
      '救命之恩、重大牺牲、情感突破 +5～8','冷傲','戒备','"affinity":31','"nextThreshold":60','东侧木栅栏','不重复计分'])
      assert.ok(prompt.includes(term),term);
    assert.doesNotMatch(prompt,/截断内容/);
  }
});

test('好感补判只重试一次，明确空数组有效，陌生 ID 不得冒充已判结果', async () => {
  const m = model(), coop = { characters: { phoebe:character } };
  m.reply = () => ({ flags:[], recap:'碰面', coopAffinity:[{id:'wrong',delta:1,reason:'错人'}] });
  await assert.rejects(m.director.settleReply(prepareBoard(fixture()), '碰面', undefined, coop),/coopAffinity/);
  assert.equal(m.calls.length,2);
  m.reply = () => ({coopAffinity:[]});
  assert.deepEqual(await m.director.settleIdle(coop,'独行'), {coopAffinity:[]});
  assert.equal(m.calls.length,3);
});

test('前楼仅使用匹配正文的摘要，本楼图片标记不参与主线和章间打分', async () => {
  const m = model(), coop = {characters:{phoebe:character}};
  const previous = m.ctx.chat[0];
  previous.extra = {storyGridMap:{ops:[
    {kind:'settle',text:previous.mes,result:{recap:'曾帮忙提灯'}},
    {kind:'settle',text:'另一版',result:{recap:'过期摘要'}},
  ]}};
  m.ctx.chat.push({mes:'道谢。\n[igs-img:1]'});
  m.reply = () => ({flags:[],recap:'道谢',coopAffinity:[]});
  await m.director.settleReply(prepareBoard(fixture()),m.ctx.chat.at(-1).mes,undefined,coop);
  await m.director.settleIdle(coop,m.ctx.chat.at(-1).mes);
  for (const prompt of m.calls) {
    assert.match(prompt,/曾帮忙提灯/);
    assert.doesNotMatch(prompt,/过期摘要|东侧木栅栏|igs-img/);
  }
});

test('纯归档保留关系和玩家输入，不给未锁定同伴评分，也不补判或采纳多余好感', async () => {
  const m = model(), board = prepareBoard(fixture());
  Object.assign(board.nodes[board.currentNodeId], { type: 'coop', coop: {
    ...slot, status: 'active', requiresRelationship: true, confirmedRelationship: 'lover', turnsPlayed: 3,
  } });
  const coop = { characters: {
    phoebe: { ...character, locked: true },
    kate: { id: 'kate', name: '凯特', locked: false, notes: '仅给好感裁判看的备注' },
  } };
  const options = { archiveConfirmed: true, skipAffinity: true, playerInput: '我愿意为你守灯。' };
  for (const extra of [{}, { coopAffinity: '无效的多余字段' }]) {
    m.reply = () => ({ flags: [], recap: '守灯', coopEvent: { progressed: true, completed: false }, ...extra });
    const result = await m.director.settleReply(board, '我们约定守灯。', undefined, coop, options);
    assert.ok(result.coopEvent.progressed);
    assert.ok(!Object.hasOwn(result, 'coopAffinity'));
    const prompt = m.calls.at(-1);
    assert.match(prompt, /已通过面板正式确认关系为恋人/);
    assert.match(prompt, /我愿意为你守灯/);
    assert.doesNotMatch(prompt, /coopAffinity|凯特|仅给好感裁判看的备注|好感为 0～100/);
  }
  assert.equal(m.calls.length, 2);
});

test('羁绊主判缺少事件、摘要或事件结构错误时均不发起好感补判', async () => {
  const b = prepareBoard(fixture());
  Object.assign(b.nodes.dock, {type:'coop', coop:{...slot, status:'active', turnsPlayed:0}});
  const coop = {characters:{phoebe:character}};
  for (const row of [
    {flags:[],recap:'到达'},
    {flags:[],coopEvent:{progressed:false,completed:false}},
    {flags:[],recap:'观察',coopEvent:{progressed:'no',completed:false}},
  ]) {
    const m = model();
    m.reply = () => m.calls.length === 1 ? row : {coopAffinity:[]};
    await assert.rejects(m.director.settleReply(b,'遇见菲碧',undefined,coop),/羁绊|recap|演出|布尔/);
    assert.equal(m.calls.length,1);
  }
});

test('全员锁定时漏字段保留缺失状态，明确空数组仍正常记录，均不发补判', async () => {
  const m=model(), b=prepareBoard(fixture()), coop={characters:{phoebe:{...character,locked:true}}};
  for (const data of [{},{coopAffinity:[]}]) {
    m.reply=()=>({flags:[],recap:'值夜',...data});
    assert.deepEqual((await m.director.settleReply(b,'值夜',undefined,coop)).coopAffinity,data.coopAffinity);
    assert.deepEqual((await m.director.settleIdle(coop,'值夜')).coopAffinity,data.coopAffinity);
  }
  assert.equal(m.calls.length,4);
});

test('编写企划时独立套用通则、自主性和历史偏好，事件形式可以自创', async () => {
  const m = model([enabled('sg_coop_general','通则样本'), enabled('sg_coop_agency','人物样本'),
    enabled('sg_coop_history','承接样本')]);
  m.reply = () => ({ ...capsule, form: '交换梦境' });
  assert.equal((await m.director.prepareCoopCapsule(character)).form, '交换梦境');
  for (const term of ['通则样本','人物样本','承接样本']) assert.equal(m.calls[0].split(term).length, 2);
});

test('新企划承接已选方向和最近前情，只使用目标卡，遵守来源开关', async () => {
  const m = model();
  m.ctx.name2 = character.name;
  m.ctx.getCharacterCardFields = () => ({ description: '守夜人后裔', personality: '不喜欠情', scenario: '隐藏背景' });
  m.ctx.getWorldInfoPrompt = assert.fail;
  m.reply = () => capsule;
  for (const scene of ['久别重逢', '刚刚决裂']) {
    m.ctx.chat = [{mes: scene}, {is_system: true, mes:'私有消息'}];
    await m.director.prepareCoopCapsule(character, { chapterIntent: '在钟声前离港' });
    for (const word of [scene, '守夜人后裔', '不喜欠情', '在钟声前离港']) assert.ok(m.calls.at(-1).includes(word),word);
    assert.doesNotMatch(m.calls.at(-1), /隐藏背景|私有消息/);
  }
  m.ctx.groupId = '群聊';
  await m.director.prepareCoopCapsule(character);
  assert.doesNotMatch(m.calls.at(-1), /守夜人后裔/);
  delete m.ctx.groupId;
  const quiet = createDirector(() => m.ctx, () => ({ ...DEFAULTS, character:false, recent:0 }),
    async (_,__,prompt) => { assert.doesNotMatch(prompt, /刚刚决裂|守夜人后裔/); return capsule; });
  await quiet.prepareCoopCapsule(character);
});

test('企划和未演重写共用节奏，既有计划和玩家决定权不受自定义规则影响', async () => {
  const m = model([enabled('sg_coop_pacing','顺着琴声'),enabled('sg_coop_boon','可用的暗号')]);
  m.reply = () => capsule;
  const first = await m.director.prepareCoopCapsule(character);
  assert.match(m.calls[0], /可用的暗号/);
  m.reply = () => ({ beatPlan:['放下琴弓','听完余音'] });
  const revised = await m.director.prepareCoopCapsule(character,{currentCapsule:first,played:1});
  assert.deepEqual(revised.beatPlan, [first.beatPlan[0],'放下琴弓','听完余音']);
  for (const prompt of m.calls) {
    assert.match(prompt, /顺着琴声/);
    assert.match(prompt, /留出回应/);
    assert.doesNotMatch(prompt, /困境提问|保留提问、回应|反常切入/);
  }
});

test('首判和补判共用同一好感口径，新结算可切换，跳过评分不带口径', async () => {
  const entry = enabled('sg_coop_affinity','慢热甲');
  const m = model([entry]), board = prepareBoard(fixture()), coop = {characters:{phoebe:character}};
  const row = {id:'phoebe',delta:2,reason:'听懂暗号'};
  m.reply = () => {
    entry.content = '快速乙';
    return {recap:'会意', flags:[], coopAffinity:[{ ...row, delta:m.calls.length === 1 ? 9 : 2 }]};
  };
  const settled = await m.director.settleReply(board, '点头。', undefined, coop);
  assert.deepEqual(settled.coopAffinity,[row]);
  assert.equal(m.calls.length,2);
  for (const prompt of m.calls) {
    assert.match(prompt,/慢热甲/);
    assert.doesNotMatch(prompt,/快速乙|日常关心/);
  }
  await m.director.settleIdle(coop,'点头。');
  assert.match(m.calls.at(-1), /快速乙/);
  await m.director.settleReply(board,'点头。',undefined,coop,{skipAffinity:true});
  assert.doesNotMatch(m.calls.at(-1),/快速乙|慢热甲/);
});

test('关闭成人向后仍为独立事件提供自定义题材，演出期间原副本标记只读',async()=>{
  const m=model();
  m.reply=()=>capsule;
  await m.director.prepareCoopCapsule(character,{genre:'custom',genreRule:'只写航海',adultMode:'off'});
  assert.match(m.calls.at(-1),/只写航海/);
  const b=prepareBoard(fixture());
  b.standaloneCoop=true;
  b.nodes[b.currentNodeId].coop={...slot,status:'active',turnsPlayed:0};
  b.edges=[];
  b.endingNodeIds=[];
  b.flags=[{id:'clue',kind:'clue',text:'失踪的灯'}];
  m.reply=()=>({recap:'灯下谈话',flags:[{id:'loss',kind:'cost',text:'扣费'}],resolvedFlagIds:['clue'],
    coopEvent:{progressed:true,completed:false}});
  const facts=await m.director.settleReply(b,'借灯照明。');
  assert.match(m.calls.at(-1),/原副本标记只读/);
  assert.match(m.calls.at(-1),/失踪的灯/);
  assert.doesNotMatch(m.calls.at(-1),/用 resolvedFlagIds 返回/);
  assert.deepEqual(facts.flags,[]);
  assert.ok(!Object.hasOwn(facts,'resolvedFlagIds'));
});

test('手动和地图企划都只产出计划，忽略模型额外代写的正文', async () => {
  const m = model();
  m.reply = () => ({...capsule,opening:'不能把这段追加到聊天里。'});
  const plan = await m.director.prepareCoopCapsule(character);
  assert.equal(m.calls.length,1);
  assert.equal(plan.opening,undefined);
  assert.equal(plan.requiresRelationship,true);
  assert.doesNotMatch(m.calls[0],/beatPlan,opening/);
  assert.match(m.calls[0],/只给企划，不代写正文/);
});
