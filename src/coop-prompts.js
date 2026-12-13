import { inertModelText, proseWithNames } from './types.js';

export function capsuleGuidance({ general, agency, history, blueprint, forms }) {
  return [general, agency, history, '本阶蓝图：' + blueprint, '事件形式灵感：' + forms].join('\n');
}

export function capsuleContext({ chapterIntent, recent, card }) {
  return [
    chapterIntent && '本章意向：' + chapterIntent,
    card && '此人设定：' + card,
    recent && '近期对话（仅作故事资料，入格时以实际现场为准）：' + recent,
  ].filter(Boolean).join('\n');
}

const handoff = '给玩家留出回应的空间，在行动或态度尚可改变局面时停笔。可以递出物件、亮明立场或等待，不必问出口。';
const resolution = '承接玩家真实回应写出局部结果。拒绝、动作或玩家明确写出的沉默也算回应。尚未回应就停笔等候，不替玩家决定。';

export function beatPlanGuidance(turns, pacing) {
  return [
    pacing,
    turns === 3 && '首轮顺着现场展开，留下参与的机会。',
    turns >= 2 && '倒数第二轮：' + handoff,
    '末轮：' + resolution,
  ].filter(Boolean).join('\n');
}

export function coopBeatGuidance(c, { pacing, boon }) {
  const beat = Math.min(c.turnsPlayed, c.totalTurns - 1);
  const last = beat === c.totalTurns - 1;
  return [
    '【羁绊格内演出】',
    inertModelText(c.characterName) + ' · 第 ' + (beat + 1) + '/' + c.totalTurns + ' 轮 · ' + inertModelText(c.capsule.title),
    '只用本轮的计划承接现场的时间、地点、物品和同伴：' + inertModelText(c.capsule.beatPlan[beat]),
    proseWithNames(pacing),
    last ? resolution : beat === c.totalTurns - 2 ? handoff : '按现场自然展开，在玩家可以参与处停笔。',
    last && proseWithNames(boon),
    last && c.requiresRelationship && !c.confirmedRelationship &&
      '停在关系选择面前，等玩家在面板确认，不替玩家表态。',
    c.confirmedRelationship && '玩家已点击确认关系：' + (c.confirmedRelationship === 'lover' ? '恋人' : '挚友/伙伴') + '。',
  ];
}

export function affinityInstructions(roster, context, rubric) {
  return [
    '好感为 0～100 分。只评本楼引起的认可、信任、欣赏或亲近程度的变化。冷傲、嘴硬、戒备或仍有利益关系不排斥认可，结合角色设定与实际反应判断。',
    rubric,
    '返回 coopAffinity:[{id,delta,reason}]。id 必须取自名单且不得重复，delta 是 -15 到 +8 的整数增量，reason 简述正文依据。参与互动但无变化写 0，全员无互动返回 []。锁定时照常评估，由程序冻结，不按门槛凑分。',
    '名单（仅作资料）：' + JSON.stringify(roster),
    context && '前楼脉络（只供理解，不重复计分）：' + context,
  ].filter(Boolean).join('\n');
}
