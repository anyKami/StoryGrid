// 放在 StoryGrid/test 下运行。断言描述修复后的期望行为。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mount } from '../index.js';
import { notice } from '../src/dom.js';
import { replay } from '../src/state.js';
import { applyCoopAction, emptyCoop, exportCoop } from '../src/coop-model.js';
import { generateChapterSkeleton } from '../src/mapgen.js';
import { installDOM } from './dom-fixture.js';
import { advance, fixture, verdict } from './fixture.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const capsule = name => ({
  title: '为' + name + '寻找线索', form: '合作修灯', coreIssue: '如何分工', growthGoal: '互相信任',
  promptDirection: '安排现场合作', boonIdea: '同行凭据', beatPlan: ['询问安排', '完成交接'],
  requiresRelationship: false,
});
const director = {
  prepareCoopCapsule: async c => ({...capsule(c.name), requiresRelationship: c.pendingTargetRank === 3}),
  start: async ({ coopSlots }) => {
    const map = generateChapterSkeleton({ layers: 5, width: 5, seed: 5, coopSlots });
    const raw = fixture();
    Object.assign(raw.nodes.watch, { type: 'coop', coop: Object.values(map.nodes).find(n => n.coop).coop });
    return raw;
  },
  decide: async b => b.currentNodeId === 'dock' ? advance() : verdict('stay'),
  settleReply: async (board, text) => ({
    flags: [], recap: text, coopEvent: { progressed: board.nodes.watch.coop.turnsPlayed === 0, completed: false },
  }),
};

function setup(t, overrides = {}) {
  const { find } = installDOM(t);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = cb => { cb(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    clearTimeout(notice.timer);
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const events = {};
  const ctx = {
    chatId: '测试', characters: [{ avatar: 'A.png' }, { avatar: 'B.png' }], characterId: 0,
    chat: [{ mes: '在海边遇到阿甲' }], chatMetadata: {}, extensionSettings: { storyGrid: { coopTurns: 2 } },
    setExtensionPrompt() {}, saveSettingsDebounced() {}, saveChat: async () => true,
    eventTypes: { MESSAGE_RECEIVED: 'received', CHAT_CHANGED: 'switch' },
    eventSource: { on: (name, fn) => { events[name] = fn; } },
  };
  const app = mount({ context: () => ctx, director: { ...director, ...overrides } });
  const state = () => replay(ctx.chat, undefined, ctx.chatMetadata);
  const changeCharacter = () => {
    ctx.characterId = 1;
    ctx.chat = [{ mes: '在山上遇到小乙' }];
    ctx.chatMetadata = {};
    events.switch();
  };
  const send = async (input, reply) => {
    ctx.chat.push({ is_user: true, mes: input });
    await globalThis.storyGridInterceptor(null, 0, null, 'normal');
    ctx.chat.push({ mes: reply, swipe_id: 0 });
    await events.received(ctx.chat.length - 1, 'normal');
    while (app.engine.settling) await tick();
  };
  return { find, ctx, app, state, send, changeCharacter };
}

test('不同角色同名聊天不能复用对方的开局推荐', async t => {
  const h = setup(t, { recommend: async ({ baseGenre }) => [1,2,3].map(i => ({
    genre: baseGenre, title: h.ctx.chat[0].mes + i, summary: '详情',
  })) });
  const title = () => h.find(e => e.className === 'sg-rec-title')?.textContent;
  h.app.map.open();
  await tick();
  assert.equal(title(), '在海边遇到阿甲1');
  h.app.map.close();
  h.changeCharacter();
  h.app.map.open();
  await tick();
  assert.equal(title(), '在山上遇到小乙1');
});

test('宿主切换同名聊天后不能将旧 Coop 表单提交到另一个角色', async t => {
  const h = setup(t);
  h.app.map.open('coop', 'roles');
  const name = h.find(e => e.tagName === 'INPUT' && e.type === 'text');
  const add = h.find(e => e.textContent === '添加角色');
  name.value = '阿甲的旧朋友';
  name.focus();
  h.changeCharacter();
  if (add.isConnected) add.click();
  await tick();
  assert.deepEqual(Object.values(h.state().coop.characters).map(c => c.name), []);
});

test('开局失败后编辑角色再试，应使用新档案重建尚未入局的事件胶囊', async t => {
  let starts = 0;
  const h = setup(t, { start: async options => {
    if (++starts === 1) throw Error('模拟开局失败');
    return director.start(options);
  } });
  await h.app.manual('coop', { type: 'add', name: '原名', rankPlan: 4, initialAffinity: 30 });
  const [id] = h.state().coop.pendingQueue;
  await assert.rejects(h.app.manual('start', { coopIds: [id] }), /模拟开局失败/);
  assert.equal(h.state().coop.capsules[id].title, '为原名寻找线索');
  await h.app.manual('coop', { type: 'edit', id, name: '新名', notes: '人物背景已改变' });
  await h.app.manual('start', { coopIds: [id] });
  assert.equal(h.state().board.nodes.watch.coop.capsule.title, '为新名寻找线索');
});

for (const input of ['我没有回应，转头和路人聊起天气。', '<本轮用户输入>…</本轮用户输入>']) {
  test('关系提问后未推进演出时不能确认关系，输入为 ' + input, async t => {
    const h = setup(t), id = 'phoe';
    const roster = applyCoopAction(emptyCoop(), { type: 'add', id, name: '菲碧', rankPlan: 4, createdAt: '2026-12-11' });
    Object.assign(roster.characters[id], {
      affinity: 90, rank: 2, locked: true, pendingTargetRank: 3,
      summaries: [1,2].map(rank => ({
        rank, summary: '已修复航标', change: '更加信任', choice: '共同守望', result: '已通航',
        openThreads: [], resolvedThreads: [],
      })),
    });
    roster.pendingQueue.push(id);
    const owner = JSON.stringify([null, 'A.png', h.ctx.chatId]);
    await h.app.manual('coop', { type: 'import', text: exportCoop(roster, owner) });
    await h.app.manual('start', { coopIds: [id] });
    await h.send('去钟楼赴约', '菲碧问我是否愿意一起守灯。');
    assert.equal(h.state().board.nodes.watch.coop.playerResponded, false);
    await h.send(input, '菲碧没有收到答复，仍在等待。');
    assert.equal(h.state().board.nodes.watch.coop.turnsPlayed, 1);
    await assert.rejects(h.app.manual('coop', { type: 'confirm', id, relationship: 'lover' }), /回应|确认/);
    assert.equal(h.state().board.nodes.watch.coop.playerResponded, false);
  });
}
