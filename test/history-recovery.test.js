import test from 'node:test';
import assert from 'node:assert/strict';
import { append, metadata, replay, selectReplyBody, writeMetadata } from '../src/state.js';
import { bindRecovery, planRecovery } from '../src/history-recovery.js';
import { advance, fixture, verdict } from './fixture.js';

const idle = (id, base, delta = 1) => ({ kind:'coopIdle', id, base, text:'原文' + id,
  affinity:[{id:'p', delta, reason:'相互照应'}] });
function setup() {
  const start = {};
  append(start, {kind:'coop', id:'add', base:null, action:{type:'add', id:'p', name:'菲碧',
    rankPlan:4, initialAffinity:3, createdAt:'2026-12-11', notes:''}});
  return [start];
}

test('191 条消息中 81 处历史改词，一次恢复章间和章内好感、最新开局与位移', () => {
  const chat = setup();
  while (chat.length < 191) chat.push({mes:'未改写'});
  for (let i=0; i<81; i++) {
    const m = chat[6 + i*2];
    const base = i ? 'v'+(i-1) : 'add';
    m.mes = '原文v'+i;
    if (i === 1) append(m, {kind:'start', id:'s', base, board:fixture()});
    if (i === 0) append(m, idle('v0',base));
    else {
      append(m, {kind:'turn', id:'t'+i, base:i===1?'s':base, decision:verdict('stay')});
      append(m, {kind:'settle', id:'v'+i, base:'t'+i, text:m.mes, result:{flags:[],recap:'相互照应',
        coopAffinity:i<6?idle('x',base).affinity:[]}});
    }
  }
  append(chat[188], {kind:'start', id:'latest', base:'v80', board:fixture()});
  append(chat[190], {kind:'turn', id:'move', base:'latest', decision:advance()});
  const original = replay(chat);
  for (let i=0; i<81; i++) chat[6+i*2].mes = '已替换'+i;
  assert.ok(replay(chat).staleSettlement);
  const before = structuredClone(chat);
  const plan = planRecovery(chat);
  assert.equal(plan.changes.length,81);
  assert.deepEqual(chat,before);
  assert.deepEqual(plan.snapshot,original);
  assert.equal(plan.snapshot.revision,'move');
  assert.equal(plan.snapshot.coop.characters.p.affinity,9);
  bindRecovery(plan.changes);
  assert.deepEqual(replay(structuredClone(chat)), original);
  assert.deepEqual(chat.map(m=>m.mes),before.map(m=>m.mes));
  assert.equal(planRecovery(chat).changes.length,0);
  chat[8].mes = '再次编辑';
  selectReplyBody(chat[8]);
  assert.equal(replay(chat).staleSettlement.index,8);
});

for (const previous of ['settle', 'undo', 'finish', 'coopIdle']) {
  test('恢复忽略新章已绕开的旧结算，保留新章开局和后续位移 · ' + previous, () => {
    const chat = setup();
    const msg = {mes:'原来的对话',swipe_id:0};
    chat.push(msg);
    let base = 'add';
    if (previous === 'coopIdle') append(msg, idle('old', base), true);
    else {
      append(msg, {kind:'start', id:'s1', base, board:fixture()});
      append(msg, {kind:'turn', id:'t1', base:'s1', decision:advance()});
      base = 't1';
      append(msg, {kind:'settle', id:'old', base, text:msg.mes, result:{flags:[],recap:'旧章',
        coopAffinity:idle('old',base,2).affinity}}, true);
      if (previous !== 'settle') append(msg, {kind:previous, id:'old-tail', base:'old'});
    }
    msg.mes = '改写后直接另开一章';
    selectReplyBody(msg);
    assert.equal(replay(chat).revision, base);
    append(msg, {kind:'start', id:'s2', base, board:{...fixture(),id:'new'}});
    assert.equal(replay(chat).board.id, 'new');
    assert.equal(planRecovery(chat).changes.length, 0);
    const next = {mes:'又一次改写'};
    chat.push(next);
    append(next, {kind:'turn', id:'t2', base:'s2', decision:advance()});
    append(next, {kind:'settle', id:'new-post', base:'t2', text:'第二章原文',
      result:{flags:[],recap:'新章',coopAffinity:idle('post','t2',1).affinity}});
    const plan = planRecovery(chat);
    assert.deepEqual(plan.changes.map(c => c.id), ['new-post']);
    assert.equal(plan.snapshot.board.id, 'new');
    assert.equal(plan.snapshot.board.currentNodeId, 'watch');
    assert.equal(plan.snapshot.coop.characters.p.affinity, 4);
    bindRecovery(plan.changes);
    assert.equal(metadata(msg).bodyId, null);
    assert.deepEqual(replay(chat), plan.snapshot);
  });
}

test('更早楼也改词时，跳过废弃分支上的后续结算，恢复新章真实依赖', () => {
  const chat = setup();
  const intro = {mes:'改写前缘'}, old = {mes:'改写旧章'}, tail = {mes:'另开的新章'};
  chat.push(intro, old, tail);
  append(intro, idle('intro','add'));
  append(old, {kind:'start',id:'first',base:'intro',board:fixture()});
  append(old, {kind:'turn',id:'t',base:'first',decision:verdict('stay')});
  append(old, {kind:'settle',id:'v',base:'t',text:'正文一',result:{flags:[],recap:'一'}});
  append(tail, {kind:'turn',id:'t2',base:'v',decision:advance()});
  append(tail, {kind:'settle',id:'v2',base:'t2',text:'正文二',result:{flags:[],recap:'二'}});
  append(tail, {kind:'start',id:'new',base:'t',board:fixture()});
  const plan = planRecovery(chat);
  assert.deepEqual(plan.changes.map(c => c.id), ['intro']);
  assert.equal(plan.snapshot.revision,'new');
});

test('同楼多个章间结算版本都已被新章绕开时不再询问或恢复', () => {
  const chat = setup(), msg = {mes:'旧章间对话已改'};
  chat.push(msg);
  append(msg,idle('a','add'));
  append(msg,idle('b','add'));
  append(msg,{kind:'start',id:'new',base:'add',board:fixture()});
  assert.deepEqual(planRecovery(chat).changes,[]);
});

test('多个版本均有引用时，选中会吞掉有效开局的版本必须在试回放阶段拒绝', () => {
  const chat = setup(), msg = {mes:'改写过的章间对话'}, next = {mes:'新篇'};
  chat.push(msg, next);
  append(msg, idle('a','add'));
  append(msg, idle('b','add',2));
  append(next, {kind:'start',id:'s2',base:'a',board:fixture()});
  const unused = idle('c','add',3);
  append(msg, unused);
  append(next, {kind:'undo',id:'old-tail',base:'b'});
  assert.throws(() => planRecovery(chat,undefined,(_i,options)=>{
    assert.deepEqual(options.map(op=>op.id),['a','b']);
    return unused;
  }),/未选择/);
  const before = structuredClone(chat);
  assert.equal(replay(chat).revision,'s2');
  assert.throws(() => planRecovery(chat,undefined,(_i,options)=>options[1]),/中断已有章节/);
  assert.deepEqual(chat,before);
  assert.equal(planRecovery(chat,undefined,(_i,options)=>options[0]).snapshot.revision,'s2');
});

test('相同正文的不同好感结算在缺少唯一依赖时仍由玩家决定', () => {
  const chat = setup(), msg = {mes:'改写后'};
  chat.push(msg);
  for (const [id,delta] of [['a',1],['b',3]]) append(msg,{...idle(id,'add',delta),text:'相同原文'});
  assert.throws(() => planRecovery(chat), /多个结算版本/);
  assert.equal(planRecovery(chat,undefined,(_i,options)=>options[1]).snapshot.coop.characters.p.affinity,6);
});

test('后续依赖胜过记录顺序，仅修改所选 Swipe，撤回不影响其他版本', () => {
  const chat = setup();
  const msg = {mes:'新正文',swipe_id:1,swipes:['新正文','备用']};
  chat.push(msg);
  append(msg,idle('alt','add',2));
  msg.swipe_id = 0;
  append(msg,idle('used','add',3));
  append(msg,idle('unused','add',1));
  writeMetadata(msg,{bodyId:null});
  chat.push({mes:'原文next'});
  append(chat[2],idle('next','used'));
  const alt = structuredClone(msg.swipe_info[1]);
  const plan = planRecovery(chat);
  assert.equal(plan.changes[0].id,'used');
  const rollback = bindRecovery(plan.changes);
  assert.equal(replay(chat).coop.characters.p.affinity,7);
  assert.deepEqual(msg.swipe_info[1],alt);
  msg.swipe_id = 1;
  rollback();
  assert.deepEqual(msg.swipe_info[1],alt);
  msg.swipe_id = 0;
  assert.equal(metadata(msg).bodyId,null);
});

test('相同旧正文对应不同好感记录时跟随后续引用，旧存档回滚不创建空 Swipe', () => {
  const chat = setup();
  const msg = {mes:'相同正文',swipe_id:0,swipes:['相同正文']};
  chat.push(msg);
  append(msg,{...idle('a','add',1),text:msg.mes});
  append(msg,{...idle('b','add',3),text:msg.mes});
  delete msg.swipe_info;
  chat.push({mes:'原文next'});
  append(chat[2],idle('next','b'));
  const before = structuredClone(chat);
  const plan = planRecovery(chat);
  assert.equal(plan.snapshot.coop.characters.p.affinity,7);
  const rollback = bindRecovery(plan.changes);
  assert.equal(replay(chat).revision,'next');
  rollback();
  assert.deepEqual(chat,before);
});

test('无唯一依赖时不擅自选版本，允许指定，断链拒绝写入', () => {
  const chat = setup();
  const msg = {mes:'新正文'};
  chat.push(msg);
  append(msg,idle('a','add',2));
  append(msg,idle('b','add',3));
  const before = structuredClone(chat);
  assert.throws(()=>planRecovery(chat), /多个结算版本/);
  assert.deepEqual(chat,before);
  const plan = planRecovery(chat,undefined,(_index,versions)=>versions[1]);
  assert.equal(plan.snapshot.coop.characters.p.affinity,6);
  const broken = {mes:'新正文'};
  append(broken,idle('lost','absent'));
  assert.throws(()=>planRecovery([chat[0],broken]), /无法接入/);
});
