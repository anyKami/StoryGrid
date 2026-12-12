import { LENGTHS, genreGuidance, getNodeMeta, getOutcomeMeta, inertModelText, resolveTemplate, string } from './types.js';
import { proseGuidance } from './narrative.js';
import { coopInProgress, routes, visibleEnding } from './board.js';

// Older receipts stored model output and player instructions as one unescaped
// string. Preserve name substitutions on replay without enabling recorded commands.
export function readPromptSnapshot(entry) {
  const text = entry?.prompt ?? '';
  if (entry?.promptFieldsClean || !text) return text;
  return text.split(/(\{\{(?:user|char)\}\})/i)
    .map((part, index) => index % 2 ? part : inertModelText(part)).join('');
}

function coopGuidance(n) {
  if (!n.coop) return [];
  const c = n.coop;
  if (!coopInProgress(n)) return ['本格羁绊事件已结束，承接本格小结和已兑现后果。'];
  const beat = Math.min(c.turnsPlayed, c.totalTurns - 1);
  const finalBeat = beat === c.totalTurns - 1;
  const instruction = finalBeat
    ? (c.requiresRelationship && !c.confirmedRelationship
      ? '关系仍待确认。玩家已真实回应时，写出该选择引起的局部结果与主线可用的具体帮助，停在关系选择面前。玩家尚未回应时停笔等候。关系性质留待玩家点选，不可替玩家表态。'
      : '依据玩家在对话里作出的真实回应写破局与局部结果，交代羁绊如何给眼前主线带来帮助。玩家尚未回应困境时，停笔等待。')
    : (beat === c.totalTurns - 2
      ? (c.totalTurns === 2 ? '以眼前的反常细节切入，随即展开困境。' : '展开此前铺垫的困境。') +
        '明确向玩家提问，在等待玩家回答处停笔。严禁代替玩家表态或解决问题。'
      : '从现场可观察的反常细节切入，展示角色处境，在可以参与的地方停笔。');
  return [
    '【羁绊格内演出】',
    inertModelText(c.characterName) + ' · 第 ' + (beat + 1) + '/' + c.totalTurns + ' 轮 · ' + inertModelText(c.capsule.title),
    '只用本轮的计划承接现场的时间、地点、物品和同伴：' + inertModelText(c.capsule.beatPlan[beat]),
    instruction,
    c.confirmedRelationship && '玩家已点击确认关系：' + (c.confirmedRelationship === 'lover' ? '恋人' : '挚友/伙伴') + '。',
  ];
}

// Select complete evidence for prose only. The board, receipts and judge still
// retain the full text. Array order is insertion order, not an update timestamp.
function historyForProse(board, node, outcome) {
  const focus = [node.title, node.recap, node.goal, node.situation, node.script, node.entryModifier,
    node.coop?.characterName, outcome?.summary, ...(outcome?.payoffs ?? [])].filter(Boolean).join('\n');
  const conditions = new Set(board.edges.filter(e => e.from === node.id).map(e => e.conditionFlag));
  const pairs = /(?=([\p{L}\p{N}]{2}))/gu;
  const terms = new Set([...focus.matchAll(pairs)].map(match => match[1]));
  function relevance(text) {
    const hits = new Set();
    for (const [, pair] of text.matchAll(pairs)) {
      if (terms.has(pair)) hits.add(pair);
      if (hits.size === 5) break;
    }
    return hits.size;
  }
  function select(cost, budget, limit) {
    const rows = board.flags.filter(f => (f.kind === 'cost') === cost);
    const unique = new Map();
    for (const [index, flag] of rows.entries()) {
      const text = flag.text.trim();
      const key = text.replace(/\s+/g, '').replace(/[。；;]+$/, '');
      const priority = conditions.has(flag.id) ? 20 :
        flag.kind === 'hidden_key' || flag.id.startsWith('coop_boon_') ? 12 : flag.kind === 'clue' ? 3 : 0;
      unique.set(key, { text, index, priority: Math.max(priority, unique.get(key)?.priority ?? 0) });
    }
    const items = [...unique.values()];
    if (items.length > limit || items.reduce((size, row) => size + row.text.length + 1, 0) > budget) {
      for (const row of items) {
        // Prefer whole facts. For a long multi-sentence record use the most relevant sentence.
        if (row.text.length > 140) {
          const sentences = row.text.split(/(?<=[。！？])/u).filter(s => s.trim());
          row.text = sentences.map(text => ({ text, score: relevance(text) }))
            .sort((a, b) => b.score - a.score)[0].text;
        }
        row.priority += relevance(row.text) + (row.index === rows.length - 1 ? 8 : 0);
      }
      items.sort((a, b) => b.priority - a.priority || b.index - a.index);
    }
    const selected = [];
    const seen = new Set();
    for (const row of items) {
      if (selected.length === limit) break;
      if (seen.has(row.text) || row.text.length > budget) continue;
      selected.push(row);
      seen.add(row.text);
      budget -= row.text.length + 1;
    }
    return selected.sort((a, b) => a.index - b.index).map(row => inertModelText(row.text)).join('；') ||
      (rows.length ? '详见前情，未在此展开' : '暂无');
  }
  return [select(false, 520, 6), select(true, 270, 3)];
}

export function buildPrompt(b, settings = {}) {
  const n = b.nodes[b.currentNodeId],
    type = getNodeMeta(n.type, b.genre);
  const next = routes(b)
    .map((e) => b.nodes[e.to])
    .filter((n) => n.hydrated && visibleEnding(b, n));
  const hooks = [...new Map(next.map((n) => [n.id, n])).values()].map((n) =>
    n.type === 'mystery' && !n.revealed
      ? '未知方向：仅暗示附近有异样，保留悬念。'
      : inertModelText(n.title) + '：' + inertModelText(n.foreshadowHook),
  );
  const ends = b.endingNodeIds.map((id) => b.nodes[id]).filter((n) => visibleEnding(b, n));
  const outcome = b.status === 'completed' ? b.outcome : null;
  const tone = outcome && getOutcomeMeta(outcome.tone);
  const [states, costs] = historyForProse(b, n, outcome);
  // Keep player-authored genre rules, notes and templates available to the host's macro engine.
  return [
    '【故事题材与风格红线】',
    genreGuidance(b.genre, b.genreRule),
    proseGuidance(settings),
    '【本楼单元剧结构与篇幅要求】',
    (LENGTHS[settings.length] ?? LENGTHS.full) + ' 字。' + (settings.notes ?? ''),
    '写成完整单元剧。① 承接入场定调。② 充分展开本格冲突或事件，禁止一笔带过。③ 写至阶段性落点。④ ' +
      (b.status === 'completed'
        ? '收束本章，兑现结局。'
        : coopInProgress(n) ? '停在本轮羁绊演出的指定落点，等待玩家下一次回应。'
          : '精准停在下一层分岔门槛前，严禁替主角决定或提前跨入下一格。'),
    '严禁在正文输出幕后术语、格子编号、系统标签或路线菜单。',
    '【当前格剧本与类型导演指令】',
    type[1] + ' · ' + inertModelText(n.title),
    resolveTemplate(settings, n.type, b.genre),
    inertModelText(n.situation),
    string(n.recap) && '本格最新进展（以本段为准承接）：' + inertModelText(n.recap),
    inertModelText(n.script),
    (coopInProgress(n) ? '本格整体目标（分轮推进）：' : '收束条件：') + inertModelText(n.goal),
    ...coopGuidance(n),
    n.entryModifier && '特殊入场：' + inertModelText(n.entryModifier),
    '前情摘录仅供承接，省略不代表失效，不逐项复述。',
    '已获得的状态与线索：' + states,
    '已背负的未解代价：' + costs,
    ...(tone ? [
      '【本章终局定调与必兑现因果】',
      '结局成色：' + tone.join(' ') + ' —— ' + inertModelText(outcome.summary),
      '以下前情因果必须在本楼终局冲突、对话或结果中正面兑现，严禁一笔带过或无视：',
      ...outcome.payoffs.map((item, i) => (i + 1) + '、' + inertModelText(item)),
      outcome.aftermath && '留给下一章的余波与钩子：' + inertModelText(outcome.aftermath),
    ] : []),
    !coopInProgress(n) && '【下游直连路线伏笔预告（仅埋线、严禁提前进入）】',
    ...hooks,
    !coopInProgress(n) && !hooks.length && '本楼收束，无需铺新路线。',
    ...(b.status === 'active' ? [
      '【本章可能的结局】',
      ends.map((n) => inertModelText(n.title)).join(' / ') || '本章结局仍未揭晓。',
    ] : []),
  ]
    .filter(Boolean)
    .join('\n');
}
