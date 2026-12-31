import { echoHistory } from './echo-history.js';
import { editAct } from './chapter-plan.js';
import { reviseBeats } from './story-beats.js';
import { prepareBoard } from './board.js';
import { createCoopEvent } from './mapgen.js';
import { applyCoopControl, finishChapter, settleBoard, transition } from './transitions.js';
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
  if (Number.isInteger(message.swipe_id) || patch.turn) value.branchId ??= operationId();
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
// Legacy saves appended the opening after judging the reply. Read them without
// modifying the host message. New openings are part of the original prose.
export function replySource(message, text = message?.mes) {
  if (typeof text !== 'string') return text;
  const opening = metadata(message).ops?.findLast(op => op.event?.opening)?.event.opening;
  if (!opening) return text;
  const part = '\n\n' + opening;
  const index = text.lastIndexOf(part);
  return index < 0 ? text : text.slice(0, index) + text.slice(index + part.length);
}

// Pin a settled reply to the operation on this swipe, not the host's mutable display text.
// Legacy records without a selection keep their original text-based version matching.
export function settlementBody(message) {
  const { bodyId, ops } = metadata(message);
  if (bodyId === undefined) return replySource(message);
  const selected = ops?.find(op => op.id === bodyId);
  return selected?.text ?? selected?.reviewText;
}

// Called only on a native edit, a continuation, or an explicit recheck.
// null means a new body is awaiting judgment. undefined preserves legacy matching.
export function selectReplyBody(message, original) {
  const { ops = [], bodyId, previousDisplay } = metadata(message);
  const versions = ops.filter(hasBody);
  if (!versions.length && !ops.some(op => op.kind === 'turn' || op.control)) return false;
  const text = replySource(message);
  const exact = versions.findLast(op => (op.text ?? op.reviewText) === text);
  const matches = exact ? [exact] : versions.filter(op => sameSettlementText(op.text ?? op.reviewText, text));
  // Multiple equivalent legacy versions still need the original disambiguation below.
  const restored = original !== undefined && sameSettlementText(previousDisplay?.text, text) ? previousDisplay.id : null;
  // A skipped turn can have its own archive, even after another version was judged.
  const next = matches.length > 1 ? undefined : matches[0]?.id ?? restored ??
    ops.findLast(op => op.control && sameSettlementText(op.text, text))?.id ?? null;
  if (next === bodyId) return false;
  // Keep just the last divergent display a player actually edited, never plugin history.
  if (original !== undefined) original = replySource(message, original);
  const remember = bodyId && original !== undefined && !sameSettlementText(original, settlementBody(message));
  writeMetadata(message, { bodyId: next, ...(remember && { previousDisplay: { id: bodyId, text: original } }) });
  return true;
}

const hasBody = op => (op.kind === 'settle' && !op.corePatch) || op.kind === 'coopIdle' || op.reviewText !== undefined;

export function append(message, record, bindBody = false) {
  const { ops = [], bodyId } = metadata(message);
  if (ops.some(op => op.id === record.id)) return;
  const standaloneControl = record.control && !bodyId && !ops.some(hasBody);
  writeMetadata(message, {
    ops: [...ops, record],
    ...(bindBody && (hasBody(record) || standaloneControl) && { bodyId: record.id }),
  });
}
// The active swipe can change while saveChat is pending. Undo only our write
// in each copy that still contains it, preserving concurrent metadata changes.
export function rollbackOperation(message, swipe, id, previousTurn, branchId, previousBodyId) {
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
      ...(saved.bodyId === id && { bodyId: previousBodyId }),
      ...(saved.turn?.op?.id === id && { turn: previousTurn }),
    };
    if (previousTurn === undefined && saved.turn?.op?.id === id) delete extra.storyGridMap.turn;
  }
}

// postCache is a disposable copy for regenerating the latest turn. Only
// prune older copies backed by the same settlement on the selected branch.
function pruneSettlementCaches(chat, currentUser) {
  const removed = [];
  let user;
  for (const message of chat) {
    if (message === currentUser) break;
    if (message.is_system) continue;
    if (message.is_user) { user = message; continue; }
    if (!user) continue;
    const cache = metadata(user).postCache;
    if (!cache?.id || !cache.base || !cache.result || typeof cache.text !== 'string' ||
        Object.keys(cache).some(key => !['id','base','text','result','settlementKey','revisedDecision','event','triggerId'].includes(key))) continue;
    const ops = metadata(message).ops;
    if (!Array.isArray(ops)) continue;
    const op = ops.find(o => o?.kind === 'settle' && o.id === cache.id);
    if (!op || op.base !== cache.base || op.text !== cache.text || op.settlementKey !== cache.settlementKey ||
        op.triggerId !== cache.triggerId || JSON.stringify(op.result) !== JSON.stringify(cache.result) ||
        JSON.stringify(op.event) !== JSON.stringify(cache.event) ||
        JSON.stringify(op.revisedDecision) !== JSON.stringify(cache.revisedDecision)) continue;
    for (const extra of [user.extra, user.swipe_info?.[user.swipe_id]?.extra]) {
      const record = extra?.storyGridMap;
      if (!record?.postCache || (record.postCache !== cache &&
          JSON.stringify(record.postCache) !== JSON.stringify(cache))) continue;
      removed.push([record, record.postCache]);
      delete record.postCache;
    }
    user = null;
  }
  return removed;
}

// The cache and its settlement belong to one save, including when a swipe
// changes during verification. Never revert a newer cache or unrelated fields.
export function cacheSettlement(user, { id, base, text, result, revisedDecision, settlementKey, event, triggerId }, chat = []) {
  const previous = metadata(user).postCache;
  const swipe = user.swipe_id;
  writeMetadata(user, { postCache: { id, base, text, result, settlementKey, ...(triggerId && { triggerId }),
    ...(event && { event }), ...(revisedDecision && { revisedDecision }) } });
  const removed = pruneSettlementCaches(chat, user);
  return () => {
    for (const [record, cache] of removed) record.postCache ??= cache;
    for (const extra of [user.extra, user.swipe_info?.[swipe]?.extra]) {
      const saved = extra?.storyGridMap;
      if (saved?.postCache?.id !== id) continue;
      if (previous === undefined) delete saved.postCache;
      else saved.postCache = structuredClone(previous);
    }
  };
}

// IGS inserts or relocates standalone numbered image slots after generation.
// Keep dialogue, character tags and all other text significant.
export function stripIllustrations(text) {
  return text.replace(/^[ \t]*\[igs-img:\d+\][ \t]*(?:\r?\n|$)|\[igs-img:\d+\]/gm, '');
}
export function usableReply(reply) {
  if (!reply || reply.is_user || reply.is_system || typeof reply.mes !== 'string') return false;
  const text = stripIllustrations(reply.mes).trim();
  return !!text && !/^[.…。\s]+$/u.test(text);
}
export function sameSettlementText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (left === right) return true;
  const normalize = text => stripIllustrations(text).replace(/\r\n?/g, '\n').replace(/[\t ]+$/gm, '').trim();
  return normalize(left) === normalize(right);
}
// Ignore balanced undo/redo and unplayed, dismissed invitations. Keep the real revision
// for save checks; settlement still belongs to the original turn.
function pairedHistory(ops) {
  if (!ops.some(op => op.kind === 'redo' || op.control?.action === 'dismiss')) return null;
  // Only the same swipe's uninterrupted, unplayed invitation can cancel out.
  let invitation;
  const stack = [], paired = new Set();
  let last;
  for (const op of ops) {
    if (op.kind === 'coopCache' || Number.isInteger(op.rosterAt)) continue;
    if (op.kind === 'coopStart') invitation = [op];
    else if (invitation && op.base === last && op.control?.nodeId === 'coop_event' &&
        ['regenerate', 'dismiss'].includes(op.control.action)) {
      invitation.push(op);
      if (op.control.action === 'dismiss') {
        for (const step of invitation) paired.add(step);
        invitation = null;
      }
    } else invitation = null;
    if (op.base !== last) stack.length = 0;
    if (op.kind === 'undo' && op.base === last) stack.push(op);
    else if (op.kind === 'redo' && stack.length) {
      paired.add(stack.pop());
      paired.add(op);
    } else stack.length = 0;
    last = op.id;
  }
  return paired;
}

// Editing a reply can rewind replay to an earlier valid revision. Even then,
// a later chapter, undo or turn stored on the same swipe must be preserved.
export function tailAllowsSettlement(reply, base) {
  const ops = metadata(reply).ops ?? [];
  const paired = pairedHistory(ops);
  const index = ops.findIndex(op => op.id === base);
  if (index < 0) return false;
  const versions = new Set();
  return ops.slice(index + 1).every(op => {
    if (paired?.has(op) || op.kind === 'coopCache' || op.kind === 'coopQueue' || op.corePatch) return true;
    if (op.kind === 'coop' && !op.control) {
      if (versions.has(op.base)) versions.add(op.id);
      return true;
    }
    if (op.kind === 'coopStart' && op.automatic && versions.has(op.base) ||
        op.kind === 'outline' && (op.base === base || versions.has(op.base)) ||
        op.kind === 'settle' && (op.base === base || versions.has(op.base)) ||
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
  if (!usableReply(reply) || staleSettlement.ambiguous) return null;
  return tailAllowsSettlement(reply, revision) ? reply : null;
}

// Outline edits and old message-level roster edits advance the UI revision,
// but a settlement always belongs to the underlying turn on this swipe.
export function settlementBase(reply, revision) {
  const ops = metadata(reply).ops ?? [];
  const paired = pairedHistory(ops);
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op.id !== revision) continue;
    if (!paired?.has(op) && op.kind !== 'outline' && !(op.kind === 'coop' && !op.control)) break;
    revision = op.base;
  }
  return revision;
}

// A missing settlement still needs recovery while its reply is temporarily a placeholder.
export function unsettledTurn(chat, { board, revision, staleSettlement }) {
  if (!board || !revision || staleSettlement) return null;
  const reply = chat.at(-1);
  if (!reply || reply.is_user || reply.is_system) return null;
  const ops = metadata(reply).ops ?? [];
  const base = settlementBase(reply, revision);
  const turn = ops.find(op => op.kind === 'turn' && op.id === base);
  if (!turn || turn.decision.route === 'refresh' || !tailAllowsSettlement(reply, turn.id) ||
      ops.some(op => op.kind === 'settle' && op.base === turn.id)) return null;
  return turn;
}

export function unsettledReply(chat, snapshot) {
  const reply = chat.at(-1);
  return usableReply(reply) && unsettledTurn(chat, snapshot) ? reply : null;
}

// Use the usual stay/settlement protocol without inserting a node in the chapter.
function eventScene(op, board) {
  const { slot, genre, genreRule, adultMode } = op.event;
  const { title, promptDirection, growthGoal } = slot.capsule;
  const anchor = board?.status === 'active' ? board.nodes[board.currentNodeId] : null;
  const coop = createCoopEvent(slot, 'active');
  // Older invitations did not include a played opening.
  if (op.event.performed || op.event.opening) Object.assign(coop, {
    turnsPlayed: 1, stage: coop.totalTurns === 2 ? 'resolution' : 'question', inlineOpening: true,
  });
  const scene = {
    id: 'coop_event', layer: 0, col: 0, type: 'coop', status: 'current', hydrated: true,
    title, situation: op.event.performed
      ? op.result?.recap || '承接上一楼实际发生的互动，细节以正文为准。'
      : anchor?.recap || anchor?.situation || '承接最近的对话和现场，自然切入本次羁绊事件。',
    script: promptDirection, goal: growthGoal, coop,
    // The main writer can adapt the plan. Only legacy openings used fixed prose.
    ...(op.event.opening && { recap: op.event.opening }),
  };
  return {
    id: op.id, standaloneCoop: true, status: 'active', genre, genreRule, adultMode, sideStory: op.event.sideStory, title,
    premise: scene.situation, currentNodeId: scene.id, nodes: { [scene.id]: scene },
    edges: [], endingNodeIds: [], flags: anchor ? board.flags : [], anchors: [],
  };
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

// Only consult the selected swipes inside this replay. A durable roster edit
// survives branch changes and therefore cannot identify the intended verdict.
function chooseVersion(versions, op, chat, index, end, selectedBase) {
  const peers = versions.filter(v => v.kind === op.kind && v.base === op.base);
  const pinned = metadata(chat[index]).bodyId;
  if (pinned) {
    const selected = peers.find(v => v.id === pinned);
    if (selected) return selected;
  }
  const body = settlementBody(chat[index]);
  const exact = peers.find(v => v.text === body);
  if (exact) return exact;
  const candidates = peers.filter(v => sameSettlementText(v.text, body));
  if (candidates.length < 2) return candidates[0];
  const used = new Set();
  if (candidates.some(v => v.id === selectedBase)) used.add(selectedBase);
  for (let i = index; i <= end; i++) {
    for (const child of metadata(chat[i]).ops ?? []) {
      if (child.kind === 'coopCache' || Number.isInteger(child.rosterAt)) continue;
      if (child.control && !sameSettlementText(child.text, settlementBody(chat[i]))) continue;
      if (candidates.some(v => v.id === child.base)) used.add(child.base);
    }
  }
  return used.size === 1 ? candidates.find(v => used.has(v.id)) : null;
}

// The preceding recap used for scoring must follow the same branch as replay.
export function previousSettlement(chat, index) {
  const message = chat[index];
  const versions = metadata(message).ops?.filter(o => o.kind === 'settle' && !o.corePatch) ?? [];
  const body = settlementBody(message);
  const candidate = versions.findLast(o => o.text === body) ??
    versions.findLast(o => sameSettlementText(o.text, body));
  return candidate && chooseVersion(versions, candidate, chat, index, chat.length - 1);
}

// Only the selected, committed turn may disambiguate the version it actually used.
// Ordinary partial replays and uncommitted swipes never look ahead.
export function beforeTurn(chat, index, chatMetadata, turn) {
  const selected = turn && metadata(chat[index]).ops?.find(op => op.kind === 'turn' && op.id === turn.id && op.base === turn.base);
  return replay(chat, index - 1, chatMetadata, selected?.base);
}

// until is an inclusive message index. Receipts on user messages never advance the board.
export function replay(chat, until = chat.length - 1, chatMetadata, selectedBase, applied) {
  const roster = rosterTimeline(chat, chatMetadata);
  // Classify the message before applying its operations. The opening anchor
  // belongs to the preceding scene, the closing reply to the side story.
  const sideFloors = new Map();
  const history = echoHistory(chat, sideFloors, settlementBody);
  let chapterStart = null;
  const appliedRoster = new Set(), skippedIdle = new Set();
  const changedIdleAffinity = new Set(), releasedInvitations = new Set();
  let boardRevision = null, rosterRevision = null;
  let coop = emptyCoop(), idleStale = null;
  let replayWarning = null, affinityHistory = [];
  // Derived from this branch only. Zero and missing results do not evict actual changes.
  function trackAffinity(floor, base, rows, next, disabled = false) {
    const entries = Object.values(coop.characters).map(c => {
      const row = rows?.find(r => r.id === c.id);
      return { id: c.id, frozen: c.locked, proposed: row?.delta, reason: row?.reason,
        delta: next ? next.characters[c.id].affinity - c.affinity : 0 };
    });
    if (!entries.length) return;
    const status = disabled ? 'disabled' : !next ? 'missing' : rows == null ? 'omitted' : 'settled';
    const record = { floor, base, entries, status };
    const replace = base && affinityHistory.at(-1)?.base === base && affinityHistory.at(-1).floor === floor;
    affinityHistory = [...(replace ? affinityHistory.slice(0,-1) : affinityHistory), record].slice(-30);
  }
  function historyAffinity(rows, floor, base) {
    // Only tolerate valid deltas orphaned by a missing historical profile.
    // Keep other participants, validate malformed rows normally and never
    // rewrite the source journal. Restoring the profile restores its entries.
    const valid = Array.isArray(rows) ? rows.filter(row => {
      if (!id(row?.id) || Object.hasOwn(coop.characters, row.id) ||
          !Number.isSafeInteger(row.delta) || !string(row.reason)) return true;
      replayWarning ??= '第 ' + floor + ' 楼有好感记录找不到对应角色。已保留原记录，请恢复原分支或核对角色档案。';
      return false;
    }) : rows;
    const next = applyAffinity(coop, valid, floor);
    trackAffinity(floor, base, valid, next);
    return next;
  }
  const redos = [];
  let suspended = null, lastMainGenre, invitation;
  // Derive unplayed plans from this swipe's existing queue and opening records.
  // Only an explicit new invitation can send one to the writer again.
  const manualPlans = new Map();
  const deferred = new Map();
  let board = null,
    revision = null,
    lastReview = null,
    completedAt = null,
    staleSettlement = null,
    moves = [];
  const end = !chat.length && roster.size ? 0 : Math.min(chat.length - 1, until);
  for (let i = 0; i <= end; i++) {
    if (board?.sideStory && board.status === 'active') sideFloors.set(i, chapterStart);
    history.select(sideFloors.get(i));
    const msg = chat[i] ?? {};
    const stored = metadata(msg).ops ?? [];
    // Count only usable replies on this branch, never player inputs or placeholders.
    if ((invitation || deferred.size) && usableReply(msg)) {
      if (invitation?.event && invitation.base === revision) {
        manualPlans.set(invitation.event.slot.characterId, invitation.event);
      }
      invitation = undefined;
      for (const [id, remaining] of deferred) {
        if (remaining <= 1) deferred.delete(id);
        else deferred.set(id, remaining - 1);
      }
    }
    const pairs = stored.some(o => o.control?.action === 'dismiss') ? pairedHistory(stored) : null;
    const scheduled = roster.get(i);
    const ops = scheduled ? [...stored] : stored;
    if (scheduled) {
      for (let j = scheduled.length - 1; j >= 0; j--) {
        const { offset, op } = scheduled[j];
        ops.splice(offset, 0, op);
      }
    }
    // Older saves can contain different verdicts for different image placements.
    // Prefer the exact historical revision so subsequent moves retain their base.
    const versions = ops.filter(o => (o.kind === 'settle' && !o.corePatch) || o.kind === 'coopIdle');
    const selected = new Map();
    const matchesText = o => {
      const key = o.kind + ':' + o.base;
      if (!selected.has(key)) selected.set(key, chooseVersion(versions, o, chat, i, end, selectedBase));
      return selected.get(key) === o;
    };
    const ambiguous = op => selected.get(op.kind + ':' + op.base) === null;
    let matchedReview, revisedBase, matchedIdle = false;
    for (const op of ops) {
      const matchesBase = op.base === revision || skippedIdle.has(op.base);
      if (op.kind === 'coopQueue') {
        if (matchesBase) {
          if (op.discardedId) {
            manualPlans.delete(op.discardedId);
            continue;
          }
          invitation = op;
          manualPlans.delete(op.deferredId ?? op.event?.slot.characterId);
          if (op.deferredId) deferred.set(op.deferredId, 2);
        }
        continue;
      }
      if (op.kind === 'coopCache') {
        if (op.base !== revision) continue;
        const cache = roster => {
          const c = roster.characters[op.action.id];
          return c?.locked && c.pendingTargetRank === op.action.capsule?.targetRank
            ? applyCoopAction(roster, op.action) : roster;
        };
        coop = cache(coop);
        for (const restored of redos) {
          restored.coop = cache(restored.coop);
          restored.previous.coop = cache(restored.previous.coop);
        }
        continue;
      }
      if (op.kind === 'coopIdle') {
        // SillyTavern also marks hidden replies as is_system. Hiding a reply
        // must not invalidate its saved score or the chapter based on it.
        if (!matchesBase || msg.is_user || staleSettlement) continue;
        if (!matchesText(op)) {
          if (ambiguous(op)) {
            staleSettlement = { index: i, base: revision, ambiguous: true };
            continue;
          }
          // A prior plan can be superseded by a continuation on this swipe.
          if (op.event && selected.get(op.kind + ':' + op.base)) continue;
          if (op.event && i < end) {
            staleSettlement = { index: i, base: revision };
            continue;
          }
          idleStale = { index: i, base: revision };
          skippedIdle.add(op.id);
          for (const row of op.affinity ?? []) changedIdleAffinity.add(row.id);
          continue;
        }
        // Older saves may contain multiple chained settlements for the same
        // normalized body. Keep their revision chain, count the activity once.
        if (!matchedIdle && !op.triggerOnly) coop = historyAffinity(op.affinity, i + 1);
        if (!matchedIdle) history.remember(op, i, null, op, history.data.records.has(op.echo?.id) && op.echo);
        matchedIdle = true;
        idleStale = null;
      } else if (op.kind === 'coopStart') {
        if (!matchesBase || staleSettlement || !op.event) continue;
      } else if (op.kind === 'coop') {
        if (op.control) {
          if (!matchesBase || staleSettlement) continue;
          if (!sameSettlementText(op.text, settlementBody(msg)) && !pairs?.has(op)) continue;
          if (!releasedInvitations.has(op.control.nodeId)) {
            const next = applyCoopControl(board, op.control, { fromHistory: true });
            coop = archiveCoop(coop, board, next, i + 1, op.control.reason);
            history.archive(coop, board.nodes[board.currentNodeId].coop?.characterId, i + 1);
            board = next;
          }
        } else {
          const durable = Number.isInteger(op.rosterAt);
          if (!durable && !matchesBase && staleSettlement?.index !== i || appliedRoster.has(op.id)) continue;
          redos.length = 0;
          appliedRoster.add(op.id);
          rosterRevision = op.id;
          if (suspended) suspended.board = updateRoster(suspended.board, coop, op).board;
          ({ board, coop } = updateRoster(board, coop, op));
          history.edited(op.action, coop);
          if (op.action.type === 'import') manualPlans.clear();
          else manualPlans.delete(op.action.id);
          if (suspended && !board.nodes[board.currentNodeId].coop) {
            ({ board, lastReview, completedAt } = suspended);
            suspended = null;
          }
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
        suspended = null;
        chapterStart = i;
        const snapshot = op.board;
        board = prepareBoard(object(snapshot) && !Object.hasOwn(snapshot, 'genre')
          ? { ...snapshot, genre: 'adventure' } : snapshot);
        history.enter(board.sideStory ? chapterStart : undefined);
        if (!board.sideStory) {
          history.earlier(op, i);
          const { genre, genreRule, adultMode, sideStory } = board;
          lastMainGenre = { genre, genreRule, adultMode, sideStory };
        }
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
          const previous = moves.pop();
          const removed = board.endedEarly ? [] : history.undo(previous.echoMark);
          redos.push({ previous, boardRevision, board, lastReview, completedAt, coop, affinityHistory, removed });
          // Undoing a manual close keeps affinity earned during the interlude.
          if (!board.endedEarly) ({ coop, affinityHistory } = previous);
          ({ board, lastReview, completedAt } = previous);
        } else if (op.kind === 'redo') {
          if (!redos.length) continue;
          const restored = redos.pop();
          moves.push(restored.previous);
          history.redo(restored.removed);
          ({ boardRevision, board, lastReview, completedAt, coop, affinityHistory } = restored);
        } else if (op.kind === 'outline') {
          // Rejudging an edited reply may have passed or replaced this act.
          if (op.beats) {
            // A rejudged turn used its pre-turn plan. Do not overlay a rewrite
            // made for the discarded body on the same IDs before its settlement.
            if (boardRevision !== revisedBase) board = reviseBeats(board, op.beats);
          } else if (board.status === 'active' && op.from > board.nodes[board.currentNodeId].layer + 1 &&
              board.chapterPlan?.acts.some(a => a.from === op.from)) board = editAct(board, op.from, op.goal);
        } else if (op.kind === 'finish') {
          if (board.status !== 'active') continue;
          moves.push({ board, lastReview, completedAt, coop, affinityHistory, echoMark:history.mark });
          board = finishChapter(board);
          completedAt = i;
        } else if (op.kind === 'turn') {
          // A correction belongs only to its exact body. Resolve it before the
          // move so restoring an old body and undoing a move remain reversible.
          const settlement = ops.find(s => s.kind === 'settle' && s.base === op.id &&
            (s.revisedDecision || op.reviewText !== undefined) && matchesText(s));
          if (settlement?.revisedDecision) revisedBase = op.id;
          const decision = settlement?.revisedDecision ?? op.decision;
          // A source edit can retract the very exit used by this later move.
          if (decision.target?.startsWith('echo_') && !board.nodes[decision.target]) {
            staleSettlement = { index:i, base:revision };
            continue;
          }
          const next = transition(board, decision, {
            fromHistory: true, floor: i + 1, deferExits: settlement?.revisedDecision ? decision.deferExits === true : op.deferExits === true,
          });
          if (board.currentNodeId !== next.currentNodeId || decision.route === 'replan')
            moves.push({ board, lastReview, completedAt, coop, affinityHistory, echoMark:history.mark });
          history.turn(op, i);
          if (board.status !== 'completed' && next.status === 'completed') completedAt = i;
          if (decision.route !== 'refresh') {
            if (!board.sideStory) trackAffinity(i + 1, op.id, undefined, undefined, op.postDisabled);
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
            if (sameSettlementText(op.reviewText, settlementBody(msg))) matchedReview = op.id;
            // Player-authored act goals can still apply to the revised turn.
            // Edits based on a particular settlement stay versioned.
            else if (!settlement) staleSettlement = { index: i, base: op.id };
          }
        } else if (op.kind === 'settle') {
          if (op.corePatch === true) {
            if (!sameSettlementText(op.text, settlementBody(msg)) || board.status !== 'completed' || staleSettlement) continue;
            board = settleBoard(board, op.result, i + 1, { corePatch: true });
            applied?.add(op);
            // Overlay only achievement/core/title/summary without advancing revision or duplicating affinity history.
            continue;
          }
          if (!matchesText(op)) {
            if (ambiguous(op)) {
              staleSettlement = { index: i, base: op.base, ambiguous: true };
            } else if (matchedReview !== op.base) {
              staleSettlement = { index: i, base: op.base };
              if (op.base === boardRevision) revision = boardRevision;
            }
            continue;
          }
          const echo = history.data.records.has(op.result.echo?.id) && op.result.echo;
          const next = settleBoard(board, op.result, i + 1, { fromHistory:true, echo, facts:history.data.facts });
          history.remember(op, i, board, op.result, echo);
          if (!board.sideStory) {
            coop = historyAffinity(op.result.coopAffinity, i + 1, op.base);
            coop = archiveCoop(coop, board, next, i + 1);
            history.archive(coop, board.nodes[board.currentNodeId].coop?.characterId, i + 1, op);
          }
          board = next;
          staleSettlement = null;
        } else continue;
      }
      if (op.event && ['coopStart', 'coopIdle', 'settle'].includes(op.kind)) {
        const { characterId, targetRank } = op.event.slot;
        if (suspended || coop.characters[characterId]?.pendingTargetRank !== targetRank ||
            !queuedCoop(coop, board).pendingQueue.includes(characterId)) continue;
        manualPlans.delete(characterId);
        suspended = { board, lastReview, completedAt, boardRevision };
        board = eventScene(op, board);
        lastReview = completedAt = null;
      } else if (suspended) {
        const event = board.nodes[board.currentNodeId].coop;
        if (event.status !== 'active') {
          // Never undo an earned rank with a movement predating the event.
          if (event.status !== 'missed') moves = [];
          else {
            deferred.set(event.characterId, 2);
            boardRevision = suspended.boardRevision;
          }
          const boon = board.flags.find(f => f.id === event.boonId);
          ({ board, lastReview, completedAt } = suspended);
          suspended = null;
          if (boon && board?.status === 'active') {
            const flag = { ...boon, id: 'coop_boon_event_' + event.capsuleId };
            board = { ...board, flags: [...board.flags, flag] };
          }
        }
      }
      if (op.kind !== 'undo' && op.kind !== 'redo') redos.length = 0;
      applied?.add(op);
      // Edits on this branch do not consume the next reply or rewrite the saved queue entry.
      if (invitation?.event && invitation.base === revision &&
          (['outline', 'undo', 'redo'].includes(op.kind) || (op.kind === 'turn' && op.decision.route === 'refresh'))) {
        invitation = { ...invitation, base:op.id };
      }
      revision = op.id;
      // Preserve the original turn as the base for a later first settlement.
      if (op.kind !== 'redo' && op.kind !== 'outline' && (op.kind !== 'coop' ||
          (op.control && op.control.action !== 'dismiss'))) boardRevision = revision;
      skippedIdle.clear();
    }
  }
  const activeSideStart = board?.sideStory && board.status === 'active' ? chapterStart : null;
  history.select(activeSideStart ?? undefined);
  return { board, revision, rosterRevision, replayWarning, echoes:history.data, lastReview, completedAt, staleSettlement, canUndo: !suspended && !!moves.length,
    canRedo: !!redos.length, redoFinish: !!redos.at(-1)?.board.endedEarly,
    sideFloors, activeSideStart,
    ...(manualPlans.size && { manualPlans }),
    ...(invitation?.event && invitation.base === revision && { scheduledCoop: invitation.event }),
    ...(board?.sideStory && lastMainGenre && { lastMainGenre }),
    ...(deferred.size && { cooldownIds: [...deferred.keys()] }),
    affinityHistory, coop: queuedCoop(queuedCoop(coop, suspended?.board), board), idleStale: idleStale?.index === until ? idleStale : null };
}
export const foldBoardState = (chat, until, chatMetadata) => replay(chat, until, chatMetadata).board;
