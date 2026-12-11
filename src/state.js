import { prepareBoard } from './board.js';
import { applyCoopControl, settleBoard, transition } from './transitions.js';
import { id, object, string } from './types.js';

import { applyAffinity, applyCoopAction, archiveCoop, emptyCoop, queuedCoop, reconcileCoopSlots } from './coop-model.js';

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
    // ST splices swipes and swipe_info together. A surviving record can move
    // left while the extension is disabled, so its stored index is a hint.
    // Never import a previous slot's extra into an empty/new swipe. Keep
    // replay read-only; the next write updates the index and stamps an ID.
    if (selected) {
      if (Number.isInteger(selected.swipe) && selected.swipe > i && i >= 0 &&
          typeof message.swipes?.[i] === 'string') {
        const original = message.swipe_info?.[selected.swipe]?.extra?.storyGridMap;
        if (original && (selected.branchId ? original.branchId === selected.branchId
          : JSON.stringify(original) === JSON.stringify(selected))) return {};
        return { ...selected, swipe: i };
      }
      return {};
    }
    // During MESSAGE_SWIPE_DELETED the active extra may still refer to the
    // deleted slot. An existing empty slot is authoritative.
    if (Array.isArray(message.swipes) && message.swipe_info?.[i]) return {};
    const active = message.extra?.storyGridMap;
    if (active && message.swipe_info?.some((info, j) => {
      const other = info?.extra?.storyGridMap;
      return j !== i && other && (active.branchId ? other.branchId === active.branchId : other.swipe === i);
    })) return {};
    return active?.swipe === i ? active : {};
  }
  return message.extra?.storyGridMap ?? {};
}
export function writeMetadata(message, patch) {
  const value = structuredClone({ ...metadata(message), ...patch, swipe: message.swipe_id ?? 0 });
  if (Number.isInteger(message.swipe_id)) value.branchId ??= operationId();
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
export function rollbackOperation(message, swipe, id, previousTurn, branchId) {
  // A turn ID may be shared by several generated variants. On a late failure
  // roll back only the branch that was actually written, even after a splice.
  const info = branchId ? message.swipe_info?.find(s => s?.extra?.storyGridMap?.branchId === branchId)
    : message.swipe_info?.[swipe];
  for (const extra of [message.extra, info?.extra]) {
    const saved = extra?.storyGridMap;
    if (branchId && saved?.branchId !== branchId) continue;
    if (!saved?.ops?.some(op => op.id === id)) continue;
    extra.storyGridMap = {
      ...saved, ops: saved.ops.filter(op => op.id !== id),
      ...(saved.turn?.op?.id === id && { turn: previousTurn }),
    };
    if (previousTurn === undefined && saved.turn?.op?.id === id) delete extra.storyGridMap.turn;
  }
}

// The cache and its settlement belong to one save, including when a swipe
// changes during verification. Never revert a newer cache or unrelated fields.
export function cacheSettlement(user, { id, base, text, result, revisedDecision, settlementKey }) {
  const previous = metadata(user).postCache;
  const swipe = user.swipe_id;
  writeMetadata(user, { postCache: { id, base, text, result, settlementKey, ...(revisedDecision && { revisedDecision }) } });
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
  if (index < 0) return false;
  const versions = new Set();
  return ops.slice(index + 1).every(op => {
    if (op.kind === 'coopCache') return true;
    if (op.kind === 'coop' && !op.control) {
      if (versions.has(op.base)) versions.add(op.id);
      return true;
    }
    if (op.kind === 'settle' && op.base === base ||
        op.kind === 'coop' && op.control && typeof op.text === 'string' && versions.has(op.base)) {
      versions.add(op.id);
      return true;
    }
    return false;
  });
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

function updateRoster(board, coop, op) {
  let action = op.action;
  const character = coop.characters[action.id];
  // A new edit carries the full profile in case its original, legacy add is
  // missing on this branch. Only static fields are restored by the add action.
  if (!character && action.type === 'edit' && Number.isInteger(op.rosterAt) && action.createdAt && action.rankPlan)
    action = { ...action, type: 'add' };
  // A correction belongs to an earned rank. A different swipe, a deleted
  // encounter, or an undo snapshot may predate that rank or its character.
  if (['edit', 'delete', 'correct'].includes(action.type) && !character ||
      action.type === 'correct' && !character.summaries.some(s => s.rank === action.rank)) return { board, coop };
  const next = applyCoopAction(coop, action);
  const renamed = op.action.type === 'edit' && next.characters[action.id].name !== character?.name;
  const changedSlot = renamed || action.type === 'delete' || action.type === 'import';
  return { coop: next, board: changedSlot ? reconcileCoopSlots(board, coop, next, !renamed) : board };
}

// Merge the durable roster journal into the selected message history. A surviving
// message copy gives the exact position among same-floor turns and settlements.
// Preserve existing settlements on alternate swipes before applying the edit.
// On a new swipe, restore the roster before its first settlement.
function rosterTimeline(chat, chatMetadata) {
  const journal = [...(chat[0]?.storyGridCoopOps ?? []), ...(chatMetadata?.storyGridCoopOps ?? [])];
  const records = new Map(journal.filter(op => op?.kind === 'coop' && !op.control).map(op => [op.id, op]));
  const floors = new Map();
  if (!records.size) return floors;
  const positions = new Map();
  chat.forEach((message, floor) => (metadata(message).ops ?? []).forEach((op, offset) =>
    positions.set(op.id, { floor, offset })));
  const missing = new Set([...records.keys()].filter(id => !positions.has(id)));
  if (!missing.size) return floors;
  const alternate = new Map();
  chat.forEach((message, floor) => {
    for (const info of message.swipe_info ?? []) {
      for (const op of info?.extra?.storyGridMap?.ops ?? []) {
        if (missing.has(op.id)) alternate.set(op.id, { floor, offset: 0 });
      }
    }
  });
  const earlier = (a, b) => a.floor < b.floor || a.floor === b.floor && a.offset < b.offset;
  const after = ({ floor, offset }) => ({ floor, offset: offset + 1 });
  const entries = [];
  let next;
  for (const op of [...records.values()].reverse()) {
    const exact = positions.get(op.id);
    if (exact) next = exact;
    const preceding = positions.get(op.base) ?? positions.get(op.rosterPrevious);
    const swipe = alternate.get(op.id);
    // An edit survives deletion of the swipe on which it was made. The
    // surviving alternative's tail still precedes the edit in that case.
    const swipeTip = op.rosterAfter?.map(id => positions.get(id)).find(pos => pos?.floor === (swipe?.floor ?? op.rosterAt));
    const location = exact ?? (swipeTip && after(swipeTip)) ?? swipe ?? (preceding && after(preceding)) ??
      { floor: Math.max(0, Math.min(op.rosterAt ?? 0, chat.length - 1)), offset: 0 };
    entries.push({ op, exact, location: next && earlier(next, location) ? next : location });
  }
  let previous = { floor: 0, offset: 0 };
  for (const { op, exact, location } of entries.reverse()) {
    if (exact) {
      previous = after(exact);
      continue;
    }
    if (earlier(previous, location)) previous = location;
    if (!floors.has(previous.floor)) floors.set(previous.floor, []);
    floors.get(previous.floor).push({ offset: previous.offset, op });
  }
  return floors;
}

// until is an inclusive message index. Receipts on user messages never advance the board.
export function replay(chat, until = chat.length - 1, chatMetadata) {
  const roster = rosterTimeline(chat, chatMetadata);
  const appliedRoster = new Set(), skippedIdle = new Set();
  const changedIdleAffinity = new Set(), releasedInvitations = new Set();
  let boardRevision = null, rosterRevision = null;
  let coop = emptyCoop(), idleStale = null;
  let replayWarning = null;
  function historyAffinity(rows, floor) {
    // Only tolerate valid deltas orphaned by a missing historical profile.
    // Keep other participants, validate malformed rows normally and never
    // rewrite the source journal. Restoring the profile restores its entries.
    const valid = Array.isArray(rows) ? rows.filter(row => {
      if (!id(row?.id) || Object.hasOwn(coop.characters, row.id) ||
          !Number.isSafeInteger(row.delta) || !string(row.reason)) return true;
      replayWarning ??= '第 ' + floor + ' 楼有好感记录找不到对应角色。已保留原记录，请恢复原分支或核对角色档案。';
      return false;
    }) : rows;
    return applyAffinity(coop, valid, floor);
  }
  let board = null,
    revision = null,
    lastReview = null,
    completedAt = null,
    staleSettlement = null,
    moves = [];
  const end = !chat.length && roster.size ? 0 : Math.min(chat.length - 1, until);
  for (let i = 0; i <= end; i++) {
    const msg = chat[i] ?? {};
    const stored = metadata(msg).ops ?? [];
    const scheduled = roster.get(i);
    const ops = scheduled ? [...stored] : stored;
    if (scheduled) {
      for (let j = scheduled.length - 1; j >= 0; j--) {
        const { offset, op } = scheduled[j];
        ops.splice(offset, 0, op);
      }
    }
    let matchedReview, matchedIdle = false;
    for (const op of ops) {
      const matchesBase = op.base === revision || skippedIdle.has(op.base);
      if (op.kind === 'coopCache') {
        const c = coop.characters[op.action.id];
        if (op.base === revision && c?.locked && c.pendingTargetRank === op.action.capsule?.targetRank)
          coop = applyCoopAction(coop, op.action);
        continue;
      }
      if (op.kind === 'coopIdle') {
        if (!matchesBase || msg.is_user || msg.is_system || staleSettlement) continue;
        if (!sameSettlementText(op.text, msg.mes)) {
          idleStale = { index: i, base: revision };
          skippedIdle.add(op.id);
          for (const row of op.affinity ?? []) changedIdleAffinity.add(row.id);
          continue;
        }
        // Older saves may contain multiple chained settlements for the same
        // normalized body. Keep their revision chain, count the activity once.
        if (!matchedIdle) coop = historyAffinity(op.affinity, i + 1);
        matchedIdle = true;
        idleStale = null;
      } else if (op.kind === 'coop') {
        if (op.control) {
          if (!matchesBase || staleSettlement) continue;
          if (!sameSettlementText(op.text, msg.mes)) continue;
          if (!releasedInvitations.has(op.control.nodeId)) {
            const next = applyCoopControl(board, op.control);
            coop = archiveCoop(coop, board, next, i + 1, op.control.reason);
            board = next;
          }
        } else {
          const durable = Number.isInteger(op.rosterAt);
          if (!durable && !matchesBase && staleSettlement?.index !== i || appliedRoster.has(op.id)) continue;
          appliedRoster.add(op.id);
          rosterRevision = op.id;
          ({ board, coop } = updateRoster(board, coop, op));
          for (const move of moves) Object.assign(move, updateRoster(move.board, move.coop, op));
          // Older message-level records advanced the revision. Preserve their
          // dependent operations when the original settlement still exists.
          if (durable || !matchesBase || staleSettlement) continue;
          if (idleStale?.index === i && skippedIdle.has(op.base)) {
            skippedIdle.add(op.id);
            continue;
          }
        }
      } else if (op.kind === 'start') {
        if (Object.hasOwn(op, 'base') && !matchesBase) continue;
        const snapshot = op.board;
        board = prepareBoard(object(snapshot) && !Object.hasOwn(snapshot, 'genre')
          ? { ...snapshot, genre: 'adventure' } : snapshot);
        // An edited idle reply can withdraw the threshold that qualified a
        // character for this invitation. Keep the chapter and its scene usable.
        releasedInvitations.clear();
        for (const node of Object.values(board.nodes)) {
          const invite = node.coop;
          if (invite && changedIdleAffinity.has(invite.characterId) &&
              coop.characters[invite.characterId]?.pendingTargetRank !== invite.targetRank) {
            releasedInvitations.add(node.id);
            node.type = 'story';
            delete node.coop;
          }
        }
        moves = [];
        idleStale = null;
        lastReview = null;
        completedAt = null;
        staleSettlement = null;
      } else {
        if (!board || !matchesBase && !(op.kind === 'settle' && op.base === boardRevision)) continue;
        // A different full-text settlement on this same reply may repair the chain.
        // Other dependent operations must not run against facts removed by an edit.
        if (staleSettlement && !(op.kind === 'settle' && staleSettlement.index === i)) continue;
        if (op.kind === 'undo') {
          if (!moves.length) continue;
          ({ board, lastReview, completedAt, coop } = moves.pop());
        } else if (op.kind === 'turn') {
          // A correction belongs only to its exact body. Resolve it before the
          // move so restoring an old body and undoing a move remain reversible.
          const revised = ops.find(s => s.kind === 'settle' && s.base === op.id &&
            s.revisedDecision && sameSettlementText(s.text, msg.mes));
          const decision = revised?.revisedDecision ?? op.decision;
          const next = transition(board, decision, { fromHistory: true });
          if (board.currentNodeId !== next.currentNodeId || decision.route === 'replan')
            moves.push({ board, lastReview, completedAt, coop });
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
            if (matchedReview !== op.base) {
              staleSettlement = { index: i, base: op.base };
              if (op.base === boardRevision) revision = boardRevision;
            }
            continue;
          }
          const next = settleBoard(board, op.result);
          coop = historyAffinity(op.result.coopAffinity, i + 1);
          coop = archiveCoop(coop, board, next, i + 1);
          board = next;
          staleSettlement = null;
        } else continue;
      }
      revision = op.id;
      if (op.kind !== 'coop' || op.control) boardRevision = revision;
      skippedIdle.clear();
    }
  }
  return { board, revision, rosterRevision, replayWarning, lastReview, completedAt, staleSettlement, canUndo: !!moves.length,
    coop: queuedCoop(coop, board), idleStale: idleStale?.index === until ? idleStale : null };
}
export const foldBoardState = (chat, until, chatMetadata) => replay(chat, until, chatMetadata).board;
