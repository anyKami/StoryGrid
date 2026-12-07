import { prepareBoard } from './board.js';
import { settleBoard, transition } from './transitions.js';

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
    const slot = message.swipe_info?.[i];
    const stored = slot?.extra?.storyGrid;
    if (stored && (stored.swipe == null || stored.swipe === i)) return stored;
    const fallback = message.extra?.storyGrid;
    if (fallback?.swipe === i || (fallback?.swipe == null && (i === 0 || !message.swipe_info)))
      return fallback ?? {};
    return {};
  }
  return message.extra?.storyGrid ?? {};
}
export function writeMetadata(message, patch) {
  const value = structuredClone({ ...metadata(message), ...patch, swipe: message.swipe_id ?? 0 });
  message.extra = { ...message.extra, storyGrid: value };
  if (Number.isInteger(message.swipe_id)) {
    message.swipe_info ??= [];
    const i = message.swipe_id,
      info = message.swipe_info[i] ?? {};
    message.swipe_info[i] = {
      ...info,
      extra: { ...info.extra, storyGrid: structuredClone(value) },
    };
  }
}
export function append(message, record) {
  if (!(metadata(message).ops ?? []).some((op) => op.id === record.id))
    writeMetadata(message, {
      ops: [...(metadata(message).ops ?? []), { schemaVersion: 1, ...record }],
    });
}
// until is an inclusive message index. Receipts on user messages never advance the board.
export function replay(chat, until = chat.length - 1) {
  let board = null,
    revision = null,
    lastReview = null,
    moves = [];
  for (const msg of chat.slice(0, Math.max(0, until + 1)))
    for (const op of metadata(msg).ops ?? []) {
      if (op.kind === 'start') {
        if (Object.hasOwn(op, 'base') && op.base !== revision) continue;
        board = prepareBoard(op.board, { legacy: !op.schemaVersion });
        moves = [];
        lastReview = null;
      } else {
        if (!board || op.base !== revision) continue;
        if (op.kind === 'undo') {
          if (!moves.length) continue;
          ({ board, lastReview } = moves.pop());
        } else if (op.kind === 'turn') {
          const next = transition(board, op.decision, { legacy: !op.schemaVersion });
          if (board.currentNodeId !== next.currentNodeId) moves.push({ board, lastReview });
          if (op.decision.route !== 'refresh') {
            lastReview = {
              route: op.decision.route,
              anchors: board.anchors,
              audit: op.decision.audit,
            };
          }
          board = next;
        } else if (op.kind === 'settle') {
          if (op.text !== msg.mes) continue;
          board = settleBoard(board, op.result);
        } else continue;
      }
      revision = op.id;
    }
  return { board, revision, lastReview, canUndo: !!moves.length };
}
export const foldBoardState = (chat, until) => replay(chat, until).board;
