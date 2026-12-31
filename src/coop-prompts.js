import { inertModelText, proseWithNames } from './types.js';

export function capsuleGuidance({ general, agency, history, blueprint, forms }) {
  return [general, agency, history, '本阶蓝图：' + blueprint, '事件形式灵感：' + forms,
    '从本阶蓝图选出符合人物经历的一处关系变化，写进 growthGoal。用事件形式素材库中合适的做法改编或混搭成 form。首轮用具体动作或对白体现这种互动，让玩家察觉关系的变化，避免复述分类名或提前兑现结果。'].join('\n');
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

// Only the current rank and opening beat go to the main writer.
export function firstRoundPrompt(slot, preferences, idle = false) {
  const { capsule, characterName, targetRank, totalTurns } = slot;
  return [
    '【本楼羁绊首轮 · ' + inertModelText(characterName) + ' · Rank ' + targetRank + ' · 1/' + totalTurns + '】',
    '照常回应玩家本轮的行动，让下面的互动成为这一场景中的自然变化。借正在做的事、已有的物件或一句对话引出，别在结尾另接一段，别另起场景。不要输出标题、系统术语或轮次。',
    '本次企划：' + inertModelText(capsule.title) + '。' + inertModelText(capsule.promptDirection),
    '互动形式：' + inertModelText(capsule.form) + '。争点：' + inertModelText(capsule.coreIssue) + '。人物变化：' + inertModelText(capsule.growthGoal),
    '只演首轮：' + inertModelText(capsule.beatPlan[0]),
    ...firstRoundSource(preferences.coopSource),
    idle && proseWithNames(preferences.focus),
    idle && proseWithNames(preferences.continuity),
    proseWithNames(preferences.pacing),
    '让该人物主动做出能被玩家察觉的举动，给玩家留出回应机会。玩家这次输入发生在首轮之前，不能替玩家作答或提前写出结果。若现场确实不容这次互动，以眼前剧情为准。',
  ].filter(Boolean).join('\n');
}

function firstRoundSource(source) {
  if (!source) return [];
  return [
    proseWithNames(source.general), proseWithNames(source.agency),
    '本阶蓝图：' + inertModelText(source.blueprint),
    '事件形式素材库：' + proseWithNames(source.forms),
    '按本阶蓝图表现人物关系的细微变化。选取与企划贴合的素材化用在动作或对白中，避免照抄分类和说明。',
  ];
}

export function coopBeatGuidance(c, { pacing, boon, coopSource }) {
  const beat = Math.min(c.turnsPlayed, c.totalTurns - 1);
  const last = beat === c.totalTurns - 1;
  return [
    '【羁绊格内演出】',
    inertModelText(c.characterName) + ' · 第 ' + (beat + 1) + '/' + c.totalTurns + ' 轮 · ' + inertModelText(c.capsule.title),
    '用' + inertModelText(c.capsule.form) + '表现人物的变化（' + inertModelText(c.capsule.growthGoal) + '），围绕' + inertModelText(c.capsule.coreIssue) + '展开，不直说企划。',
    ...(beat === 0 ? firstRoundSource(coopSource) : []),
    beat === 0 && '让人物顺着本楼正在发生的事主动行动或开口，把首轮融入现场，不另起场景。',
    c.inlineOpening && '首轮已在上一条回复中演出，承接玩家的实际回应，不再重复开场。',
    '只用本轮的计划承接现场的时间、地点、物品和同伴：' + inertModelText(c.capsule.beatPlan[beat]),
    proseWithNames(pacing),
    !last && '停在本轮羁绊演出的指定落点，等待玩家下一次回应。',
    last ? resolution : beat === c.totalTurns - 2 && handoff,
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
