import { beatForProse } from './story-beats.js';
import { actPhase } from './chapter-plan.js';
import { adultEnabled, genreGuidance, getNodeMeta, getOutcomeMeta, inertModelText, proseWithNames, resolveTemplate, string } from './types.js';
import { coopBeatGuidance, firstRoundPrompt } from './coop-prompts.js';
import { adultGuidance, promptText } from './prompt-worldbook.js';
import { pacing, proseGuidance } from './narrative.js';
import { activeFlags, coopInProgress, routes, visibleEnding } from './board.js';

// Older receipts stored model output and player instructions as one unescaped
// string. Preserve name substitutions on replay without enabling recorded commands.
export function readPromptSnapshot(entry) {
  const text = entry?.prompt ?? '';
  if (entry?.promptFieldsClean || !text) return text;
  return proseWithNames(text);
}

function coopGuidance(n, preferences) {
  if (!n.coop) return [];
  if (!coopInProgress(n)) return ['本格羁绊事件已结束，承接本格小结和已兑现后果。'];
  return coopBeatGuidance(n.coop, {
    pacing: preferences.pacing ?? promptText([], 'sg_coop_pacing'),
    boon: preferences.boon ?? promptText([], 'sg_coop_boon'),
    coopSource: preferences.coopSource,
  });
}

// Array order is insertion order, not an update timestamp.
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
  const active = activeFlags(board);
  function select(cost, budget, limit) {
    const rows = active.filter(f => (f.kind === 'cost') === cost);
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
      (rows.length ? '详见前情，未在此展开' : '');
  }
  return [select(false, 520, 6), select(true, 270, 3)];
}

// Order is also narrative priority. Keep the optional echo last so a swipe can
// restore the exact saved prompt and replace only its branch-specific memory.
const lines = rows => rows.filter(Boolean).join('\n');

export function proseSections(b, settings = {}, preferences = {}, route, opening = b?.opening, firstRound) {
  if (!b) return { 羁绊: firstRound && firstRoundPrompt(firstRound, preferences, true) };
  const n = b.nodes[b.currentNodeId];
  const playing = coopInProgress(n);
  const staying = !opening && (route === 'stay' || route === 'replan');
  const ending = b.status === 'completed';
  const act = b.chapterPlan?.acts.find(a => a.from <= n.layer + 1 && a.to >= n.layer + 1);
  const outcome = ending ? b.outcome : null;
  const pendingScore = Boolean(outcome?.score?.pending);
  const tone = outcome && !pendingScore ? getOutcomeMeta(outcome.tone) : null;
  const type = getNodeMeta(n.type, b);
  const template = resolveTemplate(settings, n.type, b);
  const effect = b.achievements?.activeEffect;
  const [states, costs] = historyForProse(b, n, outcome);
  const focus = proseWithNames(preferences.focus ?? promptText([], 'sg_prose_focus'));
  const continuity = proseWithNames(preferences.continuity ?? promptText([], 'sg_prose_continuity'));
  // Player-authored genre rules, notes and templates retain their host macros.
  return {
    现场: lines([
      '【本楼主线】以玩家本轮行动和已发生的事实为准，围绕一件事写出回应和后果。严禁替主角决定，正文不出现幕后术语、编号、轮次或路线菜单。',
      b.opening && !opening && '开篇已演出，承接上一楼正文继续互动，勿重演起点剧本。',
      opening && '【本章开篇演出】' + inertModelText(b.premise),
      opening && '顺接上一楼现场，演出起点诱因和人物反应。“开始本章剧情”是演出指令，不作台词。停在首次分岔前。',
      !opening && !playing && !ending && (staying
        ? '本楼留在当前局势，继续交谈或处理眼前变化，不另开事件或跨格。'
        : '在已决定的行动范围内写足结果，停在下一处分岔前。'),
      '【当前格剧本与类型导演指令】',
      type[1] + ' · ' + inertModelText(n.title),
      template,
      inertModelText(n.situation),
      string(n.recap) && '本格最新进展（以本段为准承接）：' + inertModelText(n.recap),
      !n.sceneCorrected && inertModelText(n.script),
      string(n.recap) && '已完成的事从后果续写，略过过时步骤。',
      !n.sceneCorrected && (playing ? '本格整体目标（分轮推进）：' : '收束条件：') + inertModelText(n.goal),
      !staying && n.entryModifier && '特殊入场：' + inertModelText(n.entryModifier),
    ]),
    羁绊: lines([
      b.standaloneCoop && '这是独立羁绊事件，不能推进原副本路线。',
      ...coopGuidance(n, preferences),
      firstRound && firstRoundPrompt(firstRound, preferences),
    ]),
    终局: outcome && (tone || pendingScore) && lines([
      '【本章终局定调与必兑现因果】',
      pendingScore
        ? '结局成色：待核对（核心目标尚未确认，请按已发生的事实与必兑现因果中性收束，严禁提前宣布完满或彻底失败） —— ' + inertModelText(outcome.summary)
        : '结局成色：' + tone.join(' ') + (outcome.score ? '（程序已核定，总分 ' + outcome.score.total + '/100，核心状态 ' + outcome.score.core + '）' : '') + ' —— ' + inertModelText(outcome.summary),
      outcome.score?.reason && '核心目标的实际情况：' + inertModelText(outcome.score.reason),
      outcome.score?.core === 'failed' && '核心目标已明确不可逆地失败：必须写出失败后果，可保留已取得的局部收获，严禁改写为达成或强行圆满。',
      '以最终定调和核心现状为准，不能被旧目标或预告改写。以下因果须在本楼正面兑现：',
      ...outcome.payoffs.map((item, i) => (i + 1) + '、' + inertModelText(item)),
      outcome.aftermath && '留给下一章的余波与钩子：' + inertModelText(outcome.aftermath),
    ]),
    经历: effect && '本轮过往经历带来的实际帮助（融入正文，不提系统）：' + inertModelText(effect.reason) +
      (effect.waived ? '。以下原代价已免除，不得再次发生：' + inertModelText(effect.waived) : ''),
    前情: (states || costs) && lines([
      '前情摘录仅供承接，省略不代表失效，不逐项复述。',
      states && '已获得的状态与线索：' + states,
      costs && '已背负的未解代价：' + costs,
    ]),
    题材与写法: lines([
      '【故事题材与风格红线】',
      // Default ending templates already contain the chapter's closing rules.
      genreGuidance(b, b.genreRule, ending && template !== type[3]),
      b.sideStory && '独立番外。角色反差和临时约定仅限本章，不改变正篇身份与长期关系。',
      adultEnabled(b.adultMode) && proseWithNames(adultGuidance(b.adultMode, preferences.adultStyle)),
      '【本楼节奏与篇幅要求】',
      pacing(b.targetLength ? { length: b.targetLength } : settings, staying || playing) + (settings.notes ?? ''),
      proseGuidance(settings), focus, continuity !== focus && continuity,
    ]),
    分幕: act && !playing && lines([
      !staying && !firstRound && '本幕节奏：' + actPhase(b.chapterPlan.acts, act) + '。只指导情绪起伏，发现或理解也可以是高点。',
      '本阶段方向（顺接现场，不重做已达成的目标）：' + inertModelText(act.goal),
    ]),
    剧情点: !playing && !staying && beatForProse(b, !!firstRound),
    伏笔: !playing && !ending && hints(b, n, firstRound),
  };
}

function hints(b, n, firstRound) {
  const pending = b.pendingRoutes && '下一步留给玩家选择，可顺带埋线：' + inertModelText(n.foreshadowHook);
  if (firstRound) return pending;
  const next = routes(b)
    .map((e) => b.nodes[e.to])
    .filter((n) => n.hydrated && visibleEnding(b, n));
  const hooks = [...new Map(next.map((n) => [n.id, n])).values()].map((n) =>
    n.origin === 'echo' ? '出现了新的机会，保留玩家的选择，不预告结果。' :
    n.type === 'mystery' && !n.revealed
      ? '未知方向：仅暗示附近有异样，保留悬念。'
      : inertModelText(n.title) + '：' + inertModelText(n.foreshadowHook),
  );
  const ends = b.endingNodeIds.map((id) => b.nodes[id]).filter((n) => n.status !== 'missed' && visibleEnding(b, n));
  return lines([
    hooks.length && '【可选伏笔】与本楼同一件事时才顺带暗示，不提前进入或逐项预告。',
    ...hooks, pending,
    '【本章可能的结局】',
    ends.filter(n => n.origin !== 'echo').map(n => inertModelText(n.title)).join(' / ') || '本章结局仍未揭晓。',
  ]);
}

export function buildPrompt(...args) {
  return lines(Object.values(proseSections(...args)));
}
