import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector, recentSources } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay, selectReplyBody } from '../src/state.js';
import { collectMemories, collectRecent, echoChoices, echoPrompt, echoSummary, selectEchoes } from '../src/echoes.js';
import { installDOM } from './dom-fixture.js';
import { renderSettings } from '../src/ui-settings.js';
import { createPromptStats } from '../src/prompt-stats.js';
import { verifyEcho } from '../src/echo-routes.js';
import { makeBook } from '../src/achievements.js';
import { DEFAULTS } from '../src/types.js';
import { prepareBoard, routes, validateBoardGraph } from '../src/board.js';
import { transition } from '../src/transitions.js';
import { settleText } from '../src/settlement.js';
import { buildPrompt } from '../src/prompt.js';
import { presentation } from '../src/ui-map.js';
import { advance, detail, edge, endingOutcome, fixture, node, verdict } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';

const tick = () => new Promise(setImmediate);
const joke = { by:'player', quote:'店名就叫明天再说', tone:'玩笑', knows:['菲碧'], topics:['战后生计','烘焙'],
  fact:'和菲碧开玩笑说想开一家面包店' };
const promise = { by:'reply', quote:'封港时我们一起走', tone:'约定', knows:['菲碧'], topics:['封港','接应'],
  fact:'菲碧约好在封港时带船来码头接应' };
const work = '菲碧，明早就交军服了，以后靠什么过日子？';
const ship = '菲碧让灯闪了三下，备好的接应船已经靠岸。她朝你伸出手。';
const exit = () => ({kind:'ending',title:'与菲碧远航',situation:'共赴远洋的机会',goal:'驶离港口',
  script:'寻找突破封锁的办法',foreshadowHook:'海上搜查灯来回扫过',
  actionTitle:'靠近打暗号的船', actionPrompt:'我走到船边。', ready:'备好的接应船已经靠岸',
  cause:'旧约促使菲碧冒险回来接应',canAct:true,goals:[
    {name:'脱险',goal:'两人安全驶出封锁线',level:2,floor:0,quote:'备好的接应船已经靠岸'},
    {name:'同伴',goal:'救下领航员',level:2,floor:4,quote:'救下了领航员'},
    {name:'掌舵',goal:'取回海图',level:2,floor:6,quote:'拿到了可用海图'},
  ]});
const offer = () => ({level:'fate',quote:'菲碧让灯闪了三下',change:'菲碧按旧约带船接应',exit:exit()});
const fact = (recap, memories = []) => ({flags:[],recap,memories});
const start = (board=fixture()) => {
  const chat = [{mes:'码头'}];
  append(chat[0],{kind:'start',id:'start',board});
  return chat;
};
function turn(chat, decision, body, data, extra={}) {
  const i = chat.length;
  const msg = {mes:body,swipe_id:0,swipes:[body],swipe_info:[{}]};
  const op = {kind:'turn',id:'t'+i,base:replay(chat).revision,decision,...extra};
  append(msg,op);
  if (data) append(msg,{kind:'settle',id:'s'+i,base:op.id,text:body,result:data},true);
  chat.push(msg);
  return msg;
}
function control(chat, kind, extra={}) {
  const state = replay(chat);
  append(chat.at(-1),{kind,id:kind+state.revision,base:state.revision,...extra});
}
function recollect(chat) {
  const snapshot = replay(chat);
  return collectRecent([joke],recentSources({chat},DEFAULTS,snapshot,true));
}
function bakery() {
  const chat = start();
  chat.push({is_user:true,mes:'哈哈，等仗打完开面包店，店名就叫明天再说。'});
  turn(chat,verdict('stay'),'菲碧笑出声来。',fact('玩笑',[joke]));
  return chat;
}

test('只收可核对的当楼原话，分清说话人，保留语气、知情人，去重并隔离宏',()=>{
  const rows = collectMemories([{...joke,by:'reply'}, {...joke,quote:'双方已承诺开店'},joke,joke,promise],
    joke.quote,promise.quote);
  assert.deepEqual(rows,[joke,promise]);
  assert.equal(collectMemories([null,{}],'','').length,0);
  assert.doesNotMatch(echoPrompt({...joke,floor:5,fact:'{{user}}<% run %>'}),/\{\{|<%/);
});

test('500 楼后能经别名和退伍生计联想到老玩笑，陌生人推迟会议、单独同名不会命中',()=>{
  const chat = bakery();
  while (chat.length < 500) chat.push({mes:'例行公事'});
  const s = replay(chat);
  s.coop.characters.f = {name:'菲碧',aliases:['小菲']};
  const list = selectEchoes(s,work.replace('菲碧','小菲'),null,500);
  assert.equal(list.length,1);
  assert.match(echoSummary(list[0]),/玩家.*玩笑.*店名就叫明天再说/);
  for (const line of ['陌生人推迟例会，说“明天再说”','菲碧，明天再说','明天再说','菲碧']) {
    assert.deepEqual(selectEchoes(s,line,null,500),[]);
  }
});

test('长聊天多候选最多三条、间接至多一条，判路摘要不超过240字，主对话单条不超过120字',()=>{
  const s = replay(bakery());
  for(let i=0;i<500;i++) s.echoes.records.set('k'+i,{...joke,floor:i+1,id:'k'+i,quote:'关于往事'.repeat(15)});
  assert.equal(selectEchoes(s,work,null,501).length,1);
  const selected = selectEchoes(s,'菲碧，你还想开面包店吗？',null,501);
  assert.equal(selected.length,3);
  assert.ok(echoChoices(selected).split('\n').slice(1).join('\n').length<=240);
  assert.ok(echoSummary(selected[0]).length<=120);
  assert.equal(echoPrompt().length,0);
});

test('同一往事的新进展跟随 Swipe、编辑、撤销、重做和删楼，原始输入失效时撤回',()=>{
  const chat = bakery();
  const item = replay(chat).echoes.records.get('s2_0');
  const body='菲碧收起了烘焙手册。';
  const change = {level:'feeling',quote:'收起了烘焙手册',change:'她留起了食谱'};
  const echo=verifyEcho(change,item,null,null,body);
  const msg = turn(chat,advance(),body,{...fact('收起手册'),echo});
  const progress = ()=>replay(chat).echoes.records.get(item.id)?.last?.change;
  assert.equal(progress(),change.change);
  assert.equal(verifyEcho(change,replay(chat).echoes.records.get(item.id),null,null,body),undefined);
  assert.equal(verifyEcho(change,item,null,null,'无事发生'),undefined);
  msg.swipes.push('菲碧离开。');msg.swipe_info.push({});
  msg.swipe_id=1;msg.mes=msg.swipes[1];
  assert.equal(progress(),undefined);
  assert.equal(replay(chat).echoes.records.size,1);
  msg.swipe_id=0;msg.mes=body;
  assert.equal(progress(),change.change);
  msg.mes='她扔掉手册。'; selectReplyBody(msg);
  assert.equal(progress(),undefined);
  msg.mes=body;selectReplyBody(msg);
  assert.equal(progress(),change.change);
  control(chat,'undo');assert.equal(progress(),undefined);
  control(chat,'redo');assert.equal(progress(),change.change);
  chat.pop(); assert.equal(progress(),undefined);
  chat[1].mes='无关紧要的事。';
  assert.equal(replay(chat).echoes.records.size,0);
});

test('旧档只用实际有效小结，没有原话不假造，开新章不继承棋盘仍可以回响',()=>{
  const chat=start();
  turn(chat,verdict('stay'),'聊过开店。',{flags:[],recap:'菲碧和我聊过开店'});
  const before=structuredClone(chat);
  const [record]=replay(chat).echoes.records.values();
  assert.match(echoSummary(record),/旧摘要.*聊过开店/);
  assert.doesNotMatch(echoSummary(record),/明天再说|「/);
  assert.deepEqual(chat,before);
  control(chat,'finish');
  control(chat,'start',{board:fixture()});
  assert.equal(replay(chat).echoes.records.size,1);
  assert.equal(replay(chat).echoes.facts.size,0);
});

test('补收限定已显示的近期原句、版本和分支，关掉近期或截断时略过，不重复、不补开旧出口',()=>{
  const chat=[{is_user:true,mes:joke.quote},{mes:'菲碧听见了，但只笑了笑。',swipe_id:0}];
  assert.deepEqual(recentSources({chat},{...DEFAULTS,recent:0},replay(chat)),[]);
  assert.deepEqual(collectRecent([joke],recentSources({chat},{...DEFAULTS,chars:5},replay(chat))),[]);
  const rows=recollect(chat);
  assert.equal(rows.length,1);
  control(chat,'start',{board:fixture(),recollections:rows});
  turn(chat,verdict('stay'),'今天平安无事。',null,{recollections:rows});
  assert.equal(replay(chat).echoes.records.size,1);
  assert.equal(replay(chat).board.edges.length,fixture().edges.length);
  chat[0].mes='不要开店。';
  assert.equal(replay(chat).echoes.records.size,0);
  chat[0].mes=joke.quote;
  assert.equal(replay(chat).echoes.records.size,1);
  chat.shift();
  assert.equal(replay(chat).echoes.records.size,0);
});

function chapter(layers=7, hasMap=true) {
  const steps = Array.from({length:layers-1},(_,i)=>node('step'+i,i,'story','码头'+i));
  const ends = Array.from({length:4},(_,i)=>node('end'+i,layers-1,'ending','旧终点'+i,i));
  const raw={...fixture(),currentNodeId:'step0',nodes:Object.fromEntries([...steps,...ends].map(n=>[n.id,n])),
    edges:[...steps.slice(1).map((n,i)=>edge(steps[i].id,n.id)),...ends.map(n=>edge(steps.at(-1).id,n.id))],
    endingNodeIds:ends.map(n=>n.id)};
  const goals=Array.from({length:layers<8?3:4},(_,i)=>({name:'老目标'+i,goal:'原成果'+i}));
  raw.achievements=makeBook(raw,Object.fromEntries(ends.map(n=>[n.id,{achievements:goals}])));
  const chat=start(raw);
  turn(chat,verdict('stay'),promise.quote,fact('过去的约定',[promise]));
  for(let i=1;i<steps.length;i++){
    const text = i===2?'我救下了领航员。':i===4 && hasMap?'我拿到了可用海图。':'到达第'+(i+1)+'层。';
    const data=fact(text);
    if (i===2) data.achievements={updates:[{id:'end0.2',level:2,reason:'救下了领航员'}]};
    const children = i===steps.length-1 ? ends : [steps[i+1]];
    turn(chat,verdict('align',{target:steps[i].id,recap:text,details:children.map(n=>detail(n.id))}),text,data);
  }
  return chat;
}

async function settleOpportunity(chat, proposed=offer(), text=ship) {
  const msg=turn(chat,verdict('stay'),text,null,{echoId:'s1_0'});
  const s=replay(chat);
  const director={settleReply:async (_b,body,_signal,_coop,opts)=>{
    assert.equal(body,text);
    assert.equal(opts.memory.quote,promise.quote);
    return {...fact('菲碧出现在码头'),echo:proposed};
  }};
  const {record}=await settleText({chat,index:chat.length-1,board:s.board,base:s.revision,
    director,signal:new AbortController().signal,text,current:()=>true});
  append(msg,{kind:'settle',id:'check'+chat.length,base:s.revision,text,...record},true);
  return msg;
}

const scores=b=>b.achievements.items.filter(i=>i.end===b.endingNodeIds[4]).map(i=>i.level*i.max/2);
for(const hasMap of [true,false]) test('七层副本第五终点独立补记，原出口、目标和分数不变 · '+(hasMap?'60分':'仅30分'),async()=>{
  const chat=chapter(7,hasMap), before=replay(chat).board;
  const msg=await settleOpportunity(chat);
  const s=replay(chat), b=s.board;
  assert.equal(b.currentNodeId,'step5');
  assert.equal(b.status,'active');
  assert.equal(b.outcome,undefined);
  assert.equal(b.endingNodeIds.length,5);
  assert.equal(validateBoardGraph(b),true);
  assert.deepEqual(routes(b).slice(0,4),routes(before));
  assert.deepEqual(b.achievements.items.slice(0,12),before.achievements.items);
  assert.deepEqual(scores(b),[0,30,hasMap?30:0]);
  assert.deepEqual(b.achievements.log.slice(1).map(r=>r.floor),hasMap?[4,6]:[4]);
  const target=b.endingNodeIds[4], card=presentation(b,b.nodes[target]);
  assert.equal(card.title,'终点5');
  assert.ok(!JSON.stringify(card).includes(exit().title));
  assert.ok(!buildPrompt(b,DEFAULTS).includes(exit().title));
  assert.ok(routes(b).some(e=>e.to===target && e.actionTitle==='靠近打暗号的船'));
  assert.equal(s.echoes.records.get('s1_0').last.level,'fate');
  assert.equal(s.echoes.records.get('s1_0').last.quote,offer().quote);
  const arrive = target=>transition(b,verdict('align',{target,recap:'出发',outcome:endingOutcome(),
    achievements:{core:'failed',coreReason:'封锁线未能突破。'}}));
  assert.equal(arrive('end0').outcome.score.total,30);
  const lost=arrive(target);
  assert.equal(lost.outcome.score.total,hasMap?60:30);
  assert.equal(lost.outcome.tone,'turbulent');
  assert.ok(!lost.outcome.score.comeback);
  const won=transition(b,verdict('align',{target,recap:'安全出海',outcome:endingOutcome(),achievements:{
    core:'holding',coreReason:'已经安全出海',updates:[{id:target+'.1',level:2,reason:'驶出封锁线',finalAction:true}]}}));
  assert.equal(won.outcome.score.total,hasMap?100:70);
  assert.equal(won.outcome.score.complete,true);
  assert.deepEqual(replay(chat).board,b);
  assert.deepEqual(replay(structuredClone(chat)).board,b);
  const saved=metadata(msg).ops.at(-1);
  append(msg,{...saved,id:'judgedAgain'},true);
  assert.deepEqual(scores(replay(chat).board),scores(b));
  assert.equal(replay(chat).board.achievements.log.length,b.achievements.log.length);
});

test('开局仍限四个终点，无法用 echo 来源绕开；长篇普通目标各20，跨楼同一引文只奖励一次',async()=>{
  const chat=chapter(8);
  const proposal=offer();
  proposal.exit.goals.push({name:'航路',goal:'确定方向',level:2,floor:4,quote:'救下了领航员'});
  await settleOpportunity(chat,proposal);
  const {board}=replay(chat);
  assert.deepEqual(scores(board),[0,20,20,0]);
  const original=structuredClone(metadata(chat[0]).ops[0].board);
  const end=board.endingNodeIds[4];
  original.endingNodeIds.push(end);
  original.nodes[end]=board.nodes[end];
  original.edges.push(board.edges.at(-1));
  assert.throws(()=>prepareBoard(original),/终点数量/);
});

test('一楼两件独立成果分开计，部分成果按比例，旧约、失效来源和接应本身零分',async()=>{
  const chat=chapter();
  const p=offer();
  const text=ship+'此前同行者救下了领航员，同时拿到了可用海图。';
  p.exit.goals[1].floor=0; p.exit.goals[1].level=1;
  p.exit.goals[2].floor=0;
  await settleOpportunity(chat,p,text);
  assert.deepEqual(scores(replay(chat).board),[0,15,30]);
  const invalid=chapter(), fake=offer();
  Object.assign(fake.exit.goals[1],{floor:100,quote:promise.quote});
  Object.assign(fake.exit.goals[2],{floor:0,quote:fake.exit.ready});
  await settleOpportunity(invalid,fake);
  assert.deepEqual(scores(replay(invalid).board),[0,0,0]);
});

test('接应船只在当前 Swipe 生效，编辑、撤销、重做、删楼使出口和成就一起变化',async()=>{
  const chat=chapter(), msg=await settleOpportunity(chat);
  const size=()=>replay(chat).board.endingNodeIds.length;
  msg.swipe_id=1;msg.swipes.push('只见灯光。');msg.mes=msg.swipes[1];msg.swipe_info.push({});
  assert.equal(size(),4);
  msg.swipe_id=0;msg.mes=ship;
  assert.equal(size(),5);
  msg.mes='船不见了。';selectReplyBody(msg);
  assert.equal(size(),4);
  msg.mes=ship;selectReplyBody(msg);
  assert.equal(size(),5);
  control(chat,'undo');assert.equal(size(),4);
  control(chat,'redo');assert.deepEqual(scores(replay(chat).board),[0,30,30]);
  chat.pop();assert.equal(size(),4);
  assert.equal(replay(chat).echoes.records.get('s1_0').last,undefined);
});

test('只有灯光、接应过期、意图不明或无独立目标，保留叙事，不添加终点',async()=>{
  for (const patch of [{ready:'本楼没有的船只'}, {canAct:false}, {cause:''},{goals:[]},{ready:offer().quote}]) {
    const chat=chapter(), p=offer();
    Object.assign(p.exit,patch);
    await settleOpportunity(chat,p,patch.ready==='本楼没有的船只'?'远处，菲碧让灯闪了三下。':ship);
    const s=replay(chat);
    assert.equal(s.board.endingNodeIds.length,4);
    assert.equal(s.echoes.records.get('s1_0').last.level,'fate');
  }
  const chat=chapter(),b=replay(chat).board;
  const complete=transition(b,verdict('align',{target:'end0',recap:'到达',outcome:endingOutcome()}));
  assert.equal(verifyEcho(offer(),replay(chat).echoes.records.get('s1_0'),complete,new Map(),ship).exit,undefined);
});

test('中段可选支路只接回现有普通下游，不穿过隐藏锁，不自动移动，剧情回响不改棋盘',async()=>{
  const chat=start();
  turn(chat,verdict('stay'),promise.quote,fact('往事',[promise]));
  const p=offer();
  Object.assign(p.exit,{kind:'branch',join:'gate',joinTitle:'跟随船夫',joinPrompt:'我跟上船夫。'});
  await settleOpportunity(chat,p);
  const {board}=replay(chat), branch=routes(board).at(-1);
  assert.equal(board.currentNodeId,'dock');
  assert.equal(routes(board).length,4);
  assert.equal(board.nodes[branch.to].type,'wildcard');
  assert.ok(validateBoardGraph(board));
  const entered=transition(board,verdict('align',{target:branch.to,recap:'登上小船',details:[detail('gate')]}));
  assert.deepEqual(routes(entered).map(e=>e.to),['gate']);
  assert.equal(entered.edges.find(e=>e.to==='cove').conditionFlag,'key');
  const q=offer(); q.level='plot';
  assert.equal(verifyEcho(q,replay(chat).echoes.records.get('s1_0'),board,new Map(),ship),undefined);
  assert.equal(verifyEcho(q,{...promise,id:'p'},board,new Map(),ship).exit,undefined);
});

function game(chat, mode='smart', reply, stats, config={}) {
  const ctx={chat,chatId:'echo-tests'};
  const settings=()=>({...DEFAULTS,judgeMode:mode,...config});
  const calls=[], errors=[];
  let prompt='';
  const director=createDirector(()=>ctx,settings,async (_ctx,_settings,p)=>{
    calls.push(p); return reply(p,calls.length);
  },stats);
  const engine=createEngine({context:()=>ctx,settings,director,inject:p=>{prompt=p;},
    save:async()=>true,changed(){},onError:e=>{throw e;},onSettlementError:e=>errors.push(e.message)});
  async function send(input) {
    chat.push({is_user:true,mes:input});
    await engine.intercept('normal');
    return prompt;
  }
  async function receive(body,partial=false) {
    const msg={mes:body,swipe_id:0,swipe_info:[{}],swipes:[body]};
    chat.push(msg);
    if (partial) ctx.streamingProcessor={messageId:chat.length-1,isStopped:true};
    await engine.received(chat.length-1,'normal'); await tick();
    assert.deepEqual(errors,[]);
    return msg;
  }
  return {ctx,calls,engine,director,send,receive,errors,prompt:()=>prompt};
}

for(const mode of ['minimal','smart','precise']) test(mode+' 实际导演与拦截器对照，无候选、采用和放弃候选维持相同请求数',async()=>{
  const counts=[];
  for(const action of ['none','choose','ignore']) {
    const chat=action==='none'?start():bakery();
    const g=game(chat,mode,(_,i)=>i===1 ? {...verdict('stay'),echoPick:action==='ignore'?null:1} :
      {...fact('看了告示'),echo:{level:'feeling',quote:'她在店铺招租告示前停步',change:'留意了一处新铺面'}});
    const prompt=await g.send(work);
    assert.equal(g.calls.length,1);
    assert.equal(g.calls[0].includes('【往事候选'),action!=='none');
    assert.equal(prompt.includes('店名就叫明天再说'),action==='choose');
    const response='她在店铺招租告示前停步。你仍可继续采购。';
    const msg=await g.receive(response);
    assert.equal(msg.mes,response);
    assert.equal(Boolean(replay(chat).echoes.records.get('s2_0')?.last),mode!=='minimal' && action==='choose');
    assert.equal(routes(replay(chat).board).length,3);
    counts.push(g.calls.length);
  }
  const expected=mode==='minimal'?1:2;
  assert.deepEqual(counts,[expected,expected,expected]);
});

test('智能本地判路只调用原有一次结算，正文能忽略往事，中断不落盘',async()=>{
  for(const interrupt of [true,false]) {
    const chat=bakery();
    const g=game(chat,'smart',()=>({...fact('经过钟楼'),details:[detail('gate')],
      choices:[{id:'watch_gate',actionTitle:'去闸门',actionPrompt:'我去闸门。'}]}));
    const card=routes(replay(chat).board)[0];
    g.engine.select(card);
    const prompt=await g.send('菲碧，去钟楼门口看面包店。');
    assert.match(prompt,/店名就叫明天再说/);
    assert.equal(g.calls.length,0);
    await g.receive('我们径直去了钟楼。',interrupt);
    assert.equal(g.calls.length,interrupt?0:1);
    assert.equal(replay(chat).echoes.records.get('s2_0').last,undefined);
    assert.equal(replay(chat).board.currentNodeId,interrupt?'dock':'watch');
  }
});

test('极简模式发前选中旧约不多请求，补结算才增加第五终点，不补则后续只能补收回忆',async()=>{
  for (const manual of [true,false]) {
    const chat=chapter();
    const g=game(chat,'minimal',(p,i)=>i===1?{...verdict('stay'),echoPick:1}:manual?
      {...fact('备好的接应船已经靠岸'),echo:offer()}:
      {...verdict('stay'),echoPick:null,recollections:[{...promise,quote:'备好的接应船已经靠岸',fact:'船到了'}],echo:offer()});
    const prompt=await g.send('菲碧，封港了，你在哪里？');
    assert.match(prompt,/封港时我们一起走/);
    const msg=await g.receive(ship);
    assert.equal(g.calls.length,1);
    const state=replay(chat);
    assert.equal(state.board.endingNodeIds.length,4);
    if (manual) {
      const resolved=await settleText({chat,index:chat.length-1,user:chat.at(-2),text:ship,
        base:state.revision,board:state.board,director:g.director,current:()=>true,signal:new AbortController().signal});
      append(msg,{kind:'settle',id:'manual',base:state.revision,text:ship,...resolved.record},true);
      assert.match(g.calls[1],/核对本楼回响/);
      assert.match(g.calls[1],/4楼 我救下了领航员/);
      assert.deepEqual(scores(replay(chat).board),[0,30,30]);
    } else {
      await g.send('不理会它，沿原路继续。');
      await g.receive('门口仍有卫兵。');
      assert.equal(replay(chat).board.endingNodeIds.length,4);
      assert.ok([...replay(chat).echoes.records.values()].some(m=>m.fact==='船到了'));
    }
    assert.equal(g.calls.length,2);
  }
});

test('判路与开局都可从可见旧楼补收，不额外调用，不继承章节也能选择往事',async()=>{
  for (const opening of [false,true]) {
    const chat=bakery();
    if (opening) control(chat,'finish');
    chat.push({is_user:true,mes:'先等一下。'},{mes:promise.quote});
    const g=game(chat,'minimal',p=>({...opening?chapterAnswer(p):verdict('stay'),recollections:[promise]}));
    if (opening) {
      const snapshot=replay(chat);
      let rows;
      const board=await g.director.start({theme:'菲碧退伍后想找一间面包店',layers:5,endings:2},new AbortController().signal,
        {snapshot,collect:r=>{rows=r;}});
      control(chat,'start',{board,recollections:rows});
      assert.match(g.calls[0],/店名就叫明天再说/);
      assert.doesNotMatch(g.calls[0],/【上一章结局与跨章遗留】/);
    } else {
      await g.send('时间到了。');
      await g.receive('街上空荡荡。');
    }
    assert.equal(g.calls.length,1);
    assert.match(g.calls[0],/recollections/);
    assert.equal(replay(chat).echoes.records.size,2);
  }
});

test('独立番外和正篇的同名角色分开，结束后不能从近期对话补收番外原句',()=>{
  const chat=bakery();
  control(chat,'finish');
  control(chat,'start',{board:{...fixture(),genre:'reverie',adultMode:'focus',sideStory:true}});
  assert.equal(replay(chat).echoes.records.size,0);
  turn(chat,verdict('stay'),promise.quote,fact('约好一起走',[promise]));
  const side=replay(chat);
  assert.equal(side.echoes.records.size,1);
  assert.equal([...side.echoes.records.values()][0].quote,promise.quote);
  chat.push({mes:'番外船票已经寄出'});
  control(chat,'finish');
  const main=replay(chat);
  assert.equal(main.echoes.records.size,1);
  assert.equal([...main.echoes.records.values()][0].quote,joke.quote);
  assert.equal(collectRecent([{...promise,quote:'番外船票已经寄出'}],recentSources({chat},DEFAULTS,main,true)).length,0);
});

test('同一往事从暗示到行动，生成中断、重新生成、续写均按实际正文更新',async()=>{
  const chat=bakery();
  const g=game(chat,'precise',p=>{
    if(!p.includes('以下是待提取事实的正文')) return {...verdict('stay'),echoPick:1};
    if(p.includes('她询问烤炉价格')) return {...fact('打听烤炉价格'),echo:{level:'plot',quote:'她询问烤炉价格',change:'询问置办烤炉的成本'}};
    return {...fact('留意店铺'),echo:{level:'feeling',quote:'在告示前停步',change:'留意招租告示'}};
  });
  await g.send(work);
  const msg=await g.receive('她在告示前停步。');
  const latest=()=>replay(chat).echoes.records.get('s2_0')?.last;
  assert.equal(latest().level,'feeling');
  await g.engine.intercept('regenerate');
  assert.match(g.prompt(),/店名就叫明天再说/);
  msg.mes='她径直走开。';
  await g.engine.received(chat.length-1,'regenerate'); await tick();
  assert.equal(latest(),undefined);
  await g.engine.intercept('continue');
  msg.mes+='临走前，她询问烤炉价格。';
  await g.engine.received(chat.length-1,'appendFinal');await tick();
  assert.deepEqual(g.errors,[]);
  assert.equal(latest().level,'plot');
  assert.equal(latest().change,'询问置办烤炉的成本');
});

test('撤销保留聊天文字，但不能在下次判路从已撤销楼层补收素材',()=>{
  const chat=start();
  turn(chat,advance(),promise.quote,null,{postDisabled:true});
  const extract=()=>collectRecent([promise],recentSources({chat},DEFAULTS,replay(chat)));
  assert.equal(extract().length,1);
  control(chat,'undo');
  assert.equal(extract().length,0);
  control(chat,'redo');
  assert.equal(extract().length,1);
});

test('回响补收不重复，后来相同的正文不会倒过来抹掉已核对的来源',()=>{
  const chat=start();
  chat.push({mes:promise.quote});
  const recollections=collectRecent([promise],recentSources({chat},DEFAULTS,replay(chat)));
  turn(chat,verdict('stay'),'甲板上空无一人。',null,{recollections});
  assert.equal(replay(chat).echoes.records.size,1);
  assert.equal(collectRecent([promise],recentSources({chat},DEFAULTS,replay(chat))).length,0);
  chat.push({mes:promise.quote});
  assert.equal(replay(chat).echoes.records.size,1);
});

test('同章旧约和跨章小结不加分，原始来源不再成立时出口一并撤回',async()=>{
  const chat=chapter();
  const p=offer();
  Object.assign(p.exit.goals[1],{floor:2,quote:promise.quote});
  await settleOpportunity(chat,p);
  assert.deepEqual(scores(replay(chat).board),[0,0,30]);
  const source=chat[1];
  source.mes='没有这段约定。';selectReplyBody(source);
  assert.equal(replay(chat).board.endingNodeIds.length,4);
  source.mes=promise.quote;selectReplyBody(source);
  assert.deepEqual(scores(replay(chat).board),[0,0,30]);

  const old=start();
  turn(old,verdict('stay'),promise.quote,fact('我救下了领航员。',[promise]));
  control(old,'finish');
  control(old,'start',{board:metadata(chat[0]).ops[0].board});
  for(let i=1;i<=5;i++){
    const children=i<5?['step'+(i+1)]:['end0','end1','end2','end3'];
    turn(old,verdict('align',{target:'step'+i,recap:'到达',details:children.map(detail)}),'风平浪静。',fact('风平浪静。'));
  }
  const proposal=offer();
  Object.assign(proposal.exit.goals[1],{floor:2,quote:'救下了领航员'});
  await settleOpportunity(old,proposal);
  assert.deepEqual(scores(replay(old).board),[0,0,0]);
});

test('第五终点出现后仍能自由判路和重绘，旧进度只保留一份，撤销可回到第五终点',async()=>{
  const chat=chapter();
  await settleOpportunity(chat);
  let calls=0;
  const director=createDirector(()=>({chat}),()=>DEFAULTS,async (_ctx,_s,p)=>{
    calls++;
    const map=promptSkeleton(p,'重绘候选：');
    assert.equal(map.endingNodeIds.length,4);
    return verdict('replan',{audit:{stage:false,goal:true,bottleneck:true},recap:'迁往新港',
      replacement:writeSkeleton(map,false)});
  });
  const prev=replay(chat).board;
  const updated=await director.decide(prev,'港口已经被摧毁，马上离开。');
  turn(chat,updated,'我们撤离了。',fact('撤离'));
  const redrawn=replay(chat).board;
  assert.equal(redrawn.endingNodeIds.length,4);
  assert.equal(redrawn.achievements.log.length,prev.achievements.log.length);
  assert.equal(redrawn.achievements.items.filter(i=>i.end===prev.endingNodeIds[4]).length,2);
  control(chat,'undo');
  assert.deepEqual(scores(replay(chat).board),[0,30,30]);
  control(chat,'redo');
  assert.deepEqual(replay(chat).board,redrawn);
  assert.equal(calls,1);
});

test('同一往事能再次有新进展，只有旧表述时不重复记账，实际选择以本楼新信息为准',()=>{
  const chat=bakery();
  const id='s2_0';
  const seen=()=>replay(chat).echoes.records.get(id);
  for(const [level,quote,change] of [['feeling','她悄悄收起烘焙手册','收起手册'],['plot','她向店主打听烤炉租金','打听成本']]){
    const echo=verifyEcho({level,quote,change},seen(),null,null,quote);
    assert.ok(echo);
    turn(chat,verdict('stay'),quote,{...fact(change),echo});
    assert.equal(seen().last.change,change);
    assert.equal(replay(chat).echoes.records.size,1);
  }
  assert.match(echoSummary(seen()),/打听成本/);
  chat.pop();
  assert.equal(seen().last.change,'收起手册');
});

test('支路未指定汇合点、指向隐藏终点或无法接回时，只保留互动，不污染存档',async()=>{
  for(const join of [undefined,'cove','不存在']) {
    const chat=start();
    turn(chat,verdict('stay'),promise.quote,fact('往事',[promise]));
    const proposal=offer();
    Object.assign(proposal.exit,{kind:'branch',join,joinTitle:'开船',joinPrompt:'我跟上船夫。'});
    const reply=await settleOpportunity(chat,proposal);
    const {board,echoes}=replay(chat);
    assert.equal(routes(board).length,3);
    assert.equal(echoes.records.get('s1_0').last.change,offer().change);
    assert.equal(metadata(reply).ops.at(-1).result.echo.exit,undefined);
    assert.equal(board.flags.length,0);
  }
});

test('新增可选出口与现有行动重复时保留原图；新成就不可绕过本楼的旧目标可见性检查',async()=>{
  const chat=chapter(), p=offer();
  p.exit.actionPrompt=routes(replay(chat).board)[0].actionPrompt;
  const msg=await settleOpportunity(chat,p);
  assert.equal(replay(chat).board.endingNodeIds.length,4);
  assert.equal(metadata(msg).ops.at(-1).result.echo.exit,undefined);
  chat.pop();
  const g=game(chat,'precise',(_,i)=>i===1?{...verdict('stay'),echoPick:1}:{
    ...fact('接应船到了。'),echo:offer(),achievements:{updates:[
      {id:'echo_0_6_4.1',level:2,reason:'解锁'},
      {id:'end2.1',level:1,reason:'原路线准备已做了一半'},
    ]},
  });
  await g.send('菲碧，封港以后怎么走？');
  await g.receive(ship);
  const b=replay(chat).board;
  assert.equal(g.calls.length,2);
  assert.equal(b.endingNodeIds[4],'echo_0_6_4');
  assert.deepEqual(scores(b),[0,30,30]);
  assert.equal(b.achievements.items.find(i=>i.id==='end2.1').level,1);
});

test('同一个灯号不能兼作回响与现实条件，标点、截短和交叉摘录都不能开路', async () => {
  const text = '码头上菲碧让灯闪了三下。';
  for (const ready of ['菲碧让灯闪了三下。','让灯闪了三下','码头上菲碧让灯闪了']) {
    const chat=chapter(), p=offer();
    p.exit.ready=ready;
    const msg=await settleOpportunity(chat,p,text);
    const echo=metadata(msg).ops.at(-1).result.echo;
    assert.equal(echo.quote,'菲碧让灯闪了三下');
    assert.equal(echo.exit,undefined,ready);
    assert.equal(replay(chat).board.endingNodeIds.length,4);
  }
});

test('第五终点不为加了标点的接应和旧约计分，仍保留可选出口', async () => {
  const chat=chapter(), p=offer();
  Object.assign(p.exit.goals[1],{floor:0,quote:'接应船已经靠岸。'});
  Object.assign(p.exit.goals[2],{floor:0,quote:'港时我们一起走。'});
  await settleOpportunity(chat,p,ship+'封港时我们一起走。');
  assert.deepEqual(scores(replay(chat).board),[0,0,0]);
});

test('同次营救交叉摘录只算一份，独立成果仍能同楼计分', async () => {
  for (const [proof,want] of [['救起受伤的领航员',0],['从水中捞回海图',30]]) {
    const chat=chapter(), p=offer();
    Object.assign(p.exit.goals[1],{floor:0,quote:'从水中救起受伤的'});
    Object.assign(p.exit.goals[2],{floor:0,quote:proof});
    await settleOpportunity(chat,p,ship+'我从水中救起受伤的领航员，又从水中捞回海图。');
    assert.deepEqual(scores(replay(chat).board),[0,30,want]);
  }
});

test('诊断区分未采纳出口的原因，保留叙事，不写入存档且不额外请求',async()=>{
  for (const [change,reason] of [
    [e=>{e.ready='让灯闪了三下';},/引文/],
    [e=>{e.goals[2].name=e.goals[1].name;},/目标/],
    [e=>{e.title='场景end0';},/重复/],
    [()=>{},null],
  ]) {
    const chat=chapter(), p=offer(), stats=createPromptStats();
    change(p.exit);
    const g=game(chat,'precise',(_,i)=>i===1?{...verdict('stay'),echoPick:1}:{...fact('见到接应船'),echo:p},stats);
    await g.send('菲碧，封港以后怎么走？');
    const msg=await g.receive(ship);
    const row=stats.read()[0], op=metadata(msg).ops.at(-1);
    assert.equal(g.calls.length,2);
    assert.equal(row.fields.echo,'已返回');
    if (reason) assert.match(row.review?.exit ?? '',reason);
    else assert.equal(row.review?.exit,undefined);
    assert.equal(Boolean(op.result.echo.exit),!reason);
    assert.ok(!Object.hasOwn(op.result,'review'));
    assert.doesNotMatch(JSON.stringify(stats.read()),/菲碧|接应船|旧终点/);
  }
});

test('明确的信物能在省略人名时唤起旧约，普通物件、同名、失效剧本不能单独触发',()=>{
  const item={...promise,id:'key',floor:1,fact:'林澈托我保管铜制星形钥匙',quote:'下次带上铜制星形钥匙',knows:['林澈'],topics:['钥匙']};
  const s=replay(start());
  s.echoes.records.set('key',item);
  const pick=(line,scene)=>selectEchoes(s,line,scene,100);
  assert.deepEqual(pick('我把铜制星形钥匙还给她。'),[item]);
  assert.deepEqual(pick('我把钥匙还给她。'),[]);
  assert.deepEqual(pick('我把钥匙还给她。',{script:'林澈坐在窗前。'}),[item]);
  assert.deepEqual(pick('我把钥匙还给她。',{script:'林澈坐在窗前。',sceneCorrected:true}),[]);
  assert.deepEqual(pick('我把钥匙还给她。',{script:'林澈坐在窗前。',type:'mystery'}),[]);
  assert.deepEqual(pick('林澈。'),[]);
  s.echoes.records.set('friend',{...item,id:'friend',knows:['小安']});
  assert.equal(pick('小安，铜制星形钥匙还你。')[0].id,'friend');
});

test('旧档话题支持跨题材联想，没点名的弱关联不推给陌生人',()=>{
  for (const [fact,input] of [
    ['许诺陪我熬过高考','我明早就要进考场了。'],
    ['答应帮我调查命案','现场找到了新的物证。'],
    ['还欠我一次道歉','你愿意和解吗？'],
  ]) {
    const s=replay(start());
    const item={id:'old',floor:1,legacy:true,fact,knows:['林澈'],topics:[]};
    s.echoes.records.set('old',item);
    assert.deepEqual(selectEchoes(s,'林澈，'+input,null,500),[item]);
    assert.deepEqual(selectEchoes(s,'路过的行人说，'+input,null,500),[]);
  }
});

test('近期可见对话只辅助辨认知情人，关掉近期、无当前线索或番外不能带出旧事',async()=>{
  for(const [recent,input,side,expected] of [[8,'说起烘焙。',false,true],[0,'说起烘焙。',false,false],
    [8,'请喝水。',false,false],[8,'说起烘焙。',true,false]]) {
    const chat=bakery();
    if(side) {
      chat.push({mes:'天亮了。'},{mes:'钟声响了。'});
      control(chat,'finish');
      control(chat,'start',{board:{...fixture(),genre:'reverie',adultMode:'focus',sideStory:true}});
    }
    chat.push({mes:'菲碧推门走了进来。'});
    if(side) {
      control(chat,'finish');
      control(chat,'start',{board:fixture()});
    }
    const g=game(chat,'precise',()=>({...verdict('stay'),echoPick:1}),undefined,{recent});
    await g.send(input);
    assert.equal(g.calls.length,1);
    assert.equal(g.calls[0].includes('【往事候选'),expected);
    assert.equal(g.prompt().includes('店名就叫明天再说'),expected);
  }
});

test('前句结尾与后句开头复用同一人名，独立原句仍能开路与分别计分',async()=>{
  const chat=chapter(), p=offer();
  p.quote='菲碧叫老船长';
  p.exit.ready='老船长把船靠岸';
  Object.assign(p.exit.goals[1],{floor:0,quote:'找到领航员'});
  Object.assign(p.exit.goals[2],{floor:0,quote:'领航员递来海图'});
  await settleOpportunity(chat,p,'菲碧叫老船长，老船长把船靠岸。我找到领航员，领航员递来海图。');
  assert.deepEqual(scores(replay(chat).board),[0,30,30]);
});

test('好感补判不抢占同楼主结算的回响拒绝原因',async t=>{
  const chat=chapter(), stats=createPromptStats(), p=offer();
  p.exit.goals[1].goal=p.exit.goals[2].goal;
  control(chat,'coop',{action:{type:'add',id:'watcher',name:'守卫',notes:'',rankPlan:4,initialAffinity:1,createdAt:'2026-01-01'}});
  const g=game(chat,'precise',(_,i)=>i===1?{...verdict('stay'),echoPick:1}:i===2?
    {...fact('接应'),echo:p}:{coopAffinity:[]},stats);
  await g.send('菲碧，封港以后怎么走？');
  await g.receive(ship);
  const [repair,original]=stats.read();
  assert.equal(g.calls.length,3);
  assert.equal(repair.label,'结算 · 好感补判');
  assert.equal(repair.review,undefined);
  assert.match(original.review.exit,/目标/);
  const {body,find}=installDOM(t);
  renderSettings(body,{...DEFAULTS},{save:assert.fail,promptStats:stats.read},'上下文');
  const panel=find(n=>n.className==='sg-prompt-stats');
  panel.open=true;
  panel.dispatchEvent(new Event('toggle'));
  assert.ok(find(n=>n.textContent?.includes('回响出口未采纳') && n.textContent.includes(original.review.exit)));
});

test('重复短句另有独立出处时不受先后顺序影响，整句复述仍只算一个依据',async()=>{
  const joined='海灯亮起时渡船靠岸。', other='对岸的另一盏海灯亮起。';
  for(const [body,count] of [[joined,4],[joined+other,5],[other+joined,5],[joined+joined,4]]){
    const chat=chapter(), p=offer();
    p.quote='海灯亮起';
    p.exit.ready='灯亮起时渡船靠岸';
    await settleOpportunity(chat,p,body);
    assert.equal(replay(chat).board.endingNodeIds.length,count,body);
  }
});
