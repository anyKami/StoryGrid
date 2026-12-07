import { getGenre, getNodeMeta, normalizeLayers } from './types.js';
import { outgoing, routes, visibleEnding } from './board.js';
import { el, button, notice } from './dom.js';
import { field, genreFields, layerItems, sizeFields } from './ui-settings.js';

const states = {
  fog: '迷雾',
  available: '可前往',
  current: '当前位置',
  completed: '已走过',
  missed: '已错失',
};
function nodeStatus(b, n) {
  return n.hiddenEnding && !visibleEnding(b, n) ? '未解锁' : states[n.status];
}

export function presentation(b, n) {
  const unknown = n.type === 'mystery' && !n.revealed;
  const hidden = n.hiddenEnding && !visibleEnding(b, n);
  const clear = !unknown && !hidden && (n.hydrated || ['completed', 'current'].includes(n.status));
  const [icon, name, color] = getNodeMeta(n.type, b.genre);
  return {
    icon: hidden ? '◇' : icon,
    typeName: hidden ? '隐藏格' : name,
    color,
    title: hidden
      ? '未揭晓的终局'
      : unknown
        ? '???'
        : clear || n.type === 'ending'
          ? n.title
          : '迷雾中的' + name,
    clear,
    text: clear
      ? n.situation
      : unknown
        ? '入场时揭晓局面。'
        : hidden
          ? '解锁条件尚未达成。'
          : '仅能辨认远处的轮廓。',
  };
}
export function createMap({ state, actions, settings, settingsView }) {
  const pill = button('🗺️ 剧情棋盘', () => open(), 'pill');
  pill.id = 'sg-floating-pill';
  pill.setAttribute('aria-haspopup', 'dialog');
  const modal = el('dialog', 'modal');
  modal.id = 'sg-board-modal';
  modal.setAttribute('aria-label', '剧情棋盘');
  const content = el('div');
  modal.append(content);
  const floating = el('aside', 'float-map');
  floating.setAttribute('aria-label', '悬浮路线图');
  floating.hidden = true;
  let collapsed = false;
  let floatDrag = null;
  let floatPosition = null;
  let floatMoved = false;
  const floatingHeader = button('', (event) => {
    const wasDrag = floatMoved;
    floatMoved = false;
    if (wasDrag && event.detail > 0) return;
    collapsed = !collapsed;
    render();
  }, 'float-heading');
  const overviewBody = el('div');
  overviewBody.id = 'sg-float-overview';
  floatingHeader.setAttribute('aria-controls', overviewBody.id);
  floating.append(floatingHeader, overviewBody);
  document.body.append(pill, modal, floating);

  function positionFloating() {
    if (!floatPosition || floating.hidden) return;
    const left = Math.max(8, Math.min(floatPosition.left, innerWidth - floating.offsetWidth - 8));
    const top = Math.max(8, Math.min(floatPosition.top, innerHeight - floating.offsetHeight - 8));
    floating.style.left = left + 'px';
    floating.style.top = top + 'px';
    floating.style.right = 'auto';
    return { left, top };
  }
  floatingHeader.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const { left, top } = floating.getBoundingClientRect();
    floatDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top };
    floatMoved = false;
    floatingHeader.setPointerCapture(event.pointerId);
  });
  floatingHeader.addEventListener('pointermove', (event) => {
    if (floatDrag?.id !== event.pointerId) return;
    const dx = event.clientX - floatDrag.x;
    const dy = event.clientY - floatDrag.y;
    if (!floatMoved && Math.hypot(dx, dy) < 8) return;
    floatMoved = true;
    floatPosition = { left: floatDrag.left + dx, top: floatDrag.top + dy };
    floatPosition = positionFloating() ?? floatPosition;
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    floatingHeader.addEventListener(event, (e) => {
      if (floatDrag?.id === e.pointerId) floatDrag = null;
    });
  }
  document.defaultView?.addEventListener('resize', positionFloating);

  let tab = 'map',
    selected = null,
    drawer = null,
    scroll = null,
    oldId = null,
    oldNodeId = null;
  const close = () => modal.close();
  function moveRecovery(parent) {
    const recovery = document.querySelector('.sg-recovery');
    if (recovery) parent.append(recovery);
  }
  modal.addEventListener('close', () => {
    if (!modal.open) {
      moveRecovery(document.body);
      render();
    }
  });
  function open(name = 'map', view = null) {
    tab = name;
    drawer = view;
    if (!modal.open) modal.showModal();
    moveRecovery(modal);
    render(true);
  }
  function start() {
    open('map', 'new');
  }
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      const r = modal.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        close();
    }
  });
  let drag = null,
    moved = false;
  pill.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, top: pill.getBoundingClientRect().top };
    moved = false;
    pill.setPointerCapture(e.pointerId);
  });
  pill.addEventListener('pointermove', (e) => {
    if (!drag || Math.abs(e.clientY - drag.y) + Math.abs(e.clientX - drag.x) < 8) return;
    moved = true;
    pill.style.top =
      Math.max(8, Math.min(innerHeight - pill.offsetHeight - 8, drag.top + e.clientY - drag.y)) +
      'px';
    pill.style.bottom = 'auto';
    pill.style.left = e.clientX < innerWidth / 2 ? '10px' : 'auto';
    pill.style.right = e.clientX < innerWidth / 2 ? 'auto' : '10px';
  });
  pill.addEventListener('pointerup', () => (drag = null));
  pill.addEventListener('pointercancel', () => (drag = null));
  pill.addEventListener(
    'click',
    (e) => {
      if (moved) {
        e.stopImmediatePropagation();
        moved = false;
      }
    },
    true,
  );
  function chapterForm(body) {
    body.append(el('h3', null, '开启新剧情副本'));
    const s = settings(),
      theme = field('主题偏好（可留空）', 'textarea', '', {
        placeholder: '例如：围城前夜，寻找最后一条出港航线',
      });
    const { wrap: genreWrap, genre, rule } = genreFields('故事类型', s);
    const layers = field('副本层数', 'select', normalizeLayers(s.layers), { items: layerItems });
    const { width, ends } = sizeFields(s);
    const row = el('div', 'form-row');
    row.append(layers.wrap, width.wrap, ends.wrap);
    const submit = button(
      '生成棋盘',
      async () => {
        submit.disabled = true;
        submit.textContent = '推演中…';
        try {
          await actions.start({
            theme: theme.control.value,
            genre: genre.value,
            genreRule: genre.value === 'custom' ? rule.value.trim() : getGenre(genre.value).rule,
            layers: normalizeLayers(layers.control.value),
            maxPerLayer: Number(width.control.value),
            endings: ends.control.value,
          });
          if (modal.open && body.parentNode === content) {
            drawer = null;
            render(true);
          }
        } catch (e) {
          notice(e.message);
        } finally {
          submit.disabled = false;
          submit.textContent = '生成棋盘';
        }
      },
      'primary',
    );
    const controls = el('div', 'form-row');
    controls.append(submit);
    if (state().board) controls.append(button('取消并返回路线图', () => open('map')));
    body.append(genreWrap, theme.wrap, row, controls);
  }
  function chart(body, b, overview = false) {
    const scroller = el('div', 'map-scroll'),
      plane = el('div', 'plane'),
      positions = new Map();
    scroller.tabIndex = 0;
    scroller.setAttribute('aria-label', '分层路线图，从下往上推进');
    const nodes = Object.values(b.nodes),
      layers = Math.max(...nodes.map((n) => n.layer)) + 1;
    const rows = Array.from({ length: layers }, (_, i) => nodes.filter((n) => n.layer === i));
    const exits = new Map(outgoing(b).map((e) => [e.to, e]));
    const near = new Set([b.currentNodeId, ...exits.keys()]);
    for (const edge of b.edges) {
      if (edge.to === b.currentNodeId) near.add(edge.from);
    }
    const viewWidth = 1000;
    let top = 0;
    let minWidth = 0;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '100%');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    plane.append(svg);

    for (let layer = layers - 1; layer >= 0; layer--) {
      const row = rows[layer];
      if (!row.length) continue;
      const detailed = !overview && row.some((n) => near.has(n.id));
      const rowHeight = overview ? 25 : detailed ? 108 : 76;
      // Typical three-choice rows fit a phone. Dense layers may scroll sideways.
      const minSlot = overview ? 22 : detailed ? 92 : 50;
      minWidth = Math.max(minWidth, row.length * minSlot);
      if (!overview) {
        const label = el('span', 'layer-label', '第 ' + (layer + 1) + ' 层');
        label.style.top = top + 5 + 'px';
        plane.append(label);
      }
      row.forEach((n, i) => {
        const full = detailed && near.has(n.id);
        const height = overview ? 18 : full ? 70 : 42;
        const x = ((i + 0.5) / row.length) * viewWidth;
        const y = top + rowHeight / 2 + (overview ? 0 : 10);
        positions.set(n.id, { x, y, height });
        const p = presentation(b, n);
        const status = nodeStatus(b, n);
        const card = overview ? el('span', 'node') : button(
          '',
          () => {
            selected = n.id;
            render();
          },
          'node',
        );
        card.dataset.status = n.status;
        card.dataset.selected = String(!overview && selected === n.id);
        card.dataset.compact = String(!full);
        card.style.setProperty('--sg-type', p.color);
        Object.assign(card.style, {
          left: (x / viewWidth) * 100 + '%',
          top: y - height / 2 + 'px',
          width: full ? 'min(calc(' + 100 / row.length + '% - 10px), 192px)' : height + 'px',
          height: height + 'px',
        });
        if (full) {
          const cost = exits.get(n.id)?.opportunityCost;
          card.append(
            el('small', 'node-status', (n.status === 'completed' ? '✓ ' : '') + status),
            el('strong', null, p.icon + ' ' + p.title),
            el('span', 'node-sub', p.clear && cost ? '⚠ ' + cost : p.text),
          );
        } else {
          card.setAttribute('aria-label', p.typeName + ' · ' + status);
          card.append(el('span', 'node-icon', p.icon));
        }
        plane.append(card);
      });
      top += rowHeight;
    }

    plane.style.minWidth = minWidth + 'px';
    plane.style.height = top + 'px';
    svg.setAttribute('height', top);
    svg.setAttribute('viewBox', '0 0 ' + viewWidth + ' ' + top);
    for (const e of b.edges) {
      const a = positions.get(e.from),
        z = positions.get(e.to);
      const startY = a.y - a.height / 2;
      const endY = a.y === z.y ? z.y - z.height / 2 : z.y + z.height / 2;
      const bend = a.y === z.y ? Math.min(startY, endY) - 18 : (startY + endY) / 2;
      const line = document.createElementNS(svg.namespaceURI, 'path');
      line.setAttribute('d', `M ${a.x} ${startY} C ${a.x} ${bend}, ${z.x} ${bend}, ${z.x} ${endY}`);
      line.dataset.flavor = e.flavor;
      line.dataset.past = String(b.walkedEdges?.includes(e.id) ?? false);
      line.dataset.missed = String(
        b.nodes[e.to].status === 'missed' || b.nodes[e.from].status === 'missed',
      );
      svg.append(line);
    }
    scroller.append(plane);
    body.append(scroller);
    const here = positions.get(b.currentNodeId);
    if (overview) {
      scroller.scrollTop = here.y - scroller.clientHeight / 2;
      scroller.scrollLeft = (here.x / viewWidth) * plane.clientWidth - scroller.clientWidth / 2;
      return;
    }
    scroller.scrollTop = scroll?.top ?? here.y + here.height / 2 + 12 - scroller.clientHeight;
    scroller.scrollLeft =
      scroll?.left ?? (here.x / viewWidth) * plane.clientWidth - scroller.clientWidth / 2;
    scroller.addEventListener('scroll', () => {
      if (scroller.isConnected) scroll = { top: scroller.scrollTop, left: scroller.scrollLeft };
    });
  }
  function intel(body, b, lastReview) {
    const n = b.nodes[selected] ?? b.nodes[b.currentNodeId],
      p = presentation(b, n);
    const box = el('div', 'intel');
    box.append(
      el('small', 'section-label', nodeStatus(b, n)),
      el('h3', null, p.icon + ' ' + p.title),
      el('p', null, n.recap ?? p.text),
    );
    if (p.clear && n.status === 'current') box.append(el('small', null, '本格目标 · ' + n.goal));
    if (p.clear && ['current', 'available'].includes(n.status)) {
      const script = el('details', 'log');
      script.append(el('summary', null, '本格剧本'), el('p', null, n.script));
      if (n.entryModifier) script.append(el('p', null, '入场方式 · ' + n.entryModifier));
      if (n.status === 'available') script.append(el('p', null, '收束条件 · ' + n.goal));
      box.append(script);
    }
    if (n.unlockHint) box.append(el('small', null, '线索 · ' + n.unlockHint));
    const access = routes(b).filter((e) => e.to === n.id);
    const actionLabel = settings().actionMode === 'draft' ? '填入此路线草稿' : '从此路线出发';
    for (const e of access) {
      if (e.opportunityCost) box.append(el('small', 'cost', '⚠ ' + e.opportunityCost));
      box.append(button(actionLabel, () => actions.choose(e)));
    }
    const log = el('details', 'log'),
      sum = el('summary', null, '世界标记 ' + b.flags.length + ' · 世界锚点 ' + b.anchors.length);
    log.append(sum);
    if (b.genre === 'custom' && b.genreRule)
      log.append(el('p', null, '自定义题材 · ' + b.genreRule));
    for (const f of b.flags)
      log.append(
        el(
          'p',
          null,
          { cost: '代价', clue: '线索', hidden_key: '钥匙', state: '状态' }[f.kind] +
            ' · ' +
            f.text,
        ),
      );
    for (const a of b.anchors) log.append(el('p', null, a.label + ' · ' + a.description));
    if (lastReview) {
      const names = {
        stay: '格内继续',
        align: '沿路线入场',
        wildcard: '同级奇招',
        skip: '跳格直达',
        replan: '重绘下游',
      };
      log.append(el('strong', null, '上次路线判定 · ' + names[lastReview.route]));
      for (const a of lastReview.anchors) {
        log.append(
          el(
            'p',
            null,
            a.label + ' · ' + (lastReview.audit[a.id] ? '成立' : '断裂') + ' · ' + a.description,
          ),
        );
      }
    }
    box.append(log);
    if (b.archive?.length) {
      const vault = el('details', 'log');
      vault.append(el('summary', null, '已封存的旧路线 · ' + b.archive.length + ' 次重绘'));
      b.archive.forEach((v, i) =>
        vault.append(el('p', null, '第 ' + (i + 1) + ' 次 · 封存 ' + v.nodes.length + ' 个旧格子')),
      );
      box.append(vault);
    }
    body.append(box);
  }
  function render(userAction = false) {
    const { board: b, canUndo, lastReview } = state(),
      n = b?.nodes[b.currentNodeId];
    const total = b ? Math.max(...Object.values(b.nodes).map((n) => n.layer)) + 1 : 0;
    const progress = b ? '第 ' + (n.layer + 1) + '/' + total + ' 层' : '';
    const paused = settings().enabled === false;
    pill.dataset.paused = String(paused);
    pill.textContent = paused
      ? '🗺️ 剧情棋盘（已暂停）'
      : n
        ? '🗺️ ' + progress + ' · ' + getNodeMeta(n.type, b.genre)[0] + ' ' + n.title
        : '🗺️ 剧情棋盘';
    floating.hidden = !b || paused || !settings().floatingMap || Boolean(modal.open);
    overviewBody.replaceChildren();
    if (!floating.hidden) {
      floating.dataset.collapsed = String(collapsed);
      floatingHeader.textContent = collapsed ? '路线图 ▸' : '路线图 · ' + progress + ' ▾';
      floatingHeader.setAttribute('aria-expanded', String(!collapsed));
      overviewBody.hidden = collapsed;
      if (!collapsed) chart(overviewBody, b, true);
      positionFloating();
    }
    if (!modal.open) return;
    if (!userAction && (tab === 'settings' || drawer === 'new')) return;
    if (oldId !== b?.id) {
      selected = null;
      scroll = null;
      oldId = b?.id;
    }
    if (oldNodeId !== n?.id) {
      scroll = null;
      oldNodeId = n?.id;
    }
    const header = el('header', 'header'),
      heading = el('div');
    heading.append(
      el('small', 'section-label', tab === 'map' && b ? '剧情棋盘 · ' + getGenre(b.genre).name : '剧情棋盘'),
      el('h2', null, tab === 'settings' ? '扩展设置' : b?.title || '剧情棋盘'),
    );
    header.append(heading, button('关闭', close, 'close'));
    const tabs = el('nav', 'toolbar');
    for (const [key, title] of [
      ['map', '路线图'],
      ['settings', '设置'],
    ]) {
      const t = button(title, () => open(key), 'tab');
      t.setAttribute('aria-pressed', String(tab === key));
      tabs.append(t);
    }
    if (b && tab === 'map') {
      tabs.append(el('span', 'progress', progress));
      const undo = button('撤销本次位移', actions.undo);
      undo.disabled = !canUndo;
      tabs.append(undo, button('开启新副本', start));
    }
    const body = el('div', 'body');
    content.replaceChildren(header, tabs, body);
    if (tab === 'settings') {
      settingsView(body);
      return;
    }
    if (!b || drawer === 'new') {
      drawer = 'new';
      chapterForm(body);
      return;
    }
    body.append(el('p', 'premise', b.premise));
    if (b.status === 'completed') {
      const summary = el('section', 'settled');
      summary.append(
        el('strong', null, getNodeMeta('ending', b.genre)[0] + ' 本章结局结算 · ' + n.title),
        el('p', null, n.goal),
        button('开启下一章新副本', start),
      );
      body.append(summary);
    }
    chart(body, b);
    intel(body, b, lastReview);
  }
  return {
    render,
    open,
    close,
    start,
    signal(route) {
      if (route === 'wildcard')
        notice(
          getNodeMeta('wildcard', state().board.genre)[0] +
            ' 你的行动开辟了新路径：' + state().board.nodes[state().board.currentNodeId].title,
        );
      if (route === 'replan') notice('🔥 局势剧变，前方路线已重新推演');
    },
  };
}
