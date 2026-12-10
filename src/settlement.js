import { check } from './types.js';
import { metadata, replay } from './state.js';
import { settleBoard, transition } from './transitions.js';

// A normal pre-turn decision predates the reply. A retrospective judgment
// (including one saved by older versions) may itself contain facts from it.
// Re-evaluate those and edited endings from the original pre-move snapshot.
export async function settleText({ chat, index, user, board, base, text, director, signal, current, cache, recheck }) {
  const info = metadata(chat[index]);
  const turn = info.ops?.find(op => op.kind === 'turn' && op.id === base);
  const receipt = metadata(user).receipt;
  const reviewed = turn && (turn.reviewed || (receipt?.op === null && receipt.base === turn.base &&
    receipt.input === info.turn?.input));
  let revisedDecision = cache?.revisedDecision;
  if (revisedDecision || (!cache && (reviewed || (recheck && board.status === 'completed')))) {
    const before = replay(chat, index - 1);
    check(turn && before.revision === turn.base && !before.staleSettlement && before.board?.status === 'active',
      '无法确认本楼原始棋盘，请恢复原文后重试');
    if (!revisedDecision) {
      const input = info.turn?.input ?? receipt?.input ?? user?.mes;
      check(typeof input === 'string' && input === user?.mes, '本轮玩家输入已改变，请恢复原输入后重试');
      // A previously selected ending must retain its destination and route.
      // For a skipped turn the route itself depended on the old reply.
      const ending = reviewed ? undefined : turn.decision;
      revisedDecision = await director.decide(before.board, input, null, false, signal, text, ending);
      signal.throwIfAborted();
      if (!current()) return null;
      if (ending) {
        check(revisedDecision.route === ending.route && revisedDecision.target === ending.target,
          '重新结算不能更改已选终点');
        if (ending.edgeId) revisedDecision = { ...revisedDecision, edgeId: ending.edgeId };
      }
    }
    board = transition(before.board, revisedDecision);
  }
  const result = cache ? cache.result : await director.settleReply(board, text, signal);
  settleBoard(board, result);
  return { result, ...(revisedDecision && { revisedDecision }) };
}
