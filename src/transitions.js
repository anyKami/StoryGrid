import {
  anchors,
  check,
  copyModelObject,
  dropBlank,
  fields,
  flags,
  id,
  object,
  string,
} from './types.js';
import {
  checkLayerWidth,
  cleanEdge,
  cleanNode,
  edgeSchema,
  nodeSchema,
  outgoing,
  reachable,
  rememberLegacyExits,
  routes,
  validateBoardGraph,
} from './board.js';

function cleanUpdates(r) {
  if (Array.isArray(r.details)) r.details.forEach((d) => dropBlank(d, ['title', 'situation']));
  if (Array.isArray(r.choices)) r.choices.forEach((e) => dropBlank(e, ['opportunityCost']));
}
export function cleanDecision(raw) {
  const r = copyModelObject(raw);
  dropBlank(r, ['entryModifier', 'edgeId', 'target', 'recap', 'node', 'links', 'replacement']);
  if (r.route === 'wildcard' || r.route === 'replan') {
    dropBlank(r, ['choices']);
    if (!Object.hasOwn(r, 'choices')) r.choices = [];
  }
  cleanUpdates(r);
  if (r.route === 'wildcard') {
    cleanNode(r.node);
    if (Array.isArray(r.links)) r.links.forEach(cleanEdge);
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
function applyUpdates(board, target, result, allowTarget) {
  const children = outgoing(board, target.id);
  const near = new Set(
    children
      .filter((e) => !['completed', 'missed'].includes(board.nodes[e.to]?.status))
      .map((e) => e.to),
  );
  const seen = new Set();
  check(Array.isArray(result.details) && Array.isArray(result.choices), '需要填活列表与路线列表');
  for (const d of result.details) {
    fields(d, ['id', 'script', 'goal', 'foreshadowHook'], ['title', 'situation']);
    check(
      ((allowTarget && d.id === target.id) || near.has(d.id)) && !seen.has(d.id),
      '填活格子重复或超出视野',
    );
    for (const val of Object.values(d)) check(string(val), '格子填活文本为空');
    seen.add(d.id);
    Object.assign(board.nodes[d.id], d, { hydrated: true });
    if (near.has(d.id) && board.nodes[d.id].status === 'fog')
      board.nodes[d.id].status = 'available';
  }
  const used = new Set();
  for (const e of result.choices) {
    fields(e, ['id', 'actionTitle', 'actionPrompt'], ['opportunityCost']);
    const existing = children.find((x) => x.id === e.id);
    check(
      existing && near.has(existing.to) && !used.has(e.id) && Object.values(e).every(string),
      '路线填活内容无效',
    );
    used.add(e.id);
    Object.assign(existing, e);
  }
  return { near, seen };
}
function hydrate(board, target, result) {
  const { near, seen } = applyUpdates(board, target, result, true);
  for (const key of [target.id, ...near]) {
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
function insertWildcard(b, r) {
  const n = r.node,
    current = b.nodes[b.currentNodeId];
  nodeSchema(n);
  check(
    !Object.hasOwn(b.nodes, n.id) &&
      n.type === 'wildcard' &&
      n.layer === current.layer + 1 &&
      Array.isArray(r.links) &&
      r.links.length,
    '奇招必须新建同级格并接回下游',
  );
  const downstream = new Set(outgoing(b).flatMap((e) => outgoing(b, e.to).map((next) => next.to)));
  b.nodes[n.id] = { ...n, status: 'available', origin: 'wildcard', hydrated: false };
  delete b.nodes[n.id].recap;
  b.edges.push(travelEdge(b, n.id));
  for (const e of r.links) {
    edgeSchema(e);
    check(
      e.from === n.id && downstream.has(e.to) && b.nodes[e.to].layer === n.layer + 1,
      '奇招路线必须接回既有下一层',
    );
    b.edges.push(e);
  }
  return n.id;
}
function replaceFuture(b, r) {
  const part = r.replacement;
  fields(part, ['nodes', 'edges', 'anchors', 'endingNodeIds', 'entry']);
  anchors(part.anchors);
  check(
    Array.isArray(part.nodes) && part.nodes.length && Array.isArray(part.edges) && id(part.entry),
    '重绘片段无效',
  );
  const current = b.nodes[b.currentNodeId];
  const history = new Set(
    Object.values(b.nodes)
      .filter((n) => ['completed', 'current'].includes(n.status))
      .map((n) => n.id),
  );
  const previous = b.nodes;
  b.archive ??= [];
  b.archive.push({
    anchors: b.anchors,
    nodes: Object.values(previous).filter((n) => !history.has(n.id)),
    edges: b.edges.filter((e) => !history.has(e.from) || !history.has(e.to)),
    endingNodeIds: b.endingNodeIds,
  });
  b.nodes = Object.fromEntries([...history].map((k) => [k, previous[k]]));
  b.edges = b.edges.filter((e) => history.has(e.from) && history.has(e.to));
  for (const n of part.nodes) {
    nodeSchema(n);
    check(
      !Object.hasOwn(previous, n.id) &&
        !Object.hasOwn(b.nodes, n.id) &&
        n.layer > current.layer &&
        n.layer <= current.layer + 4,
      '重绘层数或格子编号无效',
    );
    const skeleton = { ...n, status: 'fog', hydrated: false, origin: 'replanned' };
    for (const k of ['script', 'goal', 'foreshadowHook', 'recap', 'entryModifier', 'revealed'])
      delete skeleton[k];
    b.nodes[n.id] = skeleton;
  }
  if (b.maxPerLayer !== undefined)
    checkLayerWidth(part.nodes, b.maxPerLayer, '自动生成每层上限');
  check(
    b.nodes[part.entry]?.layer === current.layer + 1 &&
      Math.max(...part.nodes.map((n) => n.layer)) >= current.layer + 2,
    '重绘需要 2–4 个新层',
  );
  for (const e of part.edges) {
    edgeSchema(e);
    check(!history.has(e.from) && !history.has(e.to), '重绘不能修改历史路线');
    b.edges.push(e);
  }
  b.edges.push(travelEdge(b, part.entry));
  b.anchors = part.anchors;
  b.endingNodeIds = part.endingNodeIds;
  delete b.legacyDeadEnds;
  b.replanCount++;
  return part.entry;
}
function settle(b, old, target, selected, r) {
  old.recap ??= r.recap;
  old.status = 'completed';
  const remaining = reachable(b, target.id);
  for (const n of Object.values(b.nodes)) {
    if (remaining.has(n.id) || ['completed', 'current', 'missed'].includes(n.status)) continue;
    n.status = 'missed';
    if (n.layer === target.layer && outgoing(b, old.id).some((e) => e.to === n.id)) {
      const label = n.type === 'mystery' || n.hiddenEnding ? '一条未知路径' : n.title;
      b.flags.push({
        id: 'miss_' + b.replanCount + '_' + Object.keys(b.nodes).indexOf(n.id),
        kind: 'cost',
        text: '错过了' + label + '的机会。',
      });
    }
  }
  if (selected?.opportunityCost)
    b.flags.push({
      id: 'cost_' + b.replanCount + '_' + b.edges.indexOf(selected),
      text: selected.opportunityCost,
      kind: 'cost',
    });
  target.status = 'current';
  b.currentNodeId = target.id;
  if (r.entryModifier) target.entryModifier = r.entryModifier;
  if (target.type === 'ending') b.status = 'completed';
}
function mergeFlags(b, delta) {
  for (const f of delta) {
    const index = b.flags.findIndex((x) => x.id === f.id);
    if (index >= 0) b.flags[index] = { ...f };
    else b.flags.push({ ...f });
  }
}
export function cleanSettlement(result) {
  const r = copyModelObject(result);
  dropBlank(r, ['choices', 'details']);
  fields(r, ['flags', 'recap'], ['details', 'choices']);
  flags(r.flags);
  check(string(r.recap), '缺少本格小结');
  r.details ??= [];
  r.choices ??= [];
  cleanUpdates(r);
  return r;
}
export function settleBoard(before, result) {
  check(['active', 'completed'].includes(before?.status), '没有可结算的副本');
  const r = cleanSettlement(result);
  const b = structuredClone(before);
  const current = b.nodes[b.currentNodeId];
  applyUpdates(b, current, r, false);
  mergeFlags(b, r.flags);
  current.recap = r.recap;
  return b;
}
export function transition(before, decision, { legacy = false } = {}) {
  check(before?.status === 'active', '本章已结束');
  const r = cleanDecision(decision);
  const extras = {
    stay: [],
    refresh: [],
    align: ['target', 'edgeId', 'recap', 'entryModifier'],
    skip: ['target', 'recap', 'entryModifier'],
    wildcard: ['node', 'links', 'recap', 'entryModifier'],
    replan: ['replacement', 'recap', 'entryModifier'],
  };
  check(object(r) && Object.hasOwn(extras, r.route), '未知路由');
  fields(r, ['route', 'audit', 'flags', 'details', 'choices'], extras[r.route]);
  fields(r.audit, ['stage', 'goal', 'bottleneck']);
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
        r.details.every((d) => d.id !== before.currentNodeId),
      '重推仅能修改下格伏笔和路线',
    );
  const b = structuredClone(before),
    old = b.nodes[b.currentNodeId];
  const options = routes(b);
  const accessible = reachable(b, b.currentNodeId, true);
  mergeFlags(b, r.flags);
  if (r.route === 'stay') {
    check(
      Array.isArray(r.details) &&
        !r.details.length &&
        Array.isArray(r.choices) &&
        !r.choices.length,
      '留在格内只允许更新标记',
    );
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
    if (r.route === 'wildcard') key = insertWildcard(b, r);
    if (r.route === 'replan') key = replaceFuture(b, r);
    b.walkedEdges ??= [];
    const traversed = selected ?? outgoing(b, old.id).findLast((e) => e.to === key);
    if (traversed) b.walkedEdges.push(traversed.id);
    settle(b, old, b.nodes[key], selected, r);
  }
  hydrate(b, b.nodes[key], r);
  if (legacy) rememberLegacyExits(b);
  validateBoardGraph(b);
  check(b.status === 'completed' || routes(b).length, '当前格没有可选出口');
  return b;
}
