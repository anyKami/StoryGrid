import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/interceptor.js';
import { append, metadata, replay } from '../src/state.js';
import { DEFAULTS } from '../src/types.js';
import { fixture, advance } from './fixture.js';

test('流式错误发出的接收事件不能把空正文或占位楼提交为位移', async t => {
  for (const body of ['', '   ', '...', '…', undefined, null]) await t.test(String(body), async () => {
    const ctx = { chatId: 'harbor', chat: [{ mes: '开场。' }, { is_user: true, mes: '去钟楼。' }] };
    append(ctx.chat[0], { kind: 'start', id: 'start', board: fixture() });
    let saves = 0, postCalls = 0, decisions = 0, sequence = 0;
    const engine = createEngine({
      context: () => ctx, settings: () => DEFAULTS,
      director: {
        decide: async () => { decisions++; return advance(); },
        settleReply: async () => { postCalls++; return { recap: '抵达钟楼。', flags: [] }; },
      },
      inject() {}, save: async () => { saves++; }, changed() {}, onError: async () => 'skip',
      uid: () => 'op-' + ++sequence,
    });
    await engine.intercept('normal');
    // SillyTavern's onErrorStreaming emits MESSAGE_RECEIVED(normal) even for its placeholder.
    ctx.chat.push({ mes: body, swipe_id: 0, swipe_info: [{}] });
    await engine.received(2, 'normal');
    assert.equal(replay(ctx.chat).board.currentNodeId, 'dock');
    assert.equal(metadata(ctx.chat[2]).turn, undefined);
    assert.equal(metadata(ctx.chat[2]).ops, undefined);
    assert.equal(saves, 1, '只保存发前receipt，不把失败回复落为棋盘操作');
    assert.equal(postCalls, 0);

    ctx.chat.pop();
    engine.reset();
    await engine.intercept('regenerate');
    ctx.chat.push({ mes: '我登上钟楼，向守卫出示信件。', swipe_id: 0, swipe_info: [{}] });
    await engine.received(2, 'regenerate');
    await new Promise(setImmediate);
    assert.equal(replay(ctx.chat).board.currentNodeId, 'watch');
    assert.equal(metadata(ctx.chat[2]).ops.filter(op => op.kind === 'turn').length, 1);
    assert.equal(decisions, 1, '重试正文复用同一个发前裁决');
    assert.equal(postCalls, 1);
  });
});

test('宿主流读取失败时即使已有半段正文也不提交，成功流和非流回复仍正常提交', async () => {
  for (const [stream, moves] of [
    [{ messageId: 2, isStopped: true, isFinished: false }, false],
    [{ messageId: 2, isStopped: false, isFinished: false }, false],
    [{ messageId: 2, isStopped: false, isFinished: true, abortController: { signal: { aborted: true } } }, false],
    [{ messageId: 2, isStopped: false, isFinished: true }, true],
    [null, true],
  ]) {
    const ctx = { chatId: 'harbor', chat: [{ mes: '开场。' }, { is_user: true, mes: '去钟楼。' }], streamingProcessor: stream };
    append(ctx.chat[0], { kind: 'start', id: 'start', board: fixture() });
    const engine = createEngine({
      context: () => ctx, settings: () => ({ ...DEFAULTS, postTurn: false }),
      director: { decide: async () => advance() }, inject() {}, save: async () => {},
      changed() {}, onError: async () => 'skip', uid: () => 'move',
    });
    await engine.intercept('normal');
    ctx.chat.push({ mes: '我刚踏上钟楼的第一层台阶，', swipe_id: 0 });
    await engine.received(2, 'normal');
    assert.equal(replay(ctx.chat).board.currentNodeId, moves ? 'watch' : 'dock');
  }
});

test('失败的半段正文通过续写补完后，原发前裁决首次提交一次', async () => {
  const ctx = { chatId: 'harbor', chat: [{ mes: '开场。' }, { is_user: true, mes: '去钟楼。' }],
    streamingProcessor: { messageId: 2, isStopped: true, isFinished: false } };
  append(ctx.chat[0], { kind: 'start', id: 'start', board: fixture() });
  let decisions = 0, settlements = 0, sequence = 0;
  const engine = createEngine({
    context: () => ctx, settings: () => DEFAULTS,
    director: {
      decide: async () => { decisions++; return advance(); },
      settleReply: async () => { settlements++; return { recap: '登上钟楼。', flags: [] }; },
    },
    inject() {}, save: async () => {}, changed() {}, onError: async () => 'skip',
    uid: () => 'op-' + ++sequence,
  });
  await engine.intercept('normal');
  const reply = { mes: '我刚踏上台阶，', swipe_id: 0 };
  ctx.chat.push(reply);
  await engine.received(2, 'normal');
  assert.equal(replay(ctx.chat).board.currentNodeId, 'dock');
  assert.equal(metadata(reply).turn, undefined);

  await engine.intercept('continue');
  reply.mes += '便看见守卫迎面走来，接过了我的信。';
  ctx.streamingProcessor = { messageId: 2, isStopped: false, isFinished: true };
  await engine.received(2, 'continue');
  await new Promise(setImmediate);
  assert.equal(replay(ctx.chat).board.currentNodeId, 'watch');
  assert.equal(metadata(reply).ops.filter(op => op.kind === 'turn').length, 1);
  assert.equal(decisions, 1);
  assert.equal(settlements, 1);
  await engine.received(2, 'continue');
  assert.equal(metadata(reply).ops.filter(op => op.kind === 'turn').length, 1);
  assert.equal(settlements, 1);
});

test('读取正文偏好时切换聊天，不得写回原楼或注入新聊天', async () => {
  const user = { is_user:true, mes:'上楼' };
  const ctx = { chatId:'old', chat:[{mes:'开场'}, user] };
  append(ctx.chat[0], {kind:'start', id:'start', board:fixture()});
  let injected = '', reads = 0;
  ctx.loadWorldInfo = async () => {
    reads++;
    ctx.chatId = 'new';
    return {entries:{}};
  };
  const engine = createEngine({
    context: () => ctx, settings: () => DEFAULTS, director: {decide:async () => advance()},
    inject: value => { injected = value; }, save: async () => {}, changed() {}, uid: () => 'move',
  });
  await engine.intercept('normal');
  assert.equal(reads, 1);
  assert.equal(injected, '');
  assert.equal(metadata(user).receipt, undefined);
});

test('新正文读取启用的连续叙事偏好，旧回执原样重用', async () => {
  const user = { is_user:true, mes:'上楼' };
  const ctx = { chatId:'dock', chat:[{mes:'开场'}, user] };
  append(ctx.chat[0], {kind:'start', id:'start', board:fixture()});
  let injected = '', reads = 0;
  ctx.loadWorldInfo = async () => ({entries:[
    {comment:'[sg_prose_continuity]', disable:false, content:'用环境声转场'+ ++reads},
    {comment:'[sg_prose_focus]', disable:false, content:'细写风声'+ reads},
  ]});
  const engine = createEngine({
    context: () => ctx, settings: () => DEFAULTS, director: {decide:async () => advance()},
    inject: value => { injected = value; }, save: async () => {}, changed() {}, uid: () => 'move',
  });
  await engine.intercept('normal');
  const first = injected;
  assert.match(first, /用环境声转场1/);
  assert.match(first, /细写风声1/);
  await engine.intercept('normal');
  assert.equal(injected, first);
  assert.equal(reads, 1);
});
