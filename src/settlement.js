import { earned } from './achievements.js';
import { applyAffinity, autoInChapter, coopSlot } from './coop-model.js';
import { adultEnabled, check, GENRES } from './types.js';
import { previousAffinityContext, samePlayerAction } from './director.js';
import { beforeTurn, metadata, operationId, replay } from './state.js';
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

// The plan belongs to the triggering reply. Replay must never ask the AI again.
export async function prepareEvent(character, board, settings, director, signal) {
  // Respect a deliberately chosen main chapter, never an implicit side-story default.
  const chapter = board && !board.sideStory ? board : null;
  const adultMode = chapter?.status !== 'active' && settings.adultMode === 'off'
    ? 'off' : chapter?.adultMode ?? settings.adultMode;
  const preferred = chapter ? chapter.genre ?? 'adventure' : settings.genre;
  const fallback = (!chapter && GENRES[preferred]?.sideStoryDefault) ||
    (GENRES[preferred]?.adult && !adultEnabled(adultMode));
  const genre = fallback ? 'romance' : preferred;
  const genreRule = genre === 'custom' ? (chapter ? chapter.genreRule : settings.customGenreRule) : undefined;
  const plan = await director.prepareCoopCapsule(character, {
    genre: chapter && !fallback ? chapter : genre, genreRule, adultMode, turns: settings.coopTurns,
    chapterIntent: '从当前对话自然切入独立羁绊互动，下一次回复才算首轮。不要安排玩家赶往地图格或推进原有路线。',
  }, signal);
  signal.throwIfAborted();
  const slot = coopSlot(character, { ...plan, id: operationId(), characterId: character.id, targetRank: character.pendingTargetRank });
  return { slot, genre, genreRule, adultMode, sideStory: chapter ? chapter.sideStory : false };
}

// A normal pre-turn decision predates the reply. A retrospective judgment
// (including one saved by older versions) may itself contain facts from it.
// Re-evaluate those and edited endings from the original pre-move snapshot.
export async function settleText({ chat, chatMetadata, index, user, board, base, text, director, signal, current, cache, recheck, keepDecision, archiveConfirmed, settings, pendingTurn, skipAffinity = false, corePatch = false }) {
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
  const autoTrigger = !effectiveSkipAffinity && autoInChapter(settings?.(), board);
  const oldKey = settlementKey(snapshot, board, chat);
  const key = autoTrigger ? JSON.stringify(['always', settings().coopTurns, oldKey, ...(snapshot.cooldownIds ?? [])]) : oldKey;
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
      if (ending) {
        check(revisedDecision.route === ending.route && revisedDecision.target === ending.target,
          '重新结算不能更改已选终点');
        if (ending.edgeId) revisedDecision = { ...revisedDecision, edgeId: ending.edgeId };
      }
    }
    board = transition(before.board, revisedDecision, { floor: index + 1 });
  }
  const expected = info.turn?.input ?? receipt?.input;
  const player = expected === undefined || samePlayerAction(expected, user?.mes) ? user : null;
  const raw = cache ? cache.result : await director.settleReply(board, text, signal, snapshot.coop, {
    playerInput: player?.mes ?? '', sideFloors: snapshot.sideFloors, autoTrigger,
    ...(effectiveSkipAffinity && { skipAffinity: true }),
    ...(snapshot.cooldownIds && { cooldownIds: snapshot.cooldownIds }), ...(archiveConfirmed && { archiveConfirmed }),
  });
  const { triggerId = cache?.triggerId, ...facts } = raw;
  if (effectiveSkipAffinity) delete facts.coopAffinity;
  const result = corePatch
    ? { recap: facts.recap, flags: [], ...(facts.achievements && { achievements: facts.achievements }) }
    : withPlayerResponse(facts, board, player, revisedDecision ? {decision:revisedDecision} : turn);
  const ready = effectiveSkipAffinity ? snapshot.coop : applyAffinity(snapshot.coop, result.coopAffinity, index + 1);
  const settled = settleBoard(board, result, index + 1, { corePatch });
  const archived = !corePatch && board.nodes[board.currentNodeId].coop?.status === 'active' &&
    settled.nodes[settled.currentNodeId].coop?.status === 'completed';
  const record = { result, settlementKey: key, ...(revisedDecision && { revisedDecision }) };
  if (!effectiveSkipAffinity && autoTrigger && autoInChapter(settings(), settled)) {
    if (cache?.event) record.event = cache.event;
    else if (!snapshot.cooldownIds?.includes(triggerId) && ready.pendingQueue.includes(triggerId)) {
      // A new swipe may reuse the timing verdict. Its plan belongs to its own coopStart.
      record.triggerId = triggerId;
      return { archived, record, triggerId };
    }
  }
  return { archived, record };
}
