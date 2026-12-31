import test from 'node:test';
import assert from 'node:assert/strict';
import { outgoing, prepareBoard, routes } from '../src/board.js';
import { createDirector } from '../src/director.js';
import { transition } from '../src/transitions.js';
import { DEFAULTS } from '../src/types.js';
import { createPromptStats } from '../src/prompt-stats.js';
import { buildPrompt, proseSections } from '../src/prompt.js';
import { readProsePreferences } from '../src/prompt-worldbook.js';
import { echoPrompt } from '../src/echoes.js';
import { renderSettings } from '../src/ui-settings.js';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay } from '../src/state.js';
import { installDOM } from './dom-fixture.js';
import { advance, afterOpening, audit, detail, endingOutcome, fixture, verdict } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';

function capture() {
  const m = { calls: [], answer: chapterAnswer };
  m.director = createDirector(() => ({chat:[]}), () => DEFAULTS, async (_, __, p) => {
    m.calls.push(p);
    return m.answer(p);
  });
  return m;
}

test('20 层自由判路保留所有可走的编号和条件，远景与重绘图压缩，跳格一次完成', async () => {
  const m = capture();
  const b = afterOpening(await m.director.start({ layers:20, endings:4, seed:42 }));
  const far = Object.values(b.nodes).find(n => n.layer === 13);
  far.title = '雾中旧灯塔';
  m.answer = p => {
    const map = promptSkeleton(p, '棋盘：');
    assert.deepEqual(Object.keys(map.nodes), Object.keys(b.nodes));
    assert.deepEqual(map.nodes[far.id], [far.layer, far.col, far.type, far.title]);
    assert.equal(map.nodes[b.currentNodeId].script, b.nodes[b.currentNodeId].script);
    assert.equal(map.edges.length, b.edges.length);
    for (const [i, e] of b.edges.entries()) {
      const row = map.edges[i];
      assert.deepEqual(Array.isArray(row) ? row.slice(0, 3) : [row.id,row.from,row.to], [e.id,e.from,e.to]);
      if (e.conditionFlag) assert.equal(row.conditionFlag, e.conditionFlag);
    }
    assert.ok(JSON.stringify(map).length < 8500);
    const redraw = promptSkeleton(p, '重绘候选：');
    assert.ok(redraw.nodes.length > 40);
    assert.ok(redraw.edges.every(e => redraw.nodes.some(n => n.id === e.to)));
    assert.equal(redraw.nodes.find(n => n.hiddenEnding).unlockHint, Object.values(b.nodes).find(n => n.hiddenEnding).unlockHint);
    const children = outgoing(b, far.id);
    return { route:'skip', audit:true, target:far.id, recap:'绕开暗礁', entryModifier:'乘船抵达',
      details:[detail(far.id), ...children.map(e => detail(e.to))],
      choices:children.map(({id}) => ({id,actionTitle:'上岸',actionPrompt:'我走上岸。'})) };
  };
  const move = await m.director.decide(b, '乘船直达旧灯塔');
  assert.equal(transition(b, move).currentNodeId, far.id);
  assert.equal(m.calls.length, 2);
});

test('精简判路只补本地确定的字段，保留锚点审查、旧格式和严格回放', async () => {
  const m = capture(), b = prepareBoard(fixture());
  m.answer = () => ({route:'stay', audit:true});
  const stay = await m.director.decide(b, '先聊聊');
  assert.deepEqual(stay, verdict('stay'));
  assert.throws(() => transition(b, m.answer()));
  assert.deepEqual(JSON.parse(m.calls[0].split('\n').find(l => l.startsWith('{"route":"stay"'))), m.answer());
  m.answer = () => ({route:'stay'});
  await assert.rejects(m.director.decide(b, '先聊聊'), /audit/);
  m.answer = () => ({route:'stay', audit:{...audit, stage:false}});
  await assert.rejects(m.director.decide(b, '先聊聊'), /锚点冲突/);
  m.answer = () => ({route:'stay', audit:true});
  await assert.rejects(m.director.decide(b, '先聊聊', null, false, undefined, '已取得铜钥匙'), /flags/);
  m.answer = () => ({route:'align', recap:'辞别渡客。', details:[detail('gate')],
    choices:[{id:'watch_gate',actionTitle:'入闸',actionPrompt:'我推门入闸。'}]});
  const locked = await m.director.decide(b, '去钟楼', routes(b)[0]);
  assert.equal(locked.target, 'watch');
  assert.deepEqual(locked.audit, audit);
  assert.equal(transition(b, locked).currentNodeId, 'watch');
  assert.equal(m.calls.length, 5);
});

test('奇招可只写新格剧本和去向，程序分配编号及固定拓扑，重绘仍由锚点断裂触发', async () => {
  const m = capture(), b = prepareBoard(fixture());
  const {id, ...node} = detail('酒车');
  m.answer = () => ({route:'wildcard', audit:true, recap:'上车', node,
    links:[{to:'gate',flavor:3,actionTitle:'下车',actionPrompt:'我跳下车。'}], details:[detail('gate')]});
  const decision = await m.director.decide(b, '借酒车混进城');
  const next = transition(b, decision);
  assert.equal(next.nodes[next.currentNodeId].script, node.script);
  assert.equal(routes(next)[0].from, next.currentNodeId);
  assert.equal(routes(next)[0].to, 'gate');
  assert.deepEqual(transition(b, decision, {fromHistory:true}), next);
  m.answer = p => ({route:'replan',audit:{...audit,stage:false},recap:'全港撤离',
    replacement:writeSkeleton(promptSkeleton(p, '重绘候选：'), false)});
  const replan = await m.director.decide(b, '撤离');
  assert.equal(transition(b,replan).replanCount,1);
  assert.equal(m.calls.length,2);
});

const slot = {
  characterName:'菲碧', targetRank:1, totalTurns:3,
  capsule:{title:'信物',form:'试探',promptDirection:'借避雨托付信物',coreIssue:'是否能信任对方',
    growthGoal:'主动托付',beatPlan:['递来塔门钥匙','听取回应','履行约定']},
};
const memory = { id:'old', floor:1, by:'reply', fact:'菲碧约好在封港时带船接应',
  quote:'封港时我们一起走', tone:'约定', knows:['菲碧'], topics:['封港'] };

function planned() {
  const b = fixture();
  b.chapterPlan = { acts:[{from:1, to:2, goal:'找到灯塔入口',turn:'船来了'},
    {from:3,to:4,goal:'乘船离港',turn:'有人阻拦'}],
    beats:['困难','刺激','高潮'].map((kind,i) => ({id:'p'+(i+1),kind,when:'靠近海灯',title:kind,event:'变化'+i})) };
  return prepareBoard(b);
}

test('有羁绊首轮时，现场与企划在先，剧情点只留同场机会，玩家设置、蓝图、素材与免代价仍有效', () => {
  const b = transition(planned(), advance());
  b.achievements = { activeEffect:{ reason:'守卫认出了信物', waived:'误船' } };
  const prefs = {focus:'{{user}}在意人物语气',continuity:'{{user}}在意人物语气',pacing:'慢些揭晓',
    coopSource:{general:'写出默契',agency:'人物主动',blueprint:'主动信任',forms:'雨中递伞'}};
  const normal = buildPrompt(b,DEFAULTS,prefs,'align');
  const parts = proseSections(b,DEFAULTS,prefs,'align',false,slot);
  const injected = buildPrompt(b,DEFAULTS,prefs,'align',false,slot);
  assert.equal(injected,Object.values(parts).filter(Boolean).join('\n'));
  assert.ok(injected.indexOf('【本楼主线】') < injected.indexOf('【当前格剧本'));
  assert.ok(injected.indexOf('【当前格剧本') < injected.indexOf('【本楼羁绊首轮'));
  assert.ok(injected.indexOf('【本楼羁绊首轮') < injected.indexOf('【择机演出】'));
  for (const word of ['递来塔门钥匙','主动信任','雨中递伞','守卫认出了信物','误船','慢些揭晓','找到灯塔入口'])
    assert.ok(injected.includes(word),word);
  assert.equal(injected.split('{{user}}在意人物语气').length,2);
  assert.equal(injected.match(/变化\d/g).length,1);
  assert.equal(normal.match(/变化\d/g).length,2);
  assert.match(normal,/声响gate/);
  assert.doesNotMatch(injected,/声响gate|听取回应|履行约定|本章可能的结局|沉船密约/);
  assert.match(parts.剧情点,/只在能融入本次羁绊互动/);
  assert.equal(buildPrompt(b,DEFAULTS,prefs,'align'),normal);
});

test('只剩一步时不要求奇招或远跳，已填活终点只补空集合，成色与因果仍须模型判断', async () => {
  const b = transition(transition(prepareBoard(fixture()), advance()), verdict('align',
    {target:'gate',recap:'开门',details:[detail('beacon')]}));
  const m = capture();
  m.answer = () => ({route:'stay',audit:true});
  await m.director.decide(b,'等一下');
  const examples = m.calls[0].split('\n').filter(line=>line.startsWith('{"route"')).map(line=>JSON.parse(line).route);
  assert.deepEqual(examples,['stay','align','replan']);
  assert.doesNotMatch(m.calls[0],/wildcard 的 links|接回隐藏终点/);
  const edge = routes(b)[0];
  m.answer = () => ({route:'align',recap:'登塔',outcome:endingOutcome()});
  const decision = await m.director.decide(b,edge.actionPrompt,edge);
  assert.equal(transition(b,decision).status,'completed');
  m.answer = () => ({route:'align',recap:'登塔'});
  await assert.rejects(m.director.decide(b,edge.actionPrompt,edge),/终局|outcome/);
  assert.equal(m.calls.length,3);
});

test('诊断按实际注入量统计，区分明确未触发、未返回和没有询问，不含玩家文本', async t => {
  const {body,find} = installDOM(t);
  const stats = createPromptStats(), prompts = [];
  const ctx = {chat:[{is_user:true,mes:'玩家私密台词'}],getCharacterCardFields:()=>({description:'卡片私密内容'})};
  const answers = [
    {decision:{route:'stay',audit:true,echoPick:null}},
    {settlement:{flags:[],recap:'未改变现状',coopOpened:false,beatReview:null,echo:null,memories:[]}},
    {flags:[],recap:'未改变现状'},
  ];
  const d = createDirector(()=>ctx,()=>DEFAULTS,async (_,__,p)=>{prompts.push(p);return answers.shift();},stats);
  const b = planned(), input = '玩家私密台词';
  const opts = {opening:slot,memory,facts:new Map(),playerInput:input};
  const past = {snapshot:replay(ctx.chat),candidates:[memory]};
  const move = await d.decide(b,input,null,false,undefined,undefined,undefined,undefined,undefined,null,past);
  assert.equal(move.echoPick,null);
  const preferences = await readProsePreferences(ctx,DEFAULTS,new AbortController().signal,{rankPlan:4,targetRank:1});
  const options = proseSections(b,DEFAULTS,preferences,'stay',false,slot);
  options.回响 = echoPrompt(memory);
  const injection = Object.values(options).filter(Boolean).join('\n');
  stats.prose(injection,options);
  const explicit = await d.settleReply(b,'未改变现状',undefined,undefined,opts);
  const omitted = await d.settleReply(b,'未改变现状',undefined,undefined,opts);
  assert.equal(explicit.coopOpened,false);
  assert.equal(omitted.coopOpened,false);
  assert.equal(prompts.length,3);
  const rows = stats.read();
  assert.deepEqual(rows.map(r => r.total),[prompts[2].length,prompts[1].length,injection.length,prompts[0].length]);
  assert.equal(rows[3].fields.echoPick,'明确无变化');
  assert.ok(rows[3].sizes.角色卡 && rows[3].sizes.近期对话 && rows[3].sizes.重绘);
  assert.equal(rows[2].sizes.羁绊,options.羁绊.length);
  assert.equal(rows[2].sizes.回响,options.回响.length);
  assert.ok(rows[2].skipped.includes('剧情点'));
  for (const field of ['coopOpened','echo','beatReview','memories']) {
    assert.equal(rows[0].fields[field],'未返回');
    assert.equal(rows[1].fields[field],'明确无变化');
  }
  assert.equal(rows[0].fields.coopAffinity,undefined);
  assert.ok(rows[0].skipped.includes('好感'));
  for (const row of rows) assert.equal(Object.values(row.sizes).reduce((sum,n)=>sum+n,0),row.total);
  assert.doesNotMatch(JSON.stringify(rows),/私密|菲碧|未改变现状|封港/);
  renderSettings(body,{...DEFAULTS},{save:assert.fail,promptStats:stats.read},'上下文');
  const panel = find(node => node.className === 'sg-prompt-stats');
  panel.open = true;
  panel.dispatchEvent(new Event('toggle'));
  assert.ok(find(node => node.textContent?.includes('明确无变化') && node.textContent.includes('coopOpened')));
  assert.ok(find(node => node.tagName === 'PROGRESS' && node.max === injection.length));
  assert.equal(prompts.length,3);
  for (let i=0;i<12;i++) stats.prose(injection);
  assert.equal(stats.read().length,8);
  assert.equal(stats.read()[0].label,'正文 · 复用快照');
  stats.clear();
  assert.deepEqual(stats.read(),[]);
});

test('精简判路和本地统计不增加智能、精准和极简模式的请求，重生成复用快照', async () => {
  for (const mode of ['smart','precise','minimal']) {
    const ctx = {chatId:'harbor',chat:[{mes:'开场'}]};
    append(ctx.chat[0],{kind:'start',id:'s',board:fixture()});
    const settings = ()=>({...DEFAULTS,judgeMode:mode});
    const stats = createPromptStats(), calls=[];
    const d = createDirector(()=>ctx,settings,async (_,__,p)=>{
      calls.push(p);
      return calls.length === 1 ? {route:'stay',audit:true} : {flags:[],recap:'继续聊天。'};
    },stats);
    const engine = createEngine({context:()=>ctx,settings,director:d,inject:stats.prose,save:async()=>true,
      changed(){},onError:assert.fail,onSettlementError:assert.fail});
    ctx.chat.push({is_user:true,mes:'先问问天气。'});
    await engine.intercept();
    assert.equal(calls.length,1);
    const receipt = metadata(ctx.chat[1]).receipt;
    assert.equal(stats.read()[0].total,receipt.prompt.length);
    assert.deepEqual(receipt.op.decision,verdict('stay'));
    assert.doesNotMatch(JSON.stringify(receipt),/未返回|sizes|skipped/);
    engine.reset();
    await engine.intercept('regenerate');
    assert.equal(calls.length,1);
    assert.equal(stats.read()[0].label,'正文 · 复用快照');
    ctx.chat.push({mes:'继续聊天。',swipe_id:0,swipe_info:[{}]});
    await engine.received(2,'normal');
    await new Promise(setImmediate);
    assert.equal(calls.length,mode==='minimal'?1:2);
    assert.equal(replay(ctx.chat).board.currentNodeId,'dock');
  }
});

test('隐藏入口按棋盘的实际解锁状态展示，归档已使用的钥匙不会把它重新标为锁定', async () => {
  const m = capture();
  const b = prepareBoard(fixture());
  m.answer = () => ({route:'stay',audit:true});
  const locked = async () => {
    await m.director.decide(b,'我看看退潮后的港湾');
    return promptSkeleton(m.calls.at(-1), '棋盘：').edges.find(e => e.conditionFlag === 'key').locked;
  };
  assert.equal(await locked(),true);
  b.flags.push({id:'key',kind:'hidden_key',text:'铜钥匙已交还',resolved:true});
  assert.equal(await locked(),false);
  assert.equal(m.calls.length,2);
});

test('转义字符归入角色卡、世界书和近期对话，总长度与实际请求一致', async () => {
  const text='她说"快走"。\n留下一道\\刻痕。';
  const ctx={chat:[{mes:text}],getCharacterCardFields:()=>({description:text}),
    getWorldInfoPrompt:async()=>({worldInfoString:text})};
  const stats=createPromptStats();
  let prompt;
  const d=createDirector(()=>ctx,()=>DEFAULTS,async (_,__,p)=>{prompt=p;return verdict('stay');},stats);
  await d.decide(prepareBoard(fixture()),'停留');
  const context=JSON.parse(prompt.split('角色、世界书及近期对话：').at(-1));
  const [row]=stats.read();
  for(const [name,key] of [['角色卡','character'],['世界书','lore'],['近期对话','recent']]) {
    assert.ok(context[key].length);
    assert.equal(row.sizes[name],JSON.stringify(context[key]).length-2,name);
  }
  assert.equal(row.total,prompt.length);
  assert.equal(Object.values(row.sizes).reduce((a,b)=>a+b,0),row.total);
});

test('提示词诊断将局部补写和终点补写分别标明，原请求次数不变',async()=>{
  const stats=createPromptStats();
  let end;
  const answers=[
    p=>{const a=chapterAnswer(p); end=promptSkeleton(p).endingNodeIds[0];delete a.nodes[end].title;return a;},
    ()=>({nodes:{[end]:{title:'归港'}}}),
    ()=>({...advance(),choices:[{id:'watch_gate',actionTitle:'进门'}]}),
    ()=>({choices:[{id:'watch_gate',actionPrompt:'我推开门。'}]}),
  ];
  const d=createDirector(()=>({chat:[]}),()=>({...DEFAULTS,repairWriting:true}),async(_,__,p)=>answers.shift()(p),stats);
  await d.start({layers:7,endings:3,seed:42});
  await d.decide(prepareBoard(fixture()),'进门');
  assert.deepEqual(stats.read().map(r=>r.label),['判路 · 缺失文案补写','判路与填活','开局 · 终点补写','开局与推荐']);
});

test('手动重拟的诊断只统计本次所需内容，记录剧情点返回状态',async()=>{
  const b=planned(), stats=createPromptStats(), prompts=[];
  const beats=b.chapterPlan.beats.map(p=>({...p,event:'重拟'+p.id}));
  const d=createDirector(()=>({chat:[]}),()=>DEFAULTS,async(_,__,p)=>{prompts.push(p);return {beats};},stats);
  assert.deepEqual(await d.rewriteBeats(b),beats);
  assert.equal(prompts.length,1);
  const [row]=stats.read();
  assert.equal(row.label,'剧情点 · 手动重拟');
  assert.deepEqual(row.skipped,[]);
  assert.ok(row.sizes.剧情点 && row.sizes.分幕 && row.sizes.当前局势);
  assert.equal(row.fields.beats,'已返回');
  assert.equal(Object.values(row.sizes).reduce((a,b)=>a+b,0),prompts[0].length);
});
