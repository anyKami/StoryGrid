import { getFlavorMeta, getNodeMeta } from './types.js';
import { routes } from './board.js';
import { el, button } from './dom.js';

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
export function renderChoices(anchor, b, actions) {
  for (const old of document.querySelectorAll('.sg-route-bar')) old.remove();
  if (!anchor || !b) return;
  const bar = el('section', 'route-bar');
  if (actions.settling) {
    const pending = el('div', 'route-status', '正在结算本楼线索与路线…');
    pending.setAttribute('role', 'status');
    bar.append(pending);
  }
  if (actions.retryTurn) {
    const status = el('div', 'route-status', '本楼跳过了棋盘裁判，补判后可查看当前路线。');
    status.setAttribute('role', 'status');
    bar.append(status, button('补判本楼路线', actions.retryTurn));
    anchor.after(bar);
    return;
  }
  if (b.status === 'completed') {
    bar.append(
      el('strong', 'route-heading', getNodeMeta('ending', b.genre)[0] + ' 本章结局结算'),
      el('p', null, b.nodes[b.currentNodeId].title),
      ...b.flags.map((f) => el('small', 'summary-flag', f.text)),
      button('开启下一章新副本', actions.start),
    );
  } else {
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
