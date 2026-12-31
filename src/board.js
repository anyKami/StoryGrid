import { validateBeats } from './story-beats.js';
import { hasEdgeCrossing } from './mapgen.js';
import {
  TYPES,
  FLAVORS,
  MAX_NODES_PER_LAYER,
  GENRES, ADULT_MODES, adultEnabled, LENGTHS,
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

export { hasEdgeCrossing };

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
  'sceneCorrected',
  'coop',
];
const edgeOptional = ['opportunityCost', 'conditionFlag', 'locked', 'pendingAction'];
export const cleanNode = (n) => dropBlank(n, nodeOptional);
export const cleanEdge = (e) => dropBlank(e, edgeOptional);

function validateCoop(c) {
  fields(c, ['characterId', 'characterName', 'targetRank', 'capsuleId', 'totalTurns', 'turnsPlayed',
    'stage', 'requiresRelationship', 'confirmedRelationship', 'status', 'boonHint', 'playerResponded', 'capsule'],
    ['archive', 'failure', 'boonId', 'inlineOpening'], '羁绊格');
  check(id(c.characterId) && string(c.characterName) && id(c.capsuleId) &&
    Number.isInteger(c.targetRank) && c.targetRank >= 1 && c.targetRank <= 10, '羁绊格角色或阶级无效');
  check([2, 3].includes(c.totalTurns) && Number.isInteger(c.turnsPlayed) &&
    c.turnsPlayed >= 0 && c.turnsPlayed <= c.totalTurns, '羁绊格轮数无效');
  check(typeof c.requiresRelationship === 'boolean' && typeof c.playerResponded === 'boolean' &&
    ['', 'friend', 'lover'].includes(c.confirmedRelationship), '羁绊关系确认状态无效');
  check(['pending', 'active', 'completed', 'failed', 'missed'].includes(c.status) &&
    ['opening', 'question', 'resolution', 'completed', 'failed', 'missed'].includes(c.stage), '羁绊格阶段无效');
  check(string(c.boonHint) && object(c.capsule) &&
    ['title', 'form', 'coreIssue', 'growthGoal', 'promptDirection', 'boonIdea'].every(k => string(c.capsule[k])) &&
    c.capsule.requiresRelationship === c.requiresRelationship &&
    Array.isArray(c.capsule.beatPlan) && c.capsule.beatPlan.length === c.totalTurns &&
    c.capsule.beatPlan.every(string), '羁绊事件胶囊无效');
}

export const coopBoonId = node => 'coop_boon_' + node.layer + '_' + node.col;
export const awaitingCoopReply = c => c.turnsPlayed === 0 || c.inlineOpening === true;
export const coopInProgress = node => node?.type === 'coop' && node.coop?.status === 'active';

export function nodeSchema(n) {
  fields(n, ['id', 'layer', 'col', 'type', 'title', 'situation'], nodeOptional);
  check(
    id(n.id) &&
      Object.hasOwn(TYPES, n.type) &&
      Number.isInteger(n.col) && n.col >= 0 && n.col < MAX_NODES_PER_LAYER &&
      Number.isInteger(n.layer) &&
      n.layer >= 0 &&
      n.layer <= 100,
    '格子类型、编号或层数无效',
  );
  check(string(n.title) && string(n.situation), '格子缺少标题或局势');
  for (const k of ['script', 'goal', 'foreshadowHook', 'unlockHint', 'entryModifier', 'recap'])
    if (k in n) check(string(n[k]), '无效的格子文本 ' + k);
  for (const k of ['hiddenEnding', 'hydrated', 'revealed', 'sceneCorrected'])
    if (k in n) check(typeof n[k] === 'boolean', '无效的格子开关');
  if ('status' in n)
    check(
      ['fog', 'available', 'current', 'completed', 'missed'].includes(n.status),
      '无效的格子状态',
    );
  if (n.type === 'coop') validateCoop(n.coop);
  else check(!('coop' in n), '只有羁绊格可以包含羁绊元数据');
  if (n.hiddenEnding) check(n.type === 'ending', '只有终点可以隐藏');
  if ('origin' in n)
    check(['planned', 'wildcard', 'replanned'].includes(n.origin) || (n.origin === 'echo' && n.type === 'ending'), '无效的格子来源');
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
  if ('pendingAction' in e) check(typeof e.pendingAction === 'boolean', '无效的路线待填写标记');
  if ('conditionFlag' in e) check(id(e.conditionFlag), '条件标记无效');
  if ('locked' in e) check(typeof e.locked === 'boolean', '锁定状态无效');
  if ('opportunityCost' in e) check(string(e.opportunityCost), '路线代价无效');
}
// A past unlock is permanent even when the item is no longer in the story.
export const activeFlags = board => board.flags.filter(flag => !flag.resolved);
export const outgoing = (b, from = b.currentNodeId) => b.edges.filter((e) => e.from === from);
// Existing committed moves may have relied on the former ID-only rule. Never
// use that exception for new judgments, route previews or unvisited endings.
export const unlocked = (b, e, fromHistory = false) =>
  e.conditionFlag ? b.flags.some(f => f.id === e.conditionFlag &&
    (fromHistory || !b.nodes[e.to].hiddenEnding || f.kind === 'hidden_key' || b.unlockedKeys?.includes(f.id))) : !e.locked;
function hasMysteryScene(n) {
  return [n.title, n.situation, n.script, n.goal, n.foreshadowHook].every(value =>
    string(value) && !/^(?:[?？.…]+|未知格|待补写|迷雾中的未知格)$|局势将在临近时揭晓|《SG填写：/u.test(value.trim()));
}

export function readyEntry(b, edge, allowReveal = false) {
  if (!edge) return false;
  const n = b.nodes[edge.to];
  if (!n?.hydrated || edge.pendingAction || coopInProgress(b.nodes[b.currentNodeId]) ||
      n.coop || n.type === 'ending') return false;
  if (n.type === 'mystery' && !n.revealed) return allowReveal && hasMysteryScene(n);
  return [n.script, n.goal, n.foreshadowHook].every(string) &&
    outgoing(b, n.id).every(e => !b.nodes[e.to].coop);
}
// Free input can still be judged while the next action cards are being written.
export const routes = (b, fromHistory = false) => b.opening || b.pendingRoutes ? [] : openRoutes(b, fromHistory);
export const openRoutes = (b, fromHistory = false) => coopInProgress(b.nodes[b.currentNodeId]) ? [] :
  outgoing(b).filter(
    (e) => unlocked(b, e, fromHistory) && !['completed', 'missed'].includes(b.nodes[e.to].status),
  );
export const visibleEnding = (b, n) =>
  !n.hiddenEnding ||
  ['current', 'completed'].includes(n.status) ||
  b.edges.some((e) => e.to === n.id && e.conditionFlag && unlocked(b, e));

export function reachable(b, start, availableOnly = false, fromHistory = false) {
  const found = new Set([start]);
  for (const from of found)
    for (const e of outgoing(b, from))
      if (
        !availableOnly ||
        (unlocked(b, e, fromHistory) && !['missed', 'completed'].includes(b.nodes[e.to].status))
      )
        found.add(e.to);
  return found;
}
function structure(b) {
  check(object(b.nodes) && Array.isArray(b.edges), '缺少格子或路线');
  const ns = Object.values(b.nodes);
  check(ns.length > 1 && ns.length <= 200 && b.edges.length <= 1000, '棋盘规模无效');
  check([5, 6, 7].includes(b.maxPerLayer), '棋盘列数必须为 5–7');
  const occupied = new Set();
  for (const [k, n] of Object.entries(b.nodes)) {
    nodeSchema(n);
    check(k === n.id, '格子编号不一致');
    check((n.origin === 'wildcard' && n.type === 'wildcard') || n.col < b.maxPerLayer, '格子超出棋盘列数');
    const cell = n.layer + ':' + n.col;
    check(!occupied.has(cell), '同层格子列坐标重复');
    occupied.add(cell);
  }
  check(new Set(b.edges.map((e) => e.id)).size === b.edges.length, '路线编号重复');
  const starts = ns.filter((n) => n.layer === 0);
  const ends = ns.filter((n) => n.type === 'ending');
  const lastLayer = Math.max(...ns.map(n => n.layer));
  const coopNodes = ns.filter(n => n.type === 'coop');
  check(coopNodes.every(n => n.layer > 0 && n.layer < lastLayer), '羁绊格只能放入内部层');
  check(new Set(coopNodes.map(n => n.coop.characterId)).size === coopNodes.length, '同章羁绊角色重复');
  check(
    starts.length === 1 &&
      starts[0].type === 'story' &&
      starts[0].col === Math.floor((b.maxPerLayer - 1) / 2) &&
      ends.length >= 2 &&
      (ends.length <= 4 || (ends.length === 5 && ends.some(n => n.origin === 'echo'))),
    '起点或终点数量无效',
  );
  check(ends.some(n => !n.hiddenEnding), '棋盘需要至少一个公开终点');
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
      a && z && a.type !== 'ending' && a.layer < z.layer &&
        (z.layer === a.layer + 1 || b.walkedEdges?.includes(e.id)),
      '规划路线须连接相邻层，跳格须有行走记录',
    );
  }
  check(!hasEdgeCrossing(b), '相邻层规划路线交叉');
  return { ns, start: starts[0] };
}
// Trace ordinary exits backwards. Status records the player's branch, while the
// edges keep the topology of missed and historical branches for replay.
function pathsToPublicEnding(b) {
  const incoming = new Map();
  for (const e of b.edges) {
    if (e.flavor === 'hidden' || e.conditionFlag || e.locked) continue;
    if (!incoming.has(e.to)) incoming.set(e.to, []);
    incoming.get(e.to).push(e.from);
  }
  const good = new Set(b.endingNodeIds.filter((k) => !b.nodes[k].hiddenEnding));
  for (const k of good) for (const from of incoming.get(k) ?? []) good.add(from);
  return good;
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
        (hasArchive && n.status === 'completed'),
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
export function validateActs(acts, first, last) {
  check(Array.isArray(acts) && acts.length > 0, '缺少章节大纲');
  let next = first;
  for (const a of acts) {
    fields(a, ['from', 'to', 'goal', 'turn'], ['edited'], '章节大纲');
    check(a.from === next && Number.isInteger(a.to) && a.to >= a.from &&
      string(a.goal) && string(a.turn) && (a.edited === undefined || a.edited === true), '章节大纲范围或内容无效');
    next = a.to + 1;
  }
  check(next === last + 1, '章节大纲没有覆盖全部层数');
}

export function prepareBoard(input) {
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
      'genre',
      'maxPerLayer',
    ],
    ['status', 'replanCount', 'opening', 'genreRule', 'adultMode', 'sideStory', 'chapterPlan', 'achievements', 'targetLength'],
  );
  check(Object.hasOwn(GENRES, raw.genre), '故事类型无效');
  if ('sideStory' in raw) check(typeof raw.sideStory === 'boolean' && GENRES[raw.genre].sideStoryDefault &&
    (!raw.sideStory || (object(raw.nodes) && !Object.values(raw.nodes).some(n => n?.coop))), '番外配置或羁绊格无效');
  if ('targetLength' in raw) check(Object.hasOwn(LENGTHS, raw.targetLength), '目标字数无效');
  if ('adultMode' in raw) check(Object.hasOwn(ADULT_MODES, raw.adultMode), '成人向偏好无效');
  if (GENRES[raw.genre].adult) check(adultEnabled(raw.adultMode), '该题材需要开启成人向内容');
  if (raw.genre !== 'custom') delete raw.genreRule;
  else if ('genreRule' in raw) check(typeof raw.genreRule === 'string', '自定义题材规则应为文本');
  check(id(raw.id) && string(raw.title) && string(raw.premise), '副本缺少基本信息');
  if ('status' in raw) check(raw.status === 'active', '新副本状态应为 active');
  if ('replanCount' in raw) check(raw.replanCount === 0, '新副本重绘次数应为零');
  anchors(raw.anchors);
  flags(raw.flags);
  const b = raw;
  validateBoardGraph(b);
  check(b.endingNodeIds.length <= 4 && !Object.values(b.nodes).some(n => n.origin === 'echo'), '开局起点或终点数量无效');
  const layers = Math.max(...Object.values(b.nodes).map(n => n.layer)) + 1;
  check(layers >= 4 && layers <= 20, '开局层数必须为 4–20');
  if (b.chapterPlan !== undefined) {
    fields(b.chapterPlan, ['acts'], ['chapterGoal', 'endingPreference', 'beats'], '章节规划');
    for (const key of ['chapterGoal', 'endingPreference']) {
      if (key in b.chapterPlan) check(string(b.chapterPlan[key]), '章节偏好应为非空文本');
    }
    validateActs(b.chapterPlan.acts, 1, layers);
    if (b.chapterPlan.beats !== undefined) validateBeats(b.chapterPlan.beats, layers);
  }
  check(Object.values(b.nodes).every(n => n.col < b.maxPerLayer), '开局节点超出生成列数');
  check(b.nodes[b.currentNodeId]?.layer === 0, '开局必须在起点');
  const near = new Set(outgoing(b).map((e) => e.to));
  for (const n of Object.values(b.nodes)) {
    n.status = n.id === b.currentNodeId ? 'current' : near.has(n.id) ? 'available' : 'fog';
    n.hydrated = n.status !== 'fog';
    n.origin = 'planned';
    if (n.coop) check(n.coop.status === 'pending' && n.coop.stage === 'opening' && n.coop.turnsPlayed === 0 &&
      !n.coop.playerResponded && !n.coop.confirmedRelationship && !n.coop.archive && !n.coop.failure &&
      !n.coop.boonId, '开局羁绊格须处于未演出状态');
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
  const boonIds = new Set(Object.values(b.nodes).filter(n => n.coop).map(coopBoonId));
  check(b.flags.every(f => !boonIds.has(f.id)), '开局不能预领羁绊筹码');
  b.status = 'active';
  b.replanCount = 0;
  if ('opening' in b) check(b.opening === true, '开篇状态无效');
  check(openRoutes(b).length, '起点没有已解锁路线');
  return b;
}
