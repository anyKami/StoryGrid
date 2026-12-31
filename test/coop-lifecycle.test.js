import assert from 'node:assert/strict';
import test from 'node:test';
import { mount } from '../index.js';
import { chapterCarryOver } from '../src/ui-choices.js';
import { prepareBoard, routes } from '../src/board.js';
import { createPromptStats } from '../src/prompt-stats.js';
import { createDirector, storyContext } from '../src/director.js';
import { DEFAULTS, getGenre } from '../src/types.js';
import { notice } from '../src/dom.js';
import { metadata, replay, append, previousSettlement, selectReplyBody, settlementBody, resettlementReply, unsettledTurn, writeMetadata } from '../src/state.js';
import { applyCoopAction, COOP_THRESHOLDS, emptyCoop, exportCoop } from '../src/coop-model.js';
import { generateChapterSkeleton } from '../src/mapgen.js';
import { installDOM } from './dom-fixture.js';
import { advance, detail, endingOutcome, fixture, verdict, wild } from './fixture.js';

const capsule = (name='共同修灯') => ({ title:name, form:name, coreIssue:'如何分工', growthGoal:'互相信任',
  promptDirection:'安排现场合作', requiresRelationship:false, boonIdea:'同行凭据', beatPlan:['询问安排','完成交接'] });
const opening = '菲碧把一直贴身收着的灯钥匙递了过来。“今晚，你愿意跟我一起修这盏灯吗？”';
const planFor = characterId => ({...capsule(),characterId});
const event = { progressed:true, completed:true, summary:{choice:'选择合作',result:'重新通航',change:'更加信任',
  openHooks:['残缺的水图'],resolvedHooks:[]},boon:'开启同行仓库' };
const result = {flags:[],recap:'共同打捞',coopEvent:event};

function setup(t, director) {
  installDOM(t);
  const listeners = {};
  document.addEventListener=(name,fn)=>{ (listeners[name] ??= []).push(fn); };
  globalThis.requestAnimationFrame=()=>1;
  globalThis.cancelAnimationFrame=()=>{};
  const events={};
  const ctx={chatId:'qa',chat:[{mes:'开场'}],extensionSettings:{storyGrid:{coopTurns:2}},
    setExtensionPrompt(){}, saveSettingsDebounced(){},saveChat:async()=>true,
    eventTypes:{GENERATION_STOPPED:'stopped',MESSAGE_RECEIVED:'received',MESSAGE_EDITED:'edit',MESSAGE_UPDATED:'updated',MESSAGE_SWIPED:'swipe',CHAT_CHANGED:'changed'},eventSource:{on:(name,fn)=>{events[name]=fn;}}};
  const app=mount({context:()=>ctx,director});
  t.after(()=>{clearTimeout(notice.timer);delete globalThis.requestAnimationFrame;delete globalThis.cancelAnimationFrame;delete globalThis.storyGridInterceptor;});
  const state=()=>replay(ctx.chat, undefined, ctx.chatMetadata);
  const add=async (name,initialAffinity=30)=>{
    await app.manual('coop',{type:'add',name,rankPlan:4,initialAffinity});
    return Object.values(state().coop.characters).find(c=>c.name===name).id;
  };
  function edit(index, focus = false) {
    const row = { getAttribute: () => String(index) };
    const emit = (event, target, isTrusted = true) => {
      for (const fn of listeners[event] ?? []) fn({target, isTrusted});
    };
    const click = cls => emit('click', { closest: selector => selector === '.mes' ? row :
      selector.split(',').map(s=>s.trim()).includes(cls) ? {} : null });
    const area = {id:'curEditTextarea', isConnected:true, closest: () => row};
    if (focus) emit('focusin', area);
    else click('.mes_edit');
    return {
      input(value, trusted = true) { area.value=value; emit('input', area, trusted); },
      detach() { area.isConnected = false; },
      end(cancel = false) {
        click(cancel ? '.mes_edit_cancel' : '.mes_edit_done');
        area.isConnected=false;
        return events[cancel ? 'updated' : 'edit'](index);
      },
    };
  }
  function rewrite(index, text) {
    const editor = edit(index);
    editor.input(text);
    ctx.chat[index].mes = text;
    editor.end();
  }
  return {ctx,app,state,add,events,edit,rewrite};
}

test('胶囊逐人生成且同章避重，开局失败重试使用已保存胶囊，落盘失败不残留角色',async t=>{
  const calls=[];
  let attempts=0;
  const h=setup(t,{
    prepareCoopCapsule: async (c, opts)=>{assert.equal(opts.chapterIntent, '渡口\n等船'); calls.push({name:c.name,previous:opts.previous});return capsule(c.name);},
    start:async opts=>{
      if (++attempts===1) throw Error('开局失败');
      assert.deepEqual(opts.coopSlots.map(s=>s.characterName),['阿晴','老师']);
      return fixture();
    },
  });
  const ids=[await h.add('阿晴'),await h.add('老师')];
  const progress = [];
  await assert.rejects(h.app.manual('start',{coopIds:ids, direction:{title:'渡口', summary:'等船'}, theme:'不应使用', progress: text => progress.push(text)}),/开局失败/);
  assert.deepEqual(progress, ['正在准备阿晴的羁绊事件（1/2）…', '正在准备老师的羁绊事件（2/2）…', '正在生成本章棋盘…']);
  assert.equal(Object.keys(h.state().coop.capsules).length,2);
  await h.app.manual('start',{coopIds:ids});
  assert.deepEqual(calls,[{name:'阿晴',previous:[]},{name:'老师',previous:[{form:'阿晴',coreIssue:'如何分工'}]}]);
  const before=structuredClone(h.ctx.chat);
  h.ctx.saveChat=async()=>false;
  await assert.rejects(h.add('第三人'),/保存失败/);
  assert.deepEqual(h.ctx.chat,before);
});

test('隐藏楼不触发新的章间好感请求', async t => {
  let requests = 0;
  const h = setup(t, { settleIdle: async () => { requests++; return { coopAffinity: [] }; } });
  await h.add('阿晴', 0);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement = true;
  h.ctx.chat.push({ is_user: true, mes: '同行' }, { mes: '系统通知', is_system: true });
  await h.events.received(2, 'normal');
  assert.equal(requests, 0);
  assert.equal(metadata(h.ctx.chat[2]).ops, undefined);
});

test('章间好感平时零请求，开启后按正文版本一次结算，失败不残留记录',async t=>{
  let requests=0,id;
  const h=setup(t,{settleIdle:async (_coop,text)=>{requests++;return {coopAffinity:[{id,delta:text==='拒绝'?-5:3,reason:text}]};}});
  id=await h.add('阿晴',28);
  h.ctx.chat.push({is_user:true,mes:'同行'},{mes:'接受'});
  await h.events.received(2,'normal');
  assert.equal(requests,0);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  await h.events.received(2,'normal');
  await h.events.received(2,'normal');
  assert.equal(requests,1);
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
  h.rewrite(2,'拒绝');
  assert.equal(h.state().coop.characters[id].affinity,28);
  h.ctx.saveChat=async()=>false;
  await assert.rejects(h.app.manual('coopIdle'),/保存失败/);
  assert.equal(metadata(h.ctx.chat[2]).ops.length,1);
  h.ctx.saveChat=async()=>true;
  await h.app.manual('coopIdle');
  assert.equal(h.state().coop.characters[id].affinity,23);
  assert.equal(h.state().coop.characters[id].affinityLog.length,1);
  h.rewrite(2,'接受');
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
});

test('首次缓存羁绊企划允许自身创建分支，保存中切换仍中止开局', async t => {
  const h = setup(t, {prepareCoopCapsule:async()=>capsule(), start:async()=>fixture()});
  const id = await h.add('菲碧');
  const reply = {mes:'启程', swipe_id:0, swipe_info:[{}]};
  h.ctx.chat.push(reply);
  await h.app.manual('start', {coopIds:[id]});
  assert.ok(metadata(reply).branchId);
  const other = {mes:'另一天', swipe_id:0, swipe_info:[{}]};
  h.ctx.chat.push(other);
  h.ctx.saveChat = async () => writeMetadata(other, {branchId:'switched'});
  await assert.rejects(h.app.manual('start', {adultMode:'focus',coopIds:[id]}), /已改变/);
});

test('自定义成人题材改写规则后重做对应企划', async t => {
  const calls = [];
  const h = setup(t, { prepareCoopCapsule:async (_, options)=>{calls.push(options.genreRule);return capsule();},
    start:async()=>fixture() });
  const id = await h.add('菲碧');
  for (const genreRule of ['慢热','慢热','重逢'])
    await h.app.manual('start', {genre:'custom',genreRule,adultMode:'natural',coopIds:[id]});
  assert.deepEqual(calls,['慢热','重逢']);
});

test('同档同题材重开复用羁绊企划，切档或关闭不复用成人向缓存', async t => {
  const calls = [];
  const h = setup(t, {
    prepareCoopCapsule: async (_, opts) => { calls.push(opts.adultMode); return capsule(); },
    start: async () => fixture(),
  });
  const id = await h.add('菲碧');
  for (const adultMode of ['natural', 'natural', 'focus', 'off', 'off'])
    await h.app.manual('start', { genre: 'daily', adultMode, coopIds: [id] });
  assert.deepEqual(calls, ['natural', 'focus', 'off']);
});

test('主动结章可取消、重载、继承和撤销，不改棋子也不虚构终点', async t => {
  const h = setup(t, { start: async () => fixture(), decide: async () => advance(),
    settleReply: async () => ({ recap: '守卫已放行。', flags: [{id:'debt',kind:'cost',text:'欠一份人情'}] }) });
  await h.app.manual('start');
  const reply = await deliverTurn(h, '上塔', '守卫已放行。');
  const before = h.state();
  h.app.map.open();
  const previous = globalThis.confirm;
  t.after(() => { globalThis.confirm = previous; });
  globalThis.confirm = () => false;
  byLabel('主动结束本章').click();
  await tick();
  assert.deepEqual(h.state(), before);
  globalThis.confirm = () => true;
  byLabel('主动结束本章').click();
  await tick();
  const saved = replay(structuredClone(h.ctx.chat));
  assert.equal(saved.completedAt, 2);
  assert.equal(saved.board.status, 'completed');
  assert.equal(saved.board.currentNodeId, 'watch');
  assert.deepEqual(routes(saved.board), []);
  assert.equal(metadata(reply).ops.at(-1).kind, 'finish');
  const carry = chapterCarryOver(saved.board);
  assert.equal(carry.summary, '守卫已放行。');
  assert.deepEqual(carry.unresolvedCosts, ['渡船会在交涉时离岸。', '欠一份人情']);
  assert.equal(carry.tone, '');
  assert.ok(byLabel('开启下一章新副本'));
  assert.ok(!byLabel('主动结束本章'));
  await assert.rejects(h.app.manual('finish'), /进行中/);
  byLabel('撤销结章').click();
  await tick();
  assert.deepEqual(h.state().board, before.board);
  assert.equal(h.state().completedAt, null);
});

test('主动结章后不再判路，撤销结章保留章间好感，开启下一章清除撤销入口', async t => {
  const h = setup(t, { start: async () => fixture(), decide: assert.fail,
    settleIdle: async () => ({ coopAffinity: [{id, delta: 1, reason:'照料'}] }) });
  const id = await h.add('阿晴', 3);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement = true;
  await h.app.manual('start');
  await h.app.manual('finish');
  assert.equal(h.state().canUndo, true);
  const reply = await deliverTurn(h, '回去休息', '她接过茶。');
  assert.deepEqual(metadata(reply).ops.map(op=>op.kind), ['coopIdle']);
  await h.app.manual('undo');
  assert.equal(h.state().board.status, 'active');
  assert.equal(h.state().coop.characters[id].affinity, 4);
  assert.equal(h.state().canUndo, false);
  await h.app.manual('finish');
  await h.app.manual('start');
  assert.equal(h.state().canUndo, false);
  assert.equal(h.state().board.status, 'active');
});

for (const genre of ['chemistry', 'reverie']) {
  for (const legacy of [true, false]) {
    test(`${genre} ${legacy ? '旧档' : '新版正篇'}重写羁绊未演部分时沿用该棋盘的题材规则`, async t => {
      let prompt;
      const model = createDirector(() => h.ctx, () => DEFAULTS, (_ctx, _s, text) => {
        prompt = text;
        return {beatPlan:['新安排','新交接']};
      });
      const h = setup(t, {
        prepareCoopCapsule: (character, options) => options.currentCapsule
          ? model.prepareCoopCapsule(character, options) : capsule(),
        start: async ({coopSlots}) => {
          const map = generateChapterSkeleton({layers:5, width:5, seed:5, coopSlots});
          const board = {...fixture(), genre, adultMode:'focus'};
          if (!legacy) board.sideStory = false;
          Object.assign(board.nodes.watch, {type:'coop', coop:Object.values(map.nodes).find(n=>n.coop).coop});
          return board;
        },
      });
      const id = await h.add('阿晴');
      await h.app.manual('start', {coopIds:[id]});
      const reply = {mes:'赶到钟楼。'};
      h.ctx.chat.push(reply);
      append(reply, {kind:'turn', id:'move', base:h.state().revision, decision:advance()});
      await h.app.manual('coop', {type:'regenerate', id});
      const expected = getGenre(legacy ? {genre} : genre);
      const other = getGenre(legacy ? genre : {genre});
      assert.ok(prompt.includes(expected.rule));
      assert.ok(!prompt.includes(other.rule));
      assert.deepEqual(h.state().board.nodes.watch.coop.capsule.beatPlan, ['新安排','新交接']);
    });
  }
}

test('主动结章失败原地回滚，未完成羁绊可再编入且不升阶', async t => {
  const h = setup(t, {
    prepareCoopCapsule: async () => capsule(),
    start: async ({coopSlots}) => {
      const map = generateChapterSkeleton({layers:5,width:5,seed:5,coopSlots});
      const board = fixture();
      Object.assign(board.nodes.watch, {type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
      return board;
    },
  });
  const id = await h.add('阿晴');
  await h.app.manual('start',{coopIds:[id]});
  const reply = {mes:'赶到钟楼。'};
  h.ctx.chat.push(reply);
  append(reply,{kind:'turn',id:'move',base:h.state().revision,decision:advance()});
  const before = h.state();
  h.ctx.saveChat = async () => false;
  await assert.rejects(h.app.manual('finish'), /保存失败/);
  assert.deepEqual(h.state(),before);
  h.ctx.saveChat = async () => true;
  await h.app.manual('finish');
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
  assert.equal(h.state().coop.characters[id].rank,0);
  assert.equal(h.state().board.nodes.watch.coop.status,'missed');
  await h.app.manual('undo');
  assert.deepEqual(h.state().board,before.board);
  assert.deepEqual(h.state().coop,before.coop);
});

test('主动结章不打断进行中的结算，也不能跳过已欠的结算', async t => {
  let fail;
  const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay'),
    settleReply:()=>new Promise((_,reject)=>{ fail=reject; })});
  await h.app.manual('start');
  await deliverTurn(h,'等待','船没来。');
  await assert.rejects(h.app.manual('finish'), /等待本轮结算/);
  fail(Error('超时'));
  await tick();
  await assert.rejects(h.app.manual('finish'), /补结算/);
  assert.equal(h.state().board.status,'active');
});

test('实际操作回放串起编入、失败重试、绕路和完成，升阶与筹码同次撤销',async t=>{
  const h=setup(t,{
    prepareCoopCapsule:async()=>capsule(),
    start:async opts=>{
      const map=generateChapterSkeleton({layers:5,width:5,seed:5,coopSlots:opts.coopSlots});
      const raw=fixture();
      Object.assign(raw.nodes.watch,{type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
      return raw;
    },
  });
  const id=await h.add('阿晴');
  const start=()=>h.app.manual('start',{coopIds:[id]});
  const floor=(decision)=>{
    const reply={mes:'实际剧情'+h.ctx.chat.length}, base=h.state().revision;
    h.ctx.chat.push(reply);
    append(reply,{kind:'turn',id:'turn'+h.ctx.chat.length,base,decision});
    return reply;
  };
  const settle=(reply,body)=>append(reply,{kind:'settle',id:'set'+h.ctx.chat.length,base:h.state().revision,text:reply.mes,result:body});
  await start();
  assert.deepEqual(h.state().coop.pendingQueue,[]);
  const first = h.state();
  await start();
  assert.equal(h.state().board.nodes.watch.coop.capsuleId, first.board.nodes.watch.coop.capsuleId);
  assert.deepEqual(h.state().coop, first.coop);
  assert.equal(metadata(h.ctx.chat[0]).ops.filter(op => op.kind === 'coopCache').length, 1);
  floor(advance());
  await assert.rejects(start(), /所选角色/);
  await h.app.manual('coop',{type:'fail',id,reason:'同伴离场'});
  assert.equal(h.state().coop.characters[id].failures.length,1);
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
  await start();
  floor(verdict('align',{target:'path',recap:'改走山路',details:[detail('ridge')]}));
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
  await start();
  settle(floor(advance()),{flags:[],recap:'提问',coopEvent:{progressed:true,completed:false}});
  const finish=floor(verdict('stay'));
  settle(finish,result);
  let c=h.state().coop.characters[id];
  assert.equal(c.rank,1);assert.equal(c.locked,false);assert.equal(c.summaries[0].result,'重新通航');
  assert.equal(h.state().board.flags.filter(f=>f.id.startsWith('coop_boon_')).length,1);
  await assert.rejects(start(), /所选角色/);
  h.ctx.chat.pop();
  c=h.state().coop.characters[id];
  assert.equal(c.rank,0);assert.equal(c.locked,true);assert.deepEqual(c.summaries,[]);
  assert.ok(h.state().board.flags.every(f=>!f.id.startsWith('coop_boon_')));
});

test('关闭普通结算后羁绊格仍按真实玩家楼推进，明确写盘失败原子撤回好感与缓存',async t=>{
  let writes = 0, settlements = 0, id;
  const h = setup(t,{
    prepareCoopCapsule:async()=>capsule(),
    start:async options=>{
      const map=generateChapterSkeleton({layers:5,width:5,seed:6,coopSlots:options.coopSlots});
      const raw=fixture();
      Object.assign(raw.nodes.watch,{type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
      return raw;
    },
    decide:async b=>b.currentNodeId==='dock'?advance():verdict('stay'),
    settleReply:async(_board, _text, _signal, _coop, options)=>{
      assert.ok(!options.skipAffinity, '漏结算的补档仍需评估好感');
      settlements++;
      return {...result,coopAffinity:[{id,delta:1,reason:'配合'}]};
    },
  });
  id=await h.add('小雪');
  await h.app.manual('start',{coopIds:[id]});
  h.ctx.extensionSettings.storyGrid.postTurn=false;
  const send = async text=>{
    const user={is_user:true,mes:text};
    h.ctx.chat.push(user);
    await globalThis.storyGridInterceptor(null,0,null,'normal');
    const reply={mes:'正文'+text,swipe_id:0};
    h.ctx.chat.push(reply);
    await h.events.received(h.ctx.chat.length-1,'normal');
    while (h.app.engine.settling) await new Promise(resolve=>setImmediate(resolve));
    return {reply,user};
  };
  await send('我去钟楼');
  assert.equal(settlements,1);
  assert.equal(h.state().board.nodes.watch.coop.turnsPlayed,1);
  h.ctx.saveChat=async()=>++writes!==3; // receipt, turn, then failed end-of-reply save
  const {reply,user}=await send('我接过钥匙并允诺同行');
  assert.equal(writes,3);
  assert.equal(metadata(user).postCache,undefined);
  assert.deepEqual(metadata(reply).ops.map(op=>op.kind),['turn']);
  assert.equal(h.state().board.nodes.watch.coop.turnsPlayed,1);
  assert.equal(h.state().coop.characters[id].rank,0);
  assert.ok(h.state().board.flags.every(f=>!f.id.startsWith('coop_boon_')));
  h.ctx.saveChat=async()=>true;
  const floors = h.ctx.chat.length;
  await h.app.manual('coop',{type:'archive',id});
  assert.equal(h.ctx.chat.length,floors);
  assert.equal(metadata(user).postCache.base,metadata(reply).turn.op.id);
  assert.equal(h.state().coop.characters[id].rank,1);
  assert.ok(h.state().board.flags.some(f=>f.id.startsWith('coop_boon_')));
});

test('撤销位移保留后来手动添加的角色，删除已编入角色释放当前格',async t=>{
  const h=setup(t,{
    prepareCoopCapsule:async()=>capsule(),
    start:async opts=>{
      const map=generateChapterSkeleton({layers:5,width:5,seed:4,coopSlots:opts.coopSlots});
      const board=fixture();
      Object.assign(board.nodes.watch,{type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
      return board;
    },
  });
  const id=await h.add('同行者');
  await h.app.manual('start',{coopIds:[id]});
  const reply={mes:'一起到了钟楼'};
  h.ctx.chat.push(reply);
  append(reply,{kind:'turn',id:'enter',base:h.state().revision,decision:advance()});
  const added=await h.add('新伙伴',1);
  await h.app.manual('coop',{type:'delete',id});
  assert.equal(h.state().board.nodes.watch.type,'story');
  await h.app.manual('undo');
  assert.equal(h.state().board.currentNodeId,'dock');
  assert.equal(h.state().coop.characters[added].name,'新伙伴');
  assert.equal(h.state().coop.characters[id],undefined);
  assert.equal(h.state().board.nodes.watch.coop,undefined);
});

test('改写已在同楼核对失败的演出，重新结算和恢复原文分别重放对应的归档',async t=>{
  const h=setup(t,{
    prepareCoopCapsule:async()=>capsule(),
    start:async opts=>{
      const map=generateChapterSkeleton({layers:5,width:5,seed:4,coopSlots:opts.coopSlots});
      const raw=fixture();
      Object.assign(raw.nodes.watch,{type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
      return raw;
    },
    settleReply:async()=>({flags:[],recap:'留在钟楼',coopEvent:{progressed:true,completed:false}}),
  });
  const id=await h.add('同伴');
  await h.app.manual('start',{coopIds:[id]});
  h.ctx.chat.push({is_user:true,mes:'我去钟楼'});
  const reply={mes:'暴雨冲散了众人'};
  const base=h.state().revision;
  h.ctx.chat.push(reply);
  append(reply,{kind:'turn',id:'enter',base,decision:advance()});
  append(reply,{kind:'settle',id:'original',base:'enter',text:reply.mes,result:{flags:[],recap:'遇阻'}});
  await h.app.manual('coop',{type:'fail',id,reason:'暴雨冲散了众人'});
  assert.equal(h.state().coop.characters[id].failures.length,1);
  reply.mes='大家找到了避雨处';
  assert.equal(resettlementReply(h.ctx.chat,h.state()),reply);
  await h.app.manual('resettle');
  assert.deepEqual(h.state().coop.characters[id].failures,[]);
  assert.equal(h.state().board.nodes.watch.coop.turnsPlayed,1);
  h.rewrite(2,'暴雨冲散了众人');
  assert.equal(h.state().coop.characters[id].failures.length,1);
  assert.equal(h.state().board.nodes.watch.coop.status,'failed');
});

async function prepareConfirmation(h,plan,id,input) {
  const target=plan-1;
  const roster = applyCoopAction(emptyCoop(), {
    type: 'add', id, name: '菲碧', rankPlan: plan, createdAt: '2026-12-11',
  });
  Object.assign(roster.characters[id], {
    affinity: COOP_THRESHOLDS[plan][target - 1], rank: target - 1, locked: true, pendingTargetRank: target,
    summaries: Array.from({ length: target - 1 }, (_, i) => ({
      rank: i + 1, summary: '已修复航标', change: '更加信任', choice: '共同守望', result: '已通航',
      openThreads: [], resolvedThreads: [],
    })),
  });
  roster.pendingQueue.push(id);
  await h.app.manual('coop', { type: 'import', text: exportCoop(roster, JSON.stringify([null, null, h.ctx.chatId])) });
  const kate = await h.add('凯特', 2);
  await h.app.manual('start', { coopIds: [id] });
  for (const [i, decision] of [advance(), verdict('stay')].entries()) {
    const userText = i ? input : '去钟楼赴约';
    const reply = { mes: i ? '同伴接稳钥匙，点亮了航灯，在灯下等待我的表态。' : '同伴拿出钥匙，问我愿不愿意守灯。' };
    const turn = { id: 'turn' + i, kind: 'turn', base: h.state().revision, decision };
    h.ctx.chat.push({ is_user: true, mes: userText }, reply);
    append(reply, turn);
    append(reply, { kind: 'settle', id: 'settle' + i, base: turn.id, text: reply.mes, result: {
      flags: [], recap: reply.mes, coopEvent: { progressed: true, completed: false }, ...(i && { coopPlayerResponded: true }),
    } });
  }
  return kate;
}

for (const plan of [4, 7, 10]) {
  test('Rank ' + (plan - 1) + ' 末轮停笔后，玩家确认关系即可依据同一楼归档', async t => {
    const id = 'phoe', target = plan - 1;
    const relationship = plan === 7 ? 'lover' : 'friend';
    const input = '我接过备用钥匙，愿意为你守灯。';
    let answered = false, calls = 0;
    const h = setup(t, {
      prepareCoopCapsule: async () => ({ ...capsule(), requiresRelationship: true }),
      start: async ({ coopSlots }) => {
        const map = generateChapterSkeleton({ layers: 5, width: 5, seed: 4, coopSlots });
        const board = fixture();
        Object.assign(board.nodes.watch, { type: 'coop', coop: Object.values(map.nodes).find(n => n.coop).coop });
        return board;
      },
      settleReply: async (board, text, signal, coop, options) => {
        assert.equal(coop.characters[id].rank, target - 1);
        assert.equal(board.nodes.watch.coop.confirmedRelationship, relationship);
        assert.equal(text, '同伴接稳钥匙，点亮了航灯，在灯下等待我的表态。');
        assert.deepEqual(options, { archiveConfirmed: true, skipAffinity: true, playerInput: input });
        return judge.settleReply(board, text, signal, coop, options);
      },
    });
    const judge = createDirector(() => h.ctx, () => DEFAULTS, async (_ctx, _settings, prompt) => {
      calls++;
      assert.doesNotMatch(prompt, /coopAffinity|凯特/);
      return answered ? result : { flags: [], recap: '等待回应', coopEvent: { progressed: false, completed: false } };
    });
    const kate = await prepareConfirmation(h,plan,id,input);
    await h.app.manual('coop', { type: 'confirm', id, relationship });
    const confirmed = h.state().revision;
    await assert.rejects(h.app.manual('coop', { type: 'archive', id }), /尚未满足升阶条件/);
    assert.equal(h.state().revision, confirmed);
    answered = true;
    await h.app.manual('coop', { type: 'archive', id });
    const { board, coop } = h.state();
    assert.equal(calls, 2);
    assert.equal(board.nodes.watch.coop.status, 'completed');
    assert.equal(coop.characters[id].rank, target);
    assert.equal(coop.characters[kate].affinity, 2);
    assert.deepEqual(coop.characters[kate].affinityLog, []);
    assert.equal(coop.characters[id].relationship, relationship);
    assert.equal(coop.characters[id].summaries.at(-1).result, event.summary.result);
    assert.equal(board.flags.filter(f => f.id === board.nodes.watch.coop.boonId).length, 1);
  });
}

test('角色维护以存档聊天头为准，新 Swipe 和删末楼保留；验证失败只回滚当次操作', async t => {
  const h = setup(t, {});
  const { ctx } = h;
  ctx.chat.push({ mes: '新回复', swipe_id: 0 });
  ctx.chatMetadata = {};
  ctx.groupId = 'group';
  ctx.getRequestHeaders = () => ({});
  let disk, omitHeader = false, networkFailure = false;
  ctx.saveChat = async () => {
    disk = structuredClone([{ chat_metadata: omitHeader ? {} : ctx.chatMetadata }, ...ctx.chat]);
  };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/chats/group/get');
    if (networkFailure) throw Error('暂时离线');
    return Response.json(disk);
  });
  const id = await h.add('菲碧', 0);
  const reply = ctx.chat.at(-1);
  reply.swipe_id = 1;
  assert.equal(h.state().coop.characters[id].name, '菲碧');
  await h.app.manual('coop', { type: 'edit', id, name: '菲碧·守灯人', notes: '保管备用钥匙' });
  reply.swipe_id = 2;
  assert.equal(h.state().coop.characters[id].notes, '保管备用钥匙');
  omitHeader = true;
  await assert.rejects(h.app.manual('coop', { type: 'delete', id }), /存档未写入/);
  assert.equal(ctx.chatMetadata.storyGridCoopOps.length, 2);
  assert.equal(metadata(reply).ops?.length ?? 0, 0);
  assert.ok(h.state().coop.characters[id]);
  ctx.chat.pop();
  assert.equal(h.state().coop.characters[id].name, '菲碧·守灯人');
  omitHeader = false;
  networkFailure = true;
  await assert.rejects(h.app.manual('coop', { type: 'edit', id, name: '菲碧', notes: '已交班' }),
    error => error.unverified && /请刷新聊天核对/.test(error.message));
  assert.equal(h.state().coop.characters[id].notes, '已交班');
});

test('旧版宿主无 chatMetadata 时，从首条消息恢复最新楼切换 Swipe 前创建的名单', async t => {
  const h = setup(t, {});
  h.ctx.chat.push({ mes: '临时回复', swipe_id: 0 });
  const id = await h.add('渡口守卫', 0);
  h.ctx.chat.at(-1).swipe_id++;
  assert.equal(h.state().coop.characters[id].name, '渡口守卫');
  h.ctx.chat.pop();
  assert.equal(h.state().coop.characters[id].name, '渡口守卫');
});

test('历史章间正文改写后可维护角色并开局，当前闲聊结算显式传入本轮玩家输入', async t => {
  let id;
  const h = setup(t, {
    start: async () => fixture(),
    settleIdle: async (_coop, _text, _signal, { playerInput }) => {
      assert.equal(playerInput, '我和你一起守灯。');
      return { coopAffinity: [{ id, delta: 3, reason: '共同守夜' }] };
    },
  });
  id = await h.add('看守', 0);
  h.ctx.chat.push({ is_user: true, mes: '我和你一起守灯。' }, { mes: '她点了点头。' });
  await h.app.manual('coopIdle');
  h.ctx.chat.push({ mes: '次日清晨。' });
  h.ctx.chat[2].mes = '她没有听到。';
  assert.equal(h.state().staleSettlement, null);
  await h.app.manual('coop', { type: 'edit', id, name: '老看守' });
  await h.add('新同伴', 0);
  await h.app.manual('start');
  assert.equal(h.state().board.status, 'active');
  assert.equal(h.state().coop.characters[id].name, '老看守');
});

test('智能模式主线好感仅在新触及门槛时读回，空列表、冻结和日常增减不读回', async t => {
  let id, affinity, readbacks = 0;
  const h = setup(t, {
    start: async () => fixture(), decide: async () => verdict('stay'),
    settleReply: async () => ({ flags: [], recap: '短暂交谈', coopAffinity: affinity }),
  });
  h.ctx.chatMetadata = {};
  h.ctx.groupId = '港口';
  h.ctx.getRequestHeaders = () => ({});
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/chats/group/get');
    readbacks++;
    return Response.json([{ chat_metadata: h.ctx.chatMetadata }, ...h.ctx.chat]);
  });
  id = await h.add('看守', 1);
  await h.app.manual('start');
  for (const [rows, expected] of [[[], 0], [[{ id, delta: 0, reason: '例行问候' }], 0],
    [[{ id, delta: 2, reason: '协力点灯' }], 0],
    [[{ id, delta: -1, reason: '失约' }], 0],
    [[{ id, delta: 28, reason: '达到门槛' }], 1],
    [[{ id, delta: 1, reason: '已冻结' }], 0]]) {
    affinity = rows;
    readbacks = 0;
    h.ctx.chat.push({ is_user: true, mes: '继续聊天。' });
    await globalThis.storyGridInterceptor(null, 0, null, 'normal');
    const reply = { mes: '看守继续值夜。' };
    h.ctx.chat.push(reply);
    await h.events.received(h.ctx.chat.length - 1, 'normal');
    while (h.app.engine.settling) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(metadata(reply).ops.map(op => op.kind), ['turn', 'settle']);
    assert.equal(readbacks, expected);
  }
  assert.equal(h.state().coop.characters[id].affinity, 30);
  assert.equal(h.state().coop.characters[id].locked, true);
});

test('中止开局须等当前胶囊落盘才释放操作锁，已存胶囊可复用', async t => {
  let chapters = 0, saves = 0, release, onSave;
  const saving = new Promise(resolve => { onSave = resolve; });
  const h = setup(t, {
    prepareCoopCapsule: async () => capsule(),
    start: async () => { chapters++; return fixture(); },
  });
  const id = await h.add('灯塔看守');
  h.ctx.saveChat = () => {
    if (++saves === 1) {
      onSave();
      return new Promise(resolve => { release = resolve; });
    }
    return true;
  };
  const controller = new AbortController();
  const pending = h.app.manual('start', { coopIds: [id] }, controller.signal);
  await saving;
  controller.abort();
  // The original chat's save lock is separate from the in-flight form request.
  h.ctx.chatId = 'another';
  await assert.rejects(h.app.manual('start', {}), /请等待本轮操作结束/);
  h.ctx.chatId = 'qa';
  release(true);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(chapters, 0);
  assert.ok(h.state().coop.capsules[id]);
  await h.app.manual('start', { coopIds: [id] });
  assert.equal(chapters, 1);
});

test('在旧档角色建档的同一楼编辑后换新 Swipe，仍能从聊天级日志恢复静态资料', async t => {
  const h = setup(t, {});
  h.ctx.chatMetadata = {};
  const reply = { mes: '港口的新同伴', swipe_id: 0 };
  h.ctx.chat.push(reply);
  append(reply, { kind: 'coop', id: 'old-add', base: null, action: {
    type: 'add', id: 'guard', name: '守卫', aliases: ['船长'], rankPlan: 7, initialAffinity: 2, createdAt: '2026-12-10',
  } });
  await h.app.manual('coop', { type: 'edit', id: 'guard', name: '灯塔守卫', notes: '修过航灯' });
  reply.swipe_id = 1;
  const p = h.state().coop.characters.guard;
  assert.ok(p);
  assert.deepEqual([p.name, p.notes, p.aliases, p.rankPlan, p.affinity], ['灯塔守卫', '修过航灯', ['船长'], 7, 2]);
  assert.equal(p.rank, 0);
});

test('末楼建档、改名和缓存胶囊后，自动续写与手动重结算仍回到同一回合', async t => {
  const texts = [];
  const h = setup(t, {
    start: async options => {
      if (options?.coopSlots?.length) throw Error('未开新章');
      return fixture();
    },
    decide: async () => verdict('stay'),
    prepareCoopCapsule: async () => capsule(),
    settleReply: async (_board, text, _signal, _coop, options) => {
      texts.push(text);
      assert.equal(options.playerInput, '我去看灯。');
      return { flags: [], recap: text };
    },
  });
  h.ctx.chatMetadata = {};
  await h.app.manual('start');
  h.ctx.chat.push({ is_user: true, mes: '我去看灯。' });
  await globalThis.storyGridInterceptor(null, 0, null, 'normal');
  const reply = { mes: '看守点头。', swipe_id: 0 };
  h.ctx.chat.push(reply);
  const index = h.ctx.chat.length - 1;
  await h.events.received(index, 'normal');
  const done = async () => {
    while (h.app.engine.settling) await new Promise(resolve => setImmediate(resolve));
  };
  await done();
  const id = await h.add('看守');
  await h.app.manual('coop', { type: 'edit', id, name: '守灯人' });
  await assert.rejects(h.app.manual('start', { coopIds: [id] }), /未开新章/);
  assert.ok(metadata(reply).ops.some(op => op.kind === 'coopCache'));
  await globalThis.storyGridInterceptor(null, 0, null, 'continue');
  reply.mes += '航道已通。';
  await h.events.received(index, 'appendFinal');
  await done();
  assert.equal(h.state().staleSettlement, null);
  h.rewrite(index, '风起，暂缓通航。');
  assert.equal(resettlementReply(h.ctx.chat, h.state()), reply);
  await h.app.manual('resettle');
  const { board, coop, staleSettlement } = h.state();
  assert.equal(staleSettlement, null);
  assert.equal(board.nodes[board.currentNodeId].recap, reply.mes);
  assert.equal(coop.characters[id].name, '守灯人');
  assert.equal(metadata(reply).ops.filter(op => op.kind === 'turn').length, 1);
  assert.deepEqual(texts, ['看守点头。', '看守点头。航道已通。', '风起，暂缓通航。']);
});

test('在当前 Swipe 删除角色，再翻阅曾与其互动的旧 Swipe，仍能完整回放', async t => {
  const h = setup(t, {});
  h.ctx.chatMetadata = {};
  const id = await h.add('海灯守卫', 0);
  const reply = { mes: '起雾，一起点灯。', swipe_id: 1 };
  h.ctx.chat.push(reply);
  const base = h.state().revision;
  append(reply, { kind: 'coopIdle', id: 'alt-idle', base, text: reply.mes,
    affinity: [{ id, delta: 2, reason: '协力' }] });
  reply.swipe_id = 0;
  reply.mes = '放晴，轮流值班。';
  append(reply, { kind: 'coopIdle', id: 'first-idle', base, text: reply.mes,
    affinity: [{ id, delta: 1, reason: '值班' }] });
  await h.app.manual('coop', { type: 'delete', id });
  reply.swipe_id = 1;
  reply.mes = '起雾，一起点灯。';
  assert.equal(h.state().revision, 'alt-idle');
  assert.equal(h.state().coop.characters[id], undefined);
});

test('判路落盘、请求中及回放时插件改写均不撤销本分支的结算', async t => {
  let finish, calls=0;
  const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
    settleReply:async()=>{ calls++; return new Promise(resolve=>{finish=resolve;}); }});
  await h.app.manual('start');
  h.ctx.chat.push({is_user:true,mes:'接应'});
  await h.app.engine.intercept();
  const r={mes:'接应。\n\n\n进门。',swipe_id:0,swipe_info:[{}]};
  h.ctx.chat.push(r);
  h.ctx.saveChat=async()=>{ r.mes=r.mes.replace('\n\n\n','\n'); h.events.edit(2); return true; };
  await h.events.received(2,'normal');
  assert.equal(calls,1);
  h.app.render();
  assert.equal(document.querySelector('#sg-floating-pill').textContent,'🗺️ 剧情棋盘（正在结算…）');
  r.mes+='\n<StatusPlaceHolderImpl/>'; h.events.edit(2);
  h.rewrite(2, r.mes+'  ');
  finish({flags:[],recap:'进门。'}); await tick();
  r.mes+='\n任意插件附文'; h.events.updated(2);
  const copy=structuredClone(h.ctx.chat);
  assert.equal(metadata(copy[2]).ops.at(-1).kind,'settle');
  assert.equal(replay(copy).staleSettlement,null);
  assert.equal(previousSettlement(copy,2).result.recap,'进门。');
  copy[2].swipe_id=1;
  assert.equal(replay(copy).revision,metadata(copy[0]).ops[0].id);
});

test('第三方改写保留已结算版本，可从地图按当前正文重算，插件后处理不打断请求', async t => {
  let finish;
  const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
    settleReply:async(_,text)=> text==='原文' ? {flags:[],recap:text} :
      new Promise(resolve=>{finish=()=>resolve({flags:[],recap:text});})});
  await h.app.manual('start');
  const r=await deliverTurn(h,'走','原文');
  r.mes='第三方改写'; h.events.edit(2);
  h.app.map.open();
  assert.equal(h.state().staleSettlement,null);
  const button=[...document.body.descendants()].find(e=>e.textContent==='按当前正文重新结算');
  button.click();
  r.mes+='插件随后加的字'; h.events.edit(2);
  finish(); await tick();
  const state=replay(structuredClone(h.ctx.chat));
  assert.equal(state.staleSettlement,null);
  assert.equal(state.board.nodes[state.board.currentNodeId].recap,'第三方改写');
  assert.equal(metadata(r).ops.filter(op=>op.kind==='turn').length,1);
});

test('手动选择外部修改的正文后重算失败，重载仍提示重算', async t => {
  const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
    settleReply:async(_,text)=>{if(text!=='原文') throw Error('超时');return {flags:[],recap:text};}});
  await h.app.manual('start');
  const r=await deliverTurn(h,'走','原文');
  let saved;
  h.ctx.saveChat=async()=>{saved=structuredClone(h.ctx.chat);};
  r.mes='第三方改写';
  h.app.map.open();
  byLabel('按当前正文重新结算').click();
  await tick();
  assert.equal(replay(saved).staleSettlement.index,2);
});

for (const next of [null, 1]) test('离开未保存的编辑框后，插件附文不能算作手改 · ' + (next ? '切换用户楼' : '退出编辑'), async t => {
  const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
    settleReply:async(_,text)=>({flags:[],recap:text})});
  await h.app.manual('start');
  const reply=await deliverTurn(h,'走','出门');
  const first=h.state().revision;
  const editor=h.edit(2);
  editor.input('丢弃的草稿');
  if (next) h.edit(next);
  editor.detach();
  reply.mes+='插件附文';
  h.events.updated(2);
  assert.equal(h.state().revision,first);
});

test('切换编辑楼层时，迟到的旧楼提交和新楼输入都能保留', async t => {
  const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
    settleReply:async(_,text)=>({flags:[],recap:text})});
  await h.app.manual('start');
  const first=await deliverTurn(h,'走','出门');
  const second=await deliverTurn(h,'等','等船');
  const a=h.edit(2);
  a.input('回屋');
  const b=h.edit(4);
  first.mes='回屋';
  a.detach();
  h.events.edit(2);
  assert.equal(metadata(first).bodyId,null);
  b.input('过桥');
  second.mes='过桥';
  b.end();
  assert.equal(metadata(second).bodyId,null);
});

test('从编辑框进入，别楼通知和自动保存不吞掉最终手改', async t => {
  const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
    settleReply:async(_,text)=>({flags:[],recap:text})});
  await h.app.manual('start');
  const r=await deliverTurn(h,'走','出门');
  const editor=h.edit(2,true);
  h.events.edit(2);
  editor.input('回屋');
  h.events.edit(2);
  r.mes='回屋'; h.events.updated(2);
  h.events.edit(1);
  assert.equal(h.state().staleSettlement,null);
  h.events.edit(2);
  assert.equal(h.state().staleSettlement.index,2);
});

test('插件追加后仅改排版保留原结算，改剧情再恢复显示原文也能找回', async t => {
  const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
    settleReply:async(_,text)=>({flags:[],recap:text})});
  await h.app.manual('start');
  const r=await deliverTurn(h,'走','出门');
  const first=h.state().revision;
  r.mes+='附文';
  h.rewrite(2,r.mes+'  \n[igs-img:1]');
  assert.equal(h.state().revision,first);
  const displayed=r.mes;
  h.rewrite(2,'回屋');
  assert.equal(h.state().staleSettlement.index,2);
  await h.app.manual('resettle');
  h.rewrite(2,displayed);
  assert.equal(replay(structuredClone(h.ctx.chat)).revision,first);
});

test('只有原生编辑器的真实输入在结束后保留才要求重算，含自动保存后取消', async t => {
  const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
    settleReply:async(_,text)=>({flags:[],recap:text})});
  await h.app.manual('start');
  const r=await deliverTurn(h,'走','出门');
  const first=h.state().revision;
  h.edit(2).end();
  let editor=h.edit(2);
  editor.input('另一个版本',false); r.mes='另一个版本'; editor.end();
  assert.equal(h.state().revision,first);
  editor=h.edit(2);
  editor.input('草稿'); editor.input(r.mes); editor.end();
  editor=h.edit(2);
  editor.input('丢弃'); editor.end(true);
  editor=h.edit(2);
  editor.input('取消的草稿'); r.mes+='插件尾注'; editor.end(true);
  assert.equal(h.state().revision,first);
  editor=h.edit(2);
  editor.input('回屋'); r.mes='回屋'; h.events.updated(2);
  assert.equal(h.state().revision,first);
  await editor.end(true);
  assert.equal(replay(structuredClone(h.ctx.chat)).staleSettlement.index,2);
  await h.app.manual('resettle');
  assert.equal(h.state().staleSettlement,null);
  editor=h.edit(2); editor.input('出门'); r.mes='出门'; await editor.end();
  assert.equal(h.state().revision,first);
});

test('无编辑通知的正文变化不影响结算，切换同号 Swipe 的分支身份则放弃旧结果', async t => {
  for (const switched of [false, true]) await t.test(String(switched), async t => {
    let finish;
    const h=setup(t,{start:async()=>fixture(), decide:async()=>verdict('stay'),
      settleReply:async()=>new Promise(resolve=>{finish=resolve;})});
    await h.app.manual('start');
    const r=await deliverTurn(h,'同行','到岸。');
    r.mes='插件替换整段正文';
    if (switched) writeMetadata(r,{branchId:'replacement'});
    finish({flags:[],recap:'到岸'}); await tick();
    assert.equal(metadata(r).ops.at(-1).kind,switched?'turn':'settle');
  });
});

for (const action of ['插图', '改写', '回忆清理']) {
  test('楼后请求期间的编辑事件 · ' + action, async t => {
    let release, id, calls = 0;
    const h = setup(t, {
      start: async () => fixture(), decide: async () => verdict('stay'),
      settleReply: async () => {
        calls++;
        await new Promise(resolve => { release = resolve; });
        return { flags:[], recap:'合作', coopAffinity:[{id,delta:2,reason:'默契配合'}] };
      },
    });
    id = await h.add('看守', 1);
    await h.app.manual('start');
    const user = {is_user:true, mes:'<本轮用户输入>接应</本轮用户输入>\n<recall>旧事</recall>'};
    h.ctx.chat.push(user);
    await globalThis.storyGridInterceptor(null,0,null,'normal');
    const reply = {mes:'接应。\n\n进门。'};
    h.ctx.chat.push(reply);
    await h.events.received(2,'normal');
    assert.ok(h.app.engine.settling);
    if (action === '插图') reply.mes='接应。\n[igs-img:1]\n\n进门。';
    if (action === '改写') h.rewrite(2,'拒绝入内。');
    if (action === '回忆清理') user.mes='<本轮用户输入>接应</本轮用户输入>';
    h.events.edit(action === '回忆清理' ? 1 : 2);
    release();
    await new Promise(setImmediate);
    assert.equal(calls,1);
    assert.equal(h.state().coop.characters[id].affinity,action === '改写' ? 1 : 3);
    assert.equal(h.state().affinityHistory.length,1);
    assert.equal(h.state().affinityHistory[0].status,action === '改写' ? 'missing' : 'settled');
  });
}

test('章间判分期间插件追加状态栏，超时仍可重试，成功只计一次',async t=>{
  let calls=0, fail;
  const h=setup(t,{settleIdle:async()=>{
    if (!calls++) return new Promise((_,reject)=>{fail=reject;});
    return {coopAffinity:[{id,delta:2,reason:'照料'}]};
  }});
  const id=await h.add('看守',0);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  h.ctx.chat.push({is_user:true,mes:'递上热汤'},{mes:'收下热汤'});
  h.app.map.open();
  const pending=h.events.received(2,'normal');
  await tick();
  h.ctx.chat[2].mes+='任意状态栏';
  h.events.edit(2);
  fail(Error('超时'));
  await pending;
  assert.equal(calls,1);
  byLabel('重试章间好感结算').click();
  await tick();
  assert.equal(h.state().coop.characters[id].affinity,2);
  assert.equal(calls,2);
});

test('章间首次漏判能从地图重试，成功后只记一次并撤掉入口', async t=>{
  let id, calls=0;
  const h=setup(t,{settleIdle:async()=>{
    if (!calls++) throw Error('缺少 coopAffinity');
    return {coopAffinity:[{id,delta:2,reason:'照料'}]};
  }});
  id=await h.add('看守',0);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  h.ctx.chat.push({is_user:true,mes:'递上热汤'},{mes:'收下热汤'});
  h.app.map.open();
  await h.events.received(2,'normal');
  const warning=document.querySelector('#sg-settlement-warning');
  assert.ok(warning);
  const retry=[...warning.descendants()].find(e=>e.textContent==='重试章间好感结算');
  retry.click();
  retry.click();
  await new Promise(setImmediate);
  assert.equal(calls,2);
  assert.equal(h.state().coop.characters[id].affinity,2);
  assert.ok(!document.querySelector('#sg-settlement-warning'));
});

for (const enabled of [true, false]) {
  test('改写章间末楼可手动补算，禁用连点、保留错误并支持重试 · 自动结算 ' + enabled, async t => {
    let calls = 0, id, reject;
    const h = setup(t, { settleIdle: async () => {
      if (++calls === 2) return new Promise((_, fail) => { reject = fail; });
      return { coopAffinity: [{id, delta: calls, reason: '值班'}] };
    } });
    id = await h.add('凯特', 0);
    h.ctx.extensionSettings.storyGrid.coopIdleSettlement = true;
    h.ctx.chat.push({is_user:true, mes:'守灯'}, {mes:'接班。'});
    await h.events.received(2, 'normal');
    h.ctx.extensionSettings.storyGrid.coopIdleSettlement = enabled;
    h.rewrite(2, '共同守灯。');
    h.app.map.open();
    const warning = () => document.querySelector('#sg-settlement-warning');
    const button = label => [...warning().descendants()].find(e => e.textContent === label);
    assert.ok(button('本楼章间正文已变更，好感结算尚未更新。'));
    const first = button('补结算章间好感');
    first.click();
    first.click();
    assert.ok(button('正在结算章间好感…'));
    assert.equal(document.querySelector('#sg-floating-pill').textContent,'🗺️ 剧情棋盘（正在结算章间好感…）');
    assert.ok(button('结算中…').disabled);
    assert.equal(calls, 2);
    reject(Error('模拟超时'));
    await new Promise(setImmediate);
    assert.equal(warning().role, 'alert');
    assert.ok(button('章间好感结算失败：模拟超时'));
    button('重试章间好感结算').click();
    await new Promise(setImmediate);
    assert.ok(!warning());
    assert.equal(h.state().idleStale, null);
    assert.equal(h.state().coop.characters[id].affinity, 3);
    first.click(); // A detached button must not re-score an already repaired reply.
    assert.equal(calls, 3);
  });
}

for (const type of ['continue', 'appendFinal']) {
  test('章间续写容许同楼角色维护和企划缓存，按新正文只结算一次 · ' + type, async t => {
    let id;
    const calls = [];
    const h = setup(t, { settleIdle: async (coop, text) => {
      calls.push([text, coop.characters[id].notes]);
      return {coopAffinity: [{id, delta: calls.length, reason: text}]};
    } });
    id = await h.add('凯特', 0);
    h.ctx.extensionSettings.storyGrid.coopIdleSettlement = true;
    const reply = {mes:'见面。'};
    h.ctx.chat.push({is_user:true, mes:'同行'}, reply);
    await h.events.received(2, 'normal');
    await h.app.manual('coop', {type:'edit', id, name:'凯特', notes:'守灯人'});
    append(reply, {kind:'coopCache', id:'old-cache', base:'expired', action:{id}});
    await globalThis.storyGridInterceptor(null, 0, null, 'continue');
    reply.mes += '一起巡夜。';
    await h.events.received(2, type);
    await h.events.received(2, type);
    assert.deepEqual(calls, [['见面。',''],['见面。一起巡夜。','守灯人']]);
    assert.equal(h.state().idleStale, null);
    assert.equal(h.state().coop.characters[id].affinity, 2);
    assert.equal(metadata(reply).ops.filter(o=>o.kind==='coopIdle').length, 2);
    reply.mes += '其他改写。';
    append(reply, {kind:'coop', id:'other', base:'expired', control:{type:'confirm'}});
    await h.events.received(2, type);
    assert.equal(calls.length, 2);
  });
}

const tick = () => new Promise(setImmediate);
async function deliverTurn(h, input, text) {
  h.ctx.chat.push({is_user:true,mes:input});
  await h.app.engine.intercept('normal');
  const reply = {mes:text};
  h.ctx.chat.push(reply);
  await h.events.received(h.ctx.chat.length - 1, 'normal');
  await tick();
  return reply;
}

const triggerEvent = (h, id) => h.app.manual('coop', {type:'trigger', id});
const currentEvent = h => {
  const { board } = h.state();
  return board?.nodes[board.currentNodeId]?.coop;
};

for (const mode of ['manual', 'auto', 'always']) {
  test('独立触发模式开局不预编入角色，即使表单仍有旧勾选 · ' + mode, async t => {
    const h = setup(t, { start: async options => {
      assert.deepEqual(options.coopSlots, []);
      assert.deepEqual(options.coopIds, []);
      return fixture();
    } });
    const id = await h.add('菲碧');
    h.ctx.extensionSettings.storyGrid.coopTrigger = mode;
    await h.app.manual('start', {coopIds:[id], coopSlots:[{}]});
    assert.deepEqual(h.state().coop.pendingQueue, [id]);
    assert.ok(Object.values(h.state().board.nodes).every(n => !n.coop));
  });
}

for (const chapter of [false, true]) {
  test('手动安排后下一次生成融入首轮，归档回到原进度 · ' + (chapter ? '副本中' : '章间'), async t => {
    let plans = 0, injected;
    const h = setup(t, {
      start: async () => fixture(),
      prepareCoopCapsule: async () => { plans++; return capsule(); },
      decide: async () => verdict('stay'),
      settleIdle: async () => ({coopOpened:true}),
      settleReply: async b => b.standaloneCoop ? result : {flags:[],recap:'看见旧灯',coopOpened:true},
    });
    const id = await h.add('菲碧'), waiting = await h.add('阿晴'), low = await h.add('店长', 2);
    await assert.rejects(triggerEvent(h, id), /手动触发/);
    h.ctx.extensionSettings.storyGrid.coopTrigger = 'manual';
    if (chapter) await h.app.manual('start', {});
    const before = h.state().board;
    await assert.rejects(triggerEvent(h, low), /尚未就绪/);
    await triggerEvent(h, id);
    assert.deepEqual(h.state().board,before);
    assert.equal(h.state().scheduledCoop.slot.characterId,id);
    assert.equal(h.ctx.chat[0].mes,'开场');
    await assert.rejects(triggerEvent(h, waiting), /羁绊/);
    await assert.rejects(h.app.manual('start', {}), /羁绊/);
    h.ctx.setExtensionPrompt = (_,text) => { injected = text; };
    h.ctx.loadWorldInfo = async () => ({entries:[
      {comment:'[sg_coop_forms]',disable:false,content:'在雨里交换信物'},
      {comment:'[sg_coop_rank_4]',disable:false,content:'## Rank 1\n主动托付\n## Rank 2\n未来剧情'},
    ]});
    h.ctx.chat.push({is_user:true,mes:'我看看灯塔。'});
    await h.app.engine.intercept('normal');
    for (const text of ['本楼羁绊首轮','菲碧','共同修灯','询问安排','主动托付','在雨里交换信物'])
      assert.ok(injected.includes(text),text);
    if (chapter) assert.match(injected,/当前格剧本/);
    assert.doesNotMatch(injected,/未来剧情|完成交接|同行凭据/);
    assert.ok(!h.state().board?.standaloneCoop);
    const reply={mes:'窗外下起了雨。'+opening+'灯影落在她的手上。'};
    const raw=reply.mes;
    h.ctx.chat.push(reply);
    await h.events.received(2,'normal');
    await tick();
    assert.equal(reply.mes,raw);
    assert.ok(h.state().board.standaloneCoop);
    assert.equal(currentEvent(h).turnsPlayed,1);
    assert.equal(h.state().scheduledCoop,undefined);
    assert.deepEqual(h.state().coop.pendingQueue,[waiting]);
    await assert.rejects(h.app.manual('coop',{type:'archive',id}),/回应/);
    assert.equal(currentEvent(h).stage, 'resolution');
    assert.equal(currentEvent(h).playerResponded,false);
    await deliverTurn(h,'我来修灯芯。','灯亮了，今后可以一起照看渡口。');
    const prompt=metadata(h.ctx.chat.at(-2)).receipt.prompt;
    assert.match(prompt,/第 2\/2 轮/);
    assert.match(prompt,/完成交接/);
    assert.doesNotMatch(prompt,/等待玩家下一次回应|在雨里交换信物|主动托付|询问安排/);
    assert.match(prompt,chapter ? /看见旧灯/ : /上一楼实际发生的互动/);
    assert.equal(plans,1);
    const end = h.state();
    assert.equal(end.coop.characters[id].rank, 1);
    assert.equal(end.coop.characters[id].summaries.length, 1);
    assert.deepEqual(end.coop.pendingQueue, [waiting]);
    if (chapter) {
      assert.deepEqual(end.board.edges, before.edges);
      assert.equal(end.board.currentNodeId, before.currentNodeId);
      assert.ok(end.board.flags.some(f => f.text.includes(event.boon)));
    } else assert.equal(end.board, null);
    assert.deepEqual(replay(structuredClone(h.ctx.chat)), end);
  });
}

test('独立事件可以在首次回应前暂缓，准备失败或存档写失败不会占用角色', async t => {
  let fail = true;
  const h = setup(t, {prepareCoopCapsule: async () => {
    if (fail) throw Error('企划失败');
    return capsule();
  }});
  const id = await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger = 'manual';
  await assert.rejects(triggerEvent(h, id), /企划失败/);
  fail = false;
  h.ctx.saveChat = async () => false;
  await assert.rejects(triggerEvent(h, id), /保存失败/);
  assert.equal(h.state().board, null);
  assert.deepEqual(h.state().coop.pendingQueue, [id]);
  h.ctx.saveChat = async () => true;
  await triggerEvent(h, id);
  await h.app.manual('coop', {type:'dismiss', id});
  assert.equal(h.state().board, null);
  assert.deepEqual(h.state().coop.pendingQueue, [id]);
  assert.deepEqual(h.state().coop.characters[id].failures, []);
});

for (const mode of ['auto','always']) {
  test('章间发前在多人中选一人，拒绝、无候选、重复通知不另请求 · ' + mode,async t=>{
    let pick, calls=0, reviews=0;
    const h=setup(t,{
      planCoop:async ({candidates})=>{
        calls++;
        assert.deepEqual(candidates.map(c=>c.name),['阿晴','菲碧']);
        return pick ? planFor(pick) : null;
      },
      settleIdle:async (_coop,text,_s,opts)=>{
        reviews++;
        assert.equal(opts.opening.characterId,pick);
        assert.equal(opts.skipAffinity,true);
        return {coopOpened:true,coopAffinity:[{id:low,delta:5,reason:'无效更改'}]};
      },
    });
    const low=await h.add('小雪',1);
    h.ctx.extensionSettings.storyGrid.coopTrigger=mode;
    await deliverTurn(h,'你在吗？','四下无人。');
    assert.equal(calls,0);
    const a=await h.add('阿晴'), b=await h.add('菲碧');
    await deliverTurn(h,'看看港口','天色渐暗。');
    assert.equal(calls,1);
    pick=low;
    await deliverTurn(h,'走近灯塔。','小雪挥了挥手。');
    assert.equal(h.state().board,null);
    assert.equal(reviews,0);
    pick=b;
    const reply=await deliverTurn(h,'你还好吗？',opening);
    await h.events.received(h.ctx.chat.length-1,'normal');
    assert.deepEqual({calls,reviews},{calls:3,reviews:1});
    assert.equal(currentEvent(h).characterId,b);
    assert.equal(reply.mes,opening);
    assert.equal(currentEvent(h).turnsPlayed,1);
    assert.equal(h.state().coop.characters[low].affinity,1);
    assert.deepEqual(h.state().coop.pendingQueue,[a]);
    assert.equal(metadata(reply).ops.at(-1).triggerOnly,true);
    const other=structuredClone(h.ctx.chat);
    other[other.length-1]={mes:'另一条回复'};
    assert.equal(replay(other).board,null);
  });
}

test('章间好感达到门槛，下一次生成才可选中，核对与好感共用请求', async t => {
  let id, calls=0, plans=0;
  const h=setup(t,{
    planCoop:async()=>{plans++;return planFor(id);},
    settleIdle:async (_c,_text,_s,opts)=>{
      calls++;
      return {coopOpened:true, triggerId:id, coopAffinity:opts.opening?[]:[{id,delta:2,reason:'约定同行'}]};
    },
  });
  id=await h.add('菲碧',28);
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'auto',coopIdleSettlement:true});
  await deliverTurn(h,'一起守夜吧。','她笑着点头。');
  assert.deepEqual([calls,plans],[1,0]);
  assert.equal(h.state().coop.characters[id].affinity,30);
  assert.equal(h.state().board,null);
  await deliverTurn(h,'一起去灯塔。',opening);
  assert.deepEqual([calls,plans],[2,1]);
  assert.equal(currentEvent(h).targetRank,1);
});

for (const mode of ['auto', 'always']) {
  test('副本中按触发范围把企划并入判路，原路线只移动一次 · '+mode,async t=>{
    let id, plans=0, requests=0, decisions=0;
    const h=setup(t,{
      start:async()=>fixture(),
      decide:async (b,...args)=>{
        decisions++;
        if(b.standaloneCoop) return verdict('stay');
        return {...advance(),...(args.at(-1) && {coopPlan:planFor(id)})};
      },
      settleReply:async (b,_text,_s,_c,opts)=>{
        requests++;
        if(b.standaloneCoop) return result;
        assert.equal(!!opts.opening,mode==='always');
        return {recap:'抵达钟楼',flags:[],coopOpened:true};
      },
      planCoop:async()=>{plans++;return planFor(id);},
    });
    id=await h.add('菲碧');
    h.ctx.extensionSettings.storyGrid.coopTrigger=mode;
    await h.app.manual('start',{});
    const reply=await deliverTurn(h,'去钟楼','到达钟楼。菲碧拿出灯芯。');
    assert.deepEqual([requests,plans,decisions],[1,0,1]);
    assert.equal(reply.mes,'到达钟楼。菲碧拿出灯芯。');
    if(mode==='always'){
      assert.equal(currentEvent(h).characterId,id);
      assert.equal(metadata(reply).ops.at(-1).event.slot.characterId,id);
      assert.equal(metadata(reply).ops[0].decision.coopPlan,undefined);
      await deliverTurn(h,'我跟你一起守夜。','灯火重新亮起。');
      assert.equal(requests,2);
      assert.equal(h.state().coop.characters[id].rank,1);
    }
    assert.equal(h.state().board.currentNodeId,'watch');
  });
}

test('真实设置入口写入触发方式，管理角色可开始和暂缓，原章节结算报告仍可继承', async t => {
  const h = setup(t,{start:async () => fixture(), prepareCoopCapsule:async () => capsule()});
  const id = await h.add('菲碧');
  await h.app.manual('start', {});
  await h.app.manual('finish');
  const before = h.state();
  let saves = 0;
  h.ctx.saveSettingsDebounced = () => { saves++; };
  const find = text => [...document.body.descendants()].find(el => el.textContent === text);
  h.app.map.open('coop','settings');
  const picker = find('羁绊事件触发方式').parentNode.children[1];
  picker.value = 'manual';
  picker.dispatchEvent(new Event('change'));
  await tick();
  assert.equal(h.ctx.extensionSettings.storyGrid.coopTrigger, 'manual');
  assert.equal(saves, 1);
  find('管理角色').click();
  find('手动触发 · 菲碧').click();
  await tick();
  assert.equal(h.state().scheduledCoop.slot.characterId, id);
  assert.ok(!find('定位到路线图'));
  find('暂不演出').click();
  await tick();
  assert.deepEqual(chapterCarryOver(h.state().board), chapterCarryOver(before.board));
  assert.equal(h.state().completedAt,before.completedAt);
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
});

test('章间自动触发仅属于当前 Swipe，续写改判后不会把旧演出带回新楼', async t => {
  let id, plans = 0;
  const h = setup(t, {
    planCoop: async () => { plans++; return planFor(id); },
    settleIdle: async (_, text) => ({coopOpened: !text.includes('离开')}),
  });
  id = await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger = 'auto';
  const reply = {mes:'她来找你。', swipe_id:0, swipe_info:[{},{}], swipes:['她来找你。','无人。']};
  h.ctx.chat.push({is_user:true,mes:'我去守灯。'});
  await h.app.engine.intercept('normal');
  h.ctx.chat.push(reply);
  await h.events.received(2, 'normal');
  assert.equal(currentEvent(h).characterId, id);
  reply.swipe_id=1;
  reply.mes=reply.swipes[1];
  assert.equal(h.state().board, null);
  reply.swipe_id=0;
  reply.mes=reply.swipes[0];
  assert.equal(currentEvent(h).characterId, id);
  assert.equal(plans, 1);
  await h.app.engine.intercept('continue');
  reply.mes += '但她接到急报又离开了。';
  await h.events.received(2, 'appendFinal');
  assert.equal(h.state().board, null);
  assert.equal(h.state().idleStale, null);
  await deliverTurn(h,'我回家。','码头空无一人，众人离开。');
  assert.equal(h.state().staleSettlement, null);
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
  assert.equal(plans, 2);
});

test('真实裁判同次判路选人企划，正文后只核对事实，暂缓不改正文并可撤销原位移',async t=>{
  let id;
  const calls=[];
  const director=createDirector(()=>h.ctx,()=>h.ctx.extensionSettings.storyGrid,async (_ctx,_s,prompt)=>{
    if(prompt.includes('【羁绊事件时机与企划】')){
      calls.push('decide');
      return {...advance(),choices:[{id:'watch_gate',actionTitle:'进门', actionPrompt:'我推门。'}],coopPlan:planFor(id)};
    }
    calls.push('settle');
    assert.match(prompt,/coopOpened/);
    return {flags:[],recap:'菲碧在钟楼等候。',coopOpened:true};
  });
  const h=setup(t,{...director,start:async()=>fixture()});
  id=await h.add('菲碧');
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'always',judgeMode:'minimal'});
  await h.app.manual('start',{});
  const reply=await deliverTurn(h,'我去灯塔。',opening);
  assert.equal(reply.mes,opening);
  assert.deepEqual(calls,['decide','settle']);
  assert.equal(currentEvent(h).characterId,id);
  await h.app.manual('coop',{type:'dismiss',id});
  assert.equal(reply.mes,opening);
  assert.equal(h.state().board.currentNodeId,'watch');
  assert.equal(h.state().canUndo,true);
  await h.app.manual('undo');
  assert.equal(h.state().board.currentNodeId,'dock');
});

test('副本中准备羁绊企划失败，已判路线、好感和行动更新仍然落盘', async t => {
  let id;
  const h = setup(t, {
    start: async () => fixture(), decide: async () => advance(),
    settleReply: async () => ({recap:'一起抵达钟楼。', flags:[], triggerId:id,
      coopAffinity:[{id,delta:1,reason:'陪同'}],
      choices:[{id:'watch_gate',actionTitle:'问清钥匙来历', actionPrompt:'我问是谁留下了钥匙。'}]}),
    planCoop:async () => {throw Error('网络超时');},
  });
  id = await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='always';
  await h.app.manual('start',{});
  await deliverTurn(h,'前往钟楼。','我们在钟楼前见到了守卫。');
  assert.equal(h.state().board.currentNodeId,'watch');
  assert.equal(h.state().coop.characters[id].affinity,30);
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
  assert.equal(routes(h.state().board)[0].actionTitle,'问清钥匙来历');
});

test('补判不对已经生成的正文事后触发或拼接首幕', async t => {
  let id;
  const h = setup(t,{
    start:async () => fixture(),
    decide:async () => advance(),
    settleReply:async (_b,_text,_s,_c,options) => {
      assert.equal(options.opening,undefined);
      return {flags:[],recap:'旧友来访', triggerId:id};
    },
    planCoop:assert.fail,
  });
  id = await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='always';
  await h.app.manual('start',{});
  const input = '我去见守卫。', reply = {mes:'守卫身后站着菲碧。'};
  writeMetadata(reply,{turn:{base:h.state().revision,input,op:null}});
  h.ctx.chat.push({is_user:true,mes:input},reply);
  await h.app.manual('retryTurn');
  assert.equal(currentEvent(h),undefined);
  assert.equal(reply.mes,'守卫身后站着菲碧。');
  assert.deepEqual(metadata(reply).ops.map(op=>op.kind), ['turn','settle']);
});

test('手动企划请求期间切换分支，延迟到达的企划不写入另一版本', async t => {
  let finish;
  const h = setup(t,{prepareCoopCapsule:() => new Promise(resolve=>{finish=resolve;})});
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  const reply={mes:'相见', swipe_id:0, swipe_info:[{},{}], swipes:['相见','离别']};
  h.ctx.chat.push(reply);
  const task=triggerEvent(h,id);
  reply.swipe_id=1;
  reply.mes='离别';
  finish(capsule());
  await assert.rejects(task,/聊天或棋盘已改变/);
  assert.equal(h.state().board, null);
  assert.deepEqual(reply.swipe_info,[{},{}]);
});

for (const update of ['action','cost','title','unchanged']) {
  test('结算刷新后核对草稿和代价 · ' + update, async t => {
    let finish, chosen;
    const h = setup(t,{
      start: async () => fixture(),
      decide: async (b, input, edge) => { chosen = edge; return verdict('stay'); },
      settleReply: async () => new Promise(resolve => { finish = resolve; }),
    });
    await h.app.manual('start');
    await deliverTurn(h, '问路', '守卫抬头。');
    const old = h.state().board.edges[0];
    h.app.engine.select(old, true);
    const {id,actionTitle,actionPrompt,opportunityCost} = old;
    const change = {id,actionTitle,actionPrompt,opportunityCost};
    if (update === 'action') Object.assign(change,{actionTitle:'缴费',actionPrompt:'我缴费。'});
    if (update === 'title') change.actionTitle += '。';
    if (update === 'cost') change.opportunityCost = '耗尽所有钱币。';
    finish({flags:[],recap:'守卫说明通行规则',choices:[change]});
    await tick();
    const {board,revision} = h.state();
    assert.equal(board.edges[0].opportunityCost, change.opportunityCost);
    assert.equal(board.edges[0].actionPrompt, change.actionPrompt);
    assert.equal(!!h.app.engine.selectedEdge(board, revision),['unchanged','title'].includes(update));
    h.ctx.chat.push({is_user:true,mes:actionPrompt});
    await h.app.engine.intercept();
    assert.equal(chosen?.id,['unchanged','title'].includes(update) ? id : undefined);
  });
}

test('重推不能取消在途结算或吞掉补结算，补齐后重推可用', async t => {
  let reject, calls = 0;
  const h=setup(t,{
    start:async()=>fixture(), decide:async(b,i,e,refresh)=>verdict(refresh?'refresh':'stay'),
    settleReply:async()=> ++calls===1 ? new Promise((_, fail)=>{reject=fail;}) : {flags:[],recap:'灯亮'},
  });
  await h.app.manual('start');
  const reply=await deliverTurn(h,'查看','灯亮');
  await assert.rejects(h.app.manual('refresh'),/等待本轮结算/);
  assert.ok(h.app.engine.settling);
  reject(Error('超时'));
  await tick();
  await assert.rejects(h.app.manual('refresh'),/补结算本楼/);
  await h.app.manual('resettle');
  await h.app.manual('refresh');
  assert.deepEqual(metadata(reply).ops.map(o=>o.kind),['turn','settle','turn']);
  assert.equal(calls,2);
});

test('插图和占位符不能单独提交回合；中止正文须主动确认才能补算', async t => {
  let calls=0;
  const h=setup(t,{start:async()=>fixture(),decide:async()=>advance(),
    settleReply:async()=>{calls++;return {flags:[],recap:'到达'};}});
  await h.app.manual('start');
  for (const text of ['[igs-img:7]', '...\n[igs-img:7]', '[igs-img:2]…']) {
    const r=await deliverTurn(h,'前进',text);
    assert.equal(metadata(r).turn,undefined);
    assert.equal(h.state().board.currentNodeId,'dock');
  }
  const r=await deliverTurn(h,'前进','走到门口。');
  const i=h.ctx.chat.length-1;
  await h.app.engine.intercept('continue');
  r.mes+='门里有';
  h.ctx.streamingProcessor={messageId:i,isStopped:true,isFinished:false};
  await h.events.received(i,'appendFinal');
  h.ctx.streamingProcessor=null;
  assert.equal(calls,1);
  const old = globalThis.confirm;
  t.after(()=>{ if (old) globalThis.confirm=old; else delete globalThis.confirm; });
  globalThis.confirm=()=>false;
  await assert.rejects(h.app.manual('resettle'),/取消片段/);
  assert.equal(calls,1);
  globalThis.confirm=()=>true;
  await h.app.manual('resettle');
  assert.equal(calls,2);
  assert.equal(h.state().staleSettlement,null);
});

test('章间首次失败后插图、回忆清理和返回同分支可重试，换聊天、换行动或换 Swipe 不串用',async t=>{
  let calls=0;
  const h=setup(t,{settleIdle:async()=>{
    if(!calls++)throw Error('离线');
    return {coopAffinity:[{id,delta:2,reason:'值守'}]};
  }});
  const id=await h.add('守卫',0);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  const user={is_user:true,mes:'<本轮用户输入>守灯</本轮用户输入>\n回忆'}, r={mes:'守卫道谢。',swipe_id:0};
  h.ctx.chat.push(user,r);
  h.app.map.open();
  await h.events.received(2,'normal');
  function retry() {
    h.app.render();
    return [...document.body.descendants()].find(n=>n.textContent==='重试章间好感结算');
  }
  assert.ok(retry());
  r.mes+='\n[igs-img:1]'; h.events.edit(2);
  user.mes=user.mes.split('\n')[0]; h.events.edit(1);
  assert.ok(retry());
  r.swipe_id=1; h.events.swipe(); assert.equal(retry(),undefined);
  r.swipe_id=0; h.events.swipe(); assert.ok(retry());
  h.ctx.chatId='other'; h.events.changed(); assert.equal(retry(),undefined);
  h.ctx.chatId='qa'; h.events.changed();
  user.mes='不去'; h.events.edit(1); assert.equal(retry(),undefined);
  user.mes='<本轮用户输入>守灯</本轮用户输入>';
  retry().click(); await tick();
  assert.equal(h.state().coop.characters[id].affinity,2);
  assert.equal(retry(),undefined);
  assert.equal(calls,2);
});

for (const mode of ['清理附录','插图先到','改变输入','换分支','二次改写']) {
  test('收楼前的编辑事件 · '+mode,async t=>{
    let finish;
    const h=setup(t,{start:async()=>fixture(),decide:async()=>new Promise(resolve=>{finish=resolve;}),
      settleReply:async()=>({flags:[],recap:'到达'})});
    await h.app.manual('start');
    const u={is_user:true,mes:'<本轮用户输入>前进</本轮用户输入>\n回忆'};
    h.ctx.chat.push(u);
    const job=h.app.engine.intercept('normal');
    if(mode==='清理附录'||mode==='改变输入'){
      u.mes=mode==='清理附录'?u.mes.split('\n')[0]:'绕路';
      h.events.edit(1);
    }
    finish(advance()); await job;
    const r={mes:'到达。\n[igs-img:1]',swipe_id:0};
    h.ctx.chat.push(r);
    if (['插图先到','换分支','二次改写'].includes(mode)) h.events.edit(2);
    if(mode==='换分支')r.swipe_id=1;
    if(mode==='二次改写')h.rewrite(2,'未动身。');
    await h.events.received(2,'normal');await tick();
    const valid=['清理附录','插图先到'].includes(mode);
    assert.equal(h.state().board.currentNodeId,valid?'watch':'dock');
    assert.equal(metadata(r).ops?.length??0,valid?2:0);
  });
}

test('早期章间正文改写解除锁定，同文 Swipe 不再沿用冻结时的评分',async t=>{
  let calls=0;
  const gain=()=>[{id,delta:1,reason:'合作'}];
  const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay'),
    settleIdle:async()=>({coopAffinity:gain()}),
    settleReply:async(b,text,s,c)=>{
      calls++;
      return {flags:[],recap:'共同守灯',coopAffinity:c.characters[id].locked?[]:gain()};
    }});
  const id=await h.add('乙',29);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  const r={mes:'一起修灯'};
  h.ctx.chat.push({is_user:true,mes:'你好'},r);
  await h.events.received(2,'normal');
  h.ctx.chat.push({mes:'新章'});
  await h.app.manual('start');
  const reply=await deliverTurn(h,'走','同行。');
  assert.equal(h.state().coop.characters[id].locked,true);
  h.rewrite(2,'无互动');
  assert.equal(h.state().coop.characters[id].affinity,29);
  for(const swipe of [1,2]){
    reply.swipe_id=swipe; reply.extra={};
    await h.app.engine.intercept('swipe');
    await h.events.received(5,'swipe');await tick();
    assert.equal(calls,2);
    assert.equal(h.state().coop.characters[id].affinity,30);
  }
});

test('后续建档失败不能移除此前开局待核对入口，核对不会重复写入',async t=>{
  const h=setup(t,{start:async()=>fixture()});
  h.ctx.groupId='group';h.ctx.getRequestHeaders=()=>({});
  let reads=0;
  t.mock.method(globalThis,'fetch',async()=>++reads===1?Response.json({},{status:500}):Response.json(h.ctx.chat));
  await assert.rejects(h.app.manual('start'),e=>e.unverified);
  h.ctx.saveChat=async()=>false;
  await assert.rejects(h.add('守卫',0),/保存失败/);
  h.app.map.open();
  const find=()=>[...document.body.descendants()].find(n=>n.textContent==='重新核对保存');
  find().click();await tick();
  assert.equal(find(),undefined);
  assert.equal(reads,2);
  assert.equal(h.state().board.currentNodeId,'dock');
  assert.equal(Object.keys(h.state().coop.characters).length,0);
});

test('严格模式宿主静默漏存含线索的零分结算时，回滚结算和缓存并保留补算资格',async t=>{
  const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay'),
    settleReply:async()=>({flags:[{kind:'clue',id:'key',text:'发现钥匙'}],recap:'发现',coopAffinity:[]})});
  h.ctx.groupId='group';h.ctx.getRequestHeaders=()=>({});
  let disk;
  h.ctx.extensionSettings.storyGrid.saveVerification='strict';
  h.ctx.saveChat=async()=>{
    if(metadata(h.ctx.chat.at(-1)).ops?.at(-1)?.kind!=='settle')disk=structuredClone(h.ctx.chat);
  };
  t.mock.method(globalThis,'fetch',async()=>Response.json(disk));
  await h.app.manual('start');
  const r=await deliverTurn(h,'寻找','找到钥匙');
  assert.deepEqual(metadata(r).ops.map(o=>o.kind),['turn']);
  assert.equal(metadata(h.ctx.chat[1]).postCache,undefined);
  assert.deepEqual(h.state().board.flags,[]);
  h.app.map.open();
  assert.ok([...document.body.descendants()].some(n=>n.textContent==='重试补结算'));
});

test('拖动悬浮入口后从竖屏切换至横屏，重绘时保留底边安全距离',t=>{
  const h=setup(t,{});
  h.app.render();
  const pill=document.querySelector('#sg-floating-pill');
  Object.assign(globalThis,{innerHeight:844,innerWidth:390});
  t.after(()=>{delete globalThis.innerHeight;delete globalThis.innerWidth;});
  Object.assign(pill,{offsetHeight:40,getBoundingClientRect:()=>({top:100}),setPointerCapture(){}});
  for(const [n,y] of [['pointerdown',100],['pointermove',784],['pointerup',784]])
    pill.dispatchEvent(Object.assign(new Event(n),{clientX:40,clientY:y,pointerId:1}));
  assert.equal(pill.style.top,'784px');
  Object.assign(globalThis,{innerHeight:390,innerWidth:844});
  h.app.render();
  assert.equal(pill.style.top,'342px');
});

test('漏结算先补齐再确认与归档；改变插图布局不丢失关系、筹码、好感和后续移动',async t=>{
  const id='phoe', plan=4, target=3;
  let fail=true;
  const h=setup(t,{
    prepareCoopCapsule:async()=>({...capsule(),requiresRelationship:true}),
    start:async({coopSlots})=>{
      const map=generateChapterSkeleton({layers:5,width:5,seed:4,coopSlots});
      const board=fixture();
      Object.assign(board.nodes.watch,{type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
      return board;
    },
    decide:async()=>verdict('stay'),
    settleReply:async(b,text,signal,coop,options)=>{
      if (options.skipAffinity) return result;
      if (fail) throw Error('超时');
      return {flags:[{id:'proof',kind:'clue',text:'凭据'}],recap:'协力守灯',
        coopEvent:{progressed:false,completed:false},coopAffinity:[{id:kate,delta:2,reason:'合作'}]};
    },
  });
  const kate=await prepareConfirmation(h,plan,id,'我接过钥匙。');
  const reply=await deliverTurn(h,'再问守灯人','一起值守。\n[igs-img:1]\n交接班。');
  h.app.map.open('coop','event');
  assert.ok(byLabel('请先补结算本楼，再记录失败。'));
  assert.ok(!byLabel('核对失败并记录'));
  for(const type of ['confirm','regenerate','reconsider','fail'])
    await assert.rejects(h.app.manual('coop',{type,id,relationship:'lover'}),/补结算本楼/);
  assert.deepEqual(metadata(reply).ops.map(o=>o.kind),['turn']);
  fail=false;
  await h.app.manual('resettle');
  const a=reply.mes, other=structuredClone(metadata(reply).ops.at(-1));
  other.id='alternative';
  other.text='[igs-img:1]\n一起值守。\n交接班。';
  other.result.coopAffinity[0].delta=0;
  append(reply,other);
  await h.app.manual('coop',{type:'confirm',id,relationship:'lover'});
  await h.app.manual('coop',{type:'archive',id});
  const next={mes:'继续前行。'};
  append(next,{kind:'turn',id:'follow',base:h.state().revision,
    decision:verdict('align',{target:'gate',recap:'离开钟楼',details:[detail('beacon')]})});
  h.ctx.chat.push({is_user:true,mes:'出发'},next);
  for(const text of [a,'一起值守。\n交接班。\n[igs-img:1]',a]){
    reply.mes=text;
    const s=h.state();
    assert.equal(s.staleSettlement,null);
    assert.equal(s.board.currentNodeId,'gate');
    assert.equal(s.coop.characters[id].rank,target);
    assert.equal(s.coop.characters[id].relationship,'lover');
    assert.equal(s.coop.characters[kate].affinity,4);
    assert.equal(s.board.flags.filter(f=>f.id===s.board.nodes.watch.coop.boonId).length,1);
    assert.ok(s.board.flags.some(f=>f.id==='proof'));
  }
  h.rewrite(h.ctx.chat.indexOf(reply),other.text);
  assert.equal(h.state().board.currentNodeId,'watch');
  assert.equal(h.state().coop.characters[id].rank,2);
  assert.equal(h.state().coop.characters[kate].affinity,2);
});

test('两笔写入同时待核对时可独立读回，先确认后一笔仍保留前一笔', async t => {
  const h = setup(t,{start:async()=>fixture()});
  h.ctx.groupId='group';
  h.ctx.chatMetadata={};
  h.ctx.getRequestHeaders=()=>({});
  let reads=0, writes=0;
  h.ctx.saveChat=async()=>{writes++;};
  t.mock.method(globalThis,'fetch',async()=>++reads<=2
    ? Response.json({},{status:503})
    : Response.json([{chat_metadata:h.ctx.chatMetadata},...h.ctx.chat]));
  await assert.rejects(h.app.manual('start'),e=>e.unverified);
  await assert.rejects(h.add('守卫',0),e=>e.unverified);
  h.app.map.open();
  const pending=()=>[...document.body.descendants()].filter(n=>n.textContent==='重新核对保存');
  assert.equal(pending().length,2);
  pending()[1].click(); await tick();
  assert.equal(pending().length,1);
  assert.match(pending()[0].parentNode.textContent,/开局/);
  pending()[0].click(); await tick();
  assert.equal(pending().length,0);
  assert.deepEqual([reads,writes],[4,2]);
});

test('章间纯插图、生成中的回复和未确认的中止片段不能计分', async t => {
  let calls=0;
  const h=setup(t,{settleIdle:async()=>{calls++;return {coopAffinity:[]};}});
  await h.add('凯特',0);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  const reply={mes:'...\n[igs-img:3]',swipe_id:1,swipe_info:[{},{}]};
  h.ctx.chat.push({is_user:true,mes:'你好'},reply);
  await h.events.received(2,'normal');
  await assert.rejects(h.app.manual('coopIdle'),/完整正文/);
  reply.mes='我也想';
  h.ctx.streamingProcessor={messageId:2,isFinished:false};
  await assert.rejects(h.app.manual('coopIdle'),/等待本楼/);
  h.ctx.streamingProcessor.isStopped=true;
  await h.events.received(2,'normal');
  h.ctx.streamingProcessor=null;
  await h.add('莉莉',0);
  reply.swipes=[reply.mes]; reply.swipe_info.shift(); reply.swipe_id=0;
  await assert.rejects(h.app.manual('coopIdle'),/取消片段/);
  assert.equal(calls,0);
});

function countReads(t,h){
  const reads=[];
  Object.assign(h.ctx,{characterId:0,characters:[{name:'守卫',avatar:'guard.png'}],getRequestHeaders:()=>({})});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'/api/chats/get');
    assert.equal(options.method,'POST');
    reads.push(metadata(h.ctx.chat.at(-1)).ops.at(-1).kind);
    return Response.json(h.ctx.chat);
  });
  return reads;
}

for (const mode of ['smart','strict','light']) {
  test(mode+' 走格并更新线索与选项，开局、撤销和轻量保存失败',async t=>{
    const h=setup(t,{start:async()=>fixture(),decide:async()=>advance(),
      settleReply:async()=>({flags:[{kind:'clue',id:'bell',text:'钟声'}],recap:'抵达',
        choices:[{id:'watch_gate',actionTitle:'开门',actionPrompt:'我推开门。'}]})});
    assert.equal(h.ctx.extensionSettings.storyGrid.saveVerification,'smart');
    h.ctx.extensionSettings.storyGrid.saveVerification=mode;
    const reads=countReads(t,h);
    await h.app.manual('start');
    assert.deepEqual(reads.splice(0),mode==='light'?[]:['start']);
    const reply=await deliverTurn(h,'去钟楼','钟声响起。');
    assert.deepEqual(reads.splice(0),mode==='strict'?['turn','settle']:[]);
    assert.equal(h.state().board.currentNodeId,'watch');
    assert.ok(h.state().board.flags.some(f=>f.id==='bell'));
    assert.equal(h.state().board.edges.find(e=>e.id==='watch_gate').actionTitle,'开门');
    assert.deepEqual(metadata(reply).ops.map(op=>op.kind),['turn','settle']);
    await h.app.manual('undo');
    assert.deepEqual(reads.splice(0),mode==='light'?[]:['undo']);
    h.ctx.saveChat=async()=>false;
    await assert.rejects(h.app.manual('start'),/保存失败/);
    assert.equal(metadata(reply).ops.at(-1).kind,'undo');
    assert.deepEqual(reads,[]);
  });
}

test('智能核对不读回奇招及日常结算，进入终点核对一次',async t=>{
  const h=setup(t,{start:async()=>fixture(),decide:async b=>b.currentNodeId==='dock'?wild():
    verdict('skip',{target:'beacon',recap:'登塔',details:[detail('beacon')],outcome:endingOutcome()}),
    settleReply:async()=>({flags:[],recap:'海灯'})});
  await h.app.manual('start');
  const reads=countReads(t,h);
  await deliverTurn(h,'绕路','经酒车进港');
  assert.equal(h.state().board.currentNodeId,'cart');
  assert.deepEqual(reads,[]);
  await deliverTurn(h,'登塔','海灯重亮');
  assert.equal(h.state().board.status,'completed');
  assert.deepEqual(reads,['turn']);
});

test('智能核对章间好感新达门槛和羁绊归档，跳过普通闲聊、事件入场及中间拍',async t=>{
  const h=setup(t,{
    settleIdle:async()=>({coopAffinity:[{id,delta:1,reason:'交班'}]}),
    prepareCoopCapsule:async()=>capsule(),
    start:async opts=>{
      const map=generateChapterSkeleton({layers:5,width:5,seed:5,coopSlots:opts.coopSlots});
      const raw=fixture();
      Object.assign(raw.nodes.watch,{type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
      return raw;
    },
    decide:async b=>b.currentNodeId==='dock'?advance():verdict('stay'),
    settleReply:async b=>b.nodes.watch.coop.turnsPlayed?result:
      {flags:[],recap:'商量',coopEvent:{progressed:true,completed:false}},
  });
  const reads=countReads(t,h);
  const id=await h.add('守卫',28);
  assert.deepEqual(reads.splice(0),['coop']);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  await deliverTurn(h,'帮忙','道谢');
  assert.deepEqual(reads,[]);
  await deliverTurn(h,'守夜','交班');
  assert.deepEqual(reads.splice(0),['coopIdle']);
  assert.equal(h.state().coop.characters[id].locked,true);
  await h.app.manual('start',{coopIds:[id]});
  assert.deepEqual(reads.splice(0),['start']);
  await deliverTurn(h,'钟楼','询问');
  assert.deepEqual(reads,[]);
  await deliverTurn(h,'愿意','合作');
  assert.deepEqual(reads,['settle']);
  assert.equal(h.state().coop.characters[id].rank,1);
});

test('智能模式自动结算失败后，主动补算仍核对存档',async t=>{
  let attempts=0;
  const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay'),
    settleReply:async()=>{if(!attempts++)throw Error('断线');return {flags:[],recap:'重试成功'};}});
  await h.app.manual('start');
  const reads=countReads(t,h);
  await deliverTurn(h,'等待','夜幕降临');
  assert.deepEqual(reads,[]);
  await h.app.manual('resettle');
  assert.deepEqual(reads,['settle']);
});

for (const change of ['不变','改写','切换聊天']) {
  test('读回超时后等待中的下一楼按原聊天和输入判路 · '+change,async t=>{
    const judged=[];
    const h=setup(t,{start:async()=>fixture(),decide:async(b,input)=>{
      judged.push([input,b.currentNodeId]);
      return verdict('stay');
    }});
    const id=await h.add('守卫',0);
    await h.app.manual('start');
    Object.assign(h.ctx,{groupId:'G',getRequestHeaders:()=>({})});
    t.mock.timers.enable({apis:['setTimeout']});
    let ready, signal;
    const reading=new Promise(resolve=>{ready=resolve;});
    t.mock.method(globalThis,'fetch',async(_url,opts)=>{
      signal=opts.signal;
      ready();
      return {ok:true,json:()=>new Promise(()=>{})};
    });
    const save=h.app.manual('coop',{type:'edit',id,name:'船长'});
    await reading;
    const user={is_user:true,mes:'继续'};
    h.ctx.chat.push(user);
    const next=globalThis.storyGridInterceptor(null,0,null,'normal');
    assert.deepEqual(judged,[]);
    if(change==='改写')user.mes='另走';
    if(change==='切换聊天')h.ctx.chatId='other';
    t.mock.timers.tick(10000);
    await assert.rejects(save,e=>e.unverified);
    await next;
    assert.ok(signal.aborted);
    assert.deepEqual(judged,change==='不变'?[['继续','dock']]:[]);
    assert.equal(!!metadata(user).receipt,change==='不变');
    if(change==='不变'){
      assert.equal(h.state().coop.characters[id].name,'船长');
      h.app.map.open();
      assert.ok([...document.body.descendants()].some(e=>e.textContent==='重新核对保存'));
    }
  });
}

test('旧的重复 postCache 随下一次正常结算清理，保存失败还原，不触碰正文、Swipe、回放和备份',async t=>{
  const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay'),
    settleReply:async(_board,text)=>({recap:text,flags:[]})});
  await h.app.manual('start');
  const first=await deliverTurn(h,'守灯','一起守灯。');
  const user=h.ctx.chat[1];
  const backup=structuredClone(h.ctx.chat);
  const baseline=h.state();
  const original=structuredClone(metadata(user));
  let disk;
  h.ctx.saveChat=async()=>{
    disk=structuredClone(h.ctx.chat);
    return metadata(h.ctx.chat.at(-1)).ops?.at(-1)?.kind!=='settle';
  };
  await deliverTurn(h,'交班','天亮了。');
  assert.equal(metadata(disk[1]).postCache,undefined);
  assert.deepEqual(metadata(user),original);
  assert.equal(metadata(h.ctx.chat[3]).postCache,undefined);
  h.ctx.saveChat=async()=>{disk=structuredClone(h.ctx.chat);};
  await h.app.manual('resettle');
  assert.equal(metadata(disk[1]).postCache,undefined);
  assert.equal(metadata(user).postCache,undefined);
  assert.deepEqual(metadata(user).receipt,original.receipt);
  assert.equal(metadata(disk[3]).postCache.text,'天亮了。');
  assert.deepEqual(first,backup[2]);
  assert.deepEqual(replay(disk,2),baseline);
  assert.deepEqual(metadata(backup[1]),original);
});

test('严格模式自动移动读回超时，已发送的新行动仍基于保留的棋子位置判路',async t=>{
  const positions=[];
  const h=setup(t,{start:async()=>fixture(),decide:async b=>{
    positions.push(b.currentNodeId);
    return b.currentNodeId==='dock'?advance():verdict('stay');
  },settleReply:async()=>({flags:[],recap:'钟楼'})});
  await h.app.manual('start');
  h.ctx.extensionSettings.storyGrid.saveVerification='strict';
  Object.assign(h.ctx,{groupId:'G',getRequestHeaders:()=>({})});
  t.mock.timers.enable({apis:['setTimeout']});
  let ready;
  const reading=new Promise(resolve=>{ready=resolve;});
  t.mock.method(globalThis,'fetch',async()=>{ready();return new Promise(()=>{});});
  h.ctx.chat.push({is_user:true,mes:'赴约'});
  await globalThis.storyGridInterceptor(null,0,null,'normal');
  h.ctx.chat.push({mes:'来到钟楼。'});
  const first=h.events.received(2,'normal');
  await reading;
  h.ctx.chat.push({is_user:true,mes:'询问守卫'});
  const next=globalThis.storyGridInterceptor(null,0,null,'normal');
  assert.deepEqual(positions,['dock']);
  t.mock.timers.tick(10000);
  await Promise.all([first,next]);
  assert.deepEqual(positions,['dock','watch']);
  const ops=metadata(h.ctx.chat[2]).ops;
  assert.deepEqual(ops.map(o=>o.kind),['turn','settle']);
  assert.equal(metadata(h.ctx.chat[3]).receipt.base,ops[1].id);
  assert.equal(h.state().board.currentNodeId,'watch');
});

test('严格模式普通留格仅更新摘要时不额外下载聊天',async t=>{
  const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay'),
    settleReply:async()=>({flags:[],recap:'等候'})});
  await h.app.manual('start');
  h.ctx.extensionSettings.storyGrid.saveVerification='strict';
  const reads=countReads(t,h);
  const reply=await deliverTurn(h,'稍候','静静等候。');
  assert.deepEqual(metadata(reply).ops.map(op=>op.kind),['turn','settle']);
  assert.deepEqual(reads,[]);
});

const byLabel = label => [...document.body.descendants()].find(n => n.textContent === label);

for (const failure of ['false','throw','missing','timeout']) {
  test('章间首次失败可跨角色维护与 Swipe 左移重试 · '+failure, async t => {
    let fail = true, calls = 0;
    const h = setup(t, { settleIdle: async () => {
      calls++;
      if (fail && failure === 'timeout') throw Error('模型超时');
      return {coopAffinity:[{id,delta:2,reason:'交班'}]};
    }});
    const id = await h.add('凯特',28);
    h.ctx.extensionSettings.storyGrid.coopIdleSettlement = true;
    const r = {mes:'道谢',swipe_id:1,swipes:['道谢','道谢'],swipe_info:[{},{}]};
    h.ctx.chat.push({is_user:true,mes:'守灯'}, r);
    const disk = structuredClone(h.ctx.chat);
    Object.assign(h.ctx,{groupId:'g',getRequestHeaders:()=>({}),saveChat:async()=>{
      if (fail && failure === 'throw') throw Error('保存失败');
      return !fail || failure !== 'false';
    }});
    t.mock.method(globalThis,'fetch',async()=>Response.json(fail ? disk : h.ctx.chat));
    h.app.map.open();
    await h.events.received(2,'normal');
    const retry = () => { h.app.render(); return byLabel('重试章间好感结算'); };
    assert.equal(h.state().coop.characters[id].affinity,28);
    assert.ok(retry());
    fail = false;
    await h.add('同伴',0);
    assert.ok(retry());
    r.swipe_id = 0; r.extra = {}; h.events.swipe();
    assert.equal(retry(),undefined);
    r.swipes.shift(); r.swipe_info.shift(); r.extra = structuredClone(r.swipe_info[0].extra);
    h.events.swipe();
    retry().click(); await tick();
    assert.equal(calls,2);
    assert.equal(h.state().coop.characters[id].affinity,30);
    assert.equal(metadata(r).ops.filter(op=>op.kind==='coopIdle').length,1);
    assert.equal(retry(),undefined);
  });
}

test('后续读回只清除已证实补存的旧警告，不为清理额外下载聊天', async t => {
  const h = setup(t,{start:async()=>fixture()});
  let reads = 0;
  Object.assign(h.ctx,{groupId:'g',getRequestHeaders:()=>({})});
  t.mock.method(globalThis,'fetch',async()=>{
    if (++reads === 1) return new Response('',{status:503});
    const disk = structuredClone(h.ctx.chat);
    if (reads < 4) disk[0].extra.storyGridMap.ops = disk[0].extra.storyGridMap.ops.filter(op=>op.kind!=='start');
    return Response.json(disk);
  });
  await assert.rejects(h.app.manual('start'),e=>e.unverified);
  h.app.map.open();
  byLabel('重新核对保存').click(); await tick();
  const warning = () => [...document.body.descendants()].some(n=>/已核对服务器/.test(n.textContent));
  assert.ok(warning());
  await h.add('凯特',0);
  assert.ok(warning());
  await h.add('同伴',0);
  assert.equal(warning(),false);
  assert.equal(reads,4);
});

for (const mode of ['reload','swipe']) {
  test('中止续写后仍需确认片段 · '+mode,async t=>{
    const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay'),
      settleReply:async()=>({flags:[],recap:'到达'})});
    await h.app.manual('start');
    const r={mes:'到达。',swipe_id:0,swipe_info:[{}],swipes:['到达。']};
    h.ctx.chat.push({is_user:true,mes:'走'});
    await h.app.engine.intercept();
    h.ctx.chat.push(r);
    await h.events.received(2,'normal'); await tick();
    await h.app.engine.intercept('continue');
    r.mes=r.swipes[0]='到达。他正要';
    h.ctx.streamingProcessor={messageId:2,isStopped:true,isFinished:false};
    await h.events.received(2,'appendFinal');
    h.ctx.streamingProcessor=null;
    if(mode==='reload'){
      h.ctx.chat=structuredClone(h.ctx.chat); h.events.changed();
    } else {
      r.swipe_id=1; r.extra={}; r.swipe_info.push({}); r.mes=r.swipes[1]='B正文'; r.send_date='later';
      h.events.swipe(); await h.app.engine.intercept('swipe');
      await h.events.received(2,'swipe'); await tick();
      assert.equal(metadata(r).ops.at(-1).kind,'settle');
      r.swipe_id=0; r.extra=structuredClone(r.swipe_info[0].extra); r.mes=r.swipes[0]; h.events.swipe();
    }
    let confirmations=0;
    const old=globalThis.confirm;
    t.after(()=>{if(old)globalThis.confirm=old;else delete globalThis.confirm;});
    globalThis.confirm=()=>{confirmations++;return false;};
    await assert.rejects(h.app.manual('resettle'),/取消片段/);
    assert.equal(confirmations,1);
    assert.equal(metadata(h.ctx.chat[2]).ops.length,2);
  });
}

for (const swipe of [true,false]) {
  test('严格核对拦截旧正文同一位移 ID 的静默漏存 · swipe='+swipe,async t=>{
    const h=setup(t,{start:async()=>fixture(),decide:async()=>advance(),
      settleReply:async(b,text)=>({flags:[],recap:text})});
    h.ctx.extensionSettings.storyGrid.saveVerification='strict';
    await h.app.manual('start');
    const reply=mes=>({mes,...swipe&&{swipe_id:0,swipes:[mes],swipe_info:[{}]}});
    h.ctx.chat.push({is_user:true,mes:'走'});
    await h.app.engine.intercept();
    h.ctx.chat.push(reply('旧正文')); await h.events.received(2,'normal'); await tick();
    const disk=structuredClone(h.ctx.chat);
    Object.assign(h.ctx,{groupId:'g',getRequestHeaders:()=>({})});
    t.mock.method(globalThis,'fetch',async()=>Response.json(disk));
    h.ctx.chat.pop(); await h.app.engine.intercept('regenerate');
    h.ctx.chat.push(reply('新正文')); await h.events.received(2,'regenerate'); await tick();
    assert.equal(h.state().board.currentNodeId,'dock');
    assert.equal(metadata(h.ctx.chat[1]).postCache.text,'旧正文');
  });
}

test('备注及别名仅严格模式回读，改主名仍核对，Coop 设置单次绘制只回放一次',async t=>{
  const h=setup(t,{});
  const reads=countReads(t,h);
  const id=await h.add('凯特',0);
  await h.app.manual('coop',{type:'edit',id,name:'凯特',notes:'值守',aliases:['小凯']});
  assert.deepEqual(reads,['coop']);
  await h.app.manual('coop',{type:'edit',id,name:'守卫'});
  h.ctx.extensionSettings.storyGrid.saveVerification='strict';
  await h.app.manual('coop',{type:'edit',id,name:'守卫',notes:'守灯'});
  assert.deepEqual(reads,['coop','coop','coop']);
  let replays=0;
  h.ctx.chatMetadata={get storyGridCoopOps(){replays++;return [];}};
  h.app.map.open('coop','settings');
  replays=0; h.app.render();
  assert.equal(replays,1);
});

for(const ending of [true,false]) {
  test('仅由末楼位移选定前楼结算时可续写和重判 · ending='+ending,async t=>{
    let calls=0;
    const h=setup(t,{start:async()=>fixture(),
      decide:async(b,i)=>i==='再走'&&ending ? verdict('skip',{target:'beacon',recap:'到达',
        details:[detail('beacon')],outcome:endingOutcome()}) : verdict('stay'),
      settleReply:async()=>({flags:[],recap:'进度'+(++calls)})});
    await h.app.manual('start');
    const first=await deliverTurn(h,'走','桥。\n[igs-img:1]\n门。');
    const other=structuredClone(metadata(first).ops.at(-1));
    other.id='other'; other.text='[igs-img:1]\n桥。\n门。'; other.result.recap='另一版';
    append(first,other);
    writeMetadata(first,{bodyId:undefined}); // Simulate a legacy save with no selected version.
    const last=await deliverTurn(h,'再走','第二楼');
    first.mes='桥。\n门。\n[igs-img:1]';
    assert.equal(h.state().staleSettlement,null);
    assert.equal(replay(h.ctx.chat,3).staleSettlement.ambiguous,true);
    await h.app.engine.intercept('continue');
    last.mes+='续写。\n[igs-img:2]';
    h.events.edit(4);
    await h.events.received(4,'appendFinal'); await tick();
    assert.equal(calls,3);
    assert.equal(h.state().staleSettlement,null);
    h.rewrite(4,last.mes+'改写。');
    await h.app.manual('resettle');
    assert.equal(h.state().staleSettlement,null);
    assert.equal(h.state().board.currentNodeId,ending?'beacon':'dock');
    assert.equal(replay(h.ctx.chat,3).staleSettlement.ambiguous,true);
  });
}

test('等待开局落盘时只清除附加回忆仍能判路，改动玩家行动则停止', async t=>{
  const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay')});
  for(const changed of [false,true]){
    let release;
    h.ctx.saveChat=()=>new Promise(resolve=>{release=resolve;});
    const starting=h.app.manual('start');
    await tick();
    const msg={is_user:true,mes:'<本轮用户输入>行动</本轮用户输入>\n回忆'};
    h.ctx.chat.push(msg);
    const waiting=globalThis.storyGridInterceptor([],null,null,'normal');
    msg.mes=changed?'<本轮用户输入>改道</本轮用户输入>':'<本轮用户输入>行动</本轮用户输入>';
    h.events.edit(1);
    h.ctx.saveChat=async()=>true;
    release(true); await starting; await waiting;
    assert.equal(!!metadata(msg).receipt,!changed);
    h.ctx.chat.pop(); h.events.changed();
  }
});

for(const mode of ['off','edit','optional']) {
  test('区分主动免结算和实际漏算 · '+mode,async t=>{
    let calls=0;
    const h=setup(t,{start:async()=>fixture(),decide:async(b,i,e,refresh)=>verdict(refresh?'refresh':'stay'),
      settleReply:async()=>{calls++;throw Error('超时');}});
    await h.app.manual('start');
    const s=h.ctx.extensionSettings.storyGrid;
    s.postTurn=mode!=='optional';
    const r=await deliverTurn(h,'走','到达。');
    if(mode==='optional'){
      s.postTurn=true;
      h.app.map.open();
      assert.ok(byLabel('补结算本楼'));
      await h.app.manual('refresh');
      assert.equal(calls,0);
    } else {
      if(mode==='off')s.postTurn=false;
      else r.mes='[igs-img:1]';
      await assert.rejects(h.app.manual('refresh'),/补结算本楼/);
      r.mes='到达。'; s.postTurn=true;
      assert.equal(metadata(r).ops.length,1);
    }
  });
}

for(const choice of ['先补判','放弃补判并继续','取消']){
  test('未判路的羁绊末楼由玩家决定是否放弃补判 · '+choice,async t=>{
    let calls=0;
    const h=setup(t,{
      prepareCoopCapsule:async()=>({...capsule(),requiresRelationship:true}),
      start:async({coopSlots})=>{
        const map=generateChapterSkeleton({layers:5,width:5,seed:4,coopSlots});
        const board=fixture();
        Object.assign(board.nodes.watch,{type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
        return board;
      },
      decide:async()=>{calls++;return verdict('stay');},
      settleReply:async(_b,_t,_s,_c,options)=>options?.archiveConfirmed?result:({flags:[],recap:'一起值守',coopEvent:{progressed:false,completed:false},
        coopAffinity:[{id:kate,delta:2,reason:'交班'}]}),
    });
    const id='phoe',kate=await prepareConfirmation(h,4,id,'我接过钥匙。');
    const r={mes:'一起值守。'};
    h.ctx.chat.push({is_user:true,mes:'回应'},r);
    writeMetadata(r,{turn:{base:h.state().revision,input:'回应',op:null,prompt:''}});
    for(const type of ['confirm','reconsider','regenerate','archive','fail'])
      await assert.rejects(h.app.manual('coop',{type,id,relationship:'lover'}),/补判/);
    h.app.map.open('coop','event');
    byLabel('确认为恋人').click();
    assert.equal(calls,0);
    byLabel(choice).click();
    await tick();
    assert.equal(calls,choice==='先补判'?1:0);
    assert.equal(h.state().coop.characters[kate].affinity,choice==='先补判'?4:2);
    assert.deepEqual((metadata(r).ops??[]).map(op=>op.kind),
      choice==='先补判'?['turn','settle']:choice==='取消'?[]:['coop']);
    if(choice==='放弃补判并继续'){
      r.mes+='<StatusPlaceHolderImpl/>';
      assert.equal(h.state().board.nodes.watch.coop.confirmedRelationship,'lover');
      await h.app.manual('coop',{type:'archive',id});
      h.rewrite(h.ctx.chat.indexOf(r),'我改主意了。');
      await h.app.manual('retryTurn');
      assert.equal(h.state().coop.characters[id].rank,2);
      h.rewrite(h.ctx.chat.indexOf(r),'一起值守。');
      assert.equal(h.state().coop.characters[id].relationship,'lover');
      assert.equal(h.state().staleSettlement,null);
      r.mes+='附文';
      const next={mes:'继续前行。'};
      append(next,{kind:'turn',id:'after-archive',base:h.state().revision,
        decision:verdict('align',{target:'gate',recap:'离开钟楼',details:[detail('beacon')]})});
      h.ctx.chat.push({is_user:true,mes:'出发'},next);
      r.mes+='再次追加';
      const saved=replay(structuredClone(h.ctx.chat));
      assert.equal(saved.coop.characters[id].rank,3);
      assert.equal(saved.board.currentNodeId,'gate');
      const displayed=r.mes;
      h.rewrite(h.ctx.chat.indexOf(r),'我拒绝。');
      assert.equal(h.state().coop.characters[id].rank,2);
      h.rewrite(h.ctx.chat.indexOf(r),displayed);
      assert.equal(h.state().board.currentNodeId,'gate');
    }
  });
}

test('中止信号先到且收楼前流对象已释放，不自动计算半句好感',async t=>{
  let calls=0;
  const h=setup(t,{settleIdle:async()=>{calls++;return {coopAffinity:[]};}});
  await h.add('守卫',0);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  h.ctx.chat.push({is_user:true,mes:'问候'},{mes:'我也要'});
  h.ctx.streamingProcessor={messageId:2,isStopped:true,isFinished:false};
  h.events.stopped();
  h.ctx.streamingProcessor=null;
  await h.events.received(2,'normal');
  assert.equal(calls,0);
});

test('无效棋盘更新先于额外好感请求被拒绝', async ()=>{
  let calls=0;
  const dir=createDirector(()=>({chat:[]}),()=>DEFAULTS,async()=>{
    calls++;
    return {flags:[],recap:'值守',choices:[{id:'watch_gate',actionTitle:'去',actionPrompt:'去'}]};
  });
  const roster=applyCoopAction(emptyCoop(),{type:'add',id:'kate',name:'凯特',rankPlan:4,createdAt:'today'});
  await assert.rejects(dir.settleReply(prepareBoard(fixture()),'正文',new AbortController().signal,roster),/直连路线/);
  assert.equal(calls,1);
});

test('仅提供只读世界书适配器时也可读取故事上下文', async ()=>{
  const ctx={chat:[{mes:'事件'}],getSortedEntries:async()=>[{constant:true,content:'只读条目'}],
    getWorldInfoSettings:()=>({world_info_depth:1})};
  const result=await storyContext(ctx,{...DEFAULTS,lore:true,nativeLoreScan:false});
  assert.equal(result.lore,'只读条目');
});

test('重新加载已同步的服务器版本清掉旧失败提示，单纯开关地图不能消除',async t=>{
  const h=setup(t,{start:async()=>fixture()});
  Object.assign(h.ctx,{groupId:'g',getRequestHeaders:()=>({})});
  let reads=0;
  const disk=structuredClone(h.ctx.chat);
  t.mock.method(globalThis,'fetch',async()=>++reads===1?new Response('',{status:503}):Response.json(disk));
  await assert.rejects(h.app.manual('start'),e=>e.unverified);
  h.app.map.open();
  byLabel('重新核对保存').click(); await tick();
  const warning=()=>[...document.body.descendants()].some(n=>/已核对服务器/.test(n.textContent));
  h.app.map.close(); h.app.map.open();
  assert.ok(warning());
  h.ctx.chat=disk; h.events.changed(); h.app.render();
  assert.equal(warning(),false);
  assert.equal(reads,2);
});

test('续写中途实质替换原文仍中止旧任务',async t=>{
  let calls=0;
  const h=setup(t,{start:async()=>fixture(),decide:async()=>verdict('stay'),
    settleReply:async()=>({flags:[],recap:'进度'+(++calls)})});
  await h.app.manual('start');
  const r=await deliverTurn(h,'走','到达。');
  await h.app.engine.intercept('continue');
  h.rewrite(2,'留在原地。');
  await h.events.received(2,'appendFinal'); await tick();
  assert.equal(calls,1);
  assert.ok(h.state().staleSettlement);
});

test('智能核对不为模型提前声称完成的第一拍下载存档',async t=>{
  const h=setup(t,{
    prepareCoopCapsule:async()=>capsule(),
    start:async({coopSlots})=>{
      const map=generateChapterSkeleton({layers:5,width:5,seed:4,coopSlots});
      const board=fixture();
      Object.assign(board.nodes.watch,{type:'coop',coop:Object.values(map.nodes).find(n=>n.coop).coop});
      return board;
    },
    decide:async()=>advance(),settleReply:async()=>result,
  });
  const id=await h.add('菲碧');
  await h.app.manual('start',{coopIds:[id]});
  const reads=countReads(t,h);
  await deliverTurn(h,'钟楼','第一拍');
  const c=h.state().board.nodes.watch.coop;
  assert.equal(c.status,'active');
  assert.equal(c.turnsPlayed,1);
  assert.deepEqual(reads,[]);
});

for (const path of ['补结算','改写','续写']) test('同楼手动邀约后暂缓不阻挡'+path, async t => {
  let calls = 0;
  const h = setup(t, {
    start:async()=>fixture(), decide:async()=>advance(), prepareCoopCapsule:async()=>capsule(),
    settleReply:async (_board,text)=>{calls++;return {flags:[],recap:text};},
  });
  const id = await h.add('菲碧');
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'manual',judgeMode:path==='补结算'?'minimal':'smart'});
  await h.app.manual('start',{});
  const msg = await deliverTurn(h,'我去钟楼','钟楼的灯亮了。');
  await triggerEvent(h,id);
  if (path==='改写') await h.app.manual('coop',{type:'regenerate',id});
  await h.app.manual('coop',{type:'dismiss',id});
  if (path==='续写') {
    await globalThis.storyGridInterceptor(null,0,null,'continue');
    msg.mes += '守卫招了招手。';
    await h.events.received(2,'appendFinal');
    await tick();
  } else {
    if (path==='改写') {
      h.rewrite(2,'守卫点亮了灯。');
      await tick();
      assert.equal(resettlementReply(h.ctx.chat,h.state()),msg);
    } else {
      h.rewrite(2,'塔顶亮起灯光。');
      await tick();
      assert.equal(unsettledTurn(h.ctx.chat,h.state()).id,metadata(msg).ops[0].id);
    }
    await h.app.manual('resettle');
  }
  assert.equal(calls,path==='补结算'?1:2);
  assert.equal(h.state().staleSettlement,null);
  assert.equal(h.state().board.currentNodeId,'watch');
  assert.equal(h.state().board.nodes.watch.recap,msg.mes);
  assert.equal(metadata(msg).ops.filter(o=>o.kind==='turn').length,1);
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
});

test('手动触发只接受有效角色楼，未演不能登记失败，暂缓不影响再次手动触发',async t=>{
  let plans=0;
  const h=setup(t,{prepareCoopCapsule:async()=>{plans++;return capsule();}});
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  for(const last of [{is_user:true,mes:'等等'},{is_system:true,mes:'系统'}, {mes:' … '}]) {
    h.ctx.chat.push(last);
    await assert.rejects(triggerEvent(h,id),/请等待角色回复/);
    h.ctx.chat.pop();
  }
  assert.equal(plans,0);
  await triggerEvent(h,id);
  h.app.map.open('coop','event');
  const labels=[...document.body.descendants()].map(el=>el.textContent);
  assert.ok(labels.includes('暂不演出'));
  assert.ok(!labels.includes('核对失败并重试同阶'));
  await assert.rejects(h.app.manual('coop',{type:'fail',reason:'失败',id}),/暂不演出/);
  await h.app.manual('coop',{type:'dismiss',id});
  await triggerEvent(h,id);
  assert.equal(h.state().scheduledCoop.slot.characterId,id);
  assert.equal(h.state().coop.characters[id].failures.length,0);
});

test('独立事件仅把主线标记当作前情，归档只带回筹码',async t=>{
  const original={id:'lantern',kind:'clue',text:'失踪的灯'};
  const h=setup(t,{
    start:async()=>fixture(), decide:async b=>b.currentNodeId==='dock'?advance():verdict('stay'),
    prepareCoopCapsule:async()=>capsule(),
    settleReply:async b=>b.standaloneCoop
      ? {...result,flags:[{id:'loss',kind:'cost',text:'临时损失'}],resolvedFlagIds:['lantern']}
      : {recap:'到达',flags:[original],coopOpened:true},
  });
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  await h.app.manual('start',{});
  await deliverTurn(h,'前往钟楼','灯不见了。');
  const previous=h.state().board.flags;
  assert.ok(previous.some(f=>f.id==='lantern'));
  await triggerEvent(h,id);
  await deliverTurn(h,'问菲碧',opening);
  const first=await deliverTurn(h,'帮忙','一起修灯。');
  const saved=metadata(first).ops.at(-1).result;
  assert.deepEqual(saved.flags,[]);
  assert.ok(!Object.hasOwn(saved,'resolvedFlagIds'));

  assert.equal(h.state().board.currentNodeId,'watch');
  assert.deepEqual(h.state().board.flags.slice(0,-1),previous);
  assert.match(h.state().board.flags.at(-1).id,/^coop_boon_event_/);
});

test('暂缓仅跳过该角色后两条有效回复，第三条恢复，回放不跨分支',async t=>{
  let id;
  const seen=[];
  const h=setup(t,{
    prepareCoopCapsule:async()=>capsule(),
    planCoop:async({candidates})=>{seen.push(candidates.map(c=>c.name));return planFor(id);},
    settleIdle:async()=>({coopOpened:true}),
  });
  id=await h.add('菲碧');
  await h.add('小雪');
  const settings=h.ctx.extensionSettings.storyGrid;
  settings.coopTrigger='manual';
  await triggerEvent(h,id);
  await h.app.manual('coop',{type:'dismiss',id});
  Object.assign(settings,{coopTrigger:'auto',coopIdleSettlement:false});
  h.ctx.chat.push({mes:'旁白',is_system:true},{mes:'...'});
  for(const text of ['一','二']) {
    await deliverTurn(h,'问候',text);
    assert.equal(currentEvent(h),undefined);
  }
  await deliverTurn(h,'再见','三');
  assert.deepEqual(seen,[['小雪'],['小雪'],['菲碧','小雪']]);
  assert.equal(currentEvent(h).characterId,id);
  assert.deepEqual(replay(h.ctx.chat,4).cooldownIds,[id]);
  assert.equal(replay([{mes:'另一个分支'}]).cooldownIds,undefined);
});

for (const action of ['stopped','changed','swipe']) test('发前中断后迟到的企划不能注入或改变棋盘 · '+action,async t=>{
  let release,signal, prompt;
  const h=setup(t,{
    start:async()=>fixture(),decide:async()=>advance(),
    planCoop:(_opts,_input,s)=>{signal=s;return new Promise(resolve=>{release=resolve;});},
  });
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='always';
  await h.app.manual('start',{});
  h.ctx.setExtensionPrompt=(_,text)=>{prompt=text;};
  const user={is_user:true,mes:'进塔'};
  h.ctx.chat.push(user);
  const job=h.app.engine.intercept('normal');
  await tick();
  h.events[action]();
  assert.equal(signal.aborted,true);
  release(planFor(id));
  await job;
  assert.equal(prompt,'');
  assert.equal(metadata(user).receipt,undefined);
  assert.equal(h.state().board.currentNodeId,'dock');
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
});

for (const [initial,score,label,retry] of [
  [5,true,'正在结算章间好感…','重试章间好感结算'],
  [30,true,'正在核对章间羁绊首轮…','重试核对羁绊首轮'],
  [30,false,'正在核对章间羁绊首轮…','重试核对羁绊首轮'],
]) test('章间提示和重试按钮符合实际候选与计分范围 · '+label,async t=>{
  let reject;
  const h=setup(t,{planCoop:async()=>planFor(id),settleIdle:()=>new Promise((_,fail)=>{reject=fail;})});
  const id=await h.add('菲碧',initial);
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'auto',coopIdleSettlement:score});
  h.app.map.open();
  const done=deliverTurn(h,'还好吗','她点点头。');
  await tick();
  const labels=()=>[...document.body.descendants()].map(el=>el.textContent);
  assert.ok(labels().includes(label));
  reject(Error('超时'));
  await done;
  assert.ok(labels().includes(retry));
});

for (const [genre,adultMode,expected] of [
  ['chemistry','focus','romance'], ['reverie','natural','romance'], ['secret','off','romance'],
  ['custom','off','custom'],
]) test('无正篇时独立事件题材过滤 · '+genre,async t=>{
  let options;
  const h=setup(t,{prepareCoopCapsule:async(_character,opts)=>{options=opts;return capsule();}});
  const id=await h.add('菲碧');
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'manual',genre,adultMode,customGenreRule:'只写航海'});
  await triggerEvent(h,id);
  assert.equal(options.genre,expected);
  assert.equal(options.genreRule,expected==='custom'?'只写航海':undefined);
  assert.equal(h.state().scheduledCoop.genre,expected);
  assert.equal(h.state().scheduledCoop.adultMode,adultMode);
});

for (const side of [false,true]) test('章间企划沿用最近已完成的正篇，包括自定义规则 · 后接番外 '+side,async t=>{
  let options;
  const h=setup(t,{prepareCoopCapsule:async(_character,opts)=>{options=opts;return capsule();}});
  const id=await h.add('菲碧');
  const msg=h.ctx.chat[0];
  append(msg,{kind:'start',id:'main',board:{...fixture(),genre:'custom',genreRule:'只写航海',adultMode:'off'}});
  append(msg,{kind:'finish',id:'end',base:'main'});
  if(side){
    append(msg,{kind:'start',id:'extra',base:'end',board:{...fixture(),genre:'reverie',adultMode:'focus',sideStory:true}});
    append(msg,{kind:'finish',id:'extraEnd',base:'extra'});
  }
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'manual',genre:'mystery'});
  await triggerEvent(h,id);
  assert.equal(options.genre,'custom');
  assert.equal(options.genreRule,'只写航海');
  assert.equal(options.adultMode,'off');
  assert.equal(h.state().scheduledCoop.genreRule,options.genreRule);
});

for (const first of ['成功','首轮未演','企划失败','写盘失败','暂缓','不同正文','未选人']) {
  test('Swipe 复用发前企划，按各自正文核对和回放 · '+first,async t=>{
    let id,decisions=0,judgments=0,plans=0,injected;
    const h=setup(t,{
      start:async()=>fixture(),decide:async()=>{decisions++;return advance();},
      planCoop:async()=>{
        plans++;
        if(first==='企划失败') throw Error('超时');
        return first==='未选人'?null:planFor(id);
      },
      settleReply:async (_b,text)=>{
        judgments++;
        return {flags:[],recap:'塔上重逢',coopOpened:first!=='首轮未演' && text.includes('菲碧')};
      },
    });
    id=await h.add('菲碧');
    h.ctx.extensionSettings.storyGrid.coopTrigger='always';
    await h.app.manual('start',{});
    const user={is_user:true,mes:'进塔'};
    const text='菲碧在塔上迎接我。';
    const msg={mes:text,swipe_id:0,swipe_info:[{},{}],swipes:[text,first==='不同正文'?'空无一人。':text]};
    h.ctx.saveChat=async()=>!(first==='写盘失败' && msg.swipe_id===0 && metadata(msg).ops?.at(-1)?.kind==='settle');
    h.ctx.setExtensionPrompt=(_,value)=>{injected=value;};
    h.ctx.chat.push(user);
    await h.app.engine.intercept('normal');
    const proposal=injected, planned=!['未选人','企划失败'].includes(first);
    assert.equal(proposal.includes('本楼羁绊首轮'),planned);
    assert.ok(!h.state().board.standaloneCoop);
    h.ctx.chat.push(msg);
    await h.events.received(2,'normal');
    await tick();
    assert.equal(msg.mes,text);
    if(first==='暂缓') await h.app.manual('coop',{type:'dismiss',id});
    const original=structuredClone(metadata(msg));
    const opened=planned && !['首轮未演','写盘失败','暂缓'].includes(first);
    assert.equal(currentEvent(h)?.characterId,opened?id:undefined);
    if(first==='写盘失败') {
      assert.equal(h.state().board.currentNodeId,'watch');
      assert.equal(metadata(user).postCache,undefined);
    }
    function select(i){
      msg.swipe_id=i;
      msg.mes=msg.swipes[i];
      msg.extra=structuredClone(msg.swipe_info[i].extra??{});
      h.events.swipe();
    }
    select(1);
    await h.app.engine.intercept('swipe');
    assert.equal(injected,proposal);
    await h.events.received(2,'swipe');
    await tick();
    assert.notEqual(metadata(msg).branchId,original.branchId);
    assert.equal(currentEvent(h)?.characterId,planned && !['首轮未演','不同正文'].includes(first)?id:undefined);
    assert.equal(h.state().cooldownIds,undefined);
    assert.deepEqual({decisions,judgments,plans},{decisions:1,judgments:['不同正文','写盘失败'].includes(first)?2:1,plans:1});
    select(0);
    assert.deepEqual(metadata(msg),original);
    assert.equal(currentEvent(h)?.characterId,opened?id:undefined);
    assert.deepEqual(h.state().cooldownIds,first==='暂缓'?[id]:undefined);
    assert.deepEqual(msg.swipes,[text,first==='不同正文'?'空无一人。':text]);
  });
}

test('同楼暂缓只在操作所属 Swipe 生效',async t=>{
  const h=setup(t,{prepareCoopCapsule:async()=>capsule()});
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  const msg={mes:'重逢',swipe_id:0,swipe_info:[{},{}],swipes:['重逢','分开']};
  h.ctx.chat.push(msg);
  await triggerEvent(h,id);
  await h.app.manual('coop',{type:'dismiss',id});
  assert.deepEqual(h.state().cooldownIds,[id]);
  msg.swipe_id=1;
  msg.mes=msg.swipes[1];
  assert.equal(h.state().cooldownIds,undefined);
  msg.swipe_id=0;
  msg.mes=msg.swipes[0];
  assert.deepEqual(h.state().cooldownIds,[id]);
});

test('极简模式唯一就绪角色暂缓两楼不请求时机判断，第三楼重新判断',async t=>{
  let id, calls=0;
  const h=setup(t,{
    start:async()=>fixture(),decide:async()=>verdict('stay'),planCoop:async()=>planFor(id),
    settleReply:async()=>{calls++;return {recap:'重逢',flags:[],coopOpened:true};},
  });
  id=await h.add('菲碧');
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'always',judgeMode:'minimal'});
  await h.app.manual('start',{});
  await deliverTurn(h,'见面','她打招呼。');
  await h.app.manual('coop',{type:'dismiss',id});
  for (const text of ['稍等','晚点再说']) {
    const reply=await deliverTurn(h,'等等',text);
    assert.equal(metadata(reply).ops[0].postDisabled,true);
    assert.equal(calls,1);
  }
  await deliverTurn(h,'一起修灯','菲碧走过来。');
  assert.equal(calls,2);
  assert.equal(currentEvent(h).characterId,id);
});

test('首轮由主对话一次写出，保留正文包装、状态栏与所有 Swipe，暂缓和写盘失败均不改字',async t=>{
  const h=setup(t,{prepareCoopCapsule:async()=>capsule(),settleIdle:async()=>({coopOpened:true})});
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  await triggerEvent(h,id);
  assert.equal(h.ctx.chat[0].mes,'开场');
  h.ctx.chat.push({is_user:true,mes:'我去灯塔。'});
  await h.app.engine.intercept('normal');
  const raw='<content>灯亮了。'+opening+'风吹灭了蜡烛。</content><UpdateVariable>状态</UpdateVariable>';
  const reply={mes:raw,swipe_id:1,swipes:['另一条',raw],
    swipe_info:[{}, {extra:{display_text:'显示内容'}}],extra:{display_text:'显示内容'}};
  let updates=0;
  h.ctx.updateMessageBlock=()=>{updates++;};
  h.ctx.chat.push(reply);
  await h.events.received(2,'normal');
  assert.equal(currentEvent(h).turnsPlayed,1);
  assert.equal(settlementBody(reply),raw);
  assert.equal(reply.mes,raw);
  assert.deepEqual(replay(structuredClone(h.ctx.chat)),h.state());
  h.ctx.saveChat=async()=>false;
  await assert.rejects(h.app.manual('coop',{type:'dismiss',id}),/保存失败/);
  assert.equal(currentEvent(h).turnsPlayed,1);
  h.ctx.saveChat=async()=>true;
  await h.app.manual('coop',{type:'dismiss',id});
  assert.equal(reply.mes,raw);
  assert.deepEqual(reply.swipes,['另一条',raw]);
  assert.equal(reply.extra.display_text,'显示内容');
  assert.equal(reply.swipe_info[1].extra.display_text,'显示内容');
  assert.equal(updates,0);
});

test('三轮事件从第 2 轮继续，重写只改剩余两轮，首轮不授予羁绊成果', async t => {
  const plays = [];
  const h = setup(t, {
    prepareCoopCapsule: async (_c, {played=0,currentCapsule}) => {
      plays.push(played);
      return currentCapsule ? {...currentCapsule,beatPlan:['重写首轮','递出灯油','等玩家决定去留']} :
        {...capsule(),beatPlan:['递出钥匙','讨论分工','决定守夜']};
    },
    decide: async () => verdict('stay'),
    settleIdle: async () => ({coopOpened:true}),
    settleReply: async () => result,
  });
  const id = await h.add('菲碧');
  Object.assign(h.ctx.extensionSettings.storyGrid, {coopTrigger:'manual', coopTurns:3});
  await triggerEvent(h,id);
  await deliverTurn(h,'去守灯',opening);
  assert.equal(currentEvent(h).stage,'question');
  assert.equal(currentEvent(h).turnsPlayed,1);
  assert.equal(h.state().coop.characters[id].rank,0);
  await h.app.manual('coop',{type:'regenerate',id});
  assert.deepEqual(plays,[0,1]);
  assert.deepEqual(currentEvent(h).capsule.beatPlan,['递出钥匙','递出灯油','等玩家决定去留']);
  assert.equal(h.ctx.chat[0].mes,'开场');
  assert.equal(h.ctx.chat[2].mes,opening);
  await deliverTurn(h,'我接过钥匙。','菲碧递给我一壶灯油。');
  const prompt = metadata(h.ctx.chat.at(-2)).receipt.prompt;
  for (const term of ['第 2/3 轮','递出灯油','共同修灯','如何分工','首轮已在上一条回复中演出'])
    assert.ok(prompt.includes(term),term);
  assert.ok(!prompt.includes('等玩家决定去留'));
  assert.equal(currentEvent(h).turnsPlayed,2);
  assert.equal(currentEvent(h).stage,'resolution');
  assert.equal(currentEvent(h).inlineOpening,undefined);
  assert.equal(h.state().coop.characters[id].rank,0);
  await assert.rejects(h.app.manual('coop',{type:'dismiss',id}), /只可在首次回应前/);
  await deliverTurn(h,'我来守夜。','她终于安心睡去。');
  assert.match(metadata(h.ctx.chat.at(-2)).receipt.prompt,/第 3\/3 轮/);
  assert.equal(h.state().board,null);
  assert.equal(h.state().coop.characters[id].rank,1);
});

test('企划无效时不重试，不追加正文，正常保存章间好感', async t=>{
  let id,plans=0;
  const h=setup(t,{
    planCoop:async()=>{plans++;return {characterId:id,beatPlan:[]};},
    settleIdle:async()=>({coopOpened:true,coopAffinity:[{id:low,delta:1,reason:'守灯'}]}),
  });
  id=await h.add('菲碧');
  const low=await h.add('小雪',29);
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'auto',coopIdleSettlement:true});
  const reply=await deliverTurn(h,'到灯塔去。','菲碧向我招手。');
  assert.equal(plans,1);
  assert.equal(reply.mes,'菲碧向我招手。');
  assert.equal(h.state().board,null);
  assert.equal(h.state().coop.characters[low].affinity,30);
  assert.deepEqual(h.state().coop.pendingQueue,[id,low]);
});

test('发前首轮按完整正文绑定，恢复原文仍复用首轮，旧存档有无追加段落均能回放',async t=>{
  let id;
  const h=setup(t,{
    start:async()=>fixture(),decide:async()=>advance(),
    settleReply:async()=>({recap:'到达',flags:[],coopOpened:true}),
    planCoop:async()=>planFor(id),
  });
  id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='always';
  await h.app.manual('start',{});
  const raw='<正文>看见灯塔。'+opening+'</正文>';
  const reply=await deliverTurn(h,'走向灯塔。',raw);
  assert.equal(reply.mes,raw);
  assert.equal(selectReplyBody(reply),false);
  assert.equal(settlementBody(reply),raw);
  const old=structuredClone(h.ctx.chat);
  const ops=metadata(old.at(-1)).ops;
  const saved=ops.at(-1), savedEvent=saved.event;
  delete savedEvent.performed;
  delete saved.event;
  ops.push({id:'old',base:saved.id,kind:'coopStart',event:savedEvent});
  assert.equal(replay(old).board.nodes.coop_event.coop.turnsPlayed,0);
  savedEvent.opening=opening;
  old.at(-1).mes=raw+'\n\n'+opening;
  assert.equal(replay(old).board.nodes.coop_event.coop.turnsPlayed,1);
  assert.equal(selectReplyBody(old.at(-1)),false);
  reply.mes=raw.replace('灯塔','海湾');
  assert.equal(selectReplyBody(reply,raw),true);
  assert.ok(h.state().staleSettlement);
  const changed=reply.mes;
  reply.mes=raw;
  assert.equal(selectReplyBody(reply,changed),true);
  assert.equal(h.state().staleSettlement,null);
  assert.equal(currentEvent(h).turnsPlayed,1);
  assert.equal(previousSettlement(h.ctx.chat,2).text,raw);
});

test('同一 Swipe 续写只核对实际演出，不再请求企划或追加开场',async t=>{
  let id,plans=0,reviews=0;
  const h=setup(t,{
    start:async()=>fixture(),decide:async()=>advance(),
    settleReply:async()=>{reviews++;return {recap:'在塔楼重逢',flags:[],coopOpened:true};},
    planCoop:async()=>{plans++;return planFor(id);},
  });
  id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='always';
  await h.app.manual('start',{});
  const reply=await deliverTurn(h,'进塔。','菲碧站在窗前。'+opening);
  await h.app.engine.intercept('continue');
  reply.mes+='她在等我点头。';
  await h.events.received(2,'appendFinal');
  await tick();
  assert.deepEqual([plans,reviews],[1,2]);
  const raw='菲碧站在窗前。'+opening+'她在等我点头。';
  assert.equal(reply.mes,raw);
  assert.equal(currentEvent(h).turnsPlayed,1);
  assert.equal(selectReplyBody(reply),false);
  await h.app.manual('coop',{type:'dismiss',id});
  assert.equal(reply.mes,raw);
  assert.equal(h.state().board.currentNodeId,'watch');
});

test('极简模式判路明确不触发时不再请求企划或楼后核对', async t=>{
  const calls=[];
  const director=createDirector(()=>h.ctx,()=>h.ctx.extensionSettings.storyGrid,async (_c,_s,prompt)=>{
    calls.push(prompt);
    return {...verdict('stay'),coopPlan:null};
  });
  const h=setup(t,{...director,start:async()=>fixture()});
  await h.add('菲碧');
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'always',judgeMode:'minimal'});
  await h.app.manual('start',{});
  const reply=await deliverTurn(h,'我继续看海。','潮水涨了。');
  assert.equal(calls.length,1);
  assert.match(calls[0],/【羁绊事件时机与企划】/);
  assert.doesNotMatch(metadata(reply).turn.prompt,/本楼羁绊首轮/);
  assert.equal(metadata(reply).ops[0].postDisabled,true);
  assert.equal(currentEvent(h),undefined);
});

test('智能本地选卡只做一次发前企划，主对话收到选中人物蓝图，楼后与路线共用核对',async t=>{
  let id, injected;
  const calls=[];
  const director=createDirector(()=>h.ctx,()=>h.ctx.extensionSettings.storyGrid,async (_c,_s,prompt)=>{
    calls.push(prompt);
    if(prompt.includes('【羁绊事件时机与企划】')) return {coopPlan:planFor(id)};
    return {flags:[],recap:'看守放行。',details:[detail('gate')],
      choices:[{id:'watch_gate',actionTitle:'推门',actionPrompt:'我推门。'}],coopOpened:true};
  });
  const h=setup(t,{...director,start:async()=>fixture()});
  id=await h.add('菲碧');
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'always',judgeMode:'smart'});
  await h.app.manual('start',{});
  h.ctx.loadWorldInfo=async()=>({entries:[
    {comment:'[sg_coop_rank_4]',disable:false,content:'## Rank 1\n旧友的默契\n## Rank 2\n未到阶段'},
    {comment:'[sg_coop_forms]',disable:false,content:'留一把钥匙'},
  ]});
  h.ctx.setExtensionPrompt=(_,text)=>{injected=text;};
  const edge=routes(h.state().board).find(e=>e.to==='watch');
  h.app.engine.select(edge);
  h.ctx.chat.push({is_user:true,mes:edge.actionPrompt});
  await h.app.engine.intercept('normal');
  assert.equal(calls.length,1);
  assert.match(calls[0],/【羁绊事件时机与企划】/);
  assert.doesNotMatch(calls[0],/五选一裁决/);
  assert.equal(h.state().board.currentNodeId,'dock');
  for(const term of ['旧友的默契','留一把钥匙','本楼羁绊首轮','菲碧','询问安排','当前格剧本'])
    assert.ok(injected.includes(term),term);
  assert.doesNotMatch(injected,/未到阶段|完成交接/);
  const raw='守卫看过信，向旁边让了一步。'+opening;
  h.ctx.chat.push({mes:raw});
  await h.events.received(2,'normal');
  await tick();
  assert.equal(calls.length,2);
  assert.match(calls[1],/coopOpened/);
  assert.equal(currentEvent(h).turnsPlayed,1);
  assert.equal(h.ctx.chat[2].mes,raw);
});

for(const mode of ['auto','always']) test('发前已有计划但正文中断，不记首轮或提前移动 · '+mode,async t=>{
  let id, reviews=0;
  const h=setup(t,{
    start:async()=>fixture(),decide:async()=>({...advance(),coopPlan:planFor(id)}),
    planCoop:async()=>planFor(id),settleIdle:async()=>{reviews++;return {coopOpened:true};},
    settleReply:async()=>{reviews++;return {flags:[],recap:'到达',coopOpened:true};},
  });
  id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger=mode;
  if(mode==='always') await h.app.manual('start',{});
  const before=h.state().board;
  h.ctx.chat.push({is_user:true,mes:'一起守灯。'});
  await h.app.engine.intercept('normal');
  assert.match(metadata(h.ctx.chat[1]).receipt.prompt,/本楼羁绊首轮/);
  const reply={mes:'菲碧刚要开口'};
  h.ctx.chat.push(reply);
  h.ctx.streamingProcessor={messageId:2,isFinished:false,isStopped:true};
  await h.events.received(2,'normal');
  await tick();
  assert.equal(reviews,0);
  assert.equal(metadata(reply).ops,undefined);
  assert.deepEqual(h.state().board,before);
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
});

for (const score of [true,false]) test('章间回响只复用已启用的好感结算，忽略机会不计进展 · '+score,async t=>{
  const calls=[];
  const director=createDirector(()=>h.ctx,()=>h.ctx.extensionSettings.storyGrid,async (_c,_s,p)=>{
    calls.push(p);
    return {coopAffinity:[],memories:[{by:'player',quote:'把蓝围巾留给你',fact:'把蓝围巾给菲碧保管',tone:'托付',knows:['菲碧'],topics:['围巾']}]};
  });
  const h=setup(t,director);
  await h.add('菲碧',2);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=true;
  await deliverTurn(h,'菲碧，把蓝围巾留给你。','她把围巾放进柜子。');
  assert.equal(calls.length,1);
  assert.match(calls[0],/memories/);
  assert.equal(h.state().echoes.records.size,1);
  h.ctx.extensionSettings.storyGrid.coopIdleSettlement=score;
  let prompt;
  h.ctx.setExtensionPrompt=(_,text)=>{if(text)prompt=text;};
  await deliverTurn(h,'菲碧，围巾呢？','她转身看向窗外。');
  assert.match(prompt,/把蓝围巾留给你/);
  assert.equal(calls.length,score?2:1);
  if(score) assert.match(calls[1],/核对本楼回响/);
  const items=[...h.state().echoes.records.values()];
  assert.equal(items.length,1);
  assert.equal(items[0].last,undefined);
});

test('旧版 Coop 历阶摘要与结算小结合并，不把胶囊设想当原话，修正后只用新摘要', async t=>{
  const h=setup(t,{prepareCoopCapsule:async()=>capsule(),settleIdle:async()=>({coopOpened:true}),
    decide:async()=>verdict('stay'),settleReply:async()=>result});
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  await triggerEvent(h,id);
  await deliverTurn(h,'走吧。',opening);
  const msg=await deliverTurn(h,'我来修灯芯。','灯亮了。');
  const ops=structuredClone(metadata(msg).ops);
  const saved=ops.find(op=>op.kind==='settle');
  delete saved.result.memories;
  writeMetadata(msg,{ops});
  const records=()=>[...h.state().echoes.records.values()];
  assert.equal(records().length,1);
  const first=records()[0];
  assert.deepEqual(first.knows,['菲碧']);
  assert.match(first.fact,/重新通航/);
  assert.match(first.fact,/共同打捞/);
  assert.doesNotMatch(first.fact,/询问安排|完成交接|同行凭据/);
  assert.equal(first.quote,undefined);
  await h.app.manual('coop',{type:'correct',id,rank:1,summary:{summary:'港口恢复照明',choice:'修灯',
    result:'灯亮了',change:'更加信任',openThreads:[],resolvedThreads:[]}});
  assert.equal(records().length,1);
  assert.match(records()[0].fact,/港口恢复照明/);
  assert.doesNotMatch(records()[0].fact,/重新通航/);
});

for(const chapter of [true,false]) test('手动首轮未演可沿用企划，不自动重试或占用角色 · '+(chapter?'危机格':'章间'),async t=>{
  let plans=0, reviews=0, decisions=0;
  const settle=async(_,text)=>{ reviews++;return {flags:[],recap:'局势紧张',coopOpened:text===opening,coopAffinity:[]}; };
  const h=setup(t,{
    start:async()=>fixture(),prepareCoopCapsule:async()=>{plans++;return capsule();},
    decide:async()=>++decisions===1?advance():verdict('stay'),settleReply:settle,settleIdle:settle,
  });
  const id=await h.add('菲碧');
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'manual',coopIdleSettlement:false,judgeMode:'minimal'});
  if(chapter) await h.app.manual('start',{});
  await triggerEvent(h,id);
  const plan=h.state().scheduledCoop;
  await deliverTurn(h,'先冲出去。','我没敢停留，守卫已追到门外。');
  assert.equal(h.state().scheduledCoop,undefined);
  assert.equal(h.state().board?.standaloneCoop,undefined);
  assert.ok(h.state().coop.pendingQueue.includes(id));
  if(chapter) assert.equal(h.state().board.nodes[h.state().board.currentNodeId].type,'crisis');
  assert.equal(reviews,1);
  await deliverTurn(h,'再等等。','四下无声。');
  assert.equal(reviews,1);
  const find=text=>[...document.body.descendants()].find(el=>el.textContent===text);
  h.app.map.open('coop','event');
  assert.ok(find('沿用企划 · 菲碧'));
  find('沿用企划 · 菲碧').click();
  await tick();
  assert.deepEqual(h.state().scheduledCoop,plan);
  await deliverTurn(h,'我走向她。',opening);
  assert.equal(currentEvent(h)?.turnsPlayed,1);
  assert.equal(currentEvent(h)?.capsuleId,plan.slot.capsuleId);
  assert.deepEqual([plans,reviews],[1,2]);
});

test('未演的手动企划随当前 Swipe 回放，取消后再次触发才重新企划',async t=>{
  let plans=0;
  const h=setup(t,{start:async()=>fixture(),decide:async()=>advance(),
    prepareCoopCapsule:async()=>{plans++;return capsule();},
    settleReply:async(_,text)=>({flags:[],recap:'进塔',coopOpened:text===opening})});
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  await h.app.manual('start',{});
  await triggerEvent(h,id);
  h.ctx.chat.push({is_user:true,mes:'进塔'});
  await h.app.engine.intercept('normal');
  const msg={mes:'塔里空无一人。',swipe_id:0,swipe_info:[{},{}],swipes:['塔里空无一人。',opening]};
  h.ctx.chat.push(msg);
  await h.events.received(2,'normal');await tick();
  const select=i=>{msg.swipe_id=i;msg.mes=msg.swipes[i];msg.extra=structuredClone(msg.swipe_info[i].extra??{});h.events.swipe();};
  select(1);
  await h.app.engine.intercept('swipe');
  await h.events.received(2,'swipe');await tick();
  assert.equal(currentEvent(h)?.turnsPlayed,1);
  assert.ok(!h.state().manualPlans?.has(id));
  select(0);
  assert.ok(h.state().manualPlans?.has(id));
  h.app.map.open('coop','event');
  const cancel=[...document.body.descendants()].find(el=>el.textContent==='取消保留');
  assert.ok(cancel);
  cancel.click();await tick();
  assert.ok(!h.state().manualPlans?.has(id));
  assert.equal(h.state().cooldownIds,undefined);
  assert.ok(h.state().coop.pendingQueue.includes(id));
  await triggerEvent(h,id);
  assert.equal(plans,2);
  select(1);
  assert.equal(currentEvent(h)?.turnsPlayed,1);
});

test('手动首轮略过后，改角色设定会放弃旧企划',async t=>{
  let plans=0;
  const h=setup(t,{prepareCoopCapsule:async()=>capsule('企划'+(++plans)),settleIdle:async()=>({coopOpened:false,coopAffinity:[]})});
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  await triggerEvent(h,id);
  await deliverTurn(h,'等会儿。','大雨倾盆。');
  assert.ok(h.state().manualPlans?.has(id));
  await h.app.manual('coop',{type:'edit',id,name:'菲碧',notes:'重新设定'});
  await triggerEvent(h,id);
  assert.equal(h.state().scheduledCoop.slot.capsule.title,'企划2');
});

test('章间保留的企划在相同题材可手动沿用，轮数变更后重新企划',async t=>{
  let plans=0;
  const h=setup(t,{start:async()=>fixture(),prepareCoopCapsule:async(_,opts)=>{
    plans++;
    return {...capsule(),beatPlan:['询问安排','共同修灯','完成交接'].slice(0,opts.turns)};
  },settleIdle:async()=>({coopOpened:false,coopAffinity:[]}),decide:async()=>advance(),
  settleReply:async()=>({flags:[],recap:'暂时避雨',coopOpened:false})});
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  await triggerEvent(h,id);
  await deliverTurn(h,'先等一等。','屋外大雨。');
  await h.app.manual('start',{});
  await triggerEvent(h,id);
  assert.equal(plans,1);
  await deliverTurn(h,'我去钟楼。','守卫拦住了我。');
  h.ctx.extensionSettings.storyGrid.coopTurns=3;
  await triggerEvent(h,id);
  assert.equal(h.state().scheduledCoop.slot.totalTurns,3);
  assert.equal(plans,2);
});

for (const action of ['outline','undo','redo','refresh']) test('待演安排跟随有效操作，不重复企划 · '+action,async t=>{
  let plans=0;
  const h=setup(t,{
    start:async()=>({...fixture(),chapterPlan:{acts:[
      {from:1,to:2,goal:'进塔',turn:'遇见守卫'},{from:3,to:4,goal:'出海',turn:'灯塔亮起'},
    ]}}),
    prepareCoopCapsule:async()=>{plans++;return capsule();},
    decide:async(b,_input,_edge,refresh)=>refresh?verdict('refresh'):b.currentNodeId==='dock'?advance():verdict('stay'),
    settleReply:async(_,text)=>({flags:[],recap:'塔下',coopOpened:text===opening}),
  });
  const id=await h.add('菲碧');
  h.ctx.extensionSettings.storyGrid.coopTrigger='manual';
  await h.app.manual('start',{});
  if(action!=='outline') await deliverTurn(h,'进塔。','守卫让开了路。');
  if(action==='redo') await h.app.manual('undo');
  await triggerEvent(h,id);
  const before=h.state(), saved=before.scheduledCoop.slot.capsuleId;
  await h.app.manual(action,{revision:before.revision,from:3,goal:'检查航灯'});
  assert.notEqual(h.state().revision,before.revision);
  assert.equal(h.state().scheduledCoop?.slot.capsuleId,saved);
  await deliverTurn(h,'我停下脚步。',action==='outline'?'钟声响起。':opening);
  if(action==='outline') assert.equal(h.state().manualPlans?.get(id)?.slot.capsuleId,saved);
  else assert.equal(currentEvent(h)?.capsuleId,saved);
  assert.equal(plans,1);
});

test('取消保留不暂缓角色，切到章间自动后下一楼就能邀请',async t=>{
  const h=setup(t,{
    prepareCoopCapsule:async()=>capsule(),
    planCoop:async({candidates})=>planFor(candidates[0].id),
    settleIdle:async(_,text)=>({coopAffinity:[],coopOpened:text===opening}),
  });
  const id=await h.add('菲碧'), s=h.ctx.extensionSettings.storyGrid;
  Object.assign(s,{coopTrigger:'manual',coopIdleSettlement:false});
  await triggerEvent(h,id);
  await deliverTurn(h,'等一等。','风声很大。');
  h.app.map.open('coop','event');
  [...document.body.descendants()].find(el=>el.textContent==='取消保留').click();
  await tick();
  s.coopTrigger='auto';
  await deliverTurn(h,'我走近她。',opening);
  assert.equal(currentEvent(h)?.characterId,id);
});

test('章间不采纳回响出口，诊断留下原因，聊天只保留有效互动',async t=>{
  const stats=createPromptStats(), calls=[];
  const director=createDirector(()=>h.ctx,()=>h.ctx.extensionSettings.storyGrid,async(_,__,p)=>{
    calls.push(p);
    if(calls.length===1) return {coopAffinity:[],memories:[{by:'reply',quote:'封港时一起走',
      fact:'菲碧答应封港时接应',knows:['菲碧'],topics:['封港']}]};
    return {coopAffinity:[],echo:{level:'fate',quote:'菲碧把船靠岸',change:'兑现接应',exit:{kind:'ending',canAct:true}}};
  },stats);
  const h=setup(t,director);
  await h.add('菲碧',1);
  Object.assign(h.ctx.extensionSettings.storyGrid,{coopTrigger:'manual',coopIdleSettlement:true});
  await deliverTurn(h,'以后呢？','菲碧说，封港时一起走。');
  const reply=await deliverTurn(h,'菲碧，封港了。','菲碧把船靠岸。');
  const op=metadata(reply).ops.at(-1);
  assert.equal(calls.length,2);
  assert.equal(op.echo.change,'兑现接应');
  assert.equal(op.echo.exit,undefined);
  assert.equal(op.review,undefined);
  assert.match(stats.read()[0].review?.exit ?? '',/章间/);
  assert.doesNotMatch(JSON.stringify(stats.read()),/菲碧|封港|靠岸/);
});
