import { check, id, object, string } from './types.js';

export const COOP_TRIGGERS = {
  map: '路线图羁绊格（默认）',
  manual: '手动触发',
  auto: '章间自动触发',
  always: '随时自动触发（副本中和章间）',
};

export function coopTrigger(settings) {
  return Object.hasOwn(COOP_TRIGGERS, settings?.coopTrigger) ? settings.coopTrigger : 'map';
}

export function autoBetweenChapters(settings) {
  return ['auto', 'always'].includes(coopTrigger(settings));
}

export function autoInChapter(settings, board) {
  return coopTrigger(settings) === 'always' && board?.status === 'active' && !board.sideStory &&
    !board.standaloneCoop && board.nodes[board.currentNodeId]?.coop?.status !== 'active';
}

export const COOP_THRESHOLDS = {
  4: [30, 60, 90, 100],
  7: [15, 30, 45, 60, 75, 90, 100],
  10: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
};
export const emptyCoop = () => ({ characters: {}, capsules: {}, pendingQueue: [] });
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

// Minimal mode only needs a timing check for an already eligible character.
export function hasReadyCandidate({ coop, cooldownIds }) {
  return coop.pendingQueue.some(id => !cooldownIds?.includes(id));
}

// The scoring prompt allows up to eight affinity points in one reply.
export function canAutoTrigger(coop, c, score, cooldownIds) {
  const threshold = COOP_THRESHOLDS[c.rankPlan]?.[c.rank ?? 0];
  return !cooldownIds?.includes(c.id) && (coop.pendingQueue.includes(c.id) ||
    (score && !c.locked && threshold !== undefined && c.affinity + 8 >= threshold));
}

export function reachesCoopThreshold(coop, rows) {
  return rows?.some(({ id, delta }) => {
    const c = coop.characters[id];
    return c && !c.locked && delta > 0 && c.affinity + delta >= COOP_THRESHOLDS[c.rankPlan][c.rank];
  }) ?? false;
}

function lockAtThreshold(state, c) {
  const threshold = COOP_THRESHOLDS[c.rankPlan][c.rank];
  if (threshold !== undefined && c.affinity >= threshold) {
    c.affinity = threshold;
    c.locked = true;
    c.pendingTargetRank = c.rank + 1;
    if (!state.pendingQueue.includes(c.id)) state.pendingQueue.push(c.id);
  }
}

const nameKey = name => name.normalize('NFKC').toLowerCase();

function profile(input, current) {
  check(id(input.id) && string(input.name), '请填写有效的角色名和编号');
  const rankPlan = input.rankPlan ?? current?.rankPlan;
  check([4, 7, 10].includes(rankPlan) && (!current || rankPlan === current.rankPlan), '建档后的阶数不能更改');
  const aliases = input.aliases ?? current?.aliases ?? [];
  check(Array.isArray(aliases) && aliases.every(string), '角色别名无效');
  const seen = new Set([nameKey(input.name.trim())]);
  const names = aliases.map(name => name.trim()).filter(name => {
    const key = nameKey(name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  check(names.length <= 12, '每名角色最多 12 个别名');
  const initialAffinity = input.initialAffinity ?? current?.initialAffinity ?? 0;
  check(integer(initialAffinity, 0, 100) && (!current || current.initialAffinity === initialAffinity), '初始好感无效');
  const notes = input.notes ?? current?.notes ?? '';
  check(typeof notes === 'string', '补充设定应为文字');
  const createdAt = current?.createdAt ?? input.createdAt;
  check(string(createdAt), '缺少建档时间');
  return { id: input.id, name: input.name.trim(), aliases: names, notes, rankPlan, initialAffinity, createdAt };
}

export function applyCoopAction(before, action) {
  const state = structuredClone(before);
  if (action.type === 'import') return validatedCoop(action.data);
  check(id(action.id), '角色编号无效');
  const c = state.characters[action.id];
  if (action.type === 'add' || action.type === 'edit') {
    check(action.type === 'add' ? !c : !!c, '角色档案已经改变');
    const data = profile(action, c);
    const names = new Set([data.name, ...data.aliases].map(nameKey));
    check(!Object.values(state.characters).some(other => other.id !== data.id &&
      [other.name, ...other.aliases].some(name => names.has(nameKey(name)))), '姓名或别名已由其他角色使用');
    if (c) {
      // Keep the ID for legacy history. Active nodes own a separate, frozen copy.
      if (state.capsules[c.id] && (c.name !== data.name || c.notes !== data.notes ||
          JSON.stringify(c.aliases) !== JSON.stringify(data.aliases))) state.capsules[c.id].stale = true;
      Object.assign(c, data);
    }
    else {
      const entry = { ...data, affinity: data.initialAffinity, rank: 0, locked: false, pendingTargetRank: null,
        relationship: '', summaries: [], failures: [], affinityLog: [] };
      state.characters[data.id] = entry;
      lockAtThreshold(state, entry);
    }
  } else {
    check(c, '角色档案不存在');
    if (action.type === 'delete') {
      delete state.characters[c.id];
      delete state.capsules[c.id];
      state.pendingQueue = state.pendingQueue.filter(i => i !== c.id);
    } else if (action.type === 'cache') {
      validateCapsule(action.capsule, c);
      state.capsules[c.id] = structuredClone(action.capsule);
    } else if (action.type === 'correct') {
      const item = c.summaries.find(s => s.rank === action.rank);
      const edit = action.summary;
      check(item && object(edit) && ['summary','choice','result','change'].every(k => string(edit[k])) &&
        ['openThreads','resolvedThreads'].every(k => Array.isArray(edit[k]) && edit[k].every(string)),
        '请选择已归档的阶级并补全摘要');
      for (const key of ['summary','choice','result','change','openThreads','resolvedThreads']) {
        if (state.capsules[c.id] && JSON.stringify(item[key]) !== JSON.stringify(edit[key]))
          state.capsules[c.id].stale = true;
        item[key] = structuredClone(edit[key]);
      }
    } else throw new Error('未知羁绊操作');
  }
  return state;
}

export function coopSlot(character, capsule) {
  validateCapsule(capsule, character);
  const { title, form, coreIssue, growthGoal, promptDirection, requiresRelationship, boonIdea, beatPlan } = capsule;
  return {
    characterId: character.id, characterName: character.name, targetRank: capsule.targetRank,
    capsuleId: capsule.id, totalTurns: beatPlan.length,
    capsule: { title, form, coreIssue, growthGoal, promptDirection, requiresRelationship, boonIdea, beatPlan },
  };
}

function validateCapsule(capsule, c) {
  check(object(capsule) && id(capsule.id) && capsule.characterId === c.id && c.locked &&
    capsule.targetRank === c.pendingTargetRank, '胶囊与角色待升阶不匹配');
  check(['title','form','coreIssue','growthGoal','promptDirection','boonIdea'].every(k => string(capsule[k])) &&
    Array.isArray(capsule.beatPlan) && [2, 3].includes(capsule.beatPlan.length) && capsule.beatPlan.every(string) &&
    capsule.requiresRelationship === (capsule.targetRank === c.rankPlan - 1), '事件胶囊格式无效');
}

export function applyAffinity(before, rows, floor) {
  if (rows === undefined) return before;
  check(Array.isArray(rows), '好感结算应为列表');
  const state = structuredClone(before), seen = new Set();
  for (const row of rows) {
    check(id(row?.id) && Object.hasOwn(state.characters, row.id) && !seen.has(row.id) &&
      Number.isSafeInteger(row.delta) && string(row.reason), '好感角色、变化量或原因无效');
    seen.add(row.id);
    // A reported zero means no interaction. Frozen non-zero proposals still matter.
    if (row.delta === 0) continue;
    const c = state.characters[row.id], frozen = c.locked, previous = c.affinity;
    if (!frozen) {
      c.affinity = Math.max(0, Math.min(100, previous + row.delta));
      lockAtThreshold(state, c);
    }
    c.affinityLog.push({ floor, delta: c.affinity - previous, proposed: row.delta, reason: row.reason,
      frozen, affinity: c.affinity });
    c.affinityLog = c.affinityLog.slice(-30);
  }
  return state;
}

// Only the active node can finish an event. Replaying an unchanged finished node has no effect.
export function archiveCoop(before, oldBoard, board, floor, reason) {
  const old = oldBoard?.nodes[oldBoard.currentNodeId]?.coop, n = board?.nodes[board.currentNodeId]?.coop;
  if (!n || old?.status !== 'active' || old.capsuleId !== n.capsuleId ||
      !['completed', 'failed'].includes(n.status)) return before;
  const state = structuredClone(before), c = state.characters[n.characterId];
  check(c?.locked && c.pendingTargetRank === n.targetRank, '本格与角色当前阶级不一致');
  const common = { rank: n.targetRank, floor, title: n.capsule.title, form: n.capsule.form, coreIssue: n.capsule.coreIssue };
  delete state.capsules[c.id];
  if (n.status === 'failed') {
    c.failures.push({ ...common, reason: reason || '本阶未达成' });
    return state;
  }
  const a = n.archive;
  check(object(a), '缺少羁绊归档');
  c.summaries.push({ ...common, summary: a.result, choice: a.choice, result: a.result, change: a.change,
    openThreads: a.openHooks, resolvedThreads: a.resolvedHooks });
  c.rank++;
  c.pendingTargetRank = null;
  c.locked = false;
  if (n.confirmedRelationship) c.relationship = n.confirmedRelationship;
  state.pendingQueue = state.pendingQueue.filter(i => i !== c.id);
  return state;
}

// Replacing a board frees unplayed invitations. Give them first pick of limited slots.
export function chapterCoopIds({ coop, board }, settings) {
  if (coopTrigger(settings) !== 'map') return [];
  const queue = (coop?.pendingQueue ?? []).filter(id => Object.hasOwn(coop.characters, id));
  if (!coop?.readyOrder) return queue;
  const unplayed = new Set(Object.values(board.nodes)
    .filter(n => n.coop?.status === 'pending' && n.status !== 'missed')
    .map(n => n.coop.characterId));
  return [...coop.readyOrder.filter(id => unplayed.has(id)), ...queue];
}

export function queuedCoop(state, board) {
  if (board?.status !== 'active') return state;
  const placed = new Set(Object.values(board.nodes).filter(n => n.coop && n.status !== 'missed' &&
    ['pending','active'].includes(n.coop.status)).map(n => n.coop.characterId));
  if (!placed.size) return state;
  return { ...state, readyOrder: state.readyOrder ?? state.pendingQueue, pendingQueue: state.pendingQueue.filter(id => !placed.has(id)) };
}

function validatedCoop(value) {
  check(object(value?.characters) && object(value.capsules) && Array.isArray(value.pendingQueue), '羁绊档案结构无效');
  let state = emptyCoop();
  for (const [key, c] of Object.entries(value.characters)) {
    check(key === c?.id, '角色编号不一致');
    state = applyCoopAction(state, { ...c, type: 'add' });
    const threshold = COOP_THRESHOLDS[c.rankPlan][c.rank] ?? 101;
    check(integer(c.rank, 0, c.rankPlan) && integer(c.affinity, 0, Math.min(100,threshold)) &&
      c.locked === (c.affinity === threshold) && c.pendingTargetRank === (c.locked ? c.rank + 1 : null) &&
      (c.rank >= c.rankPlan - 1 ? ['friend','lover'].includes(c.relationship) : c.relationship === '') &&
      Array.isArray(c.summaries) && c.summaries.length === c.rank &&
      c.summaries.every((s,i) => s?.rank === i+1 && string(s.summary) && string(s.choice) && string(s.result) &&
        string(s.change) && Array.isArray(s.openThreads) && s.openThreads.every(string) && Array.isArray(s.resolvedThreads) && s.resolvedThreads.every(string)) &&
      Array.isArray(c.failures) && c.failures.every(f=>integer(f?.rank,1,c.rankPlan) && string(f.reason)) &&
      Array.isArray(c.affinityLog) && c.affinityLog.length <= 30 && c.affinityLog.every(e=>integer(e?.floor,1,Number.MAX_SAFE_INTEGER) &&
        Number.isInteger(e.delta) && string(e.reason) && typeof e.frozen === 'boolean' && integer(e.affinity,0,100)), '角色进度或历史记录无效');
    for (const field of ['affinity','rank','locked','pendingTargetRank','relationship','summaries','failures','affinityLog'])
      state.characters[key][field] = structuredClone(c[field]);
  }
  const queue = value.pendingQueue;
  check(new Set(queue).size === queue.length && queue.every(i=>id(i) && state.characters[i]?.locked) &&
    Object.values(state.characters).every(c=> !c.locked || queue.includes(c.id)), '待编入队列无效');
  state.pendingQueue = queue.slice();
  for (const [key, capsule] of Object.entries(value.capsules)) {
    check(id(key) && state.characters[key], '胶囊角色无效');
    validateCapsule(capsule,state.characters[key]);
    state.capsules[key] = structuredClone(capsule);
  }
  return state;
}

export function exportCoop(state, owner) {
  check(string(owner), '请先打开聊天');
  // Placed events are omitted from the UI queue; they still own their threshold.
  const {characters,capsules,pendingQueue,readyOrder} = state;
  return JSON.stringify({ format:'storygrid-coop-1', owner, data:{characters,capsules,pendingQueue:readyOrder ?? pendingQueue} },null,2);
}
export function importCoop(text, owner) {
  const file = JSON.parse(text);
  check(file?.format === 'storygrid-coop-1' && string(owner) && string(file.owner) &&
    (file.owner === owner || legacyGroupOwner(file.owner, owner)), '只能恢复当前聊天导出的羁绊档案');
  return validatedCoop(file.data);
}

// Older group exports included the current speaker. Personal chats remain exact matches.
function legacyGroupOwner(saved, current) {
  try {
    const a = JSON.parse(saved), b = JSON.parse(current);
    return Array.isArray(a) && a.length === 3 && Array.isArray(b) && b.length === 3 &&
      (string(b[0]) || Number.isSafeInteger(b[0])) && b[1] === null && string(b[2]) &&
      a[0] === b[0] && a[2] === b[2] && string(a[1]);
  } catch { return false; }
}

// Removing a roster entry can release a scheduled invitation, including the
// current cell. Preserve its scene, position and links so the chapter can proceed.
export function reconcileCoopSlots(board, previous, next, release = true) {
  if (board?.status !== 'active') return board;
  const released = Object.values(board.nodes).filter(n => {
    const e = n.coop;
    if (!release || !e || !['pending','active'].includes(e.status)) return false;
    const c = next.characters[e.characterId];
    return !c || c.rankPlan !== previous.characters[e.characterId]?.rankPlan || c.pendingTargetRank !== e.targetRank;
  });
  const renamed = Object.values(board.nodes).filter(n => n.coop &&
    next.characters[n.coop.characterId] && n.coop.characterName !== next.characters[n.coop.characterId].name);
  if (!released.length && !renamed.length) return board;
  const updated = structuredClone(board);
  for (const {id, coop} of renamed) updated.nodes[id].coop.characterName = next.characters[coop.characterId].name;
  for (const {id} of released) {
    updated.nodes[id].type = 'story';
    delete updated.nodes[id].coop;
  }
  return updated;
}
