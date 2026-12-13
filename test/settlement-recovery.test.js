import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay, selectReplyBody } from '../src/state.js';
import { routes } from '../src/board.js';
import { DEFAULTS } from '../src/types.js';
import { detail, endingOutcome, fixture, verdict } from './fixture.js';

const tick = () => new Promise(setImmediate);
const keyResult = { recap: '船长交付了铜钥匙。', flags: [{ id: 'key', kind: 'hidden_key', text: '铜钥匙' }] };
const approach = () => verdict('skip', {
  target: 'inn', recap: '抵达驿站。', details: ['inn', 'beacon', 'cove'].map(detail),
});
function game({ postTurn = true, skip = false, save = async () => {} } = {}) {
  const ctx = { chatId: 'harbor', chat: [{ mes: '港口开场。', swipe_id: 0 }] };
  append(ctx.chat[0], { kind: 'start', id: 'start', board: fixture() });
  const posts = [], warnings = [];
  let sequence = 0, decisions = 0;
  const engine = createEngine({
    context: () => ctx, settings: () => ({ ...DEFAULTS, postTurn }),
    director: {
      decide: async () => { decisions++; if (skip) throw Error('跳过'); return approach(); },
      settleReply: (board, text, signal) => new Promise(resolve => posts.push({ board, text, signal, resolve })),
    },
    inject() {}, save, changed() {},
    onError: async () => 'skip', onStale: text => warnings.push(text),
    uid: () => 'op-' + ++sequence,
  });
  async function firstReply() {
    ctx.chat.push({ is_user: true, mes: '我前往驿站。' });
    await engine.intercept('normal');
    const reply = { mes: '船长递给我一把铜钥匙。', swipe_id: 0, swipe_info: [{}] };
    ctx.chat.push(reply);
    await engine.received(2, 'normal');
    return reply;
  }
  return { ctx, engine, posts, warnings, firstReply, state: () => replay(ctx.chat), decisions: () => decisions };
}

test('原楼原对象重新生成新正文，保留判路并按新回复结算', async () => {
  const g = game(), reply = await g.firstReply();
  g.posts[0].resolve(keyResult);
  await tick();
  await g.engine.intercept('regenerate');
  reply.mes = '这回船长没有来。';
  await g.engine.received(2, 'regenerate');
  await tick();
  assert.equal(g.posts.length, 2);
  assert.deepEqual(g.posts[1].board.flags, []);
  g.posts[1].resolve({ recap: '没有见到船长。', flags: [] });
  await tick();
  assert.equal(g.state().staleSettlement, null);
  assert.deepEqual(g.state().board.flags, []);
  assert.equal(metadata(reply).ops.filter(op => op.kind === 'turn').length, 1);
});

for (const type of ['continue','appendFinal']) test('删去续写并恢复含插件附文的原文，找回原结算 · '+type, async () => {
  const g=game(), reply=await g.firstReply();
  g.posts[0].resolve(keyResult);
  await tick();
  const first=g.state().revision;
  reply.mes+='状态栏';
  const displayed=reply.mes;
  await g.engine.intercept('continue');
  reply.mes+='我把钥匙交还船长。';
  await g.engine.received(2,type);
  await tick();
  g.posts[1].resolve({flags:[],recap:'归还钥匙。'});
  await tick();
  const continued=reply.mes;
  reply.mes=displayed;
  selectReplyBody(reply,continued);
  assert.equal(replay(structuredClone(g.ctx.chat)).revision,first);
  assert.equal(g.state().staleSettlement,null);
});

test('续写后结算失败，重新载入仍可重算，不恢复旧结果', async () => {
  let saved;
  const g = game({save:async()=>{saved=structuredClone(g.ctx.chat);}});
  const reply = await g.firstReply();
  g.posts[0].resolve(keyResult);
  await tick();
  await g.engine.intercept('continue');
  reply.mes+='但那只是个梦。';
  await g.engine.received(2,'continue');
  await tick();
  g.posts[1].resolve({});
  await tick();
  assert.equal(replay(saved).staleSettlement?.index,2);
});

test('续写完整正文重新结算，两次续写不重复位移且不会残留旧钥匙', async () => {
  const g = game(), reply = await g.firstReply();
  g.posts[0].resolve(keyResult);
  await tick();
  assert.deepEqual(routes(g.state().board).map(e => e.to), ['beacon', 'cove']);

  await g.engine.intercept('continue');
  reply.mes += '\n我谢过船长，把钥匙收入衣袋。';
  await g.engine.received(2, 'continue');
  await tick();
  assert.equal(g.posts.length, 2);
  assert.equal(g.posts[1].text, reply.mes);
  assert.deepEqual(g.posts[1].board.flags, [], '新结算从原位移后的棋盘开始，不夹带旧结算');
  g.posts[1].resolve(keyResult);
  await tick();
  assert.deepEqual(g.state().board.flags.map(f => f.id), ['key']);
  assert.equal(g.state().staleSettlement, null);

  await g.engine.intercept('continue');
  reply.mes += '\n钥匙随后落入海中，再也找不回来了。';
  await g.engine.received(2, 'continue');
  await tick();
  assert.equal(g.posts.length, 3);
  g.posts[2].resolve({ recap: '钥匙落海。', flags: [] });
  await tick();
  assert.deepEqual(g.state().board.flags, []);
  assert.deepEqual(routes(g.state().board).map(e => e.to), ['beacon']);
  assert.equal(g.state().board.currentNodeId, 'inn');
  assert.equal(metadata(reply).ops.filter(op => op.kind === 'turn').length, 1);
  assert.equal(g.decisions(), 1);
  await g.engine.received(2, 'continue');
  assert.equal(g.posts.length, 3, '重复完成事件不会再次结算');
});

test('续写中止原楼尚在途的结算，旧结果晚到也不能覆盖完整正文', async () => {
  const g = game(), reply = await g.firstReply();
  await g.engine.intercept('continue');
  assert.equal(g.posts[0].signal.aborted, true);
  reply.mes += '\n我没有接下钥匙。';
  await g.engine.received(2, 'continue');
  await tick();
  assert.equal(g.posts.length, 2);
  g.posts[0].resolve(keyResult);
  g.posts[1].resolve({ recap: '拒绝了钥匙。', flags: [] });
  await tick();
  assert.deepEqual(g.state().board.flags, []);
  assert.equal(metadata(reply).ops.filter(op => op.kind === 'settle').length, 1);
  assert.equal(metadata(reply).ops.at(-1).text, reply.mes);
});

test('续写失败仅收到生成结束事件时解除等待，不接受迟到正文', async t => {
  for (const stream of [false, true]) await t.test(stream ? '流式报错' : '未收到正文', async () => {
    const g = game(), reply = await g.firstReply();
    g.posts[0].resolve(keyResult);
    await tick();
    reply.mes = '船长拒绝了我的请求。';
    selectReplyBody(reply);
    await g.engine.intercept('continue');
    assert.equal(g.engine.settlingReply(reply), true);
    if (stream) g.ctx.streamingProcessor = { messageId: 2, isFinished: true, isStopped: true };
    g.engine.generationEnded();
    assert.equal(g.engine.settlingReply(reply), false);
    assert.equal(g.state().staleSettlement?.index, 2);
    g.ctx.streamingProcessor = null;
    await g.engine.received(2, 'continue');
    await tick();
    assert.equal(g.posts.length, 1);
  });
});

test('流式先结束再收楼、非流式 appendFinal 后结束，均保留一次后台结算', async t => {
  for (const type of ['continue', 'appendFinal']) await t.test(type, async () => {
    const g = game(), reply = await g.firstReply();
    g.posts[0].resolve(keyResult);
    await tick();
    reply.mes = '船长向我道歉。';
    await g.engine.intercept('continue');
    reply.mes += '他找不到钥匙了。';
    if (type === 'continue') {
      g.ctx.streamingProcessor = { messageId: 2, isFinished: true, isStopped: false };
      g.engine.generationEnded();
      await tick();
    }
    await g.engine.received(2, type);
    g.engine.generationEnded();
    await tick();
    assert.equal(g.posts.length, 2);
    assert.equal(g.posts[1].signal.aborted, false);
    assert.equal(g.engine.settlingReply(reply), true);
    g.posts[1].resolve({ flags: [], recap: reply.mes });
    await tick();
    assert.equal(g.state().staleSettlement, null);
    assert.equal(g.engine.settlingReply(reply), false);
    assert.equal(metadata(reply).ops.filter(op => op.kind === 'turn').length, 1);
  });
});

test('只有尾楼仍属于原回合时才接受续写结算，切换分支或附加操作均丢弃结果', async t => {
  for (const change of ['chat', 'swipe', 'start', 'undo']) await t.test(change, async () => {
    const g = game(), reply = await g.firstReply();
    g.posts[0].resolve(keyResult);
    await tick();
    await g.engine.intercept('continue');
    reply.mes += '\n我走向门外。';
    await g.engine.received(2, 'continue');
    await tick();
    assert.equal(g.posts.length, 2);
    if (change === 'chat') g.ctx.chatId = 'other';
    if (change === 'swipe') reply.swipe_id = 1;
    if (change === 'start') append(reply, { kind: 'start', id: 'new', base: g.state().revision, board: fixture() });
    if (change === 'undo') append(reply, { kind: 'undo', id: 'undo', base: g.state().revision });
    g.posts[1].resolve(keyResult);
    await tick();
    reply.swipe_id = 0;
    assert.equal(metadata(reply).ops.filter(op => op.kind === 'settle').length, 1);
  });
});

test('尾楼开启新章后续写，不会拿旧回合给新章节补结算', async () => {
  const g = game(), reply = await g.firstReply();
  g.posts[0].resolve(keyResult);
  await tick();
  const next = fixture(); next.id = 'next-chapter';
  append(reply, { kind: 'start', id: 'new', base: g.state().revision, board: next });
  await g.engine.intercept('continue');
  reply.mes += '\n新的风暴在远方酝酿。';
  await g.engine.received(2, 'continue');
  await tick();
  assert.equal(g.posts.length, 1);
  assert.equal(g.state().staleSettlement?.index, 2, '已有后续操作的旧正文发生实质变化时明确暂停，不把旧回合结算写进新章');
  assert.equal(metadata(reply).ops.at(-1).id, 'new', '新章原记录保留，恢复旧正文即可重新接上');
});

test('先修改已承载后续操作的末楼再续写，仍保护后续记录', async t => {
  for (const op of [
    { kind: 'start', board: { ...fixture(), id: 'second' } },
    { kind: 'undo' },
    { kind: 'turn', decision: verdict('stay') },
  ]) await t.test(op.kind, async () => {
    const g = game(), reply = await g.firstReply(), original = reply.mes;
    g.posts[0].resolve(keyResult);
    await tick();
    append(reply, { ...op, id: 'later', base: g.state().revision });
    assert.equal(g.state().revision, 'later');
    reply.mes = '船长没有带钥匙。';
    selectReplyBody(reply);
    assert.equal(g.state().staleSettlement?.index, 2);
    await g.engine.intercept('continue');
    reply.mes += '我转身离去。';
    await g.engine.received(2, 'continue');
    await tick();
    assert.equal(g.posts.length, 1);
    assert.equal(g.state().staleSettlement?.index, 2);
    reply.mes = original;
    selectReplyBody(reply);
    assert.equal(g.state().revision, 'later');
  });
});

test('改回更早的已结算正文后续写，不能越过同楼已有的新章', async () => {
  const g = game(), reply = await g.firstReply(), original = reply.mes;
  g.posts[0].resolve(keyResult);
  await tick();
  await g.engine.intercept('continue');
  reply.mes += '我收下钥匙。';
  const extended = reply.mes;
  await g.engine.received(2, 'continue');
  await tick();
  g.posts[1].resolve(keyResult);
  await tick();
  append(reply, { kind: 'start', id: 'later', base: g.state().revision, board: fixture() });
  reply.mes = original;
  selectReplyBody(reply);
  assert.equal(g.state().staleSettlement, null, '原文对应早先的有效结算');
  await g.engine.intercept('continue');
  reply.mes += '我把钥匙交还船长。';
  await g.engine.received(2, 'continue');
  await tick();
  assert.equal(g.posts.length, 2, '不为已开启新章的楼层发起结算');
  reply.mes = extended;
  selectReplyBody(reply);
  assert.equal(g.state().revision, 'later');
});

test('纯换行格式和行尾空白变化复用原结算，不再请求模型', async () => {
  const g = game(), reply = await g.firstReply();
  reply.mes += '\n我将它握在掌心。';
  selectReplyBody(reply);
  // The first outstanding result belongs to the old text; generate the full-text settlement.
  g.posts[0].resolve(keyResult);
  await tick();
  await g.engine.intercept('continue');
  await g.engine.received(2, 'continue');
  await tick();
  assert.equal(g.posts.length, 2);
  g.posts[1].resolve(keyResult);
  await tick();
  const revision = g.state().revision;
  await g.engine.intercept('continue');
  reply.mes = '  ' + reply.mes.replaceAll('\n', ' \r\n') + ' \r\n';
  await g.engine.received(2, 'continue');
  await tick();
  assert.equal(g.posts.length, 2);
  assert.equal(g.state().revision, revision);
  assert.deepEqual(g.state().board.flags.map(f => f.id), ['key']);
});

test('跳过裁判和关闭楼后结算的回合在续写时不追加请求或位移', async () => {
  for (const options of [{ postTurn: false }, { skip: true }]) {
    const g = game(options), reply = await g.firstReply();
    const count = metadata(reply).ops?.length ?? 0;
    await g.engine.intercept('continue');
    reply.mes += '\n我继续等候。';
    await g.engine.received(2, 'continue');
    await tick();
    assert.equal(g.posts.length, 0);
    assert.equal(metadata(reply).ops?.length ?? 0, count);
    assert.equal(g.decisions(), 1);
  }
});

function history() {
  const chat = [{ mes: '开局。' }, { is_user: true, mes: '去驿站。' },
    { mes: '船长给了我钥匙。\n我收下它。', swipe_id: 0 },
    { is_user: true, mes: '去沉船。' }, { mes: '抵达密约之地。', swipe_id: 0 }];
  append(chat[0], { kind: 'start', id: 'start', board: fixture() });
  append(chat[2], { kind: 'turn', id: 'turn', base: 'start', decision: approach() });
  append(chat[2], { kind: 'settle', id: 'settle', base: 'turn', text: chat[2].mes, result: keyResult });
  append(chat[4], { kind: 'turn', id: 'ending', base: 'settle',
    decision: verdict('align', { target: 'cove', recap: '用钥匙进入沉船。', outcome: endingOutcome() }) });
  const next = fixture(); next.id = 'next-chapter';
  append(chat[4], { kind: 'start', id: 'next', base: 'ending', board: next });
  return chat;
}

test('历史回复仅整理CRLF与边缘空白时，钥匙和后续新章完整重放', () => {
  const chat = history();
  chat[2].mes = '\n' + chat[2].mes.replaceAll('\n', ' \r\n') + ' \n';
  const state = replay(chat);
  assert.equal(state.revision, 'next');
  assert.equal(state.board.id, 'next-chapter');
  assert.equal(state.staleSettlement, null);
});

test('实质改写历史正文明确暂停依赖链，恢复原文即可找回后续新章', () => {
  const chat = history(), original = chat[2].mes;
  chat[2].mes = '船长拒绝交出钥匙。';
  const state = replay(chat);
  assert.equal(state.staleSettlement?.index, 2);
  assert.equal(state.staleSettlement?.base, 'turn');
  assert.equal(state.revision, 'turn');
  assert.equal(state.board.currentNodeId, 'inn');
  assert.deepEqual(state.board.flags, []);
  assert.equal(metadata(chat[4]).ops.at(-1).id, 'next');
  chat[2].mes = original;
  assert.equal(replay(chat).board.id, 'next-chapter');
  assert.equal(replay(chat).staleSettlement, null);
});

test('过期结算时不判路或复用旧receipt，明确开启新章才恢复棋盘操作', async () => {
  const g = game(), reply = await g.firstReply();
  g.posts[0].resolve(keyResult);
  await tick();
  reply.mes = '船长拒绝交出钥匙。';
  selectReplyBody(reply);
  g.ctx.chat.push({ is_user: true, mes: '我向门口走去。' });
  await g.engine.intercept('normal');
  assert.equal(g.decisions(), 1);
  assert.equal(g.warnings.length, 1);
  assert.equal(metadata(g.ctx.chat.at(-1)).receipt, undefined);
  const next = fixture(); next.id = 'explicit-new-chapter';
  append(g.ctx.chat.at(-1), { kind: 'start', id: 'fresh', base: g.state().revision, board: next });
  assert.equal(g.state().staleSettlement, null);
  assert.equal(g.state().board.id, 'explicit-new-chapter');
  assert.equal(metadata(reply).ops.length, 2, '旧记录仍完整保留');
});
