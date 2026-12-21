import assert from 'node:assert/strict';
import test from 'node:test';
import { generateChapterSkeleton } from '../src/mapgen.js';
import { append, metadata, replay, resettlementReply, unsettledTurn, tailAllowsSettlement } from '../src/state.js';
import { advance, detail, fixture, verdict } from './fixture.js';
import { planRecovery } from '../src/history-recovery.js';

const character = { type: 'add', id: 'phoebe', name: '菲碧', rankPlan: 4, initialAffinity: 28,
  createdAt: '2026-12-11', notes: '辨认遗物' };
const rename = { type: 'edit', id: 'phoebe', name: 'Phoebe', aliases: [' PHOEBE ', 'Ｐｈｏｅｂｅ', 'P', 'ｐ'] };
const capsule = { id: 'clue', characterId: 'phoebe', targetRank: 1, title: '辨认遗物',
  form: '调查', coreIssue: '谁来保管遗物', growthGoal: '互相信任', promptDirection: '从护腕开始',
  requiresRelationship: false, boonIdea: '营地通行证', beatPlan: ['辨认护腕', '交接线索'] };
const capsuleOp = base => ({ kind: 'coopCache', id: 'cache', base,
  action: { type: 'cache', id: 'phoebe', capsule } });
const turn = (id, base, decision = verdict('stay')) => ({ kind: 'turn', id, base, decision });
const settle = (id, base, text, result = {}) => ({ kind: 'settle', id, base, text,
  result: { flags: [], recap: text, ...result } });
const change = (delta, reason) => [{ id: 'phoebe', delta, reason }];

test('撤销后开局中断留下的有效胶囊在恢复和再次撤销后均保留', () => {
  const reply = {mes:'到港'};
  append(reply, { kind:'start', id:'s', board:fixture() });
  append(reply, { kind:'coop', id:'add', base:'s', action:{...character,initialAffinity:30} });
  append(reply, turn('t', 'add', advance()));
  append(reply, {kind:'undo', id:'u', base:'t'});
  append(reply, capsuleOp('u'));
  for (const op of [{kind:'redo', id:'r', base:'u'}, {kind:'undo', id:'u2', base:'r'}]) {
    append(reply, op);
    const current = replay([reply]);
    assert.equal(current.revision, op.id);
    assert.equal(current.coop.capsules.phoebe.id, capsule.id);
  }
});

test('持久化建档和改名不抢占位移版本，撤销再恢复仍可补结算一次', () => {
  const reply = {mes:'钟楼重逢'};
  const chat = [reply];
  append(reply, {kind:'start', id:'s', board:fixture()});
  append(reply, turn('t', 's', advance()));
  for (const action of [character, rename])
    append(reply, {kind:'coop', id:action.type, base:'t', rosterAt:0, action});
  append(reply, {kind:'undo', id:'undo', base:'t'});
  assert.equal(unsettledTurn(chat, replay(chat)), null);
  append(reply, {kind:'redo', id:'redo', base:'undo'});
  const restored = replay(chat);
  assert.equal(restored.revision, 'redo');
  assert.equal(restored.coop.characters.phoebe.name, 'Phoebe');
  assert.equal(unsettledTurn(chat, restored)?.id, 't');
  append(reply, settle('post','t',reply.mes,{coopAffinity:change(1,'重逢')}));
  assert.equal(replay(chat).coop.characters.phoebe.affinity, 29);
  assert.equal(unsettledTurn(chat, replay(chat)), null);
});

test('同楼连续撤销两次须完整恢复后才能补结算，已结算不重复', () => {
  const reply = {mes:'到达闸门'};
  const chat = [reply];
  append(reply, {kind:'start', id:'s', board:fixture()});
  append(reply, turn('first', 's', advance()));
  append(reply, turn('second', 'first', verdict('align', {target:'gate', recap:'到达闸门', details:[detail('beacon')]})));
  for (const [kind, id, base] of [['undo','u1','second'],['undo','u2','u1'],['redo','r1','u2']]) {
    append(reply, {kind,id,base});
    assert.equal(unsettledTurn(chat, replay(chat)), null);
  }
  append(reply, {kind:'redo', id:'r2', base:'r1'});
  assert.equal(unsettledTurn(chat, replay(chat)).id, 'second');
  append(reply, settle('post','second',reply.mes));
  assert.equal(replay(chat).revision, 'post');
  assert.equal(unsettledTurn(chat, replay(chat)), null);
});

test('同一正文连续调整羁绊演出只绑定一次，不弹出重复选项', () => {
  const msg = {mes:'编辑后的对话'};
  append(msg, {kind:'coop', id:'add', base:null, action:{...character,initialAffinity:30}});
  append(msg, {kind:'start', id:'s', base:'add', board:invitedBoard()});
  append(msg, turn('t','s',advance()));
  for (const [id,base] of [['c1','t'],['c2','c1']])
    append(msg, {kind:'coop', id, base, text:'旧正文', control:{nodeId:'watch',action:'regenerate',beatPlan:[id,'交接']}});
  append(msg, {kind:'start',id:'s2',base:'c2',board:fixture()});
  const plan = planRecovery([msg], undefined, () => assert.fail('同正文的连续操作无需二选一'));
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.snapshot.revision, 's2');
});

function invitedBoard() {
  const board = fixture();
  const slots = [{ characterId: 'phoebe', characterName: '菲碧', targetRank: 1,
    capsuleId: 'clue', totalTurns: 2, capsule: { ...capsule } }];
  for (const k of ['id', 'targetRank', 'characterId']) delete slots[0].capsule[k];
  const generated = generateChapterSkeleton({ layers: 5, width: 5, seed: 6, coopSlots: slots });
  const event = Object.values(generated.nodes).find(n => n.coop).coop;
  Object.assign(board.nodes.watch, { type: 'coop', coop: event });
  return board;
}

function record(chat, journal, id, action) {
  const index = chat.length - 1;
  const rosterAfter = (chat[index].swipe_info ?? []).flatMap(info => info?.extra?.storyGridMap?.ops?.at(-1)?.id ?? []);
  const op = { kind: 'coop', id, action, rosterAt: index, rosterAfter,
    base: replay(chat, undefined, journal).revision, rosterPrevious: replay(chat, index - 1, journal).revision };
  append(chat[index], op);
  journal.storyGridCoopOps.push(structuredClone(op));
}

test('聊天花名册按原操作顺序去重并在新 Swipe、删楼和重载后保留', () => {
  const chat = [{ mes: '开场' }, { is_user: true, mes: '调查' }, { mes: '护腕', swipe_id: 0 }];
  const journal = { storyGridCoopOps: [] }, reply = chat[2];
  append(chat[0], { kind: 'start', id: 'start', base: null, board: fixture() });
  append(reply, turn('turn', 'start'));
  record(chat, journal, 'add', character);
  append(reply, settle('match', 'turn', reply.mes, { coopAffinity: change(1, '递过护腕') }));
  record(chat, journal, 'edit', rename);
  const current = () => replay(chat, undefined, journal);
  assert.equal(replay(chat, 1, journal).coop.characters.phoebe, undefined);
  assert.equal(current().coop.characters.phoebe.affinity, 29);
  assert.deepEqual(current().coop.characters.phoebe.aliases, ['P']);
  assert.equal(replay(chat).coop.characters.phoebe.name, 'Phoebe');

  reply.swipe_id = 1;
  reply.mes = '新生成正文';
  assert.equal(current().coop.characters.phoebe.name, 'Phoebe');
  assert.equal(current().coop.characters.phoebe.affinity, 28);
  append(reply, turn('fresh', 'start'));
  append(reply, settle('new', 'fresh', reply.mes, { coopAffinity: change(-3, '独自离开') }));
  assert.equal(current().coop.characters.phoebe.affinity, 25);
  assert.equal(current().coop.characters.phoebe.affinityLog.length, 1);
  assert.deepEqual(replay(JSON.parse(JSON.stringify(chat)), undefined, structuredClone(journal)), current());
  chat.pop();
  assert.equal(current().revision, 'start');
  assert.deepEqual([current().coop.characters.phoebe.name, current().coop.characters.phoebe.affinity], ['Phoebe', 28]);

  chat[0].storyGridCoopOps = journal.storyGridCoopOps;
  assert.deepEqual(replay(chat), current(), '没有聊天元数据的宿主可由首条消息恢复');
});

test('角色改名同步活跃棋盘上的邀请、演出与撤销后的节点', () => {
  const chat = [{ mes: '选择同行角色' }], journal = { storyGridCoopOps: [] };
  record(chat, journal, 'add', { ...character, initialAffinity: 30 });
  append(chat[0], { kind: 'start', id: 'board', base: null, board: invitedBoard() });
  chat.push({ mes: '在哨所碰面' });
  append(chat[1], turn('arrive', 'board', advance()));
  record(chat, journal, 'rename', rename);
  const snapshot = () => replay(chat, undefined, journal);
  assert.equal(snapshot().board.nodes.watch.coop.status, 'active');
  assert.equal(snapshot().board.nodes.watch.coop.characterName, 'Phoebe');
  append(chat[1], { kind: 'undo', id: 'undo', base: 'arrive' });
  assert.equal(snapshot().board.currentNodeId, 'dock');
  assert.equal(snapshot().board.nodes.watch.coop.characterName, 'Phoebe');
  assert.equal(snapshot().board.nodes.watch.coop.status, 'pending');
  assert.equal(metadata(chat[0]).ops[1].board.nodes.watch.coop.characterName, '菲碧');
});

test('末楼旧式和聊天级维护、缓存允许按修改后的正文重算，后续开章仍会拦截', () => {
  const chat = [{}, { mes: '未改正文' }], journal = { storyGridCoopOps: [] }, reply = chat[1];
  append(chat[0], { kind: 'start', id: 'board', board: fixture() });
  append(reply, turn('turn', 'board'));
  append(reply, settle('old', 'turn', reply.mes));
  append(reply, { kind: 'coop', id: 'legacyAdd', base: 'old', action: { ...character, initialAffinity: 30 } });
  append(reply, capsuleOp('legacyAdd'));
  record(chat, journal, 'rename', rename);
  assert.equal(replay(chat, undefined, journal).coop.capsules.phoebe.id, 'clue');
  assert.equal(tailAllowsSettlement(reply, 'turn'), true);
  reply.mes = '已改为离场';
  const stale = replay(chat, undefined, journal);
  assert.equal(stale.revision, 'turn');
  assert.equal(stale.coop.characters.phoebe.name, 'Phoebe');
  assert.equal(resettlementReply(chat, stale), reply);
  append(reply, settle('revised', 'turn', reply.mes));
  assert.equal(replay(chat, undefined, journal).staleSettlement, null);
  append(reply, { kind: 'start', id: 'another', base: 'revised', board: fixture() });
  assert.equal(tailAllowsSettlement(reply, 'turn'), false);
});

test('旧档 turn 后先建档再补写 settle，保留原修订依赖且改字可再次修复', () => {
  const chat = [{}, { mes: '整理行李' }], reply = chat[1];
  append(chat[0], { kind: 'start', id: 'start', board: fixture() });
  append(reply, turn('turn', 'start'));
  append(reply, { kind: 'coop', id: 'add', base: 'turn', action: character });
  assert.equal(replay(chat).revision, 'add');
  append(reply, settle('set', 'turn', reply.mes, { coopAffinity: change(1, '帮忙') }));
  assert.equal(replay(chat).revision, 'set');
  reply.mes = '改去问路';
  assert.equal(resettlementReply(chat, replay(chat)), reply);
  assert.equal(replay(chat).coop.characters.phoebe.affinity, 28);
});

for (const bind of [false, true]) test('隐藏历史回复保留两次章间判分、新章和后续走格 · ' + (bind ? '绑定正文' : '旧存档'), () => {
  const chat = [{}, { mes: '分享名录', swipe_id: 0 }, { mes: '一起探路' }, { mes: '新章' }, { mes: '去钟楼' }];
  append(chat[0], { kind: 'coop', id: 'add', base: null, action: { ...character, initialAffinity: 11 } });
  append(chat[1], { kind: 'coopIdle', id: 'old', base: 'add', text: '另一版', affinity: change(-1, '旧版') }, bind);
  append(chat[1], { kind: 'coopIdle', id: 'first', base: 'add', text: chat[1].mes, affinity: change(2, '分享') }, bind);
  append(chat[2], { kind: 'coopIdle', id: 'second', base: 'first', text: chat[2].mes, affinity: change(1, '同行') }, bind);
  append(chat[3], { kind: 'start', id: 'chapter', base: 'second', board: fixture() });
  append(chat[4], turn('move', 'chapter', advance()));
  const before = replay(chat);
  assert.equal(before.coop.characters.phoebe.affinity, 14);
  assert.equal(before.board.currentNodeId, 'watch');
  for (const i of [1, 2, 3, 4]) {
    chat[i].is_system = true;
    assert.deepEqual(replay(structuredClone(chat)), before);
  }
  chat[1].swipe_id = 1;
  assert.equal(replay(chat).coop.characters.phoebe.affinity, 11);
  chat[1].swipe_id = 0;
  assert.deepEqual(replay(chat), before);
});

test('旧闲聊改字只撤回本楼好感；末楼可重算，后续旧开局与花名册可继续回放', () => {
  const chat = [{}, { mes: '交给同伴' }], reply = chat[1];
  append(chat[0], { kind: 'coop', id: 'add', base: null, action: character });
  append(reply, { kind: 'coopIdle', id: 'idle', base: 'add', text: reply.mes, affinity: change(2, '合作') });
  reply.mes = '自己留着';
  const stale = replay(chat);
  assert.deepEqual(stale.idleStale, { index: 1, base: 'add' });
  assert.equal(stale.staleSettlement, null);
  assert.equal(stale.coop.characters.phoebe.affinity, 28);
  const repaired = structuredClone(chat);
  append(repaired[1], { kind: 'coopIdle', id: 'repair', base: 'add', text: reply.mes, affinity: change(-2, '保留线索') });
  assert.equal(replay(repaired).idleStale, null);
  assert.equal(replay(repaired).coop.characters.phoebe.affinity, 26);

  chat.push({ mes: '开启旧章' }, { mes: '遇到同伴' });
  append(chat[2], capsuleOp('idle'));
  append(chat[2], { kind: 'start', id: 'chapter', base: 'idle', board: invitedBoard() });
  append(chat[3], turn('arrive', 'chapter', advance()));
  append(chat[3], { kind: 'coop', id: 'failed', base: 'arrive', text: chat[3].mes,
    control: { nodeId: 'watch', action: 'fail', reason: '大雾阻路' } });
  append(chat[3], { kind: 'coop', id: 'edit', base: 'failed', action: rename });
  assert.equal(replay(chat).idleStale, null);
  assert.equal(replay(chat).staleSettlement, null);
  assert.equal(replay(chat).revision, 'edit');
  assert.equal(replay(chat).board.currentNodeId, 'watch');
  assert.equal(replay(chat).board.nodes.watch.type, 'story');
  assert.equal(replay(chat).coop.characters.phoebe.name, 'Phoebe');
  assert.equal(replay(chat).coop.characters.phoebe.failures.length, 0);
  reply.mes = '交给同伴';
  assert.equal(replay(chat).board.nodes.watch.coop.status, 'failed');
  assert.equal(replay(chat).coop.characters.phoebe.failures.length, 1);
});

test('切换到未获相应阶级的 Swipe 时保留档案，并仅在原阶级存在时重放摘要修正', () => {
  const chat = [{ mes: '开局' }, { mes: '相遇', swipe_id: 0 }], journal = { storyGridCoopOps: [] };
  record(chat, journal, 'add', { ...character, initialAffinity: 30 });
  append(chat[0], { kind: 'start', id: 'start', base: null, board: invitedBoard() });
  const reply = chat[1];
  append(reply, turn('arrive', 'start', advance()));
  append(reply, settle('first', 'arrive', reply.mes, { coopEvent: { progressed: true, completed: false } }));
  append(reply, turn('respond', 'first'));
  append(reply, settle('done', 'respond', reply.mes, { coopEvent: {
    progressed: true, completed: true, boon: '遗物线索', summary: { choice: '托付', result: '确认来历',
      change: '更加信任', openHooks: [], resolvedHooks: [] } } }));
  record(chat, journal, 'correct', { type: 'correct', id: 'phoebe', rank: 1, summary: {
    summary: '青铜护腕', choice: '托付', result: '确认护腕来历', change: '信任', openThreads: [], resolvedThreads: [] } });
  assert.equal(replay(chat, undefined, journal).coop.characters.phoebe.summaries[0].summary, '青铜护腕');
  reply.swipe_id = 1;
  assert.deepEqual(replay(chat, undefined, journal).coop.characters.phoebe.summaries, []);
  reply.swipe_id = 0;
  assert.equal(replay(chat, undefined, journal).coop.characters.phoebe.summaries[0].summary, '青铜护腕');
});


test('切回已归档的旧 Swipe 时先还原原好感和归档，再依次改名与删除；新 Swipe 直接用最新名单', () => {
  const chat = [{ mes: '开局' }, { mes: '完成托付', swipe_id: 1 }];
  const journal = { storyGridCoopOps: [] }, reply = chat.pop();
  record(chat, journal, 'add', { ...character, initialAffinity: 30 });
  append(chat[0], { kind: 'start', id: 'board', base: null, board: invitedBoard() });
  chat.push(reply);
  append(reply, turn('step', 'board', advance()));
  append(reply, settle('first', 'step', reply.mes, { coopAffinity: change(1, '认出线索'),
    coopEvent: { progressed: true, completed: false } }));
  append(reply, turn('last', 'first'));
  append(reply, settle('archive', 'last', reply.mes, { coopEvent: { progressed: true, completed: true,
    boon: '通行证', summary: { choice: '委托', result: '已交接', change: '信赖', openHooks: [], resolvedHooks: [] } } }));
  assert.equal(replay(chat, undefined, journal).coop.characters.phoebe.rank, 1);
  reply.swipe_id = 0;
  reply.mes = '在营地等候';
  record(chat, journal, 'rename', rename);
  record(chat, journal, 'remove', { type: 'delete', id: 'phoebe' });
  reply.swipe_id = 1;
  reply.mes = '完成托付';
  const archived = replay(chat, undefined, journal);
  assert.deepEqual(archived.coop.characters, {});
  assert.equal(archived.board.nodes.watch.coop.status, 'completed');
  assert.equal(archived.board.nodes.watch.coop.characterName, 'Phoebe');
  assert.ok(archived.board.flags.some(f => f.id === archived.board.nodes.watch.coop.boonId));
  reply.swipe_id = 2;
  reply.mes = '另一场面';
  append(reply, turn('fresh', 'board', advance()));
  assert.deepEqual(replay(chat, undefined, journal).coop.characters, {});
  assert.equal(replay(chat, undefined, journal).board.nodes.watch.type, 'story');
});

test('旧消息的建档楼被替换时，新式编辑以持久化的静态字段重建档案', () => {
  const chat = [{ mes: '开场' }, { mes: '得到遗物', swipe_id: 0 }], journal = { storyGridCoopOps: [] };
  append(chat[1], { kind: 'coop', id: 'legacy', base: null, action: character });
  append(chat[1], { kind: 'coopIdle', id: 'idle', base: 'legacy', text: chat[1].mes, affinity: change(2, '合作') });
  record(chat, journal, 'edit', { ...character, ...rename });
  assert.equal(replay(chat, undefined, journal).coop.characters.phoebe.affinity, 30);
  chat[1] = { mes: '遗物仍未找到', swipe_id: 1 };
  const restored = replay(chat, undefined, journal).coop.characters.phoebe;
  assert.deepEqual([restored.name, restored.notes, restored.affinity, restored.locked], ['Phoebe', '辨认遗物', 28, false]);
  assert.deepEqual(restored.affinityLog, []);
});


test('按分支回放好感明细，零分不挤占变化日志，缺字段不冒充零分', () => {
  const chat = [{mes:'开场'}], journal={storyGridCoopOps:[]};
  append(chat[0],{kind:'start',id:'start',base:null,board:fixture()});
  record(chat,journal,'add',character);
  let base = 'start';
  for (const [i,rows] of [change(0,'招呼'),undefined,change(3,'援手'),change(2,'冻结期')].entries()) {
    const m={mes:'航灯'+i};
    chat.push(m);
    append(m,turn('t'+i,base));
    base='s'+i;
    append(m,settle(base,'t'+i,m.mes,{coopAffinity:rows}));
  }
  const s = replay(chat,undefined,journal);
  assert.deepEqual(s.affinityHistory.map(r=>r.status),['settled','omitted','settled','settled']);
  assert.deepEqual(s.affinityHistory.map(r=>r.entries[0].delta),[0,0,2,0]);
  assert.equal(s.affinityHistory.at(-1).entries[0].frozen,true);
  assert.equal(s.coop.characters.phoebe.affinityLog.length,2);
  chat.pop();
  assert.equal(replay(chat,undefined,journal).affinityHistory.length,3);
});
