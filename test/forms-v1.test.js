import assert from 'node:assert/strict';
import test from 'node:test';
import { createMap } from '../src/ui-map.js';
import { renderSettings } from '../src/ui-settings.js';
import { fillRoute, renderChoices } from '../src/ui-choices.js';
import { judgeError, notice } from '../src/dom.js';
import { mount } from '../index.js';
import { append, replay } from '../src/state.js';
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
  get isConnected() {
    return this === document.body || !!this.parentNode?.isConnected;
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
  setCustomValidity() {}
  reportValidity() {}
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
function setup(t, loadModels) {
  const body = new Element('body');
  const find = (predicate) => [...body.descendants()].find(predicate);
  globalThis.document = {
    body,
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelector: (s) =>
      s === '#sg-board-modal[open]'
        ? find((e) => e.id === 'sg-board-modal' && e.open)
        : find((e) => s.startsWith('#') ? e.id === s.slice(1) : e.className === s.slice(1)),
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
    settingsView: (c) => renderSettings(c, settings, { save: () => map.render(), loadModels }),
  });
  return { body, find, byText: (s) => find((e) => e.textContent === s), settings, state, map };
}

test('挂载后一并验证魔棒设置入口和生成锁恢复', async (t) => {
  const { body, find, byText } = setup(t);
  const wand = new Element('div');
  wand.id = 'extensionsMenu';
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
    eventTypes: { MESSAGE_RECEIVED: 'received', APP_READY: 'ready' },
    setExtensionPrompt() {},
  };
  append(ctx.chat[0], { id: 'a', kind: 'start', board: fixture() });
  const app = mount({ context: () => ctx, director: { start: async () => fixture() } });
  body.append(wand);
  await handlers.ready();
  await handlers.ready();
  const shortcut = find((e) => e.id === 'sg-settings-entry');
  assert.deepEqual(wand.children, [shortcut]);
  shortcut.click();
  assert.ok(byText('扩展设置'));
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

test('自定义 API 可读取模型、下拉保存，修改地址会清除旧列表', async (t) => {
  const { map, byText, settings } = setup(t, async ({ url, key }) => {
    assert.equal(url, 'https://api.example.test/v1');
    assert.equal(key, 'demo-key');
    return ['model-a', 'model-b'];
  });
  map.open('settings');
  const control = (label) => byText(label).parentNode.children[1];
  for (const [label, key, value] of [
    ['API 地址', 'url', 'https://api.example.test/v1'],
    ['API Key（保存在酒馆扩展设置中）', 'key', 'demo-key'],
    ['模型名', 'model', 'saved-model'],
  ]) {
    control(label).value = ' \t' + value + ' \n';
    control(label).dispatchEvent(new Event('change'));
    assert.equal(settings[key], value);
    assert.equal(control(label).value, value);
  }
  const models = control('可用模型');
  const manual = control('模型名');
  assert.equal(models.disabled, true);
  byText('读取模型').click();
  await new Promise(setImmediate);
  assert.deepEqual(models.children.map((item) => item.value), ['', 'model-a', 'model-b']);
  assert.equal(models.disabled, false);
  assert.ok(byText('已读取 2 个模型'));
  models.value = 'model-b';
  models.dispatchEvent(new Event('change'));
  assert.equal(settings.model, 'model-b');
  assert.equal(manual.value, 'model-b');
  control('API 地址').dispatchEvent(new Event('input'));
  assert.equal(models.disabled, true);
  assert.equal(settings.model, 'model-b');
});

test('行动默认直接发送，手动模式改选只保留最后一条草稿与路线', (t) => {
  const { body, byText } = setup(t);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const input = new Element('textarea');
  const send = new Element('button');
  input.id = 'send_textarea';
  send.id = 'send_but';
  body.append(input, send);
  const sent = [];
  send.addEventListener('click', () => sent.push(input.value));
  const ctx = { chatId: 'port', chat: [{}], extensionSettings: {}, saveSettingsDebounced() {} };
  append(ctx.chat[0], { id: 'a', kind: 'start', board: fixture() });
  const query = document.querySelector;
  const actionBar = { after: (node) => body.append(node) };
  document.querySelector = (selector) => selector.startsWith('#chat ') ? actionBar : query(selector);
  const app = mount({ context: () => ctx });
  const { board, revision } = replay(ctx.chat);
  const [first, second] = board.edges;
  app.choose(first);
  assert.deepEqual(sent, [first.actionPrompt]);
  app.map.open('settings');
  const mode = byText('点击行动选项后').parentNode.children[1];
  assert.equal(mode.value, 'send');
  mode.value = 'draft';
  mode.dispatchEvent(new Event('change'));
  app.map.close();
  app.choose(first);
  input.value += ' 我补充一句。';
  app.choose(second);
  assert.equal(input.value, second.actionPrompt);
  assert.equal(document.activeElement, input);
  assert.equal(app.engine.selectedEdge(board, revision).id, second.id);
  assert.deepEqual(sent, [first.actionPrompt]);
  send.click();
  assert.deepEqual(sent, [first.actionPrompt, second.actionPrompt]);
  const card = (edge) => byText('❓ ' + edge.actionTitle).parentNode;
  card(second).click();
  assert.equal(sent.length, 2);
  byText('↗ 直接发送').click();
  assert.deepEqual(sent, [first.actionPrompt, second.actionPrompt, first.actionPrompt]);

  ctx.extensionSettings.storyGrid.actionMode = 'send';
  app.render();
  byText('✏ 编辑').click();
  assert.equal(input.value, first.actionPrompt);
  assert.equal(sent.length, 3);
  card(second).click();
  assert.equal(sent.at(-1), second.actionPrompt);
  assert.equal(sent.length, 4);
});

test('必填数字清空时回滚，最大输出可留空以使用默认上限', (t) => {
  const { map, byText, settings } = setup(t);
  map.open('settings');
  for (const [label, key] of [
    ['温度', 'temperature'], ['超时（秒）', 'timeout'],
    ['近期消息条数', 'recent'], ['每种来源字数上限', 'chars'],
  ]) {
    const input = byText(label).parentNode.children[1];
    const previous = settings[key];
    assert.equal(input.required, true);
    input.value = '';
    input.dispatchEvent(new Event('change'));
    assert.equal(Number(input.value), previous);
    assert.equal(settings[key], previous);
  }
  const tokens = byText('最大输出 Token').parentNode.children[1];
  assert.equal(Number(tokens.min), 0);
  assert.equal(tokens.placeholder, '0 或留空表示使用接口默认');
  for (const [value, expected] of [['32', 32], ['31', 32], ['', 0]]) {
    tokens.value = value;
    tokens.dispatchEvent(new Event('change'));
    assert.equal(settings.tokens, expected);
  }
});

test('切换连接方式会中止在途模型列表请求', async (t) => {
  let signal, resolve;
  const { map, byText, settings } = setup(t, (_settings, requestSignal) => {
    signal = requestSignal;
    return new Promise((done) => (resolve = done));
  });
  map.open('settings');
  byText('读取模型').click();
  assert.ok(byText('正在读取模型…'));
  const mode = byText('连接方式').parentNode.children[1];
  mode.value = 'main';
  mode.dispatchEvent(new Event('change'));
  assert.equal(settings.mode, 'main');
  assert.equal(signal.aborted, true);
  resolve(['old-model']);
  await new Promise(setImmediate);
  assert.equal(byText('old-model'), undefined);
});

test('隐藏终点未解锁时，地图卡片、图标标签和详情状态一致', (t) => {
  const { map, find, state } = setup(t);
  const { board } = state;
  map.open();
  assert.ok(find((e) => e['aria-label'] === '隐藏格 · 未解锁'));

  board.nodes.dock.status = 'completed';
  board.currentNodeId = 'inn';
  board.nodes.inn.status = 'current';
  Object.assign(board.nodes.cove, { status: 'available', hydrated: true });
  map.render();

  const card = () => find((e) =>
    e.className === 'sg-node' &&
    e.children[1]?.textContent.endsWith(board.flags.length ? '沉船密约' : '未揭晓的终局'),
  );
  const intel = () => find((e) => e.className === 'sg-intel');
  assert.equal(card().children[0].textContent, '未解锁');
  assert.equal(card().children[2].textContent, '解锁条件尚未达成。');
  card().click();
  assert.equal(intel().children[0].textContent, '未解锁');
  assert.equal(intel().children[2].textContent, '解锁条件尚未达成。');

  board.flags.push({ id: 'key', kind: 'hidden_key', text: '铜钥匙' });
  map.render();
  assert.equal(card().children[0].textContent, '可前往');
  assert.equal(intel().children[0].textContent, '可前往');
});

test('新默认值和层数选项在设置与开局表单一致', (t) => {
  const { map, byText, settings } = setup(t);
  map.open('settings');
  assert.equal(settings.tokens, 0);
  assert.equal(settings.chars, 30000);
  const options = (label) => byText(label).parentNode.children[1].children.map((e) => e.textContent);
  const layers = options('默认总层数（含起点）');
  assert.match(layers[0], /5–8/);
  assert.ok(layers.includes('8 层'));
  map.start();
  assert.deepEqual(options('副本层数'), layers);
});

test('悬浮路线图同步棋盘、可在设置中关闭并可重新开启', (t) => {
  const { map, find, state, byText, settings } = setup(t);
  const panel = () => find((e) => e.className === 'sg-float-map');
  map.render();
  assert.equal(panel().hidden, false);
  const paths = () => [...panel().descendants()].filter((e) => e.tagName === 'PATH');
  assert.equal(paths().length, state.board.edges.length);
  for (const enabled of [false, true]) {
    map.open('settings');
    const toggle = byText('显示悬浮路线图').parentNode.children[1];
    toggle.checked = enabled;
    toggle.dispatchEvent(new Event('change'));
    map.close();
    assert.equal(settings.floatingMap, enabled);
    assert.equal(panel().hidden, !enabled);
  }
  state.board = null;
  map.render();
  assert.equal(panel().hidden, true);
  assert.equal(paths().length, 0);
});

test('悬浮路线图标题可轻点收展，触摸拖动后保留位置且不误收起', (t) => {
  const { map, find } = setup(t);
  map.render();
  const panel = find((e) => e.className === 'sg-float-map');
  const [header, overview] = panel.children;
  const modal = find((e) => e.id === 'sg-board-modal');
  assert.equal(header['aria-expanded'], 'true');
  header.click();
  assert.equal(overview.hidden, true);
  assert.equal(header['aria-expanded'], 'false');
  assert.ok(!modal.open);
  map.render();
  assert.equal(overview.hidden, true);
  header.click();
  assert.equal(overview.hidden, false);

  globalThis.innerWidth = 360;
  globalThis.innerHeight = 780;
  t.after(() => {
    delete globalThis.innerWidth;
    delete globalThis.innerHeight;
  });
  panel.offsetWidth = 130;
  panel.offsetHeight = 130;
  panel.getBoundingClientRect = () => ({ left: 222, top: 54 });
  header.setPointerCapture = () => {};
  const pointer = (type, clientX, clientY) =>
    header.dispatchEvent(Object.assign(new Event(type), {
      pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, clientX, clientY,
    }));
  pointer('pointerdown', 280, 65);
  pointer('pointermove', 5, 900);
  pointer('pointerup', 5, 900);
  header.dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
  assert.equal(panel.style.left, '8px');
  assert.equal(panel.style.top, '642px');
  assert.equal(header['aria-expanded'], 'true');

  panel.offsetHeight = 28;
  pointer('pointerdown', 50, 650);
  pointer('pointermove', 52, 651);
  pointer('pointerup', 52, 651);
  header.dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
  assert.equal(overview.hidden, true);
  assert.equal(panel.style.left, '8px');
  assert.equal(panel.style.top, '642px');
});

test('地图详情的行动按钮按当前发送方式显示文案', (t) => {
  const { map, byText, settings } = setup(t);
  map.open();
  byText('⚔️ 钟楼守卫').parentNode.click();
  assert.ok(byText('从此路线出发'));
  settings.actionMode = 'draft';
  map.render();
  assert.ok(byText('填入此路线草稿'));
});

test('拓扑逐层向上，当前格和邻格保留标题，远格只有图标', (t) => {
  const { map, find, state } = setup(t);
  map.open();
  const node = (status) => find((e) => e.className === 'sg-node' && e.dataset.status === status);
  assert.ok(parseFloat(node('current').style.top) > parseFloat(node('available').style.top));
  assert.ok(parseFloat(node('available').style.top) > parseFloat(node('fog').style.top));
  assert.ok(node('current').children.some((e) => e.textContent.includes('雾港来信')));
  assert.ok(node('available').children.some((e) => e.textContent.includes('钟楼守卫')));
  assert.equal(node('fog').children.length, 1);
  assert.match(node('fog').children[0].className, /sg-node-icon/);
  const knownEnd = find((e) => e.dataset.status === 'fog' && e.children[0]?.textContent === '👑');
  assert.ok(knownEnd);
  assert.ok(!knownEnd['aria-label'].includes(state.board.nodes.beacon.title));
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
