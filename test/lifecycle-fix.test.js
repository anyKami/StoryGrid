import assert from 'node:assert/strict';
import test from 'node:test';
import { mount } from '../index.js';
import { buildPrompt } from '../src/prompt.js';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay, rollbackOperation, writeMetadata } from '../src/state.js';
import { DEFAULTS } from '../src/types.js';
import { notice } from '../src/dom.js';
import { installDOM } from './dom-fixture.js';
import { advance, fixture, verdict } from './fixture.js';

const tick = () => new Promise(setImmediate);
const role = {type:'add', id:'guard', name:'看守', rankPlan:4, initialAffinity:0, createdAt:'2026-12-11'};
const add = {kind:'coop', id:'roster', base:null, rosterAt:0, action:role};
const gain = {id:'guard',delta:3,reason:'护送'};
const start = {kind:'start', id:'start', base:null, board:fixture()};

test('未启用扩展时删掉前两条 Swipe，旧档只读回放、改字恢复、再保存均不串支', () => {
  const m = {mes:'登楼', swipe_id:2, swipes:['旧 A','旧 B','登楼','留下'], swipe_info:[{},{},{},{}]};
  const chat = [{mes:'起点'}, {mes:'前往',is_user:true}, m];
  append(chat[0],add);
  append(chat[0],start);
  for (const i of [2, 3]) {
    m.swipe_id=i;
    m.mes=m.swipes[i];
    const id = 't'+i;
    append(m,{id,base:'start',kind:'turn',decision:i===2?advance():verdict('stay')});
    append(m,{id:'s'+i,base:id,kind:'settle',text:m.mes,result:{recap:m.mes,flags:[],coopAffinity:i===2?[gain]:[]}});
    delete m.swipe_info[i].extra.storyGridMap.branchId;
    delete m.extra.storyGridMap.branchId;
  }
  m.swipes.splice(0,2);
  m.swipe_info.splice(0,2);
  m.swipe_id=0;
  m.mes='登楼';
  const disk=JSON.parse(JSON.stringify(chat));
  const original=structuredClone(disk);
  const state=replay(disk);
  assert.equal(state.board.currentNodeId,'watch');
  assert.equal(state.coop.characters.guard.affinity,3);
  assert.deepEqual(disk,original);
  disk[2].mes='改写';
  assert.equal(replay(disk).staleSettlement.index,2);
  disk[2].mes='登楼';
  writeMetadata(disk[2],{note:'补记'});
  assert.ok(metadata(disk[2]).branchId);
  assert.equal(disk[2].swipe_info[0].extra.storyGridMap.swipe,0);
  disk[2].swipe_id=1;
  disk[2].mes='留下';
  assert.equal(replay(disk).board.currentNodeId,'dock');
  assert.equal(replay(disk).coop.characters.guard.affinity,0);
  assert.equal(metadata(disk[2]).note,undefined);
  disk[2].swipe_id=0;
  disk[2].mes='登楼';
  assert.equal(replay(JSON.parse(JSON.stringify(disk))).revision,'s2');
});

test('删除选中项后，空白幸存分支不借用尚未切走的 extra', () => {
  const m = {swipes:['A','B'],swipe_id:0,swipe_info:[{},{}],mes:'A'};
  append(m,start);
  m.swipes.shift(); m.swipe_info.shift();
  assert.deepEqual(metadata(m),{});
  assert.equal(replay([m]).board,null);
});

test('同一发前裁决的两条 Swipe 共用 turn.id，迟到回滚只影响写入的那一条', () => {
  const m = {swipes:['A','B','C'],swipe_id:1,swipe_info:[{},{},{}]};
  const turn = {id:'same',kind:'turn',base:'start',decision:advance()};
  append(m,turn);
  const b=metadata(m).branchId;
  m.swipe_id=2;
  append(m,turn);
  const c=metadata(m).branchId;
  assert.notEqual(b,c);
  m.swipes.shift(); m.swipe_info.shift(); m.swipe_id=1;
  rollbackOperation(m,1,'same',undefined,b);
  assert.equal(metadata(m).ops.length,1);
  assert.equal(m.extra.storyGridMap.branchId,c);
  assert.equal(m.extra.storyGridMap.ops.length,1);
  m.swipe_id=0;
  assert.equal(metadata(m).ops.length,0);
});

test('旧档同楼闲聊空白变体重复累计只计一次，孤立角色可诊断，保留其他角色及后继依赖', () => {
  const chat=[{mes:'开场'},{mes:'护送'},{mes:'继续'}];
  append(chat[0],add);
  append(chat[1],{kind:'coopIdle',id:'one',base:null,text:'护送',affinity:[gain,{...gain,id:'lost'}]});
  append(chat[1],{kind:'coopIdle',id:'two',base:'one',text:'护送  ',affinity:[gain]});
  append(chat[2],{kind:'coopIdle',id:'three',base:'two',text:'继续',affinity:[gain]});
  const snapshot=structuredClone(chat);
  const s=replay(chat);
  assert.match(s.replayWarning,/第 2 楼/);
  assert.equal(s.coop.characters.guard.affinity,6);
  assert.equal(s.revision,'three');
  assert.deepEqual(chat,snapshot);
  metadata(chat[1]).ops[0].affinity[0].delta='损坏';
  assert.throws(()=>replay(chat),/好感/);
});

test('同文重生成保留缓存，但新增人物后重新判定，明确拒写时撤回本轮位移', async () => {
  const user={is_user:true,mes:'同行'},ctx={chat:[{mes:'开场'},user],chatId:'test'};
  append(ctx.chat[0],start);
  let requests=0, reject=false;
  const errors=[];
  const engine=createEngine({
    context:()=>ctx, settings:()=>DEFAULTS, save:async()=>!reject,
    changed(){},inject(){},onPersistenceError:e=>errors.push(e.message),
    director:{decide:async()=>advance(),settleReply:async(_b,text,_sig,coop)=>{
      requests++;
      return {flags:[],recap:text,coopAffinity:coop.characters.guard?[gain]:[]};
    }},
  });
  async function generate(type,text) {
    if (ctx.chat.length===3) ctx.chat.pop();
    await engine.intercept(type);
    ctx.chat.push({mes:text,swipe_id:0});
    await engine.received(2,type);
    while(engine.settling) await tick();
  }
  await generate('normal','登楼');
  await generate('regenerate','登楼\r\n');
  assert.equal(requests,1);
  append(ctx.chat[0],add);
  await generate('regenerate','登楼');
  assert.equal(requests,2);
  assert.equal(replay(ctx.chat).coop.characters.guard.affinity,3);
  reject=true;
  await generate('regenerate','登楼');
  assert.equal(requests,2);
  assert.equal(replay(ctx.chat).board.currentNodeId,'dock');
  assert.equal(metadata(ctx.chat[2]).turn,undefined);
  assert.equal(errors.length,1);
});

function installHostDOM(t) {
  const {find} = installDOM(t);
  document.addEventListener=()=>{};
  globalThis.requestAnimationFrame=()=>1;
  globalThis.cancelAnimationFrame=()=>{};
  t.after(()=>{
    clearTimeout(notice.timer);
    delete globalThis.storyGridInterceptor;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  return find;
}

test('挂载默认开启原生扫描，兼容旧用户明确保存的 false，舍弃旧来源字段并保留密钥', t => {
  installHostDOM(t);
  for (const pref of [{}, { nativeLoreScan: false }, { nativeLoreScan: true }]) {
    const ctx = { chatId: 'demo', chat: [], saveSettingsDebounced() {}, extensionSettings: {
      storyGrid: { ...pref, key: 'fake', keyOrigin: 'https://old.invalid' },
    } };
    mount({ context: () => ctx, director: {} });
    const saved = ctx.extensionSettings.storyGrid;
    assert.equal(saved.nativeLoreScan, pref.nativeLoreScan ?? true);
    assert.equal(saved.key, 'fake');
    assert.equal(Object.hasOwn(saved, 'keyOrigin'), false);
  }
});

test('老存档的纯文本快照复用、Swipe 和重生成不重新激活模型宏，读档不覆盖原始记录', async () => {
  const user = { is_user: true, mes: '再观察' }, ctx = { chat: [{ mes: '开场' }, user], chatId: 'port' };
  append(ctx.chat[0], start);
  const entry = { base: start.id, input: user.mes, prompt: '{{char}} 和 {{user}} · {{setvar::bad::1}} <%x%>',
    op: { kind: 'turn', id: 'turn', base: start.id, decision: verdict('stay') } };
  writeMetadata(user, { receipt: entry });
  let prompt;
  const engine = createEngine({ context: () => ctx, settings: () => DEFAULTS,
    inject: text => { prompt = text; }, director: { decide: assert.fail }, save: assert.fail });
  for (const mode of ['normal', 'swipe', 'regenerate']) {
    if (mode === 'swipe') {
      const ai = { mes: '已回复' };
      writeMetadata(ai, { turn: { ...entry, prompt: entry.prompt + ' · 当前候选' } });
      ctx.chat.push(ai);
    }
    const before = structuredClone(ctx.chat);
    await engine.intercept(mode);
    assert.equal(prompt, '{{char}} 和 {{user}} · ｛｛setvar::bad::1｝｝ ＜%x%>' + (mode === 'normal' ? '' : ' · 当前候选'));
    assert.deepEqual(ctx.chat, before);
  }
});

test('正文注入和重生成保留玩家的题材、导演模板与说明宏，钝化模型动态字段', async t => {
  installHostDOM(t);
  const raw = fixture();
  const settings = { genre: 'custom', customGenreRule: '题材 {{char}} 与 {{user}}',
    notes: '说明 {{user}} · {{getvar::playerStyle}}', genreTemplates: { custom: { story: '模板 {{char}}' } } };
  raw.genre = 'custom';
  raw.genreRule = settings.customGenreRule;
  const macro = key => '{{setvar::' + key + '::x}}';
  for (const key of ['title', 'script', 'goal', 'situation']) raw.nodes.dock[key] = macro(key);
  raw.nodes.watch.title = macro('next');
  raw.nodes.watch.foreshadowHook = macro('hook');
  raw.nodes.beacon.title = macro('ending');
  const promptCalls = [];
  const ctx = { chatId: 'demo', extensionSettings: { storyGrid: settings },
    chat: [{ mes: '开场' }, { mes: '等等', is_user: true }], saveChat: async () => true,
    saveSettingsDebounced() {}, setExtensionPrompt(...args) { promptCalls.push(args); } };
  append(ctx.chat[0], { ...start, board: raw });
  const decision = verdict('stay', { flags: [
    { id: 'lamp', text: macro('clue'), kind: 'clue' }, { id: 'debts', text: macro('cost'), kind: 'cost' }] });
  const app = mount({ context: () => ctx, director: { decide: async () => decision } });
  await app.engine.intercept('normal');
  const expected = metadata(ctx.chat[1]).receipt.prompt;
  assert.deepEqual(promptCalls.at(-1), ['story_grid_director', expected, 1, 0, false, 0]);
  for (const field of [settings.customGenreRule, settings.notes, settings.genreTemplates.custom.story])
    assert.ok(expected.includes(field));
  assert.doesNotMatch(expected, /\{\{setvar/);
  for (const key of ['title', 'script', 'goal', 'situation', 'next', 'hook', 'ending', 'clue', 'cost'])
    assert.ok(expected.includes('｛｛setvar::' + key + '::x｝｝'), key);
  app.engine.reset();
  await app.engine.intercept('regenerate');
  assert.equal(promptCalls.at(-1)[1], expected);

  const board = replay(ctx.chat).board, node = board.nodes.dock;
  Object.assign(node, { recap: macro('recap'), entryModifier: macro('entry'), type: 'coop',
    coop: { characterName: macro('name'), status: 'active', turnsPlayed: 0, totalTurns: 2,
      capsule: { title: macro('capsule'), beatPlan: [macro('beat'), '下轮'] } } });
  const coopPrompt = buildPrompt(board, settings);
  assert.doesNotMatch(coopPrompt, /\{\{setvar/);
  for (const key of ['recap', 'entry', 'name', 'capsule', 'beat'])
    assert.ok(coopPrompt.includes('｛｛setvar::' + key + '::x｝｝'), key);
  board.currentNodeId = 'beacon';
  board.status = 'completed';
  board.outcome = { tone: 'complete', summary: macro('summary'), payoffs: [macro('payoff')], aftermath: macro('after') };
  const ending = buildPrompt(board, settings);
  assert.doesNotMatch(ending, /\{\{setvar/);
  for (const key of ['summary', 'payoff', 'after']) assert.ok(ending.includes('｛｛setvar::' + key + '::x｝｝'));
});

test('核对暂时失败可以再试，服务器明确缺少操作后保留同步提示并移除核对按钮', async t => {
  const find = installHostDOM(t);
  let reads = 0, writes = 0;
  const ctx = { chatId: 'shared', characterId: 0, characters: [{ name: '甲', avatar: 'a.png' }],
    chat: [{ mes: '开场' }], chatMetadata: {}, extensionSettings: {}, getRequestHeaders: () => ({}),
    setExtensionPrompt() {}, saveSettingsDebounced() {}, saveChat: async () => { writes++; } };
  t.mock.method(globalThis, 'fetch', async () => {
    if (++reads <= 2) return new Response('', { status: 503 });
    return Response.json([{ mes: '开场' }]);
  });
  const app = mount({ context: () => ctx, director: { start: async () => fixture() } });
  await assert.rejects(app.manual('start'), e => e.unverified);
  app.map.open();
  const retry = () => find(n => n.textContent === '重新核对保存');
  retry().click();
  await tick();
  assert.equal(retry().disabled, false);
  retry().click();
  await tick();
  assert.equal(retry(), undefined);
  const status = () => find(n => n.role === 'alert' && /第 1 楼 · 已核对服务器.*未写入存档.*刷新聊天/.test(n.textContent));
  assert.ok(status());
  app.map.close();
  app.map.open();
  assert.ok(status());
  assert.equal(retry(), undefined);
  assert.equal(reads, 3);
  assert.equal(writes, 1);
  assert.equal(metadata(ctx.chat[0]).ops.length, 1);
});

test('相同文件名共用数组，迟到的保存异常仅原角色可见，重新核对不会重复写入', async t => {
  const find = installHostDOM(t);
  let writes=0, reads=0, disk, reject;
  const a={mes:'甲的开场',swipe_id:0}, b={mes:'乙的开场',swipe_id:0};
  const ctx={chatId:'shared',characterId:0,characters:[{name:'甲',avatar:'a.png'},{name:'乙',avatar:'b.png'}],
    chat:[a], chatMetadata:{}, extensionSettings:{}, getRequestHeaders:()=>({}),
    setExtensionPrompt(){},saveSettingsDebounced(){},saveChat:async()=>{writes++;disk=structuredClone(ctx.chat);}};
  t.mock.method(globalThis,'fetch',async (_url,params)=>{
    assert.equal(JSON.parse(params.body).avatar_url,'a.png');
    if (++reads===1) return new Promise((_resolve,fail)=>{reject=fail;});
    return Response.json(disk);
  });
  const app=mount({context:()=>ctx,director:{start:async()=>fixture()}});
  const submit=app.manual('start');
  await tick();
  ctx.characterId=1;
  ctx.chat[0]=b;
  reject(Error('断网'));
  await assert.rejects(submit,e=>e.unverified);
  const retry=()=>find(n=>n.textContent==='重新核对保存');
  app.map.open('map','new-manual');
  assert.equal(retry(),undefined);
  ctx.characterId=0;
  ctx.chat[0]=a;
  app.map.open('map');
  assert.ok(retry());
  retry().click();
  await tick();
  assert.equal(reads,2);
  assert.equal(writes,1);
  assert.equal(retry(),undefined);
  assert.equal(metadata(a).ops.length,1);
});
