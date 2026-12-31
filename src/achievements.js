import { object, string } from './types.js';
import { visibleEnding, coopInProgress, routes } from './board.js';

const short = (v, limit = 120) => string(v) ? v.trim().slice(0, limit) : '';
const factKey = v => short(v).replace(/\s+/g, '').replace(/[。；;！!？?,.，、]+$/u, '');
const points = row => row.max * row.level / 2;
export const sourceId = item => item?.inherited ?? item?.id;
export const itemCount = map => map.nodes[map.endingNodeIds[0]].layer < 7 ? 3 : 4;

export const hasCoreRuling = data => Boolean(short(data?.coreReason) && ['holding', 'compromised', 'failed'].includes(data?.core));

export function hasAchievementPayload(raw) {
  if (!object(raw)) return false;
  if (Array.isArray(raw.updates) && raw.updates.length) return true;
  if (object(raw.bonus) || object(raw.special) || raw.special === null || object(raw.effect)) return true;
  return Boolean(short(raw.core) || short(raw.coreReason) || short(raw.title) || short(raw.summary));
}

export function stripPreTurnAwards(board, raw) {
  if (!board?.achievements || !object(raw)) return raw;
  const next = { ...raw };
  if (Array.isArray(next.updates)) {
    next.updates = next.updates.filter(u => u && u.finalAction !== true && u.retroactive === true);
  }
  if (object(next.bonus) && (next.bonus.finalAction === true || next.bonus.retroactive !== true)) {
    delete next.bonus;
  }
  return next;
}

// Only the two prose fields come from the writer. Never accept its weights, IDs or progress.
export function makeBook(map, scenes, previous) {
  const count = itemCount(map);
  const items = map.endingNodeIds.flatMap(end => {
    const list = scenes[end]?.achievements;
    if (!Array.isArray(list) || list.length !== count) return [];
    const rows = list.map((item, i) => ({
      id: end + '.' + (i + 1), end, name: short(item?.name, 24), goal: short(item?.goal),
      max: i ? 60 / (count - 1) : 40, level: 0,
    }));
    if (rows.some(i => !i.name || !i.goal) || new Set(rows.map(i => i.name)).size !== count ||
        new Set(rows.map(i => i.goal)).size !== count) return [];
    const usedSources = new Set();
    for (const [index, row] of rows.entries()) {
      const source = previous?.items.find(i => i.id === list[index].inherit && i.level);
      const origin = source && sourceId(source);
      if (source && !usedSources.has(origin) && list.findIndex(i => i.inherit === source.id) === index) {
        usedSources.add(origin);
        const { level, reason, floor, layer, node } = source;
        Object.assign(row, { level, reason, floor, layer, node, inherited: origin });
      }
    }
    return rows;
  });
  return { items, bonuses: [], log: [] };
}

export function visibleItems(board) {
  return board?.achievements?.items.filter(({ end }) => {
    const node = board.nodes[end];
    return node && node.status !== 'missed' && visibleEnding(board, node);
  }) ?? [];
}

export function earned(board) {
  const book = board?.achievements;
  if (!book) return [];
  const bySource = new Map();
  for (const item of book.items) {
    if (item.level !== 2) continue;
    const key = sourceId(item);
    const existing = bySource.get(key);
    if (!existing || (existing.inherited && !item.inherited)) bySource.set(key, item);
  }
  return [...bySource.values(), ...book.bonuses];
}

export function findEarned(board, id) {
  if (!id) return null;
  const list = earned(board);
  const exact = list.find(i => i.id === id);
  if (exact) return exact;
  const items = board?.achievements?.items ?? [];
  const raw = items.find(i => i.id === id && i.level === 2) ?? items.find(i => i.id === id);
  const key = raw ? sourceId(raw) : id;
  return list.find(i => sourceId(i) === key) ?? null;
}

export function tier(total, coreComplete, core) {
  if (core === 'failed' || total < 40) return 'turbulent';
  return total >= 80 && coreComplete && core === 'holding' ? 'complete' : 'bittersweet';
}

function rate(board, data, finalPoints, finalCore, { missingReview = false } = {}) {
  const { outcome, achievements: book } = board;
  const rows = book.items.filter(i => i.end === board.currentNodeId);
  if (!rows.length) {
    outcome.unscored = true;
    return;
  }
  const total = Math.min(100, tallyUncapped(rows, book.bonuses));
  const reason = short(data.coreReason);
  const core = reason && ['holding', 'compromised', 'failed'].includes(data.core) ? data.core : null;
  const complete = rows[0].level === 2;
  const pending = !core;
  const score = { total, core, reason, pending, complete, ...(pending && missingReview && { missingReview: true }) };
  // Never leak a model-authored tone while the core ruling is still pending.
  if (pending) {
    delete outcome.tone;
  } else {
    const tone = tier(total, complete, core);
    outcome.tone = tone;
    // Exclude only new points explicitly attributed to the last move, never catch-up credit.
    if (finalPoints && tone !== tier(tallyUncapped(rows, book.bonuses) - finalPoints, complete && !finalCore, core))
      score.comeback = true;
  }
  outcome.score = score;
}

function tallyUncapped(rows, bonuses) {
  return [...rows, ...bonuses].reduce((sum, i) => sum + points(i), 0);
}

function validSpecial(board, offer) {
  return Boolean(offer && findEarned(board, offer.id) &&
    (!offer.edgeId || routes(board).some(e => e.id === offer.edgeId)));
}

function awardBonus(book, board, bonus, stamp, ending, allowFinalAction) {
  const bonusNameKey = factKey(short(bonus?.name, 24));
  const bonusReasonKey = factKey(bonus?.reason);
  if (book.bonuses.length >= 2 || ![5, 10].includes(bonus?.points) || !bonusNameKey || !bonusReasonKey ||
      earned(board).some(i => factKey(i.name) === bonusNameKey || factKey(i.reason) === bonusReasonKey)) return 0;
  if (!ending && bonus.finalAction === true && !allowFinalAction) return 0;
  const max = Math.min(bonus.points, 15 - (book.bonuses[0]?.max ?? 0));
  const item = { ...stamp, id: 'bonus.' + (book.bonuses.length + 1), bonus: true, max, level: 2,
    name: short(bonus.name, 24), reason: short(bonus.reason) };
  book.bonuses.push(item);
  book.log.push({ ...stamp, id: item.id, from: 0, level: 2, reason: item.reason, delta: max });
  return ending && bonus.finalAction === true ? max : 0;
}

function awardUpdates(book, items, updates, stamp, endingId, allowFinalAction) {
  let finalPoints = 0, finalCore = false, updatedEnding = false;
  for (const change of Array.isArray(updates) ? updates : []) {
    if (!endingId && change?.finalAction === true && !allowFinalAction) continue;
    const row = items.find(i => i.id === change?.id);
    if (!row || ![1, 2].includes(change.level) || row.level >= change.level || !short(change.reason)) continue;
    const from = row.level;
    Object.assign(row, { ...stamp, level: change.level, reason: short(change.reason) });
    const delta = (row.level - from) * row.max / 2;
    if (row.end === endingId) updatedEnding = true;
    if (endingId && change.finalAction === true) {
      finalPoints += delta;
      if (row.max === 40) finalCore = true;
    }
    book.log.push({ ...stamp, id: row.id, from, level: row.level, reason: row.reason, delta });
  }
  return { finalPoints, finalCore, updatedEnding };
}

// Only the new ending can receive catch-up credit. Keep the original floor
// and node so an earlier rescue cannot become the final action of the trip.
export function addEndingGoals(book, items, goals, facts, current) {
  book.items.push(...items);
  const credited = [];
  for (const [i, goal] of goals.entries()) {
    const source = goal.source === 'now' ? current : facts.get(goal.source);
    if (!i || !source || !goal.quote) continue;
    const proof = factKey(goal.quote);
    if (!proof || credited.some(key => key.includes(proof) || proof.includes(key))) continue;
    if (goal.source !== 'now' && !source.recap.includes(goal.quote) && !source.text?.includes(goal.quote)) continue;
    const {floor,layer,node} = source;
    awardUpdates(book, items, [{id:items[i].id, level:goal.level, reason:goal.quote}], {floor,layer,node});
    credited.push(proof);
  }
}

// Update a freshly cloned board. Replay supplies the one-based message number.
export function applyAchievements(board, raw, floor, { settlement = false, eligible, route, usedAchievementId, preTurn = false } = {}) {
  const book = board.achievements;
  if (!book || board.standaloneCoop || route === 'refresh') return;
  const node = board.nodes[board.currentNodeId];
  const stamp = { floor, layer: node.layer + 1, node: node.id };
  const ending = board.status === 'completed';
  const rawData = object(raw) ? raw : {};
  const data = preTurn && !settlement && !ending ? stripPreTurnAwards(board, rawData) : rawData;
  if (ending && settlement) {
    // Corrections already replayed from the pre-turn board. Only fill missing rulings here.
    delete book.activeEffect;
    const outcome = board.outcome;
    if (!outcome) return;
    if (outcome.score?.pending) {
      if (outcome.score.missingReview === true) {
        const endRows = book.items.filter(i => i.end === board.currentNodeId);
        const bonusCount = book.bonuses.length;
        const applied = awardUpdates(book, endRows, data.updates, stamp, node.id, true);
        const bonusPts = awardBonus(book, board, data.bonus, stamp, true, true);
        const hasCore = hasCoreRuling(data);
        // Apply valid partial credit, but keep the review open until the core ruling arrives.
        if (hasCore || applied.updatedEnding || book.bonuses.length > bonusCount) {
          rate(board, data, applied.finalPoints + bonusPts, applied.finalCore, { missingReview: !hasCore });
        }
      } else if (hasCoreRuling(data)) {
        rate(board, data, 0, false);
      }
    }
    if (short(data.title)) outcome.title = short(data.title, 36);
    if (short(data.summary)) outcome.summary = short(data.summary, 240);
    return;
  }
  const prior = earned(board);
  const items = visibleItems(board).filter(i => !eligible || eligible.has(i.id));
  const usedItem = usedAchievementId ? findEarned(board, usedAchievementId) : null;
  const usedOrigin = usedItem && sourceId(usedItem);
  if (ending || coopInProgress(node) || data.special === null || (settlement && Object.hasOwn(data, 'special'))) {
    delete book.special;
  } else if (settlement) {
    if (book.special && !validSpecial(board, book.special)) delete book.special;
  } else if (route !== 'stay' || (book.special && usedOrigin && sourceId(findEarned(board, book.special.id)) === usedOrigin) ||
      (book.special && !validSpecial(board, book.special))) {
    delete book.special;
  }
  if (settlement) delete book.activeEffect;
  const allowFinalAction = ending || settlement;
  const bonusCount = book.bonuses.length;
  const { finalPoints: updatePts, finalCore, updatedEnding } = awardUpdates(
    book, items, data.updates, stamp, ending ? node.id : null, allowFinalAction);
  const finalPoints = updatePts + awardBonus(book, board, data.bonus, stamp, ending, allowFinalAction);
  const offer = data.special;
  if (!ending && !coopInProgress(node) && object(offer) && findEarned(board, offer.id) &&
      short(offer.actionTitle) && short(offer.actionPrompt) &&
      (!offer.edgeId || routes(board).some(e => e.id === offer.edgeId))) {
    const resolved = findEarned(board, offer.id);
    book.special = {
      id: resolved.id, edgeId: offer.edgeId || undefined, actionTitle: short(offer.actionTitle, 45),
      actionPrompt: short(offer.actionPrompt, 400), mayReplan: offer.mayReplan === true,
      opportunityCost: short(offer.opportunityCost),
    };
  }
  const effectItem = settlement && prior.find(i => sourceId(i) === sourceId(findEarned(board, data.effect?.id)));
  if (effectItem && short(data.effect.reason) &&
      !book.log.some(r => r.floor === floor && r.effect && sourceId(findEarned(board, r.id) ?? { id: r.id }) === sourceId(effectItem))) {
    book.log.push({ ...stamp, id: effectItem.id, effect: true, reason: short(data.effect.reason) });
  }
  // A row rejected by the award rules (or credited to a different ending) is not a review of this ending.
  if (ending && board.outcome) rate(board, data, finalPoints, finalCore, {
    missingReview: !hasCoreRuling(data) && !updatedEnding && book.bonuses.length === bonusCount,
  });
}

export function goalInstructions(map, redraw = false) {
  const count = itemCount(map);
  return '只在每个终点 nodes[id] 内附 achievements 数组，恰好 ' + count +
    ' 项，每项 {"name":"简短有戏的勋章名","goal":"可验证的正向成果"}。首项为该结局核心目标，其他各有侧重。' +
    '符合题材与篇幅，不限制方法，不写避错、选卡或抵达某格，不泄露后续剧情。' +
    (count === 3 ? '短篇每项可通过一次事件达成。' : '') +
    (redraw ? '重绘后目标实质相同才可加 inherit 指向已经有进度的旧成就 id，每个旧成果在同一新终点限用一次。' : '');
}

// Goal definitions live outside nodes. No accidental disclosure through map/exit serialization.
export function reviewInstructions(b, { ending, settle, target, redraw, reviewReply, preTurn, forecast } = {}) {
  const book = b.achievements;
  if (forecast) {
    const goals = forecast.goals;
    return [
      '结局预判：' + JSON.stringify(forecast) + '。只核对本楼实际写出的结果，不改终点和路线。' +
        '正文与预判成败、得分或因果不符时返回顶层 endingReview:{payoffs:["正文实际兑现的因果，1–3项"],tone:"complete|bittersweet|turbulent"}，否则省略。',
      goals && '在 achievements 给本次专属 title 和实际 summary。goals 为楼前 [id,成果,进度]。若本楼得分或核心结论与预判不符，' +
        '同时返回完整的本楼 updates:[{id,level,reason,finalAction:true}]（1部分/2达成，未获得给 []）、实际 bonus（如有）、core（holding 仍成立/compromised 未达或可挽回/failed 不可逆失败）与 coreReason。先前已取得的进度保留，成色由程序计算。',
      b.outcome?.score?.pending && '原预判缺核心结论，即使得分不变也必须补上 core 与 coreReason。',
    ].filter(Boolean).join('\n');
  }
  if (!book || b.standaloneCoop) return '';
  if (settle && b.status === 'completed') {
    if (b.outcome?.score?.pending && b.outcome.score.missingReview === true) {
      const endGoals = book.items.filter(i => i.end === b.currentNodeId && i.level < 2)
        .map(i => [i.id, i.name, i.goal, i.level]);
      return '在顶层 achievements 对象补核本终点缺失的终局评分：目标 [id,名称,成果,进度]：' + JSON.stringify(endGoals) +
        '。按正文已成立事实给 updates:[{id,level,reason}]（未达可省略，可选 bonus），并附 core（holding 仍成立/compromised 未达或可挽回/failed 明确不可逆地失败）与 coreReason（事实依据）。另写 title（短而有画面的本次专属结局名）与 summary（正文中实际兑现的结果和余韵）。';
    }
    return '在顶层 achievements 对象另写 title（短而有画面的本次专属结局名）与 summary（正文中实际兑现的结果和余韵），不重判得分。' +
      (b.outcome?.score?.pending ? '补核核心目标 ' + JSON.stringify(book.items.find(i => i.end === b.currentNodeId)?.goal) +
        '，附 core（holding 仍成立/compromised 未达或可挽回/failed 明确不可逆地失败）与 coreReason（事实依据）。' : '');
  }
  const goals = visibleItems(b).filter(i => (!target || i.end === target) && (i.level < 2 || i.max === 40))
    .map(i => [i.id, i.name, i.goal, i.level]);
  const pastMap = new Map();
  for (const i of book.items.filter(i => i.level === 2 || (redraw && i.level)).concat(book.bonuses)) {
    const key = sourceId(i);
    const existing = pastMap.get(key);
    if (!existing || (existing.inherited && !i.inherited) || i.level > existing.level) pastMap.set(key, i);
  }
  const past = [...pastMap.values()].map(i => [i.id, i.name, i.reason, i.level]);
  const isPreTurn = preTurn ?? (!settle && !reviewReply);
  return [
    '剧情成就（顶层 achievements 对象，编号以终点ID开头，.1 是核心）。目标 [id,名称,成果,进度]：' + JSON.stringify(goals),
    '仅按已成立事实（含早先取得、刚解锁可补记）给 updates:[{id,level,reason}]，level 1部分/2完全，reason 一句点明玩家具体做法和收获。想法、伏笔不算。只写变化，不泄露终点或未来。' +
      (book.bonuses.length < 2 ? '超出预期的奇招实际扭转局势时可另授 bonus:{name,points:5或10,reason}，名字有画面感，勿重复奖同一事实。' : ''),
    isPreTurn && '当前尚未生成本楼正文：若本次未实际踏入终点格，严禁把本轮玩家刚提交的行动意图、尝试或计划提前写入 updates 或 bonus；仅补记先前已生成正文里早已成立的事实（如隐藏终点刚解锁）时可标 retroactive:true。只有在本次裁决实际踏入终点格时，才允许核算最后行动直接取得的成果并标 finalAction:true。',
    past.length && '已取得的经历 [id,名称,依据,进度]，按当前人情、物资和关系判断能否利用：' + JSON.stringify(past),
    !coopInProgress(b.nodes[b.currentNodeId]) && '有独特优势时可在 achievements 内附一张下一步 special:{id,actionTitle,actionPrompt,edgeId?,opportunityCost?,mayReplan}，id 引用已完成或本次完成的成就。行动用第一人称，与普通卡有实际差异，借经历获得帮助、绕路或免损。edgeId 只关联新当前格已开放的出口。可能改写锚点时 mayReplan=true。不要泄露未揭晓的格子。没有机会就省略。' +
      (settle && book.special ? '若当前已有未过时的 special 可省略以保留；若本楼局势变化使其失效可写 special:null。' : ''),
    settle && past.length && '若本楼正文中确实因以往成就获得帮助，在 achievements 内给 effect:{id,reason} 写出实际收益，仅记一次。',
    ending && '仅踏入终点时核对该终点所有未满项，未达 level=0，最后行动直接取得的项或奖励加 finalAction:true。另在 achievements 给 core（holding 仍成立/compromised 未达或可挽回/failed 明确不可逆地失败）和 coreReason（现实依据）。这与历史得分独立。评分终点的 summary 用中性局势描述，tone 只作无评分回退，实际成色由程序决定。',
  ].filter(Boolean).join('\n');
}

// A draft's provenance is attached by the client. A model-supplied ID by itself cannot cancel a cost.
export function useAchievement(board, decision, floor, edge, targetNode) {
  const book = board.achievements;
  if (!book || board.standaloneCoop) return false;
  delete book.activeEffect;
  const item = findEarned(board, decision.usedAchievementId);
  const effect = decision.achievements?.effect;
  if (!item || !effect?.id || !short(effect.reason)) return false;
  const matched = item.id === effect.id || sourceId(item) === effect.id || sourceId(item) === sourceId(findEarned(board, effect.id));
  if (!matched) return false;
  const dest = targetNode ?? board.nodes[board.currentNodeId];
  const waived = effect.waiveCost === true && edge?.opportunityCost;
  const entry = { id: item.id, floor, layer: dest.layer + 1, node: dest.id, effect: true,
    route: decision.route, reason: short(effect.reason), ...(waived && { waived }) };
  book.log.push(entry);
  book.activeEffect = entry;
  return !!waived;
}
