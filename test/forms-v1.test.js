import assert from 'node:assert/strict';
import test from 'node:test';
import { createMap } from '../src/ui-map.js';
import { renderSettings } from '../src/ui-settings.js';
import { fillRoute, renderChoices } from '../src/ui-choices.js';
import { judgeError, notice } from '../src/dom.js';
import { mount } from '../index.js';
import { append } from '../src/state.js';
import { prepareBoard } from '../src/board.js';
import { DEFAULTS } from '../src/types.js';
import { fixture } from './fixture.js';

// A small DOM double for event handlers, node identity and attachment checks.
class Element extends EventTarget {
  children = [];
  dataset = {};
  style = { setProperty() {} };
  classList = {
    add: (name) => {
      this.className += ' ' + name;
    },
    contains: (name) => (this.className ?? '').split(' ').includes(name),
  };
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
  }
  append(...nodes) {
    for (const n of nodes) {
      n.remove();
      n.parentNode = this;
      this.children.push(n);
    }
  }
  remove() {
    if (this.parentNode) {
      const siblings = this.parentNode.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
    }
  }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.remove();
    this.append(...nodes);
  }
  setAttribute(k, v) {
    this[k] = v;
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
  click() {
    this.dispatchEvent(new Event('click'));
  }
  focus() {
    document.activeElement = this;
  }
  checkValidity() {
    return true;
  }
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }
}
function setup(t) {
  const body = new Element('body');
  const find = (predicate) => [...body.descendants()].find(predicate);
  globalThis.document = {
    body,
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelector: (s) =>
      s === '#sg-board-modal[open]'
        ? find((e) => e.id === 'sg-board-modal' && e.open)
        : find((e) => e.className === s.slice(1)),
    querySelectorAll: (s) => [...body.descendants()].filter((e) => e.className === s.slice(1)),
  };
  t.after(() => {
    delete globalThis.document;
  });
  const settings = { ...structuredClone(DEFAULTS), mode: 'custom' };
  const state = { board: prepareBoard(fixture()), canUndo: false };
  const map = createMap({
    settings: () => settings,
    state: () => state,
    actions: { undo() {} },
    settingsView: (c) => renderSettings(c, settings, { save: () => map.render() }),
  });
  return { body, find, byText: (s) => find((e) => e.textContent === s), settings, state, map };
}

test('宿主遗漏 GENERATION_ENDED 时，收到回复或拦截异常都能解除生成锁', async (t) => {
  setup(t);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
    clearTimeout(notice.timer);
  });
  const handlers = {};
  const ctx = {
    chatId: 'port',
    chat: [{}],
    extensionSettings: {},
    saveChat: async () => {},
    eventSource: {
      on: (name, fn) => {
        handlers[name] = fn;
      },
    },
    eventTypes: { MESSAGE_RECEIVED: 'received' },
    setExtensionPrompt() {},
  };
  append(ctx.chat[0], { id: 'a', kind: 'start', board: fixture() });
  const app = mount({ context: () => ctx, director: { start: async () => fixture() } });
  await globalThis.storyGridInterceptor([], 0, () => {}, 'normal');
  await assert.rejects(app.manual('start'), /等待/);
  await handlers.received(0, 'normal');
  await app.manual('start');
  app.engine.intercept = async () => {
    throw new Error('模拟宿主拦截异常');
  };
  await globalThis.storyGridInterceptor([], 0, () => {}, 'normal');
  await app.manual('start');
});

test('后台刷新保留设置表单、输入和焦点，暂停可立即反映在药丸上', (t) => {
  const { map, byText, find, settings } = setup(t);
  map.open('settings');
  const key = find((e) => e.type === 'password');
  key.value = '尚未保存';
  key.focus();
  const enabled = byText('启用剧情棋盘').parentNode.children[1];
  enabled.checked = false;
  enabled.dispatchEvent(new Event('change'));
  assert.equal(
    find((e) => e.type === 'password'),
    key,
  );
  assert.equal(key.value, '尚未保存');
  assert.equal(document.activeElement, key);
  assert.equal(byText('🗺️ 剧情棋盘（已暂停）').dataset.paused, 'true');
  const post = byText('回复后自动结算线索与隐藏路线').parentNode.children[1];
  assert.equal(post.checked, true);
  post.checked = false;
  post.dispatchEvent(new Event('change'));
  assert.equal(settings.postTurn, false);
});

test('无棋盘开局与主动开启新副本均保留草稿，有棋盘允许取消返回', (t) => {
  const { map, byText, find, state } = setup(t);
  const board = state.board;
  state.board = null;
  map.open();
  const themeField = () => find((e) => e.tagName === 'TEXTAREA');
  const initial = themeField();
  initial.value = '新主题';
  assert.equal(byText('取消并返回路线图'), undefined);
  state.board = board;
  map.render();
  assert.equal(themeField(), initial);
  assert.equal(initial.value, '新主题');
  assert.match(find((e) => e.id === 'sg-floating-pill').textContent, /第 1\/4 层.*雾港来信/);
  map.start();
  const next = themeField();
  next.value = '保留文本';
  map.render();
  assert.equal(themeField(), next);
  assert.equal(next.value, '保留文本');
  byText('取消并返回路线图').click();
  assert.equal(themeField(), undefined);
  assert.ok(find((e) => e.className === 'sg-map-scroll'));
});

test('裁判错误恢复窗跨路线图刷新和开关仍可操作，中止立即移除', async (t) => {
  const { map, find, byText, body } = setup(t);
  const recovery = () => find((e) => e.className === 'sg-recovery');
  const controller = new AbortController();
  map.open();
  const result = judgeError(Error('离线'), controller.signal);
  const box = recovery();
  assert.equal(box.parentNode.id, 'sg-board-modal');
  map.render();
  assert.equal(recovery(), box);
  map.close();
  assert.equal(box.parentNode, body);
  map.open('settings');
  assert.equal(box.parentNode.id, 'sg-board-modal');
  byText('重试').click();
  assert.equal(await result, 'retry');
  const abort = judgeError(Error('中止测试'), controller.signal);
  controller.abort();
  assert.equal(await abort, 'skip');
  assert.equal(await judgeError(Error('已中止'), controller.signal), 'skip');
  assert.equal(recovery(), undefined);
});

test('结算提示与编辑锁定条可同时显示，取消锁定后仍可自由行动', (t) => {
  const { state, byText, find, body } = setup(t);
  const anchor = { after: (node) => body.append(node) };
  const edge = state.board.edges[0];
  const actions = {
    selection: edge,
    settling: true,
    refresh() {},
    clearSelection() {
      actions.selection = null;
      renderChoices(anchor, state.board, actions);
    },
  };
  renderChoices(anchor, state.board, actions);
  assert.ok(
    find(
      (e) => e.textContent?.startsWith('已锁定路线：') && e.textContent.endsWith(edge.actionTitle),
    ),
  );
  assert.ok(byText('正在结算本楼线索与路线…'));
  byText('取消锁定').click();
  assert.equal(byText('取消锁定'), undefined);
  assert.ok(byText('也可以直接输入，自由行动。'));
});

test('div 发送按钮识别两种隐藏方式，编辑锁定与直接发送区分', (t) => {
  setup(t);
  const send = new Element('div'),
    textarea = new Element('textarea');
  const edge = fixture().edges[0],
    modes = [];
  const options = {
    send,
    textarea,
    select: (e, edit) => {
      assert.equal(e, edge);
      modes.push(edit);
    },
  };
  globalThis.getComputedStyle = (e) => e.style;
  t.after(() => {
    delete globalThis.getComputedStyle;
  });
  send.classList.add('displayNone');
  assert.throws(() => fillRoute(edge, false, options), /发送按钮暂不可用/);
  send.className = '';
  send.style.display = 'none';
  assert.throws(() => fillRoute(edge, false, options), /发送按钮暂不可用/);
  fillRoute(edge, true, options);
  send.style.display = 'block';
  fillRoute(edge, false, options);
  assert.deepEqual(modes, [true, false]);
});
