import { LENGTHS, genreGuidance, getNodeMeta, getOutcomeMeta, resolveTemplate, string } from './types.js';
import { routes, visibleEnding } from './board.js';

export function buildPrompt(b, settings = {}) {
  const n = b.nodes[b.currentNodeId],
    type = getNodeMeta(n.type, b.genre);
  const next = routes(b)
    .map((e) => b.nodes[e.to])
    .filter((n) => n.hydrated && visibleEnding(b, n));
  const hooks = [...new Map(next.map((n) => [n.id, n])).values()].map((n) =>
    n.type === 'mystery' && !n.revealed
      ? '未知方向：仅暗示附近有异样，保留悬念。'
      : n.title + '：' + n.foreshadowHook,
  );
  const ends = b.endingNodeIds.map((id) => b.nodes[id]).filter((n) => visibleEnding(b, n));
  const outcome = b.status === 'completed' ? b.outcome : null;
  const tone = outcome && getOutcomeMeta(outcome.tone);
  const flagTexts = (isCost) => b.flags.filter((f) => (f.kind === 'cost') === isCost)
    .map((f) => f.text).join('；') || '暂无';
  return [
    '【故事题材与风格红线】',
    genreGuidance(b.genre, b.genreRule),
    '【本楼单元剧结构与篇幅要求】',
    (LENGTHS[settings.length] ?? LENGTHS.full) + ' 字。' + (settings.notes ?? ''),
    '写成完整单元剧。① 承接入场定调。② 充分展开本格冲突或事件，禁止一笔带过。③ 写至阶段性落点。④ ' +
      (b.status === 'completed'
        ? '收束本章，兑现结局。'
        : '精准停在下一层分岔门槛前，严禁替主角决定或提前跨入下一格。'),
    '严禁在正文输出幕后术语、格子编号、系统标签或路线菜单。',
    '【当前格剧本与类型导演指令】',
    type[1] + ' · ' + n.title,
    resolveTemplate(settings, n.type, b.genre),
    n.situation,
    string(n.recap) && '本格最新进展（以本段为准承接）：' + n.recap,
    n.script,
    '收束条件：' + n.goal,
    n.entryModifier && '特殊入场：' + n.entryModifier,
    '已获得的状态与线索：' + flagTexts(false),
    '已背负的未解代价：' + flagTexts(true),
    ...(tone ? [
      '【本章终局定调与必兑现因果】',
      '结局成色：' + tone.join(' ') + ' —— ' + outcome.summary,
      '以下前情因果必须在本楼终局冲突、对话或结果中正面兑现，严禁一笔带过或无视：',
      ...outcome.payoffs.map((item, i) => (i + 1) + '、' + item),
      outcome.aftermath && '留给下一章的余波与钩子：' + outcome.aftermath,
    ] : []),
    '【下游直连路线伏笔预告（仅埋线、严禁提前进入）】',
    ...hooks,
    !hooks.length && '本楼收束，无需铺新路线。',
    ...(b.status === 'active' ? [
      '【本章可能的结局】',
      ends.map((n) => n.title).join(' / ') || '本章结局仍未揭晓。',
    ] : []),
  ]
    .filter(Boolean)
    .join('\n');
}
