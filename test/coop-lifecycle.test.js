import assert from 'node:assert/strict';
import test from 'node:test';
import { mount } from '../index.js';
import { notice } from '../src/dom.js';
import { metadata, replay, append, resettlementReply } from '../src/state.js';
import { applyCoopAction, COOP_THRESHOLDS, emptyCoop, exportCoop } from '../src/coop-model.js';
import { generateChapterSkeleton } from '../src/mapgen.js';
import { installDOM } from './dom-fixture.js';
import { advance, detail, fixture, verdict } from './fixture.js';

const capsule = (name='共同修灯') => ({ title:name, form:name, coreIssue:'如何分工', growthGoal:'互相信任',
  promptDirection:'安排现场合作', requiresRelationship:false, boonIdea:'同行凭据', beatPlan:['询问安排','完成交接'] });
const event = { progressed:true, completed:true, summary:{choice:'选择合作',result:'重新通航',change:'更加信任',
  openHooks:['残缺的水图'],resolvedHooks:[]},boon:'开启同行仓库' };
const result = {flags:[],recap:'共同打捞',coopEvent:event};

function setup(t, director) {
  installDOM(t);
  document.addEventListener=()=>{};
  globalThis.requestAnimationFrame=()=>1;
  globalThis.cancelAnimationFrame=()=>{};
  const events={};
  const ctx={chatId:'qa',chat:[{mes:'开场'}],extensionSettings:{storyGrid:{coopTurns:2}},
    setExtensionPrompt(){}, saveSettingsDebounced(){},saveChat:async()=>true,
    eventTypes:{MESSAGE_RECEIVED:'received'},eventSource:{on:(name,fn)=>{events[name]=fn;}}};
  const app=mount({context:()=>ctx,director});
  t.after(()=>{clearTimeout(notice.timer);delete globalThis.requestAnimationFrame;delete globalThis.cancelAnimationFrame;delete globalThis.storyGridInterceptor;});
  const state=()=>replay(ctx.chat, undefined, ctx.chatMetadata);
  const add=async (name,initialAffinity=30)=>{
    await app.manual('coop',{type:'add',name,rankPlan:4,initialAffinity});
    return Object.values(state().coop.characters).find(c=>c.name===name).id;
  };
  return {ctx,app,state,add,events};
}

test('胶囊逐人生成且同章避重，开局失败重试使用已保存胶囊，落盘失败不残留角色',async t=>{
  const calls=[];
  let attempts=0;
  const h=setup(t,{
    prepareCoopCapsule: async (c, opts)=>{calls.push({name:c.name,previous:opts.previous});return capsule(c.name);},
    start:async opts=>{
      if (++attempts===1) throw Error('开局失败');
      assert.deepEqual(opts.coopSlots.map(s=>s.characterName),['阿晴','老师']);
      return fixture();
    },
  });
  const ids=[await h.add('阿晴'),await h.add('老师')];
  const progress = [];
  await assert.rejects(h.app.manual('start',{coopIds:ids, progress: text => progress.push(text)}),/开局失败/);
  assert.deepEqual(progress, ['正在准备阿晴的羁绊事件（1/2）…', '正在准备老师的羁绊事件（2/2）…', '正在生成本章棋盘…']);
  assert.equal(Object.keys(h.state().coop.capsules).length,2);
  await h.app.manual('start',{coopIds:ids});
  assert.deepEqual(calls,[{name:'阿晴',previous:[]},{name:'老师',previous:[{form:'阿晴',coreIssue:'如何分工'}]}]);
  const before=structuredClone(h.ctx.chat);
  h.ctx.saveChat=async()=>false;
  await assert.rejects(h.add('第三人'),/保存失败/);
  assert.deepEqual(h.ctx.chat,before);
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
  h.ctx.chat[2].mes='拒绝';
  assert.equal(h.state().coop.characters[id].affinity,28);
  h.ctx.saveChat=async()=>false;
  await assert.rejects(h.app.manual('coopIdle'),/保存失败/);
  assert.equal(metadata(h.ctx.chat[2]).ops.length,1);
  h.ctx.saveChat=async()=>true;
  await h.app.manual('coopIdle');
  assert.equal(h.state().coop.characters[id].affinity,23);
  assert.equal(h.state().coop.characters[id].affinityLog.length,1);
  h.ctx.chat[2].mes='接受';
  assert.deepEqual(h.state().coop.pendingQueue,[id]);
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
  floor(advance());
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
    settleReply:async()=>{settlements++;return {...result,coopAffinity:[{id,delta:1,reason:'配合'}]};},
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
  reply.mes='暴雨冲散了众人';
  assert.equal(h.state().coop.characters[id].failures.length,1);
  assert.equal(h.state().board.nodes.watch.coop.status,'failed');
});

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
        calls++;
        assert.equal(coop.characters[id].rank, target - 1);
        assert.equal(board.nodes.watch.coop.confirmedRelationship, relationship);
        assert.equal(text, '同伴接稳钥匙，点亮了航灯，在灯下等待我的表态。');
        assert.deepEqual(options, { archiveConfirmed: true, playerInput: input });
        return answered ? result : { flags: [], recap: '等待回应', coopEvent: { progressed: false, completed: false } };
      },
    });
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

test('普通主线有名单时仅实际好感变化读回聊天，空列表及全零不读回', async t => {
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
    [[{ id, delta: 2, reason: '协力点灯' }], 1]]) {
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
  assert.equal(h.state().coop.characters[id].affinity, 3);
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
  reply.mes = '风起，暂缓通航。';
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
