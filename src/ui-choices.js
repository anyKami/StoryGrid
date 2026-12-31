import { getFlavorMeta, getNodeMeta, getOutcomeMeta, inertModelText } from './types.js';
import { routes, activeFlags } from './board.js';
import { el, button, notice, replyDetails } from './dom.js';
import { archiveButton, relationshipBar, stageNames } from './ui-coop.js';
import { renderScoreSection } from './ui-achievements.js';

function brief(text, limit) {
  const chars = Array.from(text.trim());
  return chars.length <= limit ? chars.join('') : chars.slice(0, limit - 1).join('') + '…';
}

const factKey = text => text.replace(/\s+/g, '').replace(/[。；;]+$/, '');

function highlights(flags, limit, seen) {
  const result = [];
  for (const flag of flags) {
    const text = brief(flag.text, 100);
    const key = factKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
    if (result.length === limit) break;
  }
  return result;
}

function chapterRecap(board, ending) {
  if (board.endedEarly) return ending.recap || '在「' + ending.title + '」主动结束本章。';
  return board.outcome?.summary || ending.situation;
}

// A chapter recap may show local accomplishments that should not follow the player.
export function chapterSummary(board, inherit) {
  const ending = board.nodes[board.currentNodeId];
  const outcome = board.outcome;
  const active = activeFlags(board);
  const byId = new Map(active.map(f => [f.id, f]));
  const picked = board.carryFlagIds?.map(id => byId.get(id)).filter(Boolean);
  const summary = brief(chapterRecap(board, ending), 150);
  const aftermath = brief(outcome?.aftermath ?? '', 120);
  const seen = new Set(inherit ? [factKey(summary), factKey(aftermath)] : []);
  const rows = inherit
    ? picked ?? active.filter(f => f.kind !== 'hidden_key')
    : [...(picked ?? []), ...active];
  function select(cost, limit) {
    const group = rows.filter(f => (f.kind === 'cost') === cost);
    // Old saves have no curated selection. Prefer later records when space runs out.
    if (!picked && group.length > limit) return highlights(group.reverse(), limit, seen).reverse();
    return highlights(group, limit, seen);
  }
  const pendingTone = Boolean(outcome?.score?.pending);
  return {
    chapterTitle: brief(board.title, 60),
    endingTitle: brief(outcome?.title || ending.title, 60),
    tone: pendingTone ? '' : outcome?.tone ?? '',
    toneLabel: pendingTone ? '' : getOutcomeMeta(outcome?.tone)?.[1] ?? '',
    summary, aftermath,
    unresolvedCosts: select(true, 3),
    keyStates: select(false, 5),
  };
}

export function chapterCarryOver(board) {
  return board?.status === 'completed' && !board.sideStory ? chapterSummary(board, true) : null;
}

export function outcomeBadge(tone) {
  const meta = getOutcomeMeta(tone);
  if (!meta) return null;
  const badge = el('span', 'outcome-badge', meta.join(' '));
  badge.dataset.tone = tone;
  return badge;
}

function endingGroup(title, items, note) {
  const group = el('section', 'ending-group');
  group.append(el('h4', null, title));
  if (items.length) {
    const list = el('ul');
    list.append(...items.map((text) => el('li', null, text)));
    group.append(list);
  }
  if (note) group.append(el('p', null, note));
  return group;
}

function endingHistory(board) {
  const history = el('details', 'ending-history');
  history.append(el('summary', null, '查看完整结算记录（' + board.flags.length + ' 条标记）'));
  const ending = board.nodes[board.currentNodeId], outcome = board.outcome;
  history.append(el('h4', null, board.title + ' · ' + ending.title),
    el('p', null, chapterRecap(board, ending)));
  if (outcome?.payoffs?.length) history.append(endingGroup('终局兑现的因果', outcome.payoffs));
  if (outcome?.aftermath) history.append(el('p', null, outcome.aftermath));
  const names = { state: '状态', clue: '线索', hidden_key: '钥匙', cost: '代价' };
  for (const flag of board.flags) {
    const label = (flag.resolved ? '已解决 · ' : '') + names[flag.kind];
    history.append(el('p', null, label + ' · ' + flag.text));
  }
  return history;
}

function endingReport(board, start, actions = {}) {
  const { endingTitle, tone, summary, aftermath, unresolvedCosts, keyStates } = chapterSummary(board, false);
  const report = el('section', 'ending-report');
  const heading = el('header', 'outcome-head');
  const provisional = actions.settlementStatus?.missing && !actions.settlementStatus.pendingCore;
  heading.append(el('strong', null, board.endedEarly ? '本章已主动结束' :
    provisional ? '本章结局预判 · 待正文核对' : '👑 本章结局结算'));
  const badge = outcomeBadge(tone);
  if (badge) heading.append(badge);
  report.append(heading, el('h3', 'ending-title', endingTitle), el('p', null, summary));
  const scoreSection = renderScoreSection(board, {
    animate: !provisional && actions.shouldAnimateEnding?.(board),
    onSkip: () => actions.markEndingAnimated?.(board),
    notice,
  });
  if (scoreSection) report.append(scoreSection);

  const groups = el('div', 'ending-groups');
  const payoffs = board.outcome?.payoffs;
  if (payoffs?.length) groups.append(endingGroup('终局兑现的因果', payoffs.map(text => brief(text, 100))));
  if (keyStates.length) groups.append(endingGroup('本章收获', keyStates));
  groups.append(endingGroup(
    board.sideStory ? '番外余波（不继承）' : '未解代价与下章余波',
    unresolvedCosts,
    aftermath || (unresolvedCosts.length ? '' : '本章未留明显隐患'),
  ));
  report.append(groups, button('开启下一章新副本', start), endingHistory(board));
  return report;
}

const routeDrafts = new WeakMap();
export function fillRoute(edge, edit, { textarea, send, select, close, chatKey }) {
  const previous = routeDrafts.get(textarea);
  const state = previous?.chatKey === chatKey ? previous : undefined;
  const pending = state?.pending;
  if (previous) delete previous.pending;
  if (
    !textarea ||
    (!edit &&
      (!send ||
        send.disabled ||
        send.classList?.contains('displayNone') ||
        globalThis.getComputedStyle?.(send).display === 'none'))
  )
    throw new Error('酒馆输入框或发送按钮暂不可用');
  const action = inertModelText(edge.actionPrompt);
  if (!action.trim() || action.trimStart().startsWith('/'))
    throw new Error('该行动为空或以斜杠命令开头，已阻止填入。请重推路线或手动输入。');
  const draft = textarea.value;
  // Replaying the board may recreate the edge between the two clicks.
  const confirmed = pending && pending.id === edge.id && pending.action === action && pending.draft === draft;
  if (draft?.trim() && draft !== action && draft !== state?.last && !confirmed) {
    routeDrafts.set(textarea, { chatKey, last: state?.last, pending: { id: edge.id, action, draft } });
    notice('输入框已有未发内容，再次点击该路线将替换草稿');
    return;
  }
  select(edge, edit);
  close?.();
  textarea.value = action;
  routeDrafts.set(textarea, { chatKey, last: action });
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  if (edit) textarea.focus();
  else send.click();
}
export function settlementProgress({ opening, idle, planning, missing }, compact = false) {
  if (opening) return '正在核对章间羁绊首轮…';
  if (idle) return '正在结算章间好感…';
  if (planning) return '正在推演下一步行动…';
  if (compact) return missing ? '正在结算…' : '正在重新结算…';
  return missing ? '正在按本楼正文结算好感、线索与路线…' : '正在按当前完整正文重新结算本楼线索与路线…';
}

export function settlementNotice(info) {
  const { action, pending, feedback, missing, idle, opening, optional, planning, pendingCore } = info;
  const message = pending ? settlementProgress(info) : feedback?.message ?? (
    opening ? '正文已变更，请重新核对首轮互动。' :
    idle ? '本楼章间正文已变更，好感结算尚未更新。' :
    pendingCore ? '终局核心目标待核对，请手动补结算完成评级。' :
    planning ? '下一步行动尚未生成，请补结算本楼。' :
    optional ? '本楼已关闭自动结算，可按需补算。' :
    missing ? '本楼已判路，尚未结算好感、线索与路线。' : '本楼正文已变更，结算尚未更新。');
  const status = el('div', 'route-status');
  status.setAttribute('role', !pending && feedback?.failed ? 'alert' : 'status');
  if (pending && !feedback?.pending) {
    status.textContent = message;
  } else {
    const labels = opening ? ['核对羁绊首轮', '重试核对羁绊首轮', '核对中…'] :
      idle ? ['补结算章间好感', '重试章间好感结算', '结算中…'] :
      missing ? ['补结算本楼', '重试补结算', '补结算中…'] :
      ['按当前正文重新结算', '重试重新结算', '重新结算中…'];
    const retrying = feedback?.failed && (missing || !feedback.automatic);
    const label = labels[pending ? 2 : retrying ? 1 : 0];
    const retry = button(label, action);
    retry.disabled = pending;
    status.append(el('span', null, message), retry);
    if (!pending) replyDetails(status, feedback);
  }
  return status;
}

export function renderChoices(anchor, b, actions) {
  for (const old of document.querySelectorAll('.sg-route-bar')) old.remove();
  if (!anchor || (!b && !actions.settlementStatus)) return;
  const bar = el('section', 'route-bar');
  if (actions.settlementStatus) {
    bar.append(settlementNotice(actions.settlementStatus));
    const showEndingAlongside = b?.status === 'completed' && actions.settlementStatus.pendingCore;
    if (!showEndingAlongside && (!actions.settlementStatus.missing || !b || b.pendingRoutes)) {
      anchor.after(bar);
      return;
    }
  }
  if (actions.settling && !actions.settlementStatus) {
    const pending = el('div', 'route-status', '正在结算本楼线索与路线…');
    pending.setAttribute('role', 'status');
    bar.append(pending);
  }
  const feedback = actions.retryFeedback;
  if (feedback || actions.retryTurn) {
    const status = el('div', 'route-status', feedback?.message ?? '本楼跳过了棋盘裁判，补判后可查看当前路线。');
    status.setAttribute('role', feedback?.failed ? 'alert' : 'status');
    if (feedback?.failed) replyDetails(status, feedback);
    bar.append(status);
    if (feedback?.pending || actions.retryTurn) {
      const label = feedback?.pending ? '补判中…' : feedback?.failed ? '重试补判' : '补判本楼路线';
      const retry = feedback?.pending ? el('button', 'button', label) : button(label, actions.retryTurn);
      retry.type = 'button';
      retry.disabled = !!feedback?.pending;
      bar.append(retry);
      anchor.after(bar);
      return;
    }
  }
  if (b.status === 'completed') {
    bar.append(endingReport(b, actions.start, actions));
  } else {
    if (b.opening) {
      if (!b.pendingRoutes) bar.append(el('strong', 'route-heading', b.title),
        button('开始本章剧情', actions.playOpening), el('small', null, '也可直接输入行动，从起点开始。'));
      anchor.after(bar);
      return;
    }
    const current = b.nodes[b.currentNodeId];
    const confirmation = relationshipBar(current, actions.coop);
    if (confirmation) bar.append(confirmation);
    if (current.coop?.status === 'active') {
      const event = current.coop;
      const round = Math.min(event.turnsPlayed + 1, event.totalTurns);
      bar.append(el('strong', 'route-heading',
        event.inlineOpening
          ? `💎 ${event.characterName} · ${event.capsule.title} · 首轮已融入本楼（1/${event.totalTurns}）`
          : `💎 ${event.characterName} · Rank ${event.targetRank} · 第 ${round}/${event.totalTurns} 轮 · ${stageNames[event.stage]}`));
      const line = el('div', 'coop-line');
      if (actions.openCoopEvent) line.append(button('打开当前事件面板', actions.openCoopEvent, 'text-button'));
      if (event.requiresRelationship && event.confirmedRelationship && event.turnsPlayed >= event.totalTurns && actions.coop) {
        line.append(archiveButton('按本楼归档', event, actions.coop), el('small', null, '也可继续发送消息收束后自动归档'));
      } else if (event.inlineOpening) line.append(el('small', null, '直接回应角色，下一条回复进入第 2 轮。'));
      else line.append(el('small', null, b.standaloneCoop && !event.turnsPlayed
        ? '事件已安排。发送下一条消息开始演出。' : '可直接输入你的回应，继续当前格的演出。'));
      bar.append(line);
      anchor.after(bar);
      return;
    }
    const selected = actions.selection;
    const achSelected = actions.achievementSelection;
    if (selected && b.nodes[selected.to]) {
      const lock = el('div', 'route-status');
      lock.append(
        el(
          'span',
          null,
          '已锁定路线：' + getNodeMeta(b.nodes[selected.to].type, b)[0] + ' ' + selected.actionTitle,
        ),
        button('取消锁定', actions.clearSelection),
      );
      bar.append(lock);
    } else if (achSelected?.item) {
      const lock = el('div', 'route-status');
      lock.append(
        el(
          'span',
          null,
          '已引用经历：🏅 ' + (achSelected.actionTitle || achSelected.item.name),
        ),
        button('取消关联', actions.clearSelection),
      );
      bar.append(lock);
    }
    const grid = el('div', 'route-grid');
    const draft = actions.actionMode === 'draft';
    for (const edge of routes(b)) {
      const n = b.nodes[edge.to],
        card = el('div', 'route-card');
      card.dataset.flavor = edge.flavor;
      const go = button('', () => actions.choose(edge), 'route-go');
      const flavorName = getFlavorMeta(edge.flavor, b);
      const flavor = el('small', 'route-flavor', flavorName + '路线');
      go.append(
        flavor,
        el('strong', null, getNodeMeta(n.type, b)[0] + ' ' + edge.actionTitle),
        el('span', 'action-copy', inertModelText(edge.actionPrompt)),
      );
      if (edge.opportunityCost) go.append(el('small', 'cost', '⚠ ' + edge.opportunityCost));
      if (edge.flavor === 'hidden') go.append(el('small', 'hidden-badge', '✨ ' + flavorName + '路线'));
      const shortcut = button(
        draft ? '↗ 直接发送' : '✏ 编辑',
        () => actions.choose(edge, draft ? 'send' : 'edit'),
        'edit',
      );
      shortcut.setAttribute('aria-label', (draft ? '直接发送路线：' : '编辑路线：') + edge.actionTitle);
      card.append(go, shortcut);
      grid.append(card);
    }
    const special = b.achievements?.special;
    if (special && actions.chooseSpecial) {
      const card = el('div', 'route-card');
      card.dataset.flavor = 'special';
      const go = button('', () => actions.chooseSpecial(special), 'route-go');
      go.append(
        el('small', 'route-flavor', '🏅 过往经历 · 特殊行动'),
        el('strong', null, '✨ ' + special.actionTitle),
        el('span', 'action-copy', inertModelText(special.actionPrompt)),
      );
      if (special.opportunityCost) go.append(el('small', 'cost', '⚠ ' + special.opportunityCost));
      if (special.mayReplan) go.append(el('small', 'replan-warn', '⚠ 此行动可能改变整个副本的后续走向'));
      const shortcut = button(
        draft ? '↗ 直接发送' : '✏ 编辑',
        () => actions.chooseSpecial(special, draft ? 'send' : 'edit'),
        'edit',
      );
      shortcut.setAttribute('aria-label', (draft ? '直接发送特殊行动：' : '编辑特殊行动：') + special.actionTitle);
      card.append(go, shortcut);
      grid.append(card);
    }
    const foot = el('div', 'route-foot');
    foot.append(el('small', null, '也可以直接输入，自由行动。'));
    if (!actions.settling && !actions.settlementStatus?.missing)
      foot.append(button('↻ 重推下格路线', actions.refresh, 'text-button'));
    bar.append(el('strong', 'route-heading', '下一步行动'), grid, foot);
  }
  anchor.after(bar);
}
