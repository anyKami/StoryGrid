import { check, inertModelText, string } from './types.js';

const kinds = ['困难', '刺激', '高潮'];
const brief = '每项写 {kind,title,when,event}，kind 选“困难”“刺激”“高潮”，title 短标题，when 写什么情境下适合发生，event 用一句话写具体变化或抉择。' +
  '困难让人物遇到有取舍的阻力，刺激带来惊喜、诱惑或意外发现，高潮让先前选择在关键时刻产生影响。依题材、人物动机和现场设计，日常也可用小波折或情感高点，不强造危机。' +
  '不绑定格子、特定路线或唯一解，不预定玩家反应与成败，不借用未揭晓的未知格和隐藏终点秘密。';

function count(layers) {
  return layers <= 5 ? 3 : layers <= 8 ? 4 : layers <= 12 ? 5 : layers <= 16 ? 6 : 7;
}

export function initialBeatInstructions(layers) {
  return '【本章剧情点】beats 按适合出现的先后写 ' + count(layers) + ' 项，三类各至少一项，其余按故事分配。' +
    '分散在整章，长篇可有阶段高点，给最重要的高潮留足铺垫。' + brief;
}

function draft(row) {
  if (![row?.kind, row?.title, row?.when, row?.event].every(string)) return null;
  const kind = row.kind.trim().replace(/点$/, '');
  if (!kinds.includes(kind)) return null;
  return { kind, title: row.title.trim(), when: row.when.trim(), event: row.event.trim() };
}

// Keep valid ideas even if the model missed a row. The outline supplies soft cues,
// never a second request or a new fact in the story.
export function makeBeats(acts, rows) {
  const size = count(acts.at(-1).to);
  const beats = [];
  const missing = new Set(kinds);
  for (const row of Array.isArray(rows) ? rows : []) {
    const idea = draft(row);
    if (!idea || beats.some(b => b.title === idea.title)) continue;
    if (size - beats.length === missing.size && !missing.has(idea.kind)) continue;
    beats.push(idea);
    missing.delete(idea.kind);
    if (beats.length === size) break;
  }
  const cues = {
    困难: ['阻力', '让现有阻力带来一次具体取舍，保留其他解法'],
    刺激: ['变化', '用现场细节带出一个意外发现或关系变化'],
    高潮: ['抉择', '让前面的选择在这里产生影响，留下关键抉择'],
  };
  while (beats.length < size) {
    const i = beats.length;
    const kind = size - i === missing.size ? [...missing][0] : kinds[i % 2];
    missing.delete(kind);
    const act = acts[Math.floor(i * acts.length / size)];
    const [name, cue] = cues[kind];
    let number = i + 1;
    while (beats.some(b => b.title === name + ' · ' + number)) number++;
    beats.push({ kind, title: name + ' · ' + number, when: act.goal, event: cue, actFrom: act.from });
  }
  return beats.map((b, i) => ({ id: 'p' + (i + 1), ...b }));
}

export function validateBeats(beats, layers) {
  check(Array.isArray(beats) && beats.length === count(layers) &&
    beats.every((p, i) => p?.id === 'p' + (i + 1) && draft(p) && !p.result), '章节剧情点无效');
}

// A fallback follows the public act goal through edits and redraws. Use the
// same cue for the player, the director and prose, without copying act.turn.
function liveBeats(board) {
  const { acts, beats = [] } = board?.chapterPlan ?? {};
  return beats.map((p, i) => {
    if (!p.actFrom || p.result) return p;
    const act = acts[Math.floor(i * acts.length / beats.length)];
    return { ...p, actFrom: act.from, when: act.goal };
  });
}

export function pendingBeats(board) {
  return liveBeats(board).filter(p => !p.result);
}

export function beatContext(board) {
  const all = liveBeats(board);
  if (!all.length) return '';
  return '剧情点（幕后机会，仅 result 是已发生的结果）：' +
    JSON.stringify(all.map(({id, kind, title, when, event, result}) => result ? {kind, title, result} : {id, kind, title, when, event})) +
    '。推演下格时优先找与玩家选择和现场吻合的一项铺垫，条件不符可顺延或略过。普通闲聊和羁绊演出不强推。已发生的事只承接后果，未来计划不能当事实或提前透露给行动卡。';
}

// A soft window follows progress, not a trigger on a particular cell. A choice
// made on another route can still realize any pending beat at settlement.
export function beatForProse(board, firstRound = false) {
  const all = liveBeats(board);
  if (!all.length) return '';
  const node = board.nodes[board.currentNodeId];
  const end = board.nodes[board.endingNodeIds[0]].layer;
  const position = (all.length - 1) * node.layer / end;
  const act = board.chapterPlan.acts.find(a => a.from <= node.layer + 1 && node.layer + 1 <= a.to);
  const options = all.map((p, i) => ({ p, distance: Math.abs(i - position) }))
    .filter(({ p }) => !p.result && (!p.actFrom || p.actFrom === act?.from) && (!board.opening || p.kind !== '高潮'))
    .sort((a, b) => a.distance - b.distance).slice(0, firstRound || board.opening || board.status === 'completed' ? 1 : 2);
  if (!options.length) return '';
  return '【择机演出】' + options.map(({ p }) => inertModelText(p.kind + ' · ' + p.when + ' → ' + p.event)).join(' / ') +
    (firstRound ? '。只在能融入本次羁绊互动时借用，其他情况留到以后。'
      : board.status === 'completed' ? '。只收束与结局一致、已铺垫的内容，不补做遗漏项或改变结局。'
        : '。契合玩家行动和现场才选一项，可只铺垫或全部略过，不重演、不开新场景。');
}

export function reviewInstructionsForBeats(board) {
  if (!pendingBeats(board).length) return '';
  return '可选顶层 beatReview:{hits:[{id,quote,result}]}。只核对正文确已发生的剧情点，替代办法也算。逐项摘录不同的本楼连续原文 quote（4–100字），result 一句写实际结果。提及、计划、伏笔或到达某层不算。核对后无变化可写 beatReview:null。' +
    (board.status === 'active' ? '仅当故事大幅偏离导致某些未发生的点不再适用，给 beatReview 增加 reason（事实原因）和 replace 数组，逐项沿用原 id 并另写 kind（困难、刺激或高潮）、title、when、event。让新机会来自现状，不涉及未揭晓的格子。结合已发生的点保留三类作用。保留仍可发生的点，普通绕路、留格对话不重拟。' : '');
}

export function rewriteInstructions(board) {
  return '只重拟尚未发生的剧情点，已发生的结果保持不变。返回单个 JSON 对象，顶层只写 beats 数组，逐条带上原 id，结合最新局势给出不同于原计划的新机会。各点标题彼此区分，结合已发生的点兼顾三种戏剧作用。' +
    brief + '待重拟的 id：' + pendingBeats(board).map(p => p.id).join('、');
}

export function beatReplacements(board, rows, requireAll = false, hits = []) {
  const all = liveBeats(board);
  const pending = all.filter(p => !p.result && !hits.some(h => h.id === p.id));
  const changes = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const idea = draft(row);
    if (!idea || !pending.some(p => p.id === row.id) ||
        all.some(p => p.id !== row.id && p.title === idea.title) ||
        changes.some(p => p.id === row.id || p.title === idea.title)) continue;
    changes.push({ id: row.id, ...idea });
  }
  if (requireAll) {
    check(pending.length && changes.length === pending.length, '剧情点未生成完整，已保留原计划，请重试');
    check(changes.some(c => {
      const old = pending.find(p => p.id === c.id);
      return old.event !== c.event || old.when !== c.when;
    }), '裁判重复了现有剧情点，已保留原计划，请重试');
  }
  // Count completed beats too. Ignore an optional rewrite that collapses the arc.
  const revised = new Set(all.map(p => changes.find(c => c.id === p.id)?.kind ?? p.kind));
  if (changes.length && kinds.some(kind => !revised.has(kind) && all.some(p => p.kind === kind))) {
    check(!requireAll, '请保留困难、刺激、高潮三类剧情点，已保留原计划');
    return [];
  }
  return changes;
}

export function reviseBeats(board, rows) {
  if (board.status !== 'active' || !rows?.length) return board;
  const changes = beatReplacements(board, rows);
  if (!changes.length) return board;
  const beats = board.chapterPlan.beats.map(p => changes.find(c => c.id === p.id) ?? p);
  return { ...board, chapterPlan: { ...board.chapterPlan, beats } };
}

function canReviewBeats(board) {
  return !board.standaloneCoop && board.nodes[board.currentNodeId].coop?.status !== 'active';
}

export function verifyBeatReview(board, review, text) {
  if (!review || !canReviewBeats(board)) return;
  const pending = pendingBeats(board);
  if (!pending.length) return;
  const hits = [], quotes = new Set();
  const body = text.replace(/\s+/gu, '');
  for (const hit of Array.isArray(review.hits) ? review.hits : []) {
    if (!string(hit?.result) || !string(hit.quote) || !pending.some(p => p.id === hit.id) ||
        hits.some(p => p.id === hit.id)) continue;
    const quote = hit.quote.replace(/\s+/gu, '');
    if (quote.length >= 4 && quote.length <= 100 && body.includes(quote) && !quotes.has(quote)) {
      quotes.add(quote);
      hits.push({ id: hit.id, result: hit.result.trim(), quote: hit.quote.trim() });
    }
  }
  const replace = board.status === 'active' && string(review.reason)
    ? beatReplacements(board, review.replace, false, hits) : [];
  if (hits.length || replace.length) return { hits, ...(replace.length && { reason: review.reason.trim(), replace }) };
}

export function settleBeats(board, review, floor) {
  if (!review || !board.chapterPlan?.beats || !canReviewBeats(board)) return;
  const layer = board.nodes[board.currentNodeId].layer + 1;
  for (const hit of Array.isArray(review.hits) ? review.hits : []) {
    const point = board.chapterPlan.beats.find(p => p.id === hit?.id && !p.result);
    if (point && string(hit.result) && string(hit.quote)) Object.assign(point, { result: hit.result, layer, floor });
  }
  if (string(review.reason)) board.chapterPlan = reviseBeats(board, review.replace).chapterPlan;
}
