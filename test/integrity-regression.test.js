// Place in StoryGrid/test and run under node --test. No network, no live macros.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,advance,verdict,detail} from './fixture.js';
import {append,replay} from '../src/state.js';
import {prepareBoard,routes} from '../src/board.js';
import {transition,settleBoard} from '../src/transitions.js';
import {buildPrompt} from '../src/prompt.js';
import {DEFAULTS} from '../src/types.js';
import {applyCoopAction,emptyCoop,applyAffinity} from '../src/coop-model.js';
test('移除前一个 Swipe 时保留 B 的位移、线索和分支归属',()=>{
  const m={mes:'回复B',swipes:['回复A','回复B'],swipe_id:1,swipe_info:[{},{}]};
  const chat=[{mes:'开场'},{mes:'同行',is_user:true},m];
  append(chat[0],{kind:'start',id:'s',base:null,board:fixture()});
  append(m,{kind:'turn',id:'t',base:'s',decision:advance()});
  append(m,{kind:'settle',id:'u',base:'t',text:'回复B',result:{flags:[{id:'guard',kind:'clue',text:'守卫'}],recap:'守卫'}});
  const before=replay(chat).board;
  assert.equal(before.currentNodeId,'watch');
  // Reproduce ST 1.19.1 deletion and reload. No extension active during deletion.
  m.swipes.splice(0,1);m.swipe_info.splice(0,1);m.swipe_id=0;
  const restored=replay(JSON.parse(JSON.stringify(chat))).board;
  assert.equal(restored.currentNodeId,'watch');
  assert.deepEqual(restored.flags,before.flags);
});
for (const kind of ['cost','hidden_key']) test('隐藏入口判别同 ID 的 '+kind+' 标记',()=>{
  const b=transition(prepareBoard(fixture()),verdict('skip',{target:'inn',recap:'我到了驿站',details:['inn','beacon','cove'].map(detail)}));
  assert.ok(!routes(b).some(e=>e.to==='cove'));
  const got=kind==='hidden_key';
  const text=got?'取得钥匙':'遗失了钥匙';
  const result=settleBoard(b,{flags:[{id:'key',kind,text}],recap:text});
  assert.equal(routes(result).some(e=>e.to==='cove'),got);
});
test('模型编写的线索不应将可执行的酒馆变量宏原样送入正文提示',()=>{
  const token='{{setglobalvar::sg_audit_marker::changed}}';
  const b=transition(prepareBoard(fixture()),verdict('stay',{flags:[{id:'lamp',text:'航灯 '+token,kind:'clue'}]}));
  const prompt=buildPrompt(b,DEFAULTS);
  assert.ok(prompt.includes('航灯'));
  assert.equal(prompt.includes(token),false);
});
test('30 次无互动后仍应查看最近一次真实的好感变化',()=>{
  let state=applyCoopAction(emptyCoop(),{type:'add',id:'p',name:'索菲',rankPlan:4,createdAt:'2026-12-11'});
  state=applyAffinity(state,[{id:'p',delta:7,reason:'相互帮助'}],1);
  for(let i=2;i<=31;i++)state=applyAffinity(state,[{id:'p',delta:0,reason:'无实质互动'}],i);
  assert.equal(state.characters.p.affinity,7);
  assert.ok(state.characters.p.affinityLog.some(e=>e.delta===7));
});
