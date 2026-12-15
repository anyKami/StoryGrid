import { check, object, string } from './types.js';
import { visibleEnding } from './board.js';

// Act ranges use the numbers players see. The map's layer is zero-based.
export function actRanges(first, last) {
  const count = last - first + 1;
  const size = count <= 5 ? 2 : count <= 8 ? 3 : count <= 12 ? 4 : 5;
  const start = i => first + Math.floor(count * i / size);
  return Array.from({ length: size }, (_, i) => ({ from: start(i), to: start(i + 1) - 1 }));
}

const arcs = {
  2: ['铺垫与发展', '高潮与收束'],
  3: ['铺垫与诱因', '发展与转折', '高潮与收束'],
  4: ['铺垫与诱因', '发展与转折', '矛盾爆发', '结局与余波'],
  5: ['铺垫与诱因', '发展与投入', '中段转折', '矛盾爆发', '结局与余波'],
};

export function actPhase(acts, act) {
  const index = acts.indexOf(act);
  // Replanning may splice a short new arc onto several completed acts.
  return arcs[acts.length]?.[index] ?? (index === acts.length - 1 ? '结局与余波' :
    index === acts.length - 2 ? '矛盾爆发' : index === 0 ? '铺垫与诱因' : '发展与转折');
}

export function chapterIntent(options) {
  const intent = {};
  for (const key of ['chapterGoal', 'endingPreference']) {
    if (string(options[key])) intent[key] = options[key].trim();
  }
  return intent;
}

// Ranges are never taken from model output. If a writer omits a beat, use
// a broad objective, not a speculative outcome or a hidden node's title.
export function writeActs(ranges, outline, rhythm, adultMode) {
  const goals = rhythm ?? (adultMode === 'focus' ? [
    '在当前处境中回应一次私人邀约', '选择彼此愿意尝试的相处方式', '面对亲密愿望与现实安排的冲突',
    '在亲密邀请和原有承诺之间作出选择', '回应相处后的变化，留下下一次相见的契机',
  ] : null);
  const phases = [
    ['弄清处境，选择切入点', '从当前局势中找到值得追查的问题'],
    ['尝试第一种办法', '让人物的反应改变可行的办法'],
    ['面对阻碍，寻找突破口', '原有办法遇到阻力，留下新的选择'],
    ['权衡已经付出的代价', '让早先的选择影响最后的取舍'],
    ['回应本章目标，承担选择的后果', '根据实际得失收束本章，留下余波'],
  ];
  return ranges.map(({ from, to }, i) => {
    const row = Array.isArray(outline) && outline.length === ranges.length ? outline[i] : null;
    const [goal, turn] = phases[Math.round(i * (phases.length - 1) / (ranges.length - 1))];
    const first = Math.floor(i * phases.length / ranges.length);
    const end = Math.floor((i + 1) * phases.length / ranges.length);
    const fallback = goals?.slice(first, end).join('，') || goal;
    return {
      from, to,
      goal: string(row?.goal) ? row.goal.trim() : fallback,
      turn: string(row?.turn) ? row.turn.trim() : turn,
    };
  });
}

export function canReviseEnding(board, node) {
  return node.status === 'fog' && !node.hydrated && visibleEnding(board, node);
}

export function editAct(board, from, goal) {
  const act = board?.chapterPlan?.acts.find(a => a.from === from);
  check(board?.status === 'active' && act && act.from > board.nodes[board.currentNodeId].layer + 1,
    '只能调整尚未开始的阶段目标');
  check(string(goal), '阶段目标不能为空');
  if (act.goal.trim() === goal.trim()) return board;
  const acts = board.chapterPlan.acts.map(a => a === act ? { ...a, goal: goal.trim(), turn: '按玩家新目标和现场变化安排转折', edited: true } : a);
  return { ...board, chapterPlan: { ...board.chapterPlan, acts } };
}

// Only a settlement of actual prose can correct the active scene. A future
// plan update has no authority to revise an ongoing act or an edited goal.
export function reconcileScene(board, scene) {
  const node = board.nodes[board.currentNodeId];
  if (board.status !== 'active' || node.coop || !object(scene) || scene.id !== node.id) return;
  const layer = node.layer + 1;
  const act = board.chapterPlan?.acts.find(a => a.from <= layer && layer <= a.to);
  if (!act || scene.from !== act.from || !string(scene.situation)) return;
  node.situation = scene.situation.trim();
  if (!act.edited && string(scene.goal)) act.goal = scene.goal.trim();
}

// Corrections are optional. A stale or inapplicable suggestion must not undo a
// valid movement, settlement or unlock. Only copy narrative fields.
export function reviseFuture(board, updates, before = board) {
  if (!object(updates) || board.status !== 'active') return;
  const layer = board.nodes[board.currentNodeId].layer + 1;
  if (board.chapterPlan && Array.isArray(updates.acts)) {
    for (const row of updates.acts) {
      const act = board.chapterPlan.acts.find(a => a.from === row?.from);
      if (!act || act.from <= layer || act.edited) continue;
      if (string(row.goal)) act.goal = row.goal.trim();
      if (string(row.turn)) act.turn = row.turn.trim();
    }
  }
  if (Array.isArray(updates.endings)) {
    for (const row of updates.endings) {
      if (!board.endingNodeIds.includes(row?.id)) continue;
      const end = board.nodes[row.id];
      // A key awarded by this very reply was still locked at request time.
      if (!canReviseEnding(before, end)) continue;
      if (string(row.title)) end.title = row.title.trim();
      if (string(row.situation)) end.situation = row.situation.trim();
    }
  }
}
