// Copy to StoryGrid/test/ and run node --test test/replay-regression.test.js.
// Offline, deterministic. The director, persistence responses and the host's
// swipe mutation are simulated. Mount, event callbacks, replay and saving are real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mount } from '../index.js';
import { notice } from '../src/dom.js';
import { append, cacheSettlement, metadata, replay } from '../src/state.js';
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

test('严格模式好感结算写盘后回读断网，保留内存的同时明确提示待核对', async t => {
  const g = await game(t);
  g.ctx.extensionSettings.storyGrid.saveVerification = 'strict';
  Object.assign(g.ctx, { characterId: 0, characters: [{name:'S', avatar:'s.png'}], getRequestHeaders: () => ({}) });
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async () => { reads++; throw Error('离线'); });
  await g.deliver('回复 A');
  assert.ok(reads);
  assert.equal(g.state().coop.characters[g.id].affinity, 4);
  assert.match(document.querySelector('#sg-notice')?.textContent ?? '', /核对|无法确认/);
});


test('路线保存期间酒馆清理回忆附录，仍按玩家原行动正常结算', async t => {
  const g = await game(t);
  const action = '我回去接应看守。';
  const wrapped = '以下是用户的本轮输入：\n<本轮用户输入>\n' + action + '\n</本轮用户输入>';
  g.user.mes = wrapped + '\n<recall>\n较早的港口记忆\n</recall>';
  let saves = 0;
  g.ctx.saveChat = async () => {
    if (++saves === 2) g.user.mes = wrapped;
    return true;
  };
  await g.deliver('看守接过绳索，一起退回港口。');
  assert.deepEqual(metadata(g.reply).ops.map(op => op.kind), ['turn', 'settle']);
  assert.equal(g.calls(), 1);
  assert.equal(g.state().coop.characters[g.id].affinity, 4);
});

test('等路线保存期间玩家确实改了行动，丢弃原回合的自动结算', async t => {
  const g = await game(t);
  let saves = 0;
  const wrap = action => '<本轮用户输入>\n' + action + '\n</本轮用户输入>';
  g.user.mes = wrap('我接应看守。');
  g.ctx.saveChat = async () => {
    if (++saves === 2) g.user.mes = wrap('我离开港口。');
    return true;
  };
  await g.deliver('看守独自撤离。');
  assert.deepEqual(metadata(g.reply).ops.map(op => op.kind), ['turn']);
  assert.equal(g.calls(), 0);
});

test('插图移动不触发重复结算；兼容旧存档同楼多版评分和后续依赖',async t=>{
  const h = await game(t);
  const a='入井。\n\n托付航灯。', b='入井。\n[igs-img:1]\n\n托付航灯。';
  await h.deliver(a);
  const ops = metadata(h.reply).ops;
  const original = ops.at(-1);
  h.reply.mes = b;
  assert.equal(h.state().revision,original.id);
  assert.equal(h.state().coop.characters[h.id].affinity,4);
  await h.deliver(b,'continue');
  assert.equal(h.calls(),1);
  const later=structuredClone(original);
  later.id='later'; later.text=b; later.result.coopAffinity[0].delta=1;
  ops.push(later);
  delete metadata(h.reply).bodyId; // Original save predates explicit version selection.
  assert.equal(h.state().revision,'later');
  assert.equal(h.state().coop.characters[h.id].affinity,1);
  h.reply.mes='[igs-img:2]\n'+a;
  assert.ok(h.state().staleSettlement?.ambiguous);
  assert.equal(h.state().revision,original.base);
  const next = { mes:'守灯人带路。', extra:{ storyGridMap:{ ops:[
    {kind:'turn',id:'follow',base:original.id,decision:verdict('stay')},
  ]}}};
  h.ctx.chat.push(next);
  assert.equal(h.state().revision,'follow');
  assert.equal(h.state().coop.characters[h.id].affinity,4);
  assert.equal(h.state().staleSettlement,null);
  assert.ok(replay(h.ctx.chat,2).staleSettlement?.ambiguous);
  h.ctx.chat.pop();
  h.reply.mes=a;
  assert.equal(h.state().revision,original.id);
  h.reply.mes='拒绝托付航灯。';
  assert.ok(h.state().staleSettlement);
});

test('只清理可核实的旧结算副本，保留其他 Swipe、孤立缓存和不同裁决', () => {
  const chat=[];
  const record = (id, text) => ({id,kind:'settle',base:'turn'+id,text,
    result:{flags:[],recap:text},settlementKey:'roster'});
  for (const id of ['exact','missing','different','otherSwipe','differentTrigger']) {
    const user={is_user:true,mes:'行动',swipe_id:0,swipes:['行动','备选'],swipe_info:[{},{}]};
    const reply={mes:'答复',swipe_id:0,swipes:['答复','备用答复'],swipe_info:[{},{}]};
    chat.push(user,reply);
    const op=record(id,reply.mes);
    if (id==='exact' || id==='differentTrigger') op.triggerId='phoebe';
    cacheSettlement(user,op);
    if (id==='missing') continue;
    if (id==='differentTrigger') op.triggerId='kate';
    if (id==='different') op.result.recap='另一份裁决';
    if (id==='otherSwipe') reply.swipe_id=1;
    append(reply,op);
    reply.swipe_id=0;
    user.swipe_info[1].extra={storyGridMap:{swipe:1,postCache:structuredClone(metadata(user).postCache)}};
  }
  const next={is_user:true,mes:'继续'};
  chat.push(next);
  const before=structuredClone(chat);
  const undo=cacheSettlement(next,record('latest','后续'),chat);
  assert.equal(metadata(chat[0]).postCache,undefined);
  assert.equal(chat[0].extra.storyGridMap.postCache,undefined);
  assert.deepEqual(chat[0].swipe_info[1],before[0].swipe_info[1]);
  assert.deepEqual(chat.slice(1,-1),before.slice(1,-1));
  assert.equal(metadata(next).postCache.id,'latest');
  undo();
  assert.deepEqual(chat.slice(0,-1),before.slice(0,-1));
});
