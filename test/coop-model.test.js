import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAffinity, applyCoopAction, COOP_THRESHOLDS, emptyCoop, exportCoop, importCoop } from '../src/coop-model.js';
import { append, metadata, replay, rollbackOperation } from '../src/state.js';
import { fixture, verdict } from './fixture.js';

const added = (id, rankPlan, initialAffinity = 0) => ({
  type:'add', id, name:id, aliases:[], notes:'同伴', initialAffinity, rankPlan, createdAt:'2026-12-11',
});
const change = (id, delta) => ({id, delta, reason:'修好了船'});
test('三个方案首阶封顶，冻结期间所有正负变化都有记录，零下限与最近 30 条', () => {
  for (const plan of [4,7,10]) {
    const first = applyCoopAction(emptyCoop(),added('同伴',plan));
    let now = applyAffinity(first,[change('同伴',-99)],1);
    for (let i=2; i<=34; i++) now = applyAffinity(now,[change('同伴',i===3?-100:100)],i);
    const c = now.characters['同伴'];
    assert.equal(c.affinity,COOP_THRESHOLDS[plan][0]);
    assert.deepEqual([c.rank,c.locked,c.pendingTargetRank],[0,true,1]);
    assert.equal(c.affinityLog.length,30);
    assert.ok(c.affinityLog.every(x=>x.delta === 0 && x.frozen));
    assert.equal(first.characters['同伴'].affinity,0);
    assert.throws(()=>applyCoopAction(now,{...c,type:'edit',rankPlan:plan===4?7:4}));
  }
});

test('同回合多人入队、未知角色不入档，同聊天往返及损坏导入验证',()=>{
  let state = applyCoopAction(emptyCoop(),added('a',4,29));
  state = applyCoopAction(state,added('b',7,13));
  state = applyAffinity(state,[change('b',5),change('a',3)],3);
  assert.deepEqual(state.pendingQueue,['b','a']);
  assert.throws(()=>applyAffinity(state,[change('路人',1)],4));
  assert.throws(()=>applyCoopAction(state,{...added('c',4),aliases:Array.from({length:13},(_,i)=>'别名'+i)}));
  const json = exportCoop(state,'chat1');
  assert.deepEqual(importCoop(json,'chat1'),state);
  assert.throws(()=>importCoop(json,'chat2'),/当前聊天/);
  const corrupt = JSON.parse(json);
  corrupt.data.characters.a.rank = 14;
  assert.throws(()=>importCoop(JSON.stringify(corrupt),'chat1'),/进度/);
});

test('楼后好感绑定完整正文与 Swipe，同楼重算、恢复原文、删楼和写盘回滚',()=>{
  const chat=[{}, {is_user:true,mes:'一起出发'}, {swipe_id:0,mes:'归还借物'}];
  append(chat[0],{id:'a',base:null,kind:'coop',action:added('人',4,29)});
  append(chat[0],{id:'start',base:'a',kind:'start',board:fixture()});
  const turn = {id:'turn',kind:'turn',base:'start',decision:verdict('stay')};
  append(chat[2],turn);
  const op = {id:'set0',base:'turn',kind:'settle',text:chat[2].mes,result:{recap:'归还借物',flags:[],coopAffinity:[change('人',2)]}};
  append(chat[2],op);
  assert.deepEqual(replay(chat).coop.pendingQueue,['人']);
  chat[2].mes='言语冒犯了同伴';
  assert.deepEqual(replay(chat).coop.pendingQueue,[]);
  append(chat[2],{...op,id:'set1',text:chat[2].mes,result:{...op.result,coopAffinity:[change('人',-8)]}});
  assert.equal(replay(chat).coop.characters['人'].affinity,21);
  assert.equal(replay(chat).coop.characters['人'].affinityLog.length,1);
  chat[2].swipe_id=1;
  assert.equal(replay(chat).coop.characters['人'].affinity,29);
  chat[2].swipe_id=0;
  rollbackOperation(chat[2],0,'set1');
  assert.equal(metadata(chat[2]).ops.length,2);
  chat[2].mes=op.text;
  assert.deepEqual(replay(chat).coop.pendingQueue,['人']);
  chat.pop();
  assert.deepEqual(replay(chat).coop.pendingQueue,[]);
});
