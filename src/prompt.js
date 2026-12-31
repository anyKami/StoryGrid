import { beatForProse } from './story-beats.js';
import { actPhase } from './chapter-plan.js';
import { adultEnabled, genreGuidance, getNodeMeta, getOutcomeMeta, inertModelText, proseWithNames, resolveTemplate, string } from './types.js';
import { coopBeatGuidance } from './coop-prompts.js';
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
      (rows.length ? '详见前情，未在此展开' : '暂无');
  }
  return [select(false, 520, 6), select(true, 270, 3)];
}

export function buildPrompt(b, settings = {}, preferences = {}, route, opening = b.opening) {
  const n = b.nodes[b.currentNodeId],
    type = getNodeMeta(n.type, b);
  const staying = !opening && (route === 'stay' || route === 'replan');
  const act = b.chapterPlan?.acts.find(a => a.from <= n.layer + 1 && a.to >= n.layer + 1);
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
  const outcome = b.status === 'completed' ? b.outcome : null;
  const pendingScore = Boolean(outcome?.score?.pending);
  const tone = outcome && !pendingScore ? getOutcomeMeta(outcome.tone) : null;
  const [states, costs] = historyForProse(b, n, outcome);
  // Keep player-authored genre rules, notes and templates available to the host's macro engine.
  return [
    '【故事题材与风格红线】',
    genreGuidance(b, b.genreRule),
    b.sideStory && '独立番外。角色反差和临时约定仅限本章，不改变正篇身份与长期关系。',
    adultEnabled(b.adultMode) && proseWithNames(adultGuidance(b.adultMode, preferences.adultStyle)),
    proseGuidance(settings),
    b.opening && !opening && '开篇已演出，承接上一楼正文继续互动，勿重演起点剧本。',
    opening && '【本章开篇演出】' + inertModelText(b.premise),
    opening && '从上一楼最后的现场自然过渡，演出起点剧本中的诱因、人物反应和局势变化。开篇设想尚未发生，以聊天事实和玩家本轮实际行动为准。“开始本章剧情”是演出指令，不是角色台词。停在首次分岔前，保留玩家选择。',
    '【本楼节奏与篇幅要求】',
    pacing(b.targetLength ? { length: b.targetLength } : settings, staying || coopInProgress(n)) + (settings.notes ?? ''),
    !coopInProgress(n) && !staying && '在玩家已决定的行动范围内写足结果，合并无关紧要的赶路与反复确认。需要玩家做新决定就停下，不强制跳时。',
    act && !staying && !coopInProgress(n) && '本幕节奏：' + actPhase(b.chapterPlan.acts, act) + '。只指导情绪起伏，顺接现场，不按幕名另起活动。发现、惊喜或理解也可以是高点。',
    act && !coopInProgress(n) && '本阶段方向（仅供承接，以已发生的事实为准，不重复已达成的目标）：' + inertModelText(act.goal),
    proseWithNames(preferences.focus ?? promptText([], 'sg_prose_focus')),
    proseWithNames(preferences.continuity ?? promptText([], 'sg_prose_continuity')),
    b.status === 'completed'
      ? '收束本章，兑现结局。'
      : !coopInProgress(n) && (staying
        ? '本楼留在当前局势，按玩家意图继续交谈或处理眼前变化，不为凑字数另开事件，严禁替主角决定或提前跨入下一格。'
        : '精准停在下一层分岔门槛前，严禁替主角决定或提前跨入下一格。'),
    '严禁在正文输出幕后术语、格子编号、系统标签或路线菜单。',
    !coopInProgress(n) && !staying && beatForProse(b),
    '【当前格剧本与类型导演指令】',
    type[1] + ' · ' + inertModelText(n.title),
    resolveTemplate(settings, n.type, b),
    inertModelText(n.situation),
    string(n.recap) && '本格最新进展（以本段为准承接）：' + inertModelText(n.recap),
    !n.sceneCorrected && inertModelText(n.script),
    string(n.recap) && '已完成的事从后果续写，旧剧本和目标中已经过时的步骤无需重做。',
    !n.sceneCorrected && (coopInProgress(n) ? '本格整体目标（分轮推进）：' : '收束条件：') + inertModelText(n.goal),
    b.standaloneCoop && '这是独立羁绊事件。承接当前对话，不能推进原副本路线或替玩家决定。',
    ...coopGuidance(n, preferences),
    b.achievements?.activeEffect && '本轮过往经历带来的实际帮助（融入正文，不提系统）：' + inertModelText(b.achievements.activeEffect.reason) +
      (b.achievements.activeEffect.waived ? '。以下原代价已免除，不得再次发生：' + inertModelText(b.achievements.activeEffect.waived) : ''),
    !staying && n.entryModifier && '特殊入场：' + inertModelText(n.entryModifier),
    '前情摘录仅供承接，省略不代表失效，不逐项复述。',
    '已获得的状态与线索：' + states,
    '已背负的未解代价：' + costs,
    ...(outcome && (tone || pendingScore) ? [
      '【本章终局定调与必兑现因果】',
      pendingScore
        ? '结局成色：待核对（核心目标尚未确认，请按已发生的事实与必兑现因果中性收束，严禁提前宣布完满或彻底失败） —— ' + inertModelText(outcome.summary)
        : '结局成色：' + tone.join(' ') + (outcome.score ? '（程序已核定，总分 ' + outcome.score.total + '/100，核心状态 ' + outcome.score.core + '）' : '') + ' —— ' + inertModelText(outcome.summary),
      outcome.score?.reason && '核心目标的实际情况：' + inertModelText(outcome.score.reason),
      outcome.score?.core === 'failed' && '核心目标已明确不可逆地失败：必须写出失败后果，可保留已取得的局部收获，严禁改写为达成或强行圆满。',
      '按本次裁决写实际结果。若局势摘要、旧目标或终点预告与上述最终定调/核心现状冲突，必须严格以最终定调和核心现状为准，严禁擅自扭转成败。以下前情因果必须在本楼终局冲突、对话或结果中正面兑现，严禁一笔带过或无视：',
      ...outcome.payoffs.map((item, i) => (i + 1) + '、' + inertModelText(item)),
      outcome.aftermath && '留给下一章的余波与钩子：' + inertModelText(outcome.aftermath),
    ] : []),
    !coopInProgress(n) && '【下游直连路线伏笔预告（仅埋线、严禁提前进入）】',
    ...hooks,
    b.pendingRoutes && '承接本格伏笔，给下一步保留选择，不提前决定去向：' + inertModelText(n.foreshadowHook),
    !b.pendingRoutes && !coopInProgress(n) && !hooks.length && '本楼收束，无需铺新路线。',
    ...(b.status === 'active' && !b.standaloneCoop ? [
      '【本章可能的结局】',
      ends.filter(n => n.origin !== 'echo').map((n) => inertModelText(n.title)).join(' / ') || '本章结局仍未揭晓。',
    ] : []),
  ]
    .filter(Boolean)
    .join('\n');
}
