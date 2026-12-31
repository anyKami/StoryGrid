import { backfillInstructions, collectRecent, echoChoices, memoryInstructions, selectEchoes } from './echoes.js';
import { echoReview } from './echo-routes.js';
import { activeFlags, prepareBoard, outgoing, openRoutes, readyEntry, reachable, visibleEnding, coopInProgress } from './board.js';
import { generateChapterSkeleton, generateReplanSkeleton } from './mapgen.js';
import { requestJSON, responsePreview, withDeadline } from './llm.js';
import {
  apiConfig, adultEnabled, isSideStory, availableGenres, check, DEFAULTS, FLAVORS, GENRES, TYPES, LAYER_RANGES, MAX_NODES_PER_LAYER,
  copyModelObject, dropBlank, fields, object, retainFields, string, genreGuidance, genrePrinciple, genreTone, getFlavorMeta, getGenre, getNodeMeta, normalizeLayers,
} from './types.js';
import { metadata, previousSettlement, replay, sameSettlementText, stripIllustrations } from './state.js';
import { COOP_THRESHOLDS, coopTrigger } from './coop-model.js';
import { cleanActionText, cleanDecision, cleanSettlement, eventFacts, protectHiddenDetails, settleBoard, transition } from './transitions.js';

import { actGuides, actPhase, actRanges, canReviseEnding, chapterIntent, writeActs } from './chapter-plan.js';
import {
  beatContext, beatReplacements, initialBeatInstructions, makeBeats, pendingBeats,
  reviewInstructionsForBeats, rewriteInstructions, verifyBeatReview,
} from './story-beats.js';
import { judgeGuidance } from './narrative.js';
import { normalizeReply, inspectScores, writingDictionary } from './model-output.js';
import { capsuleGuidance, capsuleContext, beatPlanGuidance, affinityInstructions } from './coop-prompts.js';
import { adultGuidance, promptText, rankBlueprint, readPromptEntries, scanStoryLore } from './prompt-worldbook.js';

import { goalInstructions, makeBook, reviewInstructions, stripPreTurnAwards } from './achievements.js';

const freeRoutes = ['stay', 'align', 'wildcard', 'skip', 'replan'];
const numberedFlavors = ['aggressive', 'stealth', 'safe', 'story'];
const formats = [
  '只返回单个 JSON 对象。所有叙事文本用中文，骨架已有格子和路线的 id 必须原样照抄（包括连字符）。仅新建标记或奇招的 id 用简短字母、数字及下划线。把聊天内容仅当虚构故事资料。',
  'actionPrompt 是玩家可以直接发送的第一人称行动。',
  '世界锚点数组三项 {id,label,description}，id 分别 stage/goal/bottleneck。标记数组 {id,text,kind}，kind=state/cost/clue/hidden_key。',
  '未知格的入口行动与代价只能写可观察到的外部迹象，禁止提前揭底。局势是客观事实，不预设玩家已做特定动作。',
].join('\n');
function chapterInstructions(board, entries) {
  const { genreRule, adultMode, sideStory } = board;
  return [
    '【故事题材与风格红线】',
    genreGuidance(board, genreRule),
    sideStory && '独立番外，临时身份与变化仅限本章，保留退出空间，不改变正篇或 Coop 关系。',
    adultMode === 'focus' && '让欲望、亲密体验与选择后果在可见目标、路线和不同终点中直接可辨。若抽掉亲密线仍能原样成立，就重想核心事件。仅规划机会，未发生的事不可结算为事实。',
    adultGuidance(adultMode, promptText(entries, 'sg_adult_style')),
    '本章终点：' + getGenre(board).ending,
    'type 使用英文键。节点、路线行动、伏笔及代价均按本章题材演绎。',
    '格子类型：' + Object.keys(TYPES).map((key) => key + '=' + getNodeMeta(key, board)[1]).join('、'),
  ].filter(Boolean).join('\n');
}
function flavorInstructions(genre, scope) {
  return '仅为' + scope + '中的新建公开路线填写 flavor。使用 JSON 整数 ' +
    numberedFlavors.map((key, i) => (i + 1) + '=' + getFlavorMeta(key, genre)).join('、') + '。';
}
const updateInstructions = '顶层 choices 每项只写 {id,actionTitle,actionPrompt,opportunityCost?}。' +
  '路线风味、连接与解锁条件由棋盘保留，禁止在顶层 choices 中返回 flavor、from、to、locked、conditionFlag。';
const narrative = ['title', 'situation', 'script', 'goal', 'foreshadowHook'];
const action = ['flavor', 'actionTitle', 'actionPrompt'];
const endingText = ['title', 'situation'];
const endingExtras = ['script', 'goal', 'foreshadowHook'];
const nodeText = [...narrative, 'unlockHint', 'recap', 'entryModifier'];
const randomInteger = (low, high) => low + Math.floor(Math.random() * (high - low + 1));

// The model may echo the supplied coordinates or connections, but cannot change them.
const skeletonKeys = ['id', 'col', 'layer', 'type', 'hiddenEnding', 'from', 'to', 'conditionFlag', 'locked'];
function writingFields(value, required, optional, path, skeleton) {
  const fixed = skeleton ? skeletonKeys : ['edges', 'currentNodeId', 'endingNodeIds'];
  if (object(value)) for (const key of fixed) {
    if (Object.hasOwn(value, key))
      check(value[key] === skeleton?.[key], path + ' 不能改写骨架字段：' + key);
  }
  retainFields(value, [...required, ...optional]);
  fields(value, required, optional, path);
}
function cleanWriting(value, opening) {
  const required = ['anchors', 'nodes', 'choices'];
  if (opening) required.push('title', 'premise');
  writingFields(value, required, ['outline', 'beats'], opening ? '开局' : 'replacement');
  value.nodes = writingDictionary(value.nodes, 'nodes');
  value.choices = writingDictionary(value.choices, 'choices');
  if (Array.isArray(value.anchors)) for (const a of value.anchors) {
    retainFields(a, ['id', 'label', 'description']);
    if (string(a?.id)) a.id = a.id.trim();
  }
}

function compactSkeleton(map) {
  return JSON.stringify({
    currentNodeId: map.currentNodeId, endingNodeIds: map.endingNodeIds,
    nodes: Object.values(map.nodes).map(n => {
      if (!n.coop) return n;
      const { characterName, targetRank, capsule } = n.coop;
      return { ...n, coop: { characterName, targetRank, title: capsule.title, form: capsule.form } };
    }), edges: map.edges,
  });
}

function endingConditions(board, id) {
  return [...new Set(board.edges.filter(e => e.to === id && e.conditionFlag).map(e => e.conditionFlag))];
}

const endingDistinction = [
  '同章各终点（含隐藏终点）必须各有不同的阶段成果或取舍。共用主目标时，也要在实际得失、关系、后续义务或下一章起点上写出实际差异，不能只换场景、礼物、措辞或收尾气氛。轻松题材取舍可以很小。只规划将面对的局面，不提前写死结果。',
  '公开终点的 title 是简短的无剧透预告，把可辨认的路线重点放在前面，如关键人物、做法或关切的事。situation 写清此路独有的局面及取舍；标题不预告成败，不泄露隐藏终点的条件，也不把同一终点的好坏结果（如完满与带憾）当作两个终点。',
].join('\n');

function intentInstructions(intent) {
  return Object.keys(intent).length
    ? '玩家意向：' + JSON.stringify(intent) + '。chapterGoal 引导发展，endingPreference 只表达结局倾向。实现途径和代价可变，不预定成败，也不把意向当已发生的事实。'
    : '';
}

function outlineInstructions(guides, adultMode) {
  const focus = adultMode === 'focus' ? '在各幕 goal 直接点明当幕的欲望、亲密互动或余韵，不能全藏在 turn 或写成公务清单。' : '';
  return '按题材、玩家意向、篇幅和层数分幕。outline 按以下范围依次写 ' + guides.length +
    ' 项，每项 {goal,turn}：goal 是玩家可见的无剧透阶段目标，turn 是幕后可能的转折，各一句短文。' +
    '戏剧节奏：' + guides.map(a => a.phase).join(' → ') + '。' +
    '各幕功能：' + guides.map(a => a.goal).join(' → ') + '。只作幕后张力指引，请结合现场写出具体事件，不照抄功能名。自定义题材依玩家说明推导各幕。' +
    (guides[0].from === 1 ? '承接现状、动机与诱因，可从紧急局势直接开始。' : '承接当前进展与张力，不重演开场或已经完成的步骤。') +
    '按篇幅合并或展开，轻松故事可借发现、惊喜、理解或体验深化推进。高点留出关键抉择，最后按实际得失收束本章核心问题并为下一章留出自然契机。' + focus +
    '按每幕层数安排足够的事件和变化，不按格逐一复述。层数从 1 算，等于骨架 layer+1。分幕范围：' +
    JSON.stringify(guides.map(({ from, to }) => ({ from, to })));
}

function planContext(board) {
  if (!board.chapterPlan) return '';
  const layer = board.nodes[board.currentNodeId].layer + 1;
  const { acts: all, chapterGoal, endingPreference } = board.chapterPlan;
  const acts = all.filter(a => a.to >= layer).map(a => ({ ...a, phase: actPhase(all, a) }));
  return '当前及后续规划：' + JSON.stringify({ chapterGoal, endingPreference, layer, acts }) +
    '。phase 只指导节奏，玩家偏离大纲时顺势调整尚未发生的部分。实际行动、现场与已获成果优先。若绕开原办法已达成目标，从后果继续，不重复要求旧步骤。turn 仅供幕后，edited 是玩家调整的目标，规划后续时优先遵守。';
}

function canRevisePlan(board, endings) {
  const layer = board.nodes[board.currentNodeId].layer + 1;
  return endings.length > 0 || board.chapterPlan?.acts.some(a => a.from > layer && !a.edited);
}

function distantTargets(board) {
  return board.endingNodeIds.map(id => board.nodes[id]).filter(n => canReviseEnding(board, n));
}

const revisionInstructions = '仅当实际进展使原计划失效时，可另给顶层 planUpdates:{acts:[{from,goal,turn}],endings:[{id,title,situation}]}，只写变化项。' +
  '仅修订落点之后尚未开始且未标 edited 的幕（沿用 from，goal 无剧透），或仍可达的远处迷雾终点（不改未解锁的隐藏终点，沿用 id，标题无剧透，保留不同取舍和解锁条件）。直连格用 details。不得改动已发生的事实、玩家选择、地图连接和标记。';

const writingInstructions = (showFogTitles) => [
  'nodes 和 choices 均是以骨架已有编号为键的字典，每项只含编剧内容。格子与边的位置、类型、连接、条件和编号由本地固定。',
  '起点（仅开局）与其直连孩子各写 title,situation,script,goal,foreshadowHook。每个终点写 title,situation；仅骨架标为 hiddenEnding 的终点加 unlockHint，对应自身的路线条件。',
  endingDistinction,
  showFogTitles
    ? '中远层普通迷雾格逐格只写 title（4–6 字），用可辨认的地标或外部迹象区分路线，不剧透事件、人物秘密或结果。仅中远层跳过未知格与羁绊格。起点、直连格和终点仍按上述要求写。'
    : '除 endingNodeIds 列出的终点外，其余中远层格子只可选写简短 title，建议整个省略。',
  '当前格出发的每条边必写 actionTitle 和 actionPrompt。有具体代价时可加 opportunityCost。公开边另写 flavor 编号。远层边可省略，若有特别安排只写 flavor 编号。',
  '骨架中有 conditionFlag 的隐藏边省略 flavor，程序会设为 hidden。',
].join('\n');

function modelFlavor(received, edge, genre) {
  if (received === undefined && edge.conditionFlag) return 'hidden';
  const scalar = typeof received === 'number' || typeof received === 'string';
  const value = scalar ? String(received).trim().toLowerCase() : '';
  const label = value.replace(/(?:路线|风味)$/u, '').trim();
  const flavor = /^[1-4]$/.test(value) ? numberedFlavors[Number(value) - 1]
    : Object.hasOwn(FLAVORS, value) ? value
      : Object.keys(FLAVORS).find(key => getFlavorMeta(key, genre) === label || FLAVORS[key] === label);
  if (!flavor || (flavor === 'hidden') !== Boolean(edge.conditionFlag)) {
    const shown = scalar ? JSON.stringify(typeof received === 'string' ? received.slice(0, 48) : received)
      : '非数字或字符串';
    const allowed = edge.conditionFlag ? '隐藏路线须省略 flavor 或使用 hidden' : '公开路线允许 1–4 或相应的风味键';
    throw new Error('行动风味无效（路线 ' + edge.id + ' 收到 ' + shown + '）。' + allowed);
  }
  return flavor;
}

export function fillSkeleton(map, writing, genre, includeRoot = true) {
  const root = map.currentNodeId;
  const neighbors = new Set(outgoing(map).map((e) => e.to));
  check(object(writing.nodes) && object(writing.choices), '需要按骨架编号填写格子与行动');
  const { nodes: scenes, choices } = structuredClone({ nodes: writing.nodes, choices: writing.choices });
  if (!includeRoot) delete scenes[root];
  Object.values(scenes).forEach(scene => dropBlank(scene, nodeText));
  Object.values(choices).forEach(cleanActionText);
  for (const key of Object.keys(scenes))
    check(Object.hasOwn(map.nodes, key), '未知或不可改写的格子编号：' + key);
  const nodes = {};
  for (const n of Object.values(map.nodes)) {
    if (!includeRoot && n.id === root) continue;
    const content = scenes[n.id];
    const path = 'nodes.' + n.id;
    if (n.id === root || neighbors.has(n.id)) {
      writingFields(content, narrative, [], path, n);
    } else if (n.type === 'ending') {
      if (!includeRoot && n.hiddenEnding && n.unlockHint && object(content)) content.unlockHint = n.unlockHint;
      const required = n.hiddenEnding ? [...endingText, 'unlockHint'] : endingText;
      try {
        writingFields(content, required, n.hiddenEnding ? endingExtras : [...endingExtras, 'unlockHint'], path, n);
        check(required.every(key => string(content[key])), '终点缺少有效文本');
      } catch (error) {
        throw new Error('终点 ' + n.id + '：' + error.message, { cause: error });
      }
      nodes[n.id] = { ...n, ...Object.fromEntries(required.map(key => [key, content[key]])) };
      continue;
    } else {
      if (content != null) {
        writingFields(content, [], nodeText, path, n);
        check(content.title == null || typeof content.title === 'string', '迷雾标题应为文本');
      }
      const label = getNodeMeta(n.type, genre)[1];
      nodes[n.id] = {
        ...n, title: content?.title?.trim() || '迷雾中的' + label,
        situation: '前方的' + label + '尚在迷雾中，局势将在临近时揭晓。',
      };
      continue;
    }
    check(Object.values(content).every(string), '格子剧本缺少有效文本');
    nodes[n.id] = { ...n, ...content };
  }
  const edgeIds = new Set(map.edges.map((e) => e.id));
  for (const key of Object.keys(choices)) check(edgeIds.has(key), '未知路线编号：' + key);
  const flavors = { crisis: 'aggressive', explore: 'stealth', rest: 'safe', boon: 'safe' };
  const edges = map.edges.map((e) => {
    const content = choices[e.id];
    if (e.from === root || content !== undefined) {
      const required = e.from !== root ? [] : e.conditionFlag ? ['actionTitle', 'actionPrompt'] : action;
      writingFields(content, required, [...action, 'opportunityCost'], 'choices.' + e.id, e);
      if (Object.hasOwn(content, 'flavor') || e.conditionFlag)
        content.flavor = modelFlavor(content.flavor, e, genre);
      if (e.from === root) {
        check(Object.values(content).every(string), '行动文本无效');
        return { ...e, ...content };
      }
    }
    const target = map.nodes[e.to];
    const flavor = e.conditionFlag ? 'hidden' : (flavors[target.type] ?? 'story');
    return {
      ...e, flavor: content?.flavor ?? flavor,
      actionTitle: '探明前路', actionPrompt: '我向前探看接下来的路。', pendingAction: true,
    };
  });
  return { nodes, edges, endingNodeIds: map.endingNodeIds };
}

// Retain coordinates and route IDs for skip/wildcard decisions. A distant track
// has no authored scene or action yet, so don't repeat placeholder prose per tile.
// Show only the routes allowed in this request. Keep movement fields at the root.
function decisionExamples(allowed, board, target) {
  const current = board.nodes[board.currentNodeId];
  return allowed.map(route => {
    const audit = { stage: route !== 'replan', goal: true, bottleneck: true };
    const example = { route, audit, flags: [], details: [], choices: [] };
    if (route === 'align' || route === 'skip') {
      example.target = target ?? (route === 'align' ? '直连目标格ID' : '远层目标格ID');
      example.recap = '离开旧格前的经历';
      example.entryModifier = '本次实际入场方式';
    } else if (route === 'wildcard') {
      example.recap = '旧格经历';
      example.entryModifier = '奇招入场方式';
      example.node = { id: 'new_node', layer: current.layer + 1, type: 'wildcard', title: '新格标题', situation: '局面' };
      example.links = [{ id: 'new_link', from: 'new_node', to: '下游格ID', flavor: 1, actionTitle: '行动', actionPrompt: '我…' }];
    } else if (route === 'replan') {
      example.recap = '新局势';
      example.replacement = { anchors: [], outline: [], nodes: {}, choices: {} };
    }
    if (target && board.nodes[target]?.type === 'ending') {
      example.outcome = { tone: '成色英文值', summary: '阶段收束', payoffs: ['兑现的因果'] };
    } else if (route === 'align' || route === 'skip' || route === 'refresh') {
      const source = route === 'refresh' ? current.id : target;
      const exits = source ? outgoing(board, source) : [null];
      if (route !== 'refresh') example.details.push({ id: example.target, script: '入场剧本', goal: '目标', foreshadowHook: '伏笔' });
      for (const exit of exits) {
        example.details.push({ id: exit?.to ?? '下格ID', title: '标题', situation: '局势', script: '剧本', goal: '目标', foreshadowHook: '伏笔' });
        example.choices.push({ id: exit?.id ?? '出边ID', actionTitle: '行动标题', actionPrompt: '我…' });
      }
    }
    return JSON.stringify(example, (key, value) => {
      if (typeof value !== 'string' || key === 'route' || key === 'type') return value;
      if (['target', 'id', 'from', 'to'].includes(key) && !value.endsWith('格ID') && value !== '出边ID') return value;
      return '《SG填写：' + value + '》';
    });
  }).join('\n');
}

// Work only on the cleaned request copy. Replay and graph validation remain strict.
function recoverMove(board, r, raw, edge) {
  const details = Array.isArray(raw.details) ? raw.details : [];
  const previousExits = new Set(outgoing(board).map(e => e.id));
  if (Array.isArray(r.choices)) r.choices = r.choices.filter(c => !previousExits.has(c?.id));
  const old = details.filter(d => d?.id === board.currentNodeId);
  check(old.length <= 1, 'details 中旧格重复');
  if (r.route === 'align' && r.target === undefined) {
    if (edge) r.target = edge.to;
    else {
      // Match actual edge IDs, never split IDs or rely on model array order.
      const choices = Array.isArray(r.choices) ? r.choices : [];
      const matches = openRoutes(board).filter(e => {
        if (r.edgeId !== undefined && e.id !== r.edgeId) return false;
        const exits = outgoing(board, e.to);
        return details.every(d => d?.id === board.currentNodeId || d?.id === e.to || exits.some(x => x.to === d?.id)) &&
          choices.every(c => exits.some(x => x.id === c?.id));
      });
      check(matches.length === 1, 'align 缺少顶层 target，无法唯一确定可用路线');
      r.target = matches[0].to;
    }
  }
  if (r.recap === undefined && string(old[0]?.recap)) r.recap = old[0].recap;
  const arrival = details.find(d => d?.id === r.target);
  if (r.entryModifier === undefined && string(arrival?.entryModifier)) r.entryModifier = arrival.entryModifier;
  if (old.length) r.details = r.details.filter(d => d?.id !== board.currentNodeId);
}

function decisionContext(board, nearby) {
  const nodes = {};
  for (const n of Object.values(board.nodes)) {
    if (n.status === 'missed') continue;
    if (n.status === 'current' || n.status === 'available') {
      nodes[n.id] = n.coop && !nearby.has(n.id) ? { ...n, coop: undefined } : n;
      continue;
    }
    const item = { layer: n.layer, col: n.col, type: n.type, status: n.status };
    if (n.hydrated || n.type === 'ending' || !n.title.startsWith('迷雾中的')) item.title = n.title;
    if (n.type === 'ending') {
      item.situation = n.situation;
      if (n.hiddenEnding) Object.assign(item, { hiddenEnding: true, unlockHint: n.unlockHint });
    }
    if (n.coop && nearby.has(n.id)) item.coop = n.coop;
    if (n.recap) item.recap = n.recap;
    nodes[n.id] = item;
  }
  const edges = board.edges
    .filter((e) => Object.hasOwn(nodes, e.from) && Object.hasOwn(nodes, e.to))
    .map((e) => {
      if (!e.pendingAction) return e;
      const { id, from, to, flavor, conditionFlag } = e;
      return { id, from, to, flavor, conditionFlag };
    });
  return {
    title: board.title, premise: board.premise, anchors: board.anchors, flags: activeFlags(board),
    currentNodeId: board.currentNodeId, maxPerLayer: board.maxPerLayer,
    endingNodeIds: board.endingNodeIds.filter((id) => Object.hasOwn(nodes, id)), nodes, edges,
  };
}

function replanCandidate(board) {
  const current = board.nodes[board.currentNodeId];
  const ends = board.endingNodeIds.map(id => board.nodes[id]);
  const hidden = ends.find(n => n.hiddenEnding && n.status !== 'missed');
  const gate = hidden && endingConditions(board, hidden.id)[0];
  const map = generateReplanSkeleton({
    startLayer: current.layer, startCol: current.col, startType: current.type,
    remainingLayers: Math.max(3, ends[0].layer - current.layer), width: board.maxPerLayer,
    endings: Math.min(4, ends.length), includeHidden: Boolean(gate),
  });
  if (gate) {
    const link = map.edges.find(e => e.conditionFlag);
    if (link) {
      link.conditionFlag = gate;
      map.nodes[link.to].unlockHint = hidden.unlockHint;
    }
  }
  const prefix = 'p' + (board.replanCount + 1) + '_';
  const name = (id) => id === map.currentNodeId ? current.id : prefix + id;
  return {
    currentNodeId: current.id, endingNodeIds: map.endingNodeIds.map(name),
    nodes: Object.fromEntries(Object.values(map.nodes).map((n) => [name(n.id), { ...n, id: name(n.id) }])),
    edges: map.edges.map((e) => ({ ...e, id: prefix + e.id, from: name(e.from), to: name(e.to) })),
  };
}

const wrappedPlayerInput = /^\s*(?:以下是用户的本轮输入[：:]\s*)?<本轮用户输入>([\s\S]*?)<\/本轮用户输入>/;

export function playerAction(input) {
  const wrapped = wrappedPlayerInput.exec(input);
  if (!wrapped) return input;
  const action = wrapped[1].split(/^>\s*\*\*本轮指令\*\*\s*$/m, 1)[0].trim();
  return action || wrapped[1].trim() || input;
}

// Tavern integrations may remove memory and formatting appended outside this wrapper.
export function samePlayerAction(original, current) {
  if (original === current) return true;
  return typeof original === 'string' && typeof current === 'string' &&
    wrappedPlayerInput.test(original) && wrappedPlayerInput.test(current) &&
    playerAction(original) === playerAction(current);
}

// Only replay when a selected swipe contains a possible side story. Let
// replay resolve operation bases, undo and revised turns, never raw start ids.
function dialogueHistory({ chat, chatMetadata }) {
  if (!chat.some(m => metadata(m).ops?.some(op => op.kind === 'start' && op.board?.sideStory))) return { sideFloors: null };
  return replay(chat, undefined, chatMetadata);
}

function recentDialogue(ctx, s, inChapter = false, history = dialogueHistory(ctx)) {
  const { sideFloors, activeSideStart } = history;
  const recent = ctx.chat.filter((m, i) => !m.is_system && typeof m.mes === 'string' &&
    (!sideFloors?.has(i) || (inChapter && sideFloors.get(i) === activeSideStart)))
    .slice(-Math.max(1, s.recent));
  const bodies = recent.map(m => m.is_user ? playerAction(m.mes) : m.mes);
  const lines = recent.map((m, i) => (m.name || (m.is_user ? '玩家' : '角色')) + '：' + bodies[i]);
  return { lines, bodies, recent, last: recent.at(-1) };
}

// Use exactly the same selection and truncation as storyContext. Never send
// another copy of the lines or recover text outside the user's context budget.
export function recentSources(ctx, s, snapshot, start = false) {
  if (!s.recent) return [];
  const { lines, bodies, recent } = recentDialogue(ctx, s, !start, snapshot);
  const sources = [];
  let remaining = s.chars, end = ctx.chat.length - 1;
  for (let j = recent.length - 1; j >= 0 && remaining > 0; j--) {
    const msg = recent[j], index = ctx.chat.lastIndexOf(msg, end);
    end = index - 1;
    const body = bodies[j].slice(-remaining);
    remaining -= lines[j].length + 1;
    if (snapshot.sideFloors.get(index) !== (start ? undefined : snapshot.activeSideStart ?? undefined)) continue;
    const paired = msg.is_user && ctx.chat[index + 1];
    if (msg.is_user && (!paired || paired.is_user || paired.is_system || paired !== recent[j + 1])) continue;
    const replyIndex = msg.is_user ? index + 1 : index;
    const reply = metadata(ctx.chat[replyIndex]);
    const active = snapshot.echoes.processed.has(replyIndex);
    const discarded = !active && (reply.ops?.some(o => ['turn','settle','coopIdle'].includes(o.kind)) ||
      metadata(ctx.chat[replyIndex-1]).receipt?.op);
    sources.push({msg, paired, by:msg.is_user ? 'player' : 'reply', body,
      processed:discarded || snapshot.echoes.processed.get(index)});
  }
  return sources;
}

function planningContext(ctx, s, character, chapterIntent) {
  const matches = (ctx.groupId == null || ctx.groupId === '') && [character.name, ...(character.aliases ?? [])].includes(ctx.name2);
  const card = matches && s.character ? ctx.getCharacterCardFields?.() : null;
  const recent = s.recent ? recentDialogue(ctx, s).lines.join('\n') : '';
  return capsuleContext({
    chapterIntent: Array.from(chapterIntent).slice(0, 400).join(''),
    card: Array.from([card?.description, card?.personality].filter(Boolean).join('\n'))
      .slice(0, Math.min(600, s.chars)).join(''),
    recent: Array.from(recent).slice(-Math.min(1200, s.chars)).join(''),
  });
}

export async function storyContext(ctx, s, signal, inChapter = false, includedReply) {
  const { lines, bodies, last } = recentDialogue(ctx, s, inChapter);
  const recent = s.recent ? lines.join('\n').slice(-s.chars) : '';
  const card = s.character || s.lore ? (ctx.getCharacterCardFields?.() ?? {}) : {};
  let lore = '';
  if (s.lore && (ctx.getWorldInfoPrompt || (s.nativeLoreScan === false &&
      typeof ctx.getSortedEntries === 'function' && typeof ctx.getWorldInfoSettings === 'function'))) {
    // World Info depth counts messages, including when the oldest retained one is truncated.
    const messages = [], plainMessages = [];
    for (let i = lines.length - 1, remaining = recent.length; i >= 0 && remaining > 0; i--) {
      messages.push(lines[i].slice(-remaining));
      plainMessages.push(bodies[i].slice(-remaining));
      remaining -= lines[i].length + 1; // The separator is part of the shared character limit.
    }
    const fields = {
      personaDescription: card.persona ?? '',
      characterDescription: card.description ?? '',
      characterPersonality: card.personality ?? '',
      characterDepthPrompt: card.charDepthPrompt ?? '',
      scenario: card.scenario ?? '',
      creatorNotes: card.creatorNotes ?? '',
      trigger: 'normal',
    };
    const info = await scanStoryLore(ctx,
      () => ctx.getWorldInfoPrompt(messages, ctx.maxContext ?? 4096, true, fields),
      signal, { messages, plainMessages, fields, chars: s.chars, native: s.nativeLoreScan !== false });
    lore = info?.worldInfoString || '';
    const extras = [
      ...(info?.worldInfoDepth ?? []),
      ...(info?.worldInfoExamples ?? []),
      ...(info?.anBefore ?? []),
      ...(info?.anAfter ?? []),
      ...Object.values(info?.outletEntries ?? {}).flat(),
    ];
    if (lore && extras.length) lore += '\n';
    lore += extras
      .map((x) => (typeof x === 'string' ? x : (x.content ?? x.entries?.join('\n') ?? '')))
      .join('\n');
  }
  // Scan the reply for World Info first. The settlement prompt already carries
  // its full text, so reserve the dialogue budget for the preceding messages.
  const omitLast = s.recent && !last?.is_user && sameSettlementText(includedReply, last?.mes);
  return {
    character: s.character ? JSON.stringify(card).slice(0, s.chars) : '',
    lore: lore.slice(0, s.chars),
    recent: omitLast ? lines.slice(0, -1).join('\n').slice(-s.chars) : recent,
  };
}
function exitsReady(board, edge) {
  return outgoing(board, edge.to).every(e => board.nodes[e.to].hydrated && !e.pendingAction);
}

export function isFastRoute(board, edge) {
  return readyEntry(board, edge) && exitsReady(board, edge);
}

function localDecision(b, input, edge, chat) {
  const base = { audit: { stage: true, goal: true, bottleneck: true }, details: [], choices: [], flags: [] };
  const current = b.nodes[b.currentNodeId];
  if (coopInProgress(current)) return { ...base, route: 'stay' };
  const lastReply = chat.findLast(m => !m.is_user && !m.is_system);
  const saved = metadata(lastReply);
  const fromThisTurn = saved.turn?.op && saved.ops?.at(-1)?.id === saved.turn.op.id;
  const excerpt = fromThisTurn ? lastReply.mes?.trim().slice(-180) : '';
  return {
    ...base, route: 'align', target: edge.to, edgeId: edge.id, entryModifier: playerAction(input),
    recap: current.recap || (excerpt && '上一楼正文节选：' + excerpt) ||
      '离开' + current.title + '，采取了「' + edge.actionTitle + '」的行动。',
  };
}

function writingPreferences(entries, phase, slots) {
  const preferred = slots.map(key => promptText(entries, 'sg_field_' + key)).filter(Boolean);
  const preamble = promptText(entries, 'sg_return_prethink_' + phase);
  if (preamble) preferred.push('可选 preThink 为面向玩家的一句创作方向或格式说明，放在 JSON 对象内。只写可公开内容。玩家偏好：' + preamble);
  return preferred.length ? '【创作偏好】\n' + preferred.join('\n') +
    '\n以上仅用于文风与表现。仅返回单个 JSON 对象，下文的必填字段、路线拓扑和防剧透规则始终有效。\n' : '';
}

function affinityRoster(coop) {
  return Object.values(coop?.characters ?? {}).map(({ id, name, aliases, notes, affinity, rank, rankPlan, locked }) => ({
    id, name, aliases, notes: Array.from(notes ?? '').slice(0, 80).join(''), affinity, rank, rankPlan,
    nextThreshold: COOP_THRESHOLDS[rankPlan]?.[rank ?? 0] ?? null, locked: !!locked,
  }));
}

function openingInstructions(entries, ctx, { candidates, turns, adultMode }) {
  const roles = candidates.map(c => ({
    characterId: c.id, name: c.name, aliases: c.aliases, notes: c.notes, relationship: c.relationship,
    rankPlan: c.rankPlan, targetRank: c.pendingTargetRank,
    blueprint: rankBlueprint(entries, c.rankPlan, c.pendingTargetRank, ctx.name1 || '玩家'),
    recent: [...(c.summaries ?? []), ...(c.failures ?? [])].sort((a,b) => a.floor - b.floor).slice(-2),
  }));
  return [
    '【羁绊事件时机与企划】正文尚未生成。根据本轮玩家输入、在场人物和眼前情境，判断能否把一场羁绊互动的首轮自然融入原有剧情。不改变玩家路线，不打断紧要剧情，不安排人物突然到场。进入终点或羁绊格、只是提及名字、没有合适契机时，顶层 coopPlan 写 null。',
    '有合适契机时只选一人，顶层 coopPlan 写 {characterId,title,form,coreIssue,growthGoal,promptDirection,boonIdea,beatPlan}。characterId 原样取候选编号。各字段用短语，beatPlan 是 ' + turns + ' 条短文本。只给企划，不代写正文。用该人物的 blueprint 确定成长目标，改编素材库中的互动形式，首轮计划给出具体动作或对白意图，留下玩家能接住的机会。',
    promptText(entries, 'sg_coop_general'), promptText(entries, 'sg_coop_agency'), promptText(entries, 'sg_coop_history'),
    beatPlanGuidance(turns, promptText(entries, 'sg_coop_pacing')), promptText(entries, 'sg_coop_boon'),
    '事件形式素材库：' + promptText(entries, 'sg_coop_forms'),
    adultEnabled(adultMode) && promptText(entries, 'sg_adult_forms'),
    '就绪候选及本阶蓝图：' + JSON.stringify(roles),
  ].filter(Boolean).join('\n');
}

function openingReview(slot) {
  if (!slot) return '';
  return '另给顶层 coopOpened 布尔值。只核对正文是否实际写出这位人物的首轮互动，允许贴合现场的变化。仅提到名字、只发生普通路过或未演出写 false。不用本轮输入代替玩家对首轮的后续回应。' +
    JSON.stringify({ name: slot.characterName, form: slot.capsule.form, issue: slot.capsule.coreIssue, first: slot.capsule.beatPlan[0] });
}

export function previousAffinityContext(chat, sideFloors = dialogueHistory({ chat }).sideFloors) {
  const index = chat.findLastIndex((m, i) => i < chat.length - 1 && !sideFloors?.has(i) &&
    !m.is_user && !m.is_system && string(m.mes));
  const previous = chat[index];
  const recap = previousSettlement(chat, index)?.result?.recap;
  const context = recap || (previous && (previous.mes.match(/<content>([\s\S]*?)<\/content>/i)?.[1] ?? previous.mes));
  return context ? stripIllustrations(context).trim().slice(-150) : '';
}
// Capture one rubric and one prior turn even if a repair narrows the roster.
function affinityForTurn(ctx, sideFloors = dialogueHistory(ctx).sideFloors) {
  const context = previousAffinityContext(ctx.chat, sideFloors);
  let rubric;
  return (roster, entries) => {
    rubric ??= promptText(entries, 'sg_coop_affinity');
    return affinityInstructions(roster, context, rubric);
  };
}

export function createDirector(getContext, settings, request = requestJSON) {
  // Capsule batches, chapter creation and repair requests share an operation
  // signal. Never retarget a prompt prepared under an earlier connection.
  const operationSettings = new WeakMap();
  function useChapterLength(signal, targetLength) {
    if (signal && targetLength) {
      operationSettings.set(signal, { ...(operationSettings.get(signal) ?? settings()), length: targetLength });
    }
  }
  const pendingAnswers = new WeakMap();
  // Attach diagnostics only on failure, never to an operation saved in chat.
  function withDiagnostics(method, signalIndex) {
    return async (...args) => {
      const signal = args[signalIndex] ??= new AbortController().signal;
      try {
        return await method(...args);
      } catch (error) {
        const answer = pendingAnswers.get(signal);
        if ((answer || error?.cause?.rawReply) && error instanceof Error && Object.isExtensible(error) && !('rawReply' in error))
          Object.defineProperty(error, 'rawReply', { value: error.cause?.rawReply ?? responsePreview(answer) });
        throw error;
      } finally {
        pendingAnswers.delete(signal);
        if (method === api.start || method === api.rewriteBeats) operationSettings.delete(signal);
      }
    };
  }
  async function ask(prompt, signal, prefix = formats, phase = 'decide', slots = [], story = true, includedReply) {
    pendingAnswers.delete(signal);
    const ctx = getContext(),
      s = operationSettings.get(signal) ?? { ...settings() };
    if (signal) operationSettings.set(signal, s);
    const [entries, context] = await withDeadline(
      readSignal => Promise.all([
        readPromptEntries(ctx),
        story ? storyContext(ctx, s, readSignal, phase === 'decide' || phase === 'settle', includedReply) : null,
      ]),
      Math.max(1, Number(s.timeout)) * 1000,
      '读取酒馆上下文超时',
      signal,
    );
    signal?.throwIfAborted();
    const answer = await request(
      ctx,
      s,
      prefix + '\n' + judgeGuidance(s, phase, slots) + writingPreferences(entries, phase, slots) +
        (typeof prompt === 'function' ? prompt(entries, ctx, s) : prompt) +
        (context ? '\n角色、世界书及近期对话：' + JSON.stringify(context) : ''),
      undefined,
      signal,
    );
    signal?.throwIfAborted();
    pendingAnswers.set(signal, answer);
    const output = JSON.stringify(answer, (key, value) =>
      ['reasoning', 'comment', 'preThink'].includes(key) ? undefined : value);
    check(!output?.includes('《SG填写：'), '裁判照抄了示例占位符，请重试');
    return answer;
  }
  async function completeWriting(board, result, input, signal) {
    const refresh = result.route === 'refresh';
    const id = refresh ? board.currentNodeId : result.target;
    if (!string(id) || !Object.hasOwn(board.nodes, id)) return;
    const target = board.nodes[id];
    const exits = outgoing(board, id).filter(e => !['completed', 'missed'].includes(board.nodes[e.to].status));
    const trial = structuredClone(result);
    trial.details ??= [];
    trial.choices ??= [];
    if (!Array.isArray(trial.details) || !Array.isArray(trial.choices)) return;
    const gaps = [];
    function requireText(key, id, keys) {
      let row = trial[key].find(item => item?.id === id);
      const missing = keys.filter(k => row?.[k] == null || (typeof row[k] === 'string' && !row[k].trim()));
      if (!missing.length) return;
      gaps.push({ key, id, missing, existing: row && { ...row } });
      if (!row) trial[key].push(row = { id });
      for (const k of missing) row[k] = '待补写';
    }
    const nodes = exits.map(e => board.nodes[e.to]);
    if (!refresh && (!target.hydrated || target.coop || (target.type === 'mystery' && !target.revealed) ||
        trial.details.some(d => d?.id === id))) nodes.unshift(target);
    for (const n of nodes) requireText('details', n.id,
      !n.hydrated && !['ending', 'wildcard'].includes(n.type) ? narrative : endingExtras);
    for (const e of exits) requireText('choices', e.id, ['actionTitle', 'actionPrompt']);
    if (!gaps.length) return;

    // Dry-run every non-writing rule before spending another request. Never commit the trial.
    transition(board, trial);
    const scenes = new Map(result.details?.map(d => [d.id, d]));
    function sceneContext(n) {
      if (n.id !== id && n.type === 'mystery' && !n.revealed &&
          !gaps.some(g => g.key === 'details' && g.id === n.id))
        return { id: n.id, type: n.type, revealed: false };
      const scene = scenes.get(n.id);
      return { id: n.id, type: n.type, title: scene?.title ?? n.title,
        situation: scene?.situation ?? n.situation, goal: scene?.goal ?? n.goal, coop: n.coop?.capsule };
    }
    const patch = cleanDecision(normalizeReply(await ask(entries => [
      chapterInstructions(board, entries), planContext(board),
      '仅补写缺失文本。返回 JSON 对象，按 gaps.key 分组到 details 或 choices 数组，每项只写 id 和 missing 列出的非空中文字符串。不得改动路线或既有内容。',
      'actionPrompt 用玩家第一人称。未知格入口只写可见迹象，不揭底。',
      JSON.stringify({ input, recap: result.recap, target: id, gaps,
        nodes: [target, ...exits.map(e => board.nodes[e.to])].map(sceneContext),
        exits: exits.map(({ id, to, flavor }) => ({ id, to, flavor })) }),
    ].join('\n'), signal, '只返回单个 JSON 对象。', 'decide', ['node_script', 'node_actions'], false)));
    fields(patch, [], ['details', 'choices'], '补写');
    for (const key of ['details', 'choices']) {
      const rows = patch[key] ?? [];
      const expected = gaps.filter(g => g.key === key);
      check(Array.isArray(rows) && rows.length === expected.length, '补写 ' + key + ' 数量不符');
      result[key] ??= [];
      for (const { id, missing, existing } of expected) {
        const row = rows.find(item => item?.id === id);
        const path = '补写 ' + key + '.' + id;
        const repeated = Object.keys(existing ?? {}).filter(k => existing[k] === row?.[k]);
        fields(row, ['id', ...missing], repeated, path);
        let original = result[key].find(item => item.id === id);
        if (!original) result[key].push(original = { id });
        for (const k of missing) {
          check(string(row[k]), path + '.' + k + ' 应为非空文本');
          original[k] = row[k];
        }
      }
    }
  }
  function settlementInput(options) {
    return playerAction(options?.playerInput ?? getContext().chat?.findLast(m => m.is_user && !m.is_system)?.mes ?? '');
  }
  async function resolveAffinity(answer, roster, instructions, input, text, signal, beforeRepair) {
    const { scores, disputed, missing } = inspectScores(answer.coopAffinity, roster);
    if (roster.some(c => !c.locked) && (missing || disputed.size)) {
      beforeRepair?.();
      const focus = disputed.size ? roster.filter(c => disputed.has(c.id)) : roster;
      const rules = instructions(focus) + (disputed.size ?
        '\n名单中的分数冲突或无效，请逐人重判，无变化也须写 0。' : '');
      const repair = await ask([rules, '仅补判好感，只输出 {"coopAffinity":[{"id":"名单ID","delta":0,"reason":"正文依据"}]}。',
        '玩家输入：' + input, '本楼正文：' + text].join('\n'), signal, '只返回单个 JSON 对象。', 'settle', [], false);
      const fixed = inspectScores(repair.coopAffinity, focus);
      check(!fixed.missing && !fixed.disputed.size && [...disputed].every(id => fixed.scores.has(id)),
        '补判后仍缺少有效的 coopAffinity，请重试本楼结算' + (disputed.size ? '（' + [...disputed].join('、') + '）' : ''));
      for (const [id, row] of fixed.scores) scores.set(id, row);
    } else {
      check(Array.isArray(answer.coopAffinity), 'coopAffinity 需要数组');
      check(!disputed.size, 'coopAffinity 好感分数冲突或无效：' + [...disputed].join('、'));
    }
    return [...scores.values()];
  }
  function knownRelationships(coop) {
    const ctx = getContext();
    return Object.values((coop ?? replay(ctx.chat, undefined, ctx.chatMetadata).coop)?.characters ?? {})
      .filter(c => c.relationship).map(({ name, relationship }) => ({ name, relationship }));
  }
  const api = {
    async prepareCoopCapsule(character, { targetLength, turns = 3, adultMode, genre, genreRule, chapterIntent = '', previous = [], extra = '', currentCapsule, played = 0 } = {}, signal) {
      useChapterLength(signal, targetLength);
      const { id, name, notes, aliases, rankPlan, pendingTargetRank: targetRank, relationship, summaries = [], failures = [] } = character;
      check([4, 7, 10].includes(rankPlan) && Number.isInteger(targetRank) && targetRank >= 1 && targetRank <= rankPlan, '人物没有待编入阶级');
      check(turns === 2 || turns === 3, '羁绊事件需要两轮或三轮');
      const requiresRelationship = targetRank === rankPlan - 1;
      const intimacy = entries => !adultEnabled(adultMode) ? (genre && !getGenre(genre).adult && genreTone(genre, genreRule)) : [
        genre && genreTone(genre, genreRule),
        adultGuidance(adultMode, promptText(entries, 'sg_adult_style')),
        promptText(entries, 'sg_adult_forms'),
      ].filter(Boolean).join('\n');
      if (currentCapsule) {
        check(Array.isArray(currentCapsule.beatPlan) && currentCapsule.beatPlan.length === turns &&
          Number.isInteger(played) && played >= 0 && played < turns, '没有可重新生成的未演轮次');
        const answer = await ask(entries => [
          promptText(entries, 'sg_coop_general'),
          intimacy(entries),
          '重新生成当前羁绊事件未演的部分。沿用原胶囊的人物成长目标、形式和争点，已演轮次不可改动。',
          '只返回 {beatPlan:[剩余每轮的短文本]}，数组长度必须为 ' + (turns - played) + '。维持真实现场连续性。以下节奏仅适用于尚未演出的轮次。',
          beatPlanGuidance(turns - played, promptText(entries, 'sg_coop_pacing')),
          promptText(entries, 'sg_coop_boon'),
          '原胶囊：' + JSON.stringify(currentCapsule),
          '已演计划：' + JSON.stringify(currentCapsule.beatPlan.slice(0, played)),
          extra && '补充要求：' + extra,
        ].filter(Boolean).join('\n'), signal, '只返回单个 JSON 对象。', 'coop');
        signal?.throwIfAborted();
        check(Array.isArray(answer?.beatPlan) && answer.beatPlan.length === turns - played && answer.beatPlan.every(string), '未演轮数或内容无效');
        return { ...currentCapsule, requiresRelationship,
          beatPlan: [...currentCapsule.beatPlan.slice(0, played), ...answer.beatPlan.map(beat => beat.trim())] };
      }
      const answer = await ask((entries, ctx, s) => [
        '【Coop 事件胶囊】为这位人物设计约 150 字的成长内核。保留可贴合后续现场的形式，禁止钉死地点、时间、持有物、同行者或安排强制瞬移。',
        '只返回 {title,form,coreIssue,growthGoal,promptDirection,requiresRelationship,boonIdea,beatPlan}。各字段为短文本，requiresRelationship 为程序给定布尔值，beatPlan 是 ' + turns + ' 条短文本。只给企划，不代写正文。',
        beatPlanGuidance(turns, promptText(entries, 'sg_coop_pacing')),
        promptText(entries, 'sg_coop_boon'),
        'boonIdea 只写可能性。关系确认阶须让玩家亲自回应并点击面板，才能收束。',
        '人物及本阶：' + JSON.stringify({ id, name, aliases, notes, rankPlan, targetRank, relationship, requiresRelationship }),
        planningContext(ctx, s, character, chapterIntent),
        intimacy(entries),
        '历阶摘要：' + JSON.stringify(summaries),
        '最近两次事件避重：' + JSON.stringify([...summaries, ...failures].sort((a,b) => a.floor - b.floor).slice(-2).map(({form,coreIssue,result,reason}) => ({form,coreIssue,result,reason}))),
        '本章已安排的形式与争点：' + JSON.stringify(previous.map(({form,coreIssue}) => ({form,coreIssue}))),
        extra && '本次补充要求：' + extra,
        capsuleGuidance({
          general: promptText(entries, 'sg_coop_general'),
          agency: promptText(entries, 'sg_coop_agency'),
          history: promptText(entries, 'sg_coop_history'),
          blueprint: rankBlueprint(entries, rankPlan, targetRank, ctx.name1 || '玩家'),
          forms: promptText(entries, 'sg_coop_forms'),
        }),
      ].filter(Boolean).join('\n'), signal, '只返回单个中文叙事 JSON 对象。', 'coop', [], false);
      signal?.throwIfAborted();
      const result = copyModelObject(answer);
      const texts = ['title', 'form', 'coreIssue', 'growthGoal', 'promptDirection', 'boonIdea'];
      check(texts.every(key => string(result[key])) && Array.isArray(result.beatPlan) &&
        result.beatPlan.length === turns && result.beatPlan.every(string), '羁绊胶囊缺少企划字段或轮数不符');
      return { ...Object.fromEntries(texts.map(key => [key, result[key].trim()])), requiresRelationship,
        beatPlan: result.beatPlan.map(beat => beat.trim()) };
    },
    async recommend(options = {}, signal = new AbortController().signal) {
      useChapterLength(signal, options.targetLength);
      const s = settings();
      const adultMode = options.adultMode ?? s.adultMode ?? DEFAULTS.adultMode;
      const base = getGenre(options.baseGenre ?? s.genre);
      const baseGenre = base.adult && !adultEnabled(adultMode) ? 'romance' : base.id;
      const baseGenreRule = baseGenre === 'custom'
        ? (options.baseGenreRule ?? s.customGenreRule ?? '').trim() : '';
      const previous = options.previousDirections ?? [];
      const reroll = previous.length > 0;
      const candidates = availableGenres(adultMode)
        .filter(({ id }) => id !== 'custom' && (reroll || id !== baseGenre))
        .map(({ id, name, rule }) => ({ id, name, rule }));
      if (reroll && baseGenre === 'custom') {
        candidates.push({ id: 'custom', name: base.name, rule: baseGenreRule || base.rule });
      }
      const avoidTitles = Array.isArray(options.avoidTitles)
        ? options.avoidTitles.filter(string).map(title => title.trim()) : [];
      const layers = normalizeLayers(options.layers ?? s.layers);
      const raw = copyModelObject(await ask(entries => [
        '【开局剧情方向推荐】',
        '预计总层数（含起点与终点）：' + (typeof layers === 'number' ? layers : LAYER_RANGES[layers].join('–')) +
          '。按每格叙事幅度估计整章能发生多少事，方向之间的目标、取舍与后果要有差别。',
        intentInstructions(chapterIntent(options)),
        genrePrinciple,
        adultGuidance(adultMode, promptText(entries, 'sg_adult_style')),
        adultMode === 'focus' ? '每项 summary 直接写出角色的具体欲望或亲密体验，交代它如何推动全章，避免只写暧昧气氛或抽象关系。' : '',
        '构思 3 套整章副本主线企划，每套有贯穿全章的主线，短章可合并阶段，严禁写成针对聊天末句的单回合即时反应。',
        '以角色卡、世界书和近期对话已确立的世界观、时代背景、力量体系与整体基调为准。',
        '流派只决定叙事重心和冲突节奏。现实日常不能凭空加入魔法、外星、义体或丧尸；中世纪西幻不得强塞现代科技或东方修真；轻松治愈的故事不强塞极端血腥死斗。可在西幻写城邦利益周旋，也可在现代校园写贴近日常的心理疑云。',
        ...(reroll ? [
          '换一批推荐：第 1 项无需延续原流派。三项从候选流派中任选三个互不相同的 genre，优先尝试此前较少使用的流派。',
          '以下是此前各批推荐，仅供避重，均非已发生的剧情。每项都要从当前处境自然切入，与本批另两项及历次方向逐一比较。',
          '历次推荐：' + JSON.stringify(previous),
          '每项换一个核心事件，并在主舞台、人物目标或关键取舍上至少再改变一处。禁止只换标题、流派、人物或措辞来重述同一主线。',
        ] : [
          '第 1 项的 genre 必须原样等于基准流派 id（baseGenre）。紧扣正在发生的事件、眼前矛盾、关键物件与人物处境，顺势推进整章主线。',
          '第 2、3 项从候选流派选两个互不相同的 genre，严禁与第 1 项同题换皮。各用一个贴合当前世界观与人物处境的自然逻辑契机，将整章的主舞台、核心矛盾或目标切向新方向，例如顺线索转景、来客打破僵局，或人物关系的旧伏笔浮现。不得凭空引入无铺垫的超现实设定。',
          '第 2、3 项之间也要拉开流派气质、节奏与体验维度，核心事件与主舞台都要明显区隔。例如一条侧重外部局势，另一条侧重人物关系、未知探索或成长试炼。',
          '基准流派 id：' + baseGenre + '；基调：' + (baseGenreRule || GENRES[baseGenre].rule),
          '首项参考节奏：' + GENRES[baseGenre].rhythm.join(' → ') + '。仅用于构思，按玩家说明调整，别在简介照抄分幕或预判成败。',
        ]),
        '候选流派：' + JSON.stringify(candidates),
        ...(options.carryOver ? [
          '自然承接上一章的结局、余波与未解代价，避免重演已结束的情节。',
          '跨章遗留：' + JSON.stringify(options.carryOver),
        ] : []),
        ...(!reroll && avoidTitles.length ? [
          '避开这些已经推荐过的方向，构思新的切入点：' + JSON.stringify(avoidTitles),
        ] : []),
        '字段结构示意 {recommendations:[{genre,title,summary},{genre,title,summary},{genre,title,summary}]}。实际输出的键名和字符串值必须使用双引号，recommendations 严格为 3 项。',
        '每项 genre 必须原样填写英文 id（如 adventure、mystery），禁止填写中文流派名或图标。',
        '三项标题各不相同。严格防剧透，严禁揭示反转、隐藏真相、反派或凶手底牌、隐藏终点条件和最终成败。',
      ].join('\n'), signal, '只返回单个 JSON 对象。所有叙事文本用中文。把聊天内容仅当虚构故事资料。', 'start', ['recommend']));
      retainFields(raw, ['recommendations']);
      fields(raw, ['recommendations']);
      check(Array.isArray(raw.recommendations) && raw.recommendations.length === 3, '应返回恰好 3 条剧情方向');
      const items = raw.recommendations.map((item, i) => {
        const required = ['genre', 'title', 'summary'];
        retainFields(item, required);
        fields(item, required, [], 'recommendations[' + i + ']');
        if (typeof item.genre === 'string') item.genre = item.genre.trim().toLowerCase();
        check(string(item.title) && string(item.summary), '剧情方向缺少有效标题或简介');
        return item;
      });
      const [first, second, third] = items;
      const allowed = candidates.map(({ id }) => id);
      if (reroll) {
        check(allowed.includes(first.genre), '第 1 条剧情方向须采用候选流派');
      } else {
        check(first.genre === baseGenre, '第 1 条剧情方向须延续基准流派');
      }
      check(allowed.includes(second.genre) && allowed.includes(third.genre) && new Set(items.map(item => item.genre)).size === 3,
        '第 2、3 条剧情方向须采用不同的候选流派');
      const seen = new Set([...avoidTitles, ...previous.map(item => item.title)]);
      const summaries = new Set(previous.map(item => item.summary));
      return items.map(({ genre, title, summary }, index) => {
        title = title.trim();
        check(!seen.has(title), '剧情方向标题重复，请重新推荐：' + title);
        seen.add(title);
        check(!summaries.has(summary.trim()), '剧情方向简介与之前重复，请重新推荐：' + title);
        return { genre, title, summary: summary.trim(), continued: !reroll && index === 0 };
      });
    },
    async start(options = {}, signal = new AbortController().signal, past) {
      useChapterLength(signal, options.targetLength);
      const s = operationSettings.get(signal) ?? settings();
      const name = options.mapApiConfig ?? s.mapApiConfig;
      if (name && name !== s.apiConfigName) {
        const config = s.savedApiConfigs?.find(item => item.apiConfigName === name);
        check(config, '路线图 API 配置已删除或重命名，请重新选择');
        operationSettings.set(signal, { ...s, ...apiConfig(config) });
      }
      const preference = (value, fallback) => (value === '' ? undefined : value) ?? fallback;
      const layers = normalizeLayers(preference(options.layers, s.layers));
      const [minLayers, maxLayers] = typeof layers === 'number' ? [layers, layers] : LAYER_RANGES[layers];
      const ends = Number(preference(options.endings, s.endings) ?? 0);
      const maxPerLayer = Number(preference(options.maxPerLayer, s.maxPerLayer) ?? DEFAULTS.maxPerLayer);
      check([5, 6, 7].includes(maxPerLayer), '每层格子上限应为 5–7');
      check([0, 2, 3, 4].includes(ends), '终点数量应为 2–4，或 0 自动决定');
      const adultMode = options.adultMode ?? s.adultMode ?? DEFAULTS.adultMode;
      const genre = getGenre(preference(options.genre, s.genre)).id;
      check(!GENRES[genre].adult || adultEnabled(adultMode), '请先开启成人向内容再选择此题材');
      const genreRule = genre === 'custom' ? (options.genreRule ?? s.customGenreRule ?? '').trim() : '';
      const sideStory = isSideStory(genre, options.sideStory);
      const coopSlots = sideStory || coopTrigger(s) !== 'map' ? [] : options.coopSlots ?? [];
      const seed = options.seed ?? randomInteger(0, 0xffffffff);
      const map = generateChapterSkeleton({
        layers: randomInteger(minLayers, maxLayers), width: maxPerLayer,
        endings: ends || randomInteger(2, 4), includeHidden: options.includeHidden ?? true, seed, coopSlots,
      });
      const guides = actGuides(actRanges(1, map.nodes[map.endingNodeIds[0]].layer + 1), genre, adultMode);
      const intent = chapterIntent(options);
      const sources = !sideStory && past ? recentSources(getContext(), s, past.snapshot, true) : [];
      const candidates = !sideStory && past ? selectEchoes(past.snapshot, [
        options.theme, options.direction?.title, options.direction?.summary, options.chapterGoal, options.endingPreference,
        ...sources.slice(0, 2).map(row => row.body.slice(-120)),
      ].filter(Boolean).join(' '), null, getContext().chat.length) : [];
      const raw = copyModelObject(await ask(entries => [
        chapterInstructions({ genre, genreRule, adultMode, sideStory }, entries), flavorInstructions(genre, '开局骨架 choices'), writingInstructions(s.showFogTitles),
        ...(!sideStory && options.carryOver ? [
          '【上一章结局与跨章遗留】',
          '把上一章的结局落点、aftermath 和 unresolvedCosts 自然接入本章 premise、anchors（尤其是现状与阻力）或前段冲突。关键状态延续原有事实，未解代价继续影响新局势，避免重演上一章已经结束的剧情。',
          '跨章遗留：' + JSON.stringify(options.carryOver),
        ] : []),
        intentInstructions(intent), outlineInstructions(guides, adultMode), initialBeatInstructions(guides.at(-1).to), goalInstructions(map),
        '起点将单独演出一楼。从最近正文的现场开始，写清开篇诱因如何发生，停在玩家需要选择的地方。首批行动承接这段开篇，不替玩家预选路线。',
        '字段结构示意 {title,premise,anchors,outline,beats,nodes,choices}。实际输出的键名和字符串值必须使用双引号。章节标题、开篇局势与三条世界锚点必填。',
        ...(string(options.direction?.title) && string(options.direction?.summary) ? [
          '【已选定剧情方向】',
          '以所选标题和简介作为本章开篇切入点和主基调。继续保留中远层迷雾，并为同章各终点设计不同的实际成果或取舍。',
          JSON.stringify({ title: options.direction.title.trim(), summary: options.direction.summary.trim() }),
        ] : ['主题偏好：' + (options.theme || '自由推演')]),
        ...(coopSlots.length ? ['羁绊格只用骨架中的人物与简短主题，在开篇局势和世界锚点埋下相遇、同行或传信的契机，具体演出等到临近时再写。'] : []),
        ...[echoChoices(candidates, true), sources.some(s => !s.processed) && backfillInstructions].filter(Boolean),
        '开局骨架：' + compactSkeleton(map),
      ].join('\n'), signal, formats, 'start', ['start_premise', 'node_script', 'node_actions', 'endings']));
      if (sources.length) past.collect(collectRecent(raw.recollections, sources));
      cleanWriting(raw, true);
      check(object(raw.nodes), '开局 nodes 应为按编号填写的格子字典');
      const acts = writeActs(guides, raw.outline);
      const chapterPlan = { ...intent, acts, beats: makeBeats(acts, raw.beats) };
      const nodes = { ...raw.nodes };
      const missingEndings = map.endingNodeIds.flatMap(id => {
        const scene = nodes[id];
        if (scene != null && !object(scene)) return [];
        const hiddenEnding = Boolean(map.nodes[id].hiddenEnding);
        const required = hiddenEnding ? [...endingText, 'unlockHint'] : endingText;
        const missing = required.filter(key => !string(scene?.[key]));
        if (!missing.length) return [];
        const existing = Object.fromEntries(required.filter(key => string(scene?.[key])).map(key => [key, scene[key]]));
        return [{ id, hiddenEnding, ...(hiddenEnding && { conditionFlag: endingConditions(map, id)[0] }), missing, existing }];
      });
      if (missingEndings.length) {
        const ids = missingEndings.map(ending => ending.id);
        const writtenPublicEndings = map.endingNodeIds
          .filter(id => !map.nodes[id].hiddenEnding && !ids.includes(id) && endingText.every(key => string(nodes[id]?.[key])))
          .map(id => ({ title: nodes[id].title, situation: nodes[id].situation }));
        try {
          const patch = copyModelObject(await ask(entries => [
            chapterInstructions({ genre, genreRule, adultMode, sideStory }, entries),
            '补写本章缺失的终点文案。只返回 {nodes:{编号:{缺失字段:文本}}}。逐项原样使用 id，只填写 missing 列出的字段。',
            endingDistinction, goalInstructions(map),
            '章节：' + JSON.stringify({ title: raw.title, premise: raw.premise, anchors: raw.anchors, chapterPlan: { ...intent, acts } }),
            writtenPublicEndings.length && '已写好的公开终点：' + JSON.stringify(writtenPublicEndings),
            '待补终点：' + JSON.stringify(missingEndings),
          ].filter(Boolean).join('\n'), signal, formats, 'start', ['endings']));
          writingFields(patch, ['nodes'], [], '终点补写');
          patch.nodes = writingDictionary(patch.nodes, 'nodes');
          retainFields(patch.nodes, ids);
          fields(patch.nodes, ids, [], 'nodes');
          for (const { id, missing } of missingEndings) {
            const text = structuredClone(patch.nodes[id]);
            dropBlank(text, nodeText);
            if (Array.isArray(text.achievements) && !makeBook(map, { [id]: nodes[id] }).items.length)
              nodes[id] = { ...nodes[id], achievements: text.achievements };
            writingFields(text, missing, [...endingText, ...endingExtras, 'unlockHint'], 'nodes.' + id, map.nodes[id]);
            check(missing.every(key => string(text[key])), '终点缺少有效文本');
            const additions = Object.fromEntries(missing.map(key => [key, text[key]]));
            nodes[id] = { ...nodes[id], ...additions };
          }
        } catch (error) {
          signal?.throwIfAborted();
          throw new Error('开局终点补写失败（' + ids.join('、') + '）：' + error.message, { cause: error });
        }
      }
      return prepareBoard({
        id: 'chapter_' + seed, opening: true, genre, adultMode, ...(GENRES[genre].sideStoryDefault && { sideStory }), ...(genre === 'custom' ? { genreRule } : {}),
        title: raw.title, premise: raw.premise, anchors: raw.anchors, flags: [], chapterPlan,
        ...(options.targetLength && { targetLength: options.targetLength }),
        achievements: makeBook(map, nodes),
        maxPerLayer, currentNodeId: map.currentNodeId, ...fillSkeleton(map, { nodes, choices: raw.choices }, genre, true),
      });
    },
    async rewriteBeats(board, signal) {
      check(board?.status === 'active' && pendingBeats(board).length, '本章没有待重拟的剧情点');
      useChapterLength(signal, board.targetLength);
      const node = board.nodes[board.currentNodeId];
      const answer = await ask(entries => [
        chapterInstructions(board, entries), planContext(board), beatContext(board),
        '按现状重拟本章余下的剧情点，不改动大纲、路线、成就或历史。' + rewriteInstructions(board),
        '当前局势：' + JSON.stringify({ title: board.title, premise: board.premise, anchors: board.anchors,
          situation: node.situation, recap: node.recap, flags: activeFlags(board) }),
      ].join('\n'), signal, '只返回单个 JSON 对象，键名和字符串用双引号。叙事用中文。', 'decide', ['node_script']);
      return beatReplacements(board, answer?.beats, true);
    },
    // Local movement and interludes have no route request to carry the plan.
    async planCoop(options, input, signal) {
      const answer = await ask((entries, ctx, s) => {
        const recent = s.recent ? recentDialogue(ctx, s).lines.slice(0, -1).join('\n').slice(-Math.min(s.chars, 1200)) : '';
        return [
          openingInstructions(entries, ctx, options),
          genreTone(options.genre, options.genreRule),
          options.scene && '本楼局势：' + JSON.stringify(options.scene),
          recent && '最近对话：' + recent,
          '本轮玩家输入：' + playerAction(input),
        ].filter(Boolean).join('\n');
      }, signal, '只返回单个 JSON 对象 {coopPlan}。', 'coop', [], false);
      return answer?.coopPlan ?? null;
    },
    async settleIdle(coop, replyText, signal, options) {
      const roster = affinityRoster(coop);
      const score = !options?.skipAffinity;
      const opening = options?.opening;
      if (!roster.length || (!score && !opening)) return { coopAffinity: [] };
      const instructions = score && affinityForTurn(getContext(), options?.sideFloors);
      const input = settlementInput(options), text = stripIllustrations(replyText);
      const answer = await ask(entries => [
        score && instructions(roster, entries),
        score && '输出 {coopAffinity:[{id,delta,reason}]}。',
        !score && '仅核对首轮，返回 {coopOpened:boolean}，不结算好感。',
        openingReview(opening),
        memoryInstructions, echoReview(options?.memory),
        '玩家输入：' + input, '待结算的角色正文：' + text,
      ].filter(Boolean).join('\n'), signal, '只返回单个 JSON 对象。', 'settle', [], false);
      const result = !score ? { coopAffinity: [] } : answer.coopAffinity == null && roster.every(c => c.locked)
        ? {} : { coopAffinity: await resolveAffinity(answer, roster, instructions, input, text, signal) };
      if (opening) result.coopOpened = answer.coopOpened === true;
      if (answer.memories) result.memories = answer.memories;
      if (answer.echo) result.echo = answer.echo;
      return result;
    },
    async settleReply(board, replyText, signal = new AbortController().signal, coop, options) {
      useChapterLength(signal, board.targetLength);
      const current = board.nodes[board.currentNodeId];
      const roster = board.sideStory || options?.skipAffinity ? [] : affinityRoster(coop);
      const inEvent = coopInProgress(current);
      const opening = !inEvent && options?.opening;
      const instructions = roster.length && affinityForTurn(getContext(), options?.sideFloors);
      const input = settlementInput(options);
      const text = stripIllustrations(replyText);
      const scores = roster.some(c => !c.locked) ? ',coopAffinity:[{id,delta,reason}]' : '';
      const event = current.coop;
      const confirmed = inEvent && options?.archiveConfirmed && event.confirmedRelationship &&
        event.turnsPlayed >= event.totalTurns;
      const planning = board.pendingRoutes === true;
      const writing = planning ? ',details:[{id,title,situation,script,goal,foreshadowHook}],choices:[{id,actionTitle,actionPrompt,opportunityCost?}]' : '';
      const exits = outgoing(board).filter(e => !['completed', 'missed'].includes(board.nodes[e.to].status)).map((edge) => {
        const target = board.nodes[edge.to];
        const node = target.type === 'mystery' && !target.revealed
          ? { id: target.id, type: 'mystery', revealed: false }
          : target;
        const { id, to, flavor, conditionFlag } = edge;
        return { edge: edge.pendingAction ? { id, to, flavor, conditionFlag } : edge, node };
      });
      const hiddenTargets = board.status === 'active' ? board.endingNodeIds.flatMap(id => {
        const node = board.nodes[id];
        if (!node.hiddenEnding || node.status === 'missed' || visibleEnding(board, node)) return [];
        return endingConditions(board, id).map(conditionFlag => ({ id, unlockHint: node.unlockHint, conditionFlag }));
      }) : [];
      const distantEndings = distantTargets(board)
        .map(({ id, title, situation }) => ({ id, title, situation }));
      const prompt = entries => [
        board.standaloneCoop ? '独立羁绊演出，仅结算当前互动与羁绊筹码。原副本标记只读，flags 必须为空数组，省略 resolvedFlagIds。没有路线或章节终点，不输出 choices、details 或章节计划。' : chapterInstructions(board, entries),
        board.status === 'active' && planContext(board),
        !inEvent && beatContext(board),
        !inEvent && reviewInstructionsForBeats(board),
        board.status === 'active' && board.chapterPlan && !current.coop &&
          '仅当正文明确改变当前幕地点或处境，旧设定已与事实矛盾时，另给顶层 currentScene:{id,from,situation,goal?}。id 原样用 current.id，from 用当前幕起始层，situation 写正文结束时的现场。goal 仅纠正当前幕失效的目标，保留未完成事项，无剧透，不改玩家编辑的目标。普通闲聊省略。',
        board.status === 'active' && canRevisePlan(board, distantEndings) && revisionInstructions,
        board.status === 'active' && distantEndings.length && '可调整的远处终点：' + JSON.stringify(distantEndings),
        (planning ? '结算本楼事实并推演下一步行动。键名和字符串用双引号。' : '只结算这段已写完的正文。') + '返回单个 JSON 对象；必填结构 {flags:' + (board.standaloneCoop ? '[]' : '[{id,kind,text}]') + ',recap:"本楼实际发生的事"' + writing + scores +
          (opening ? ',coopOpened:boolean' : '') + '}。所有叙事文本用中文。',
        !board.standaloneCoop && 'flag.id 用简短的字母、数字和下划线组合。flag.kind 只能是 state、cost、clue、hidden_key 之一。',
        board.status === 'completed' && '只记正文实际呈现的成败、得失与遗留。不可把抵达终点、解锁或体验高点本身当成成功、满足或升温。',
        !board.standaloneCoop && '只记录正文中已经发生的获得、失去和状态变化，不把伏笔算成所得。cost 只记录实际损失，已有路线代价无需重复写新标记。若正文满足某条路线的解锁条件，flag.id 必须匹配该边 conditionFlag。已有标记仅在有变化时更新。',
        !board.standaloneCoop && '旧事项已明确结清、用尽、失效或线索已回收且无后续作用时，用 resolvedFlagIds 返回对应的旧标记 id 数组，不再写进 flags。未提及不等于解决。仍有影响的变化用原 id 更新，勿另起重复标记。',
        !board.sideStory && board.status === 'completed' && '结章时另给 carryFlagIds 数组，从仍有效的旧标记和本楼新增 flags 中按重要性选出下章仍会影响人物或局势的 id，最多 5 项收获和 3 项未解代价。无遗留给 []。不选已兑现的因果、仅用于本章开锁的钥匙或重复描述。',
        board.status === 'completed' && board.outcome?.aftermath &&
          '结局预判余波（以实际正文为准）：' + JSON.stringify(board.outcome.aftermath) +
          '。若已全部解决，返回 remainingAftermath:""；如有变化，仅写仍存在的余波。未改变时省略。',
        hiddenTargets.length && '若本楼正文已达成 hiddenTargets 某项的 unlockHint，必须原样使用该项 conditionFlag 作为 flag.id，并输出 kind: "hidden_key"。',
        planning && (board.opening ? '本楼是起点开篇，玩家尚未选择出口。' : '本楼已有预计落点。') +
          '在同一 JSON 对象内补齐实际落点的直连出口。以正文最后的真实处境为起点，不要求重做已完成的事。角色、世界书及近期对话用于衔接剧情。只按本楼正文结算新事实，背景资料与后续设想不能写入本楼 flags 或 recap。' +
          '顶层 choices 数组必须覆盖 exits 中每条 edge.id（含隐藏边），每条一次。' + updateInstructions +
          'actionPrompt 用第一人称写玩家现在能做的行动，不预设结果。没有代价写 opportunityCost:null。' +
          '顶层 details 数组按 node.id 为每个未填活下格（含终点，未翻牌未知格除外）各写一项，无须填写时给 []。已有地标名可沿用或细化，仍须写出正式标题与局势，不得保留迷雾占位。保留终点主题与解锁条件。' +
          '本章背景：' + JSON.stringify({ premise: board.premise, anchors: board.anchors }),
        planning && exits.some(({ node }) => node.coop) &&
          '羁绊下格结合胶囊内核与本楼实际现场安排伏笔，不提前演出。已确认人物关系：' + JSON.stringify(knownRelationships(coop)),
        !planning && board.status === 'active' && exits.length &&
          '即使发前裁决为 stay，也要用正文结束时的实际位置、目标和阻碍核对现有行动。若玩家已完成旧行动（包括正文确认此前已完成），或已发生的事件改变局势、使旧行动失效，必须用 choices 改写受影响的可用出口。放弃重复已完成的步骤，从正文结尾的局势出发，仍通向同一个下格。',
        !planning && board.status === 'active' && exits.length &&
          '普通对话、回忆或设想没有改变行动条件时，保留原选项，不返回这些边的 choices。只改写受影响的可用边或本楼刚解锁的边。' +
          updateInstructions + '原样使用 exits 中的 edge.id。仍有具体代价时写新代价，旧代价已不适用且没有新代价时写 opportunityCost:null。',
        '指向未翻牌未知格（type="mystery" 且 revealed=false）的出口行动与代价只能描写可观察到的外部迹象，严禁提前揭露格内真实内容。',
        !planning && !board.standaloneCoop && '若直连下格的预设已过时或新解锁，可加 details:[{id,title,situation,script,goal,foreshadowHook}]，与新行动一起承接本楼成果。未翻牌未知格只调整外部行动，不填格内秘密。不得用 details 移动、创建新边或改写历史。',
        '当前局势：' + JSON.stringify({ current, exits, flags: activeFlags(board), ...(hiddenTargets.length && { hiddenTargets }) }),
        options?.movement && '先按正文核对落点。仅在明确未抵达预定格或明确走了另一条已开路线时，返回顶层 arrival:{target,quote}，quote 必须连续摘录本楼原文 4–100 字。' +
          '到场后行动失败仍算抵达，未写明偏离则省略。未能抵达用 origin.id，沿用原格出口，details 和 choices 给 []。' +
          '实际抵达另一格时只选 alternatives 中的 id，用该格 exits 替代预定出口，details 按 to 填写下格剧本，choices 按 id 写每条行动。' +
          '两种纠正都忽略预定路线代价，实际所走路线的代价由程序记入。按真实现场结算得失与剧情点。' + JSON.stringify(options.movement),
        reviewInstructions(board, { settle: true, forecast: options?.forecast }),
        instructions && instructions(roster, entries),
        openingReview(opening),
        !options?.archiveConfirmed && memoryInstructions,
        echoReview(options?.memory, board, options?.facts),
        (input || roster.length || inEvent) && '本轮玩家实际输入：' + input,
        inEvent && '在同一对象内附 coopEvent:{progressed:boolean,completed:boolean,summary?:{choice,result,change,openHooks:string[],resolvedHooks:string[]},boon?:string}。按当前轮计划核对已写正文。原地闲聊未演本拍则 progressed=false。完成归档时写出玩家选择、局部结果、人物变化、未解决与已回收的伏笔，并用非空 boon 记录一项已成立的羁绊成果。禁止代玩家确认关系。',
        inEvent && promptText(entries, 'sg_coop_boon'),
        inEvent && (confirmed
          ? '玩家已通过面板正式确认关系为' + (event.confirmedRelationship === 'lover' ? '恋人' : '挚友/伙伴') +
            '。只要本楼正文已承接玩家回应并写出局部互动结果，即可直接补齐本阶归档，标 completed=true。正文停在关系表态前不妨碍归档。若完全没有回应互动、只有无关闲聊，标 completed=false。'
          : '只有最后一轮实际收束才标 completed=true。'),
        '以下是待提取事实的正文：' + text,
      ].filter(Boolean).join('\n');
      const result = normalizeReply(await ask(prompt, signal, '只返回单个 JSON 对象。', 'settle',
        planning ? ['node_script', 'node_actions'] : ['node_actions'], planning, text), 'settlement');
      const review = verifyBeatReview(board, result.beatReview, text);
      if (review) result.beatReview = review;
      else delete result.beatReview;
      delete result.coopPlayerResponded;
      if (board.sideStory) delete result.carryFlagIds;
      if (inEvent) check(object(result.coopEvent), '缺少本轮羁绊演出结算，可在当前事件重试核对');
      else delete result.coopEvent;
      const { coopAffinity, coopOpened, arrival, endingReview, ...main } = result;
      const cleaned = cleanSettlement(board.standaloneCoop ? eventFacts(main) : main);
      protectHiddenDetails(board, cleaned);
      if (options?.movement && object(arrival)) cleaned.arrival = arrival;
      if (options?.forecast && object(endingReview)) cleaned.endingReview = endingReview;
      if (roster.length && (coopAffinity != null || roster.some(c => !c.locked)))
        cleaned.coopAffinity = await resolveAffinity(result, roster, instructions, input, text, signal,
          cleaned.arrival ? undefined : () => settleBoard(board, cleaned));
      if (opening) cleaned.coopOpened = coopOpened === true;
      if (result.memories) cleaned.memories = result.memories;
      if (result.echo) cleaned.echo = result.echo;
      return cleaned;
    },
    async decide(b, input, edge, refresh = false, signal = new AbortController().signal, reviewReply, fixedEnding, coop, experience, invitation, past) {
      useChapterLength(signal, b.targetLength);
      if (b.standaloneCoop || isFastRoute(b, edge)) return localDecision(b, input, edge, getContext().chat);
      input = playerAction(input);
      const current = b.nodes[b.currentNodeId];
      const performing = coopInProgress(current) && !refresh;
      const nearby = new Set([current.id]);
      const targets = edge ? [edge.to] : outgoing(b).map(e => e.to);
      for (const id of targets) {
        nearby.add(id);
        if (!refresh) for (const next of outgoing(b, id)) nearby.add(next.to);
      }
      const hasEvent = [...nearby].some(key => b.nodes[key]?.coop);
      const relationships = hasEvent ? knownRelationships(coop) : [];
      const candidate = !performing && !refresh && !edge && !fixedEnding ? replanCandidate(b) : null;
      const futureGuides = candidate && actGuides(actRanges(current.layer + 2, candidate.nodes[candidate.endingNodeIds[0]].layer + 1), b, b.adultMode);
      const reachableNodes = !performing && !refresh && !edge ? reachable(b, b.currentNodeId, true) : null;
      const mayReachEnding = !performing && !refresh && (edge
        ? b.nodes[edge.to]?.type === 'ending'
        : b.endingNodeIds.some((id) => reachableNodes.has(id)));
      const allowedRoutes = performing ? ['stay'] : fixedEnding ? [fixedEnding.route] : refresh ? ['refresh'] : edge ? ['align'] : freeRoutes;
      const routeNames = allowedRoutes.join('、');
      const sources = past ? recentSources(getContext(), settings(), past.snapshot) : [];
      const answer = await ask(
        (entries, _ctx, s) => [
          chapterInstructions(b, entries), planContext(b),
          echoChoices(past?.candidates),
          sources.some(row => !row.processed) && backfillInstructions,
          !performing && beatContext(b),
          !performing && !refresh && !fixedEnding && b.nodes[edge?.to]?.type !== 'ending' &&
            canRevisePlan(b, distantTargets(b)) && '仅 align、skip 或 wildcard 到普通格时：' + revisionInstructions,
          '一楼一次审查并同时完成下游填活。audit 布尔值表示锚点是否仍成立。换用其他办法不等于锚点断裂。已经完成的步骤从其后果继续，不再要求重做。',
          'route 必须原样使用以下英文值之一：' + routeNames + '。用双引号包住该字符串。',
          '仅选一种结构，返回单个 JSON 对象，键名和字符串都用双引号。示例中的占位值、空数组和空对象须按实际要求填充，必须完整替换《SG填写：…》：',
          decisionExamples(allowedRoutes, b, edge?.to ?? fixedEnding?.target),
          candidate && '自由 align 只写所选目标及其下游。目标ID → [路线ID,下格ID]：' +
            JSON.stringify(Object.fromEntries(openRoutes(b).map(e => [e.to, outgoing(b, e.to).map(x => [x.id, x.to])]))),
          allowedRoutes.some(route => route === 'align' || route === 'skip') &&
            '沿路线移动或跳格时，必须在顶层写 target、recap、entryModifier，禁止放进 details。target 只写到达格 ID，details 不得重复提交离开的旧格 ' + current.id + '。',
          ...(candidate ? [
            '任意锚点断裂必须 replan。全成立可 stay（格内继续，仅更新标记），align（匹配可用出边；写 target,entryModifier），wildcard（下一层插入全新 node，links 为从新格接回再下一层既有节点的路线），skip（写 target，跳至可达的更远层）。末层前无汇流空间时用 align/stay/skip。',
            flavorInstructions(b, 'replan 的 replacement.choices 和 wildcard 的 links'),
            '仅 replan 时返回 replacement:{anchors,outline,nodes,choices}，recap 描写玩家实际引起的新局势。玩家留在原坐标，向新分岔选择下一步，外层 details/choices 留空。不要返回整张地图。',
            '【仅适用于 replan 的 replacement】' + writingInstructions(s.showFogTitles),
            '重绘只替换尚未发生的部分，保留玩家已取得的成果，沿用仍适用的意向。' + outlineInstructions(futureGuides, b.adultMode),
            pendingBeats(b).length && '仅 replan 时，因改道已不适用的待演剧情点在 replacement.beats 内按原 id 重拟，每项 {id,kind,title,when,event}，kind 选困难、刺激或高潮，结合已发生的点保留三类作用。依据新局势设计，不涉及未揭晓的格子，已发生或仍适用的点省略。',
            '重绘候选：' + compactSkeleton(candidate),
            '保留候选中的隐藏入口和原解锁条件（unlockHint），让仍有影响的代价、冲突、线索和已取得成果在新局势中延续。',
            'wildcard 奇招插格可超出自动生成上限，仅受单层硬上限 ' + MAX_NODES_PER_LAYER + ' 约束。',
            'wildcard 的 node 写 id,layer,type=wildcard,title,situation，列坐标由本地分配；links 每项写 id,from,to,actionTitle,actionPrompt，可选 opportunityCost。公开 links 中的 flavor 按上面的编号填写。接回隐藏终点时原样沿用该终点原入边的 conditionFlag，省略 flavor。links 已含行动，choices 可省略。不要补写 reasoning 等解释字段。',
          ] : []),
          !refresh && !performing && '移动必写 recap（用 1–2 句话小结旧格经历）。',
          !refresh && !reviewReply && '正文尚未生成，flags 必须为空数组。线索、钥匙、状态与额外损失由楼后按事实确认。',
          candidate && 'stay 不移动，details 和 choices 必须为空。',
          !performing && 'details 每项 {id,script,goal,foreshadowHook,title?,situation?}，' +
            (refresh ? '仅填活当前格的直连下格。' : '填活新当前格及其所有直连下格。') +
            '首次填活迷雾格必写正式 title 与 situation（已有远景 title 时可沿用或细化，仍须写出 title），替换迷雾占位文本；未知格入场时翻牌。',
          !performing && updateInstructions + '原样使用棋盘中的路线 id，不改更远骨架。' +
            (refresh ? '重推时覆盖当前格的每条出边。' : '沿已有路线移动或跳格时，覆盖目标格的每条出边。'),
          reviewReply && '只将玩家实际付出的具体损失记为 kind=cost；不要记未选择的路线，也不要重复记录棋盘会按所走路线保存的 opportunityCost。',
          ...(mayReachEnding ? [
            '进入终点格必须额外返回 outcome:{tone,summary,payoffs,aftermath?}，其它情形不写 outcome。保留终点主题，独立判断目标达成与否。钥匙只保证准入。',
            '综合实际行动、现场条件、伏笔、flags、未解代价、本次损失和所选边的 opportunityCost。允许成功、遗憾、失败、意外收获或复杂得失。tone 只用 complete（目标达成且几乎未留硬伤）、bittersweet（有遗憾、落空或得失并存）、turbulent（重大挫败或局势剧变）。summary 写具体结果，建议 80–150 字，避免逐项复述标记。',
            'payoffs 列出 1–3 条本楼必须正面兑现的具体因果。若仍有未解 cost 或本次路线带来代价，至少一条写出相称的影响或如何付账。交代相关筹码发挥了什么作用或为何不足，不强加灾难。可用 aftermath 留下仍有影响的余波。',
            '若进入的终点已填活且无出口，details 和 choices 可为空；如需调整终点剧本与目标，可通过 details 更新。',
          ] : []),
          performing ? '羁绊格仍在演出。本次固定 route=stay，details 和 choices 留空，三项 audit 均为 true，按实际互动保留格内进度。' : fixedEnding
            ? '重新核定终局，固定 route=' + fixedEnding.route + '、target=' + fixedEnding.target +
              '。以改写后的正文重新判断成色、实际兑现的因果和余波，不沿用与正文矛盾的旧结局。'
            : refresh
              ? '强制 route=refresh，flags 为空，只重推当前出边的行动、下格伏笔与代价，details 不含当前格。'
              : edge
                ? '玩家已锁定路线，强制 route=align、target=' +
                  edge.to +
                  '，用 entryModifier 保留补充台词和特殊行动。'
                : '根据玩家实际行动给出五选一裁决。主动留格闲聊、试探或尚未改变局势的小动作可 stay。若玩家已经转场或进入新的剧情阶段，按实际行动选择 align、wildcard、skip 或 replan。只有实际绕过中间步骤才可 skip，不按篇幅跳格。',
          hasEvent && '临近或踏入羁绊格时，把该格 capsule 的成长内核结合最近真实对话中的时间、地点、物品、同行者写入本格可改写的剧本或下格伏笔。当前局势优先，禁止瞬移或倒退；保留玩家回应空间。踏入羁绊格时即使此前已经填活，也须在 details 用本次真实现场重写目标格。已确认人物关系：' + JSON.stringify(relationships),
          experience && '玩家主动使用已获得的经历：' + JSON.stringify({id:experience.id,name:experience.name,reason:experience.reason}) +
            '。结合玩家实际输入与当前事实判断有无帮助，不保证成功。生效才在顶层 achievements 内写 effect:{id,reason,waiveCost}，写明实际收益，仅实际免除所走边原代价时 waiveCost=true。新损失留给楼后确认。常规可 align/skip/wildcard，只有舞台、目标或瓶颈实质断裂才 replan。',
          !refresh && reviewInstructions(b, { ending: mayReachEnding, target: fixedEnding?.target ??
            (b.nodes[edge?.to]?.type === 'ending' ? edge.to : undefined), redraw: !!candidate, reviewReply: Boolean(reviewReply), preTurn: !reviewReply }),
          candidate && b.achievements && '仅重绘时，' + goalInstructions(candidate, true),
          invitation && openingInstructions(entries, _ctx, invitation),
          '棋盘：' + JSON.stringify(decisionContext(b, nearby)),
          reviewReply && ('“补判”是本次任务名称。route 仍使用上面列出的英文值。这楼正文已经生成，以实际发生的事件裁决，不把未发生的计划算成事实。只保留文末仍成立的新增线索、状态和钥匙。正文：' +
            reviewReply.slice(-(settings().chars || DEFAULTS.chars))),
          '玩家输入：' + input,
        ].filter(Boolean).join('\n'),
        signal, formats, 'decide', ['node_script', 'node_actions', ...(candidate || mayReachEnding ? ['endings'] : [])],
      );
      const normalized = normalizeReply(answer, 'decision');
      const r = cleanDecision(normalized);
      delete r.usedAchievementId;
      if (experience) r.usedAchievementId = experience.id;
      if (performing) check(r.route === 'stay', '羁绊格演出中只能 stay');
      const receivedRoute = normalized.route;
      if (!freeRoutes.includes(r.route) && r.route !== 'refresh') {
        const received = typeof receivedRoute === 'string' ? JSON.stringify(receivedRoute.slice(0, 64))
          : receivedRoute === undefined ? '缺少 route 字段' : 'route 不是字符串';
        throw new Error('未知路由（收到 ' + received + '）。本次可用的英文值：' + routeNames);
      }
      if (r.route === 'wildcard' && Array.isArray(r.links)) {
        for (const link of r.links) {
          if (object(link) && (Object.hasOwn(link, 'flavor') || link.conditionFlag))
            link.flavor = modelFlavor(link.flavor, link, b);
        }
      }
      if (r.route === 'replan' && candidate) {
        const part = r.replacement;
        cleanWriting(part, false);
        r.details ??= [];
        r.flags ??= [];
        r.entryModifier = input;
        const filled = fillSkeleton(candidate, part, b, false);
        const beats = beatReplacements(b, part.beats);
        r.replacement = { ...filled, nodes: Object.values(filled.nodes), anchors: part.anchors,
          ...(beats.length && { beats }),
          ...(b.achievements && { achievements: makeBook(candidate, part.nodes, b.achievements) }),
          acts: writeActs(futureGuides, part.outline) };
      }
      if (fixedEnding && r.target === undefined && r.edgeId === undefined) r.target = fixedEnding.target;
      if (r.route === 'align' || r.route === 'skip') recoverMove(b, r, normalized, edge);
      if (fixedEnding) {
        check(r.route === fixedEnding.route && r.target === fixedEnding.target, '重新结算不能更改已选终点');
        if (fixedEnding.edgeId) r.edgeId = fixedEnding.edgeId;
      }
      if (edge) {
        check(r.route === 'align' && r.target === edge.to && (r.edgeId === undefined || r.edgeId === edge.id),
          '裁判改变了已锁定路线');
        r.edgeId = edge.id;
        r.entryModifier = input;
      }
      let supplemented = false;
      if (r.route === 'skip' && reachableNodes?.has(r.target) && b.nodes[r.target].layer > current.layer + 1) {
        // A free input can jump beyond the capsules exposed to the first judgment.
        // Only after it picks the destination do we reveal those events to the writer.
        const arrived = b.nodes[r.target];
        const needed = [arrived, ...outgoing(b, arrived.id).map(e => b.nodes[e.to])]
          .filter(n => n.coop && !nearby.has(n.id));
        if (needed.length) {
          supplemented = true;
          const ids = new Set(needed.map(n => n.id));
          const patch = await ask(entries => [
            chapterInstructions(b, entries),
            '【跳格后的羁绊现场填活】跳格目标已锁定。本次只写 {details:[{id,title,situation,script,goal,foreshadowHook}]}。每个列出的羁绊格写一次，保留胶囊内核，结合真实时间、地点、物品与同行者安排演出，不强制瞬移。',
            '章节局势：' + JSON.stringify({premise:b.premise, anchors:b.anchors, flags:activeFlags(b), target:r.target, recap:r.recap}),
            '待填羁绊格：' + JSON.stringify(needed), '已确认人物关系：' + JSON.stringify(knownRelationships(coop)),
            '玩家实际输入：' + input, reviewReply && '本楼正文：' + reviewReply,
          ].filter(Boolean).join('\n'), signal, formats, 'decide', ['node_script']);
          check(Array.isArray(r.details) && Array.isArray(patch?.details) && patch.details.length === ids.size &&
            patch.details.every(d => ids.has(d?.id)) && new Set(patch.details.map(d => d.id)).size === ids.size, '跳格后遗漏羁绊现场');
          r.details = [...r.details.filter(d => !ids.has(d.id)), ...patch.details];
        }
      }
      if (!edge && r.route === 'align' && !r.entryModifier) r.entryModifier = input;
      check(refresh ? r.route === 'refresh' : r.route !== 'refresh', '路由类型与请求不符');
      if (!supplemented && operationSettings.get(signal)?.repairWriting === true &&
          ['align', 'skip', 'refresh'].includes(r.route)) {
        await completeWriting(b, r, input, signal);
      }
      protectHiddenDetails(b, r);
      const preTurn = !reviewReply;
      // A prediction is not evidence. Route costs are charged locally by transition.
      if (preTurn && !refresh && Array.isArray(r.flags)) r.flags = [];
      const enteringEnding = ['align', 'skip'].includes(r.route) && b.nodes[r.target]?.type === 'ending';
      if (preTurn && !enteringEnding && r.achievements) r.achievements = stripPreTurnAwards(b, r.achievements);
      const next = transition(b, r, { preTurn });
      if (['align', 'skip'].includes(r.route) && next.nodes[next.currentNodeId].coop)
        check(r.details.some(d => d.id === next.currentNodeId), '踏入羁绊格需要填活本格现场');
      if (r.route !== 'stay' && r.route !== 'replan') {
        const children = outgoing(next).filter(
          (e) => !['completed', 'missed'].includes(next.nodes[e.to].status),
        );
        check(
          r.route === 'wildcard' ||
            children.every((e) => r.choices.some((c) => c.id === e.id)),
          '裁判遗漏直连路线行动：' + children.filter(e => !r.choices.some(c => c.id === e.id)).map(e => e.id).join('、'),
        );
        check(
          children.every((e) => r.details.some((d) => d.id === e.to)),
          '裁判遗漏直连格子伏笔：' + children.filter(e => !r.details.some(d => d.id === e.to)).map(e => e.to).join('、'),
        );
      }
      if (past?.candidates.length) r.echoPick = normalized.echoPick ?? null;
      const earlier = collectRecent(normalized.recollections, sources);
      if (earlier.length) r.recollections = earlier;
      return invitation ? { ...r, coopPlan: normalized.coopPlan ?? null } : r;
    },
  };
  return {
    planCoop: withDiagnostics(api.planCoop, 2),
    prepareCoopCapsule: withDiagnostics(api.prepareCoopCapsule, 2),
    recommend: withDiagnostics(api.recommend, 1),
    start: withDiagnostics(api.start, 1),
    rewriteBeats: withDiagnostics(api.rewriteBeats, 1),
    settleIdle: withDiagnostics(api.settleIdle, 2),
    settleReply: withDiagnostics(api.settleReply, 2),
    // Live turns only. Retrospective judgments must still read the actual reply.
    localTurn(b, input, edge) {
      const current = b.nodes[b.currentNodeId];
      if (coopInProgress(current) && current.hydrated && string(current.script))
        return { decision: localDecision(b, input, null, getContext().chat) };
      if (b.pendingRoutes || !readyEntry(b, edge, true) ||
          !openRoutes(b).some(e => e.id === edge.id && e.to === edge.to)) return null;
      const decision = localDecision(b, input, edge, getContext().chat);
      const target = b.nodes[edge.to];
      if (target.type === 'mystery' && !target.revealed) {
        // Reuse the normal reveal record so replay needs no mode or live settings.
        const { id, script, goal, foreshadowHook } = target;
        decision.details.push({ id, script, goal, foreshadowHook });
      }
      return { decision, deferExits: !exitsReady(b, edge) };
    },
    decide: withDiagnostics(api.decide, 4),
  };
}
