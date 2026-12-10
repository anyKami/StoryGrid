import { prepareBoard } from './board.js';
import { settleBoard, transition } from './transitions.js';
import { object } from './types.js';

export function operationId(random = globalThis.crypto) {
  if (random.randomUUID) return random.randomUUID();
  return Array.from(random.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export function metadata(message) {
  if (!message) return {};
  const i = message.swipe_id;
  if (Number.isInteger(i)) {
    const selected = message.swipe_info?.[i]?.extra?.storyGridMap;
    if (selected?.swipe === i) return selected;
    const active = message.extra?.storyGridMap;
    return active?.swipe === i ? active : {};
  }
  return message.extra?.storyGridMap ?? {};
}
export function writeMetadata(message, patch) {
  const value = structuredClone({ ...metadata(message), ...patch, swipe: message.swipe_id ?? 0 });
  message.extra = { ...message.extra, storyGridMap: value };
  if (Number.isInteger(message.swipe_id)) {
    message.swipe_info ??= [];
    const i = message.swipe_id,
      info = message.swipe_info[i] ?? {};
    message.swipe_info[i] = {
      ...info,
      extra: { ...info.extra, storyGridMap: structuredClone(value) },
    };
  }
}
export function append(message, record) {
  if (!(metadata(message).ops ?? []).some((op) => op.id === record.id))
    writeMetadata(message, {
      ops: [...(metadata(message).ops ?? []), record],
    });
}
// The active swipe can change while saveChat is pending. Undo only our write
// in each copy that still contains it, preserving concurrent metadata changes.
export function rollbackOperation(message, swipe, id, previousTurn) {
  for (const extra of [message.extra, message.swipe_info?.[swipe]?.extra]) {
    const saved = extra?.storyGridMap;
    if (!saved?.ops?.some(op => op.id === id)) continue;
    extra.storyGridMap = {
      ...saved, ops: saved.ops.filter(op => op.id !== id),
      ...(saved.turn?.op?.id === id && { turn: previousTurn }),
    };
  }
}

// The cache and its settlement belong to one save, including when a swipe
// changes during verification. Never revert a newer cache or unrelated fields.
export function cacheSettlement(user, { id, base, text, result, revisedDecision }) {
  const previous = metadata(user).postCache;
  const swipe = user.swipe_id;
  writeMetadata(user, { postCache: { id, base, text, result, ...(revisedDecision && { revisedDecision }) } });
  return () => {
    for (const extra of [user.extra, user.swipe_info?.[swipe]?.extra]) {
      const saved = extra?.storyGridMap;
      if (saved?.postCache?.id !== id) continue;
      if (previous === undefined) delete saved.postCache;
      else saved.postCache = structuredClone(previous);
    }
  };
}

export function sameSettlementText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const normalize = (text) => text.replace(/\r\n?/g, '\n').replace(/[\t ]+$/gm, '').trim();
  return normalize(left) === normalize(right);
}
// Editing a reply can rewind replay to an earlier valid revision. Even then,
// a later chapter, undo or turn stored on the same swipe must be preserved.
export function tailAllowsSettlement(reply, base) {
  const ops = metadata(reply).ops ?? [];
  const index = ops.findIndex(op => op.id === base);
  return index >= 0 && ops.slice(index + 1).every(op => op.kind === 'settle' && op.base === base);
}
export function resettlementReply(chat, { board, revision, staleSettlement }) {
  if (!board || !staleSettlement || staleSettlement.index !== chat.length - 1 ||
      staleSettlement.base !== revision) return null;
  const reply = chat.at(-1);
  if (!reply || reply.is_user || reply.is_system || typeof reply.mes !== 'string') return null;
  const text = reply.mes.trim();
  if (!text || text === '...' || text === '…') return null;
  return tailAllowsSettlement(reply, revision) ? reply : null;
}

// until is an inclusive message index. Receipts on user messages never advance the board.
export function replay(chat, until = chat.length - 1) {
  let board = null,
    revision = null,
    lastReview = null,
    completedAt = null,
    staleSettlement = null,
    moves = [];
  for (let i = 0; i <= Math.min(chat.length - 1, until); i++) {
    const msg = chat[i];
    const ops = metadata(msg).ops ?? [];
    let matchedReview;
    for (const op of ops) {
      if (op.kind === 'start') {
        if (Object.hasOwn(op, 'base') && op.base !== revision) continue;
        const snapshot = op.board;
        board = prepareBoard(object(snapshot) && !Object.hasOwn(snapshot, 'genre')
          ? { ...snapshot, genre: 'adventure' } : snapshot);
        moves = [];
        lastReview = null;
        completedAt = null;
        staleSettlement = null;
      } else {
        if (!board || op.base !== revision) continue;
        // A different full-text settlement on this same reply may repair the chain.
        // Other dependent operations must not run against facts removed by an edit.
        if (staleSettlement && !(op.kind === 'settle' && staleSettlement.index === i)) continue;
        if (op.kind === 'undo') {
          if (!moves.length) continue;
          ({ board, lastReview, completedAt } = moves.pop());
        } else if (op.kind === 'turn') {
          // A correction belongs only to its exact body. Resolve it before the
          // move so restoring an old body and undoing a move remain reversible.
          const revised = ops.find(s => s.kind === 'settle' && s.base === op.id &&
            s.revisedDecision && sameSettlementText(s.text, msg.mes));
          const decision = revised?.revisedDecision ?? op.decision;
          const next = transition(board, decision, { fromHistory: true });
          if (board.currentNodeId !== next.currentNodeId || decision.route === 'replan')
            moves.push({ board, lastReview, completedAt });
          if (board.status !== 'completed' && next.status === 'completed') completedAt = i;
          if (decision.route !== 'refresh') {
            lastReview = {
              route: decision.route,
              anchors: board.anchors,
              audit: decision.audit,
            };
          }
          board = next;
          if (op.reviewText !== undefined) {
            // With automatic settlement off the original reviewed text has no
            // separate settlement. Other versions must not invalidate it.
            if (sameSettlementText(op.reviewText, msg.mes)) matchedReview = op.id;
            else staleSettlement = { index: i, base: op.id };
          }
        } else if (op.kind === 'settle') {
          if (!sameSettlementText(op.text, msg.mes)) {
            if (matchedReview !== op.base) staleSettlement = { index: i, base: op.base };
            continue;
          }
          board = settleBoard(board, op.result);
          staleSettlement = null;
        } else continue;
      }
      revision = op.id;
    }
  }
  return { board, revision, lastReview, completedAt, staleSettlement, canUndo: !!moves.length };
}
export const foldBoardState = (chat, until) => replay(chat, until).board;
