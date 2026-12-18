import { check, string } from './types.js';
import { metadata, replay, sameSettlementText, settlementBody, writeMetadata } from './state.js';

function selectVersion(message, index, referenced, choose) {
  const { ops = [], bodyId } = metadata(message);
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
  const selected = choose?.(index, candidates);
  check(candidates.includes(selected), '第 ' + (index + 1) + ' 条消息有多个结算版本，未选择，未修改存档');
  return selected;
}

// Stage only the selected slots. Keep all text, operations and other swipes intact.
export function planRecovery(chat, chatMetadata, choose) {
  const referenced = new Set();
  for (const message of chat) {
    for (const op of metadata(message).ops ?? []) {
      if (op.kind !== 'coopCache' && !Number.isInteger(op.rosterAt)) referenced.add(op.base);
    }
  }
  const changes = [];
  const preview = chat.map((message, index) => {
    const op = selectVersion(message, index, referenced, choose);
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
