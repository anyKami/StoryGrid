import assert from 'node:assert/strict';
import test from 'node:test';
import { mount } from '../index.js';
import { outgoing, prepareBoard, routes } from '../src/board.js';
import { editAct } from '../src/chapter-plan.js';
import { createDirector } from '../src/director.js';
import { notice } from '../src/dom.js';
import { buildPrompt } from '../src/prompt.js';
import { append, metadata, replay, resettlementReply, selectReplyBody, tailAllowsSettlement, unsettledTurn, writeMetadata } from '../src/state.js';
import { settleBoard, transition } from '../src/transitions.js';
import { DEFAULTS, LENGTHS, normalizeLength } from '../src/types.js';
import { createMap } from '../src/ui-map.js';
import { renderSettings } from '../src/ui-settings.js';
import { installDOM } from './dom-fixture.js';
import { advance, detail, fixture, verdict, wild } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';

const intent = { chapterGoal: '让失散的船员重聚', endingPreference: '希望和解但可以留有遗憾' };
const outline = [
  { goal: '查明谁没上船', turn: '幕后甲：有人蓄意改过名单' },
  { goal: '寻找失散的船员', turn: '幕后乙：失踪者有自己的打算' },
];
const directions = ['adventure', 'daily', 'mystery'].map((genre, i) =>
  ({ genre, title: '港湾' + i, summary: '一张缺页的名单。' }));
function writer(prefs) {
  const s = { ...DEFAULTS, ...prefs };
  const model = { calls: [], answer: prompt => ({ ...chapterAnswer(prompt), outline }) };
  const director = createDirector(() => ({ chat: [] }), () => s, (_ctx, _s, prompt) => {
    model.calls.push(prompt);
    return model.answer(prompt);
  });
  return { director, model, s };
}
function planned() {
  const board = fixture();
  board.chapterPlan = { ...intent, acts: outline.map((row, i) => ({ from: 1 + 2*i, to: 2 + 2*i, ...row })) };
  return prepareBoard(board);
}
function change(input, value) {
  input.value = value;
  input.dispatchEvent(new Event('change'));
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('目标字数只有四档，旧代码不换档，自定义说明按字数就近迁移，未知设置默认完整场景', t => {
  const { body, find } = installDOM(t);
  const settings = { ...DEFAULTS, length: 'custom', notes: '约 3500 字，侧重对话' };
  renderSettings(body, settings, { save() {} });
  const picker = find(e => e.textContent === '目标字数').parentNode.children[1];
  assert.deepEqual(picker.children.map(o => o.textContent),
    ['800 字左右 · 细腻互动', '1500 字左右 · 完整场景', '2500 字左右 · 完整事件', '4000 字以上 · 阶段性大事件']);
  assert.equal(picker.value, 'saga');
  assert.equal(DEFAULTS.length, 'full');
  for (const key of Object.keys(LENGTHS)) assert.equal(normalizeLength(key, '4000 字'), key);
  for (const [note, key] of [['900字', 'brief'], ['目标 1800 字', 'full'], ['2700+字', 'epic'], ['有限视角', 'full']])
    assert.equal(normalizeLength('custom', note), key);
  assert.equal(normalizeLength('错误配置'), 'full');
  change(picker, 'brief');
  assert.equal(settings.length, 'brief');
  assert.equal(settings.notes, '约 3500 字，侧重对话');
});

test('四档从推荐、开局、临近填活到正文与结算一致，每步仅使用原有请求，正文长短不触发额外移动', async () => {
  for (const [length, expected] of [
    ['brief', /800 字左右.*一次互动、探索、试探或小型转折/],
    ['full', /1500 字左右.*起因、发展和结果.*局势变化/],
    ['epic', /2500 字左右.*重要事件.*多个连续场景.*自然转场/],
    ['saga', /4000 字以上.*阶段性高潮.*数日甚至更久/],
  ]) {
    const { director, model, s } = writer({ length });
    const start = model.answer;
    model.answer = () => ({ recommendations: directions });
    const [direction] = await director.recommend({ layers: 4, ...intent });
    model.answer = start;
    const b = await director.start({ layers: 4, seed: 23, direction, ...intent });
    const chosen = routes(b)[0], exits = outgoing(b, chosen.to);
    model.answer = () => verdict('align', { target: chosen.to, recap: '出了港口',
      details: [chosen.to, ...new Set(exits.map(e => e.to))].map(detail),
      choices: exits.map(e => ({ id: e.id, actionTitle: '去问同伴', actionPrompt: '我去找同伴。' })) });
    const next = transition(b, await director.decide(b, chosen.actionPrompt, chosen));
    const prose = buildPrompt(next, s);
    assert.match(prose, expected);
    assert.match(prose, /查明谁没上船/);
    assert.doesNotMatch(prose, /幕后甲|幕后乙|寻找失散的船员|希望和解/);
    assert.match(prose, /严禁替主角决定/);
    model.answer = () => ({ recap: '谈了谈近况', flags: [] });
    const after = settleBoard(next, await director.settleReply(next, '谈了谈近况。'.repeat(1000)));
    assert.equal(after.currentNodeId, chosen.to);
    assert.deepEqual(after.chapterPlan, b.chapterPlan);
    assert.equal(model.calls.length, 4);
    for (const prompt of model.calls) {
      assert.match(prompt, expected);
      assert.ok(prompt.includes(intent.chapterGoal) && prompt.includes(intent.endingPreference));
    }
    assert.match(model.calls[0], /预计总层数.*4/);
    assert.match(model.calls[1], /不同的|明显区别/);
    assert.match(model.calls[1], /分幕范围.*"from":1,"to":2.*"from":3,"to":4/);
    assert.match(model.calls[2], /幕后乙/);
    assert.match(model.calls[3], /planUpdates/);
  }
});

test('分幕覆盖 4–20 层，短篇合并，模型缺漏时仍有可用大纲且保留迷雾', async () => {
  const { director, model } = writer();
  model.answer = prompt => ({ ...chapterAnswer(prompt), outline: [{ from: 2, to: 500, turn: '不能串幕' }] });
  for (let layers = 4; layers <= 20; layers++) {
    const board = await director.start({ theme: '回故乡', layers, seed: 18 });
    const acts = board.chapterPlan.acts;
    assert.ok(acts.length >= 2 && acts.length <= 5);
    if (layers === 4) assert.equal(acts.length, 2);
    assert.equal(acts[0].from, 1);
    assert.equal(acts.at(-1).to, layers);
    acts.forEach((a, i) => {
      if (i) assert.equal(a.from, acts[i-1].to + 1);
      assert.ok(a.goal && a.turn && a.turn !== '不能串幕' && a.from <= a.to);
    });
    assert.ok(Object.values(board.nodes).filter(n => n.layer > 1).every(n => !n.hydrated && !n.script));
    assert.match(model.calls.at(-1), /主题偏好：回故乡/);
  }
  assert.equal(model.calls.length, 17);
  const broken = planned();
  broken.chapterPlan.acts[1].from = 1;
  assert.throws(() => prepareBoard(broken), /大纲/);
  const legacy = prepareBoard(fixture());
  assert.equal(legacy.chapterPlan, undefined);
  assert.deepEqual(replay([{ mes:'旧楼', extra:{storyGridMap:{ops:[{kind:'start',id:'old',board:legacy}]}} }]).board, legacy);
});

test('绕过预设手段时同楼改写直连行动、节点、后幕与候选终点，禁止修改地图、已走过和错失的内容', async () => {
  const { director, model } = writer({ length: 'saga' });
  const b = planned();
  const before = structuredClone(b);
  const chosen = routes(b)[0];
  model.answer = () => ({ flags: [], recap: '名单已经拿到，人都在东岸。',
    details: [{ ...detail('watch'), title: '东岸点名' }],
    choices: [{ id: chosen.id, actionTitle: '请船员作证', actionPrompt: '我请船员说明情况。', opportunityCost: null }],
    planUpdates: {
      acts: [{ from: 1, goal: '改写过去' }, { from: 3, to: 12, goal: '找出名单差异', turn: '有两人用同一个名字' }],
      endings: [{ id: 'beacon', title: '东岸作证', situation: '船员可以出面作证。', layer: 50 },
        { id: 'cove', conditionFlag: '免费开锁', unlockHint: '随意开启', hiddenEnding: false },
        { id: 'dock', title: '覆盖当前格' }, { id: 'ghost', title: '伪造终点' }],
    } });
  const result = await director.settleReply(b, '绕开钟楼，拿到了名单。', undefined, undefined, { playerInput: '我直接去东岸找船员。' });
  const next = settleBoard(b, result);
  assert.match(model.calls[0], /绕开原办法已达成目标.*不重复/);
  assert.match(model.calls[0], /本轮玩家实际输入：我直接去东岸/);
  assert.doesNotMatch(model.calls[0], /沉船密约|蒙面渡客/);
  assert.equal(next.nodes.dock.title, b.nodes.dock.title);
  assert.equal(next.nodes.watch.title, '东岸点名');
  assert.match(buildPrompt(next, {length:'saga'}, {}, 'stay'), /名单已经拿到.*已完成的事从后果续写/s);
  assert.equal(routes(next)[0].actionTitle, '请船员作证');
  assert.equal(routes(next)[0].opportunityCost, undefined);
  assert.deepEqual(next.chapterPlan.acts[0], b.chapterPlan.acts[0]);
  assert.deepEqual(next.chapterPlan.acts[1], { from:3, to:4, goal:'找出名单差异', turn:'有两人用同一个名字' });
  assert.equal(next.nodes.beacon.title, '东岸作证');
  assert.equal(next.nodes.beacon.layer, 3);
  assert.equal(next.nodes.beacon.hydrated, false);
  assert.deepEqual(next.nodes.cove, b.nodes.cove);
  assert.deepEqual(next.endingNodeIds, b.endingNodeIds);
  assert.equal(next.nodes.ghost, undefined);
  assert.deepEqual(b, before);
  const moved = transition(next, { ...advance(), planUpdates: { endings: [
    { id: 'west', title: '已错失' }, { id: 'beacon', title: '最后的见证' },
  ] } });
  assert.equal(moved.nodes.west.status, 'missed');
  assert.equal(moved.nodes.west.title, '西岸');
  assert.equal(moved.nodes.beacon.title, '最后的见证');
  assert.match(buildPrompt(moved), /最后的见证/);
  assert.deepEqual(transition(next, JSON.parse(JSON.stringify({ ...advance(), planUpdates: result.planUpdates }))).nodes.beacon, next.nodes.beacon);
});

test('重绘按新层数替换后续计划，旧幕与玩家意向保留，回放与撤销只用已保存的裁决', async () => {
  const b = transition(planned(), advance());
  const { director, model } = writer({ length: 'epic' });
  model.answer = prompt => {
    const candidate = promptSkeleton(prompt, '重绘候选：');
    const replacement = writeSkeleton(candidate, false);
    replacement.outline = [{goal:'寻找新的落脚处',turn:'有人愿意接纳船员'}, {goal:'确定去留',turn:'各自作出决定'}];
    return verdict('replan', { replacement, audit:{stage:false, goal:true, bottleneck:true}, recap:'港区已关闭' });
  };
  const decision = await director.decide(b, '带着船员离开港区。');
  assert.equal(model.calls.length, 1);
  assert.match(model.calls[0], /2500 字左右.*完整事件/);
  assert.match(model.calls[0], /重绘只替换.*保留玩家已取得的成果/);
  const after = transition(b, decision);
  assert.deepEqual(after.chapterPlan.acts[0], b.chapterPlan.acts[0]);
  assert.equal(after.chapterPlan.acts[1].from, 3);
  assert.equal(after.chapterPlan.acts[1].goal, '寻找新的落脚处');
  assert.equal(after.chapterPlan.acts.at(-1).to, after.nodes[after.endingNodeIds[0]].layer + 1);
  assert.equal(after.chapterPlan.chapterGoal, intent.chapterGoal);
  const reply = { mes:'港区封锁了。' };
  append(reply, {kind:'start', id:'s', board:planned()});
  append(reply, {kind:'turn', base:'s', id:'t', decision:advance()});
  append(reply, {kind:'turn', base:'t', id:'r', decision});
  assert.deepEqual(replay(JSON.parse(JSON.stringify([reply]))).board, after);
  append(reply, {kind:'undo', id:'u', base:'r'});
  assert.deepEqual(replay([reply]).board, b);
  assert.equal(model.calls.length, 1);
});

test('长篇主动留格不强制转场，奇招和跳格只修订落点之后的阶段', () => {
  const b = planned();
  const settings = { ...DEFAULTS, length: 'saga' };
  const stay = transition(b, verdict('stay'));
  const prompt = buildPrompt(stay, settings, {}, 'stay');
  assert.match(prompt, /4000 字以上.*不强求完成整件事/);
  assert.match(prompt, /本楼留在当前局势/);
  assert.doesNotMatch(prompt, /数日甚至更久|阶段性大事件|精准停在下一层/);
  assert.deepEqual(stay, b);
  const planUpdates = { acts: [{from:3, goal:'追踪渔船'}] };
  const trick = transition(b, { ...wild(), planUpdates });
  assert.equal(trick.chapterPlan.acts[1].goal, '追踪渔船');
  const skipped = transition(b, verdict('skip', {target:'gate', recap:'从海上直接进了闸口',
    details:[detail('gate'), detail('beacon')], planUpdates }));
  assert.equal(skipped.nodes.gate.status, 'current');
  assert.deepEqual(skipped.chapterPlan, b.chapterPlan);
  assert.match(buildPrompt(skipped, settings), /寻找失散的船员/);
});

test('大纲编辑只改后幕，Swipe 与重新结算按各自版本回放，改写旧文本不串进新分支', () => {
  const b = planned();
  assert.throws(() => editAct(b, 1, '过去'), /尚未开始/);
  assert.throws(() => editAct(b, 3, '  '), /不能为空/);
  const start = { mes:'开篇' };
  append(start, {id:'s', kind:'start', board:b});
  const reply = {mes:'甲', swipe_id:0, swipes:['甲','乙'], swipe_info:[{},{}]};
  for (const i of [0,1]) {
    reply.swipe_id = i;
    append(reply, {id:'t', kind:'turn', base:'s', decision:advance()});
    append(reply, {id:'p'+i, kind:'settle', base:'t', text:reply.swipes[i], result:{
      flags:[], recap:reply.swipes[i], planUpdates:{acts:[{from:3, goal:'目标'+i}]},
    }});
    if (!i) append(reply, {id:'edit', kind:'outline', base:'p0', from:3, goal:'改为找人'});
  }
  const chat = [start, reply];
  for (const i of [1,0,1,0]) {
    reply.swipe_id = i;
    reply.mes = reply.swipes[i];
    const act = replay(chat).board.chapterPlan.acts[1];
    assert.equal(act.goal, i ? '目标1' : '改为找人');
  }
  reply.mes = '甲已改写';
  assert.equal(resettlementReply(chat, replay(chat)), reply);
  append(reply, {id:'p2', kind:'settle', base:'t', text:reply.mes, result:{flags:[], recap:'重新出发'}});
  assert.deepEqual(replay(chat).board.chapterPlan, b.chapterPlan);
  reply.mes = '甲';
  assert.equal(replay(chat).board.chapterPlan.acts[1].goal, '改为找人');
});

test('两种开局共用可选目标和偏好，换字数档重新推荐，填写偏好不额外耗请求', async t => {
  const {find} = installDOM(t);
  const settings = {...DEFAULTS};
  const requests = [], starts = [];
  const map = createMap({settings:()=>settings, state:()=>({board:planned()}), actions:{
    undo() {},
    recommend:async options => { requests.push(options); return directions; },
    start:async options => { starts.push(options); },
  }});
  const byText = text => find(e => e.textContent === text);
  const field = label => byText(label).parentNode.children[1];
  const fill = () => {
    change(field('章节目标（可留空）'), '  ' + intent.chapterGoal);
    change(field('结局偏好（可留空）'), intent.endingPreference);
  };
  map.start();
  await tick();
  fill();
  change(field('副本层数'), '6');
  assert.equal(requests.length, 1);
  byText('按当前偏好推荐').click();
  await tick();
  assert.equal(requests.length, 2);
  assert.equal(requests.at(-1).layers, 6);
  byText('生成棋盘').click();
  await tick();
  assert.ok(starts[0].direction);
  byText('手动开启新副本').click();
  fill();
  byText('生成棋盘').click();
  await tick();
  assert.equal(starts[1].direction, undefined);
  for (const options of [requests[1], ...starts]) {
    assert.equal(options.chapterGoal, intent.chapterGoal);
    assert.equal(options.endingPreference, intent.endingPreference);
  }
  assert.equal(requests.length, 2);
  settings.length = 'saga';
  map.start();
  await tick();
  assert.equal(requests.length, 3);
});

test('真实挂载的大纲面板默认折叠且不输出幕后内容，保存仅写本楼编辑，保存失败精准回滚', async t => {
  const { body, find } = installDOM(t);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    clearTimeout(notice.timer);
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const chat = [{mes:'港湾'}];
  append(chat[0], {id:'s', kind:'start', board:planned()});
  let saves = 0;
  const ctx = {chatId:'harbor', chat, extensionSettings:{storyGrid:{length:'custom',notes:'约4000字'}},
    saveChat:async()=>++saves === 1, setExtensionPrompt() {}};
  const app = mount({context:()=>ctx, director:{}});
  assert.equal(ctx.extensionSettings.storyGrid.length, 'saga');
  const byText = text => find(e => e.textContent === text);
  app.map.open();
  const panel = byText('章节大纲 · 阶段目标').parentNode;
  assert.ok(!panel.open);
  assert.equal([...body.descendants()].filter(e => e.textContent === '调整目标').length, 1);
  assert.doesNotMatch([...panel.descendants()].map(e => e.textContent).join(''), /幕后|希望和解|沉船密约/);
  byText('调整目标').click();
  change(byText('第 3–4 层 目标').parentNode.children[1], '   先去找失踪的船长   ');
  byText('保存目标').click();
  await tick();
  assert.equal(saves, 1);
  assert.equal(replay(chat).board.chapterPlan.acts[1].goal, '先去找失踪的船长');
  const { board, revision } = replay(chat);
  const after = settleBoard(board, {flags:[], recap:'仍在码头', planUpdates:{acts:[{from:3,goal:'模型强行替换'}]}});
  assert.deepEqual(after.chapterPlan, board.chapterPlan);
  await assert.rejects(app.manual('outline', {from:3,goal:'过期',revision:'s'}), /进度已改变/);
  await assert.rejects(app.manual('outline', {from:3,goal:'保存失败',revision}), /保存失败/);
  assert.deepEqual(metadata(chat[0]).ops.map(o => o.kind), ['start','outline']);
  assert.deepEqual(replay(chat).board, board);
});

// Exercise the installed callbacks and journal, with all storage and model calls in memory.
function editSession(t, retry = false) {
  const { find } = installDOM(t);
  document.addEventListener = () => {};
  let frame;
  globalThis.requestAnimationFrame = fn => { frame = fn; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = undefined; };
  t.after(() => {
    clearTimeout(notice.timer);
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const events = {}, input = '去钟楼', reply = { mes: '到了钟楼。', swipe_id: 0 };
  const chat = [{ mes: '开场' }, { is_user: true, mes: input }, reply];
  append(chat[0], { kind: 'start', id: 'start', board: planned() });
  const op = retry ? null : { id: 'turn', kind: 'turn', base: 'start', decision: advance(), postDisabled: true };
  if (op) append(reply, op);
  writeMetadata(reply, { turn: { base: 'start', input, op, prompt: '' } });
  const count = { saves: 0, settlements: 0, moves: 0 };
  const ctx = {
    chatId: 'port', chat, extensionSettings: { storyGrid: { postTurn: false } },
    saveChat: async () => { count.saves++; }, setExtensionPrompt() {},
    eventTypes: { MESSAGE_RECEIVED: 'received', MESSAGE_UPDATED: 'updated', CHARACTER_MESSAGE_RENDERED: 'rendered' },
    eventSource: { on: (event, handler) => { events[event] = handler; } },
  };
  const director = {
    decide: async () => { count.moves++; return advance(); },
    settleReply: async (_board, text) => {
      count.settlements++;
      return { flags: [], recap: text, planUpdates: { acts: [{ from: 3, goal: '模型擅自替换' }] } };
    },
  };
  const app = mount({ context: () => ctx, director });
  const edit = goal => app.manual('outline', { from: 3, goal, revision: replay(chat).revision });
  return { app, ctx, chat, reply, events, count, edit, director, paint: () => frame?.(),
    byText: label => find(e => e.textContent === label) };
}

for (const retry of [false, true]) {
  test((retry ? '补判' : '普通') + '回合先调整两次大纲再开启续写，只结算一次，编辑不遮挡原裁决', async t => {
    const h = editSession(t, retry);
    if (retry) await h.app.manual('retryTurn', {});
    const base = metadata(h.reply).turn.op.id;
    await h.edit('找船长');
    await h.edit('去东岸');
    assert.equal(unsettledTurn(h.chat, replay(h.chat)).id, base);
    h.ctx.extensionSettings.storyGrid.postTurn = true;
    await globalThis.storyGridInterceptor(null, 0, null, 'continue');
    h.reply.mes += '守卫让开了路。';
    await h.events.received(2, 'continue');
    await tick();
    const state = replay(h.chat), last = metadata(h.reply).ops.at(-1);
    assert.equal(h.count.settlements, 1);
    assert.equal(last.kind, 'settle');
    assert.equal(last.base, base);
    assert.equal(state.revision, last.id);
    assert.equal(state.staleSettlement, null);
    assert.equal(state.board.currentNodeId, 'watch');
    assert.equal(state.board.nodes.watch.recap, h.reply.mes);
    assert.equal(state.board.chapterPlan.acts[1].goal, '去东岸');
    assert.deepEqual(replay(structuredClone(h.chat)).board, state.board);
    append(h.reply, { kind: 'undo', base: last.id, id: 'undo' });
    assert.equal(tailAllowsSettlement(h.reply, base), false);
    assert.equal(replay(h.chat).board.currentNodeId, 'dock');
  });
}

test('关闭自动结算，直接挂在本轮的目标修改不妨碍手动补结算和缓存', async t => {
  const h = editSession(t);
  await h.edit('去东岸');
  await h.app.manual('resettle', {});
  assert.equal(metadata(h.reply).ops.at(-1).base, 'turn');
  assert.equal(metadata(h.chat[1]).postCache.base, 'turn');
  const state = replay(h.chat);
  assert.equal(state.board.nodes.watch.recap, h.reply.mes);
  assert.equal(state.board.chapterPlan.acts[1].goal, '去东岸');
  assert.equal(unsettledTurn(h.chat, state), null);
  assert.equal(h.count.moves, 0);
});

test('补判未结算时先调整目标再编辑正文，末楼可恢复，恢复原文仍能回放原目标', async t => {
  const h = editSession(t, true);
  await h.app.manual('retryTurn', {});
  await h.edit('寻找船员');
  const old = h.reply.mes;
  h.reply.mes = '已和守卫达成协议。';
  selectReplyBody(h.reply, old);
  const stale = replay(h.chat);
  assert.equal(stale.staleSettlement.base, metadata(h.reply).turn.op.id);
  assert.equal(resettlementReply(h.chat, stale), h.reply);
  assert.equal(resettlementReply([...h.chat, { mes: '后续' }], stale), null);
  h.app.map.open();
  h.byText('按当前正文重新结算').click();
  await tick();
  const state = replay(h.chat);
  assert.equal(h.count.settlements, 1);
  assert.equal(state.staleSettlement, null);
  assert.equal(state.board.nodes.watch.recap, h.reply.mes);
  assert.equal(state.board.chapterPlan.acts[1].goal, '寻找船员');
  h.reply.mes = old;
  selectReplyBody(h.reply);
  assert.equal(replay(h.chat).board.chapterPlan.acts[1].goal, '寻找船员');
  assert.equal(replay(h.chat).revision, metadata(h.reply).ops[1].id);
});

test('补判后改正文跳到原计划中的下一幕，旧编辑不覆盖已到达的阶段，恢复原文时仍可见', async t => {
  const h = editSession(t, true);
  await h.app.manual('retryTurn', {});
  await h.edit('守候船员');
  const original = h.reply.mes;
  h.reply.mes = '已经到达闸口。';
  selectReplyBody(h.reply, original);
  h.director.decide = async () => verdict('skip', {
    target: 'gate', recap: '从水路抄近道到达闸口', details: [detail('gate'), detail('beacon')],
  });
  await h.app.manual('resettle', {});
  const state = replay(h.chat);
  assert.equal(state.staleSettlement, null);
  assert.equal(state.board.currentNodeId, 'gate');
  assert.equal(state.board.chapterPlan.acts[1].goal, outline[1].goal);
  h.reply.mes = original;
  selectReplyBody(h.reply);
  assert.equal(replay(h.chat).board.chapterPlan.acts[1].goal, '守候船员');
});

test('两类后台消息刷新不丢失正在编辑的目标，未改动不存档，保存后保持展开并显示已调整', async t => {
  const h = editSession(t);
  const panel = () => h.byText('章节大纲 · 阶段目标').parentNode;
  h.app.map.open();
  panel().open = true;
  const initial = replay(h.chat).board;
  const goal = initial.chapterPlan.acts[1].goal;
  assert.equal(editAct(initial, 3, goal), initial);
  h.byText('调整目标').click();
  document.activeElement.value = '  ' + goal + '  ';
  h.byText('保存目标').click();
  assert.equal(h.byText('保存目标'), undefined);
  await h.edit(goal);
  assert.equal(h.count.saves, 0);
  assert.equal(metadata(h.reply).ops.length, 1);
  assert.deepEqual(replay(h.chat).board.chapterPlan, initial.chapterPlan);
  h.byText('调整目标').click();
  const input = document.activeElement;
  assert.equal(h.byText('保存目标').parentNode.className, 'sg-model-actions');
  input.value = '未保存的目标';
  for (const event of ['updated', 'rendered']) {
    h.events[event](2);
    h.paint();
    assert.ok(panel().open && input.isConnected);
    assert.equal(document.activeElement, input);
    assert.equal(input.value, '未保存的目标');
  }
  h.byText('保存目标').click();
  await tick();
  assert.equal(h.count.saves, 1);
  assert.ok(panel().open);
  assert.ok([...panel().descendants()].some(e => e.textContent?.includes('未保存的目标（已调整）')));
  h.byText('调整目标').click();
  const stale = document.activeElement;
  h.ctx.chatId = 'other';
  h.app.render();
  assert.ok(!stale.isConnected && !panel().open);
});

test('锁定隐藏终点的文本不能被发前或楼后改写，同轮领钥匙也不行，下轮解锁后可修订', async () => {
  const { director, model } = writer();
  const b = planned();
  const key = { id: 'key', kind: 'hidden_key', text: '钥匙' };
  const planUpdates = { endings: [{ id: 'cove', title: '新的海湾', situation: '新局面' }] };
  for (const flags of [[], [key]]) {
    model.answer = () => verdict('align', {
      target: 'ferry', recap: '登舟', entryModifier: '去渡口', details: ['ferry', 'gate', 'inn'].map(detail),
      choices: ['ferry_gate', 'ferry_inn'].map(id => ({ id, actionTitle: '靠岸', actionPrompt: '我准备靠岸。' })),
      flags, planUpdates,
    });
    const after = transition(b, await director.decide(b, '我登上渡船。'));
    assert.equal(after.nodes.cove.status, 'fog');
    assert.equal(after.nodes.cove.title, b.nodes.cove.title);
    assert.equal(after.nodes.cove.situation, b.nodes.cove.situation);
    model.answer = () => ({ flags, recap: '在港口等候', planUpdates });
    const next = settleBoard(b, await director.settleReply(b, '等人'));
    assert.deepEqual(next.nodes.cove, b.nodes.cove);
    if (flags.length) {
      const revised = settleBoard(next, await director.settleReply(next, '海湾情况有变'));
      assert.equal(revised.nodes.cove.title, '新的海湾');
      assert.equal(revised.nodes.cove.situation, '新局面');
      assert.equal(revised.nodes.cove.unlockHint, b.nodes.cove.unlockHint);
    }
  }
});

test('旧棋盘或末幕没有可修改项时，裁决和结算提示均省去 planUpdates', async () => {
  const { director, model } = writer();
  for (const start of [prepareBoard(fixture()), planned()]) {
    const b = transition(transition(start, advance()), verdict('align', {
      target: 'gate', recap: '到达闸门', details: [detail('gate'), detail('beacon')],
    }));
    model.answer = () => verdict('stay');
    await director.decide(b, '等一等');
    assert.doesNotMatch(model.calls.at(-1), /planUpdates/);
    model.answer = () => ({ flags: [], recap: '等待中' });
    await director.settleReply(b, '等一等');
    assert.doesNotMatch(model.calls.at(-1), /planUpdates|可调整的远处终点/);
  }
});
