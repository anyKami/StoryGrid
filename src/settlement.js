import { collectMemories } from './echoes.js';
import { verifyEcho } from './echo-routes.js';
import { canOpenHere, playedOpening } from './coop-opening.js';
import { earned, hasCoreRuling } from './achievements.js';
import { outgoing, readyEntry, routes } from './board.js';
import { applyAffinity } from './coop-model.js';
import { check, OUTCOMES, string } from './types.js';
import { playerAction, previousAffinityContext, samePlayerAction } from './director.js';
import { beforeTurn, metadata, replay, stripIllustrations } from './state.js';
import { eventFacts, settleBoard, transition } from './transitions.js';

// Trust the committed user input only after the character has posed their question.
export function withPlayerResponse(result, board, user, turn) {
  const event = board.nodes[board.currentNodeId]?.coop;
  if (!event || event.status !== 'active') return result;
  const trusted = board.standaloneCoop ? eventFacts(result) : { ...result };
  delete trusted.coopPlayerResponded;
  const raw = typeof user?.mes === 'string' ? user.mes.trim() : '';
  // Ignore wrappers and appended directives, including an empty action inside a wrapper.
  const wrapped = /^(?:以下是用户的本轮输入[：:]\s*)?<本轮用户输入>([\s\S]*?)<\/本轮用户输入>/.exec(raw);
  const input = wrapped ? wrapped[1].split(/^>\s*\*\*本轮指令\*\*\s*$/m, 1)[0].trim() : raw;
  if (turn?.decision?.route === 'stay' && user?.is_user && !user.is_system &&
      result.coopEvent?.progressed === true && !/^[.…。\s]*$/u.test(input) &&
      event.turnsPlayed >= event.totalTurns - 1)
    trusted.coopPlayerResponded = true;
  return trusted;
}

// A movement revision is shared by swipes, but not necessarily their roster
// or event. The event plan is immutable within the same turn and capsule.
export function settlementKey({ rosterRevision, coop, sideFloors, revision }, board, chat = []) {
  const roles = Object.keys(coop.characters).sort().map(id => {
    const c = coop.characters[id];
    return [id, c.affinity, c.locked, c.rank, c.rankPlan];
  });
  const event = board?.nodes[board.currentNodeId]?.coop;
  // Two swipes of the same turn can have different manual beat plans under the same point IDs.
  const planRevision = board?.chapterPlan?.beats && revision;
  if (!roles.length && !rosterRevision && !event && !planRevision) return null;
  return JSON.stringify([rosterRevision, roles, roles.length && previousAffinityContext(chat, sideFloors), event && [event.capsuleId, event.targetRank,
    event.status, event.turnsPlayed, event.confirmedRelationship], ...(planRevision ? [planRevision] : [])]);
}

// Only offer reachable, already written alternatives. Never reveal a mystery to correct a move.
function movementOptions(before, target) {
  const origin = before.nodes[before.currentNodeId];
  const alternatives = routes(before).filter(e => e.to !== target && readyEntry(before, e)).map(e => ({
    id: e.to, title: before.nodes[e.to].title, edgeId: e.id, opportunityCost: e.opportunityCost,
    exits: outgoing(before, e.to).map(({ id, to }) => {
      const n = before.nodes[to];
      return { id, to, type: n.type, ...(n.type !== 'mystery' && { title: n.title }) };
    }),
  }));
  return { origin: { id: origin.id, title: origin.title }, alternatives };
}

function correctArrival(movement, arrival, text, facts) {
  if (!string(arrival?.quote)) return;
  const quote = arrival.quote.replace(/\s+/gu, '');
  if (quote.length < 4 || quote.length > 100 || !stripIllustrations(text).replace(/\s+/gu, '').includes(quote)) return;
  const move = { audit: { stage: true, goal: true, bottleneck: true }, flags: [], details: [], choices: [] };
  if (arrival.target === movement.origin.id) {
    facts.details = [];
    facts.choices = [];
    return { ...move, route: 'stay' };
  }
  const edge = movement.alternatives.find(e => e.id === arrival.target);
  if (edge) return { ...move, route: 'align', target: edge.id, edgeId: edge.edgeId, recap: facts.recap, deferExits: true };
}

function correctEnding(decision, review, facts) {
  const data = facts.achievements;
  const payoffs = review?.payoffs;
  const corrected = Array.isArray(payoffs) && payoffs.length >= 1 && payoffs.length <= 3 && payoffs.every(string);
  // A routine empty update list must not erase the final action's points.
  const rescore = hasCoreRuling(data) && ((hasCoreRuling(decision.achievements) && data.core !== decision.achievements.core) ||
    (Array.isArray(data.updates) && (corrected || data.updates.length)));
  if (!rescore && !corrected) return;
  const tone = Object.hasOwn(OUTCOMES, review?.tone) ? review.tone : decision.outcome.tone;
  const outcome = { ...decision.outcome, tone, summary: string(data?.summary) ? data.summary : facts.recap,
    payoffs: corrected ? payoffs : [facts.recap] };
  if (!rescore) return { ...decision, outcome };
  const { updates, bonus, core, coreReason } = data;
  return { ...decision, outcome, achievements: { ...decision.achievements, updates, bonus, core, coreReason } };
}

// A normal pre-turn decision predates the reply. A retrospective judgment
// (including one saved by older versions) may itself contain facts from it.
// Re-evaluate those and edited endings from the original pre-move snapshot.
export async function settleText({ chat, chatMetadata, index, user, board, base, text, director, signal, current, cache, prior, confirmReplan, recheck, keepDecision, archiveConfirmed, settings, pendingTurn, skipAffinity = false, corePatch = false }) {
  const effectiveSkipAffinity = skipAffinity || corePatch;
  const info = metadata(chat[index]);
  let turn = pendingTurn ?? info.ops?.find(op => op.kind === 'turn' && op.id === base);
  if (!turn && info.ops?.length) {
    let cursor = base;
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const op = info.ops.find(row => row.id === cursor);
      if (op?.kind === 'turn') { turn = op; break; }
      cursor = op?.kind === 'settle' ? op.base : null;
    }
  }
  const receipt = metadata(user).receipt;
  const snapshot = replay(chat, index, chatMetadata);
  // Roster edits intentionally leave the movement revision unchanged. A
  // previous swipe's verdict may mention retired IDs, or omit a new role.
  const opening = !effectiveSkipAffinity && turn?.opening;
  const oldKey = settlementKey(snapshot, board, chat);
  const memory = !corePatch && snapshot.echoes.records.get(turn?.echoId);
  const key = opening || memory ? JSON.stringify([oldKey, opening?.slot.capsuleId, memory?.id]) : oldKey;
  if (cache && ((cache.settlementKey ?? null) !== key ||
      cache.result?.coopAffinity?.some(row => !Object.hasOwn(snapshot.coop.characters, row.id)))) cache = null;
  const reviewed = turn && (turn.reviewed || (receipt?.op === null && receipt.base === turn.base &&
    receipt.input === info.turn?.input));
  let revisedDecision = cache?.revisedDecision;
  if (revisedDecision || (!keepDecision && !cache && (reviewed || (recheck && board.status === 'completed')))) {
    const before = beforeTurn(chat, index, chatMetadata, turn);
    check(turn && before.revision === turn.base && !before.staleSettlement && before.board?.status === 'active',
      '无法确认本楼原始棋盘，请恢复原文后重试');
    if (!revisedDecision) {
      const input = info.turn?.input ?? receipt?.input ?? user?.mes;
      check(typeof input === 'string' && samePlayerAction(input, user?.mes), '本轮玩家输入已改变，请恢复原输入后重试');
      // A previously selected ending must retain its destination and route.
      // For a skipped turn the route itself depended on the old reply.
      const ending = reviewed ? undefined : turn.decision;
      const experience = earned(before.board).find(i => i.id === turn.decision.usedAchievementId);
      revisedDecision = await director.decide(before.board, input, null, false, signal, text, ending, before.coop, experience);
      signal.throwIfAborted();
      if (!current()) return null;
      if (reviewed && revisedDecision.route === 'replan' && confirmReplan) {
        check(await confirmReplan(revisedDecision.recap, signal, true), '已取消重绘，原路线未改变');
        if (!current()) return null;
      }
      if (ending) {
        check(revisedDecision.route === ending.route && revisedDecision.target === ending.target,
          '重新结算不能更改已选终点');
        if (ending.edgeId) revisedDecision = { ...revisedDecision, edgeId: ending.edgeId };
      }
    }
    board = transition(before.board, revisedDecision, { floor: index + 1, deferExits: revisedDecision.deferExits === true });
  }
  let original, movement, forecast;
  if (!cache && !revisedDecision && !corePatch && !reviewed && turn?.id === base &&
      ['align', 'skip', 'wildcard'].includes(turn.decision.route) && !board.nodes[board.currentNodeId].coop) {
    prior ??= beforeTurn(chat, index, chatMetadata, turn);
    if (prior.revision === turn.base && !prior.staleSettlement && prior.board?.status === 'active') {
      original = prior.board;
      if (board.status === 'active') movement = movementOptions(original, board.currentNodeId);
      else if (turn.decision.outcome && !board.outcome?.score?.missingReview) {
        const goals = original.achievements?.items.filter(i => i.end === board.currentNodeId).map(i => [i.id, i.goal, i.level]);
        forecast = { outcome: board.outcome, goals: goals?.length ? goals : undefined, awards: turn.decision.achievements };
      }
    }
  }
  const expected = info.turn?.input ?? receipt?.input;
  const player = expected === undefined || samePlayerAction(expected, user?.mes) ? user : null;
  // Only this request's in-memory diagnostics receive the local ruling.
  const review = memory && !cache ? {} : undefined;
  const raw = cache ? cache.result : await director.settleReply(board, text, signal, snapshot.coop, {
    playerInput: player?.mes ?? '', sideFloors: snapshot.sideFloors, ...(opening && { opening: opening.slot }),
    ...(memory && { memory, facts:snapshot.echoes.facts, review }),
    ...(movement && { movement }), ...(forecast && { forecast }),
    ...(effectiveSkipAffinity && { skipAffinity: true }),
    ...(snapshot.cooldownIds && { cooldownIds: snapshot.cooldownIds }), ...(archiveConfirmed && { archiveConfirmed }),
  });
  const { coopOpened, arrival, endingReview, echo:proposed, memories, ...facts } = raw;
  if (movement) revisedDecision = correctArrival(movement, arrival, text, facts);
  if (forecast) revisedDecision = correctEnding(turn.decision, endingReview, facts);
  if (original && revisedDecision) {
    board = transition(original, revisedDecision, { floor: index + 1, deferExits: revisedDecision.deferExits === true });
  }
  if (effectiveSkipAffinity) delete facts.coopAffinity;
  if (!corePatch) {
    facts.memories = collectMemories(memories, playerAction(player?.mes ?? ''), stripIllustrations(text));
    const echo = cache ? proposed : verifyEcho(proposed, memory, board, snapshot.echoes.facts, stripIllustrations(text), review);
    if (echo && memory && echo.id === memory.id) facts.echo = { ...echo };
  }
  const result = corePatch
    ? { recap: facts.recap, flags: [], ...(facts.achievements && { achievements: facts.achievements }) }
    : withPlayerResponse(facts, board, player, revisedDecision ? {decision:revisedDecision} : turn);
  const ready = effectiveSkipAffinity ? snapshot.coop : applyAffinity(snapshot.coop, result.coopAffinity, index + 1);
  const settled = settleBoard(board, result, index + 1, { corePatch, echo:result.echo, facts:snapshot.echoes.facts, review });
  if (result.echo?.exit && settled.edges.length === board.edges.length) delete result.echo.exit;
  const archived = !corePatch && board.nodes[board.currentNodeId].coop?.status === 'active' &&
    settled.nodes[settled.currentNodeId].coop?.status === 'completed';
  const record = { result, settlementKey: key, ...(revisedDecision && { revisedDecision }) };
  if (opening && canOpenHere(settled)) {
    const event = playedOpening(opening, ready, cache ? Boolean(cache.event) : coopOpened);
    if (event) record.event = event;
  }
  return { archived, record };
}
