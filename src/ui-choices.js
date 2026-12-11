import { getFlavorMeta, getNodeMeta, getOutcomeMeta } from './types.js';
import { routes } from './board.js';
import { el, button } from './dom.js';
import { archiveButton, relationshipBar, stageNames } from './ui-coop.js';

export function chapterCarryOver(board) {
  if (board?.status !== 'completed') return null;
  const ending = board.nodes[board.currentNodeId];
  const outcome = board.outcome;
  return {
    chapterTitle: board.title,
    endingTitle: ending.title,
    tone: outcome?.tone ?? '',
    toneLabel: getOutcomeMeta(outcome?.tone)?.[1] ?? '',
    summary: outcome?.summary || ending.situation,
    aftermath: outcome?.aftermath ?? '',
    unresolvedCosts: board.flags.filter((flag) => flag.kind === 'cost').map((flag) => flag.text),
    keyStates: board.flags
      .filter((flag) => ['state', 'clue', 'hidden_key'].includes(flag.kind))
      .map((flag) => flag.text),
  };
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

function endingReport(board, start) {
  const { endingTitle, tone, summary, aftermath, unresolvedCosts, keyStates } = chapterCarryOver(board);
  const report = el('section', 'ending-report');
  const heading = el('header', 'outcome-head');
  heading.append(el('strong', null, '👑 本章结局结算'));
  const badge = outcomeBadge(tone);
  if (badge) heading.append(badge);
  report.append(heading, el('h3', 'ending-title', endingTitle), el('p', null, summary));

  const groups = el('div', 'ending-groups');
  const payoffs = board.outcome?.payoffs;
  if (payoffs?.length) groups.append(endingGroup('终局兑现的因果', payoffs));
  if (keyStates.length) groups.append(endingGroup('本章收获', keyStates));
  groups.append(endingGroup(
    '未解代价与下章余波',
    unresolvedCosts,
    aftermath || (unresolvedCosts.length ? '' : '本章未留明显隐患'),
  ));
  report.append(groups, button('开启下一章新副本', start));
  return report;
}

export function fillRoute(edge, edit, { textarea, send, select, close }) {
  if (
    !textarea ||
    (!edit &&
      (!send ||
        send.disabled ||
        send.classList?.contains('displayNone') ||
        globalThis.getComputedStyle?.(send).display === 'none'))
  )
    throw new Error('酒馆输入框或发送按钮暂不可用');
  select(edge, edit);
  close?.();
  textarea.value = edge.actionPrompt;
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  if (edit) textarea.focus();
  else send.click();
}
export function settlementNotice({ action, pending, feedback }) {
  const message = pending ? '正在按当前完整正文重新结算本楼线索与路线…'
    : feedback?.message ?? '本楼正文已变更，结算尚未更新。';
  const status = el('div', 'route-status');
  status.setAttribute('role', !pending && feedback?.failed ? 'alert' : 'status');
  if (pending && !feedback?.pending) {
    status.textContent = message;
  } else {
    const label = pending ? '重新结算中…' : feedback?.failed ? '重试重新结算' : '按当前正文重新结算';
    const retry = button(label, action);
    retry.disabled = pending;
    status.append(el('span', null, message), retry);
  }
  return status;
}

export function renderChoices(anchor, b, actions) {
  for (const old of document.querySelectorAll('.sg-route-bar')) old.remove();
  if (!anchor || (!b && !actions.settlementStatus)) return;
  const bar = el('section', 'route-bar');
  if (actions.settlementStatus) {
    bar.append(settlementNotice(actions.settlementStatus));
    anchor.after(bar);
    return;
  }
  if (actions.settling) {
    const pending = el('div', 'route-status', '正在结算本楼线索与路线…');
    pending.setAttribute('role', 'status');
    bar.append(pending);
  }
  const feedback = actions.retryFeedback;
  if (feedback || actions.retryTurn) {
    const status = el('div', 'route-status', feedback?.message ?? '本楼跳过了棋盘裁判，补判后可查看当前路线。');
    status.setAttribute('role', feedback?.failed ? 'alert' : 'status');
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
    bar.append(endingReport(b, actions.start));
  } else {
    const current = b.nodes[b.currentNodeId];
    const confirmation = relationshipBar(current, actions.coop);
    if (confirmation) bar.append(confirmation);
    if (current.coop?.status === 'active') {
      const event = current.coop;
      const round = Math.min(event.turnsPlayed + 1, event.totalTurns);
      bar.append(el('strong', 'route-heading',
        `💎 ${event.characterName} · Rank ${event.targetRank} · 第 ${round}/${event.totalTurns} 轮 · ${stageNames[event.stage]}`));
      if (actions.openCoopEvent) bar.append(button('打开当前事件面板', actions.openCoopEvent, 'text-button'));
      if (event.requiresRelationship && event.confirmedRelationship && event.turnsPlayed >= event.totalTurns && actions.coop) {
        bar.append(archiveButton('按本楼归档', event, actions.coop), el('small', null, '也可继续发送消息收束后自动归档'));
      } else bar.append(el('small', null, '可直接输入你的回应，继续当前格的演出。'));
      anchor.after(bar);
      return;
    }
    const selected = actions.selection;
    if (selected && b.nodes[selected.to]) {
      const lock = el('div', 'route-status');
      lock.append(
        el(
          'span',
          null,
          '已锁定路线：' + getNodeMeta(b.nodes[selected.to].type, b.genre)[0] + ' ' + selected.actionTitle,
        ),
        button('取消锁定', actions.clearSelection),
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
      const flavorName = getFlavorMeta(edge.flavor, b.genre);
      const flavor = el('small', 'route-flavor', flavorName + '路线');
      go.append(
        flavor,
        el('strong', null, getNodeMeta(n.type, b.genre)[0] + ' ' + edge.actionTitle),
        el('span', 'action-copy', edge.actionPrompt),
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
    const foot = el('div', 'route-foot');
    foot.append(
      el('small', null, '也可以直接输入，自由行动。'),
      button('↻ 重推下格路线', actions.refresh, 'text-button'),
    );
    bar.append(el('strong', 'route-heading', '下一步行动'), grid, foot);
  }
  anchor.after(bar);
}
