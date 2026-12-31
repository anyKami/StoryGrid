import { check, getGenre, object, string } from './types.js';
import { visibleEnding } from './board.js';

// Act ranges use the numbers players see. The map's layer is zero-based.
export function actRanges(first, last) {
  const count = last - first + 1;
  const size = count <= 5 ? 2 : count <= 8 ? 3 : count <= 12 ? 4 : 5;
  const start = i => first + Math.floor(count * i / size);
  return Array.from({ length: size }, (_, i) => ({ from: start(i), to: start(i + 1) - 1 }));
}

// One grouping for the outline request, missing goals and visible phase labels.
// Each group covers consecutive functions of a five-beat arc.
const groups = {
  1: [[4]],
  2: [[0, 1], [2, 3, 4]],
  3: [[0], [1, 2], [3, 4]],
  4: [[0], [1, 2], [3], [4]],
  5: [[0], [1], [2], [3], [4]],
};
const stages = ['承接与诱因', '行动发展', '转折或深化', '高点与抉择', '兑现与余韵'];
const turns = [
  '从眼前局势找出人物此刻想要什么，紧急事件直接承接',
  '用人物行动和现场反馈改变下一步的可能',
  '让发现、理解或体验上的变化引出新的选择',
  '让先前的选择影响核心事件的高点，把关键决定留给玩家',
  '按实际得失回应本章目标，留下自然余韵',
];

function actSteps(acts, index) {
  // Legacy boards may have their first plan only after a redraw.
  const offset = acts[0].from > 1 ? 1 : 0;
  const count = offset + acts.length;
  const i = offset + index;
  if (groups[count]) return groups[count][i];
  // Additional acts after repeated redraws deepen the middle.
  if (i < 2) return [i];
  if (i === count - 1) return [4];
  if (i === count - 2) return [3];
  return [2];
}

const mergedStages = ['承接与发展', '发展与深化', '转折、高点与收束', '高点与收束'];
const focus = ['留意欲望', '探索亲密互动', '体会亲密变化', '面对亲密取舍', '回应亲密体验的影响'];

function phaseLabel(steps) {
  return (steps.length === 1 ? stages : mergedStages)[steps[0]];
}

export function actPhase(acts, act) {
  return phaseLabel(actSteps(acts, acts.indexOf(act)));
}

export function chapterIntent(options) {
  const intent = {};
  for (const key of ['chapterGoal', 'endingPreference']) {
    if (string(options[key])) intent[key] = options[key].trim();
  }
  return intent;
}

// Count the retained prefix as in replaceFuture. A redraw continues the arc
// even if a legacy board has no saved outline before the new ranges.
export function actGuides(ranges, genre, adultMode) {
  const past = genre.chapterPlan?.acts.filter(a => a.from < ranges[0].from) ?? [];
  const all = [...past, ...ranges];
  const preset = getGenre(genre);
  return ranges.map(({ from, to }, i) => {
    const steps = actSteps(all, past.length + i);
    const goals = steps.map(step => preset.rhythm[step]);
    if (adultMode === 'focus' && !preset.adult) goals.push(focus[steps.at(-1)]);
    return { from, to, phase: phaseLabel(steps), goal: goals.join('，'), turn: turns[steps.at(-1)] };
  });
}

export function writeActs(guides, outline) {
  const rows = Array.isArray(outline) && outline.length === guides.length ? outline : [];
  return guides.map(({ from, to, goal, turn }, i) => ({
    from, to,
    goal: string(rows[i]?.goal) ? rows[i].goal.trim() : goal,
    turn: string(rows[i]?.turn) ? rows[i].turn.trim() : turn,
  }));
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
  node.sceneCorrected = true;
  delete node.entryModifier;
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
