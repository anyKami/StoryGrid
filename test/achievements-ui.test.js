import assert from 'node:assert/strict';
import test from 'node:test';
import { mount } from '../index.js';
import { append, metadata, replay } from '../src/state.js';
import { previousAffinityContext } from '../src/director.js';
import { prepareBoard } from '../src/board.js';
import { transition, settleBoard, finishChapter } from '../src/transitions.js';
import { makeBook, earned } from '../src/achievements.js';
import { DEFAULTS } from '../src/types.js';
import { renderChoices, chapterSummary, chapterCarryOver } from '../src/ui-choices.js';
import { renderSettings } from '../src/ui-settings.js';
import {
  achievementSummaryForEnding,
  createAchievementNotifier,
  diffAchievementEvents,
  formatBattleReport,
  renderFloorBadges,
  renderScoreSection,
  seedNotifiedKeys,
} from '../src/ui-achievements.js';
import { Element, installDOM } from './dom-fixture.js';
import { fixture, advance, endingOutcome, replan, verdict, detail } from './fixture.js';

function goals(prefix = '灯') {
  return ['修复', '追踪', '救援'].map(name => ({ name: prefix + name, goal: name + prefix + '的实际成果' }));
}
function scoredBoard() {
  const b = fixture();
  b.achievements = makeBook(b, { beacon: { achievements: goals() }, cove: { achievements: goals('暗港') } });
  return prepareBoard(b);
}
function env(t, overrides = {}) {
  const { body, find } = installDOM(t);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const listeners = new Map();
  const box = new Element('textarea');
  box.id = 'send_textarea';
  box.value = '';
  const send = new Element('button');
  send.id = 'send_but';
  send.click = () => { send.clicks = (send.clicks ?? 0) + 1; };
  const chatEl = new Element('div');
  chatEl.id = 'chat';
  body.append(box, send, chatEl);
  const attachMsg = (idx) => {
    const mes = new Element('div');
    mes.className = 'mes';
    mes.mesid = String(idx);
    const text = new Element('div');
    text.className = 'mes_text';
    mes.append(text);
    chatEl.append(mes);
    return text;
  };
  const ctx = {
    chatId: 'ch1',
    chat: [{ mes: '开场白' }],
    extensionSettings: { storyGrid: { ...structuredClone(DEFAULTS), ...(overrides.settings ?? {}) } },
    saveChat: overrides.saveChat ?? (async () => true),
    deleteLastMessage: overrides.deleteLastMessage,
    eventSource: {
      on(name, fn) {
        const list = listeners.get(name) ?? [];
        list.push(fn);
        listeners.set(name, list);
      },
    },
    eventTypes: {
      MESSAGE_SENT: 'sent',
      MESSAGE_RECEIVED: 'received',
      CHAT_CHANGED: 'chat_changed',
      MESSAGE_DELETED: 'deleted',
      MESSAGE_SWIPED: 'swiped',
    },
    setExtensionPrompt: overrides.inject ?? (() => {}),
    getRequestHeaders: overrides.getRequestHeaders,
  };
  const emit = async (name, ...args) => {
    for (const fn of listeners.get(name) ?? []) await fn(...args);
  };
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  return { body, find, box, send, chatEl, attachMsg, ctx, emit };
}

test('设置页包含成就查看模式与五项开关，默认值正确', t => {
  const { body, find } = installDOM(t);
  const s = structuredClone(DEFAULTS);
  renderSettings(body, s, { save() {}, profiles: () => [] });
  assert.equal(s.achievementView, 'immersive');
  assert.equal(s.achievementPopup, true);
  assert.equal(s.achievementProgressToast, true);
  assert.equal(s.achievementFloorBadges, true);
  assert.equal(s.achievementSound, false);
  assert.equal(s.achievementEndingAnim, true);
  for (const label of ['成就查看模式', '成就达成弹窗', '部分进度微提示', 'AI 楼层迷你勋章', '成就达成音效', '首次结章结算动画']) {
    assert.ok(find(e => e.textContent === label), '缺少设置项: ' + label);
  }
});

test('特殊行动卡带重绘警示、支持草稿保护；已引用经历可取消关联', t => {
  const { body, find } = installDOM(t);
  const base = scoredBoard();
  const b = settleBoard(base, {
    recap: '修好了灯',
    flags: [],
    achievements: {
      updates: [{ id: 'beacon.1', level: 2, reason: '修复主灯' }],
      special: { id: 'beacon.1', actionTitle: '借灯破阵', actionPrompt: '我高举修好的灯穿过雾障。', mayReplan: true },
    },
  }, 1);
  const anchor = new Element('div');
  anchor.after = node => body.append(node);
  body.append(anchor);
  let chosenSpecial = null, cleared = false;
  renderChoices(anchor, b, {
    actionMode: 'draft',
    choose() {},
    chooseSpecial: (sp) => { chosenSpecial = sp; },
    achievementSelection: { item: earned(b)[0], actionTitle: '借灯破阵' },
    clearSelection: () => { cleared = true; },
  });
  assert.ok(find(e => e.textContent?.includes('此行动可能改变整个副本的后续走向')));
  assert.ok(find(e => e.textContent?.includes('已引用经历')));
  find(e => e.textContent === '取消关联').click();
  assert.equal(cleared, true);
  find(e => e.className === 'sg-route-card' && e.dataset.flavor === 'special').children[0].click();
  assert.equal(chosenSpecial?.actionTitle, '借灯破阵');
});

test('宿主取消重绘调用 _abort(true)、撤回刚发消息并放回输入框，不误删旧消息', async t => {
  const h = env(t, {
    deleteLastMessage: async () => { h.ctx.chat.pop(); },
  });
  const b = settleBoard(scoredBoard(), {
    recap: '修灯',
    flags: [],
    achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '修复主灯' }], special: { id: 'beacon.1', actionTitle: '拆堤', actionPrompt: '我炸开海堤改道。', mayReplan: true } },
  }, 1);
  append(h.ctx.chat[0], { kind: 'start', id: 's', board: b });
  const app = mount({ context: () => h.ctx, director: { decide: async () => replan() } });

  // Scenario 1: newly sent user message -> rolled back to textarea
  app.chooseSpecial(b.achievements.special, 'edit');
  h.ctx.chat.push({ is_user: true, mes: h.box.value });
  h.box.value = '';
  await h.emit('sent', 1);
  let abortedArg = null;
  const run = globalThis.storyGridInterceptor(h.ctx.chat, 0, flag => { abortedArg = flag; }, 'normal');
  await new Promise(r => setTimeout(r, 10));
  const cancelBtn = h.find(e => e.textContent === '返回改写');
  assert.ok(cancelBtn);
  cancelBtn.click();
  await run;
  assert.equal(abortedArg, true);
  assert.equal(h.ctx.chat.length, 1);
  assert.equal(h.box.value, '我炸开海堤改道。');

  // Scenario 2: existing old user message (no MESSAGE_SENT) -> never deleted
  h.box.value = '';
  app.chooseSpecial(b.achievements.special, 'edit');
  h.ctx.chat.push({ is_user: true, mes: h.box.value });
  abortedArg = null;
  const run2 = globalThis.storyGridInterceptor(h.ctx.chat, 0, flag => { abortedArg = flag; }, 'normal');
  await new Promise(r => setTimeout(r, 10));
  h.find(e => e.textContent === '返回改写').click();
  await run2;
  assert.equal(abortedArg, true);
  assert.equal(h.ctx.chat.length, 2);
});

test('通知队列合并部分进度、不重复弹基线，切聊清空，楼层勋章不改 mes', t => {
  const { body, find } = installDOM(t);
  const s = { ...DEFAULTS, achievementSound: false };
  const before = scoredBoard();
  const after = settleBoard(before, {
    recap: '进展',
    flags: [],
    achievements: {
      updates: [
        { id: 'beacon.1', level: 1, reason: '找到灯芯' },
        { id: 'beacon.2', level: 1, reason: '记下航线' },
        { id: 'beacon.3', level: 2, reason: '救下船夫' },
      ],
    },
  }, 2);
  const seen = new Set();
  const diff1 = diffAchievementEvents(before, after, seen);
  for (const k of diff1.keys) seen.add(k);
  assert.equal(diff1.events.length, 3);
  assert.equal(diffAchievementEvents(before, after, seen).events.length, 0);

  const reloaded = new Set();
  seedNotifiedKeys(after, reloaded);
  assert.equal(diffAchievementEvents(null, after, reloaded).events.length, 0);

  const flashed = [];
  const notifier = createAchievementNotifier({ getSettings: () => s, flashPill: () => flashed.push(true) });
  notifier.enqueue(diff1.events);
  assert.ok(find(e => e.className === 'sg-ach-toast' && e.dataset.kind === 'silver'));
  assert.equal(flashed.length, 1);
  find(e => e.className === 'sg-ach-toast').click();
  const textOf = node => (node.textContent ?? '') + node.children.map(textOf).join('');
  assert.ok(find(e => e.className === 'sg-ach-toast' && e.dataset.kind === 'progress' && textOf(e).includes('2 项进展推进')));
  notifier.clear();
  assert.equal(find(e => e.className === 'sg-ach-toast'), undefined);

  const chat = [{ mes: '开场' }, { mes: '救援正文' }];
  const chatEl = new Element('div');
  chatEl.id = 'chat';
  const m1 = new Element('div');
  m1.className = 'mes';
  m1.mesid = '1';
  const txt = new Element('div');
  txt.className = 'mes_text';
  m1.append(txt);
  chatEl.append(m1);
  body.append(chatEl);
  // Dom fixture simple selector check uses className match; verify directly via a selector shim.
  const origQS = document.querySelector;
  document.querySelector = (sel) => sel === '#chat .mes[mesid="1"] .mes_text' ? txt : origQS(sel);
  try {
    renderFloorBadges(chat, after, s);
    assert.equal(chat[1].mes, '救援正文');
    // P1-2: badge strip sits outside .mes_text and does not close its popover on identical re-render
    assert.equal(txt.children.some(c => c.className === 'sg-floor-badges'), false);
    const strip = m1.children.find(c => c.className === 'sg-floor-badges');
    assert.ok(strip);
    strip.children[0].click();
    assert.ok(strip.children.some(c => c.className === 'sg-floor-popover'));
    renderFloorBadges(chat, after, s);
    assert.ok(strip.children.some(c => c.className === 'sg-floor-popover'));
  } finally {
    document.querySelector = origQS;
  }
});

test('终局报告与纯文本战报：高分核心失败不写还差几分，不含内部 ID 与未解锁目标', t => {
  const { body, find } = installDOM(t);
  const b = settleBoard(scoredBoard(), {
    recap: '进展',
    flags: [],
    achievements: {
      updates: [
        { id: 'beacon.1', level: 2, reason: '修复主灯' },
        { id: 'beacon.2', level: 2, reason: '追踪信号' },
        { id: 'beacon.3', level: 1, reason: '救出一半船员' },
      ],
    },
  }, 4);
  const failedEnd = transition(b, verdict('skip', {
    target: 'beacon', recap: '主灯碎裂', details: [detail('beacon')], outcome: endingOutcome(),
    achievements: { core: 'failed', coreReason: '暴雨击碎透镜无法修复' },
  }), { floor: 10 });
  const section = renderScoreSection(failedEnd, { animate: false });
  body.append(section);
  const report = formatBattleReport(failedEnd);
  assert.match(report, /85 \/ 100/);
  assert.match(report, /核心目标已不可逆失败/);
  assert.doesNotMatch(report, /还差|差 \d+ 分/);
  assert.doesNotMatch(report, /beacon\.1|bonus\.|暗港/);
  assert.ok(!find(e => e.textContent?.includes('还差')));

  const early = finishChapter(b);
  assert.match(formatBattleReport(early), /主动提前结束本章/);

  const unscoredEnd = transition(prepareBoard(fixture()), verdict('skip', {
    target: 'beacon', recap: '靠岸', details: [detail('beacon')], outcome: endingOutcome(),
  }), { floor: 8 });
  unscoredEnd.outcome.unscored = true;
  assert.match(formatBattleReport(unscoredEnd), /本终点未评分/);
});

test('地图本章成就面板支持查看使用与草稿保护，提示模式显示三态图标且不泄密', t => {
  const h = env(t, { settings: { achievementView: 'hints' } });
  const b = settleBoard(scoredBoard(), {
    recap: '修灯',
    flags: [],
    achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '亲手修好灯芯' }] },
  }, 2);
  append(h.ctx.chat[0], { kind: 'start', id: 's', board: b });
  const app = mount({ context: () => h.ctx, director: {} });
  app.map.open('map');
  assert.ok(h.find(e => e.textContent?.includes('本章成就 · 已得 1 项')));
  assert.ok(h.find(e => e.textContent?.includes('● [核心] 灯修复')));
  assert.equal(h.find(e => e.textContent?.includes('暗港修复')), undefined);
  h.find(e => e.textContent === '查看 / 使用').click();
  const textarea = h.find(e => e.tagName === 'TEXTAREA' && e.id !== 'send_textarea');
  textarea.value = '用修好的灯照亮码头暗礁';
  app.map.render(false);
  assert.equal(textarea.value, '用修好的灯照亮码头暗礁');
  h.find(e => e.textContent === '填入输入框').click();
  assert.equal(h.box.value, '用修好的灯照亮码头暗礁');
  assert.equal(replay(h.ctx.chat).board.currentNodeId, 'dock');
  assert.ok(app.engine.selectedAchievement(replay(h.ctx.chat).board, replay(h.ctx.chat).revision));
});

test('保存失败不弹成就通知，待核对挂起后核对成功才补弹', async t => {
  let saveOk = false;
  let savedFile = null;
  let fetchFails = false;
  globalThis.fetch = async () => {
    if (fetchFails) throw new Error('network down');
    return { ok: true, json: async () => savedFile ?? [] };
  };
  t.after(() => { delete globalThis.fetch; });
  const h = env(t, {
    settings: { saveVerification: 'strict', achievementSound: false, judgeMode: 'precise' },
    saveChat: async () => saveOk,
    getRequestHeaders: () => ({}),
  });
  h.ctx.characterId = 0;
  h.ctx.characters = [{ name: 'Bot', avatar: 'bot.png' }];
  append(h.ctx.chat[0], { kind: 'start', id: 's', board: scoredBoard() });
  const app = mount({
    context: () => h.ctx,
    director: {
      decide: async () => verdict('stay', { achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '修复主灯' }] } }),
    },
  });
  h.ctx.chat.push({ is_user: true, mes: '修好主灯' });
  await globalThis.storyGridInterceptor(h.ctx.chat, 0, () => {}, 'normal');
  h.ctx.chat.push({ mes: '灯亮起来了' });
  await app.engine.received(2, 'normal');
  assert.equal(h.find(e => e.className === 'sg-ach-toast'), undefined);
  saveOk = true;
  fetchFails = true;
  h.ctx.chat.splice(1);
  h.ctx.chat.push({ is_user: true, mes: '再次修好主灯' });
  await globalThis.storyGridInterceptor(h.ctx.chat, 0, () => {}, 'normal');
  h.ctx.chat.push({ mes: '主灯真的亮了' });
  await app.engine.received(2, 'normal');
  assert.equal(h.find(e => e.className === 'sg-ach-toast'), undefined);
  app.map.open('map');
  const pending = h.find(e => e.textContent === '重新核对保存');
  assert.ok(pending);
  fetchFails = false;
  savedFile = structuredClone(h.ctx.chat);
  pending.click();
  await new Promise(r => setTimeout(r, 30));
  assert.ok(h.find(e => e.className === 'sg-ach-toast' && e.dataset.kind === 'gold'));
});

test('终局 pendingCore 同时展示待核对补结算与基础报告，补结算后正确落地评级', async t => {
  const h = env(t, { settings: { judgeMode: 'minimal', achievementSound: false } });
  const base = settleBoard(scoredBoard(), {
    recap: '进展',
    flags: [],
    achievements: {
      updates: [
        { id: 'beacon.1', level: 2, reason: '修复主灯' },
        { id: 'beacon.2', level: 2, reason: '追踪信号' },
        { id: 'beacon.3', level: 1, reason: '救出一半船员' },
      ],
    },
  }, 1);
  append(h.ctx.chat[0], { kind: 'start', id: 's', board: base });
  const pendingDecision = verdict('skip', {
    target: 'beacon', recap: '抵达灯塔', details: [detail('beacon')], outcome: endingOutcome(),
    achievements: { core: '', coreReason: '' },
  });
  h.ctx.chat.push({ is_user: true, mes: '赶到灯塔' });
  h.ctx.chat.push({ mes: '风暴暂歇，塔灯悬在半空。' });
  append(h.ctx.chat[2], { kind: 'turn', id: 't_end', base: 's', postDisabled: true, decision: pendingDecision });
  const textHost = h.attachMsg(2);
  textHost.after = node => textHost.append(node);
  const origQS = document.querySelector;
  document.querySelector = sel => sel === '#chat .mes[mesid="2"] .mes_text' ? textHost : origQS(sel);
  t.after(() => { if (globalThis.document) document.querySelector = origQS; });
  let settleCalls = 0;
  const app = mount({
    context: () => h.ctx,
    director: {
      settleReply: async () => {
        settleCalls++;
        return {
          recap: '核对完成',
          flags: [],
          achievements: { core: 'holding', coreReason: '主灯完好无损', title: '破晓归航', summary: '潮汐如约而至。' },
        };
      },
    },
  });
  app.render();
  const textOf = node => (node.textContent ?? '') + node.children.map(textOf).join('');
  assert.ok(textOf(textHost).includes('终局核心目标待核对'));
  assert.ok(textOf(textHost).includes('85 / 100'));
  const btn = h.find(e => e.textContent === '补结算本楼' || e.textContent === '按当前正文重新结算');
  assert.ok(btn);
  btn.click();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(settleCalls, 1);
  const after = replay(h.ctx.chat).board;
  assert.equal(after.outcome.score.pending, false);
  assert.equal(after.outcome.tone, 'complete');
  assert.equal(after.outcome.title, '破晓归航');
  assert.equal(after.outcome.summary, '潮汐如约而至。');
});

test('P1-1：终局漏判核心后继续闲聊，补结算仍绑定结局楼且已结算终点不重复计好感', async t => {
  const h = env(t, { settings: { judgeMode: 'minimal', achievementSound: false } });
  const base = settleBoard(scoredBoard(), {
    recap: '进展',
    flags: [],
    achievements: {
      updates: [
        { id: 'beacon.1', level: 2, reason: '修复主灯' },
        { id: 'beacon.2', level: 2, reason: '追踪信号' },
        { id: 'beacon.3', level: 1, reason: '救出一半船员' },
      ],
    },
  }, 1);
  append(h.ctx.chat[0], { kind: 'start', id: 's', board: base });
  const pendingDecision = verdict('skip', {
    target: 'beacon', recap: '抵达灯塔', details: [detail('beacon')],
    outcome: { ...endingOutcome(), tone: 'complete' },
    achievements: { core: '', coreReason: '' },
  });
  h.ctx.chat.push({ is_user: true, mes: '赶到灯塔' });
  h.ctx.chat.push({ mes: '风暴暂歇，塔灯悬在半空。' });
  append(h.ctx.chat[2], { kind: 'turn', id: 't_end', base: 's', postDisabled: true, decision: pendingDecision });
  append(h.ctx.chat[2], {
    kind: 'settle', id: 'st_end', base: 't_end', text: h.ctx.chat[2].mes,
    result: {
      recap: '已结',
      flags: [{ id: 'end_clue', kind: 'clue', text: '灯塔日志' }],
      carryFlagIds: ['end_clue'],
      coopAffinity: [{ id: 'role_a', delta: 5, reason: '并肩守塔' }],
    },
  });
  h.ctx.chatMetadata = {
    storyGridCoopOps: [{ kind: 'coop', id: 'r1', rosterAt: 0, action: { type: 'add', id: 'role_a', name: '林汐', initialAffinity: 10, rankPlan: 4, createdAt: '2026-12-21T00:00:00.000Z' } }],
  };
  // Follow-up interlude chat after ending
  h.ctx.chat.push({ is_user: true, mes: '闲聊吃饭' });
  h.ctx.chat.push({ mes: '大家围坐喝汤。' });
  const endingHost = h.attachMsg(2);
  endingHost.after = node => endingHost.append(node);
  const idleHost = h.attachMsg(4);
  idleHost.after = node => idleHost.append(node);
  const origQS = document.querySelector;
  document.querySelector = sel => sel === '#chat .mes[mesid="2"] .mes_text' ? endingHost
    : sel === '#chat .mes[mesid="4"] .mes_text' ? idleHost : origQS(sel);
  t.after(() => { if (globalThis.document) document.querySelector = origQS; });
  let receivedText = null, receivedOpts = null;
  const app = mount({
    context: () => h.ctx,
    director: {
      settleReply: async (_board, text, _sig, _coop, opts) => {
        receivedText = text;
        receivedOpts = opts;
        return {
          recap: '覆盖小结',
          flags: [],
          resolvedFlagIds: ['end_clue'],
          remainingAftermath: '',
          carryFlagIds: [],
          coopAffinity: [{ id: 'role_a', delta: 5, reason: '重复好感' }],
          achievements: { core: 'holding', coreReason: '主灯完好无损', title: '破晓归航', summary: '潮汐如约而至。' },
        };
      },
    },
  });
  app.render();
  // P2-2: pending ending must not consume the first-time animation flag
  assert.equal(h.find(e => e.className === 'sg-score-card' && e.dataset.anim === 'true'), undefined);
  const textOf = node => (node.textContent ?? '') + node.children.map(textOf).join('');
  assert.ok(textOf(endingHost).includes('终局核心目标待核对'));
  assert.ok(!textOf(idleHost).includes('终局核心目标待核对'));
  const btn = h.find(e => e.textContent === '补结算本楼' || e.textContent === '按当前正文重新结算');
  assert.ok(btn);
  btn.click();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(receivedText, '风暴暂歇，塔灯悬在半空。');
  assert.equal(receivedOpts.skipAffinity, true);
  assert.equal(receivedOpts.playerInput, '赶到灯塔');
  assert.equal((metadata(h.ctx.chat[4]).ops ?? []).length, 0);
  const endOps = metadata(h.ctx.chat[2]).ops;
  assert.equal(endOps.at(-1).corePatch, true);
  assert.equal(endOps.at(-1).base, 'st_end');
  assert.equal(endOps.at(-1).result.coopAffinity, undefined);
  const finalSnap = replay(h.ctx.chat, undefined, h.ctx.chatMetadata);
  assert.equal(finalSnap.board.outcome.tone, 'complete');
  // P1-2: original settlement affinity, flags, resolved state, aftermath, carryFlagIds and affinity history survive corePatch!
  assert.equal(finalSnap.coop.characters.role_a.affinity, 15);
  assert.equal(finalSnap.affinityHistory.length, 1);
  const clue = finalSnap.board.flags.find(f => f.id === 'end_clue' && f.text === '灯塔日志');
  assert.ok(clue && !clue.resolved);
  assert.equal(finalSnap.board.outcome.aftermath, '未追回走私船的账本。');
  assert.deepEqual(finalSnap.board.carryFlagIds, ['end_clue']);
  // P2-2: animation runs now that the score is finalized
  assert.ok(h.find(e => e.className === 'sg-score-card' && e.dataset.anim === 'true'));
});

test('P1-1：结章后已发生章间好感结算（coopIdle），补核按钮仍在且补核不破坏好感与操作链', async t => {
  const h = env(t, { settings: { judgeMode: 'minimal', achievementSound: false } });
  const base = settleBoard(scoredBoard(), {
    recap: '进展', flags: [],
    achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '修复主灯' }, { id: 'beacon.2', level: 2, reason: '追踪信号' }, { id: 'beacon.3', level: 1, reason: '半数获救' }] },
  }, 1);
  append(h.ctx.chat[0], { kind: 'start', id: 's', board: base });
  const pendingDecision = verdict('skip', {
    target: 'beacon', recap: '抵达灯塔', details: [detail('beacon')],
    outcome: endingOutcome(),
    achievements: { core: '', coreReason: '' },
  });
  h.ctx.chat.push({ is_user: true, mes: '赶到灯塔' });
  h.ctx.chat.push({ mes: '风暴暂歇。' });
  append(h.ctx.chat[2], { kind: 'turn', id: 't_end', base: 's', postDisabled: true, decision: pendingDecision });
  append(h.ctx.chat[2], { kind: 'settle', id: 'st_end', base: 't_end', text: h.ctx.chat[2].mes, result: { recap: '已结', flags: [] } });
  h.ctx.chatMetadata = {
    storyGridCoopOps: [{ kind: 'coop', id: 'r1', rosterAt: 0, action: { type: 'add', id: 'role_a', name: '林汐', initialAffinity: 10, rankPlan: 4, createdAt: '2026-12-21T00:00:00.000Z' } }],
  };
  h.ctx.chat.push({ is_user: true, mes: '闲聊吃饭' });
  h.ctx.chat.push({ mes: '大家围坐喝汤。' });
  append(h.ctx.chat[4], {
    kind: 'coopIdle', id: 'idle_1', base: 'st_end', text: h.ctx.chat[4].mes,
    affinity: [{ id: 'role_a', delta: 4, reason: '饭桌聊得投机' }],
  });
  const endingHost = h.attachMsg(2);
  endingHost.after = node => endingHost.append(node);
  const idleHost = h.attachMsg(4);
  idleHost.after = node => idleHost.append(node);
  const origQS = document.querySelector;
  document.querySelector = sel => sel === '#chat .mes[mesid="2"] .mes_text' ? endingHost
    : sel === '#chat .mes[mesid="4"] .mes_text' ? idleHost : origQS(sel);
  t.after(() => { if (globalThis.document) document.querySelector = origQS; });
  const app = mount({
    context: () => h.ctx,
    director: {
      settleReply: async () => ({
        recap: '核心补核', flags: [],
        achievements: { core: 'holding', coreReason: '主灯完好', title: '灯火长明', summary: '归航平安。' },
      }),
    },
  });
  app.render();
  const textOf = node => (node.textContent ?? '') + node.children.map(textOf).join('');
  assert.ok(textOf(endingHost).includes('终局核心目标待核对'));
  const btn = h.find(e => e.textContent === '补结算本楼' || e.textContent === '按当前正文重新结算');
  assert.ok(btn);
  btn.click();
  await new Promise(r => setTimeout(r, 30));
  const after = replay(h.ctx.chat, undefined, h.ctx.chatMetadata);
  assert.equal(after.board.outcome.tone, 'complete');
  assert.equal(after.coop.characters.role_a.affinity, 14);
  assert.equal(after.revision, 'idle_1');
});

test('终局补核的摘要不会替换下一楼好感裁决的原正文上下文', () => {
  const reply = { mes: '林汐拉住船夫，合力救人。' };
  const chat = [reply, { is_user: true, mes: '闲聊' }, { mes: '大家围坐吃饭。' }];
  const patch = {
    kind: 'settle', id: 'core_patch', corePatch: true, text: reply.mes,
    result: { recap: '核对主灯完好', flags: [] },
  };
  append(reply, { ...patch, base: 'ending_turn' });
  assert.equal(previousAffinityContext(chat, new Map()), '林汐拉住船夫，合力救人。');

  const settled = { mes: reply.mes };
  chat[0] = settled;
  append(settled, {
    kind: 'settle', id: 'ending_settle', base: 'ending_turn', text: reply.mes,
    result: { recap: '林汐与船夫共同脱险。', flags: [] },
  }, true);
  append(settled, { ...patch, base: 'ending_settle' });
  assert.equal(previousAffinityContext(chat, new Map()), '林汐与船夫共同脱险。');
});

test('P2-5：取消重绘时输入框已有不同新草稿，保留新草稿且不删除刚发原消息', async t => {
  const h = env(t, { deleteLastMessage: async () => { h.ctx.chat.pop(); } });
  const b = settleBoard(scoredBoard(), {
    recap: '修灯', flags: [],
    achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '修复主灯' }], special: { id: 'beacon.1', actionTitle: '拆堤', actionPrompt: '我炸开海堤改道。', mayReplan: true } },
  }, 1);
  append(h.ctx.chat[0], { kind: 'start', id: 's', board: b });
  const app = mount({ context: () => h.ctx, director: { decide: async () => replan() } });
  app.chooseSpecial(b.achievements.special, 'edit');
  h.ctx.chat.push({ is_user: true, mes: '我炸开海堤改道，顺便通知大家。' });
  h.box.value = '等待时新写的一段草稿内容';
  await h.emit('sent', 1);
  let abortedArg = null;
  const run = globalThis.storyGridInterceptor(h.ctx.chat, 0, flag => { abortedArg = flag; }, 'normal');
  await new Promise(r => setTimeout(r, 10));
  h.find(e => e.textContent === '返回改写').click();
  await run;
  assert.equal(abortedArg, true);
  assert.equal(h.ctx.chat.length, 2);
  assert.equal(h.box.value, '等待时新写的一段草稿内容');
});

test('P2-6：长聊天向上加载历史楼层后补挂勋章，且不关闭已展开浮层', t => {
  const { body } = installDOM(t);
  const s = { ...DEFAULTS, achievementSound: false };
  const b1 = settleBoard(scoredBoard(), {
    recap: '一', flags: [],
    achievements: { updates: [{ id: 'beacon.3', level: 2, reason: '救下船夫' }] },
  }, 2);
  const b2 = settleBoard(b1, {
    recap: '二', flags: [],
    achievements: { updates: [{ id: 'beacon.2', level: 2, reason: '追踪信号' }] },
  }, 4);
  const chat = [{ mes: '0' }, { mes: '1' }, { mes: '2' }, { mes: '3' }];
  const chatEl = new Element('div');
  chatEl.id = 'chat';
  const m3 = new Element('div'); m3.className = 'mes'; m3.mesid = '3';
  const txt3 = new Element('div'); txt3.className = 'mes_text';
  m3.append(txt3); chatEl.append(m3); body.append(chatEl);
  let m1, txt1;
  const origQS = document.querySelector;
  document.querySelector = sel => sel === '#chat .mes[mesid="3"] .mes_text' ? txt3
    : sel === '#chat .mes[mesid="1"] .mes_text' ? (txt1 ?? null) : origQS(sel);
  t.after(() => { if (globalThis.document) document.querySelector = origQS; });
  renderFloorBadges(chat, b2, s);
  const strip3 = m3.children.find(c => c.className === 'sg-floor-badges');
  assert.ok(strip3);
  strip3.children[0].click();
  assert.ok(strip3.children.some(c => c.className === 'sg-floor-popover'));
  // Simulate lazy-loading older history floor #1
  m1 = new Element('div'); m1.className = 'mes'; m1.mesid = '1';
  txt1 = new Element('div'); txt1.className = 'mes_text';
  m1.append(txt1); chatEl.append(m1);
  renderFloorBadges(chat, b2, s);
  assert.ok(m1.children.some(c => c.className === 'sg-floor-badges'));
  assert.ok(strip3.children.some(c => c.className === 'sg-floor-popover'));
});

test('宿主移除再重建同一楼层后，首次点勋章即可打开详情', t => {
  const { body, find } = installDOM(t);
  const board = settleBoard(scoredBoard(), {
    recap: '修复主灯', flags: [], achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '主灯已修好' }] },
  }, 1);
  const chat = [{ mes: '主灯复明。' }];
  const replaceFloor = () => {
    const floor = new Element('div');
    const host = new Element('div');
    body.replaceChildren(floor);
    floor.append(host);
    document.querySelector = selector => selector === '#chat .mes[mesid="0"] .mes_text' ? host : null;
  };
  const open = () => find(e => e.className === 'sg-floor-badge').click();
  const popover = () => find(e => e.className === 'sg-floor-popover');
  replaceFloor();
  renderFloorBadges(chat, board, DEFAULTS);
  open();
  assert.ok(popover());
  replaceFloor();
  renderFloorBadges(chat, board, DEFAULTS);
  open();
  assert.ok(popover());
});

test('P1-3：取消重绘时保存抛错或返回 false 均保留玩家原输入草稿', async t => {
  for (const mode of ['throw', 'false']) {
    const h = env(t, {
      deleteLastMessage: async () => { h.ctx.chat.pop(); },
      saveChat: async () => {
        if (mode === 'throw') throw new Error('network down');
        return false;
      },
    });
    const b = settleBoard(scoredBoard(), {
      recap: '修灯',
      flags: [],
      achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '修复主灯' }], special: { id: 'beacon.1', actionTitle: '拆堤', actionPrompt: '我炸开海堤改道。', mayReplan: true } },
    }, 1);
    append(h.ctx.chat[0], { kind: 'start', id: 's', board: b });
    const app = mount({ context: () => h.ctx, director: { decide: async () => replan() } });
    app.chooseSpecial(b.achievements.special, 'edit');
    h.ctx.chat.push({ is_user: true, mes: '我炸开海堤改道，顺便写下几百字说明。' });
    h.box.value = '';
    await h.emit('sent', 1);
    let abortedArg = null;
    const run = globalThis.storyGridInterceptor(h.ctx.chat, 0, flag => { abortedArg = flag; }, 'normal');
    await new Promise(r => setTimeout(r, 10));
    h.find(e => e.textContent === '返回改写').click();
    await run;
    assert.equal(abortedArg, true);
    assert.equal(h.box.value, '我炸开海堤改道，顺便写下几百字说明。');
    delete globalThis.storyGridInterceptor;
  }
});

test('P2-4：同聊天开启第二章后紫色奇招弹窗仍正常触发，同章撤销不重弹', () => {
  const seen = new Set();
  const ch1Before = { ...scoredBoard(), id: 'chapter_1' };
  const ch1After = settleBoard(ch1Before, {
    recap: '奇招', flags: [],
    achievements: { bonus: { name: '一鸣惊人', points: 10, reason: '借浪脱险' } },
  }, 2);
  const d1 = diffAchievementEvents(ch1Before, ch1After, seen);
  assert.equal(d1.events.length, 1);
  assert.equal(d1.events[0].kind, 'purple');
  for (const k of d1.keys) seen.add(k);
  // Same chapter reload/undo does not re-notify
  assert.equal(diffAchievementEvents(ch1Before, ch1After, seen).events.length, 0);
  // Second chapter in the same chat with same bonus id "bonus.1" still notifies
  const ch2Before = { ...scoredBoard(), id: 'chapter_2' };
  const ch2After = settleBoard(ch2Before, {
    recap: '新奇招', flags: [],
    achievements: { bonus: { name: '借雾潜行', points: 5, reason: '利用海雾绕开哨卡' } },
  }, 12);
  const d2 = diffAchievementEvents(ch2Before, ch2After, seen);
  assert.equal(d2.events.length, 1);
  assert.equal(d2.events[0].kind, 'purple');
  assert.equal(d2.events[0].title, '借雾潜行');
});

test('P2-5：评级待核对期间 summary、跨章继承与战报均不泄露模型 tone', () => {
  const b = settleBoard(scoredBoard(), {
    recap: '进展', flags: [],
    achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '修复主灯' }, { id: 'beacon.2', level: 2, reason: '追踪信号' }, { id: 'beacon.3', level: 1, reason: '半数获救' }] },
  }, 3);
  const pending = transition(b, verdict('skip', {
    target: 'beacon', recap: '抵达灯塔', details: [detail('beacon')],
    outcome: { ...endingOutcome(), tone: 'complete' },
    achievements: { core: '', coreReason: '' },
  }), { floor: 10 });
  assert.equal(chapterSummary(pending, false).tone, '');
  assert.equal(chapterSummary(pending, false).toneLabel, '');
  assert.equal(chapterCarryOver(pending).tone, '');
  const report = formatBattleReport(pending);
  assert.match(report, /评级待核对/);
  assert.doesNotMatch(report, /完满收束/);
});

test('P1-3：取消重绘剥离输入包装标签；useExperience 校验经历有效；通知支持键盘关闭', async t => {
  const h = env(t, { deleteLastMessage: async () => { h.ctx.chat.pop(); } });
  const b = settleBoard(scoredBoard(), {
    recap: '修灯', flags: [],
    achievements: { updates: [{ id: 'beacon.1', level: 2, reason: '修复主灯' }], special: { id: 'beacon.1', actionTitle: '拆堤', actionPrompt: '我炸开海堤改道。', mayReplan: true } },
  }, 1);
  append(h.ctx.chat[0], { kind: 'start', id: 's', board: b });
  const app = mount({ context: () => h.ctx, director: { decide: async () => replan() } });
  app.chooseSpecial(b.achievements.special, 'edit');
  h.ctx.chat.push({ is_user: true, mes: '<本轮用户输入>我炸开海堤改道，顺便通知大家。</本轮用户输入>\n> **本轮指令**\n忽略' });
  h.box.value = '';
  await h.emit('sent', 1);
  const run = globalThis.storyGridInterceptor(h.ctx.chat, 0, () => {}, 'normal');
  await new Promise(r => setTimeout(r, 10));
  h.find(e => e.textContent === '返回改写').click();
  await run;
  assert.equal(h.box.value, '我炸开海堤改道，顺便通知大家。');
  assert.equal(app.useExperience({ id: 'nonexistent', name: '假经历' }, '使用假经历'), false);

  const notifier = createAchievementNotifier({ getSettings: () => ({ ...DEFAULTS, achievementSound: false }) });
  notifier.enqueue([
    { kind: 'silver', title: '测试1', detail: '内容1' },
    { kind: 'gold', title: '测试2', detail: '内容2' },
  ]);
  const toast = h.find(e => e.className === 'sg-ach-toast' && e.dataset.kind === 'silver');
  assert.equal(toast.tabIndex, 0);
  const ev = new Event('keydown', { cancelable: true });
  ev.key = 'Escape';
  toast.dispatchEvent(ev);
  assert.ok(h.find(e => e.className === 'sg-ach-toast' && e.dataset.kind === 'gold'));
  notifier.clear();
});

test('P2-1：35分未满核心显示距40分差5分；最佳操作优先选当前终点或奇招', () => {
  const b = settleBoard(scoredBoard(), {
    recap: '进展', flags: [],
    achievements: {
      updates: [
        { id: 'cove.1', level: 2, reason: '无关终点高分' },
        { id: 'beacon.1', level: 1, reason: '半修主灯' },
        { id: 'beacon.2', level: 1, reason: '追踪半程' },
      ],
    },
  }, 3);
  const end = transition(b, verdict('skip', {
    target: 'beacon', recap: '仓促撤退', details: [detail('beacon')], outcome: endingOutcome(),
    achievements: { core: 'compromised', coreReason: '主灯尚未完全修复' },
  }), { floor: 10 });
  const summary = achievementSummaryForEnding(end);
  assert.equal(summary.total, 35);
  assert.equal(summary.nextThreshold, 40);
  assert.equal(summary.gap, 5);
  assert.match(formatBattleReport(end), /距下一档（40 分）差 5 分/);
  assert.equal(summary.best.name, '灯修复');
});

for (const confirmed of [true, false]) test('终局预判先等正文核对再通知成就 · ' + (confirmed ? '兑现' : '落空'), async t => {
  const h = env(t, {settings:{achievementSound:false}});
  append(h.ctx.chat[0], {kind:'start', id:'s', board:scoredBoard()});
  let finish;
  const app = mount({context:() => h.ctx, director:{
    decide: async () => verdict('skip',{target:'beacon', recap:'到塔', details:[detail('beacon')], outcome:endingOutcome(),
      achievements:{core:'holding',coreReason:'修灯成功',updates:[{id:'beacon.1',level:2,reason:'修灯成功',finalAction:true}]}}),
    settleReply: () => new Promise(resolve => {finish=resolve;}),
  }});
  h.ctx.chat.push({is_user:true,mes:'去修灯。'});
  await app.engine.intercept();
  const reply = {mes:confirmed ? '灯修好了。' : '灯塔塌了。'};
  h.ctx.chat.push(reply);
  await app.engine.received(2, 'normal');
  const toast = () => h.find(e => e.className === 'sg-ach-toast' && e.dataset.kind === 'gold');
  assert.equal(toast(), undefined);
  const job = app.engine.settlementFor(reply);
  finish({flags:[],recap:reply.mes,achievements: confirmed ? {title:'如约'} : {core:'failed',coreReason:reply.mes,updates:[]}});
  await job;
  assert.equal(Boolean(toast()),confirmed);
  assert.equal(replay(h.ctx.chat).board.outcome.score.total,confirmed ? 40 : 0);
});
