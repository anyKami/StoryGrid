import { check, string } from './types.js';
import { metadata, replay, sameSettlementText, settlementBody, writeMetadata } from './state.js';

// A new chapter can explicitly resume the pre-settlement revision after an
// edit. Older children (even an undo/finish) do not make that fork current.
function recoveryBranch(chat) {
  const bypassed = new Set(), resumed = new Map(), referenced = new Set();
  for (let i = chat.length - 1; i >= 0; i--) {
    const ops = metadata(chat[i]).ops ?? [];
    for (let j = ops.length - 1; j >= 0; j--) {
      const op = ops[j];
      if (!Object.hasOwn(op, 'base')) continue;
      const next = resumed.get(op.base);
      if (next && (op.kind === 'settle' || op.kind === 'coopIdle' || op.control) &&
          !(op.kind === 'coopIdle' && next.kind === 'coopIdle' && next.index === i))
        bypassed.add(op.id);
      if (!next && ['start', 'turn', 'coopStart', 'coopIdle'].includes(op.kind))
        resumed.set(op.base, { kind: op.kind, index: i });
    }
  }
  for (const message of chat) {
    for (const op of metadata(message).ops ?? []) {
      if (op.kind === 'coopCache' || Number.isInteger(op.rosterAt)) continue;
      if (bypassed.has(op.base)) bypassed.add(op.id);
      if (!bypassed.has(op.id)) referenced.add(op.base);
    }
  }
  return { bypassed, referenced };
}

function selectVersion(message, index, { bypassed, referenced }, choose, characters) {
  const { ops: stored = [], bodyId } = metadata(message);
  const ops = stored.filter(op => !bypassed.has(op.id));
  const results = ops.filter(op => (op.kind === 'settle' || op.kind === 'coopIdle') && string(op.text));
  const reviews = ops.filter(op => op.kind === 'turn' && string(op.reviewText));
  const controls = ops.filter(op => op.control && string(op.text));
  const versions = results.length ? results : reviews.length ? reviews : controls;
  if (!versions.length || message.is_user) return;
  const body = settlementBody(message);
  if (bodyId && string(body)) return;
  const matches = versions.filter(op => sameSettlementText(op.text ?? op.reviewText, body));
  if (matches.length === 1 || reviews.some(op => sameSettlementText(op.reviewText, body))) return;
  if (matches.filter(op => op.text === body).length === 1) return;
  const candidates = matches.length ? matches : versions;
  const used = candidates.filter(op => referenced.has(op.id));
  if (used.length === 1) return used[0];
  if (candidates.length === 1) return candidates[0];
  // Controls replay together by text. Settlements with identical text can
  // still award different affinity or route outcomes and must stay separate.
  const options = used.length ? used : candidates;
  if (versions === controls && options.every(op => op.text === options[0].text)) return options[0];
  const selected = choose?.(index, options, characters);
  check(options.includes(selected), '第 ' + (index + 1) + ' 条消息有多个结算版本，未选择，未修改存档');
  return selected;
}

// Stage only the selected slots. Keep all text, operations and other swipes intact.
export function planRecovery(chat, chatMetadata, choose) {
  const branch = recoveryBranch(chat);
  const before = new Set();
  const { coop } = replay(chat, undefined, chatMetadata, undefined, before);
  const changes = [];
  const preview = chat.map((message, index) => {
    const op = selectVersion(message, index, branch, choose, coop.characters);
    if (!op) return message;
    const copy = { ...message };
    if (message.swipe_info) copy.swipe_info = message.swipe_info.slice();
    writeMetadata(copy, { bodyId: op.id });
    changes.push({ index, message, copy, id: op.id, swipe: message.swipe_id });
    return copy;
  });
  if (!changes.length) return { changes };
  const applied = new Set();
  const snapshot = replay(preview, undefined, chatMetadata, undefined, applied);
  check(!snapshot.staleSettlement, '第 ' + (snapshot.staleSettlement?.index + 1) + ' 条消息仍无法衔接，未修改存档');
  // The preview clones operations on changed swipes. Compare IDs, including
  // standalone Coop events opened by an automatic settlement.
  const appliedIds = new Set([...applied].map(op => op.id));
  for (const op of before) {
    if (op.kind === 'start' || op.event)
      check(appliedIds.has(op.id), '恢复会中断已有章节或羁绊事件，未修改存档');
  }
  for (const { copy, index, id } of changes) {
    const selected = metadata(copy).ops.find(op => op.id === id);
    check(applied.has(selected), '第 ' + (index + 1) + ' 条消息的结算无法接入当前分支，未修改存档');
  }
  return { changes, snapshot };
}

// Retain the original metadata references for rollback, including if the user
// switches swipes while saveChat is pending. Do not replace unrelated extras.
export function bindRecovery(changes) {
  const writes = [], created = [];
  const bind = (target, source) => {
    const previous = target.extra?.storyGridMap;
    const next = source.extra.storyGridMap;
    target.extra = { ...target.extra, storyGridMap: next };
    writes.push({ target, previous, next });
  };
  const rollback = () => {
    for (const { target, previous, next } of writes) {
      if (target.extra?.storyGridMap !== next) continue;
      if (previous) target.extra.storyGridMap = previous;
      else delete target.extra.storyGridMap;
    }
    // An empty swipe_info entry shadows legacy data held only in message.extra.
    for (const { message, slots, swipe, slot, length, hadSlots } of created) {
      if (slots[swipe] !== slot || Object.keys(slot).length !== 1 || Object.keys(slot.extra).length) continue;
      delete slots[swipe];
      if (slots.length === swipe + 1 && length <= swipe) slots.length = length;
      if (!hadSlots && message.swipe_info === slots && !slots.length) delete message.swipe_info;
    }
  };
  try {
    for (const { message, copy, swipe } of changes) {
      bind(message, copy);
      if (Number.isInteger(swipe)) {
        const hadSlots = !!message.swipe_info;
        const slots = message.swipe_info ??= [];
        if (!slots[swipe]) {
          const slot = {};
          created.push({ message, slots, swipe, slot, length: slots.length, hadSlots });
          slots[swipe] = slot;
        }
        bind(slots[swipe], copy.swipe_info[swipe]);
      }
    }
  } catch (error) {
    rollback();
    throw error;
  }
  return rollback;
}
