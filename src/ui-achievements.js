import { earned, findEarned, sourceId } from './achievements.js';
import { getOutcomeMeta } from './types.js';
import { el, button } from './dom.js';

const pointsOf = row => row.max * row.level / 2;
const levelIcon = level => level === 2 ? '●' : level === 1 ? '◐' : '○';
const levelLabel = level => level === 2 ? '已达成' : level === 1 ? '部分完成' : '未达成';
const coreLabel = core => core === 'holding' ? '核心目标成立' : core === 'compromised' ? '核心目标受挫但可挽回' : core === 'failed' ? '核心目标已不可逆失败' : '核心目标待核对';
const TOAST_MS = { progress: 2000, silver: 4000, gold: 5000, purple: 5000, effect: 3000 };

// Build a lookup from any item ID or root source ID to its canonical metadata and log trail.
function buildCatalog(board) {
  const book = board?.achievements;
  const byOrigin = new Map();
  const originOf = new Map();
  if (!book) return { byOrigin, originOf };
  for (const item of book.items) {
    const origin = sourceId(item);
    originOf.set(item.id, origin);
    const prev = byOrigin.get(origin);
    if (!prev || (prev.inherited && !item.inherited) || item.level > prev.level) byOrigin.set(origin, item);
  }
  for (const b of book.bonuses) {
    originOf.set(b.id, b.id);
    byOrigin.set(b.id, b);
  }
  return { byOrigin, originOf };
}

function logKey(boardId, row, originOf) {
  const origin = originOf.get(row.id) ?? row.id;
  const scope = boardId ? `${boardId}:` : '';
  return row.effect ? `${scope}effect:${row.floor}:${origin}` : `${scope}${origin}:L${row.level}`;
}

function eventForLog(row, item) {
  if (row.effect) {
    return {
      kind: 'effect',
      title: `经历生效 · ${item?.name ?? '过往经历'}`,
      detail: row.reason,
      ...(row.waived && { waived: row.waived }),
    };
  }
  if (row.level === 1) {
    return { kind: 'progress', title: item?.name ?? '目标推进', detail: row.reason };
  }
  const kind = item?.bonus ? 'purple' : item?.max === 40 ? 'gold' : 'silver';
  return {
    kind,
    title: item?.name ?? (kind === 'purple' ? '奇招奖励' : '成就达成'),
    detail: row.reason,
  };
}

export function seedNotifiedKeys(board, notifiedSet) {
  const book = board?.achievements;
  if (!book || !notifiedSet) return;
  const { originOf } = buildCatalog(board);
  for (const row of book.log) notifiedSet.add(logKey(board.id, row, originOf));
}

export function diffAchievementEvents(beforeBoard, afterBoard, notifiedSet = new Set()) {
  const book = afterBoard?.achievements;
  if (!book || afterBoard.standaloneCoop) return { events: [], keys: [] };
  const { byOrigin, originOf } = buildCatalog(afterBoard);
  const beforeKeys = new Set();
  if (beforeBoard?.achievements) {
    const prev = buildCatalog(beforeBoard);
    for (const row of beforeBoard.achievements.log) beforeKeys.add(logKey(beforeBoard.id, row, prev.originOf));
  }
  const events = [];
  const keys = [];
  const seen = new Set();
  for (const row of book.log) {
    if (!row.effect && row.level !== 1 && row.level !== 2) continue;
    const key = logKey(afterBoard.id, row, originOf);
    if (beforeKeys.has(key) || notifiedSet.has(key) || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
    const origin = originOf.get(row.id) ?? row.id;
    events.push(eventForLog(row, byOrigin.get(origin)));
  }
  return { events, keys };
}

export function playAchievementSound(kind) {
  if (kind === 'progress' || kind === 'effect') return;
  const Ctx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Ctx) return;
  let ctx;
  try {
    ctx = new Ctx();
    const notes = kind === 'gold' ? [523.25, 659.25, 783.99, 1046.5]
      : kind === 'purple' ? [440, 554.37, 659.25, 880]
      : [587.33, 783.99];
    const now = ctx.currentTime ?? 0;
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'gold' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.08);
      gain.gain.setValueAtTime(0.001, now + i * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.06, now + i * 0.08 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.08 + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.08);
      osc.stop(now + i * 0.08 + 0.48);
    });
    setTimeout(() => ctx?.close?.().catch?.(() => {}), 900);
  } catch {
    try { ctx?.close?.().catch?.(() => {}); } catch { /* Audio is optional. */ }
  }
}

export function createAchievementNotifier({ getSettings, flashPill } = {}) {
  const queue = [];
  let active = null;
  let timer = null;

  function container() {
    const parent = document.querySelector('#sg-board-modal[open]') ?? document.body;
    let stack = document.querySelector('#sg-ach-toast-stack');
    if (!stack) {
      stack = el('div', 'ach-toast-stack');
      stack.id = 'sg-ach-toast-stack';
      stack.setAttribute('aria-live', 'polite');
    }
    if (stack.parentNode !== parent) parent.append(stack);
    return stack;
  }

  function clear() {
    queue.length = 0;
    clearTimeout(timer);
    timer = null;
    active?.remove();
    active = null;
  }

  function showNext() {
    if (active || !queue.length) return;
    const item = queue.shift();
    const s = getSettings?.() ?? {};
    const card = el('div', 'ach-toast');
    card.dataset.kind = item.kind;
    card.setAttribute('role', 'status');
    const badgeText = item.kind === 'gold' ? '核心成就' : item.kind === 'purple' ? '隐藏奇招'
      : item.kind === 'silver' ? '成就达成' : item.kind === 'effect' ? '经历生效' : '进展提示';
    const icon = item.kind === 'gold' ? '👑' : item.kind === 'purple' ? '✦'
      : item.kind === 'silver' ? '🏅' : item.kind === 'effect' ? '⚡' : '◐';
    const head = el('div', 'ach-toast-head');
    head.append(el('span', 'ach-toast-icon', icon), el('strong', null, badgeText + ' · ' + item.title));
    card.append(head);
    if (item.detail) card.append(el('p', 'ach-toast-detail', item.detail));
    if (item.waived) card.append(el('small', 'ach-toast-waived', '已免除代价：' + item.waived));
    const dismiss = () => {
      if (active !== card) return;
      clearTimeout(timer);
      timer = null;
      card.remove();
      active = null;
      showNext();
    };
    card.tabIndex = 0;
    card.addEventListener('click', dismiss);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Escape') {
        event.preventDefault();
        dismiss();
      }
    });
    container().append(card);
    active = card;
    if (item.kind !== 'progress') flashPill?.();
    if (s.achievementSound) playAchievementSound(item.kind);
    timer = setTimeout(dismiss, TOAST_MS[item.kind] ?? 3000);
  }

  function enqueue(events) {
    if (!events?.length) return;
    const s = getSettings?.() ?? {};
    const progressBatch = [];
    for (const ev of events) {
      if (ev.kind === 'progress') {
        if (s.achievementProgressToast !== false) progressBatch.push(ev);
      } else if (s.achievementPopup !== false) {
        queue.push(ev);
      }
    }
    if (progressBatch.length === 1) {
      queue.push(progressBatch[0]);
    } else if (progressBatch.length > 1) {
      queue.push({
        kind: 'progress',
        title: `${progressBatch.length} 项进展推进`,
        detail: progressBatch.map(p => p.title).join('、'),
      });
    }
    showNext();
  }

  return { enqueue, clear };
}

export function groupedEarned(board) {
  const book = board?.achievements;
  if (!book) return [];
  const { originOf } = buildCatalog(board);
  const effectsByOrigin = new Map();
  for (const row of book.log) {
    if (!row.effect) continue;
    const origin = originOf.get(row.id) ?? row.id;
    const list = effectsByOrigin.get(origin) ?? [];
    list.push(row);
    effectsByOrigin.set(origin, list);
  }
  return earned(board).map(item => {
    const origin = sourceId(item);
    return { item, origin, effects: effectsByOrigin.get(origin) ?? [] };
  });
}

let activePopover = null;
function closePopover() {
  activePopover?.remove();
  activePopover = null;
}

export function renderFloorBadges(chat, board, settings) {
  if (!settings?.enabled || settings.achievementFloorBadges === false || !board?.achievements || board.standaloneCoop) {
    closePopover();
    for (const old of document.querySelectorAll('.sg-floor-badges')) old.remove();
    return;
  }
  if (activePopover && !activePopover.isConnected) closePopover();
  const { byOrigin, originOf } = buildCatalog(board);
  const effectsByOrigin = new Map();
  const byFloor = new Map();
  for (const row of board.achievements.log) {
    const origin = originOf.get(row.id) ?? row.id;
    if (row.effect) {
      const list = effectsByOrigin.get(origin) ?? [];
      list.push(row);
      effectsByOrigin.set(origin, list);
    }
    if (!row.effect && row.level !== 2) continue;
    if (!Number.isInteger(row.floor) || row.floor < 1) continue;
    const idx = row.floor - 1;
    const msg = chat?.[idx];
    if (!msg || msg.is_user || msg.is_system) continue;
    const floorList = byFloor.get(idx) ?? [];
    const tag = row.effect ? `effect:${origin}` : `earn:${origin}`;
    if (floorList.some(entry => entry.tag === tag)) continue;
    floorList.push({ tag, row, origin, item: byOrigin.get(origin) });
    byFloor.set(idx, floorList);
  }
  const existingByFloor = new Map();
  const floorSigs = new Map();
  for (const [idx, entries] of byFloor) {
    floorSigs.set(String(idx), JSON.stringify([
      board.id,
      entries.map(e => [e.tag, e.item?.name ?? '', e.row.reason, e.row.waived ?? '', (effectsByOrigin.get(e.origin) ?? []).map(u => [u.floor, u.reason, u.waived ?? ''])]),
    ]));
  }
  for (const old of document.querySelectorAll('.sg-floor-badges')) {
    const key = old.dataset?.floorIdx;
    const expectedSig = key !== undefined ? floorSigs.get(key) : undefined;
    if (expectedSig && old.dataset?.sig === expectedSig && !existingByFloor.has(key)) {
      existingByFloor.set(key, old);
    } else {
      if (activePopover && old.children && Array.from(old.children).includes(activePopover)) closePopover();
      old.remove();
    }
  }
  for (const [idx, entries] of byFloor) {
    const key = String(idx);
    const sig = floorSigs.get(key);
    const host = document.querySelector('#chat .mes[mesid="' + idx + '"] .mes_text');
    if (!host) {
      const orphan = existingByFloor.get(key);
      if (orphan) {
        if (activePopover && orphan.children && Array.from(orphan.children).includes(activePopover)) closePopover();
        orphan.remove();
      }
      continue;
    }
    const existing = existingByFloor.get(key);
    if (existing) continue;
    const strip = el('div', 'floor-badges');
    strip.dataset.floorIdx = key;
    strip.dataset.sig = sig;
    for (const entry of entries) {
      const kind = entry.row.effect ? 'effect' : entry.item?.bonus ? 'purple' : entry.item?.max === 40 ? 'gold' : 'silver';
      const icon = kind === 'gold' ? '👑' : kind === 'purple' ? '✦' : kind === 'effect' ? '⚡' : '🏅';
      const name = entry.item?.name ?? '成就';
      const chip = button(icon + ' ' + name, () => {
        const same = activePopover?.dataset.key === idx + ':' + entry.tag;
        closePopover();
        if (same) return;
        const pop = el('div', 'floor-popover');
        pop.dataset.key = idx + ':' + entry.tag;
        pop.setAttribute('role', 'dialog');
        pop.append(
          el('strong', null, icon + ' ' + name + (entry.row.effect ? '（本楼生效）' : '（获得）')),
          el('p', null, entry.row.effect ? '本楼收益：' + entry.row.reason : '获得依据：' + (entry.item?.reason ?? entry.row.reason)),
        );
        if (entry.row.waived) pop.append(el('small', null, '免除代价：' + entry.row.waived));
        if (!entry.row.effect) {
          const uses = effectsByOrigin.get(entry.origin) ?? [];
          if (uses.length) {
            pop.append(el('small', null, '后续使用记录：'));
            for (const u of uses) pop.append(el('p', null, `第 ${u.floor} 楼：${u.reason}` + (u.waived ? `（免除：${u.waived}）` : '')));
          }
        }
        pop.append(button('关闭', closePopover, 'text-button'));
        strip.append(pop);
        activePopover = pop;
      }, 'floor-badge');
      chip.dataset.kind = kind;
      chip.setAttribute('aria-label', name + (entry.row.effect ? ' 生效详情' : ' 获得依据'));
      strip.append(chip);
    }
    if (typeof host.after === 'function') host.after(strip);
    else host.parentNode?.append(strip);
  }
}

export function achievementSummaryForEnding(board) {
  const book = board?.achievements;
  const outcome = board?.outcome;
  const score = outcome?.score;
  const ending = board?.nodes[board.currentNodeId];
  const rows = book ? book.items.filter(i => i.end === board.currentNodeId) : [];
  const bonuses = book?.bonuses ?? [];
  const endOrigins = new Set(rows.map(r => sourceId(r)));
  const bonusOrigins = new Set(bonuses.map(b => b.id));
  const others = earned(board).filter(i => !endOrigins.has(sourceId(i)) && !bonusOrigins.has(i.id));
  const itemTotal = rows.reduce((sum, r) => sum + pointsOf(r), 0);
  const bonusTotal = bonuses.reduce((sum, b) => sum + b.max, 0);
  const total = score?.total ?? Math.min(100, itemTotal + bonusTotal);
  const nextThreshold = score && !score.pending && score.core !== 'failed'
    ? (total < 40 ? 40 : total < 80 && score.core === 'holding' && score.complete ? 80 : null)
    : null;
  const gap = nextThreshold !== null ? nextThreshold - total : null;
  const scoredLogs = book?.log.filter(r => !r.effect && (r.delta ?? 0) > 0) ?? [];
  const endIds = new Set(rows.map(r => r.id));
  const preferredLogs = scoredLogs.filter(r => endIds.has(r.id) || r.id.startsWith('bonus.'));
  const bestLog = (preferredLogs.length ? preferredLogs : scoredLogs)
    .sort((a, b) => (b.delta ?? 0) - (a.delta ?? 0))[0] ?? null;
  const bestItem = bestLog ? findEarned(board, bestLog.id) ?? book.items.find(i => i.id === bestLog.id) : null;
  const catalog = buildCatalog(board);
  return {
    title: outcome?.title || ending?.title || '本章结局',
    toneLabel: score?.pending ? '' : getOutcomeMeta(outcome?.tone)?.[1] ?? '',
    rows, bonuses, others, score, unscored: Boolean(outcome?.unscored),
    itemTotal, bonusTotal, total, gap, nextThreshold,
    best: bestLog ? { name: bestItem?.name ?? '关键行动', reason: bestLog.reason, delta: bestLog.delta, floor: bestLog.floor } : null,
    timeline: book?.log.filter(r => r.effect || r.level === 2).map(r => {
      const item = catalog.byOrigin.get(catalog.originOf.get(r.id) ?? r.id);
      return {
        floor: r.floor,
        layer: r.layer,
        effect: Boolean(r.effect),
        name: item?.name ?? '经历',
        reason: r.reason,
        waived: r.waived,
      };
    }) ?? [],
  };
}

export function formatBattleReport(board) {
  const s = achievementSummaryForEnding(board);
  const ending = board.nodes[board.currentNodeId];
  const lines = [];
  lines.push(`《${board.title}》结章战报`);
  lines.push(`结局：${s.title}` + (s.toneLabel ? ` · ${s.toneLabel}` : ''));
  if (board.endedEarly) {
    lines.push('状态：主动提前结束本章（保留经历，不判成败）');
  } else if (s.unscored) {
    lines.push('评分：本终点未评分');
  } else if (s.score?.pending) {
    lines.push(`评分：${s.total} / 100（评级待核对）`);
  } else if (s.score) {
    lines.push(`评分：${s.total} / 100 · ${coreLabel(s.score.core)}`);
    if (s.score.comeback) lines.push('亮点：关键逆转');
    if (s.score.reason) lines.push(`核心依据：${s.score.reason}`);
    if (s.gap !== null) lines.push(`距下一档（${s.nextThreshold} 分）差 ${s.gap} 分`);
  }
  if (s.rows.length) {
    lines.push('--- 本终点目标 ---');
    for (const row of s.rows) {
      const tag = row.max === 40 ? '[核心] ' : '';
      lines.push(`${levelIcon(row.level)} ${tag}${row.name}（${pointsOf(row)}/${row.max}，${levelLabel(row.level)}）` + (row.reason ? `：${row.reason}` : ''));
    }
  }
  if (s.bonuses.length) {
    lines.push('--- 奇招奖励 ---');
    for (const b of s.bonuses) lines.push(`✦ ${b.name}（+${b.max}）：${b.reason}`);
  }
  if (s.others.length) {
    lines.push('--- 其它已得经历 ---');
    for (const item of s.others) lines.push(`🏅 ${item.name}` + (item.reason ? `：${item.reason}` : ''));
  }
  if (s.best) lines.push(`最佳操作：第 ${s.best.floor} 楼「${s.best.name}」— ${s.best.reason}`);
  if (board.outcome?.summary) lines.push(`摘要：${board.outcome.summary}`);
  else if (ending?.recap) lines.push(`摘要：${ending.recap}`);
  return lines.join('\n');
}

export function renderScoreSection(board, { animate = false, onSkip, notice } = {}) {
  const s = achievementSummaryForEnding(board);
  const section = el('section', 'score-card');
  const reduced = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const runAnim = Boolean(animate && !reduced && !board.endedEarly && s.score);
  if (runAnim) {
    section.dataset.anim = 'true';
    const skip = button('跳过动画', () => {
      delete section.dataset.anim;
      skip.remove();
      onSkip?.();
    }, 'text-button');
    section.append(skip);
    setTimeout(() => {
      delete section.dataset.anim;
      skip.remove();
      onSkip?.();
    }, 1500);
  }
  if (board.endedEarly) {
    section.append(el('strong', null, '已保留经历（提前结章不强判成败）'));
    const kept = groupedEarned(board);
    if (kept.length) {
      const list = el('ul', 'score-list');
      for (const { item } of kept) list.append(el('li', null, `🏅 ${item.name}` + (item.reason ? `：${item.reason}` : '')));
      section.append(list);
    } else section.append(el('small', null, '本章暂无已完全达成的成就经历。'));
    const copy = button('复制战报', () => copyReport(board, copy, notice), 'text-button');
    section.append(copy);
    return section;
  }
  if (s.unscored) {
    section.append(el('strong', 'score-unscored', '本终点未评分'));
    return section;
  }
  if (!s.score) return null;

  const head = el('div', 'score-head');
  head.append(el('strong', 'score-total', `${s.total} / 100`));
  if (s.score.pending) head.append(el('span', 'score-status', '评级待核对'));
  else if (s.toneLabel) {
    const stamp = el('span', 'score-stamp', s.toneLabel);
    stamp.dataset.tone = board.outcome?.tone ?? '';
    head.append(stamp);
  }
  if (s.score.comeback) head.append(el('span', 'score-comeback', '关键逆转'));
  section.append(head);

  const bar = el('div', 'score-bar');
  const fill = el('div', 'score-bar-fill');
  fill.style.width = `${Math.max(0, Math.min(100, s.total))}%`;
  bar.append(fill);
  section.append(bar);

  const coreText = coreLabel(s.score.core) + (s.score.reason ? '：' + s.score.reason : '');
  const coreLine = el('p', 'score-core', coreText);
  coreLine.dataset.core = s.score.core ?? 'pending';
  section.append(coreLine);
  if (s.gap !== null) section.append(el('small', 'score-gap', `距下一档（${s.nextThreshold} 分）还差 ${s.gap} 分`));
  else if (!s.score.pending && s.total >= 80 && (s.score.core !== 'holding' || !s.score.complete)) {
    section.append(el('small', 'score-limit', '总分已达高分线，但受核心目标状态限制。'));
  }

  if (s.rows.length) {
    const list = el('ul', 'score-list');
    for (const row of s.rows) {
      const li = el('li', 'score-item');
      li.dataset.level = String(row.level);
      li.append(el('span', 'score-item-icon', levelIcon(row.level)),
        el('strong', null, (row.max === 40 ? '[核心] ' : '') + row.name),
        el('span', 'score-item-pts', `${pointsOf(row)}/${row.max}`));
      if (row.reason) li.append(el('small', 'score-item-reason', row.reason));
      list.append(li);
    }
    section.append(list);
  }
  if (s.bonuses.length) {
    const bList = el('ul', 'score-list');
    for (const b of s.bonuses) {
      const li = el('li', 'score-item');
      li.dataset.bonus = 'true';
      li.append(el('span', 'score-item-icon', '✦'),
        el('strong', null, b.name),
        el('span', 'score-item-pts', `+${b.max}`),
        el('small', 'score-item-reason', b.reason));
      bList.append(li);
    }
    section.append(el('h4', null, '奇招奖励'), bList);
  }
  if (s.others.length) {
    const oList = el('ul', 'score-list');
    for (const item of s.others) {
      oList.append(el('li', null, `🏅 ${item.name}` + (item.reason ? `：${item.reason}` : '')));
    }
    section.append(el('h4', null, '其它已得经历'), oList);
  }
  if (s.best) {
    section.append(el('p', 'score-best', `最佳操作 · 第 ${s.best.floor} 楼「${s.best.name}」：${s.best.reason}`));
  }
  if (s.timeline.length) {
    const tl = el('details', 'score-timeline');
    tl.append(el('summary', null, `本章成就历程（${s.timeline.length} 条）`));
    for (const step of s.timeline) {
      tl.append(el('p', null, `第 ${step.floor} 楼 · 第 ${step.layer} 层 · ${step.effect ? '生效' : '获得'}「${step.name}」：${step.reason}` + (step.waived ? `（免除：${step.waived}）` : '')));
    }
    section.append(tl);
  }
  const copy = button('复制战报', () => copyReport(board, copy, notice), 'text-button');
  section.append(copy);
  return section;
}

async function copyReport(board, btn, notice) {
  const text = formatBattleReport(board);
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = '战报已复制';
    notice?.('战报已复制到剪贴板');
  } catch {
    btn.textContent = '无法复制，请重试';
    notice?.('剪贴板不可用，未能复制战报');
  }
}
