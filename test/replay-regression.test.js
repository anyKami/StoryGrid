// Copy to StoryGrid/test/ and run node --test test/replay-regression.test.js.
// Offline, deterministic. The director, persistence responses and the host's
// swipe mutation are simulated. Mount, event callbacks, replay and saving are real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../index.js';
import { notice } from '../src/dom.js';
import { metadata, replay } from '../src/state.js';
import { installDOM } from './dom-fixture.js';
import { fixture, verdict } from './fixture.js';

async function game(t, { idle = false, score = true } = {}) {
  installDOM(t);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const handlers = {};
  const ctx = {
    chatId: 'local-test', chatMetadata: {}, chat: [{ mes: '开场' }],
    extensionSettings: { storyGrid: { coopIdleSettlement: idle, postTurn: true } },
    eventTypes: { MESSAGE_RECEIVED: 'receive', MESSAGE_SWIPED: 'swipe' },
    eventSource: { on: (name, fn) => { handlers[name] = fn; } },
    setExtensionPrompt() {}, saveSettingsDebounced() {}, saveChat: async () => true,
  };
  let calls = 0;
  function judge(coop) {
    calls++;
    return { coopAffinity: score ? Object.keys(coop.characters).map(id => ({id, delta: 4, reason: '合作'})) : [] };
  }
  const app = mount({ context: () => ctx, director: {
    start: async () => fixture(),
    decide: async () => verdict('stay'),
    settleIdle: async coop => judge(coop),
    settleReply: async (_board, _text, _signal, coop) => ({
      flags: [{id: 'lamp', kind: 'clue', text: '航灯'}], recap: '共同修灯', ...judge(coop),
    }),
  }});
  t.after(() => {
    clearTimeout(notice.timer);
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const state = () => replay(ctx.chat, undefined, ctx.chatMetadata);
  await app.manual('coop', { type: 'add', name: '守灯人', rankPlan: 4, initialAffinity: 0 });
  const [id] = Object.keys(state().coop.characters);
  if (!idle) await app.manual('start');
  const user = { is_user: true, mes: '同行' };
  ctx.chat.push(user);
  const reply = { mes: '', swipe_id: 0, swipes: [], swipe_info: [{}] };
  async function deliver(text, type = 'normal') {
    if (type === 'swipe') {
      reply.swipe_id++;
      reply.swipe_info.push({});
      reply.extra = {};
      handlers.swipe();
    }
    await globalThis.storyGridInterceptor(null, 0, null, type);
    reply.mes = reply.swipes[reply.swipe_id] = text;
    if (type === 'normal') ctx.chat.push(reply);
    await handlers.receive(2, type === 'continue' ? 'appendFinal' : type);
    while (app.engine.settling) await new Promise(setImmediate);
  }
  function select(index) {
    reply.swipe_id = index;
    reply.mes = reply.swipes[index];
    reply.extra = structuredClone(reply.swipe_info[index].extra);
    handlers.swipe();
  }
  return { ctx, app, user, reply, state, id, deliver, select, calls: () => calls,
    remove: () => app.manual('coop', {type: 'delete', id}) };
}

for (const idle of [false, true]) {
  test((idle ? '章间闲聊' : '主线') + ' 在 B 删角，再删除 B，A 的历史结算仍可回放', async t => {
    const g = await game(t, {idle});
    await g.deliver('回复 A');
    await g.deliver('回复 B', 'swipe');
    assert.equal(g.state().coop.characters[g.id].affinity, 4);
    await g.remove();
    g.select(0);
    assert.equal(g.state().coop.characters[g.id], undefined, '仅切回 A 时正常');
    g.select(1);
    // Retain A at index 0. No earlier entry shifts and no StoryGrid data is edited.
    g.reply.swipes.splice(1, 1);
    g.reply.swipe_info.splice(1, 1);
    g.select(0);
    const restored = replay(JSON.parse(JSON.stringify(g.ctx.chat)), undefined, structuredClone(g.ctx.chatMetadata));
    assert.equal(restored.coop.characters[g.id], undefined);
    await g.app.manual('start');
  });
}

test('在 A 删角后生成同文 B，按有效名单结算并保留主线线索', async t => {
  const g = await game(t);
  await g.deliver('回复 A');
  await g.remove();
  await g.deliver('回复 A', 'swipe');
  assert.deepEqual(metadata(g.reply).ops.map(op => op.kind), ['turn', 'settle']);
  assert.ok(g.state().board.flags.some(f => f.id === 'lamp'));
  assert.equal(g.state().coop.characters[g.id], undefined);
});

test('不改名单时同文 Swipe 仍复用结算', async t => {
  const g = await game(t);
  await g.deliver('回复 A');
  await g.deliver('回复 A', 'swipe');
  assert.equal(g.calls(), 1);
  assert.equal(g.state().coop.characters[g.id].affinity, 4);
});

for (const suffix of [' ', '\r\n', '。']) {
  test('章间续写只记一笔好感，追加 ' + JSON.stringify(suffix), async t => {
    const g = await game(t, { idle: true });
    await g.deliver('回复 A');
    await g.deliver('回复 A' + suffix, 'continue');
    const c = g.state().coop.characters[g.id];
    assert.equal(c.affinity, 4);
    assert.equal(c.affinityLog.length, 1);
    assert.equal(g.calls(), suffix.trim() ? 2 : 1);
  });
}

test('普通结算的 saveChat 明确返回 false 时不保留假线索或缓存', async t => {
  const g = await game(t, { score: false });
  let saves = 0;
  g.ctx.saveChat = async () => ++saves !== 3; // receipt, turn, settle
  await g.deliver('回复 A');
  assert.equal(saves, 3);
  assert.deepEqual(metadata(g.reply).ops.map(op => op.kind), ['turn']);
  assert.equal(metadata(g.user).postCache, undefined);
  assert.ok(!g.state().board.flags.some(f => f.id === 'lamp'));
});

test('好感结算写盘后回读断网，保留内存的同时明确提示待核对', async t => {
  const g = await game(t);
  Object.assign(g.ctx, { characterId: 0, characters: [{name:'S', avatar:'s.png'}], getRequestHeaders: () => ({}) });
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async () => { reads++; throw Error('离线'); });
  await g.deliver('回复 A');
  assert.ok(reads);
  assert.equal(g.state().coop.characters[g.id].affinity, 4);
  assert.match(document.querySelector('#sg-notice')?.textContent ?? '', /核对|无法确认/);
});
