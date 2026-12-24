import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector } from '../src/director.js';
import { DEFAULTS, GENRES } from '../src/types.js';
import { prepareBoard } from '../src/board.js';
import { transition, settleBoard, finishChapter } from '../src/transitions.js';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay } from '../src/state.js';
import { buildPrompt } from '../src/prompt.js';
import { fixture, advance, endingOutcome, replan, verdict, detail } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';
import { makeBook, tier, earned, findEarned, visibleItems, reviewInstructions, sourceId, hasAchievementPayload } from '../src/achievements.js';

function goals(prefix = '灯', count = 3) {
  return ['修复', '追踪', '救援', '识别'].slice(0, count).map(name => ({ name: prefix + name, goal: name + prefix + '的实际成果' }));
}
function opening() {
  const b = fixture();
  b.achievements = makeBook(b, { beacon: { achievements: goals() }, cove: { achievements: goals('秘密港湾') } });
  return prepareBoard(b);
}
const update = (i, level = 2, reason = '完成第' + i + '步') => ({ id: opening().achievements.items[i].id, level, reason });
const progress = (b, updates, extra = {}) => settleBoard(b, {
  recap: '雨停了', flags: [], achievements: { updates, ...extra },
}, 6);
const bonus = (name, points = 10) => ({ name, points, reason: name + '借船脱险' });
const final = (b, core = 'holding', updates = [], extra = {}) => transition(b, verdict('skip', {
  target: 'beacon', recap: '登上海灯', details: [detail('beacon')], outcome: endingOutcome(),
  achievements: { core, coreReason: '主灯' + core, updates, ...extra },
}), { floor: 13 });

test('三态正分、层数与楼层、同一事实去重、通用奖励封顶，普通更新不碰未解锁目标', () => {
  const b = opening();
  assert.deepEqual(visibleItems(b).map(i => i.max), [40, 30, 30]);
  const a = progress(b, [update(0, 1), update(3), update(1, 2, ' '), update(2, -1), null], { bonus: bonus('借刀') });
  assert.deepEqual(a.achievements.items.map(i => i.level), [1,0,0,0,0,0]);
  assert.equal(a.achievements.log[0].floor, 6);
  assert.equal(a.achievements.log[0].layer, 1);
  assert.equal(b.achievements.log.length, 0);
  const c = progress(a, [update(0), update(0, 1)], { bonus: { ...bonus('改名'), reason: '借刀借船脱险' } });
  const d = progress(progress(c, [update(0, 0)], { bonus: bonus('巧辩') }), [], { bonus: bonus('第三次') });
  assert.deepEqual(d.achievements.log.filter(r => r.id.startsWith('bonus.')).map(r => r.delta), [10,5]);
  assert.equal(earned(d).length, 3);
  assert.equal(final(d).outcome.score.total, 55);
  assert.equal(final(d, 'holding', [update(1), update(2)]).outcome.score.total, 100);
  assert.equal(final(d, 'holding', [update(1), update(2)]).achievements.log.at(-1).floor, 13);
});
test('三档边界、核心现状和成就历史相互独立，极简报告及补核', () => {
  assert.deepEqual([39,40,79,80].map(n => tier(n, true, 'holding')), ['turbulent','bittersweet','bittersweet','complete']);
  assert.equal(tier(80, false, 'holding'), 'bittersweet');
  const b = progress(opening(), [update(0), update(1), update(2, 1)]);
  for (const [status, tone] of [['failed','turbulent'], ['compromised','bittersweet'], ['holding','complete']]) {
    const end = final(b, status);
    assert.equal(end.outcome.score.total, 85);
    assert.equal(end.outcome.tone, tone);
    assert.match(buildPrompt(end, DEFAULTS), new RegExp('主灯' + status));
    assert.equal(end.outcome.score.reason, '主灯' + status);
  }
  const pending = final(b, '');
  assert.ok(pending.outcome.score.pending);
  const done = progress(pending, [], { core:'holding', coreReason:'灯塔完好', title:'破晓', summary:'潮汐如约而至。' });
  assert.equal(done.outcome.tone, 'complete');
  assert.equal(done.outcome.title, '破晓');
  assert.equal(done.outcome.summary, '潮汐如约而至。');
  assert.ok(!finishChapter(b).outcome);
  assert.equal(final(prepareBoard(fixture())).outcome.score, undefined);
});
test('补录早先事实不算逆转，终点最后行动跨档才算', () => {
  const b = progress(opening(), [update(0), update(1)]);
  assert.ok(!final(b, 'holding', [update(2)]).outcome.score.comeback);
  assert.ok(final(b, 'holding', [{ ...update(2), finalAction:true }]).outcome.score.comeback);
});
test('重绘保留已赚经历及奖励，旧表不计入新表，未配评分表、错失及隐藏终点兼容', () => {
  const b = progress(opening(), [update(0)], { bonus:bonus('巧舌') });
  const r = replan();
  r.replacement.achievements = makeBook({ ...r.replacement, nodes:Object.fromEntries(r.replacement.nodes.map(n=>[n.id,n])) },
    { isle:{ achievements:goals('岛') } });
  const c = transition(b, r);
  assert.equal(earned(c).length, 2);
  assert.equal(visibleItems(c).length, 3);
  assert.ok(visibleItems(c).every(i => i.level === 0));
  assert.equal(progress(c, [update(1)]).achievements.log.length, c.achievements.log.length);
  assert.equal(visibleItems(transition(opening(), verdict('align', {target:'path',recap:'离开',details:[detail('ridge')]}))).length,0);
  const hidden = settleBoard(opening(),{ flags:[{kind:'hidden_key',id:'key',text:'铭牌'}], recap:'找到暗号' });
  assert.equal(visibleItems(hidden).length,6);
  assert.equal(earned(progress(hidden,[update(3)])).length,1);
  const west = transition(b,verdict('skip',{target:'west', recap:'靠岸',details:[detail('west')],outcome:endingOutcome()}));
  assert.ok(west.outcome.unscored);
  assert.ok(!west.outcome.score);
});
test('回放由本分支操作决定楼层和进度，撤销再恢复不重复记分', () => {
  const chat = [{mes:'开场'}, {is_user:true,mes:'去钟楼'}, {mes:'到达钟楼'}];
  append(chat[0], {kind:'start',id:'s',base:null,board:opening()});
  append(chat[2], {kind:'turn',id:'t',base:'s',decision:advance()});
  append(chat[2], {kind:'settle',id:'v',base:'t',text:chat[2].mes,result:{flags:[],recap:'已修复',achievements:{updates:[update(0)]}}});
  const book = replay(chat).board.achievements;
  assert.equal(book.log[0].floor, 3);
  append(chat[2],{kind:'undo',id:'u',base:'v'});
  assert.equal(earned(replay(chat).board).length,0);
  append(chat[2],{kind:'redo',id:'r',base:'u'});
  assert.deepEqual(replay(chat).board.achievements, book);
});

function mock(answer) {
  return createDirector(() => ({ chat: [] }), () => DEFAULTS, async (_c, _s, prompt) => answer(prompt));
}
test('全部题材的 2–4 个终点按篇幅建立评分表，忽略 AI 报出的编号与权重，不增加请求', async () => {
  let count = 0, layers;
  const director = mock(prompt => {
    count++;
    assert.match(prompt, /achievements/);
    const writing = chapterAnswer(prompt);
    for (const id of promptSkeleton(prompt).endingNodeIds) writing.nodes[id].achievements =
      goals(id, layers < 8 ? 3 : 4).map(row => ({ ...row, max: -80, level: 2, id: 'bad' }));
    return writing;
  });
  for (const [i, genre] of Object.keys(GENRES).entries()) {
    layers = [4,7,8,20][i % 4];
    const endings = 2 + i % 3;
    const b = await director.start({ genre, layers, endings, adultMode:'focus', seed:i });
    assert.equal(b.achievements.items.length, endings * (layers < 8 ? 3 : 4));
    assert.deepEqual(visibleItems(b).slice(0, layers < 8 ? 3 : 4).map(r=>r.max),layers < 8 ? [40,30,30] : [40,20,20,20]);
    assert.equal(earned(b).length,0);
    assert.equal(count,i+1);
  }
});
test('仅有评分项缺失时不单独补写，终点文案缺失时复用补写', async () => {
  let calls = 0;
  const b = await mock(prompt => {
    calls++;
    if (calls === 1) {
      const writing = chapterAnswer(prompt);
      const [id] = promptSkeleton(prompt).endingNodeIds;
      delete writing.nodes[id];
      return writing;
    }
    assert.match(prompt,/achievements/);
    const [missing] = JSON.parse(prompt.split('\n').find(s=>s.startsWith('待补终点：')).slice(5));
    return {nodes:{[missing.id]:{title:'海灯',situation:'潮退',achievements:goals()}}};
  }).start({layers:4,endings:2});
  assert.equal(calls,2);
  assert.equal(b.achievements.items.length,3);
});
test('解锁前不透露隐藏成就，楼后与发前复用原请求，极简终局直接出分', async () => {
  let calls = 0;
  const d = mock(prompt => {
    calls++;
    assert.match(prompt,/灯修复/);
    assert.doesNotMatch(prompt,/秘密港湾/);
    if (calls===1) return {recap:'灯复明',flags:[],achievements:{updates:[update(0)]}};
    assert.match(prompt,/coreReason/);
    return verdict('skip',{target:'beacon',details:[detail('beacon')],recap:'守住灯塔',outcome:endingOutcome(),
      achievements:{core:'holding',coreReason:'守住了',updates:[update(1),update(2)]}});
  });
  const b = opening();
  const shifted = settleBoard(b,await d.settleReply(b,'灯复明'));
  assert.equal(earned(shifted).length,1);
  const end = transition(shifted,await d.decide(shifted,'赶到灯塔',null));
  assert.equal(end.outcome.score.total,100);
  assert.equal(end.outcome.tone,'complete');
  assert.equal(calls,2);
});
test('重绘新表可沿用已获得事实，不能沿用未取得的进度', async () => {
  const b = progress(opening(),[update(0)]);
  const d = mock(prompt => {
    const map = promptSkeleton(prompt,'重绘候选：');
    const replacement = writeSkeleton(map,false);
    for(const id of map.endingNodeIds) replacement.nodes[id].achievements = goals().map((row,i) => ({...row,inherit:b.achievements.items[i].id}));
    return verdict('replan',{audit:{stage:false, goal:true,bottleneck:true},recap:'新岛',replacement});
  });
  const c = transition(b,await d.decide(b,'绕行',null));
  assert.deepEqual(visibleItems(c).slice(0,3).map(r=>r.level),[2,0,0]);
  assert.equal(c.achievements.log.length,1);
});

const chance = () => ({ id:update(0).id, actionTitle:'借灯过关', actionPrompt:'我举起修好的灯请守卫认出我。', edgeId:'dock_watch', mayReplan:true });
function specialBoard() {
  return progress(opening(), [update(0)], { special:chance() });
}
test('特殊行动不覆盖原出口，非法来源或已关闭机会不造卡', () => {
  const b = specialBoard();
  assert.equal(b.achievements.special.actionTitle, '借灯过关');
  assert.equal(b.edges[0].opportunityCost,'渡船会在交涉时离岸。');
  assert.equal(progress(opening(),[],{special:chance()}).achievements.special, undefined);
  assert.equal(progress(b,[],{special:{...chance(),edgeId:'inn_cove'}}).achievements.special, undefined);
  assert.equal(transition(b, advance()).achievements.special,undefined);
});
function engineCase(decide,confirmReplan) {
  const ctx = { chatId:'灯塔',chat:[{mes:'开场'}] };
  append(ctx.chat[0],{kind:'start',id:'s',board:opening()});
  append(ctx.chat[0],{kind:'turn',id:'t',base:'s',decision:verdict('stay',{achievements:{updates:[update(0)],special:chance()}})});
  let promptText = '';
  const engine = createEngine({context:()=>ctx,settings:()=>({...DEFAULTS,judgeMode:'minimal'}),
    director:{decide},confirmReplan, inject:s=>{promptText=s;},changed(){},save:async()=>true,onError:e=>{throw e;}});
  const send = async (input=chance().actionPrompt) => {
    engine.selectAchievement(chance().id,chance().actionPrompt);
    ctx.chat.push({is_user:true,mes:input});
    return engine.intercept('normal');
  };
  return {ctx,engine,send,prompt:()=>promptText};
}
test('成就真实免除代价，正文收到依据，实际提交才生效，恶意未选免除无效', async () => {
  const special = { ...advance(), achievements:{ effect:{ id:chance().id, reason:'凭旧人情免去盘问', waiveCost:true } } };
  const b = specialBoard();
  assert.equal(transition(b,special).flags.length,1);
  const h = engineCase(async (...args) => {
    assert.equal(args[2],null);
    assert.equal(args[8].id,chance().id);
    return structuredClone(special);
  });
  await h.send();
  assert.match(h.prompt(),/凭旧人情免去盘问/);
  assert.equal(replay(h.ctx.chat).board.currentNodeId,'dock');
  h.ctx.chat.push({mes:'成功过关'});
  await h.engine.received(2,'normal');
  const after = replay(h.ctx.chat).board;
  assert.equal(after.flags.length,0);
  assert.equal(after.achievements.log.at(-1).waived,'渡船会在交涉时离岸。');
  assert.equal(after.currentNodeId,'watch');
});
test('成就导致重绘必须二次确认，取消不写快照，可返回编辑；大幅改写解除关联',async()=>{
  let confirms = 0;
  for (const accepted of [false,true]) {
    const h = engineCase(async()=>replan(),async()=>{confirms++;return accepted;});
    const result = await h.send();
    if (!accepted) {
      assert.equal(result?.cancelled,true);
      assert.equal(metadata(h.ctx.chat[1]).receipt,undefined);
      assert.equal(h.prompt(),'');
      assert.equal(replay(h.ctx.chat).board.replanCount,0);
    } else {
      h.ctx.chat.push({mes:'港口沉没'});
      await h.engine.received(2,'normal');
      assert.equal(replay(h.ctx.chat).board.replanCount,1);
    }
  }
  assert.equal(confirms,2);
  const h = engineCase(async (...args)=>{assert.ok(!args[8]);return verdict('stay');});
  await h.send('不去灯塔了，我决定去黑市。');
});
test('主动引用向发前裁判提供已获事实，不绑定普通路线，允许跳格',async()=>{
  const b = specialBoard();
  const d = mock(prompt => {
    assert.match(prompt,/玩家主动使用/);
    assert.match(prompt,/完成第0步/);
    return verdict('skip',{target:'gate',recap:'穿过水闸',details:[detail('gate'),detail('beacon')],
      choices:[{id:'gate_beacon',actionTitle:'去灯塔',actionPrompt:'我去灯塔。'}]});
  });
  const r = await d.decide(b,'我借旧灯通过水闸',null,false,undefined,undefined,undefined,undefined,earned(b)[0]);
  assert.equal(transition(b,r).currentNodeId,'gate');
});
test('空结算保留仍合法的 special，显式 null/移动/已用清理', () => {
  const b = specialBoard();
  const kept = progress(b, []);
  assert.equal(kept.achievements.special.actionTitle, '借灯过关');
  assert.equal(progress(b, [], { special: null }).achievements.special, undefined);
  const used = transition(b, { ...verdict('stay'), usedAchievementId: chance().id });
  assert.equal(used.achievements.special, undefined);
  const moved = transition(b, advance());
  assert.equal(moved.achievements.special, undefined);
});
test('useAchievement 收益层与目标节点一致，且结算清空 activeEffect', () => {
  const b = specialBoard();
  const decision = { ...advance(), usedAchievementId: chance().id, achievements: { effect: { id: chance().id, reason: '借旧灯通行', waiveCost: true } } };
  const moved = transition(b, decision, { floor: 9 });
  assert.equal(moved.achievements.activeEffect.node, 'watch');
  assert.equal(moved.achievements.activeEffect.layer, moved.nodes.watch.layer + 1);
  assert.equal(moved.achievements.log.at(-1).node, 'watch');
  const settled = progress(moved, []);
  assert.equal(settled.achievements.activeEffect, undefined);
});
test('重绘同源经历按根来源去重展示且防单终点重复继承与越权权重', () => {
  const b = progress(opening(), [update(0)]);
  const r = replan();
  const map = { ...r.replacement, nodes: Object.fromEntries(r.replacement.nodes.map(n => [n.id, n])) };
  r.replacement.achievements = makeBook(map, {
    isle: { achievements: [
      { name: '新核心', goal: '目标一', inherit: 'beacon.1' },
      { name: '新普通1', goal: '目标二', inherit: 'beacon.1' },
      { name: '新普通2', goal: '目标三' },
    ] },
  }, b.achievements);
  assert.deepEqual(r.replacement.achievements.items.map(i => i.level), [2, 0, 0]);
  const c = transition(b, r);
  assert.equal(earned(c).length, 1);
  assert.equal(sourceId(c.achievements.items.find(i => i.id === 'isle.1')), 'beacon.1');
  assert.equal(findEarned(c, 'isle.1').id, 'beacon.1');
  const tampered = replan();
  tampered.replacement.achievements = { items: [{ id: 'isle.1', end: 'isle', name: '伪造', goal: '伪造目标', max: 90, level: 2, inherited: 'beacon.1' }] };
  assert.throws(() => transition(b, tampered));
});
test('普通发前提示禁止提前授予未实现成果，终局正文 prompt 强制对齐本地定调', () => {
  const b = opening();
  const prePrompt = reviewInstructions(b, { ending: false, settle: false, reviewReply: false });
  assert.match(prePrompt, /严禁把本轮玩家刚提交的行动意图/);
  const postPrompt = reviewInstructions(specialBoard(), { ending: false, settle: true });
  assert.match(postPrompt, /special:null/);
  const end = final(progress(b, [update(0), update(1), update(2, 1)]), 'failed');
  const storyPrompt = buildPrompt(end, DEFAULTS);
  assert.match(storyPrompt, /总分 85\/100/);
  assert.match(storyPrompt, /核心目标已明确不可逆地失败/);
  assert.equal(hasAchievementPayload({ core: 'holding' }), true);
  assert.equal(hasAchievementPayload({ updates: [] }), false);
});
test('隐藏终点刚解锁后可在下轮补核，奇招标点差异不重复奖励，番外与独立 Coop 隔离', () => {
  const locked = opening();
  const ignoredBeforeUnlock = progress(locked, [update(3)]);
  assert.equal(earned(ignoredBeforeUnlock).length, 0);
  const unlocked = settleBoard(locked, { flags: [{ kind: 'hidden_key', id: 'key', text: '密令' }], recap: '获知秘密港湾' });
  const nextPrompt = reviewInstructions(unlocked, { settle: true });
  assert.match(nextPrompt, /cove\.1/);
  const backfilled = progress(unlocked, [update(3)]);
  assert.equal(earned(backfilled).length, 1);
  assert.equal(backfilled.achievements.items.find(i => i.id === 'cove.1').level, 2);
  const coveEnd = transition(backfilled, verdict('skip', {
    target: 'cove', recap: '抵达秘密港湾', details: [detail('cove')], outcome: endingOutcome(),
    achievements: { core: 'holding', coreReason: '秘密港湾核心完好' },
  }), { floor: 15 });
  assert.equal(coveEnd.outcome.score.total, 40);
  assert.equal(coveEnd.outcome.tone, 'bittersweet');
  const bonusOnce = progress(unlocked, [], { bonus: { name: '巧借东风', points: 10, reason: '用火攻破门。' } });
  const bonusDup = progress(bonusOnce, [], { bonus: { name: '再借东风', points: 10, reason: '用火攻破门！' } });
  assert.equal(bonusDup.achievements.bonuses.length, 1);
  const side = { ...opening(), sideStory: true };
  const sideEarned = progress(side, [update(0)]);
  assert.equal(earned(sideEarned).length, 1);
  const coop = { ...opening(), standaloneCoop: true };
  const coopAfter = progress(coop, [update(0)]);
  assert.equal(earned(coopAfter).length, 0);
});
test('P1-2：可跳入终点的自由输入发前仍禁止提前授奖，且忽略非终点 finalAction', async () => {
  const b = opening();
  const d = mock(prompt => {
    assert.match(prompt, /当前尚未生成本楼正文：若本次未实际踏入终点格，严禁把本轮玩家刚提交的行动意图/);
    return verdict('stay', {
      achievements: {
        updates: [{ ...update(0), finalAction: true }],
        bonus: { ...bonus('抢跑'), finalAction: true },
      },
    });
  });
  const r = await d.decide(b, '我想试试看能不能修好这座灯塔。', null);
  const after = transition(b, r, { floor: 4 });
  assert.equal(earned(after).length, 0);
  assert.equal(after.achievements.bonuses.length, 0);
  const end = final(b, 'holding', [{ ...update(0), finalAction: true }]);
  assert.equal(end.outcome.score.total, 40);
  assert.equal(end.outcome.score.comeback, true);
});
test('P2-5 & P2-6：待核对清除模型 tone 并中性化正文；漏写整份 achievements 不直接判失败且补结算可恢复评分', () => {
  const b = progress(opening(), [update(0), update(1), update(2, 1)]);
  const pending = transition(b, verdict('skip', {
    target: 'beacon', recap: '抵达灯塔', details: [detail('beacon')],
    outcome: { ...endingOutcome(), tone: 'complete' },
    achievements: { core: '', coreReason: '' },
  }), { floor: 13 });
  assert.equal(pending.outcome.score.pending, true);
  assert.equal(pending.outcome.tone, undefined);
  const pendingPrompt = buildPrompt(pending, DEFAULTS);
  assert.match(pendingPrompt, /待核对/);
  assert.doesNotMatch(pendingPrompt, /完满收束/);

  const omitted = transition(opening(), verdict('skip', {
    target: 'beacon', recap: '抵达灯塔', details: [detail('beacon')],
    outcome: { ...endingOutcome(), tone: 'complete' },
  }), { floor: 13 });
  assert.equal(omitted.outcome.score.total, 0);
  assert.equal(omitted.outcome.score.pending, true);
  assert.equal(omitted.outcome.score.missingReview, true);
  assert.equal(omitted.outcome.tone, undefined);
  const missingPrompt = reviewInstructions(omitted, { settle: true });
  assert.match(missingPrompt, /beacon\.1/);
  const recovered = progress(omitted, [update(0), update(1)], {
    core: 'holding', coreReason: '主灯完好', title: '破晓', summary: '光束穿透雾海。',
  });
  assert.equal(recovered.outcome.score.pending, false);
  assert.equal(recovered.outcome.score.total, 70);
  assert.equal(recovered.outcome.tone, 'bittersweet');
  assert.equal(recovered.outcome.score.missingReview, undefined);

  const zeroFailed = transition(opening(), verdict('skip', {
    target: 'beacon', recap: '全灭', details: [detail('beacon')], outcome: endingOutcome(),
    achievements: { core: 'failed', coreReason: '主灯彻底毁坏无法修复' },
  }), { floor: 13 });
  assert.equal(zeroFailed.outcome.score.pending, false);
  assert.equal(zeroFailed.outcome.score.total, 0);
  assert.equal(zeroFailed.outcome.tone, 'turbulent');
});
test('P1-3：连续漏判（发前漏整份 achievements + 楼后仅补标题摘要）保留 missingReview，手动补核后拿满 100 分', () => {
  const omitted = transition(opening(), verdict('skip', {
    target: 'beacon', recap: '抵达灯塔', details: [detail('beacon')],
    outcome: { ...endingOutcome(), tone: 'complete' },
  }), { floor: 13 });
  assert.equal(omitted.outcome.score.pending, true);
  assert.equal(omitted.outcome.score.missingReview, true);
  const titleOnly = progress(omitted, [], { title: '破晓前夜', summary: '风浪渐息。' });
  assert.equal(titleOnly.outcome.score.pending, true);
  assert.equal(titleOnly.outcome.score.missingReview, true);
  assert.equal(titleOnly.outcome.title, '破晓前夜');
  assert.equal(titleOnly.outcome.summary, '风浪渐息。');
  const recovered = progress(titleOnly, [update(0), update(1), update(2)], {
    core: 'holding', coreReason: '三项皆成且主灯完好',
  });
  assert.equal(recovered.outcome.score.pending, false);
  assert.equal(recovered.outcome.score.total, 100);
  assert.equal(recovered.outcome.tone, 'complete');
});
test('终局首判无有效目标时可分次补回正确积分，不把漏评锁成零分', () => {
  for (const wrongId of ['cove.1', 'beacon.9', undefined]) {
    const ended = transition(opening(), verdict('skip', {
      target: 'beacon', recap: '抵达灯塔', details: [detail('beacon')], outcome: endingOutcome(),
      achievements: { updates: [{ ...update(0), id: wrongId }] },
    }), { floor: 13 });
    const patch = (board, updates, extra = {}) => settleBoard(board, {
      recap: '终局补核', flags: [], achievements: { updates, ...extra },
    }, 13, { corePatch: true });
    const partial = patch(ended, [update(0)]);
    assert.equal(partial.outcome.score.total, 40, String(wrongId));
    assert.equal(partial.outcome.score.missingReview, true);
    const noReview = patch(partial, [{ ...update(1), id: wrongId }], { title: '潮后的灯' });
    assert.equal(noReview.outcome.score.total, 40);
    assert.equal(noReview.outcome.score.missingReview, true);
    const completed = patch(noReview, [update(1), update(2)], { core: 'holding', coreReason: '主灯完好' });
    assert.equal(completed.outcome.score.total, 100);
    assert.equal(completed.outcome.score.pending, false);
    assert.equal(completed.outcome.tone, 'complete');
  }
});

test('P2-4：普通发前自由输入未标 retroactive 时代码硬拦截提前授奖（含无 finalAction 场景）', async () => {
  const b = opening();
  const d = mock(() => verdict('stay', {
    achievements: {
      updates: [
        { id: 'beacon.1', level: 2, reason: '计划修灯' },
        { id: 'beacon.2', level: 1, reason: '上楼已记下航线', retroactive: true },
      ],
      bonus: { name: '计划奇招', points: 10, reason: '准备借浪脱险' },
    },
  }));
  const r = await d.decide(b, '我想试试看能不能修好这座灯塔。', null);
  const after = transition(b, r, { floor: 4, preTurn: true });
  assert.equal(after.achievements.items.find(i => i.id === 'beacon.1').level, 0);
  assert.equal(after.achievements.items.find(i => i.id === 'beacon.2').level, 1);
  assert.equal(after.achievements.bonuses.length, 0);
});
test('P2-3：开局终点补写可覆盖首轮残缺无效的 achievements 数组', async () => {
  let calls = 0;
  const b = await mock(prompt => {
    calls++;
    if (calls === 1) {
      const writing = chapterAnswer(prompt);
      const [id] = promptSkeleton(prompt).endingNodeIds;
      const other = promptSkeleton(prompt).endingNodeIds.find(k => k !== id);
      writing.nodes[other].achievements = [{ name: '残缺项', goal: '只有一项' }];
      delete writing.nodes[id];
      return writing;
    }
    const missing = JSON.parse(prompt.split('\n').find(s => s.startsWith('待补终点：')).slice(5));
    return {
      nodes: Object.fromEntries(missing.map(m => [m.id, { title: '海灯', situation: '潮退', achievements: goals(m.id) }])),
    };
  }).start({ layers: 4, endings: 2 });
  assert.equal(calls, 2);
  assert.ok(b.achievements.items.length >= 3);
});
