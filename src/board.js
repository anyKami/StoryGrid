import {
  TYPES,
  FLAVORS,
  MAX_NODES_PER_LAYER,
  getGenre,
  check,
  id,
  object,
  string,
  fields,
  flags,
  anchors,
  copyModelObject,
  dropBlank,
} from './types.js';

const nodeOptional = [
  'status',
  'hydrated',
  'hiddenEnding',
  'unlockHint',
  'script',
  'goal',
  'foreshadowHook',
  'recap',
  'entryModifier',
  'origin',
  'revealed',
];
const edgeOptional = ['opportunityCost', 'conditionFlag', 'locked'];
export const cleanNode = (n) => dropBlank(n, nodeOptional);
export const cleanEdge = (e) => dropBlank(e, edgeOptional);

export function nodeSchema(n) {
  fields(n, ['id', 'layer', 'type', 'title', 'situation'], nodeOptional);
  check(
    id(n.id) &&
      Object.hasOwn(TYPES, n.type) &&
      Number.isInteger(n.layer) &&
      n.layer >= 0 &&
      n.layer <= 100,
    '格子类型、编号或层数无效',
  );
  check(string(n.title) && string(n.situation), '格子缺少标题或局势');
  for (const k of ['script', 'goal', 'foreshadowHook', 'unlockHint', 'entryModifier', 'recap'])
    if (k in n) check(string(n[k]), '无效的格子文本 ' + k);
  for (const k of ['hiddenEnding', 'hydrated', 'revealed'])
    if (k in n) check(typeof n[k] === 'boolean', '无效的格子开关');
  if ('status' in n)
    check(
      ['fog', 'available', 'current', 'completed', 'missed'].includes(n.status),
      '无效的格子状态',
    );
  if (n.hiddenEnding) check(n.type === 'ending', '只有终点可以隐藏');
  if ('origin' in n)
    check(['planned', 'wildcard', 'replanned'].includes(n.origin), '无效的格子来源');
}
export function edgeSchema(e) {
  fields(e, ['id', 'from', 'to', 'flavor', 'actionTitle', 'actionPrompt'], edgeOptional);
  check(
    [e.id, e.from, e.to].every(id) &&
      Object.hasOwn(FLAVORS, e.flavor) &&
      string(e.actionTitle) &&
      string(e.actionPrompt),
    '路线格式无效',
  );
  if ('conditionFlag' in e) check(id(e.conditionFlag), '条件标记无效');
  if ('locked' in e) check(typeof e.locked === 'boolean', '锁定状态无效');
  if ('opportunityCost' in e) check(string(e.opportunityCost), '路线代价无效');
}
export const outgoing = (b, from = b.currentNodeId) => b.edges.filter((e) => e.from === from);
export const unlocked = (b, e) =>
  e.conditionFlag ? b.flags.some((f) => f.id === e.conditionFlag) : !e.locked;
export const routes = (b) =>
  outgoing(b).filter(
    (e) => unlocked(b, e) && !['completed', 'missed'].includes(b.nodes[e.to].status),
  );
export const visibleEnding = (b, n) =>
  !n.hiddenEnding ||
  ['current', 'completed'].includes(n.status) ||
  b.edges.some((e) => e.to === n.id && e.conditionFlag && unlocked(b, e));

export function reachable(b, start, availableOnly = false) {
  const found = new Set([start]);
  for (const from of found)
    for (const e of outgoing(b, from))
      if (
        !availableOnly ||
        (unlocked(b, e) && !['missed', 'completed'].includes(b.nodes[e.to].status))
      )
        found.add(e.to);
  return found;
}
export function checkLayerWidth(nodes, limit, label) {
  const counts = new Map();
  for (const { layer } of nodes) {
    const count = (counts.get(layer) ?? 0) + 1;
    check(count <= limit, '第 ' + (layer + 1) + ' 层超过' + label + ' ' + limit);
    counts.set(layer, count);
  }
}

function structure(b) {
  check(object(b.nodes) && Array.isArray(b.edges), '缺少格子或路线');
  const ns = Object.values(b.nodes);
  check(ns.length > 1 && ns.length <= 200 && b.edges.length <= 1000, '棋盘规模无效');
  for (const [k, n] of Object.entries(b.nodes)) {
    nodeSchema(n);
    check(k === n.id, '格子编号不一致');
  }
  if (b.maxPerLayer !== undefined) {
    check(Number.isInteger(b.maxPerLayer) && b.maxPerLayer >= 1 && b.maxPerLayer <= 6, '每层格子上限应为 1–6');
  }
  checkLayerWidth(ns, MAX_NODES_PER_LAYER, '单层上限');
  check(new Set(b.edges.map((e) => e.id)).size === b.edges.length, '路线编号重复');
  const starts = ns.filter((n) => n.layer === 0);
  const ends = ns.filter((n) => n.type === 'ending');
  check(
    starts.length === 1 &&
      ends.length >= 1 &&
      ends.length <= 3 &&
      ends.filter((n) => n.hiddenEnding).length <= 1,
    '起点或终点数量无效',
  );
  check(
    Array.isArray(b.endingNodeIds) &&
      ends.length === b.endingNodeIds.length &&
      ends.every(
        (n) => b.endingNodeIds.includes(n.id) && n.layer === Math.max(...ns.map((i) => i.layer)),
      ),
    '终点层或终点列表错误',
  );
  for (const e of b.edges) {
    edgeSchema(e);
    const a = b.nodes[e.from],
      z = b.nodes[e.to];
    check(
      a && z && a.id !== z.id && a.type !== 'ending' && a.layer <= z.layer,
      '路线倒退、自环或端点不存在',
    );
  }
  const visiting = new Set(),
    done = new Set();
  function visit(k) {
    check(!visiting.has(k), '路线有环');
    if (done.has(k)) return;
    visiting.add(k);
    for (const e of outgoing(b, k)) visit(e.to);
    visiting.delete(k);
    done.add(k);
  }
  ns.forEach((n) => visit(n.id));
  return { ns, start: starts[0] };
}
// Trace ordinary exits backwards. Status records the player's branch, while the
// edges keep the topology of missed and historical branches for replay.
function pathsToPublicEnding(b) {
  const incoming = new Map();
  for (const e of b.edges) {
    if (e.flavor === 'hidden' || !unlocked(b, e)) continue;
    if (!incoming.has(e.to)) incoming.set(e.to, []);
    incoming.get(e.to).push(e.from);
  }
  const good = new Set(b.endingNodeIds.filter((k) => !b.nodes[k].hiddenEnding));
  for (const k of good) for (const from of incoming.get(k) ?? []) good.add(from);
  return good;
}
// Old turn records name exact edges and only contain scripts for their old
// neighbors. Preserve their topology and remember the pre-existing exceptions.
export function rememberLegacyExits(b) {
  const good = pathsToPublicEnding(b);
  const missing = Object.values(b.nodes)
    .filter((n) => n.type !== 'ending' && !good.has(n.id))
    .map((n) => n.id);
  if (missing.length) b.legacyDeadEnds = missing;
  else delete b.legacyDeadEnds;
}
export function validateBoardGraph(b) {
  const { ns, start } = structure(b);
  check(reachable(b, start.id).size === ns.length, '存在孤立格子');
  check(
    ns.every((n) => n.type === 'ending' || outgoing(b, n.id).length),
    '存在死胡同',
  );
  const good = pathsToPublicEnding(b);
  const hasArchive = Boolean(b.archive?.length);
  check(
    ns.every(
      (n) =>
        n.type === 'ending' ||
        good.has(n.id) ||
        (hasArchive && n.status === 'completed') ||
        b.legacyDeadEnds?.includes(n.id),
    ),
    '存在无法经普通路线抵达公开终点的死胡同',
  );
  check(
    b.edges.every(
      (e) =>
        !b.nodes[e.to].hiddenEnding ||
        e.conditionFlag ||
        e.locked ||
        ['current', 'completed'].includes(b.nodes[e.to].status),
    ),
    '隐藏终点需要解锁条件',
  );
  return true;
}
export function repairGraph(input, { legacy = false } = {}) {
  const b = structuredClone(input);
  const { ns, start } = structure(b);
  const ordered = ns.sort((a, z) => a.layer - z.layer || (a.id < z.id ? -1 : 1));
  const publicEnd = ordered.find((n) => n.type === 'ending' && !n.hiddenEnding);
  if (!legacy) check(publicEnd, '无法修复死胡同：缺少公开终点');
  function connect(a, z) {
    check(a && z, '无法修复此死胡同');
    let index = b.edges.length;
    while (b.edges.some((e) => e.id === 'link_' + index)) index++;
    b.edges.push({
      id: 'link_' + index,
      from: a.id,
      to: z.id,
      flavor: z.hiddenEnding ? 'hidden' : 'story',
      actionTitle: '寻找通路',
      actionPrompt: '我沿着眼前的线索寻找通路。',
      ...(z.hiddenEnding ? { conditionFlag: 'hidden_key' } : {}),
    });
  }
  for (const n of ordered) {
    if (!reachable(b, start.id).has(n.id))
      connect(ordered.filter((a) => a.layer < n.layer && a.type !== 'ending').at(-1), n);
    if (n.type !== 'ending' && !outgoing(b, n.id).length)
      connect(
        n,
        ordered.find((a) => a.layer > n.layer && !a.hiddenEnding) ?? (!legacy && publicEnd),
      );
  }
  if (legacy) {
    rememberLegacyExits(b);
  } else {
    let good = pathsToPublicEnding(b);
    // Fix downstream first so ancestors can reuse its repaired path.
    for (const n of ordered.slice().reverse()) {
      if (n.type === 'ending' || good.has(n.id)) continue;
      const next = ordered.find((a) => a.layer > n.layer && good.has(a.id)) ?? publicEnd;
      connect(n, next);
      good = pathsToPublicEnding(b);
    }
  }
  validateBoardGraph(b);
  return b;
}
export function prepareBoard(input, { legacy = false } = {}) {
  const raw = copyModelObject(input);
  dropBlank(raw, ['status', 'replanCount']);
  if (object(raw.nodes)) Object.values(raw.nodes).forEach(cleanNode);
  if (Array.isArray(raw.edges)) raw.edges.forEach(cleanEdge);
  fields(
    raw,
    [
      'id',
      'title',
      'premise',
      'anchors',
      'flags',
      'nodes',
      'edges',
      'currentNodeId',
      'endingNodeIds',
    ],
    ['status', 'replanCount', 'genre', 'genreRule', 'maxPerLayer'],
  );
  raw.genre = getGenre(raw.genre).id;
  if (raw.genre !== 'custom') delete raw.genreRule;
  else if ('genreRule' in raw) check(typeof raw.genreRule === 'string', '自定义题材规则应为文本');
  check(id(raw.id) && string(raw.title) && string(raw.premise), '副本缺少基本信息');
  if ('status' in raw) check(raw.status === 'active', '新副本状态应为 active');
  if ('replanCount' in raw) check(raw.replanCount === 0, '新副本重绘次数应为零');
  anchors(raw.anchors);
  flags(raw.flags);
  const b = repairGraph(raw, { legacy });
  if (raw.maxPerLayer !== undefined)
    checkLayerWidth(Object.values(raw.nodes), raw.maxPerLayer, '自动生成每层上限');
  check(b.nodes[b.currentNodeId]?.layer === 0, '开局必须在起点');
  const near = new Set(outgoing(b).map((e) => e.to));
  for (const n of Object.values(b.nodes)) {
    n.status = n.id === b.currentNodeId ? 'current' : near.has(n.id) ? 'available' : 'fog';
    n.hydrated = n.status !== 'fog';
    n.origin = 'planned';
    delete n.revealed;
    delete n.recap;
    delete n.entryModifier;
    if (n.status === 'current' && n.type === 'mystery') n.revealed = true;
    if (n.hydrated)
      check(
        string(n.script) && string(n.goal) && string(n.foreshadowHook),
        '起点与候选格需要剧本、目标、伏笔',
      );
    else for (const k of ['script', 'goal', 'foreshadowHook']) delete n[k];
  }
  b.status = 'active';
  b.replanCount = 0;
  check(routes(b).length, '起点没有已解锁路线');
  if (!legacy) validateBoardGraph(b);
  return b;
}
