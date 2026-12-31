import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay, unsettledTurn, usableReply } from '../src/state.js';
import { transition, settleBoard } from '../src/transitions.js';
import { prepareBoard, routes, visibleEnding } from '../src/board.js';
import { DEFAULTS } from '../src/types.js';
import { buildPrompt } from '../src/prompt.js';
import { makeBook } from '../src/achievements.js';
import { beatReplacements, makeBeats, verifyBeatReview } from '../src/story-beats.js';
import { chapterCarryOver } from '../src/ui-choices.js';
import { advance, afterOpening, detail, endingOutcome, fixture, replan, verdict } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';

const tick = () => new Promise(setImmediate);
const key = { id:'key', kind:'hidden_key', text:'取得铜钥匙' };
const facts = (extra = {}) => ({ recap:'船长没有交出钥匙。', flags:[], ...extra });
const choice = id => ({ id, actionTitle:'出发', actionPrompt:'我向前走。' });
function game(options = {}) {
  const ctx = { chatId:'port', chat:[{mes:'港口'}] };
  append(ctx.chat[0], {kind:'start', id:'s', board:options.board ?? fixture()});
  const state = () => replay(ctx.chat);
  const settings = () => ({...DEFAULTS, judgeMode:options.mode ?? 'smart'});
  const calls = [], errors = [];
  const director = createDirector(() => ctx, settings, async (_, s, p) => {
    calls.push(p);
    return options.judge(p, calls.length);
  });
  let prompt;
  const engine = createEngine({
    context:()=>ctx, settings, director:{...director, ...options.director},
    inject:p=>{prompt=p;}, save:async()=>true, changed(){},
    onError:e=>{throw e;}, onSettlementError:e=>errors.push(e.message),
    confirmReplan:options.confirmReplan, confirmSkip:options.confirmSkip,
  });
  async function send(mes) {
    ctx.chat.push({is_user:true,mes});
    return engine.intercept();
  }
  async function receive(mes) {
    const reply = {mes,swipe_id:0,swipe_info:[{}],swipes:[mes]};
    ctx.chat.push(reply);
    await engine.received(ctx.chat.length-1,'normal');
    await tick();
    assert.deepEqual(errors,[]);
    return reply;
  }
  return {ctx,engine,state,send,receive,calls,errors,prompt:()=>prompt};
}

test('中文及英文省略号占位不提交位移，保留短对白', () => {
  for (const mes of ['…','……','...','......','。。。',' [igs-img:3] …… '])
    assert.equal(usableReply({mes}), false, mes);
  assert.ok(usableReply({mes:'好。'}));
});

test('明确否定原卡走自由判路，保留动作重合的无关否定不解锁', async () => {
  const g = game({judge:()=>verdict('stay')});
  const e = g.state().board.edges[0];
  g.engine.select(e,true);
  await g.send('我没有走上石阶，也没有向守卫出示封着火漆的信。我留在码头等船。');
  assert.equal(g.calls.length,1);
  assert.equal(metadata(g.ctx.chat.at(-1)).receipt.op.decision.route,'stay');
});

for (const mode of ['smart','precise','minimal']) test(mode+' 发前不把计划中的钥匙和成就当成已到手的成果', async () => {
  const board = fixture();
  board.achievements = makeBook(board,{beacon:{achievements:['修灯','找人','求援'].map(name=>({name,goal:name}))}});
  const g = game({board,mode,judge:(_,i)=>i===1 ? verdict('stay',{flags:[key],
    achievements:{updates:[{id:'beacon.1',level:2,reason:'想修灯'}],bonus:{name:'机会',points:10,reason:'试试'}}}) : facts()});
  await g.send('我试试能不能找到钥匙，修好灯塔。');
  assert.doesNotMatch(g.prompt(), /取得铜钥匙/);
  await g.receive('船长拒绝了，灯塔仍然没有修好。');
  const b = g.state().board;
  assert.equal(visibleEnding(b,b.nodes.cove),false);
  assert.equal(b.achievements.items[0].level,0);
  assert.equal(b.achievements.bonuses.length,0);
  assert.equal(g.calls.length,mode==='minimal'?1:2);
});

test('直连隐藏终点可补剧本，但不能预改标题与局势；正文排除已错失结局', () => {
  const b = prepareBoard(fixture());
  const end = transition(b,verdict('skip',{target:'inn',recap:'到驿站',details:['inn','beacon','cove'].map(detail)}));
  const after = settleBoard(end,facts({details:[{...detail('cove'),title:'改写秘密'}],flags:[key]}));
  assert.equal(after.nodes.cove.title,b.nodes.cove.title);
  assert.equal(after.nodes.cove.situation,b.nodes.cove.situation);
  assert.ok(after.nodes.cove.script);
  assert.doesNotMatch(buildPrompt(transition(b,advance())),/西岸/);
});

test('普通自由改道也允许取消重绘，取消不生成收据', async () => {
  let count=0;
  const g=game({director:{decide:async()=>replan()},confirmReplan:async()=>{count++;return false;}});
  const result=await g.send('彻底离开港口');
  assert.equal(count,1);
  assert.ok(result.cancelled);
  assert.equal(metadata(g.ctx.chat.at(-1)).receipt,undefined);
});

test('长篇重绘保留剩余篇幅和隐藏入口，沿用原条件，重放不请求', async () => {
  const calls=[];
  const d=createDirector(()=>({chat:[]}),()=>DEFAULTS,async(_,s,p)=>{
    calls.push(p);
    if(calls.length===1) return chapterAnswer(p);
    return verdict('replan',{audit:{stage:false,goal:true,bottleneck:true},recap:'迁往新港',
      replacement:writeSkeleton(promptSkeleton(p,'重绘候选：'),false)});
  });
  const b=afterOpening(await d.start({layers:20,endings:4,seed:42}));
  const gate=b.edges.find(e=>e.conditionFlag);
  b.flags.push({...key,id:gate.conditionFlag});
  const r=await d.decide(b,'另寻新港');
  const next=transition(b,r);
  assert.equal(next.nodes[next.endingNodeIds[0]].layer,19);
  const hidden=next.endingNodeIds.find(id=>next.nodes[id].hiddenEnding);
  assert.ok(hidden && visibleEnding(next,next.nodes[hidden]));
  assert.equal(next.edges.find(e=>e.to===hidden).conditionFlag,gate.conditionFlag);
  assert.equal(calls.length,2);
});

test('重拟保留三类剧情点；相同引文不能直接点亮多个事件', () => {
  const acts=[{from:1,to:4,goal:'出港',turn:'启程'}];
  const b=prepareBoard({...fixture(),chapterPlan:{acts,beats:makeBeats(acts,[])}});
  const rows=b.chapterPlan.beats.map(p=>({...p,event:'遭遇阻力',kind:'困难'}));
  assert.throws(()=>beatReplacements(b,rows,true),/困难.*刺激.*高潮/);
  const quote='船长离开了';
  const hits=rows.map(p=>({id:p.id,quote,result:p.title}));
  assert.equal(verifyBeatReview(b,{hits},quote).hits.length,1);
});

test('连发时保留上一楼事实和选卡锁定，不重复判路或结算', async () => {
  let done;
  const g=game({judge:(_,i)=>i===1 ? verdict('stay') : new Promise(resolve=>{done=resolve;})});
  await g.send('问船长要钥匙');
  const previous=await g.receive('船长递来铜钥匙。');
  const route=g.state().board.edges[0];
  g.engine.select(route,true);
  const next=g.send(route.actionPrompt);
  await tick();
  const user=g.ctx.chat.at(-1);
  assert.equal(metadata(user).receipt,undefined);
  done(facts({flags:[key]}));
  await next;
  assert.equal(metadata(user).receipt.base,metadata(previous).ops[1].id);
  assert.equal(metadata(user).receipt.op.decision.target,'watch');
  assert.equal(g.calls.length,2);
  assert.match(g.prompt(),/取得铜钥匙/);
  assert.deepEqual(g.state().board.flags,[key]);
});

test('结算失败不能自动跳过，返回补算时保留新草稿', async () => {
  let confirmations=0;
  const g=game({judge:(_,i)=>{if(i===1)return verdict('stay');throw Error('结算失败');},
    confirmSkip:async()=>{confirmations++;return false;}});
  await g.send('问路');
  const reply={mes:'遇到守卫'};
  g.ctx.chat.push(reply);
  await g.engine.received(2,'normal');
  await tick();
  assert.ok(unsettledTurn(g.ctx.chat,g.state()));
  const result=await g.send('我想进门');
  assert.equal(confirmations,1);
  assert.equal(result?.cancelled,true);
  assert.equal(result.input,'我想进门');
  assert.equal(g.calls.length,2);
});

test('按正文核对抵达，未能进门留在原格；同一轮换回复重新推进，撤销与存档回放一致', async () => {
  const g=game({judge:p=>p.includes('没能进入') ? facts({
    arrival:{target:'dock',quote:'没能进入钟楼'}, flags:[key],
  }) : facts({details:[detail('gate')],choices:[choice('watch_gate')]})});
  const e=g.state().board.edges[0];
  g.engine.select(e,true);
  await g.send(e.actionPrompt);
  const reply=await g.receive('你没能进入钟楼，反而捡到一把钥匙。');
  const blocked=replay(structuredClone(g.ctx.chat));
  assert.equal(blocked.board.currentNodeId,'dock');
  assert.equal(blocked.canUndo,false);
  assert.deepEqual(blocked.board.flags,[key]);
  assert.equal(g.calls.length,1);
  assert.match(g.calls[0],/arrival/);
  await g.engine.intercept('swipe');
  reply.swipe_id=1;
  reply.swipe_info.push({});
  reply.mes='你走进钟楼。';
  reply.swipes.push(reply.mes);
  await g.engine.received(2,'swipe');
  await tick();
  assert.equal(g.state().board.currentNodeId,'watch');
  assert.equal(g.state().board.flags[0].kind,'cost');
  assert.equal(g.state().canUndo,true);
  reply.swipe_id=0;
  reply.mes=reply.swipes[0];
  assert.deepEqual(g.state().board,blocked.board);
  assert.equal(g.calls.length,2);
});

test('同一次楼后请求改到真实抵达的另一条开放路线，沿用其出口和代价', async () => {
  const board = fixture();
  board.edges.find(e=>e.to==='path').opportunityCost='磨损登山绳';
  const g=game({board,judge:()=>facts({arrival:{target:'path',quote:'沿着悬崖小路前进'},
    details:[detail('ridge')],choices:[choice('path_ridge')]})});
  const edge=g.state().board.edges[0];
  g.engine.select(edge,true);
  await g.send(edge.actionPrompt);
  await g.receive('最后你沿着悬崖小路前进。');
  const b=g.state().board;
  assert.equal(b.currentNodeId,'path');
  assert.deepEqual(b.flags.map(f=>f.text),['磨损登山绳']);
  assert.deepEqual(routes(b).map(e=>e.to),['ridge']);
  assert.equal(g.calls.length,1);
});

test('到场后行动失败仍正常移动，无正文证据不得改路', async () => {
  const g=game({judge:()=>facts({arrival:{target:'dock',quote:'从未靠近钟楼'},
    details:[detail('gate')],choices:[choice('watch_gate')]})});
  const edge=g.state().board.edges[0];
  g.engine.select(edge,true);
  await g.send(edge.actionPrompt);
  await g.receive('你走进钟楼，交涉却失败了。');
  assert.equal(g.state().board.currentNodeId,'watch');
  assert.equal(g.state().board.flags.length,1);
});

test('纠正现场后下一次留格正文不再注入过期剧本、目标或入场指令', () => {
  const b=fixture();
  b.chapterPlan={acts:[{from:1,to:4,goal:'交付旧信',turn:'登船'}]};
  b.nodes.watch.goal='等候上船许可';
  const moved=transition(prepareBoard(b),{...advance(),entryModifier:'上台阶递信'});
  const after=settleBoard(moved,facts({recap:'船已起航',currentScene:{id:'watch',from:1,situation:'人在甲板上',goal:'找船长'}}));
  const prompt=buildPrompt(after,{},{} ,'stay');
  assert.match(prompt,/人在甲板上/);
  assert.doesNotMatch(prompt,/上台阶递信|等候上船许可|剧本：watch/);
});

function scored() {
  const b=fixture();
  b.achievements=makeBook(b,{beacon:{achievements:['修灯','找人','求援'].map(name=>({name,goal:name}))}});
  return b;
}
const ending=()=>verdict('skip',{target:'beacon',recap:'抵达',outcome:endingOutcome(),details:[detail('beacon')],
  achievements:{core:'holding',coreReason:'海灯亮起',updates:[1,2,3].map(i=>({id:'beacon.'+i,level:2,reason:'完成'+i,finalAction:true}))}});
const failed=facts({recap:'灯塔已毁',achievements:{core:'failed',coreReason:'灯塔被毁，不能修复',summary:'灯塔已毁',updates:[]},
  endingReview:{payoffs:['灯塔倒塌，船只无法返航。'],tone:'turbulent'}});
test('新 Swipe 只用一次楼后请求修正终局，不动原分支', async () => {
  const g=game({board:scored(),judge:(_,i)=>i===1?ending():i===2?facts({recap:'灯亮了'}):failed});
  await g.send('修好灯塔');
  const reply=await g.receive('灯亮了');
  assert.equal(g.state().board.outcome.score.total,100);
  await g.engine.intercept('swipe');
  reply.swipe_id=1;
  reply.swipe_info.push({});
  reply.mes='灯塔被毁，不能修复';
  reply.swipes.push(reply.mes);
  await g.engine.received(2,'swipe');
  await tick();
  assert.deepEqual(g.errors,[]);
  const b=replay(structuredClone(g.ctx.chat)).board;
  assert.equal(g.calls.length,3);
  assert.equal(b.outcome.score.total,0);
  assert.equal(b.outcome.score.core,'failed');
  assert.equal(chapterCarryOver(b).tone,'turbulent');
  assert.equal(b.outcome.payoffs[0],failed.endingReview.payoffs[0]);
  reply.swipe_id=0;
  reply.mes=reply.swipes[0];
  assert.equal(g.state().board.outcome.score.total,100);
});

test('发前和楼后写入记录都保留未解锁终点的原始局势，旧记录按原貌回放', async () => {
  const original = fixture().nodes.cove;
  const g = game({judge:(_,i)=>i===1 ? verdict('skip',{target:'inn',recap:'到驿站',
    details:['inn','beacon','cove'].map(detail), choices:[choice('inn_beacon'),choice('inn_cove')]})
    : facts({details:[{...detail('cove'),title:'改成秘密仓库',script:'重写剧本'}],flags:[key]})});
  await g.send('赶往驿站');
  const reply = await g.receive('在驿站发现钥匙。');
  const b = replay(structuredClone(g.ctx.chat)).board;
  assert.equal(b.nodes.cove.title,original.title);
  assert.equal(b.nodes.cove.situation,original.situation);
  assert.equal(b.nodes.cove.script,detail('cove').script);
  const historical = metadata(reply).ops.at(-1).result.details[0];
  historical.title = '旧档的秘密仓库';
  assert.equal(g.state().board.nodes.cove.title,historical.title);
});

test('失败后明确放弃才继续下一楼，不额外重试上一楼', async () => {
  let asked = 0;
  const g = game({
    judge: (_,i) => {
      if (i === 2) throw Error('未能结算');
      return verdict('stay');
    },
    confirmSkip: async () => { asked++; return true; },
  });
  await g.send('问船长');
  g.ctx.chat.push({mes:'船长没听见。'});
  await g.engine.received(2, 'normal');
  await tick();
  const last = g.state().revision;
  assert.equal(g.errors.length, 1);
  await g.send('再喊一声');
  assert.equal(asked, 1);
  assert.equal(g.calls.length, 3);
  assert.equal(metadata(g.ctx.chat.at(-1)).receipt.base, last);
});

test('连发等待中切换聊天会释放拦截器，迟到结果不能写入，也不替新聊天判路', async () => {
  let finish;
  const g = game({judge: (_,i) => i === 1 ? verdict('stay') : new Promise(resolve => { finish = resolve; })});
  await g.send('问船长要钥匙');
  const reply = await g.receive('钥匙落在脚边。');
  const send = g.send('然后往前走');
  const user = g.ctx.chat.at(-1);
  g.ctx.chatId = 'new';
  g.ctx.chat = [{mes:'晨曦'}];
  g.engine.reset();
  assert.ok((await send).interrupted);
  finish(facts({flags:[key]}));
  await tick();
  assert.equal(metadata(user).receipt, undefined);
  assert.deepEqual(metadata(reply).ops.map(o=>o.kind), ['turn']);
  assert.equal(g.calls.length, 2);
});

test('精准模式按原文纠正未到达，重用同文 Swipe 时不重复请求', async () => {
  const g = game({mode:'precise', judge: (_,i) => i === 1 ?
    {...advance(), choices:[choice('watch_gate')]} : facts({arrival:{target:'dock',quote:'没能走出港口'}})});
  await g.send('去钟楼');
  const reply = await g.receive('浓雾封路，没能走出港口。');
  assert.equal(g.state().board.currentNodeId, 'dock');
  await g.engine.intercept('swipe');
  reply.swipe_id = 1;
  reply.swipe_info.push({});
  reply.swipes.push(reply.mes);
  await g.engine.received(2,'swipe');
  await tick();
  assert.deepEqual(g.errors, []);
  assert.equal(g.state().board.currentNodeId, 'dock');
  assert.equal(g.calls.length, 2);
});

test('终局只预给分但缺核心判定时也能在原楼后请求中修正', async () => {
  const initial = ending();
  delete initial.achievements.core;
  delete initial.achievements.coreReason;
  const g = game({board:scored(),judge:(_,i)=>i === 1 ? initial : failed});
  await g.send('修灯');
  await g.receive('灯塔被毁，不能修复');
  assert.equal(g.state().board.outcome.score.total,0);
  assert.equal(g.state().board.outcome.score.core,'failed');
  assert.equal(g.calls.length,2);
});
