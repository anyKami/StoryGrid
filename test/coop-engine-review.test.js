import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector } from '../src/director.js';
import { createEngine } from '../src/interceptor.js';
import { append, cacheSettlement, metadata, replay, writeMetadata } from '../src/state.js';
import { generateChapterSkeleton } from '../src/mapgen.js';
import { DEFAULTS } from '../src/types.js';
import { advance, fixture, verdict } from './fixture.js';

const tick = () => new Promise(setImmediate);
const capsule = { title:'航灯', form:'合作', coreIssue:'灯具损坏', growthGoal:'共同承担责任',
  promptDirection:'检查航灯', boonIdea:'通行许可', requiresRelationship:false, beatPlan:['检查航灯','交接钥匙'] };

function game({ event = false, postTurn = true, affinity = [], saveVerification = 'smart' } = {}) {
  const ctx = { chatId:'port', chat:[{ mes:'开场' }] };
  const add = { type:'add', id:'phoebe', name:'菲碧', rankPlan:4, initialAffinity:event ? 30 : 12, createdAt:'2026-12-09' };
  append(ctx.chat[0], { kind:'coop', id:'roster', base:null, action:add });
  const board = fixture();
  if (event) {
    const slot = { characterId:add.id, characterName:add.name, targetRank:1, capsuleId:'lamp', totalTurns:2, capsule };
    const map = generateChapterSkeleton({ layers:4, width:5, seed:8, coopSlots:[slot] });
    Object.assign(board.nodes.watch, { type:'coop', coop:Object.values(map.nodes).find(n => n.coop).coop });
  }
  append(ctx.chat[0], { kind:'start', id:'chapter', board });
  const prefs = { ...DEFAULTS, postTurn, saveVerification };
  const verified = [], settled = [], errors = [];
  let seq = 0;
  const engine = createEngine({
    context: () => ctx, settings: () => prefs,
    director: {
      decide: async b => b.currentNodeId === 'dock' ? advance() : verdict('stay'),
      settleReply: async (_board, text, _signal, coop, options) => {
        settled.push({ text, coop, options });
        return { recap:text, flags:[], coopAffinity:affinity,
          ...(event && { coopEvent:{ progressed:true, completed:false } }) };
      },
    },
    inject() {}, changed() {}, save: async () => {}, uid: () => 'op' + ++seq,
    onError: async error => { errors.push(error); return 'skip'; },
    onSettlementError: error => errors.push(error),
    persistSettlement: async (_ctx, reply, _index, op, user, entry) => {
      verified.push(op.kind);
      append(reply, op);
      if (entry) writeMetadata(reply, { turn:entry });
      if (user) cacheSettlement(user, op);
    },
  });
  async function turn(input) {
    const user = { is_user:true, mes:input };
    ctx.chat.push(user);
    await engine.intercept();
    const reply = { mes:'菲碧看过航灯。', swipe_id:0 };
    ctx.chat.push(reply);
    await engine.received(ctx.chat.length - 1);
    await tick();
    assert.deepEqual(errors, []);
    return reply;
  }
  return { ctx, prefs, engine, verified, settled, turn, errors };
}

test('智能节省：羁绊入场保留判路，格内互动固定留格，楼后一次核对演出与好感', async () => {
  const g = game({ event: true });
  const prompts = [], errors = [];
  const director = createDirector(() => g.ctx, () => g.prefs, async (_ctx, _prefs, p) => {
    prompts.push(p);
    return { recap: '菲碧聊起修灯的往事。', flags: [],
      coopAffinity: [{ id: 'phoebe', delta: 1, reason: '耐心倾听' }],
      coopEvent: { progressed: false, completed: false } };
  });
  const { board } = replay(g.ctx.chat);
  assert.equal(director.localTurn(board, '走向航灯', board.edges[0]), null);
  await g.turn('我走向航灯。');
  const engine = createEngine({
    context: () => g.ctx, settings: () => g.prefs, director, changed() {}, inject() {}, save: async () => {},
    onError: assert.fail, onSettlementError: e => errors.push(e),
  });
  const player = { is_user: true, mes: '先说说上次修灯的事。' };
  g.ctx.chat.push(player);
  await engine.intercept();
  assert.equal(prompts.length, 0);
  assert.equal(metadata(player).receipt.op.decision.route, 'stay');
  assert.match(metadata(player).receipt.prompt, /交接钥匙/);
  g.ctx.chat.push({ mes: '菲碧聊起修灯的往事。' });
  await engine.received(g.ctx.chat.length - 1);
  await tick();
  assert.deepEqual(errors, []);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /coopEvent/);
  assert.match(prompts[0], /coopAffinity/);
  const result = replay(g.ctx.chat);
  assert.equal(result.board.currentNodeId, 'watch');
  assert.equal(result.board.nodes.watch.coop.turnsPlayed, 1);
  const { affinity, affinityLog } = result.coop.characters.phoebe;
  assert.equal(affinity, 30); // Pending rank freezes the actual value until archive.
  assert.equal(affinityLog.at(-1).proposed, 1);
  assert.equal(affinityLog.at(-1).frozen, true);
});

test('严格模式核对普通位移和非零好感，零分结算照常缓存', async () => {
  for (const affinity of [[], [{ id:'phoebe', delta:0, reason:'无互动' }], [{ id:'phoebe', delta:-1, reason:'拒绝交接' }]]) {
    const g = game({ affinity, saveVerification:'strict' });
    const reply = await g.turn('我去钟楼');
    assert.deepEqual(g.verified, affinity[0]?.delta ? ['turn', 'settle'] : ['turn']);
    assert.deepEqual(metadata(reply).ops.map(op => op.kind), ['turn', 'settle']);
    assert.equal(metadata(g.ctx.chat[1]).postCache.text, reply.mes);
    assert.equal(g.settled[0].options.playerInput, '我去钟楼');
    assert.equal(replay(g.ctx.chat).coop.characters.phoebe.affinity, 12 + (affinity[0]?.delta ?? 0));
  }
});

test('严格模式关闭普通楼后结算，踏入与留在羁绊格仍强核对，续写等待期间持续报告结算中', async () => {
  const g = game({ event:true, postTurn:false, saveVerification:'strict' });
  await g.turn('我去钟楼');
  const reply = await g.turn('我接过钥匙。');
  assert.deepEqual(g.verified, ['turn','settle','turn','settle']);
  await g.engine.intercept('continue');
  assert.equal(g.engine.settlingReply(reply), true);
  reply.mes += '我们回头检查了灯座。';
  await g.engine.received(g.ctx.chat.length - 1, 'appendFinal');
  await tick();
  assert.deepEqual(g.errors, []);
  assert.equal(g.engine.settlingReply(reply), false);
  assert.equal(g.settled.at(-1).text, reply.mes);
  assert.equal(g.settled.at(-1).options.playerInput, '我接过钥匙。');
  assert.deepEqual(g.verified, ['turn','settle','turn','settle','settle']);
});

test('旧楼消息级角色维护跟在结算之后，继续生成可重算改写正文', async () => {
  const g = game();
  const reply = await g.turn('我去钟楼');
  append(reply, { kind:'coop', id:'old-edit', base:replay(g.ctx.chat).revision,
    action:{ type:'edit', id:'phoebe', name:'菲比' } });
  await g.engine.intercept('continue');
  assert.equal(g.engine.settlingReply(reply), true);
  reply.mes += '我们约定明天回来。';
  await g.engine.received(g.ctx.chat.length - 1, 'continue');
  await tick();
  assert.equal(g.settled.at(-1).text, reply.mes);
  assert.deepEqual(g.errors, []);
  assert.equal(replay(g.ctx.chat).staleSettlement, null);
});

test('旧档末楼在首次结算前编辑过角色，之后开启楼后结算并续写仍能补齐', async () => {
  const g = game({ postTurn:false });
  const reply = await g.turn('我去钟楼');
  assert.equal(g.settled.length, 0);
  append(reply, { kind:'coop', id:'old-edit', base:replay(g.ctx.chat).revision,
    action:{ type:'edit', id:'phoebe', name:'菲比' } });
  g.prefs.postTurn = true;
  await g.engine.intercept('continue');
  reply.mes += '她给我看了灯上的旧刻痕。';
  await g.engine.received(g.ctx.chat.length - 1, 'continue');
  await tick();
  assert.deepEqual(g.errors, []);
  assert.equal(g.settled[0].text, reply.mes);
  const state = replay(g.ctx.chat);
  assert.equal(state.revision, metadata(reply).ops.at(-1).id);
  assert.equal(state.coop.characters.phoebe.name, '菲比');
});
