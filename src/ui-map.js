import { TYPES } from './types.js';
import { outgoing, routes, visibleEnding } from './board.js';
import { el, button, notice } from './dom.js';
import { field } from './ui-settings.js';

const states = {
  fog: '迷雾',
  available: '可前往',
  current: '当前位置',
  completed: '已走过',
  missed: '已错失',
};
export function presentation(b, n) {
  const unknown = n.type === 'mystery' && !n.revealed;
  const hidden = n.hiddenEnding && !visibleEnding(b, n);
  const clear = !unknown && !hidden && (n.hydrated || ['completed', 'current'].includes(n.status));
  return {
    icon: hidden ? '◇' : TYPES[n.type][0],
    title: hidden
      ? '未揭晓的终局'
      : unknown
        ? '???'
        : clear || n.type === 'ending'
          ? n.title
          : '迷雾中的' + TYPES[n.type][1],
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
  document.body.append(pill, modal);
  let tab = 'map',
    selected = null,
    drawer = null,
    scroll = 0,
    oldId = null;
  const close = () => modal.close();
  function moveRecovery(parent) {
    const recovery = document.querySelector('.sg-recovery');
    if (recovery) parent.append(recovery);
  }
  modal.addEventListener('close', () => {
    if (!modal.open) moveRecovery(document.body);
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
    const layers = field('副本层数', 'select', s.layers, {
      items: { 0: 'AI 决定', 4: '4 层', 5: '5 层', 6: '6 层', 7: '7 层' },
    });
    const ends = field('终点数量', 'select', s.endings, {
      items: { 0: 'AI 决定', 1: '1 个', 2: '2 个', 3: '3 个' },
    });
    const row = el('div', 'form-row');
    row.append(layers.wrap, ends.wrap);
    const submit = button(
      '生成棋盘',
      async () => {
        submit.disabled = true;
        submit.textContent = '推演中…';
        try {
          await actions.start({
            theme: theme.control.value,
            layers: layers.control.value,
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
    body.append(theme.wrap, row, controls);
  }
  function chart(body, b) {
    const scroller = el('div', 'map-scroll'),
      plane = el('div', 'plane'),
      positions = new Map();
    scroller.tabIndex = 0;
    scroller.setAttribute('aria-label', '分层路线图，可横向滚动');
    const nodes = Object.values(b.nodes),
      layers = Math.max(...nodes.map((n) => n.layer)) + 1;
    const columns = Array.from({ length: layers }, (_, i) => nodes.filter((n) => n.layer === i));
    const gapX = 214,
      gapY = 118,
      cardW = 166,
      cardH = 82,
      margin = 24;
    const height = Math.max(245, Math.max(...columns.map((c) => c.length)) * gapY + 55),
      width = margin * 2 + (layers - 1) * gapX + cardW;
    plane.style.width = width + 'px';
    plane.style.height = height + 'px';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    svg.setAttribute('aria-hidden', 'true');
    plane.append(svg);
    for (const [layer, column] of columns.entries()) {
      const x = margin + layer * gapX;
      const label = el('span', 'layer-label', '第 ' + (layer + 1) + ' 层');
      label.style.left = x + 'px';
      plane.append(label);
      column.forEach((n, i) => {
        const y = 36 + (height - 36 - column.length * gapY) / 2 + i * gapY + (gapY - cardH) / 2;
        positions.set(n.id, { x, y });
        const p = presentation(b, n);
        const card = button(
          '',
          () => {
            selected = n.id;
            render();
          },
          'node',
        );
        card.dataset.status = n.status;
        card.dataset.selected = String(selected === n.id);
        card.style.setProperty('--sg-type', TYPES[n.type][2]);
        Object.assign(card.style, {
          left: x + 'px',
          top: y + 'px',
          width: cardW + 'px',
          height: cardH + 'px',
        });
        card.append(
          el('small', 'node-status', (n.status === 'completed' ? '✓ ' : '') + states[n.status]),
          el('strong', null, p.icon + ' ' + p.title),
        );
        const edge = outgoing(b).find((e) => e.to === n.id);
        const sub =
          edge && p.clear
            ? edge.opportunityCost
              ? '⚠ ' + edge.opportunityCost
              : p.text
            : p.clear
              ? n.situation
              : p.text;
        card.append(el('span', 'node-sub', sub));
        plane.append(card);
      });
    }
    for (const e of b.edges) {
      const a = positions.get(e.from),
        z = positions.get(e.to),
        x = a.x + cardW,
        y = a.y + cardH / 2,
        y2 = z.y + cardH / 2;
      const line = document.createElementNS(svg.namespaceURI, 'path');
      line.setAttribute(
        'd',
        'M ' +
          x +
          ' ' +
          y +
          ' C ' +
          (x + 26) +
          ' ' +
          y +
          ', ' +
          (z.x - 26) +
          ' ' +
          y2 +
          ', ' +
          z.x +
          ' ' +
          y2,
      );
      line.dataset.flavor = e.flavor;
      line.dataset.past = String(b.walkedEdges?.includes(e.id) ?? false);
      line.dataset.missed = String(
        b.nodes[e.to].status === 'missed' || b.nodes[e.from].status === 'missed',
      );
      svg.append(line);
    }
    scroller.append(plane);
    body.append(scroller);
    scroller.scrollLeft = scroll;
    scroller.addEventListener('scroll', () => (scroll = scroller.scrollLeft));
  }
  function intel(body, b, lastReview) {
    const n = b.nodes[selected] ?? b.nodes[b.currentNodeId],
      p = presentation(b, n);
    const box = el('div', 'intel');
    box.append(
      el('small', 'section-label', states[n.status]),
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
    for (const e of access) {
      if (e.opportunityCost) box.append(el('small', 'cost', '⚠ ' + e.opportunityCost));
      box.append(button('从此路线出发', () => actions.choose(e, false)));
    }
    const log = el('details', 'log'),
      sum = el('summary', null, '世界标记 ' + b.flags.length + ' · 世界锚点 ' + b.anchors.length);
    log.append(sum);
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
        ? '🗺️ ' + progress + ' · ' + TYPES[n.type][0] + ' ' + n.title
        : '🗺️ 剧情棋盘';
    if (!modal.open) return;
    if (!userAction && (tab === 'settings' || drawer === 'new')) return;
    if (oldId !== b?.id) {
      selected = null;
      scroll = 0;
      oldId = b?.id;
    }
    const header = el('header', 'header'),
      heading = el('div');
    heading.append(
      el('small', 'section-label', '剧情棋盘'),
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
        el('strong', null, '👑 本章结局结算 · ' + n.title),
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
          '⚡ 你的行动开辟了新路径：' + state().board.nodes[state().board.currentNodeId].title,
        );
      if (route === 'replan') notice('🔥 局势剧变，前方路线已重新推演');
    },
  };
}
