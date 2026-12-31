import assert from 'node:assert/strict';
import test from 'node:test';
import { mount } from '../index.js';
import { prepareBoard } from '../src/board.js';
import { editAct } from '../src/chapter-plan.js';
import { pendingBeats } from '../src/story-beats.js';
import { notice } from '../src/dom.js';
import { createDirector } from '../src/director.js';
import { buildPrompt } from '../src/prompt.js';
import { settlementKey, settleText } from '../src/settlement.js';
import { append, cacheSettlement, metadata, replay, resettlementReply, selectReplyBody, unsettledTurn, writeMetadata } from '../src/state.js';
import { settleBoard, transition } from '../src/transitions.js';
import { DEFAULTS } from '../src/types.js';
import { installDOM } from './dom-fixture.js';
import { afterOpening, advance, fixture, openingFacts, verdict } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';

const points = [
  { kind: '困难', title: '两份船单', when: '船员准备登船', event: '同一张票出现在两份名单里，船家只认一份。' },
  { kind: '刺激', title: '陌生的笔迹', when: '核对失踪名单时', event: '看似失踪的船员刚刚亲笔签了名。' },
  { kind: '高潮', title: '最后的泊位', when: '两队人都到了岸边', event: '最后的泊位只够一支船队靠岸。' },
];
const changed = { id: 'p2', kind: '刺激', title: '山道来信', when: '抵达山口', event: '信使认出了失踪者的印章。' };
const text = '船家拿出两份名单，指着同一个号码。大家决定离开码头，走山路。';
const hit = { id: 'p1', quote: '船家拿出两份名单', result: '船单重号，大家改走山路。' };
const answer = { flags: [], recap: text, beatReview: { hits: [hit], reason: '已弃船改走山路', replace: [changed] } };
function writer(beats = points, settings = {}) {
  const calls = [];
  const mock = { reply: p => ({ ...chapterAnswer(p), beats }) };
  const director = createDirector(() => ({chat: []}), () => ({ ...DEFAULTS, ...settings }), (_, s, prompt) => {
    calls.push(prompt);
    return mock.reply(prompt, s);
  });
  return { director, mock, calls };
}

test('开局同一次请求按实际层数规划剧情点，缺项按分幕补足，历史与编号由本地管理', async () => {
  for (const [layers, count] of [[4,3],[5,3],[6,4],[8,4],[9,5],[12,5],[13,6],[16,6],[17,7],[20,7]]) {
    const {director, calls} = writer([{ ...points[0], id:'p9', result:'已完成' }, null, points[0], points[1]]);
    const b = await director.start({layers, seed: 5});
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('beats 按适合出现的先后写 ' + count + ' 项'));
    assert.match(calls[0], /不绑定格子|不绑定具体格子/);
    const beats = b.chapterPlan.beats;
    assert.equal(beats.length, count);
    assert.deepEqual(beats[0], {id:'p1', ...points[0]});
    assert.equal(new Set(beats.map(p => p.title)).size, count);
    assert.deepEqual(new Set(beats.map(p => p.kind)), new Set(['困难', '刺激', '高潮']));
  }
  const collision = await writer([{...points[0], title:'变化 · 2'}]).director.start({layers:4, seed:5});
  assert.equal(new Set(collision.chapterPlan.beats.map(p => p.title)).size, 3);
});

test('剧情点只按已写正文兑现，判路和开篇不提前记账，重大偏离只改未发生的点', async () => {
  const {director, mock, calls} = writer();
  const board = await director.start({layers:4, seed:1});
  const before = afterOpening(board);
  const original = structuredClone(before);
  assert.match(buildPrompt(board), /同一张票/);
  assert.doesNotMatch(buildPrompt(board), /最后的泊位/);
  assert.doesNotMatch(buildPrompt(before, {}, {}, 'stay'), /同一张票|最后的泊位/);
  mock.reply = () => answer;
  const facts = await director.settleReply(before, text);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /beatReview/);
  const after = settleBoard(before, facts, 12);
  const [first, second, third] = after.chapterPlan.beats;
  assert.equal(first.result, hit.result);
  assert.equal(first.floor, 12);
  assert.equal(first.layer, 1);
  assert.equal(second.title, changed.title);
  assert.deepEqual(third, original.chapterPlan.beats[2]);
  assert.deepEqual(before, original);
  assert.doesNotMatch(buildPrompt(after), /同一张票|亲笔签/);
  assert.match(buildPrompt(after), /失踪者的印章/);
});

function harbor() {
  const board = fixture();
  board.chapterPlan = {
    acts: [{from:1,to:2,goal:'核对名单',turn:'隐情'}, {from:3,to:4,goal:'带船员回家',turn:'取舍'}],
    beats: points.map((p, i) => ({ ...p, id:'p' + (i + 1) })),
  };
  return prepareBoard(board);
}

test('不凭意图或计划记账，伪造或重复引文、陌生编号和无理由改写不干扰主线', async () => {
  const {director, mock} = writer();
  const b = harbor();
  mock.reply = () => ({ ...answer, beatReview: {
    hits: [null, { ...hit, quote: '正文里没说过的话' }, { ...hit, id:'p9' }, { ...hit, quote:'船家' }],
    replace:[changed],
  } });
  const unverified = await director.settleReply(b, text);
  assert.equal(unverified.beatReview, undefined);
  assert.deepEqual(settleBoard(b, unverified).chapterPlan, b.chapterPlan);
  mock.reply = () => ({ ...answer, beatReview: { hits:[hit, {...hit, result:'又发生一次'}], reason:'改道',
    replace:[{...changed,id:'p1'}, {id:'p3'}, { ...changed, id:'p404' }] } });
  const facts = await director.settleReply(b, text);
  assert.deepEqual(facts.beatReview, { hits:[hit] });
  const done = settleBoard(b, facts, 2);
  const duplicate = await director.settleReply(done, text);
  assert.equal(duplicate.beatReview, undefined);
  assert.deepEqual(settleBoard(done, duplicate, 3).chapterPlan, done.chapterPlan);
  assert.deepEqual(transition(b, { ...advance(), beatReview: facts.beatReview }).chapterPlan, b.chapterPlan);
});

test('开篇实际写到的剧情点能在原结算中兑现，旧存档、羁绊及已完成章节不被强行改写', async () => {
  const {director, mock, calls} = writer();
  const board = await director.start({layers:4, seed:1});
  const opening = transition(board, verdict('stay'));
  assert.ok(opening.chapterPlan.beats.every(p => !p.result));
  mock.reply = () => ({...openingFacts(opening), beatReview:answer.beatReview});
  const first = settleBoard(opening, await director.settleReply(opening, text), 1);
  assert.equal(first.currentNodeId, opening.currentNodeId);
  assert.equal(first.chapterPlan.beats[0].result, hit.result);
  assert.equal(first.opening, undefined);
  assert.equal(calls.length, 2);
  mock.reply = () => answer;
  const legacy = prepareBoard(fixture());
  assert.equal((await director.settleReply(legacy, text)).beatReview, undefined);
  assert.doesNotMatch(calls.at(-1), /beatReview|剧情点（幕后/);
  const b = harbor();
  b.status = 'completed';
  const closing = buildPrompt({...b,currentNodeId:'beacon'});
  assert.match(closing, /最后的泊位只够/);
  assert.doesNotMatch(closing, /亲笔签了名/);
  const ending = await director.settleReply(b, text);
  assert.deepEqual(ending.beatReview, { hits: [hit] });
  assert.doesNotMatch(calls.at(-1), /给 beatReview 增加/);
  b.status = 'active';
  b.nodes.dock.type = 'coop';
  b.nodes.dock.coop = { status:'active', turnsPlayed:0, totalTurns:3, capsule:{beatPlan:['开场','交谈','结束']} };
  mock.reply = () => ({...answer, coopEvent:{progressed:false,completed:false}});
  assert.equal((await director.settleReply(b, text)).beatReview, undefined);
  assert.doesNotMatch(calls.at(-1), /beatReview|两份船单/);
  assert.doesNotMatch(buildPrompt(b), /同一张票/);
});

test('重绘随原请求替换失效点，保留已发生和仍可用的点，撤销、恢复只回放已存结果', async () => {
  const {director, mock, calls} = writer();
  const b = harbor();
  const msg = {mes:text};
  append(msg,{id:'s',kind:'start',board:b});
  append(msg,{id:'t',kind:'turn',base:'s',decision:advance()});
  append(msg,{id:'v',kind:'settle',base:'t',text,result:{...answer,beatReview:{hits:[hit]}}});
  const before = replay([msg]).board;
  mock.reply = prompt => {
    const replacement = writeSkeleton(promptSkeleton(prompt, '重绘候选：'), false);
    replacement.beats = [{...changed,id:'p1'}, changed, {id:'p3', kind:'乱填'}];
    return verdict('replan', {replacement,audit:{stage:false,goal:true,bottleneck:true},recap:'众人转上山道'});
  };
  const decision = await director.decide(before, '弃船离开港区，走山路。');
  assert.match(calls[0], /replacement\.beats/);
  assert.deepEqual(decision.replacement.beats, [changed]);
  append(msg, {id:'r',kind:'turn',base:'v',decision});
  const after = replay([msg]).board;
  assert.deepEqual(after.chapterPlan.beats, [before.chapterPlan.beats[0], changed, before.chapterPlan.beats[2]]);
  append(msg, {id:'u',kind:'undo',base:'r'});
  assert.deepEqual(replay([msg]).board, before);
  append(msg, {id:'redo',kind:'redo',base:'u'});
  assert.deepEqual(replay(JSON.parse(JSON.stringify([msg]))).board, after);
  assert.equal(calls.length, 1);
});

test('剧情点随 Swipe、正文修改和重新结算独立恢复，不串入其他分支', () => {
  const b = harbor();
  const start = {mes:'起点'};
  append(start, {id:'s',kind:'start',board:b});
  const reply = {mes:text,swipe_id:0,swipes:[text,'继续等候'],swipe_info:[{},{}]};
  const chat = [start,reply];
  for (const i of [0,1]) {
    reply.swipe_id = i;
    reply.mes = reply.swipes[i];
    append(reply, {id:'t',kind:'turn',base:'s',decision:advance()});
    append(reply, {id:'v'+i,kind:'settle',base:'t',text:reply.mes,result:i ? {flags:[],recap:'等候'} : answer});
  }
  assert.deepEqual(replay(chat).board.chapterPlan.beats, b.chapterPlan.beats);
  reply.swipe_id = 0;
  reply.mes = text;
  const first = replay(chat).board.chapterPlan.beats;
  assert.equal(first[0].result, hit.result);
  assert.equal(first[1].title, changed.title);
  reply.mes = '他们没有登船。';
  assert.equal(resettlementReply(chat,replay(chat)), reply);
  append(reply, {id:'revised',kind:'settle',base:'t',text:reply.mes,result:{flags:[],recap:'众人止步'}});
  assert.deepEqual(replay(chat).board.chapterPlan.beats, b.chapterPlan.beats);
  reply.mes = text;
  assert.deepEqual(replay(chat).board.chapterPlan.beats, first);
});

const revised = [
  changed,
  {id:'p3', kind:'高潮', title:'山中的选择', when:'大雪封山前', event:'两支队伍需要决定如何分用缆车。'},
];
function mounted(t, chat, director, saveChat) {
  const {find} = installDOM(t);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    clearTimeout(notice.timer);
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const events = {};
  const ctx = {chatId:'port',chat,extensionSettings:{storyGrid:{}},saveChat,setExtensionPrompt() {},
    eventTypes:{MESSAGE_EDITED:'edited', CHAT_CHANGED:'changed'},
    eventSource:{on(name, callback) { events[name] = callback; }},
  };
  const app = mount({context:()=>ctx,director});
  app.map.open();
  return {app,ctx,events,byText: text => find(e => e.textContent === text)};
}

test('实挂路线图默认不放待演文案，展开看结果、主动查看剧透，重拟只请求一次并保留已发生的点', async t => {
  const {director,mock,calls} = writer();
  const msg = {mes:text};
  append(msg,{id:'s',kind:'start',board:harbor()});
  append(msg,{id:'t',kind:'turn',base:'s',decision:advance()});
  append(msg,{id:'v',kind:'settle',base:'t',text,result:{...answer, beatReview:{hits:[hit]}}});
  const chat = [msg];
  const before = replay(chat).board;
  let resolve, saves = 0;
  mock.reply = () => new Promise(done => { resolve = done; });
  const {app, byText} = mounted(t, chat, director, async () => ++saves === 1);
  const panel = byText('本章剧情点 · 已发生 1 / 3').parentNode;
  assert.ok(!panel.open);
  panel.open = true;
  assert.ok(byText('第 2 层 · 第 1 楼　' + hit.result));
  assert.equal(byText('陌生的笔迹'), undefined);
  byText('查看待演内容（含剧透）').click();
  assert.ok(byText('陌生的笔迹'));
  byText('收起待演内容').click();
  assert.equal(byText('陌生的笔迹'), undefined);
  const change = byText('重拟剩余剧情点');
  change.click();
  change.click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(calls.length, 1);
  assert.ok(byText('正在重拟…').disabled);
  assert.match(calls[0], /待重拟的 id：p2、p3/);
  assert.ok(calls[0].includes(hit.result));
  resolve({beats:revised});
  await new Promise(r => setTimeout(r, 0));
  assert.equal(saves, 1);
  const after = replay(chat);
  assert.deepEqual(after.board.chapterPlan.beats, [before.chapterPlan.beats[0], ...revised]);
  assert.deepEqual(after.board.nodes, before.nodes);
  assert.deepEqual(after.board.edges, before.edges);
  assert.deepEqual(after.board.chapterPlan.acts, before.chapterPlan.acts);
  assert.equal(metadata(msg).ops.at(-1).kind, 'outline');
  assert.equal(byText('山道来信'), undefined);
  byText('查看待演内容（含剧透）').click();
  assert.ok(byText('山道来信'));
  assert.ok(!byText('陌生的笔迹'));
  mock.reply = () => ({beats:[changed]});
  const edit = revision => app.manual('outline', {rewriteBeats:true,revision});
  await assert.rejects(edit('v'), /进度已改变/);
  await assert.rejects(edit(after.revision), /未生成完整/);
  mock.reply = () => ({beats:revised});
  await assert.rejects(edit(after.revision), /重复了现有剧情点/);
  assert.equal(saves, 1);
  mock.reply = () => ({beats:before.chapterPlan.beats.slice(1)});
  await assert.rejects(edit(after.revision), /保存失败/);
  assert.equal(saves, 2);
  assert.deepEqual(replay(chat).board, after.board);
  assert.equal(metadata(msg).ops.length, 4);
});

test('手动重拟时末楼正文被改写，过时结果作废，极简回合仍可补结算', async t => {
  const msg = {mes:'在港口'};
  const chat = [msg];
  append(msg,{id:'s',kind:'start',board:harbor()});
  append(msg,{id:'t',kind:'turn',base:'s',decision:advance(),postDisabled:true});
  const all = [{...points[0], id:'p1', title:'另一份船单'}, ...revised];
  const director = {rewriteBeats: async () => { msg.mes = '已离港'; return all; }};
  let saves = 0;
  const {app} = mounted(t, chat, director, async () => { saves++; });
  const rewrite = () => app.manual('outline', {rewriteBeats:true, revision:'t'});
  await assert.rejects(rewrite(), /已改变/);
  assert.equal(saves, 0);
  assert.equal(replay(chat).revision, 't');
  const previous = replay(chat);
  await rewrite();
  assert.equal(saves, 1);
  const snapshot = replay(chat);
  assert.deepEqual(snapshot.board.chapterPlan.beats, all);
  assert.equal(unsettledTurn(chat, snapshot).id, 't');
  assert.notEqual(settlementKey(snapshot, snapshot.board, chat), settlementKey(previous, previous.board, chat));
});

test('漏写剧情点时只用公开目标补足，手改目标后面板、裁判和正文都跟随最新规划', async () => {
  const {director, mock, calls} = writer([]);
  mock.reply = prompt => ({ ...chapterAnswer(prompt), outline: [
    { goal:'在海边找人', turn:'未公开的转折甲' },
    { goal:'出海找船', turn:'未公开的转折乙' },
  ] });
  const start = await director.start({layers:4, seed:12});
  const changedPlan = editAct(start, 3, '改走山路寻找同伴');
  assert.equal(pendingBeats(changedPlan).at(-1).when, '改走山路寻找同伴');
  assert.equal(pendingBeats(start).at(-1).when, '出海找船');
  assert.doesNotMatch(buildPrompt(changedPlan), /改走山路|未公开的转折/);
  mock.reply = () => ({flags:[], recap:'抵达山脚'});
  await director.settleReply(afterOpening(changedPlan), '抵达山脚');
  assert.match(calls.at(-1), /"when":"改走山路寻找同伴"/);
  assert.doesNotMatch(calls.at(-1), /出海找船|actFrom/);
  mock.reply = prompt => {
    const replacement = writeSkeleton(promptSkeleton(prompt, '重绘候选：'), false);
    replacement.outline = [{goal:'追赶信使',turn:'真相'}, {goal:'在新港口登船',turn:'相遇'}];
    return verdict('replan', {replacement, audit:{stage:false,goal:true,bottleneck:true},recap:'已离开港口'});
  };
  const current = afterOpening(changedPlan);
  const redraw = transition(current, await director.decide(current, '改走另一条路。'));
  assert.equal(pendingBeats(redraw).at(-1).when, '在新港口登船');
  const atPass = afterOpening(changedPlan);
  atPass.currentNodeId = Object.values(atPass.nodes).find(n => n.layer === 2).id;
  const prose = buildPrompt(atPass);
  assert.match(prose, /择机演出.*改走山路寻找同伴/);
  assert.doesNotMatch(prose, /出海找船|未公开的转折/);
});

const newPoints = [{...changed, id:'p1', kind:'困难', title:'山口的信使'}, ...revised];

for (const edit of ['', '改正文', '改正文并重绘']) {
  test('极简补判后重拟再' + (edit ? edit + '重判，恢复原文找回原重拟' : '补结算，按新标题核对正文且不再移动'), async t => {
    const input = '我向船家询问。';
    const reply = {mes:'山口的信使送来了信。'};
    const chat = [{mes:'起点'},{is_user:true, mes:input},reply];
    append(chat[0], {kind:'start', id:'s', board:harbor()});
    writeMetadata(reply, {turn:{base:'s',input,op:null,prompt:''}});
    const replan = edit === '改正文并重绘';
    const title = replan ? '港口重号' : edit ? points[0].title : newPoints[0].title;
    let moves = 0;
    const director = {
      decide: async board => {
        if (++moves === 1 || !replan) return advance();
        const judge = writer();
        judge.mock.reply = prompt => {
          const replacement = writeSkeleton(promptSkeleton(prompt, '重绘候选：'), false);
          replacement.beats = [{...points[0], title, id:'p1', when:'船家出示名单时'}];
          return verdict('replan', {replacement,audit:{stage:false,goal:true,bottleneck:true},recap:'港口封锁'});
        };
        return judge.director.decide(board, input);
      },
      rewriteBeats: async () => newPoints,
      settleReply: async (board, body) => {
        assert.equal(board.chapterPlan.beats[0].title, title);
        const fact = edit ? hit : {id:'p1',quote:'山口的信使', result:'信使送来了信'};
        return {flags:[],recap:body,beatReview:{hits:[fact]}};
      },
    };
    const {app,ctx,byText} = mounted(t, chat, director, async () => true);
    ctx.extensionSettings.storyGrid.judgeMode = 'minimal';
    await app.manual('retryTurn', {});
    assert.equal(metadata(reply).turn.op.postDisabled, true);
    await app.manual('outline', {rewriteBeats:true, revision:replay(chat).revision});
    await app.manual('outline', {from:3,goal:'找回失踪者', revision:replay(chat).revision});
    const original = reply.mes, plan = replay(chat).board.chapterPlan;
    assert.deepEqual(plan.beats, newPoints);
    if (edit) {
      reply.mes = text;
      selectReplyBody(reply, original);
      assert.equal(resettlementReply(chat,replay(chat)), reply);
    }
    const result = app.manual('resettle', {});
    if (replan) {
      await new Promise(setImmediate);
      byText('确认改变走向').click();
    }
    await result;
    const snapshot = replay(structuredClone(chat));
    assert.equal(moves, edit ? 2 : 1);
    assert.equal(snapshot.staleSettlement, null);
    if (!replan) assert.equal(snapshot.board.chapterPlan.acts[1].goal, '找回失踪者');
    const p = snapshot.board.chapterPlan.beats[0];
    assert.equal(p.title, title);
    assert.equal(p.result, edit ? hit.result : '信使送来了信');
    if (edit) {
      reply.mes = original;
      selectReplyBody(reply);
      assert.deepEqual(replay(chat).board.chapterPlan, plan);
    }
  });
}

test('同楼局部重拟先排除命中项，保留未被改写和已兑现项的标题', async () => {
  const {director,mock} = writer();
  const b = harbor();
  mock.reply = () => ({...answer, beatReview:{ hits:[hit], reason:'已改道', replace:[
    {...changed, id:'p1'}, changed, {...changed,id:'p3',title:points[0].title},
  ]}});
  const r = await director.settleReply(b, text);
  assert.deepEqual(r.beatReview.replace,[changed]);
  const done = settleBoard(b, r);
  mock.reply = () => ({ ...answer, beatReview:{reason:'再次改道', replace:[
    {...changed,title:points[0].title}, {...changed, title:points[2].title},
  ]}});
  assert.equal((await director.settleReply(done, text)).beatReview, undefined);
  mock.reply = () => ({beats:[{...changed,title:points[0].title},revised[1]]});
  await assert.rejects(director.rewriteBeats(done), /未生成完整/);
});

test('羁绊结束后原格恢复剧情点核对，留格不主动安排新事件', async () => {
  const {director, mock, calls} = writer();
  mock.reply = () => answer;
  for (const status of ['completed', 'failed', 'missed']) {
    const b = harbor();
    Object.assign(b.nodes.dock, {type:'coop', coop:{status}});
    assert.doesNotMatch(buildPrompt(b, {}, {}, 'stay'), /择机演出/);
    assert.match(buildPrompt(b), /择机演出/);
    const result = await director.settleReply(b, text);
    assert.match(calls.at(-1), /beatReview/);
    assert.equal(settleBoard(b,result).chapterPlan.beats[0].result, hit.result);
  }
});

test('重拟时插图变动不作废结果，包括宿主广播编辑事件', async t => {
  const msg = {mes:text};
  append(msg,{id:'s',kind:'start',board:harbor()});
  const director = {rewriteBeats: async () => {
    msg.mes = '[igs-img:4]\n' + text;
    events.edited(0);
    return newPoints;
  }};
  const {app,events} = mounted(t, [msg], director, async () => true);
  await app.manual('outline', {rewriteBeats:true,revision:'s'});
  assert.deepEqual(replay([msg]).board.chapterPlan.beats,newPoints);
});

for (const mode of ['先渲染新聊天','切换聊天事件','末楼正文改写']) {
  test('重拟中' + mode + '会释放旧请求，迟到的结果不落盘', async t => {
    function chapter(id) {
      const msg = {mes:text};
      append(msg,{id,kind:'start',board:harbor()});
      return [msg];
    }
    const a = chapter('s1'), b = chapter('s2');
    let signal, resolve, saves = 0;
    const director = {rewriteBeats: async (_, s) => {
      signal = s;
      return new Promise(done => { resolve = done; });
    }};
    const {app,byText,ctx,events} = mounted(t,a,director,async () => {saves++;});
    byText('重拟剩余剧情点').click();
    await new Promise(r => setTimeout(r,0));
    assert.ok(!signal.aborted);
    if (mode === '末楼正文改写') {
      a[0].mes = text + '新来的船家认出了信使。';
      events.edited(0);
      assert.ok(signal.aborted);
    } else {
      ctx.chat = b;
      ctx.chatId = 'mountain';
      if (mode === '切换聊天事件') events.changed();
    }
    app.map.render();
    assert.ok(signal.aborted);
    assert.equal(byText('重拟剩余剧情点').disabled,false);
    resolve(newPoints);
    await new Promise(r => setTimeout(r,0));
    assert.equal(saves,0);
    assert.equal(replay(a).revision,'s1');
    assert.equal(replay(b).revision,'s2');
  });
}

test('同正文同一位移的两条 Swipe 使用各自重拟的计划，结算缓存只在原分支复用', async () => {
  const user = {is_user:true, mes:'我向船家询问。'};
  const reply = {mes:text,swipes:[text,text],swipe_info:[{},{}]};
  const chat = [{mes:'港口'}, user, reply];
  append(chat[0], {kind:'start',id:'s',board:harbor()});
  const turn = {kind:'turn',base:'s',id:'t',decision:advance()};
  const calls = [];
  const director = {settleReply: async board => {
    const title = board.chapterPlan.beats[0].title;
    calls.push(title);
    return {flags:[],recap:text,beatReview:{hits:[{...hit,result:title}]}};
  }};
  async function review() {
    const {record} = await settleText({chat,user,index:2,base:'t',board:replay(chat).board,
      text,director,cache:metadata(user).postCache,current:()=>true,signal:new AbortController().signal});
    cacheSettlement(user, {base:'t',id:'v',text,...record},chat);
    return record.result.beatReview.hits[0].result;
  }
  for (const i of [0,1]) {
    reply.swipe_id = i;
    append(reply,turn);
    const title = '船单' + i;
    append(reply,{kind:'outline',id:'o'+i,base:'t',beats:[{...points[0],id:'p1',title}]});
    assert.equal(await review(),title);
    assert.equal(await review(),title);
  }
  assert.deepEqual(calls,['船单0','船单1']);
});

test('没有已记录剧情点时结章面板有说明，暂停和结章都不允许重拟', t => {
  const msg = {mes:text};
  append(msg, {kind:'start',id:'s',board:harbor()});
  const {app,ctx,byText} = mounted(t,[msg],{rewriteBeats:async () => newPoints}, async () => true);
  ctx.extensionSettings.storyGrid.enabled = false;
  app.map.render();
  assert.equal(byText('重拟剩余剧情点'), undefined);
  ctx.extensionSettings.storyGrid.enabled = true;
  ctx.extensionSettings.storyGrid.judgeMode = 'minimal';
  app.map.render();
  assert.ok(byText('重拟剩余剧情点'));
  assert.match(document.querySelector('.sg-beat-note').textContent, /极简模式/);
  append(msg,{kind:'finish',base:'s',id:'end'});
  app.map.render();
  assert.ok(byText('本章没有已记录的剧情点。'));
  assert.equal(byText('查看待演内容（含剧透）'), undefined);
  assert.equal(byText('重拟剩余剧情点'), undefined);
});
