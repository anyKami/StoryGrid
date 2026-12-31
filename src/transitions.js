import { offerEchoExit } from './echo-routes.js';
import { reviseBeats, settleBeats } from './story-beats.js';
import {
  MAX_NODES_PER_LAYER,
  OUTCOMES,
  anchors,
  check,
  copyModelObject,
  dropBlank,
  fields,
  flags,
  id,
  object,
  retainFields,
  string,
} from './types.js';
import {
  cleanEdge,
  cleanNode,
  awaitingCoopReply,
  coopBoonId,
  coopInProgress,
  edgeSchema,
  nodeSchema,
  outgoing,
  readyEntry,
  reachable,
  visibleEnding,
  routes,
  validateActs,
  validateBoardGraph,
} from './board.js';

import { actGuides, actRanges, reconcileScene, reviseFuture, writeActs } from './chapter-plan.js';

import { applyAchievements, itemCount, sourceId, visibleItems, useAchievement } from './achievements.js';

const requiredDecision = ['route', 'audit', 'flags', 'details', 'choices'];
const routeFields = {
  stay: [],
  refresh: [],
  align: ['target', 'edgeId', 'recap', 'entryModifier', 'outcome'],
  skip: ['target', 'recap', 'entryModifier', 'outcome'],
  wildcard: ['node', 'links', 'recap', 'entryModifier'],
  replan: ['replacement', 'recap', 'entryModifier'],
};
// Keep known control fields for route-specific validation (e.g. stay cannot move).
const optionalDecision = [...new Set(Object.values(routeFields).flat())];
const decisionFields = [...requiredDecision, ...optionalDecision, 'planUpdates', 'achievements', 'usedAchievementId'];
const coopSettlementFields = ['coopAffinity', 'coopEvent', 'coopPlayerResponded'];
const affinityFields = ['id', 'delta', 'reason'];
const eventRequired = ['progressed', 'completed'];
const eventOptional = ['summary', 'boon'];
const archiveFields = ['choice', 'result', 'change', 'openHooks', 'resolvedHooks'];
const flagLists = ['resolvedFlagIds', 'carryFlagIds'];
const settlementFields = ['beatReview', 'currentScene', 'remainingAftermath', ...flagLists, ...decisionFields.filter(key => key !== 'audit'), ...coopSettlementFields];
const auditFields = ['stage', 'goal', 'bottleneck'];
const detailFields = ['id', 'script', 'goal', 'foreshadowHook'];
const choiceFields = ['id', 'actionTitle', 'actionPrompt'];

export function cleanActionText(action) {
  dropBlank(action, ['actionTitle', 'actionPrompt', 'opportunityCost']);
}
function cleanUpdates(r, { allowCostRemoval = false } = {}) {
  if (object(r.planUpdates)) {
    const changes = r.planUpdates;
    retainFields(changes, ['acts', 'endings']);
    for (const key of ['acts', 'endings']) {
      if (!Array.isArray(changes[key]) || !changes[key].length) delete changes[key];
      else for (const row of changes[key])
        retainFields(row, key === 'acts' ? ['from', 'goal', 'turn'] : ['id', 'title', 'situation']);
    }
    if (!Object.keys(changes).length) delete r.planUpdates;
  } else delete r.planUpdates;
  if (Array.isArray(r.flags)) r.flags.forEach(f => retainFields(f, ['id', 'kind', 'text']));
  if (Array.isArray(r.details)) for (const d of r.details) {
    retainFields(d, [...detailFields, 'title', 'situation']);
    dropBlank(d, ['title', 'situation']);
  }
  if (Array.isArray(r.choices)) for (const choice of r.choices) {
    // Existing edges only take action text. Never merge model topology or flavor into them.
    retainFields(choice, [...choiceFields, 'opportunityCost']);
    const cost = choice?.opportunityCost;
    if (allowCostRemoval && typeof cost === 'string' && !cost.trim()) choice.opportunityCost = null;
    if (!allowCostRemoval) dropBlank(choice, ['opportunityCost']);
  }
}
export function cleanDecision(raw) {
  const r = copyModelObject(raw);
  retainFields(r, decisionFields);
  retainFields(r.audit, auditFields);
  if (typeof r.route === 'string') r.route = r.route.trim().toLowerCase();
  dropBlank(r, optionalDecision);
  if (r.route === 'wildcard' || r.route === 'replan') {
    dropBlank(r, ['choices']);
    if (!Object.hasOwn(r, 'choices')) r.choices = [];
  }
  cleanUpdates(r);
  if (!['align', 'skip', 'wildcard'].includes(r.route)) delete r.planUpdates;
  if (object(r.outcome)) {
    retainFields(r.outcome, ['tone', 'summary', 'payoffs', 'aftermath']);
    dropBlank(r.outcome, ['aftermath']);
    if (Array.isArray(r.outcome.payoffs)) {
      r.outcome.payoffs = r.outcome.payoffs.filter((item) =>
        item != null && (typeof item !== 'string' || string(item)));
    }
  }
  if (r.route === 'wildcard') {
    retainFields(r.node, ['id', 'layer', 'type', 'col', 'title', 'situation', 'script', 'goal', 'foreshadowHook']);
    cleanNode(r.node);
    if (Array.isArray(r.links)) for (const link of r.links) {
      retainFields(link, [...choiceFields, 'from', 'to', 'flavor', 'opportunityCost', 'conditionFlag', 'locked', 'pendingAction']);
      cleanEdge(link);
    }
  }
  if (r.route === 'replan' && object(r.replacement)) {
    if (Array.isArray(r.replacement.nodes)) r.replacement.nodes.forEach(cleanNode);
    if (Array.isArray(r.replacement.edges)) r.replacement.edges.forEach(cleanEdge);
  }
  return r;
}
export function travelEdge(board, to) {
  let index = board.edges.length;
  while (board.edges.some((e) => e.id === 'travel_' + index)) index++;
  return {
    id: 'travel_' + index,
    from: board.currentNodeId,
    to,
    flavor: 'story',
    actionTitle: '改变行程',
    actionPrompt: '我按自己的计划行动。',
  };
}
// Clean fresh records before saving as well as before applying. Replay still honors older records.
export function protectHiddenDetails(board, result) {
  if (!Array.isArray(result.details)) return;
  for (const d of result.details) {
    const node = board.nodes[d?.id];
    if (!node?.hiddenEnding || visibleEnding(board, node)) continue;
    delete d.title;
    delete d.situation;
    if (node.hydrated) for (const key of detailFields) d[key] = node[key];
  }
}

function applyUpdates(board, target, result, allowTarget, original) {
  if (original) protectHiddenDetails(original, result);
  const children = outgoing(board, target.id);
  const near = new Set(
    children
      .filter((e) => !['completed', 'missed'].includes(board.nodes[e.to]?.status))
      .map((e) => e.to),
  );
  const seen = new Set();
  check(Array.isArray(result.details) && Array.isArray(result.choices), '需要填活列表与路线列表');
  for (const [i, d] of result.details.entries()) {
    const path = 'details[' + i + ']' + (id(d?.id) ? '（格子 ' + d.id + '）' : '');
    fields(d, detailFields, ['title', 'situation'], path);
    check(
      ((allowTarget && d.id === target.id) || near.has(d.id)) && !seen.has(d.id),
      path + ' 填活格子重复或超出视野，检查 id',
    );
    for (const [key, value] of Object.entries(d)) check(string(value), path + ' 的 ' + key + ' 应为非空文本');
    const prior = board.nodes[d.id];
    if (!prior.hydrated && !['ending', 'wildcard'].includes(prior.type)) {
      check(string(d.title) && string(d.situation), '首次填活迷雾格需要正式标题与局势');
      check(!(prior.title.startsWith('迷雾中的') && d.title === prior.title) &&
        !(prior.situation.endsWith('局势将在临近时揭晓。') && d.situation === prior.situation),
        '首次填活仍含迷雾占位文本');
    }
    seen.add(d.id);
    Object.assign(board.nodes[d.id], d, { hydrated: true });
    if (near.has(d.id) && board.nodes[d.id].status === 'fog')
      board.nodes[d.id].status = 'available';
  }
  const used = new Set();
  for (const [i, e] of result.choices.entries()) {
    const path = 'choices[' + i + ']' + (id(e?.id) ? '（路线 ' + e.id + '）' : '');
    fields(e, choiceFields, ['opportunityCost'], path);
    const existing = children.find((x) => x.id === e.id);
    check(existing && near.has(existing.to), path + ' 的 id 不属于可更新的直连路线');
    check(!used.has(e.id), path + ' 的路线 id 重复');
    for (const [key, value] of Object.entries(e)) {
      if (key === 'opportunityCost' && value === null) continue;
      check(string(value), path + ' 路线填活内容无效，' + key + ' 应为非空文本');
    }
    used.add(e.id);
    Object.assign(existing, e);
    if (e.opportunityCost === null) delete existing.opportunityCost;
    delete existing.pendingAction;
  }
  return { near, seen };
}
function hydrate(board, target, result, deferExits, original) {
  const { near, seen } = applyUpdates(board, target, result, true, original);
  for (const key of deferExits ? [target.id] : [target.id, ...near]) {
    const n = board.nodes[key];
    check(
      n.hydrated && [n.script, n.goal, n.foreshadowHook].every(string),
      '裁判遗漏目标或直连下一层的剧本与伏笔',
    );
    if (near.has(key) && n.status === 'fog') n.status = 'available';
  }
  if (target.type === 'mystery' && !target.revealed) {
    check(seen.has(target.id), '未知格缺少翻牌结果');
    target.revealed = true;
  }
}
function insertWildcard(b, r, fromHistory) {
  const current = b.nodes[b.currentNodeId];
  const layer = current.layer + 1;
  const used = new Set(Object.values(b.nodes).filter((n) => n.layer === layer).map((n) => n.col));
  const free = Array.from({ length: MAX_NODES_PER_LAYER }, (_, col) => col)
    .filter((col) => !used.has(col));
  check(free.length, '第 ' + (layer + 1) + ' 层达到单层上限 ' + MAX_NODES_PER_LAYER);
  // Keep ties on the left; spill beyond the regular width only if its tracks are full.
  const regular = free.filter((col) => col < b.maxPerLayer);
  const candidates = regular.length ? regular : free;
  const col = candidates.reduce((best, next) =>
    Math.abs(next - current.col) < Math.abs(best - current.col) ? next : best);
  fields(r.node, ['id', 'layer', 'type', 'title', 'situation'], ['script', 'goal', 'foreshadowHook', 'col']);
  const n = { ...r.node, col };
  nodeSchema(n);
  check(
    !Object.hasOwn(b.nodes, n.id) &&
      n.type === 'wildcard' &&
      n.layer === current.layer + 1 &&
      Array.isArray(r.links) &&
      r.links.length,
    '奇招必须新建同级格并接回下游',
  );
  const downstream = outgoing(b).flatMap(e => outgoing(b, e.to));
  b.nodes[n.id] = { ...n, status: 'available', origin: 'wildcard', hydrated: false };
  delete b.nodes[n.id].recap;
  b.edges.push(travelEdge(b, n.id));
  for (const e of r.links) {
    edgeSchema(e);
    check(
      e.from === n.id && downstream.some(next => next.to === e.to) && b.nodes[e.to].layer === n.layer + 1,
      '奇招路线必须接回既有下一层',
    );
    // Preserve old saved turns. New links cannot invent a cheaper way into a hidden ending.
    if (!fromHistory && b.nodes[e.to].hiddenEnding) {
      check(e.flavor === 'hidden' && e.conditionFlag &&
        downstream.some(next => next.to === e.to && next.conditionFlag === e.conditionFlag),
        '奇招接回隐藏终点必须沿用原路线的解锁条件');
    }
    b.edges.push(e);
  }
  return n.id;
}
function replaceFuture(b, r) {
  const part = r.replacement;
  fields(part, ['nodes', 'edges', 'anchors', 'endingNodeIds'], ['acts', 'achievements', 'beats']);
  anchors(part.anchors);
  check(Array.isArray(part.nodes) && part.nodes.length && Array.isArray(part.edges), '重绘片段无效');
  check(!r.details.length && !r.choices.length, '重绘内容应写入新的分岔');
  const current = b.nodes[b.currentNodeId];
  const history = new Set(
    Object.values(b.nodes)
      .filter((n) => ['completed', 'current'].includes(n.status))
      .map((n) => n.id),
  );
  const previous = b.nodes;
  for (const node of Object.values(previous)) {
    if (!history.has(node.id) && node.coop?.status === 'pending') {
      node.status = 'missed';
      Object.assign(node.coop, { status: 'missed', stage: 'missed' });
    }
  }
  b.archive ??= [];
  b.archive.push({
    anchors: b.anchors,
    nodes: Object.values(previous).filter((n) => !history.has(n.id)),
    edges: b.edges.filter((e) => !history.has(e.from) || !history.has(e.to)),
    endingNodeIds: b.endingNodeIds,
  });
  b.nodes = Object.fromEntries([...history].map((k) => [k, previous[k]]));
  b.edges = b.edges.filter((e) => history.has(e.from) && history.has(e.to));
  const near = new Set(part.edges.filter((e) => e.from === current.id).map((e) => e.to));
  for (const n of part.nodes) {
    nodeSchema(n);
    check(n.type !== 'coop', '只有本地开局能编入羁绊格');
    check(
      !Object.hasOwn(previous, n.id) && !Object.hasOwn(b.nodes, n.id) &&
        n.layer > current.layer && n.layer <= current.layer + 19,
      '重绘层数或格子编号无效',
    );
    const visible = near.has(n.id);
    if (visible) check(n.layer === current.layer + 1 && [n.script, n.goal, n.foreshadowHook].every(string),
      '重绘的新分岔需要完整剧本');
    b.nodes[n.id] = { ...n, status: visible ? 'available' : 'fog', hydrated: visible, origin: 'replanned' };
  }
  check(near.size >= 2 && near.size <= 4 &&
    Math.max(...part.nodes.map((n) => n.layer)) >= current.layer + 3, '重绘需要 3–19 新层及 2–4 个新分岔');
  for (const e of part.edges) {
    edgeSchema(e);
    check((e.from === current.id || !history.has(e.from)) && !history.has(e.to),
      '重绘不能修改历史路线');
    b.edges.push(e);
  }
  if (b.chapterPlan || part.acts) {
    const here = current.layer + 1;
    const end = Math.max(...part.nodes.map(n => n.layer)) + 1;
    const past = (b.chapterPlan?.acts ?? []).filter(a => a.from <= here)
      .map(a => ({ ...a, to: Math.min(here, a.to) }));
    const future = part.acts ?? writeActs(actGuides(actRanges(here + 1, end), b, b.adultMode));
    validateActs(future, here + 1, end);
    b.chapterPlan = { ...b.chapterPlan, acts: [...past, ...future] };
    if (part.beats) b.chapterPlan = reviseBeats(b, part.beats).chapterPlan;
  }
  b.anchors = part.anchors;
  b.endingNodeIds = part.endingNodeIds;
  if (b.achievements) {
    const book = b.achievements;
    const incoming = part.achievements?.items ?? [];
    if (incoming.length) {
      check(Array.isArray(incoming), '重绘评分表格式无效');
      const endSet = new Set(part.endingNodeIds);
      const count = itemCount({ nodes: b.nodes, endingNodeIds: part.endingNodeIds });
      const prevById = new Map(book.items.map(i => [i.id, i]));
      const prevBySource = new Map();
      for (const item of book.items) {
        if (item.level <= 0) continue;
        const key = sourceId(item);
        const cur = prevBySource.get(key);
        if (!cur || item.level > cur.level) prevBySource.set(key, item);
      }
      const grouped = new Map();
      for (const item of incoming) {
        check(endSet.has(item?.end) && string(item.name) && string(item.goal), '重绘评分项无效');
        const list = grouped.get(item.end) ?? [];
        list.push(item);
        grouped.set(item.end, list);
      }
      for (const [end, list] of grouped) {
        check(list.length === count, '重绘评分项数量不符');
        const usedOrigins = new Set();
        for (const [i, item] of list.entries()) {
          const expectedMax = i ? 60 / (count - 1) : 40;
          check(item.id === end + '.' + (i + 1) && item.max === expectedMax && [0, 1, 2].includes(item.level), '重绘评分项权重或编号无效');
          if (item.level > 0) {
            const origin = item.inherited;
            const prev = (origin && prevBySource.get(origin)) ?? prevById.get(item.id);
            check(prev && prev.level >= item.level && origin && !usedOrigins.has(origin), '重绘评分项继承进度无效');
            usedOrigins.add(origin);
          }
        }
      }
    }
    book.items = book.items.filter(item => item.level > 0).concat(incoming);
    delete book.special;
  }
  b.replanCount++;
  const anchorText = (key) => b.anchors.find((a) => a.id === key).description;
  Object.assign(current, {
    recap: r.recap, situation: r.recap, script: anchorText('stage'),
    goal: anchorText('goal'), foreshadowHook: anchorText('bottleneck'),
  });
  delete current.entryModifier;
  delete current.sceneCorrected;
  if (r.entryModifier) current.entryModifier = r.entryModifier;

}
// Closing here makes no move, awards no ending and leaves earned facts intact.
export function finishChapter(before) {
  const board = structuredClone(before);
  board.status = 'completed';
  board.endedEarly = true;
  for (const node of Object.values(board.nodes)) {
    if (node.status === 'available' || node.status === 'fog') node.status = 'missed';
    if (node.coop?.status === 'pending' || node.coop?.status === 'active')
      Object.assign(node.coop, { status: 'missed', stage: 'missed' });
  }
  return board;
}

function settle(b, old, target, selected, r) {
  old.recap ??= r.recap;
  old.status = 'completed';
  const remaining = reachable(b, target.id);
  for (const n of Object.values(b.nodes)) {
    if (remaining.has(n.id) || ['completed', 'current', 'missed'].includes(n.status)) continue;
    n.status = 'missed';
    if (n.coop?.status === 'pending') Object.assign(n.coop, { stage: 'missed', status: 'missed' });
  }
  if (selected?.opportunityCost)
    b.flags.push({
      id: 'cost_' + b.replanCount + '_' + b.edges.indexOf(selected),
      text: selected.opportunityCost,
      kind: 'cost',
    });
  target.status = 'current';
  if (target.coop?.status === 'pending') target.coop.status = 'active';
  b.currentNodeId = target.id;
  if (r.entryModifier) target.entryModifier = r.entryModifier;
  if (target.type === 'ending') b.status = 'completed';
}
function validateOutcome(outcome) {
  check(object(outcome), '进入终点格需要终局裁决 outcome');
  fields(outcome, ['tone', 'summary', 'payoffs'], ['aftermath'], 'outcome');
  check(typeof outcome.tone === 'string' && Object.hasOwn(OUTCOMES, outcome.tone), '终局成色无效');
  check(string(outcome.summary), '终局摘要不能为空');
  check(Array.isArray(outcome.payoffs) && outcome.payoffs.length >= 1 &&
    outcome.payoffs.length <= 3 && outcome.payoffs.every(string), '终局需要 1–3 条有效的必兑现因果');
  if (Object.hasOwn(outcome, 'aftermath')) check(string(outcome.aftermath), '下章余波应为文本');
}
function mergeFlags(b, delta) {
  const reserved = new Set(Object.values(b.nodes).filter(n => n.coop).map(coopBoonId));
  for (const f of delta) {
    if (reserved.has(f.id)) continue; // Only a locally verified archive awards this boon.
    const index = b.flags.findIndex((x) => x.id === f.id);
    if (b.flags[index]?.kind === 'hidden_key' && f.kind !== 'hidden_key') {
      b.unlockedKeys ??= [];
      if (!b.unlockedKeys.includes(f.id)) b.unlockedKeys.push(f.id);
    }
    if (index >= 0) b.flags[index] = { ...f };
    else b.flags.push({ ...f });
  }
}
function validateCoopEvent(event) {
  fields(event, eventRequired, eventOptional, '羁绊格结算');
  check(typeof event.progressed === 'boolean' && typeof event.completed === 'boolean', '羁绊演出进展应为布尔值');
  if (event.summary !== undefined) {
    fields(event.summary, archiveFields, [], '羁绊归档');
    check(['choice', 'result', 'change'].every(k => string(event.summary[k])) &&
      ['openHooks', 'resolvedHooks'].every(k => Array.isArray(event.summary[k]) && event.summary[k].every(string)),
      '羁绊归档缺少真实选择、局部结果、人物变化或伏笔');
  }
  if (event.boon !== undefined) check(string(event.boon), '羁绊筹码应为非空文本');
  if (event.completed) check(event.summary && event.boon, '羁绊收束须提供完整归档与筹码');
}

function finishCoop(board, node, event) {
  const c = node.coop;
  const ready = c.turnsPlayed === c.totalTurns &&
    (!c.requiresRelationship || (c.playerResponded && c.confirmedRelationship));
  if (!event.completed || !ready) return false;
  const id = coopBoonId(node);
  Object.assign(c, { status: 'completed', stage: 'completed', archive: structuredClone(event.summary), boonId: id });
  board.flags.push({ id, kind: 'state', text: c.characterName + ' · ' + event.boon });
  return true;
}

function settleCoop(board, node, result) {
  if (!coopInProgress(node)) return;
  const c = node.coop;
  if (result.coopPlayerResponded && c.turnsPlayed >= c.totalTurns - 1) c.playerResponded = true;
  const event = result.coopEvent;
  if (!event) return;
  delete c.inlineOpening;
  if (event.progressed) c.turnsPlayed = Math.min(c.turnsPlayed + 1, c.totalTurns);
  if (c.turnsPlayed) c.stage = c.turnsPlayed >= c.totalTurns - 1 ? 'resolution' : 'question';
  finishCoop(board, node, event);
}

export function applyCoopControl(before, control, { fromHistory = false } = {}) {
  check(before?.status === 'active' && control?.nodeId === before.currentNodeId &&
    coopInProgress(before.nodes[control.nodeId]), '当前没有可操作的羁绊演出');
  const board = structuredClone(before);
  const node = board.nodes[board.currentNodeId], c = node.coop;
  switch (control.action) {
    case 'confirm':
      check(c.requiresRelationship && c.playerResponded && !c.confirmedRelationship &&
        ['friend', 'lover'].includes(control.relationship), '需要玩家真实回应后明确确认关系');
      c.confirmedRelationship = control.relationship;
      break;
    case 'reconsider':
      check(c.requiresRelationship && c.playerResponded && c.confirmedRelationship, '当前没有已确认的关系');
      c.confirmedRelationship = '';
      break;
    case 'dismiss':
      check(board.standaloneCoop && awaitingCoopReply(c), '只可在首次回应前暂缓独立羁绊事件');
      Object.assign(c, { status: 'missed', stage: 'missed' });
      break;
    case 'fail':
      check(fromHistory || !board.standaloneCoop || !awaitingCoopReply(c), '尚未回应，请选择暂不演出');
      check(string(control.reason), '请提供本次失败的真实后果');
      Object.assign(c, { stage: 'failed', status: 'failed', failure: control.reason.trim() });
      break;
    case 'regenerate': {
      const plan = control.beatPlan;
      const remaining = c.totalTurns - c.turnsPlayed;
      check(remaining > 0 && Array.isArray(plan) && [remaining, c.totalTurns].includes(plan.length) &&
        plan.every(string), '重新生成需要剩余各轮的演出计划');
      c.capsule.beatPlan.splice(c.turnsPlayed, remaining, ...plan.slice(-remaining));
      break;
    }
    case 'archive':
      validateCoopEvent(control.event);
      check(finishCoop(board, node, control.event), '尚未满足轮数、关系确认或剧情收束条件');
      break;
    default:
      throw new Error('未知羁绊操作');
  }
  return board;
}

export function cleanSettlement(result) {
  const r = copyModelObject(result);
  retainFields(r, settlementFields);
  dropBlank(r, ['route', 'choices', 'details', ...optionalDecision]);
  fields(r, ['flags', 'recap'], ['details', 'choices', 'planUpdates', 'achievements', 'currentScene', 'beatReview', ...coopSettlementFields, ...flagLists, 'remainingAftermath']);
  if (typeof r.remainingAftermath !== 'string') delete r.remainingAftermath;
  for (const key of flagLists) {
    if (!(key in r)) continue;
    const list = r[key];
    if (Array.isArray(list) && list.every(id)) r[key] = [...new Set(list)];
    else delete r[key];
  }
  if (r.coopAffinity !== undefined) {
    check(Array.isArray(r.coopAffinity), '羁绊好感变动应为列表');
    for (const change of r.coopAffinity) {
      retainFields(change, affinityFields);
      fields(change, affinityFields, [], '羁绊好感变动');
      check(id(change.id) && Number.isInteger(change.delta) && string(change.reason), '羁绊好感变动无效');
    }
  }
  if (r.coopEvent !== undefined) {
    retainFields(r.coopEvent, [...eventRequired, ...eventOptional]);
    dropBlank(r.coopEvent, eventOptional);
    if (object(r.coopEvent?.summary)) retainFields(r.coopEvent.summary, archiveFields);
    validateCoopEvent(r.coopEvent);
  }
  if (r.coopPlayerResponded !== undefined) check(typeof r.coopPlayerResponded === 'boolean', '玩家回应标记无效');
  r.details ??= [];
  r.choices ??= [];
  cleanUpdates(r, { allowCostRemoval: true });
  if (object(r.currentScene)) retainFields(r.currentScene, ['id', 'from', 'situation', 'goal']);
  else delete r.currentScene;
  flags(r.flags);
  check(string(r.recap), '缺少本格小结');
  return r;
}
// Standalone scenes may read main-story flags but only earn their own boon.
export function eventFacts(result) {
  const { resolvedFlagIds, ...facts } = result;
  return { ...facts, flags: [] };
}
export function settleBoard(before, result, floor = 0, { corePatch = false, fromHistory = false, echo, facts, review } = {}) {
  check(['active', 'completed'].includes(before?.status), '没有可结算的副本');
  const r = cleanSettlement(before.standaloneCoop ? eventFacts(result) : result);
  const b = structuredClone(before);
  if (corePatch && b.status === 'completed') {
    applyAchievements(b, r.achievements, floor, { settlement: true });
    return b;
  }
  const current = b.nodes[b.currentNodeId];
  const { near, seen } = applyUpdates(b, current, r, false, !fromHistory && before);
  if (b.pendingRoutes) {
    for (const id of near) {
      const n = b.nodes[id];
      if (n.type === 'mystery' && !n.revealed)
        check(!seen.has(id), '未翻牌未知格只能填写外部行动');
      else check(n.hydrated && [n.script, n.goal, n.foreshadowHook].every(string), '尚未填活下格：' + id);
      if (n.status === 'fog') n.status = 'available';
    }
    const missing = outgoing(b).filter(e => near.has(e.to) && !r.choices.some(c => c.id === e.id));
    check(!missing.length, '尚未推演下一步行动：' + missing.map(e => e.id).join('、'));
    delete b.pendingRoutes;
    delete b.opening;
  }
  settleBeats(b, r.beatReview, floor);
  reconcileScene(b, r.currentScene);
  reviseFuture(b, r.planUpdates);
  // Archive old facts in place. An explicit update under the same ID reopens it.
  if (r.resolvedFlagIds?.length) {
    const resolved = new Set(r.resolvedFlagIds);
    for (const flag of b.flags) if (resolved.has(flag.id)) flag.resolved = true;
  }
  mergeFlags(b, r.flags);
  if (b.status === 'completed' && b.outcome && r.remainingAftermath !== undefined) {
    if (r.remainingAftermath.trim()) b.outcome.aftermath = r.remainingAftermath.trim();
    else delete b.outcome.aftermath;
  }
  if (b.status === 'completed' && r.carryFlagIds) {
    const known = new Set(b.flags.map(f => f.id));
    const ids = r.carryFlagIds.filter(key => known.has(key));
    // An explicit empty list means nothing carries over. Unknown IDs alone are not that decision.
    if (ids.length || !r.carryFlagIds.length) b.carryFlagIds = ids;
  }
  current.recap = r.recap;
  settleCoop(b, current, r);
  applyAchievements(b, r.achievements, floor, { settlement: true, eligible: new Set(visibleItems(before).map(i => i.id)) });
  if (echo?.exit) offerEchoExit(b, echo, facts, floor, review);
  return b;
}
export function transition(before, decision, { fromHistory = false, deferExits = false, floor = 0, preTurn = false } = {}) {
  check(before?.status === 'active', '本章已结束');
  const r = cleanDecision(decision);
  check(typeof r.route === 'string' && Object.hasOwn(routeFields, r.route), '未知路由');
  fields(r, requiredDecision, [...routeFields[r.route], 'planUpdates', 'achievements', 'usedAchievementId']);
  fields(r.audit, auditFields, [], 'audit');
  check(
    Object.values(r.audit).every((v) => typeof v === 'boolean'),
    '锚点需要布尔判定',
  );
  if (r.edgeId !== undefined) check(id(r.edgeId), '路线编号无效');
  check((r.route === 'replan') === Object.values(r.audit).includes(false), '裁决与世界锚点冲突');
  if (r.entryModifier !== undefined) check(string(r.entryModifier), '入场方式无效');
  flags(r.flags);
  if (r.route === 'refresh')
    check(
      !r.flags.length &&
        Array.isArray(r.details) &&
        r.details.every((d) => d?.id !== before.currentNodeId),
      '重推仅能修改下格伏笔和路线',
    );
  const b = structuredClone(before),
    old = b.nodes[b.currentNodeId];
  if (b.achievements) delete b.achievements.activeEffect;
  if (b.opening) {
    check(r.route === 'stay', '开篇结算完成前须留在起点');
    b.pendingRoutes = true;
  }
  if (coopInProgress(old)) check(r.route === 'stay', '羁绊演出完成前须留在本格');
  // Leaving the scene supersedes any unfinished writing for its exits.
  if (r.route !== 'stay') delete b.pendingRoutes;
  const options = routes(b, fromHistory);
  const accessible = reachable(b, b.currentNodeId, true, fromHistory);
  const award = () => applyAchievements(b, r.achievements, floor, { route: r.route,
    usedAchievementId: r.usedAchievementId, preTurn,
    eligible: r.route === 'replan' ? undefined : new Set(visibleItems(before).map(i => i.id)) });
  mergeFlags(b, r.flags);
  if (r.route === 'stay') {
    check(
      Array.isArray(r.details) &&
        !r.details.length &&
        Array.isArray(r.choices) &&
        !r.choices.length,
      '留在格内只允许更新标记',
    );
    useAchievement(b, r, floor);
    award();
    return b;
  }
  let key = old.id,
    selected;
  if (r.route !== 'refresh') {
    check(string(r.recap), '缺少本格小结');
    if (r.route === 'align') {
      selected = options.find((e) => e.to === r.target && (!r.edgeId || e.id === r.edgeId));
      check(selected, '所选路线不可用');
      key = selected.to;
    }
    if (r.route === 'skip') {
      check(
        id(r.target) && accessible.has(r.target) && b.nodes[r.target].layer > old.layer + 1,
        '跳格目标不可达',
      );
      key = r.target;
      b.edges.push(travelEdge(b, key));
    }
    if (r.route === 'wildcard') key = insertWildcard(b, r, fromHistory);
    if (r.route === 'replan') {
      useAchievement(b, r, floor);
      replaceFuture(b, r);
      award();
      validateBoardGraph(b);
      check(routes(b).length, '重绘后没有可选出口');
      return b;
    }
    const target = b.nodes[key];
    if (target.type === 'ending') {
      // Older saved turns replay the original ending without inventing a verdict.
      if (!fromHistory || Object.hasOwn(decision, 'outcome')) {
        validateOutcome(r.outcome);
        b.outcome = structuredClone(r.outcome);
      }
    } else check(!Object.hasOwn(r, 'outcome'), '只有进入终点格才能提交 outcome');
    b.walkedEdges ??= [];
    const traversed = selected ?? outgoing(b, old.id).findLast((e) => e.to === key);
    if (traversed) b.walkedEdges.push(traversed.id);
    const waived = useAchievement(b, r, floor, selected, target);
    settle(b, old, target, waived ? undefined : selected, r);
  }
  if (deferExits) {
    const target = before.nodes[key];
    const reveal = target.type === 'mystery' && !target.revealed;
    const unchanged = reveal && r.details?.length === 1 &&
      detailFields.every(field => r.details[0]?.[field] === target[field]) &&
      r.details[0].title === undefined && r.details[0].situation === undefined;
    check(r.route === 'align' && readyEntry(before, selected, true) &&
      (reveal ? unchanged : r.details?.length === 0) && r.choices?.length === 0, '该路线不能延后填活');
  }
  hydrate(b, b.nodes[key], r, deferExits, !fromHistory && before);
  reviseFuture(b, r.planUpdates, before);
  validateBoardGraph(b);
  check(b.status === 'completed' || coopInProgress(b.nodes[key]) || routes(b).length, '当前格没有可选出口');
  if (r.route === 'refresh' && b.achievements) delete b.achievements.special;
  if (deferExits) b.pendingRoutes = true;
  award();
  return b;
}
