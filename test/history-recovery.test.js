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
