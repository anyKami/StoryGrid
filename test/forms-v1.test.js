import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirector } from '../src/director.js';
import { makeBook } from '../src/achievements.js';
import { createMap } from '../src/ui-map.js';
import { renderSettings } from '../src/ui-settings.js';
import { requestJSON } from '../src/llm.js';
import { chapterCarryOver, fillRoute, renderChoices } from '../src/ui-choices.js';
import { judgeError, notice } from '../src/dom.js';
import { mount } from '../index.js';
import { append, metadata, replay, selectReplyBody, writeMetadata } from '../src/state.js';
import { prepareBoard, routes } from '../src/board.js';
import { DEFAULTS, GENRES, getDefaultTemplate, getFlavorMeta, getNodeMeta } from '../src/types.js';
import * as chatPresets from '../src/presets.js';
import { advance, detail, endingOutcome, fixture, openingFacts, replan, verdict } from './fixture.js';

import { Element, installDOM } from './dom-fixture.js';

function setup(t, loadModels, actions = {}) {
  const { body, find } = installDOM(t);
  const settings = { ...structuredClone(DEFAULTS), mode: 'custom' };
  const state = { board: prepareBoard(fixture()), canUndo: false };
  const map = createMap({
    settings: () => settings,
    state: () => state,
    actions: { undo() {}, ...actions },
    settingsView: (c) => renderSettings(c, settings, { save: () => map.render(), loadModels }),
  });
  const byText = (value) => find((e) => e.textContent === value);
  const control = (label) => byText(label)?.parentNode.children[1];
  return { body, find, byText, control, settings, state, map };
}

function change(control, value) {
  control.value = String(value);
  control.dispatchEvent(new Event('change'));
}

test('设置分类只显示当前页，切页保留输入，切换连接方式后留在 API 页', t => {
  const { map, find, control, byText } = setup(t);
  map.open('settings');
  const tabs = () => find(e => e.className === 'sg-settings-tabs').children;
  const visible = () => document.querySelectorAll('.sg-settings-group').filter(g => !g.hidden);
  assert.deepEqual(tabs().map(b => b.textContent), ['常规', 'API 连接', '剧情导演', '副本', '上下文', '世界书']);
  assert.equal(visible().length, 2);
  for (const tab of tabs().slice(1)) {
    tab.click();
    assert.equal(tab['aria-pressed'], 'true');
    assert.equal(visible().length, 1);
  }
  assert.ok([...visible()[0].descendants()].includes(byText('刷新提示词世界书')));
  tabs()[1].click();
  byText('新建配置').click();
  control('配置名称').value = '备用';
  tabs()[2].click();
  tabs()[1].click();
  assert.equal(control('配置名称').value, '备用');
  change(control('连接方式'), 'main');
  assert.equal(tabs()[1]['aria-pressed'], 'true');
  assert.ok([...visible()[0].descendants()].includes(control('连接方式')));
});

test('逻辑裁判预设下拉默认选择神谕，支持跟随酒馆、指定预设和关闭', (t) => {
  const { body, find } = installDOM(t);
  const settings = { ...DEFAULTS };
  const saved = [];
  const callbacks = {
    save: () => saved.push(settings.chatPreset),
    profiles: () => [],
    chatPresets: () => ({ current: '酒馆当前 A', names: ['酒馆当前 A', '另一份预设'] }),
  };
  const picker = () => find((e) => e.textContent === '聊天预设').parentNode.children[1];
  renderSettings(body, settings, callbacks);
  assert.equal(picker().value, chatPresets.ORACLE_PRESET);
  assert.ok(find(e => /风控拒答.*JSON.*不使用预设.*精简预设/.test(e.textContent)));
  assert.match(picker().children[0].textContent, /初心破限1\.2/);
  assert.match(picker().children[1].textContent, /酒馆当前 A/);
  assert.deepEqual(picker().children.map(option => option.value), ['@oracle', '@current', '', '酒馆当前 A', '另一份预设']);
  const previousDefault = DEFAULTS.chatPreset;
  try {
    DEFAULTS.chatPreset = '@current';
    renderSettings(body, settings, callbacks);
    assert.equal(picker().children[0].value, chatPresets.ORACLE_PRESET);
    assert.equal(picker().children[1].value, '@current');
  } finally {
    DEFAULTS.chatPreset = previousDefault;
  }
  change(picker(), '另一份预设');
  renderSettings(body, settings, callbacks);
  assert.equal(picker().value, '另一份预设');
  change(picker(), '');
  assert.deepEqual(saved, ['另一份预设', '']);
});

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
    extensionSettings: { storyGrid: { endings: 4 } },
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
  assert.equal(ctx.extensionSettings.storyGrid.endings, 4);
  body.append(wand);
  await handlers.ready();
  await handlers.ready();
  const shortcut = find((e) => e.id === 'sg-settings-entry');
  assert.deepEqual(wand.children, [shortcut]);
  assert.equal(shortcut.tagName, 'DIV');
  assert.equal(shortcut.className, 'list-group-item flex-container flexGap5 interactable');
  assert.equal(shortcut.role, 'button');
  assert.equal(shortcut.tabIndex, 0);
  assert.equal(shortcut.children[0].className, 'fa-solid fa-map');
  assert.equal(shortcut.children[0]['aria-hidden'], 'true');
  assert.equal(shortcut.children[1].textContent, '剧情棋盘设置');
  shortcut.click();
  assert.ok(byText('扩展设置'));
  const dialog = document.querySelector('#sg-board-modal[open]');
  dialog.close();
  for (const key of ['Enter', ' ']) {
    const event = new Event('keydown', { cancelable: true });
    event.key = key;
    shortcut.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(dialog.open, true);
    dialog.close();
  }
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

function saveNamedConfig(byText, control, action, name) {
  byText(action).click();
  control('配置名称').value = name;
  byText('保存配置').click();
}

test('多套 API 从原有独立连接开始，切换和重新挂载后分别使用自己的密钥及参数', async t => {
  const {find} = installDOM(t);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
    clearTimeout(notice.timer);
  });
  const legacy = {mode:'custom', url:'https://one.test/v1', key:'key-one', model:'one',
    temperature:0, tokens:222, timeout:34, customParams:'{"top_p":0.7}', chatPreset:''};
  let saved;
  const ctx = {chatId:'port', chat:[{}], extensionSettings:{storyGrid:{...legacy}},
    saveSettingsDebounced(){ saved=structuredClone(this.extensionSettings.storyGrid); },
    eventSource:{on(){}}, eventTypes:{}, setExtensionPrompt(){}};
  const start = () => mount({context:()=>ctx, director:{}}).map.open('settings');
  start();
  const byText = name => find(e=>e.textContent===name);
  const control = name => byText(name).parentNode.children[1];
  assert.equal(control('API 配置').value, '默认配置');
  assert.equal(control('API 地址').value, legacy.url);
  assert.equal(control('🔞 成人向内容').value, 'natural');
  assert.equal(ctx.extensionSettings.storyGrid.timeout, 34);
  assert.equal(control('通过酒馆后端转发请求').checked, false);
  assert.ok(byText('删除配置').disabled);
  saveNamedConfig(byText,control,'新建配置','  备用  ');
  assert.equal(saved.apiConfigName,'备用');
  assert.equal(saved.timeout, 600);
  for (const key of ['url','key','model','customParams','profile']) assert.equal(saved[key],'');
  change(control('API 地址'),'https://two.test/v1');
  change(control('API Key（保存在酒馆扩展设置中）'),'key-two');
  change(control('模型名'),'two');
  const relay = control('通过酒馆后端转发请求');
  relay.checked = true;
  relay.dispatchEvent(new Event('change'));
  change(control('温度'),1.2);
  change(control('最大输出 Token'),777);
  change(control('超时（秒）'),99);
  change(control('自定义请求参数（JSON）'),'{"top_p":0.5}');
  change(control('聊天预设'),'@current');
  change(control('结构与风格补充'),'这是全局设置');
  change(control('API 配置'),'默认配置');
  for (const [k,v] of Object.entries(legacy)) assert.equal(saved[k],v,k);
  assert.equal(saved.viaTavern, false);
  assert.equal(saved.notes,'这是全局设置');
  await requestJSON(ctx, saved, '裁判任务', async (url, init) => {
    assert.equal(String(url), 'https://one.test/v1/chat/completions');
    assert.equal(init.headers.Authorization, 'Bearer key-one');
    assert.doesNotMatch(init.body, /key-two|two\.test|savedApiConfigs/);
    const body = JSON.parse(init.body);
    assert.deepEqual([body.model, body.top_p, body.temperature, body.max_tokens], ['one', 0.7, 0, 222]);
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  });
  change(control('🔞 成人向内容'), 'off');
  ctx.extensionSettings.storyGrid=JSON.parse(JSON.stringify(saved));
  document.body.replaceChildren();
  start();
  assert.equal(control('🔞 成人向内容').value, 'off');
  change(control('API 配置'),'备用');
  assert.equal(saved.url,'https://two.test/v1');
  assert.equal(saved.key,'key-two');
  assert.equal(saved.model,'two');
  assert.equal(saved.customParams,'{"top_p":0.5}');
  assert.equal(saved.viaTavern, true);
  assert.equal(control('通过酒馆后端转发请求').checked, true);
  ctx.getRequestHeaders = () => ({'X-CSRF-Token':'session'});
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, '/api/backends/chat-completions/status');
    assert.deepEqual(opts.headers, ctx.getRequestHeaders());
    assert.equal(JSON.parse(opts.body).custom_url, saved.url);
    return Response.json({data:[{id:'via-host'}]});
  });
  byText('读取模型').click();
  await new Promise(setImmediate);
  assert.ok(byText('已读取 1 个模型'));
  assert.ok(byText('via-host'));
  const params = control('自定义请求参数（JSON）');
  params.value = '{"top_p":0.3}';
  params.dispatchEvent(new Event('input'));
  assert.equal(saved.customParams, params.value);
  params.value = '{';
  params.dispatchEvent(new Event('input'));
  assert.equal(saved.customParams, '{"top_p":0.3}');
  params.value = '{"top_p":0.9}';
  saved = null;
  byText('保存当前配置').click();
  assert.equal(saved.apiConfigName, '备用');
  assert.equal(saved.customParams, params.value);
  assert.equal(saved.viaTavern, true);
  assert.ok(byText('已提交保存 API 配置「备用」'));
  const previousSave = saved;
  control('自定义请求参数（JSON）').value = '{';
  byText('保存当前配置').click();
  assert.equal(saved, previousSave);
  assert.ok(byText('请先修正自定义请求参数（JSON）'));
  assert.deepEqual([saved.temperature,saved.tokens,saved.timeout,saved.chatPreset],[1.2,777,99,'@current']);
  assert.equal(control('API Key（保存在酒馆扩展设置中）').type,'password');
  assert.equal(control('API 配置').children.some(x=>x.textContent.includes('key-')),false);
});

test('API 配置复制、重命名、重名拦截、取消和确认删除，切换保留连接方式', t => {
  const {body,find}=installDOM(t);
  const s=structuredClone(DEFAULTS);
  const byText = name => find(e=>e.textContent===name);
  const control = name => byText(name).parentNode.children[1];
  renderSettings(body,s,{save(){},profiles:()=>[{id:'provider',name:'服务商'}]});
  const previous=globalThis.confirm;
  t.after(()=>{ globalThis.confirm=previous;clearTimeout(notice.timer); });
  change(control('连接方式'),'profile');
  change(control('连接配置'),'provider');
  saveNamedConfig(byText,control,'复制配置','副本');
  assert.equal(s.profile,'provider');
  change(control('连接方式'),'main');
  saveNamedConfig(byText,control,'重命名','默认配置');
  assert.equal(s.apiConfigName,'副本');
  control('配置名称').value='主连接';
  byText('保存配置').click();
  assert.equal(s.apiConfigName,'主连接');
  change(control('API 配置'),'默认配置');
  assert.equal(s.mode,'profile');
  assert.equal(control('连接配置').value,'provider');
  globalThis.confirm=()=>false;
  byText('删除配置').click();
  assert.equal(s.apiConfigName,'默认配置');
  globalThis.confirm=()=>true;
  byText('删除配置').click();
  assert.equal(s.apiConfigName,'主连接');
  assert.equal(s.mode,'main');
  assert.equal(control('API 配置').children.length,1);
  assert.ok(byText('删除配置').disabled);
});

test('API 配置切换中止旧模型列表，旧结果不写入新配置',async t=>{
  let resolve, signal;
  const {map,byText,control}=setup(t,(_,current)=>{
    signal=current;
    return new Promise(done=>{resolve=done;});
  });
  map.open('settings');
  saveNamedConfig(byText,control,'新建配置','备用');
  byText('读取模型').click();
  change(control('API 配置'),'默认配置');
  assert.ok(signal.aborted);
  resolve(['old-model']);
  await new Promise(setImmediate);
  assert.equal(byText('old-model'),undefined);
  assert.ok(control('可用模型').disabled);
});

test('切换酒馆转发中止在途的直连模型读取并丢弃旧结果', async t => {
  let resolve, signal;
  const {map, byText, control, settings} = setup(t, (_, current) => {
    signal = current;
    return new Promise(done => { resolve = done; });
  });
  map.open('settings');
  byText('读取模型').click();
  const toggle = control('通过酒馆后端转发请求');
  toggle.checked = true;
  toggle.dispatchEvent(new Event('change'));
  assert.ok(signal.aborted);
  resolve(['old-model']);
  await new Promise(setImmediate);
  assert.ok(control('可用模型').disabled);
  assert.equal(byText('old-model'), undefined);
  assert.equal(settings.viaTavern, true);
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

test('行动默认手动发送，改选只保留最后一条草稿与路线', (t) => {
  const { body, byText } = setup(t);
  t.after(() => clearTimeout(notice.timer));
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
  app.map.open('settings');
  const mode = byText('点击行动选项后').parentNode.children[1];
  assert.equal(mode.value, 'draft');
  app.map.close();
  app.choose(first);
  input.value += ' 我补充一句。';
  app.choose(second);
  assert.equal(input.value, first.actionPrompt + ' 我补充一句。');
  assert.equal(app.engine.selectedEdge(board, revision).id, first.id);
  assert.deepEqual(sent, []);
  app.choose(second);
  assert.equal(input.value, second.actionPrompt);
  assert.equal(document.activeElement, input);
  assert.equal(app.engine.selectedEdge(board, revision).id, second.id);
  assert.deepEqual(sent, []);
  send.click();
  assert.deepEqual(sent, [second.actionPrompt]);
  const card = (edge) => byText('❓ ' + edge.actionTitle).parentNode;
  card(second).click();
  assert.equal(sent.length, 1);
  byText('↗ 直接发送').click();
  assert.deepEqual(sent, [second.actionPrompt, first.actionPrompt]);

  ctx.extensionSettings.storyGrid.actionMode = 'send';
  app.render();
  byText('✏ 编辑').click();
  assert.equal(input.value, first.actionPrompt);
  assert.equal(sent.length, 2);
  card(second).click();
  assert.equal(sent.at(-1), second.actionPrompt);
  assert.equal(sent.length, 3);
});

test('自定义请求参数仅在独立接口显示，错误可修正且不覆盖已保存参数或误测旧值', t => {
  const { body, find } = installDOM(t);
  const settings = { ...DEFAULTS };
  const saved = [];
  let probes = 0;
  renderSettings(body, settings, {
    save: () => saved.push(settings.customParams), profiles: () => [], test: () => { probes++; },
  });
  const byText = text => find(e => e.textContent === text);
  const mode = value => change(byText('连接方式').parentNode.children[1], value);
  const input = () => byText('自定义请求参数（JSON）')?.parentNode.children[1];
  assert.equal(input(), undefined);
  mode('custom');
  assert.equal(input().tagName, 'TEXTAREA');
  assert.equal(input().value, '');
  const valid = '{"top_p":0.75}';
  change(input(), '  ' + valid + '  ');
  assert.equal(saved.at(-1), valid);
  const count = saved.length;
  for (const invalid of ['[', '{"stream":true}']) {
    change(input(), invalid);
    assert.equal(input().value, invalid);
    assert.equal(input()['aria-invalid'], 'true');
    assert.equal(settings.customParams, valid);
    assert.equal(saved.length, count);
    byText('测试连接').click();
    assert.equal(probes, 0);
  }
  change(input(), valid);
  assert.equal(input()['aria-invalid'], 'false');
  mode('profile');
  assert.equal(input(), undefined);
  mode('custom');
  assert.equal(input().value, valid);
  change(input(), '   ');
  assert.equal(saved.at(-1), '');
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
  assert.ok(find((e) => e['aria-label'] === '隐藏格 · 未解锁 · ???'));

  board.nodes.dock.status = 'completed';
  board.currentNodeId = 'inn';
  board.nodes.inn.status = 'current';
  Object.assign(board.nodes.cove, { status: 'available', hydrated: true });
  map.render();

  const card = () => find((e) => e.dataset.nodeId === 'cove');
  const intel = () => find((e) => e.className === 'sg-intel');
  assert.equal(card().children[1].textContent, '???');
  assert.equal(card().dataset.locked, 'true');
  card().click();
  assert.equal(intel().children[0].textContent, '未解锁');
  assert.equal(intel().children[2].textContent, '解锁条件尚未达成。');

  board.flags.push({ id: 'key', kind: 'hidden_key', text: '铜钥匙' });
  map.render();
  assert.equal(card().children[1].textContent, '终点3');
  assert.equal(card().dataset.locked, 'false');
  assert.equal(intel().children[0].textContent, '可前往');
  assert.equal(intel().children[2].textContent, '抵达后揭晓结局。');
});

test('未抵达终点不在大图、小图和点击详情泄露预设标题与结局', (t) => {
  const { map, find, state } = setup(t);
  const b = state.board;
  b.nodes.dock.status = 'completed';
  b.currentNodeId = 'inn';
  b.nodes.inn.status = 'current';
  b.flags.push({ id: 'key', kind: 'hidden_key', text: '铜钥匙' });
  const text = scope => [scope, ...scope.descendants()]
    .flatMap(e => [e.textContent, e.title, e['aria-label']]).filter(Boolean).join('\n');
  const spoilers = {
    title: '终局秘密标题：船主其实是叛徒',
    situation: '终局秘密局势：全城将在黎明沉没',
    recap: '终局秘密回顾：玩家最终牺牲自己',
    script: '终局秘密剧本：揭露幕后主使身份',
    goal: '终局秘密目标：交出唯一的逃生船票',
    entryModifier: '终局秘密入场：守卫将背叛玩家',
  };
  const inspectSafe = (scope, context) => {
    const rendered = text(scope);
    for (const spoiler of Object.values(spoilers)) assert.ok(!rendered.includes(spoiler), context + ': ' + spoiler);
  };
  for (const [id, title] of [['beacon', '终点2'], ['cove', '终点3']]) {
    const n = b.nodes[id];
    for (const status of ['fog', 'available', 'missed']) for (const hydrated of [false, true]) {
      Object.assign(n, spoilers, { status, hydrated, revealed: true });
      if (id === 'cove') n.unlockHint = '线索齐备后可以沿隐藏航道抵达。';
      const original = structuredClone(n);
      const context = `${id}/${status}/hydrated=${hydrated}`;
      map.open();
      const modal = find(e => e.id === 'sg-board-modal');
      const card = [...modal.descendants()].find(e => e.dataset.nodeId === id);
      assert.equal(card.children[1].textContent, title, context);
      inspectSafe(card, context + '/map');
      card.click();
      const detail = [...modal.descendants()].find(e => e.className === 'sg-intel');
      inspectSafe(detail, context + '/intel');
      assert.ok(text(detail).includes('抵达后揭晓结局。'), context);
      if (status === 'available') assert.ok(text(detail).includes('填入此路线草稿'), '合法的终点路线仍可选择');
      if (id === 'cove') assert.ok(text(detail).includes(n.unlockHint), '保留解锁线索');
      map.close();
      const floating = find(e => e.id === 'sg-float-map');
      const smallCard = [...floating.descendants()].find(e => e.dataset.nodeId === id);
      inspectSafe(smallCard, context + '/floating');
      assert.ok(smallCard.title.includes(title), context);
      assert.deepEqual(n, original, '展示保护不能改写导演或存档中的结局内容');
    }
  }
});

test('终点实际抵达后展示真实标题与回顾，隐藏未解锁时仍保留线索提示', (t) => {
  const { map, find, state } = setup(t);
  const b = state.board;
  const text = scope => [scope, ...scope.descendants()]
    .flatMap(e => [e.textContent, e.title, e['aria-label']]).filter(Boolean).join('\n');
  const hidden = b.nodes.cove;
  Object.assign(hidden, { hydrated: true, recap: '尚未发生的秘密结局回顾', unlockHint: '寻找铜钥匙。' });
  map.open();
  find(e => e.dataset.nodeId === 'cove').click();
  let intel = find(e => e.className === 'sg-intel');
  assert.ok(text(intel).includes('解锁条件尚未达成。'));
  assert.ok(text(intel).includes('寻找铜钥匙。'));
  assert.ok(!text(intel).includes(hidden.recap));
  for (const id of ['beacon', 'cove']) for (const status of ['current', 'completed']) {
    const n = b.nodes[id];
    b.nodes[b.currentNodeId].status = 'completed';
    b.currentNodeId = status === 'current' ? id : 'inn';
    b.nodes[b.currentNodeId].status = 'current';
    Object.assign(n, { status, hydrated: true, recap: '这次抵达终点后的回顾。',
      script: '已经抵达后可读的终点剧本。', goal: '终点已发生的目标。' });
    map.open();
    const modal = find(e => e.id === 'sg-board-modal');
    const card = [...modal.descendants()].find(e => e.dataset.nodeId === id);
    assert.equal(card.children[1].textContent, n.title);
    assert.ok(card.title.includes(n.title));
    assert.ok(card['aria-label'].includes(n.title));
    card.click();
    intel = [...modal.descendants()].find(e => e.className === 'sg-intel');
    assert.ok(text(intel).includes(n.recap));
    if (status === 'current') {
      assert.ok(text(intel).includes(n.script));
      assert.ok(text(intel).includes(n.goal));
    }
    map.close();
    const floating = find(e => e.id === 'sg-float-map');
    assert.ok([...floating.descendants()].find(e => e.dataset.nodeId === id).title.includes(n.title));
  }
});

test('设置与开局均提供三种列宽，终点数量可独立选择', (t) => {
  const { map, control, settings } = setup(t);
  map.open('settings');
  assert.equal(settings.tokens, 0);
  assert.equal(settings.chars, 30000);
  const values = (label) => control(label).children.map((option) => option.value);
  const layers = ['short', 'medium', 'long', ...Array.from({ length: 17 }, (_, i) => String(i + 4))];
  const layerSetting = control('默认总层数（含起点）');
  assert.equal(layerSetting.value, 'medium');
  assert.deepEqual(values('默认总层数（含起点）'), layers);
  assert.deepEqual(layerSetting.children.slice(0, 3).map((e) => e.textContent), [
    'AI 短篇（4–7 层）', 'AI 中篇（7–10 层）', 'AI 长篇（10–20 层）',
  ]);
  assert.deepEqual(values('默认自动生成每层上限'), ['5', '6', '7']);
  assert.equal(Number(control('默认自动生成每层上限').value), 5);
  change(layerSetting, 'long');
  assert.equal(settings.layers, 'long');
  change(layerSetting, 20);
  assert.equal(settings.layers, 20);
  change(control('默认终点数'), 4);
  change(control('默认自动生成每层上限'), 7);
  assert.equal(settings.maxPerLayer, 7);
  assert.equal(settings.endings, 4);
  assert.deepEqual(values('默认终点数'), ['0', '2', '3', '4']);
  assert.deepEqual(control('默认终点数').children.map(e => e.textContent), [
    '自动（2–4 个）', '2 个终点（无隐藏）', '3 个终点（含 1 隐藏）', '4 个终点（含 1 隐藏）',
  ]);
  map.start();
  assert.deepEqual(values('副本层数'), layers);
  assert.equal(Number(control('副本层数').value), 20);
  assert.equal(Number(control('自动生成每层上限').value), 7);
  assert.equal(Number(control('终点数量').value), 4);
  change(control('终点数量'), 2);
  change(control('自动生成每层上限'), 5);
  assert.deepEqual(values('终点数量'), ['0', '2', '3', '4']);
  assert.equal(control('终点数量').value, '2');
});

test('关闭成人向后九种常规题材与自定义题材可选，自定义规则随题材显示并保留，格子提示词按题材编辑和恢复', (t) => {
  const { map, control, byText, settings } = setup(t);
  settings.adultMode = 'off';
  settings.genreTemplates = { adventure: { story: '冒险剧情词', crisis: '冒险危机词' } };
  map.open('settings');
  const genre = control('默认故事类型'), type = control('格子类型'), editor = control('类型导演提示词');
  assert.deepEqual(genre.children.map((e) => e.value), [
    'adventure', 'romance', 'mystery', 'daily', 'intrigue', 'angst', 'thriller', 'survival', 'growth', 'custom',
  ]);
  assert.equal(genre.value, 'adventure');
  assert.equal(editor.value, settings.genreTemplates.adventure.story);
  assert.equal(control('自定义题材说明与禁忌'), undefined);
  change(genre, 'custom');
  change(control('自定义题材说明与禁忌'), '仅用舞台排练推进');
  change(genre, 'romance');
  assert.equal(control('自定义题材说明与禁忌'), undefined);
  assert.equal(type.children.length, 9);
  assert.equal(type.children.find(e => e.value === 'coop').textContent, '💎 羁绊格');
  assert.equal(type.children.find((e) => e.value === 'crisis').textContent, '💔 摩擦格');
  assert.equal(editor.value, getDefaultTemplate('story', 'romance'));
  change(editor, '恋爱升温词');
  change(type, 'crisis');
  change(editor, '恋爱摩擦词');
  assert.deepEqual(settings.genreTemplates.romance, { story: '恋爱升温词', crisis: '恋爱摩擦词' });
  byText('恢复此类型默认词').click();
  assert.equal(editor.value, getDefaultTemplate('crisis', 'romance'));
  assert.equal(settings.genreTemplates.romance.story, '恋爱升温词');
  change(genre, 'adventure');
  assert.equal(editor.value, '冒险危机词');
  change(editor, '新冒险危机词');
  byText('恢复此类型默认词').click();
  assert.equal(editor.value, getDefaultTemplate('crisis', 'adventure'));
  assert.equal(settings.genreTemplates.adventure.story, '冒险剧情词');
  change(genre, 'romance');
  byText('恢复此题材全部格子默认词').click();
  change(type, 'story');
  assert.equal(editor.value, getDefaultTemplate('story', 'romance'));
  change(genre, 'adventure');
  assert.equal(editor.value, '冒险剧情词');
  change(genre, 'custom');
  assert.equal(control('自定义题材说明与禁忌').value, '仅用舞台排练推进');
});

test('导演词删空或只留空白立即恢复所选题材默认词', (t) => {
  const { map, control, settings } = setup(t);
  settings.genreTemplates = { adventure: { story: '冒险剧情词' } };
  map.open('settings');
  const genre = control('默认故事类型'), editor = control('类型导演提示词');
  change(genre, 'romance');
  change(editor, '  新词  ');
  assert.equal(settings.genreTemplates.romance.story, '新词');
  assert.equal(editor.value, '新词');
  change(editor, '  \n  ');
  assert.equal(Object.hasOwn(settings.genreTemplates.romance, 'story'), false);
  assert.equal(editor.value, getDefaultTemplate('story', 'romance'));
  assert.equal(settings.genreTemplates.adventure.story, '冒险剧情词');
  change(genre, 'adventure');
  change(editor, '新冒险词');
  change(editor, '');
  assert.equal(Object.hasOwn(settings.genreTemplates.adventure, 'story'), false);
  assert.equal(editor.value, getDefaultTemplate('story', 'adventure'));
});

test('棋盘标出本章题材，自定义说明只展示在本章世界记录中', (t) => {
  const { map, find, state, settings, byText } = setup(t);
  settings.genre = 'romance';
  state.board.genre = 'custom';
  state.board.genreRule = '只描写园艺';
  const label = () => find(e => e.className === 'sg-header').children[0].children[0].textContent;
  map.open('map');
  assert.equal(label(), '剧情棋盘 · ✍️ 自定义题材');
  assert.equal(byText('自定义题材 · 只描写园艺').parentNode.tagName, 'DETAILS');
  map.open('settings');
  assert.equal(label(), '剧情棋盘');
  state.board.genre = 'adventure';
  map.open('map');
  assert.equal(label(), '剧情棋盘 · 🗡️ 冒险探索');
  assert.equal(byText('自定义题材 · 只描写园艺'), undefined);
});


test('手动开局与预设显示高 OOC 提醒，番外开关默认开启、允许关闭且不会串入普通题材', async t => {
  const started=[];
  const {map,control,find,byText}=setup(t,undefined,{start:async o=>started.push(o)});
  map.open('settings');
  change(control('🔞 成人向内容'),'focus');
  change(control('默认故事类型'),'chemistry');
  assert.ok(find(e=>e.textContent?.includes('特殊成人题材') && !e.hidden));
  map.start();
  assert.equal(control('番外模式').checked,true);
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(started[0].sideStory,true);
  map.start();
  change(control('故事类型'),'reverie');
  assert.ok(find(e=>e.textContent?.includes('物化审美') && !e.hidden));
  control('番外模式').checked=false;
  control('番外模式').dispatchEvent(new Event('change'));
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(started[1].sideStory,false);
  map.start();
  change(control('故事类型'),'daily');
  assert.equal(control('番外模式').parentNode.parentNode.hidden,true);
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(started[2].sideStory,undefined);
});

test('推荐切换到高 OOC 题材时有提示，已结束的番外保留报告但不提供跨章遗留', async t => {
  const starts=[];
  const {map,control,byText,find,settings,state}=setup(t,undefined,{
    recommend:async()=>sampleDirections('daily').map((r,i)=>i===1?{...r,genre:'reverie'}:r),
    start:async o=>starts.push(o),
  });
  settings.adultMode='focus';
  Object.assign(state.board,{genre:'reverie',sideStory:true,adultMode:'focus',status:'completed',outcome:endingOutcome()});
  assert.equal(chapterCarryOver(state.board),null);
  map.open('map');
  assert.ok(byText('开启下一章新副本'));
  map.start();
  await nextTick();
  assert.ok(!control('继承上一章结局与未解遗留'));
  const panel=control('番外模式').parentNode.parentNode;
  assert.equal(panel.hidden,true);
  byText('空船疑云1').parentNode.click();
  assert.equal(panel.hidden,false);
  assert.ok(find(e=>e.textContent?.includes('明显 OOC') && !e.hidden));
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(starts[0].sideStory,true);
  assert.equal(starts[0].carryOver,undefined);
});

test('成人向默认自然发展，四种题材可选，开局临时关闭不修改默认偏好', async t => {
  const starts = [];
  const { map, control, byText, settings } = setup(t, undefined, {
    start: async options => starts.push(options),
  });
  map.open('settings');
  const mode = control('🔞 成人向内容'), genre = control('默认故事类型');
  assert.equal(mode.value, 'natural');
  assert.equal(settings.timeout, 600);
  assert.deepEqual(genre.children.slice(-5, -1).map(o => o.value), ['desire', 'secret', 'chemistry', 'reverie']);
  change(genre, 'secret');
  assert.equal(control('类型导演提示词').value, getDefaultTemplate('story', 'secret'));
  map.start();
  assert.equal(control('故事类型').value, 'secret');
  change(control('🔞 成人向内容'), 'off');
  assert.equal(control('故事类型').value, 'romance');
  assert.equal(control('故事类型').children.length, 10);
  byText('生成棋盘').click();
  await new Promise(setImmediate);
  assert.equal(starts[0].adultMode, 'off');
  assert.equal(settings.genre, 'secret');
  assert.equal(settings.adultMode, 'natural');
  map.start();
  change(control('故事类型'), 'intrigue');
  change(control('🔞 成人向内容'), 'focus');
  byText('生成棋盘').click();
  assert.equal(starts[1].genre, 'intrigue');
  assert.equal(starts[1].adultMode, 'focus');
});

test('新章节继承全局题材，临时题材、自定义规则和尺寸只提交到本次开局', async (t) => {
  const started = [];
  const { map, control, byText, settings } = setup(t, undefined, {
    start: async (options) => started.push(options),
  });
  Object.assign(settings, { genre: 'daily', customGenreRule: '旧时的舞台剧', layers: 'short' });
  map.start();
  assert.equal(control('故事类型').value, 'daily');
  assert.equal(control('自定义题材说明与禁忌'), undefined);
  change(control('故事类型'), 'custom');
  assert.equal(control('自定义题材说明与禁忌').value, '旧时的舞台剧');
  change(control('自定义题材说明与禁忌'), '  排练侦探剧  ');
  change(control('主题偏好（可留空）'), '演员休息室');
  change(control('副本层数'), 17);
  change(control('自动生成每层上限'), 6);
  change(control('终点数量'), 4);
  byText('生成棋盘').click();
  await new Promise(setImmediate);
  assert.deepEqual(started[0], {
    genre: 'custom', adultMode: 'natural', genreRule: '排练侦探剧', theme: '演员休息室', layers: 17, maxPerLayer: 6, endings: '4',
  });
  map.start();
  assert.equal(control('故事类型').value, 'daily');
  assert.equal(control('副本层数').value, 'short');
  change(control('故事类型'), 'custom');
  assert.equal(control('自定义题材说明与禁忌').value, '旧时的舞台剧');
  change(control('故事类型'), 'mystery');
  assert.equal(control('自定义题材说明与禁忌'), undefined);
  byText('生成棋盘').click();
  await new Promise(setImmediate);
  assert.equal(started[1].genreRule, GENRES.mystery.rule);
  assert.equal(started[1].layers, 'short');
  assert.equal(started[1].maxPerLayer, 5);
});

test('切换聊天时大图、小图、药丸和行动栏使用各自棋盘的题材', (t) => {
  const { map, find, byText, state, body, settings } = setup(t);
  const adventure = state.board;
  const love = structuredClone(adventure);
  love.genre = 'romance';
  settings.genre = 'intrigue';
  for (const board of [love, adventure, love]) {
    state.board = board;
    const [storyIcon] = getNodeMeta('story', board.genre);
    const [icon, name, color] = getNodeMeta('crisis', board.genre);
    map.render();
    const compact = find((e) => e['aria-label'] === name + ' · 可前往 · 钟楼守卫');
    assert.equal(compact.children[0].textContent, icon);
    assert.equal(compact.style['--sg-type'], color);
    assert.ok(find((e) => e.id === 'sg-floating-pill').textContent.endsWith(storyIcon + ' 雾港来信'));
    map.open();
    assert.equal(byText('钟楼守卫').parentNode.style['--sg-type'], color);
    map.close();
    renderChoices({ after: (bar) => body.append(bar) }, board, {
      selection: board.edges[0], clearSelection() {}, refresh() {},
    });
    assert.ok(byText(icon + ' 叩响钟楼'));
    assert.ok(byText('已锁定路线：' + icon + ' 叩响钟楼'));
    assert.ok(byText(getFlavorMeta('aggressive', board.genre) + '路线'));
    assert.equal(byText(board === love ? '强攻路线' : '直球路线'), undefined);
  }
});

test('可从魔棒设置隐藏和恢复悬浮按钮，保存后重新挂载仍生效', (t) => {
  const { body, find } = installDOM(t);
  const menu = new Element('div');
  menu.id = 'extensionsMenu';
  body.append(menu);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = (callback) => { callback(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const savedSettings = {};
  const ctx = {
    chatId: 'port', chat: [{}], extensionSettings: {},
    saveSettingsDebounced() { Object.assign(savedSettings, this.extensionSettings.storyGrid); },
  };
  append(ctx.chat[0], { id: 'a', kind: 'start', board: fixture() });
  t.after(() => { delete globalThis.storyGridInterceptor; });
  mount({ context: () => ctx });
  const pill = find(e => e.id === 'sg-floating-pill');
  const map = find(e => e.id === 'sg-float-map');
  const shortcut = find(e => e.id === 'sg-settings-entry');
  assert.equal(pill.hidden, false);
  shortcut.click();
  const fog = find(e => e.textContent === '显示迷雾格标题').parentNode.children[1];
  assert.equal(fog.checked, false);
  fog.checked = true;
  fog.dispatchEvent(new Event('change'));
  assert.equal(savedSettings.showFogTitles, true);
  const toggle = find(e => e.textContent === '隐藏悬浮按钮').parentNode.children[1];
  assert.equal(toggle.checked, false);
  for (const hidden of [true, false, true]) {
    toggle.checked = hidden;
    toggle.dispatchEvent(new Event('change'));
    assert.equal(pill.hidden, hidden);
    assert.equal(savedSettings.hideFloatingPill, hidden);
  }
  document.querySelector('#sg-board-modal[open]').close();
  assert.equal(map.hidden, false);
  menu.replaceChildren(); // 模拟刷新后重新创建魔棒入口，避免沿用旧弹窗的点击回调。
  body.replaceChildren(menu);
  ctx.extensionSettings.storyGrid = savedSettings;
  mount({ context: () => ctx });
  assert.equal(find(e => e.id === 'sg-floating-pill').hidden, true);
  find(e => e.id === 'sg-settings-entry').click();
  assert.equal(find(e => e.textContent === '显示迷雾格标题').parentNode.children[1].checked, true);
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
  byText('钟楼守卫').parentNode.click();
  assert.ok(byText('填入此路线草稿'));
  settings.actionMode = 'send';
  map.render();
  assert.ok(byText('从此路线出发'));
});

test('迷雾格标题开关只影响主地图，保留未知格、终点遮蔽与存档原状', t => {
  const { map, state, find, control, settings } = setup(t);
  const { nodes } = state.board;
  nodes.gate.title = '暮色中的钟楼';
  nodes.inn.title = '迷雾中的休整格';
  Object.assign(nodes.ridge, { type: 'mystery', title: '隐秘仓库', revealed: false });
  const original = structuredClone(state.board);
  for (const enabled of [true, false]) {
    map.open('settings');
    const toggle = control('显示迷雾格标题');
    assert.equal(toggle.checked, !enabled);
    toggle.checked = enabled;
    toggle.dispatchEvent(new Event('change'));
    assert.equal(settings.showFogTitles, enabled);
    map.close();
    const mini = find(e => e.id === 'sg-float-map');
    assert.ok(![...mini.descendants()].some(e => e.className === 'sg-node-title'));
    map.open();
    const all = [...find(e => e.id === 'sg-board-modal').descendants()];
    const title = id => all.find(e => e.dataset.nodeId === id).children[1]?.textContent;
    assert.equal(title('gate'), enabled ? nodes.gate.title : undefined);
    assert.equal(title('inn'), enabled ? nodes.inn.title : undefined);
    assert.equal(title('ridge'), enabled ? '???' : undefined);
    assert.equal(title('cove'), '???');
    assert.equal(title('beacon'), '终点2');
    assert.equal(title('watch'), nodes.watch.title);
    assert.deepEqual(state.board, original);
    map.close();
  }
});

test('点击未填活的远景地标显示编剧标题，局势仍在迷雾中', (t) => {
  const { map, state, find } = setup(t);
  state.board.nodes.gate.title = '暮色中的钟楼';
  map.open();
  const modal = find(e => e.id === 'sg-board-modal');
  const badge = [...modal.descendants()].find(e => e.dataset.nodeId === 'gate');
  assert.equal(badge.children.length, 1);
  badge.click();
  const intel = [...modal.descendants()].find(e => e.className === 'sg-intel');
  assert.ok(intel.children.some(e => e.textContent?.includes('暮色中的钟楼')));
  assert.ok(intel.children.some(e => e.textContent === '仅能辨认远处的轮廓。'));
});

test('相同轨道定位大小地图和贝塞尔中心，进度及终点保留短标题', (t) => {
  const { map, find, state, body } = setup(t);
  const checkChart = (scope, overview) => {
    const all = [...scope.descendants()];
    const cards = new Map(all.filter(e => e.className === 'sg-node').map(e => [e.dataset.nodeId, e]));
    const coords = id => {
      const { top, left } = cards.get(id).style;
      return [parseFloat(left), parseFloat(top)];
    };
    const board = state.board;
    const cols = Math.max(board.maxPerLayer, ...Object.values(board.nodes).map(n => n.col + 1));
    for (const n of Object.values(board.nodes)) {
      const center = (n.col + 0.5) * 100 / cols;
      assert.ok(Math.abs(center - coords(n.id)[0]) <= 6 / cols + 1e-8);
      if (n.layer === 0 || n.type === 'ending') assert.equal(coords(n.id)[0], center);
      const card = cards.get(n.id);
      const hasTitle = !overview && (['available', 'current'].includes(n.status) || n.type === 'ending');
      assert.equal(card.children.length, hasTitle ? 2 : 1);
    }
    const plane = all.find(e => e.className === 'sg-plane');
    const svg = all.find(e => e.tagName === 'SVG');
    assert.equal(svg.parentNode, cards.get(board.currentNodeId).parentNode);
    const labels = all.filter(e => e.className === 'sg-layer-label');
    const last = Math.max(...Object.values(board.nodes).map(n => n.layer));
    const top = coords(board.endingNodeIds[0])[1], bottom = coords(board.currentNodeId)[1];
    if (overview) {
      assert.equal(labels.length, 0);
      assert.equal(top, 15);
      assert.equal(parseFloat(plane.style.height) - bottom, 15);
    } else {
      assert.notEqual(svg.parentNode, plane);
      assert.ok(top >= 64 && parseFloat(plane.style.height) - bottom >= 64);
      assert.equal(labels.length, last + 1);
      assert.ok(labels.every(e => e.parentNode === plane));
      assert.equal(parseFloat(labels[0].style.top), bottom);
      assert.equal(parseFloat(labels[last].style.top), top);
    }
    const curves = all.filter(e => e.tagName === 'PATH').map(e => e.d);
    for (const edge of board.edges) {
      const [fromX, fromY] = coords(edge.from), [toX, toY] = coords(edge.to);
      assert.ok(toY < fromY);
      assert.ok(curves.some(curve => {
        const [ax, ay, bx, by, cx, cy, dx, dy] = curve.match(/-?[\d.]+/g).map(Number);
        return Math.abs(ax - fromX * cols) < 1e-8 && ay === fromY && bx === ax && by === cy &&
          Math.abs(dx - toX * cols) < 1e-8 && dy === toY && cx === dx;
      }), edge.id);
    }
    return coords('watch');
  };
  map.render();
  checkChart(find(e => e.id === 'sg-float-map'), true);
  map.open();
  const modal = find(e => e.id === 'sg-board-modal');
  const pos = checkChart(modal, false);
  map.render();
  assert.deepEqual(checkChart(modal, false), pos);
  const gate = find(e => e.dataset.nodeId === 'gate');
  gate.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType: 'mouse' }));
  assert.equal(gate.dataset.selected, 'true');
  assert.ok([...body.descendants()].some(e => e.className === 'sg-intel'));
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
  const mode = byText('裁判运行模式').parentNode.children[1];
  assert.equal(mode.value, 'smart');
  for (const value of ['minimal', 'precise', 'smart']) {
    mode.value = value;
    mode.dispatchEvent(new Event('change'));
    assert.equal(settings.judgeMode, value);
    assert.equal(settings.postTurn, value !== 'minimal');
  }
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
  map.open();
  byText('手动开启新副本').click();
  assert.ok(!byText('手动开启新副本'), '新副本表单不应显示重复入口');
  assert.ok(byText('生成棋盘'));
  const next = themeField();
  next.value = '保留文本';
  map.render();
  assert.equal(themeField(), next);
  assert.equal(next.value, '保留文本');
  byText('取消并返回路线图').click();
  assert.equal(themeField(), undefined);
  assert.ok(find((e) => e.className === 'sg-map-scroll'));
  assert.ok(byText('手动开启新副本'));
});

test('开局推演跨页面保留，明确取消和后续请求互不串扰', async (t) => {
  function pendingChapter(t, { board = true, recommend = false, recommendWork } = {}) {
    const { find } = installDOM(t);
    const byText = text => find(e => e.textContent === text);
    const control = label => byText(label)?.parentNode.children[1];
    const documentEvents = new EventTarget();
    document.addEventListener = documentEvents.addEventListener.bind(documentEvents);
    document.dispatchEvent = documentEvents.dispatchEvent.bind(documentEvents);
    document.defaultView = new EventTarget();
    globalThis.requestAnimationFrame = callback => { callback(); return 1; };
    globalThis.cancelAnimationFrame = () => {};
    t.after(() => {
      delete globalThis.requestAnimationFrame;
      delete globalThis.cancelAnimationFrame;
      delete globalThis.storyGridInterceptor;
      clearTimeout(notice.timer);
    });
    const anchor = { mes: '港口的第一楼。' };
    if (board) append(anchor, { id: 'first', kind: 'start', board: fixture() });
    let saves = 0, recommendations = 0;
    const events = {};
    const listeners = {};
    const ctx = {
      chatId: 'port', chat: [anchor], extensionSettings: { storyGrid: { recommendChapters: recommend } },
      eventTypes: { CHAT_CHANGED: 'switch' },
      eventSource: { on: (name, callback) => {
        (listeners[name] ??= []).push(callback);
        events[name] = (...args) => listeners[name].forEach(fn => fn(...args));
      } },
      saveChat: async () => { saves++; }, setExtensionPrompt() {},
    };
    const pending = [];
    const app = mount({ context: () => ctx, director: {
      start: (options, signal) => new Promise((resolve, reject) => pending.push({ options, signal, resolve, reject })),
      recommend: async (options, signal) => {
        recommendations++;
        return recommendWork ? recommendWork(options, signal) : sampleDirections(options.baseGenre);
      },
    } });
    const begin = () => { app.map.start(); byText('生成棋盘').click(); };
    const complete = (index, id) => pending[index].resolve({ ...fixture(), id });
    return { app, ctx, anchor, pending, events, byText, control, find, begin, complete,
      saves: () => saves, recommendations: () => recommendations };
  }

  await t.test('取消并返回保留原棋盘和操作记录', async t => {
    const h = pendingChapter(t);
    h.begin();
    h.byText('取消并返回路线图').click();
    assert.ok(h.find(e => e.className === 'sg-map-scroll'));
    h.complete(0, 'cancelled');
    await nextTick();
    assert.equal(replay(h.ctx.chat).board.id, 'harbor');
    assert.equal(metadata(h.anchor).ops.length, 1);
    assert.equal(h.saves(), 0);
    assert.equal(h.pending[0].signal.aborted, true);
    assert.equal(h.find(e => e.id === 'sg-notice'), undefined);
  });

  await t.test('保存被拒绝后回滚本次开局，保留同时写入的元数据并可重试', async t => {
    const h = pendingChapter(t);
    const save = h.ctx.saveChat;
    h.ctx.saveChat = async () => {
      writeMetadata(h.anchor, { note: '同时写入的备注' });
      throw new Error('写盘失败');
    };
    const first = h.app.manual('start', {});
    h.complete(0, 'unsaved');
    await assert.rejects(first, /写盘失败/);
    assert.equal(replay(h.ctx.chat).board.id, 'harbor');
    assert.deepEqual(metadata(h.anchor).ops.map(op => op.id), ['first']);
    assert.equal(metadata(h.anchor).note, '同时写入的备注');
    h.ctx.saveChat = save;
    const retry = h.app.manual('start', {});
    h.complete(1, 'accepted');
    await retry;
    assert.equal(replay(h.ctx.chat).board.id, 'accepted');
    assert.equal(metadata(h.anchor).ops.length, 2);
  });

  for (const group of [false, true]) {
    await t.test('酒馆静默保存失败后核对原存档和 Swipe：' + (group ? '群聊' : '角色'), async t => {
      const h = pendingChapter(t);
      h.anchor.swipe_id = 0;
      append(h.anchor, { id: 'original', kind: 'start', board: fixture() });
      h.ctx.characterId = 0;
      h.ctx.characters = [{ name: '守卫', avatar: 'guard.png' }];
      h.ctx.getRequestHeaders = () => ({});
      if (group) h.ctx.groupId = 'team';
      const disk = structuredClone(h.ctx.chat);
      t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, group ? '/api/chats/group/get' : '/api/chats/get');
        assert.deepEqual(JSON.parse(options.body), group ? { id: 'port' } :
          { ch_name: '守卫', file_name: 'port', avatar_url: 'guard.png' });
        return Response.json([{ chat_metadata: {} }, ...disk]);
      });
      h.ctx.saveChat = () => {
        h.anchor.swipe_id = 1;
        writeMetadata(h.anchor, { note: '另一条回复' });
      };
      const first = h.app.manual('start', {});
      h.complete(0, 'unsaved');
      await assert.rejects(first, /未写入/);
      assert.equal(metadata(h.anchor).note, '另一条回复');
      h.anchor.swipe_id = 0;
      assert.deepEqual(metadata(h.anchor).ops.map(op => op.id), ['first', 'original']);
      h.ctx.saveChat = () => { disk[0] = structuredClone(h.anchor); };
      const retry = h.app.manual('start', {});
      h.complete(1, 'accepted');
      await retry;
      assert.equal(replay(disk).board.id, 'accepted');
    });
  }

  for (const failure of ['HTTP 500', '网络异常', '无效 JSON', '非数组', '超时']) {
    await t.test('核对' + failure + '保留内存操作并释放操作锁', async t => {
      const h = pendingChapter(t);
      Object.assign(h.ctx, { characterId: 0, characters: [{ name: '守卫', avatar: 'guard.png' }], getRequestHeaders: () => ({}) });
      let started;
      const reading = new Promise(resolve => { started = resolve; });
      let readSignal;
      const read = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
        readSignal = signal;
        started();
        if (failure === 'HTTP 500') return new Response(null, { status: 500 });
        if (failure === '网络异常') throw new Error('断线');
        if (failure === '无效 JSON') return new Response('{');
        if (failure === '非数组') return Response.json({});
        return { ok: true, json: () => new Promise(() => {}) };
      });
      if (failure === '超时') t.mock.timers.enable({ apis: ['setTimeout'] });
      const first = h.app.manual('start', {});
      h.complete(0, 'unverified');
      await reading;
      if (failure === '超时') t.mock.timers.tick(10000);
      await assert.rejects(first, { message: '无法确认棋盘已保存，请刷新聊天核对', unverified: true });
      assert.equal(readSignal.aborted, failure === '超时');
      assert.equal(replay(h.ctx.chat).board.id, 'unverified');
      assert.equal(metadata(h.anchor).ops.length, 2);
      read.mock.mockImplementation(async () => Response.json([{ user_name: '玩家', character_name: '守卫' }, ...h.ctx.chat]));
      const next = h.app.manual('start', {});
      h.complete(1, 'confirmed');
      await next;
      assert.equal(replay(h.ctx.chat).board.id, 'confirmed');
    });
  }

  await t.test('关闭、Escape、切面板和重复进入均保留同一次推演', async t => {
    for (const leave of ['close', 'escape', 'map', 'settings', 'repeat']) {
      await t.test(leave, async t => {
        const h = pendingChapter(t);
        h.app.map.start();
        const theme = h.control('主题偏好（可留空）');
        theme.value = '保留切页前的主题';
        change(h.control('副本层数'), 'long');
        change(h.control('自动生成每层上限'), 7);
        h.byText('生成棋盘').click();
        if (leave === 'close') h.app.map.close();
        if (leave === 'escape') {
          const modal = h.find(e => e.id === 'sg-board-modal');
          modal.dispatchEvent(new Event('cancel'));
          modal.close();
        }
        if (leave === 'map') {
          h.byText('路线图').click();
          assert.ok(h.find(e => e.className === 'sg-map-scroll'));
          h.byText('查看推演进度').click();
        }
        if (leave === 'settings') h.byText('设置').click();
        h.app.map.start();
        assert.equal(h.pending[0].signal.aborted, false);
        assert.equal(h.control('主题偏好（可留空）').value, theme.value);
        assert.equal(h.control('副本层数').value, 'long');
        assert.equal(h.control('自动生成每层上限').value, '7');
        assert.ok(h.byText('推演中…').disabled);
        h.byText('推演中…').click();
        assert.equal(h.pending.length, 1);
        h.complete(0, 'accepted');
        await nextTick();
        assert.equal(replay(h.ctx.chat).board.id, 'accepted');
        assert.equal(metadata(h.anchor).ops.length, 2);
        assert.equal(h.saves(), 1);
      });
    }
  });

  await t.test('推荐方向和尺寸在切设置后恢复，期间不重新推荐或生成', async t => {
    const h = pendingChapter(t, { recommend: true });
    h.app.map.start();
    await nextTick();
    h.byText('空船疑云1').parentNode.click();
    change(h.control('副本层数'), 12);
    change(h.control('自动生成每层上限'), 7);
    change(h.control('终点数量'), 4);
    h.byText('生成棋盘').click();
    const options = structuredClone(h.pending[0].options);
    h.byText('设置').click();
    h.byText('路线图').click();
    h.byText('查看推演进度').click();
    assert.equal(h.pending[0].signal.aborted, false);
    assert.equal(h.byText('空船疑云1').parentNode.dataset.selected, 'true');
    assert.equal(h.control('副本层数').value, '12');
    assert.equal(h.control('自动生成每层上限').value, '7');
    assert.equal(h.control('终点数量').value, '4');
    assert.ok(h.byText('推演中…').disabled);
    assert.equal(h.pending.length, 1);
    assert.equal(h.recommendations(), 1);
    assert.equal(options.direction.title, '空船疑云1');
    h.complete(0, 'recommended');
    await nextTick();
    assert.equal(h.saves(), 1);
    assert.equal(replay(h.ctx.chat).board.id, 'recommended');
  });

  await t.test('后台完成只提交一次，不打开已关闭弹窗或抢走设置页', async t => {
    for (const leave of ['close', 'settings']) await t.test(leave, async t => {
      const h = pendingChapter(t);
      h.begin();
      if (leave === 'close') h.app.map.close();
      else h.byText('设置').click();
      h.complete(0, 'background');
      await nextTick();
      assert.equal(replay(h.ctx.chat).board.id, 'background');
      assert.equal(metadata(h.anchor).ops.length, 2);
      assert.equal(h.saves(), 1);
      if (leave === 'close') assert.equal(h.find(e => e.id === 'sg-board-modal').open, false);
      else assert.ok(h.byText('扩展设置'));
      h.app.map.open();
      assert.ok(h.find(e => e.className === 'sg-map-scroll'));
      assert.equal(h.byText('推演中…'), undefined);
      assert.equal(h.pending.length, 1);
    });
  });

  await t.test('无棋盘关闭重开可继续推演，明确取消生成后迟到结果不落盘', async t => {
    const h = pendingChapter(t, { board: false });
    h.begin();
    h.app.map.close();
    h.app.map.open();
    assert.equal(h.pending[0].signal.aborted, false);
    assert.ok(h.byText('推演中…').disabled);
    h.byText('取消生成').click();
    assert.equal(h.pending[0].signal.aborted, true);
    h.complete(0, 'cancelled');
    await nextTick();
    assert.equal(replay(h.ctx.chat).board, null);
    assert.equal(h.saves(), 0);
    assert.ok(h.byText('生成棋盘'));
  });

  await t.test('无棋盘在原表单取消后立即重试，旧请求结束不重置新推演', async t => {
    const h = pendingChapter(t, { board: false });
    h.begin();
    const theme = h.control('主题偏好（可留空）');
    h.byText('取消生成').click();
    assert.equal(h.pending[0].signal.aborted, true);
    assert.equal(h.control('主题偏好（可留空）'), theme);
    h.byText('生成棋盘').click();
    assert.equal(h.pending.length, 2);
    const busy = h.byText('推演中…');
    h.complete(0, 'cancelled');
    await nextTick();
    assert.equal(h.pending[1].signal.aborted, false);
    assert.equal(h.byText('推演中…'), busy);
    assert.equal(busy.disabled, true);
    assert.equal(replay(h.ctx.chat).board, null);
    assert.equal(h.saves(), 0);
    h.complete(1, 'accepted');
    await nextTick();
    assert.equal(replay(h.ctx.chat).board.id, 'accepted');
    assert.equal(metadata(h.anchor).ops.length, 1);
    assert.equal(h.saves(), 1);
  });

  await t.test('浏览器隐藏和恢复事件本身不取消推演或重置按钮', async t => {
    const h = pendingChapter(t);
    h.begin();
    const busy = h.byText('推演中…');
    for (const hidden of [true, false]) {
      document.hidden = hidden;
      document.visibilityState = hidden ? 'hidden' : 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      document.defaultView.dispatchEvent(new Event(hidden ? 'blur' : 'focus'));
      h.app.render();
    }
    assert.equal(h.pending[0].signal.aborted, false);
    assert.equal(h.byText('推演中…'), busy);
    assert.equal(h.pending.length, 1);
    h.complete(0, 'visible-again');
    await nextTick();
    assert.equal(h.saves(), 1);
  });

  await t.test('意外中断保留错误和原输入，关闭重开后仍可手动重试', async t => {
    for (const leave of ['open', 'close', 'settings']) await t.test(leave, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const h = pendingChapter(t);
      h.app.map.start();
      h.control('主题偏好（可留空）').value = '中断后仍保留这个主题';
      change(h.control('副本层数'), 'long');
      h.byText('生成棋盘').click();
      const options = structuredClone(h.pending[0].options);
      if (leave === 'close') h.app.map.close();
      if (leave === 'settings') h.byText('设置').click();
      h.pending[0].reject(new DOMException('upstream disconnected', 'AbortError'));
      await nextTick();
      assert.equal(h.pending[0].signal.aborted, false);
      t.mock.timers.tick(5000);
      if (leave === 'open') h.app.map.close();
      h.app.map.start();
      const error = h.find(e => e.id !== 'sg-notice' && ['alert', 'status'].includes(e.role) && /中断/.test(e.textContent));
      assert.ok(error && !error.hidden, '重开表单后应保留内联中断说明');
      assert.equal(h.control('主题偏好（可留空）').value, options.theme);
      assert.equal(h.control('副本层数').value, 'long');
      assert.equal(h.pending.length, 1, '恢复页面不能自动重新请求');
      assert.equal(h.saves(), 0);
      h.byText('生成棋盘').click();
      h.byText('推演中…').click();
      assert.equal(h.pending.length, 2);
      assert.deepEqual(h.pending[1].options, options);
      h.complete(1, 'retry');
      await nextTick();
      assert.equal(h.saves(), 1);
      assert.equal(replay(h.ctx.chat).board.id, 'retry');
    });
  });

  await t.test('失败表单换批推荐时切设置，返回后可明确重试而非停在加载中', async t => {
    const recommendations = [];
    const h = pendingChapter(t, { recommend: true, recommendWork: (options, signal) => {
      const request = { options, signal };
      recommendations.push(request);
      if (recommendations.length === 1) return sampleDirections(options.baseGenre);
      return new Promise(resolve => { request.resolve = resolve; });
    } });
    h.app.map.start();
    await nextTick();
    h.byText('生成棋盘').click();
    h.pending[0].reject(new Error('模拟棋盘生成失败'));
    await nextTick();
    h.byText('换一批推荐').click();
    assert.equal(recommendations.length, 2);
    assert.ok(h.byText('正在结合当前剧情构思 3 条方向…'));
    h.byText('设置').click();
    assert.equal(recommendations[1].signal.aborted, true);
    h.byText('返回生成表单').click();
    assert.ok(h.byText('重新推荐'), '被取消的推荐应提供明确重试入口');
    assert.equal(h.byText('正在结合当前剧情构思 3 条方向…'), undefined);
    assert.equal(recommendations.length, 2, '恢复失败表单不自动请求另一批推荐');
    h.byText('重新推荐').click();
    assert.equal(recommendations.length, 3);
    recommendations[2].resolve(sampleDirections('adventure', 3));
    await nextTick();
    assert.ok(h.byText('码头旧友3'));
    assert.equal(h.byText('生成棋盘').disabled, false);
    recommendations[1].resolve(sampleDirections('adventure', 99));
    await nextTick();
    assert.ok(h.byText('码头旧友3'));
    assert.equal(h.byText('码头旧友99'), undefined);
    assert.equal(h.pending.length, 1);
    assert.equal(h.saves(), 0);
  });

  await t.test('取消后可立即再开局，旧结果不能提交或释放新请求的锁', async t => {
    const h = pendingChapter(t);
    h.begin();
    h.byText('取消并返回路线图').click();
    h.begin();
    assert.equal(h.pending.length, 2);
    h.complete(0, 'cancelled');
    await nextTick();
    assert.equal(replay(h.ctx.chat).board.id, 'harbor');
    assert.equal(h.pending[1].signal.aborted, false);
    assert.ok(h.byText('推演中…').disabled);
    await assert.rejects(h.app.manual('start', {}), /等待/);
    h.complete(1, 'accepted');
    await nextTick();
    assert.equal(replay(h.ctx.chat).board.id, 'accepted');
    assert.equal(metadata(h.anchor).ops.length, 2);
    assert.equal(h.saves(), 1);
    assert.ok(h.byText('手动开启新副本'));
  });

  await t.test('切聊天取消旧请求，旧表单离开不会中止后来独立发起的开局', async t => {
    const h = pendingChapter(t);
    h.begin();
    h.ctx.chatId = 'next-chat';
    h.ctx.chat = [{ mes: '下一段聊天。' }];
    h.events.switch();
    const next = h.app.manual('start', {});
    assert.equal(h.pending.length, 2);
    h.app.map.close();
    h.complete(0, 'cancelled');
    await nextTick();
    assert.equal(h.pending[1].signal.aborted, false);
    assert.equal(metadata(h.anchor).ops.length, 1);
    h.complete(1, 'accepted');
    await next;
    assert.equal(replay(h.ctx.chat).board.id, 'accepted');
    assert.equal(h.saves(), 1);
  });

  await t.test('设置页切聊天后可立即从界面新开局，旧请求不占用或污染新表单', async t => {
    const h = pendingChapter(t);
    h.begin();
    h.byText('设置').click();
    h.ctx.chatId = 'next-chat';
    h.ctx.chat = [{ mes: '新聊天的开场。' }];
    h.events.switch();
    assert.equal(h.pending[0].signal.aborted, true);
    assert.ok(h.byText('扩展设置'));
    h.app.map.start();
    assert.ok(h.byText('生成棋盘'), '切聊天应立即清掉旧表单的推演锁');
    h.control('主题偏好（可留空）').value = '新聊天的主题';
    h.byText('生成棋盘').click();
    assert.equal(h.pending.length, 2);
    const busy = h.byText('推演中…');
    h.complete(0, 'discarded-old-chat');
    await nextTick();
    assert.equal(h.pending[1].signal.aborted, false);
    assert.equal(h.byText('推演中…'), busy);
    assert.equal(busy.disabled, true);
    assert.equal(h.control('主题偏好（可留空）').value, '新聊天的主题');
    assert.equal(metadata(h.anchor).ops.length, 1);
    assert.equal(replay(h.ctx.chat).board, null);
    assert.equal(h.saves(), 0);
    h.complete(1, 'new-chat');
    await nextTick();
    assert.equal(replay(h.ctx.chat).board.id, 'new-chat');
    assert.equal(metadata(h.ctx.chat[0]).ops.length, 1);
    assert.equal(h.saves(), 1);
  });
});

test('结算等待更新时地图明确标出消息位置，保留表单并隐藏过期行动', (t) => {
  const { map, state, find, byText, control } = setup(t);
  state.canUndo = true;
  state.staleSettlement = { index: 2, base: 'old-turn' };
  map.open();
  const warning = () => find(e => e.id === 'sg-settlement-warning');
  assert.match(warning()?.textContent ?? '', /第 3 条消息.*结算等待更新/);
  assert.match(warning().textContent, /原记录仍保留.*恢复原文.*手动开启新副本/);
  assert.equal(warning().role, 'status');
  assert.equal(byText('撤销本次位移').disabled, true);
  find(e => e.className === 'sg-node' && e.dataset.nodeId === 'watch').click();
  assert.equal(byText('填入此路线草稿'), undefined);
  byText('手动开启新副本').click();
  const theme = control('主题偏好（可留空）');
  theme.value = '保留的新章主题';
  state.staleSettlement = null;
  map.render();
  assert.equal(warning(), undefined);
  assert.equal(byText('撤销本次位移').disabled, false);
  assert.equal(control('主题偏好（可留空）'), theme);
  assert.equal(theme.value, '保留的新章主题');
  state.staleSettlement = { index: 4, base: 'another-turn' };
  map.render();
  assert.match(warning()?.textContent ?? '', /第 5 条消息.*结算等待更新/);
  assert.equal(byText('撤销本次位移').disabled, true);
  assert.equal(control('主题偏好（可留空）'), theme);
});

test('改写已结算正文时宿主禁用旧路线操作，恢复原文或新开章可继续', async (t) => {
  const { body, find } = installDOM(t);
  const byText = text => find(e => e.textContent === text);
  const text = new Element('div');
  text.after = bar => body.append(bar);
  const textarea = new Element('textarea');
  textarea.id = 'send_textarea';
  textarea.value = '玩家未发送的草稿';
  body.append(textarea);
  const query = document.querySelector;
  document.querySelector = selector => selector.endsWith(' .mes_text') ? text : query(selector);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = callback => { callback(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
    clearTimeout(notice.timer);
  });
  const original = '守卫交给玩家铜钥匙。';
  const reply = { mes: original };
  const chat = [{ mes: '开场' }, { is_user: true, mes: '前往钟楼' }, reply];
  append(chat[0], { id: 'start', kind: 'start', board: fixture() });
  append(reply, { id: 'move', base: 'start', kind: 'turn', decision: advance() });
  append(reply, {
    id: 'settlement', base: 'move', kind: 'settle', text: original,
    result: { flags: [{ id: 'key', kind: 'hidden_key', text: '取得铜钥匙' }], recap: original },
  });
  let saves = 0, decisions = 0;
  const ctx = {
    chatId: 'port', chat, extensionSettings: { storyGrid: { recommendChapters: false } },
    saveChat: async () => { saves++; }, setExtensionPrompt() {},
  };
  const app = mount({ context: () => ctx, director: {
    start: async () => ({ ...fixture(), id: 'fresh-chapter' }),
    decide: async () => { decisions++; return verdict('stay'); },
  } });
  assert.ok(find(e => e.className === 'sg-route-card'));
  const records = structuredClone(metadata(reply).ops);
  reply.mes = '守卫拒绝交出钥匙。';
  app.render();
  assert.ok(!find(e => e.className === 'sg-route-card'));
  await app.engine.intercept('normal');
  assert.match(find(e => e.id === 'sg-notice')?.textContent ?? '', /第 3 条消息.*结算等待更新/);
  const board = replay(chat).board;
  app.choose(board.edges.find(e => e.from === board.currentNodeId), 'edit');
  assert.equal(textarea.value, '玩家未发送的草稿');
  assert.match(find(e => e.id === 'sg-notice')?.textContent ?? '', /结算等待更新/);
  for (const kind of ['undo', 'refresh', 'retryTurn'])
    await assert.rejects(app.manual(kind), /结算等待更新/);
  assert.equal(decisions, 0);
  assert.equal(saves, 0);
  assert.deepEqual(metadata(reply).ops, records);
  app.map.open();
  assert.match(find(e => e.id === 'sg-settlement-warning')?.textContent ?? '', /第 3 条消息/);

  reply.mes = original;
  app.render();
  assert.equal(find(e => e.id === 'sg-settlement-warning'), undefined);
  assert.ok(find(e => e.className === 'sg-route-card'));
  assert.equal(byText('撤销本次位移').disabled, false);

  reply.mes = '守卫拒绝交出钥匙。';
  app.render();
  await app.manual('start', {});
  assert.equal(replay(chat).board.id, 'fresh-chapter');
  assert.equal(find(e => e.id === 'sg-settlement-warning'), undefined);
  assert.ok(find(e => e.className === 'sg-route-card'));
  assert.deepEqual(metadata(reply).ops.slice(0, records.length), records);
  assert.equal(saves, 1);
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

test('隔离演练的七列开局、奇招、重绘与 Swipe 走实际事件入口', async (t) => {
  const { body, find } = installDOM(t);
  const form = new Element('form');
  body.append(form);
  const select = document.querySelector;
  document.querySelector = selector => selector === 'form' ? form : select(selector);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
    clearTimeout(notice.timer);
  });
  const $ = id => document.querySelector('#' + id);
  for (const id of ['chat', 'sg-width', 'sg-endings', 'extensionsMenu', 'sg-action-status',
    'sg-preview-route', 'send_textarea', 'sg-swipe', 'sg-regen', 'sg-delete', 'sg-reset',
    'sg-theme', 'sg-open-map', 'sg-loading']) {
    const element = new Element('div');
    element.id = id;
    body.append(element);
  }
  $('sg-width').value = '7';
  $('sg-endings').value = '4';
  await import('./preview.js');
  assert.equal($('sg-float-map').style['--sg-cols'], 7);
  const nodes = () => [...$('sg-float-map').descendants()].filter(e => e.className === 'sg-node');
  assert.equal(nodes().filter(e => e.dataset.role === 'ending').length, 4);
  async function send(route) {
    $('sg-preview-route').value = route;
    $('send_textarea').value = '趁涨潮重新寻找航路';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise(setImmediate);
    if (route === 'replan') {
      for (let i=0; i<100 && !find(e => e.className === 'sg-recovery'); i++)
        await new Promise(resolve => setTimeout(resolve, 10));
      const confirm = find(e => e.textContent === '确认改变走向');
      assert.ok(confirm, find(e => e.className === 'sg-recovery')?.children[1].textContent);
      confirm.click();
      await new Promise(setImmediate);
    }
    const recovery = find(e => e.className === 'sg-recovery');
    assert.equal(recovery?.children[1].textContent, undefined);
  }
  await send('wildcard');
  assert.ok(nodes().some(e => e.dataset.status === 'current' && e.children[0].textContent === '⚡'));
  const current = nodes().find(e => e.dataset.status === 'current').dataset.nodeId;
  await send('replan');
  assert.equal(nodes().find(e => e.dataset.status === 'current').dataset.nodeId, current);
  assert.ok(nodes().some(e => e.dataset.status === 'available'));
  $('sg-open-map').onclick();
  assert.ok(find(e => e.textContent === '已封存的旧路线 · 1 次重绘'));
  $('sg-board-modal').close();
  const afterReplan = nodes().map(e => e.dataset.nodeId);
  await $('sg-swipe').onclick();
  assert.deepEqual(nodes().map(e => e.dataset.nodeId), afterReplan);
  $('sg-width').value = '5';
  $('sg-endings').value = '2';
  await $('sg-reset').onclick();
  assert.equal($('sg-float-map').style['--sg-cols'], 5);
  assert.equal(nodes().filter(e => e.dataset.role === 'ending').length, 2);
});


for (const mode of ['smart', 'precise', 'minimal']) test('新副本开篇先在起点演出，结算成功再显示行动 · ' + mode, async t => {
  const prompts = [];
  let finish;
  const source = fixture();
  source.opening = true;
  source.premise = '黎明时分，港口忽然停航。';
  source.nodes.dock.script = '让信使当面交付一封密信。';
  const choices = source.edges.filter(e => e.from === 'dock').map(({ id, actionPrompt }) =>
    ({ id, actionPrompt, actionTitle: '查验密信' }));
  const facts = { flags: [{ id: 'letter', kind: 'clue', text: '收到密信' }], recap: '信使递来密信', details: [], choices };
  const director = createDirector(() => h.ctx, () => h.ctx.extensionSettings.storyGrid, async (_, s, prompt) => {
    prompts.push(prompt);
    if (prompts.length === 1) return new Promise(resolve => { finish = resolve; });
    return facts;
  });
  const h = setupRetry(t, '我留在码头询问信使。', '信使递来密信。', { ...director, start: async () => source });
  t.after(() => clearTimeout(notice.timer));
  const { chat } = h.ctx;
  const user = chat[1];
  chat.length = 1;
  chat[0].mes = '我刚走下船。';
  h.ctx.extensionSettings.storyGrid.judgeMode = mode;
  const board = () => replay(chat).board;
  const button = label => h.find(e => e.textContent === label);
  assert.equal(routes(board()).length, 3, '旧档仍可直接选卡');
  await h.app.manual('start', {});
  assert.equal(routes(board()).length, 0);
  assert.ok(button('开始本章剧情'));
  assert.equal(button('↻ 重推下格路线'), undefined);
  h.app.map.open();
  assert.equal(document.querySelectorAll('.sg-route-card').length, 0);
  if (mode === 'smart') {
    const input = new Element('textarea'), send = new Element('button');
    input.id = 'send_textarea';
    send.id = 'send_but';
    document.body.append(input, send);
    const sent = [];
    send.addEventListener('click', () => sent.push(input.value));
    input.value = '保留手写草稿';
    button('开始本章剧情').click();
    assert.equal(input.value, '保留手写草稿');
    assert.deepEqual(sent, []);
    input.value = '';
    button('开始本章剧情').click();
    assert.deepEqual(sent, ['（开始本章剧情）']);
    user.mes = sent[0];
  }
  chat.push(user);
  await globalThis.storyGridInterceptor(null, 0, null, 'normal');
  assert.equal(prompts.length, 0);
  const { op, prompt, input } = metadata(user).receipt;
  assert.equal(input, user.mes);
  assert.equal(op.decision.route, 'stay');
  assert.ok(prompt.includes(source.premise) && prompt.includes(source.nodes.dock.script));
  assert.ok(!prompt.includes('本楼留在当前局势'));
  assert.equal(board().pendingRoutes, undefined);
  if (mode === 'precise') {
    chat.push({ mes: '信使递…', swipe_id: 0 });
    h.ctx.streamingProcessor = { messageId: 2, isStopped: true };
    await h.events.received(2, 'normal');
    assert.equal(prompts.length, 0);
    assert.ok(board().opening && !board().pendingRoutes);
    delete h.ctx.streamingProcessor;
    chat.pop();
    await globalThis.storyGridInterceptor(null, 0, null, 'normal');
  }
  chat.push(h.reply);
  await h.events.received(2, 'normal');
  await nextTick();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /起点开篇/);
  assert.doesNotMatch(prompts[0], /本楼已按玩家选择移动一次/);
  assert.equal(board().pendingRoutes, true);
  assert.equal(routes(board()).length, 0);
  h.app.map.open();
  assert.ok(!button('开始本章剧情'));
  finish(mode === 'minimal' ? { ...facts, choices: [] } : facts);
  await nextTick();
  if (mode === 'minimal') {
    assert.equal(routes(board()).length, 0);
    button('重试补结算').click();
    await nextTick();
  }
  assert.deepEqual(metadata(h.reply).ops.map(o => o.kind), ['turn', 'settle']);
  assert.equal(board().currentNodeId, 'dock');
  assert.equal(board().nodes.dock.recap, facts.recap);
  assert.equal(board().flags.filter(f => f.id === 'letter').length, 1);
  assert.equal(routes(board())[0].actionTitle, '查验密信');
  assert.equal(replay(chat).canUndo, false);
  assert.equal(document.querySelectorAll('.sg-route-card').length, 3);
  assert.equal(replay(chat.slice(0, 1)).board.opening, true);
  h.reply.swipe_id = 1;
  assert.equal(board().opening, true);
  assert.equal(routes(board()).length, 0);
  h.reply.swipe_id = 0;
  assert.equal(routes(board()).length, 3);
  const moved = { mes: '抵达钟楼。' };
  append(moved, { kind: 'turn', id: 'move', base: replay(chat).revision, decision: advance() });
  chat.push(moved);
  assert.equal(board().currentNodeId, 'watch');
  append(moved, { kind: 'undo', id: 'undo', base: 'move' });
  assert.equal(board().currentNodeId, 'dock');
  assert.equal(routes(board())[0].actionTitle, '查验密信');
});

test('开篇等待结算时继续输入先收妥开篇，再判下一次行动', async t => {
  let resolveOld;
  const source = { ...fixture(), opening: true };
  const h = setupRetry(t, '来到码头', '打开信封。', {
    start: async () => source,
    decide: async () => verdict('stay'),
    settleReply: () => new Promise(resolve => { resolveOld = resolve; }),
  });
  const { chat } = h.ctx;
  const user = chat[1];
  chat.length = 1;
  await h.app.manual('start', {});
  chat.push(user);
  await h.app.engine.intercept();
  chat.push(h.reply);
  await h.app.engine.received(2, 'normal');
  await nextTick();
  const follow = { is_user: true, mes: '再问信使' };
  chat.push(follow);
  const pending = h.app.engine.intercept();
  await nextTick();
  assert.equal(metadata(follow).receipt, undefined);
  resolveOld(openingFacts(source));
  await pending;
  assert.doesNotMatch(metadata(follow).receipt.prompt, /【本章开篇演出】/);
  assert.equal(metadata(h.reply).ops.length, 2);
  assert.equal(metadata(follow).receipt.base, metadata(h.reply).ops[1].id);
  assert.ok(routes(replay(chat).board).length);
});

function setupRetry(t, input, replyText, director) {
  const { body, find } = installDOM(t);
  const text = new Element('div');
  text.after = bar => body.append(bar);
  const query = document.querySelector;
  document.querySelector = selector => selector.endsWith(' .mes_text') ? text : query(selector);
  const listeners = {};
  document.addEventListener = (name, fn) => { (listeners[name] ??= []).push(fn); };
  globalThis.requestAnimationFrame = callback => { callback(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const user = { is_user: true, mes: input };
  const reply = { mes: replyText, swipe_id: 0 };
  const events = {};
  const ctx = { chatId: 'port', chat: [{}, user, reply], extensionSettings: {}, saveChat: async () => {}, setExtensionPrompt() {},
    eventTypes: { MESSAGE_SWIPED: 'swiped', MESSAGE_RECEIVED: 'received', MESSAGE_EDITED: 'edited' },
    eventSource: { on: (name, callback) => { events[name] = callback; } } };
  append(ctx.chat[0], { kind: 'start', id: 'start', board: fixture() });
  writeMetadata(reply, { turn: { base: 'start', input, op: null, prompt: '' } });
  const app = mount({ context: () => ctx, director });
  return { app, ctx, reply, find, events, listeners };
}

test('旧档撤销后可原地恢复位移和楼后钥匙，保存失败可重试，新分支清除恢复入口', async t => {
  const h = setupResettle(t);
  const original = replay(h.ctx.chat);
  append(h.reply, { kind: 'undo', id: 'oops', base: original.revision });
  h.app.map.render();
  const restore = () => h.find(e => e.textContent === '恢复上次位移');
  assert.ok(restore());
  assert.equal(replay(h.ctx.chat).board.currentNodeId, 'dock');
  h.ctx.saveChat = async () => false;
  await assert.rejects(h.app.manual('redo'));
  assert.equal(replay(h.ctx.chat).revision, 'oops');
  h.ctx.saveChat = async () => {};
  restore().click();
  await nextTick();
  const restored = replay(structuredClone(h.ctx.chat));
  assert.deepEqual(restored.board, original.board);
  assert.deepEqual(restored.affinityHistory, original.affinityHistory);
  assert.deepEqual(routes(restored.board).map(e => e.to), ['beacon', 'cove']);
  assert.equal(restore(), undefined);
  await h.app.manual('undo');
  await h.app.manual('finish');
  assert.equal(replay(h.ctx.chat).canRedo, false);
  await assert.rejects(h.app.manual('redo'), /没有可恢复/);
  await h.app.manual('undo');
  assert.ok(h.find(e => e.textContent === '恢复结章'));
  await h.app.manual('redo');
  assert.equal(replay(h.ctx.chat).board.endedEarly, true);
});

test('未结算旧楼撤销恢复后仍可补结算，保存失败和切换 Swipe 不污染原分支', async t => {
  const h = setupRetry(t, '走向驿站', '抵达驿站', { settleReply: async () => ({
    flags: [{ id: 'key', kind: 'hidden_key', text: '铜钥匙' }], recap: '拿到钥匙',
  }) });
  const turn = { kind: 'turn', id: 'move', base: 'start', decision: advance() };
  append(h.reply, turn);
  writeMetadata(h.reply, { turn: { base: 'start', input: h.ctx.chat[1].mes, op: turn } });
  const button = () => h.find(e => e.textContent === '补结算本楼');
  h.app.map.open();
  for (let i = 0; i < 2; i++) {
    await h.app.manual('undo');
    assert.ok(!button());
    await h.app.manual('redo');
    assert.ok(button());
  }
  h.reply.swipe_id = 1;
  h.app.render();
  assert.ok(!button());
  h.reply.swipe_id = 0;
  h.app.render();
  assert.ok(button());
  h.ctx.saveChat = async () => false;
  await assert.rejects(h.app.manual('resettle'));
  assert.ok(button());
  h.ctx.saveChat = async () => {};
  await h.app.manual('resettle');
  assert.equal(metadata(h.reply).ops.at(-1).base, 'move');
  assert.ok(replay(h.ctx.chat).board.flags.some(f => f.id === 'key'));
  assert.ok(!button());
});

test('跳过裁判后撤销和恢复均先确认，取消保留补判', async t => {
  t.after(() => clearTimeout(notice.timer));
  for (const redo of [false, true]) {
    const h = setupRetry(t, '看看', '港口', {});
    const first = h.ctx.chat[0];
    append(first, {kind:'turn', id:'move', base:'start', decision:advance()});
    if (redo) append(first, {kind:'undo', id:'u', base:'move'});
    const base = redo ? 'u' : 'move';
    writeMetadata(h.reply, {turn:{ base, input:'看看', op:null }});
    h.app.map.open();
    const find = text => h.find(e => e.textContent === text);
    find(redo ? '恢复上次位移' : '撤销本次位移').click();
    assert.ok(find('放弃补判并继续'));
    find('取消').click();
    await nextTick();
    assert.equal(replay(h.ctx.chat).revision, base);
    assert.equal(metadata(h.reply).turn.op, null);
    h.app.map.close();
  }
});

test('暂停、结算和保存中同时禁用撤销与恢复', async t => {
  let busy = true, resolve;
  const h = setup(t, undefined, { historyBusy: () => busy, redo() {},
    undo: () => new Promise(done => { resolve = done; }) });
  h.state.canUndo = h.state.canRedo = true;
  h.map.open();
  const disabled = value => {
    for (const label of ['撤销本次位移', '恢复上次位移']) assert.equal(h.byText(label).disabled, value);
  };
  disabled(true);
  busy = false;
  h.settings.enabled = false;
  h.map.render();
  disabled(true);
  h.settings.enabled = true;
  h.map.render();
  disabled(false);
  h.byText('撤销本次位移').click();
  h.map.render();
  disabled(true);
  resolve();
  await nextTick();
  disabled(false);
});

test('信任历史结算须确认，保存失败或读回缺失回滚，成功后保留改写正文和钥匙', async t => {
  const h = setupResettle(t);
  const original = structuredClone(h.ctx.chat);
  const oldConfirm = globalThis.confirm, oldFetch = globalThis.fetch;
  t.after(() => { globalThis.confirm = oldConfirm; globalThis.fetch = oldFetch; });
  h.reply.mes = '船长递来修改过的信物。';
  h.app.render();
  const before = structuredClone(h.ctx.chat);
  const recover = () => h.find(e => e.textContent === '信任历史结算并恢复进度').click();
  let calls = 0, confirmed = false;
  h.ctx.saveChat = async () => { calls++; return false; };
  globalThis.confirm = text => { assert.match(text, /共 1 条.*恢复/); return confirmed; };
  recover();
  await nextTick();
  assert.equal(calls, 0);
  assert.deepEqual(h.ctx.chat, before);
  confirmed = true;
  recover();
  await nextTick();
  assert.equal(calls, 1);
  assert.deepEqual(h.ctx.chat, before);
  h.ctx.saveChat = async () => { calls++; };
  Object.assign(h.ctx, {characterId:0, characters:[{name:'守卫',avatar:'guard.png'}], getRequestHeaders:()=>({})});
  globalThis.fetch = async () => ({ok:true, json:async () => before});
  recover();
  await nextTick();
  assert.deepEqual(h.ctx.chat, before);
  globalThis.fetch = async () => ({ok:true, json:async () => [{user_name:'玩家'}, ...structuredClone(h.ctx.chat)]});
  h.app.map.open('settings');
  recover();
  await nextTick();
  assert.equal(calls, 3);
  assert.equal(h.reply.mes, before.at(-1).mes);
  assert.deepEqual(replay(h.ctx.chat).board, replay(original).board);
  assert.equal(metadata(h.reply).bodyId, 'old');
  assert.equal(replay(h.ctx.chat).staleSettlement, null);
});

test('历史版本选择按角色名显示好感差异，不显示角色 UUID', async t => {
  const h = setupResettle(t);
  const original = globalThis.prompt;
  t.after(() => { globalThis.prompt = original; });
  const id = '3f8b2a10-4c9d-4977-8fd8-2cda990bd063';
  append(h.ctx.chat[0], {kind:'coop',id:'add',base:'start',rosterAt:0,
    action:{type:'add',id,name:'菲碧',initialAffinity:3,createdAt:'2026-12-11',rankPlan:4}});
  append(h.reply, {kind:'settle',id:'alt',base:'move',text:'另一份原文',
    result:{flags:[],recap:'重逢',coopAffinity:[{id,delta:2,reason:'守信'}]}});
  h.reply.mes = '批量改词';
  h.app.render();
  let prompt;
  globalThis.prompt = text => { prompt = text; return null; };
  h.find(e => e.textContent === '信任历史结算并恢复进度').click();
  await nextTick();
  assert.match(prompt,/菲碧 \+2/);
  assert.ok(!prompt.includes(id));
  assert.equal(metadata(h.reply).bodyId, undefined);
});

for (const missing of [false,true]) {
  test('恢复读回断网保留进度，重新核对全部正文绑定且不重复保存 · '+ (missing?'漏存首楼':'完整'), async t => {
    const h = setupResettle(t);
    const original = {fetch:globalThis.fetch,confirm:globalThis.confirm};
    t.after(() => Object.assign(globalThis,original));
    Object.assign(h.ctx,{characterId:0,characters:[{name:'守卫',avatar:'guard.png'}],getRequestHeaders:()=>({})});
    h.reply.mes = '改写第一楼';
    const tail = {mes:'改写第二楼',swipe_id:0};
    append(tail,{kind:'turn',id:'stay',base:'old',decision:verdict('stay')});
    append(tail,{kind:'settle',id:'last',base:'stay',text:'旧版第二楼',result:{recap:'原地等候',flags:[]}});
    h.ctx.chat.push(tail);
    h.app.render();
    const old = structuredClone(h.reply);
    let saves = 0, reads = 0;
    h.ctx.saveChat = async () => { saves++; };
    globalThis.confirm = () => true;
    globalThis.fetch = async () => {
      if (!reads++) throw Error('断网');
      const file = structuredClone(h.ctx.chat);
      if (missing) file[2] = old; // The old operation exists, but its bodyId was not saved.
      return {ok:true,json:async () => [{user_name:'玩家'},...file]};
    };
    const button = () => h.find(e => e.textContent === '重新核对保存');
    h.find(e => e.textContent === '信任历史结算并恢复进度').click();
    await nextTick();
    assert.equal(replay(h.ctx.chat).revision,'last');
    assert.equal(metadata(h.reply).bodyId,'old');
    h.app.map.render();
    assert.ok(h.find(e => e.role === 'alert' && /历史结算恢复.*待核对/.test(e.textContent)));
    button().click();
    await nextTick();
    assert.equal(saves,1);
    assert.equal(reads,2);
    assert.equal(button(),undefined);
    assert.equal(!!h.find(e => e.role === 'alert' && /未完整写入/.test(e.textContent)), missing);
    assert.equal(replay(h.ctx.chat).revision,'last');
  });
}

test('历史恢复写入失败时，保留末楼自动结算失败原因和补算入口', async t => {
  const h = setupRetry(t, '进港', '船长递来了铜钥匙。', {
    decide:async () => verdict('stay'), settleReply:async () => { throw Error('自动核对超时'); },
  });
  const original = globalThis.confirm;
  t.after(() => { globalThis.confirm = original; clearTimeout(notice.timer); });
  const first = h.ctx.chat[0];
  first.mes = '改写的章间对话';
  writeMetadata(first, {ops:[
    {kind:'coopIdle',id:'idle',base:null,text:'章间对话',affinity:[]},
    {...metadata(first).ops[0],base:'idle'},
  ]});
  h.ctx.chat.pop();
  await globalThis.storyGridInterceptor(null,0,null,'normal');
  h.ctx.chat.push(h.reply);
  await h.events.received(2,'normal');
  await nextTick();
  assert.ok(h.find(e => e.textContent === '重试补结算'));
  globalThis.confirm = () => true;
  let writes = 0;
  h.ctx.saveChat = async () => { writes++; return false; };
  h.app.map.open('settings');
  h.find(e => e.textContent === '信任历史结算并恢复进度').click();
  await nextTick();
  assert.equal(writes,1);
  assert.equal(metadata(first).bodyId,undefined);
  assert.ok(h.find(e => e.textContent === '重试补结算'));
  assert.ok(h.find(e => /自动核对超时/.test(e.textContent)));
});

test('历史恢复明确保存失败时，仍可见之前重新结算失败的原因和重试入口', async t => {
  const h = setupResettle(t, async () => { throw Error('本楼模型超时'); });
  const original = globalThis.confirm;
  t.after(() => { globalThis.confirm = original; });
  globalThis.confirm = () => true;
  h.reply.mes = '船长改口了。';
  h.app.render();
  h.find(e => e.textContent === '按当前正文重新结算').click();
  await nextTick();
  assert.ok(h.find(e => e.textContent === '重试重新结算'));
  h.ctx.saveChat = async () => false;
  h.find(e => e.textContent === '信任历史结算并恢复进度').click();
  await nextTick();
  assert.equal(metadata(h.reply).bodyId,undefined);
  assert.ok(h.find(e => e.textContent === '重试重新结算'));
  assert.ok(h.find(e => /本楼模型超时/.test(e.textContent)));
});

function setupResettle(t, settleReply, decide) {
  t.after(() => clearTimeout(notice.timer));
  const h = setupRetry(t, '前往驿站', '船长交出铜钥匙。', { settleReply, decide });
  const turn = { kind: 'turn', id: 'move', base: 'start', decision: verdict('skip', {
    target: 'inn', recap: '抵达驿站。', details: ['inn', 'beacon', 'cove'].map(detail),
  }) };
  const result = { recap: h.reply.mes, flags: [{ id: 'key', kind: 'hidden_key', text: '铜钥匙' }] };
  append(h.reply, turn);
  writeMetadata(h.reply, { turn: { base: 'start', input: h.ctx.chat[1].mes, op: turn } });
  append(h.reply, { kind: 'settle', id: 'old', base: turn.id, text: h.reply.mes, result });
  h.app.map.open();
  const warning = () => h.find(e => e.id === 'sg-settlement-warning');
  const bar = () => h.find(e => e.className === 'sg-route-bar');
  const inBox = (box, label) => [...(box()?.descendants() ?? [])].find(e => e.textContent === label);
  return { ...h, result, warning, bar, inBox };
}

const bodyOnly = async (_board, text) => ({ flags: [], recap: text });

test('补判后改写正文从原回合之前重判，恢复原文和撤销仍只移动一次', async t => {
  const original = '船长交出铜钥匙。';
  const h = setupRetry(t, '去驿站', original, {
    async decide(board, _input, _edge, _refresh, _signal, text) {
      assert.equal(board.currentNodeId, 'dock');
      assert.deepEqual(board.flags, []);
      return verdict('skip', {
        target: 'inn', recap: '抵达驿站。', details: ['inn', 'beacon', 'cove'].map(detail),
        flags: text === original ? [{ id: 'key', kind: 'hidden_key', text: '铜钥匙' }] : [],
      });
    },
    settleReply: bodyOnly,
  });
  const exits = () => routes(replay(h.ctx.chat).board).map(e => e.to);
  await h.app.manual('retryTurn');
  assert.deepEqual(exits(), ['beacon', 'cove']);
  const edited = '船长没有交出钥匙。';
  h.reply.mes = edited;
  selectReplyBody(h.reply);
  await h.app.manual('resettle');
  assert.deepEqual(exits(), ['beacon']);
  assert.equal(replay(h.ctx.chat).staleSettlement, null);
  h.reply.mes = original;
  selectReplyBody(h.reply);
  assert.deepEqual(exits(), ['beacon', 'cove']);
  h.reply.mes = edited;
  selectReplyBody(h.reply);
  assert.deepEqual(exits(), ['beacon']);
  await h.app.manual('undo');
  assert.equal(replay(h.ctx.chat).board.currentNodeId, 'dock');
  assert.equal(replay(h.ctx.chat).canUndo, false);
});

test('终局被改写时阻止继承旧结局，重结算后成色、因果、余波和继承同步更新', async t => {
  const old = endingOutcome();
  const revised = { tone: 'complete', summary: '所有人登船离港。', payoffs: ['无人滞留。'] };
  const h = setupRetry(t, '去海灯', old.summary, {
    async decide(_board, _input, _edge, _refresh, _signal, text) {
      return verdict('skip', { target: 'beacon', recap: '抵达海灯。', details: [detail('beacon')],
        outcome: text === old.summary ? old : revised });
    },
    settleReply: bodyOnly,
  });
  await h.app.manual('retryTurn');
  h.reply.mes = revised.summary;
  selectReplyBody(h.reply);
  h.app.map.open();
  assert.equal(h.find(e => e.className === 'sg-settled'), undefined);
  h.app.map.start();
  assert.equal(h.find(e => e.textContent === '继承上一章结局与未解遗留'), undefined);
  await h.app.manual('resettle');
  const state = replay(structuredClone(h.ctx.chat));
  assert.equal(state.staleSettlement, null);
  assert.equal(state.completedAt, 2);
  assert.deepEqual(state.board.outcome, revised);
  assert.equal(chapterCarryOver(state.board).summary, revised.summary);
  assert.equal(chapterCarryOver(state.board).aftermath, '');
  h.reply.mes = old.summary;
  selectReplyBody(h.reply);
  assert.deepEqual(replay(h.ctx.chat).board.outcome, old);
});

test('旧存档用玩家跳过记录识别补判，续写按新正文重判并保留最初的版本', async t => {
  let reviews = 0;
  const h = setupResettle(t, bodyOnly, async (before, _input, _edge, _refresh, _signal, text) => {
    assert.equal(before.currentNodeId, 'dock');
    assert.equal(text, h.reply.mes);
    reviews++;
    return verdict('stay');
  });
  const user = h.ctx.chat[1];
  writeMetadata(user, { receipt: { base: 'start', input: user.mes, op: null, prompt: '' } });
  const original = h.reply.mes;
  await globalThis.storyGridInterceptor(null, 0, null, 'continue');
  h.reply.mes += '那只是想象，我仍在码头。';
  await h.events.received(2, 'continue');
  await nextTick();
  assert.equal(reviews, 1);
  const state = replay(h.ctx.chat);
  assert.equal(state.board.currentNodeId, 'dock');
  assert.equal(state.lastReview.route, 'stay');
  assert.equal(state.canUndo, false);
  assert.equal(state.staleSettlement, null);
  h.reply.mes = original;
  selectReplyBody(h.reply);
  assert.equal(replay(h.ctx.chat).board.currentNodeId, 'inn');
});

test('补判后追加状态栏，点击补结算只结算一次，沿用判路', async t => {
  let judgments=0, posts=0;
  const h=setupRetry(t,'看看周围','我留在码头。',{
    decide:async()=>++judgments===1?verdict('stay'):advance(),
    settleReply:async()=>{posts++;return {flags:[],recap:'我留在码头。'};},
  });
  h.ctx.extensionSettings.storyGrid.postTurn=false;
  await h.app.manual('retryTurn');
  h.reply.mes+='状态栏内容';
  h.app.map.open();
  h.find(e=>e.textContent==='补结算本楼').click();
  await nextTick();
  assert.equal(judgments,1);
  assert.equal(posts,1);
  assert.equal(metadata(h.reply).ops.at(-1).text,'我留在码头。');
  assert.equal(replay(h.ctx.chat).board.currentNodeId,'dock');
});

for (const native of [true, false]) test('关闭楼后结算时补判仍可改写重判，恢复原文不会误报过期 · ' + (native ? '手改' : '外部改写'), async t => {
  const original = '我留在码头。';
  const h = setupRetry(t, '看看周围', original, {
    decide: async (_b, _i, _e, _r, _s, text) => text === original ? verdict('stay') : advance(),
    settleReply: bodyOnly,
  });
  h.ctx.extensionSettings.storyGrid.postTurn = false;
  await h.app.manual('retryTurn');
  const initial = replay(h.ctx.chat).revision;
  h.reply.mes = '我走去了钟楼。';
  if (native) selectReplyBody(h.reply);
  h.app.map.open();
  h.find(e => e.textContent === '按当前正文重新结算').click();
  await nextTick();
  assert.equal(replay(h.ctx.chat).board.currentNodeId, 'watch');
  h.reply.mes = original;
  selectReplyBody(h.reply);
  const restored = replay(h.ctx.chat);
  assert.equal(restored.board.currentNodeId, 'dock');
  assert.equal(restored.revision, initial);
  assert.equal(restored.staleSettlement, null);
});

test('发前已选终点禁止重结算改道，失败后仍可重试，续写也会重新核定终局', async t => {
  const before = endingOutcome();
  const original = verdict('skip', { target: 'beacon', recap: '赶到海灯。', outcome: before,
    details: [detail('beacon')] });
  const pending = [];
  const h = setupRetry(t, '去海灯', before.summary, {
    async decide(board, _input, _edge, _refresh, _signal, text, fixed) {
      assert.equal(board.currentNodeId, 'dock');
      assert.equal(fixed.target, 'beacon');
      pending.push(text);
      if (pending.length === 1) return verdict('stay');
      return { ...original, outcome: { tone: 'complete', summary: text, payoffs: ['登船。'] } };
    },
    settleReply: bodyOnly,
  });
  const op = { kind: 'turn', id: 'move', base: 'start', decision: original };
  const entry = { base: 'start', op, input: h.ctx.chat[1].mes, prompt: '' };
  writeMetadata(h.ctx.chat[1], { receipt: entry });
  writeMetadata(h.reply, { turn: entry });
  append(h.reply, op);
  append(h.reply, { kind: 'settle', base: 'move', id: 'old', text: h.reply.mes,
    result: { flags: [], recap: h.reply.mes } });
  h.reply.mes = '海灯熄灭，大家及时登船。';
  await assert.rejects(h.app.manual('resettle'), /不能更改已选终点/);
  assert.ok(replay(h.ctx.chat).staleSettlement);
  assert.equal(metadata(h.reply).ops.length, 2);
  await h.app.manual('resettle');
  assert.equal(replay(h.ctx.chat).board.outcome.summary, h.reply.mes);
  await globalThis.storyGridInterceptor(null, 0, null, 'continue');
  h.reply.mes += '我们顺利抵达对岸。';
  await h.events.received(2, 'appendFinal');
  await nextTick();
  assert.equal(pending.length, 3);
  assert.equal(replay(h.ctx.chat).board.outcome.summary, h.reply.mes);
  assert.equal(metadata(h.reply).ops.filter(o => o.kind === 'turn').length, 1);
});

test('手动保存等待期间切换聊天不补发旧请求，新聊天不会等待旧存档', async t => {
  let release, decisions = 0;
  const h = setupResettle(t, bodyOnly, async () => { decisions++; return verdict('stay'); });
  h.reply.mes = '我没有得到钥匙。';
  h.ctx.saveChat = () => new Promise(resolve => { release = resolve; });
  const job = h.app.manual('resettle');
  await nextTick();
  const oldUser = { is_user: true, mes: '旧聊天' };
  h.ctx.chat.push(oldUser);
  const sent = globalThis.storyGridInterceptor(null, 0, null, 'normal');
  const newUser = { is_user: true, mes: '新聊天' };
  h.ctx.chat = [{}, newUser];
  h.ctx.chatId = 'second';
  append(h.ctx.chat[0], { kind: 'start', id: 'next', board: fixture() });
  h.events.edited();
  h.ctx.saveChat = async () => true;
  await globalThis.storyGridInterceptor(null, 0, null, 'normal');
  assert.equal(metadata(newUser).receipt.base, 'next');
  release(true);
  await Promise.all([job, sent]);
  assert.equal(decisions, 1);
  assert.equal(metadata(oldUser).receipt, undefined);
});

test('手动结算与用户缓存一起保存，明确失败恢复旧缓存且不覆盖并发写入', async t => {
  const h = setupResettle(t, bodyOnly);
  const user = h.ctx.chat[1];
  const old = { base: 'move', text: h.reply.mes, result: h.result };
  writeMetadata(user, { postCache: old });
  h.reply.mes = '船长没有给钥匙。';
  let saved;
  h.ctx.saveChat = async () => {
    saved = structuredClone(h.ctx.chat);
    writeMetadata(user, { note: '保留的并发写入' });
    return false;
  };
  await assert.rejects(h.app.manual('resettle'), /保存失败/);
  assert.equal(metadata(saved[1]).postCache.text, h.reply.mes);
  assert.deepEqual(metadata(user).postCache, old);
  assert.equal(metadata(user).note, '保留的并发写入');
  h.ctx.saveChat = async () => { writeMetadata(user, { postCache: { base: 'other' } }); return false; };
  await assert.rejects(h.app.manual('resettle'), /保存失败/);
  assert.equal(metadata(user).postCache.base, 'other');
  h.ctx.saveChat = async () => { saved = structuredClone(h.ctx.chat); };
  await h.app.manual('resettle');
  assert.equal(replay(saved).staleSettlement, null);
  assert.equal(metadata(saved[1]).postCache.text, h.reply.mes);
  assert.deepEqual(metadata(saved[1]).postCache, metadata(user).postCache);
});

test('手动保存确认前发送消息，成功使用已保存版本，失败不引用回滚版本', async t => {
  for (const success of [true, false]) await t.test(String(success), async t => {
    let release, decisions = 0;
    const h = setupResettle(t, bodyOnly, async () => { decisions++; return verdict('stay'); });
    h.reply.mes = '船长没有交出钥匙。';
    h.ctx.saveChat = () => new Promise(resolve => { release = resolve; });
    const job = h.app.manual('resettle');
    await nextTick();
    h.ctx.saveChat = async () => true;
    const user = { is_user: true, mes: '我观察周围。' };
    h.ctx.chat.push(user);
    const sent = globalThis.storyGridInterceptor(null, 0, null, 'normal');
    await nextTick();
    const during = decisions;
    release(success);
    if (success) await job;
    else await assert.rejects(job, /保存失败/);
    await sent;
    assert.equal(during, 0);
    assert.equal(decisions, success ? 1 : 0);
    if (success) assert.equal(metadata(user).receipt.base, replay(h.ctx.chat).revision);
    else assert.equal(metadata(user).receipt, undefined);
  });
});

test('续写重结算期间仅显示等待，后台失败后末楼可按当前正文恢复', async t => {
  const requests = [];
  const h = setupResettle(t, (board, text) => new Promise((resolve, reject) => requests.push({ board, text, resolve, reject })));
  const waiting = '正在按当前完整正文重新结算本楼线索与路线…';
  const recover = '按当前正文重新结算';
  await globalThis.storyGridInterceptor(null, 0, null, 'continue');
  h.reply.mes += '\n我把钥匙收好。';
  h.app.render();
  assert.equal(h.warning().textContent, waiting);
  await h.events.received(2, 'continue');
  await nextTick();
  assert.equal(h.find(e => e.id === 'sg-floating-pill').textContent, '🗺️ 剧情棋盘（正在重新结算…）');
  assert.equal(h.warning().textContent, waiting);
  assert.ok(h.inBox(h.bar, waiting));
  assert.equal(h.find(e => e.className === 'sg-route-card'), undefined);
  assert.equal(h.inBox(h.warning, recover), undefined);
  requests[0].resolve(h.result);
  await nextTick();
  assert.equal(h.warning(), undefined);
  assert.ok(h.find(e => e.className === 'sg-hidden-badge'));

  await globalThis.storyGridInterceptor(null, 0, null, 'continue');
  h.reply.mes += '\n我记下钥匙上的花纹。';
  await h.events.received(2, 'continue');
  await nextTick();
  requests[1].reject(new Error('模拟超时'));
  await nextTick();
  assert.ok(h.inBox(h.warning, recover));
  assert.ok(h.inBox(h.bar, recover));
  h.inBox(h.warning, recover).click();
  assert.equal(requests.length, 3);
  assert.ok(h.inBox(h.bar, '重新结算中…').disabled);
  assert.deepEqual(requests[2].board.flags, []);
  assert.equal(requests[2].text, h.reply.mes);
  requests[2].resolve(h.result);
  await nextTick();
  assert.equal(replay(h.ctx.chat).staleSettlement, null);
  assert.equal(replay(h.ctx.chat).board.currentNodeId, 'inn');
  assert.equal(metadata(h.reply).ops.filter(op => op.kind === 'turn').length, 1);
  assert.equal(metadata(h.ctx.chat[1]).postCache.text, h.reply.mes);
  assert.ok(h.find(e => e.className === 'sg-hidden-badge'));
});

test('关闭自动结算仍可重结算末楼，明确写盘失败只撤本次结果', async t => {
  const h = setupResettle(t, async () => h.result);
  h.ctx.extensionSettings.storyGrid.postTurn = false;
  h.reply.mes += '我收起钥匙。';
  h.events.edited(2);
  const records = structuredClone(metadata(h.reply).ops);
  h.ctx.saveChat = async () => false;
  assert.ok(h.inBox(h.warning, '按当前正文重新结算'));
  h.inBox(h.bar, '按当前正文重新结算').click();
  await nextTick();
  assert.deepEqual(metadata(h.reply).ops, records);
  assert.equal(metadata(h.ctx.chat[1]).postCache, undefined);
  assert.equal(h.inBox(h.bar, '重新结算失败：棋盘保存失败').parentNode.role, 'alert');
  h.ctx.saveChat = async () => {};
  h.inBox(h.bar, '重试重新结算').click();
  await nextTick();
  assert.equal(replay(h.ctx.chat).staleSettlement, null);
  assert.ok(h.find(e => e.className === 'sg-hidden-badge'));
});

test('末楼重结算期间换 Swipe 或再编辑会中止，迟到结果不会保存', async t => {
  for (const event of ['swiped', 'edited']) await t.test(event, async t => {
    let pending;
    const h = setupResettle(t, (_board, _text, signal) => new Promise(resolve => { pending = { resolve, signal }; }));
    h.reply.mes = '第一次改写。';
    h.app.render();
    h.inBox(h.bar, '按当前正文重新结算').click();
    if (event === 'swiped') h.reply.swipe_id = 1;
    else {
      const row = {getAttribute: () => '2'};
      for (const fn of h.listeners.click) fn({target:{closest: () => row}});
      h.reply.mes = '第二次改写。';
      for (const fn of h.listeners.input) fn({isTrusted:true,target:{id:'curEditTextarea',value:h.reply.mes,closest:()=>row}});
    }
    h.events[event](2);
    assert.equal(pending.signal.aborted, true);
    pending.resolve(h.result);
    await nextTick();
    h.reply.swipe_id = 0;
    assert.deepEqual(metadata(h.reply).ops.map(op => op.id), ['move', 'old']);
    assert.equal(metadata(h.ctx.chat[1]).postCache, undefined);
    assert.equal(h.find(e => e.textContent?.startsWith('重新结算失败')), undefined);
  });
});

test('历史旧楼或同楼有后续操作时均不开放重结算', async t => {
  for (const historical of [true, false]) await t.test(String(historical), async t => {
    const h = setupResettle(t, () => assert.fail('不可发起结算'));
    if (historical) h.ctx.chat.push({ mes: '下一楼。' });
    else append(h.reply, { kind: 'undo', id: 'undo', base: 'old' });
    h.reply.mes = '正文改写。';
    h.app.render();
    assert.match(h.warning().textContent, /恢复原文/);
    assert.equal(h.find(e => e.textContent === '按当前正文重新结算'), undefined);
    await assert.rejects(h.app.manual('resettle'), /结算等待更新/);
  });
});

test('跳过裁判的末楼可按原正文补判，重绘路线且只写入一次', async (t) => {
  const director = { async decide(_board, input, edge, refresh, _signal, replyText) {
    assert.equal(input, '去钟楼。');
    assert.equal(edge, null);
    assert.equal(refresh, false);
    assert.equal(replyText, '你已经进了钟楼。');
    return advance();
  } };
  const { app, ctx, reply, find } = setupRetry(t, '去钟楼。', '你已经进了钟楼。', director);
  assert.ok(find(e => e.textContent === '补判本楼路线'));
  assert.equal(find(e => e.className === 'sg-route-card'), undefined);
  const skipped = structuredClone(metadata(reply).turn);
  ctx.saveChat = () => { throw new Error('写盘失败'); };
  await assert.rejects(app.manual('retryTurn'), /写盘失败/);
  assert.deepEqual(metadata(reply).turn, skipped);
  assert.equal(metadata(reply).ops.length, 0);
  ctx.saveChat = async () => {};
  await app.manual('retryTurn');
  assert.equal(reply.mes, '你已经进了钟楼。');
  assert.equal(replay(ctx.chat).board.currentNodeId, 'watch');
  assert.equal(metadata(reply).ops.length, 1);
  assert.ok(find(e => e.className === 'sg-route-card'));
  await assert.rejects(app.manual('retryTurn'), /没有可补判/);
});

test('点击补判立即显示进度，失败可重试，留格结算按正文刷新下一步', async t => {
  const checks = [], settlements = [];
  const { ctx, reply, find } = setupRetry(t, '买下护腕。', '护腕已付账，菲碧和你抵达临河栅栏。', {
    decide: () => new Promise((resolve, reject) => checks.push({ resolve, reject })),
    settleReply: (board, text) => new Promise(resolve => settlements.push({ board, text, resolve })),
  });
  let saves = 0;
  ctx.saveChat = async () => { saves++; };
  const byText = text => find(e => e.textContent === text);
  const oldButton = byText('补判本楼路线');
  oldButton.click();
  assert.ok(byText('正在补判本楼路线…'));
  assert.ok(byText('补判中…').disabled);
  oldButton.click();
  assert.equal(checks.length, 1);
  checks[0].reject(new Error('未知路由（收到 "move"）'));
  await nextTick();
  assert.ok(byText('补判失败：未知路由（收到 "move"）'));
  assert.equal(metadata(reply).turn.op, null);
  assert.equal(saves, 0);
  byText('重试补判').click();
  checks[1].resolve(verdict('stay'));
  await nextTick();
  assert.ok(byText('正在按本楼正文结算与更新路线…'));
  assert.equal(settlements[0].board.currentNodeId, 'dock');
  assert.equal(settlements[0].text, reply.mes);
  assert.equal(replay(ctx.chat).revision, 'start');
  settlements[0].resolve({ flags: [], recap: '已买下护腕并抵达栅栏。',
    choices: [{ id: 'dock_watch', actionTitle: '从栅栏去钟楼', actionPrompt: '我沿河边栅栏走向钟楼。' }],
  });
  await nextTick();
  assert.ok(byText('本楼路线已补判。'), find(e => e.className === 'sg-route-status')?.textContent);
  assert.ok(byText('我沿河边栅栏走向钟楼。'));
  assert.equal(replay(ctx.chat).board.currentNodeId, 'dock');
  assert.equal(replay(ctx.chat).board.nodes.dock.recap, '已买下护腕并抵达栅栏。');
  assert.deepEqual(metadata(reply).ops.map(op => op.kind), ['turn', 'settle']);
  assert.equal(saves, 1);
});

test('补判结算期间切换 Swipe 会中止请求，迟到的结果不写入新分支', async t => {
  let pending;
  const { ctx, reply, find, events } = setupRetry(t, '等等。', '你在港口等待。', {
    decide: async () => verdict('stay'),
    settleReply: (_board, _text, signal) => new Promise(resolve => { pending = { signal, resolve }; }),
  });
  find(e => e.textContent === '补判本楼路线').click();
  await nextTick();
  reply.swipe_id = 1;
  events.swiped();
  assert.equal(pending.signal.aborted, true);
  pending.resolve({ flags: [], recap: '你在港口等待。' });
  await nextTick();
  assert.equal(replay(ctx.chat).revision, 'start');
  assert.equal(find(e => e.textContent === '本楼路线已补判。'), undefined);
  assert.equal(find(e => e.textContent?.startsWith('补判失败')), undefined);
  reply.swipe_id = 0;
  assert.equal(metadata(reply).turn.op, null);
});

test('补判保存失败回滚裁决和正文结算，关闭楼后结算时只写裁决', async t => {
  let settlements = 0;
  const { app, ctx, reply } = setupRetry(t, '等等。', '你在港口等待。', {
    decide: async () => verdict('stay'),
    settleReply: async () => {
      settlements++;
      return { flags: [], recap: '你在港口等待。' };
    },
  });
  ctx.saveChat = async () => false;
  await assert.rejects(app.manual('retryTurn'), /棋盘保存失败/);
  assert.equal(settlements, 1);
  assert.equal(metadata(reply).turn.op, null);
  assert.deepEqual(metadata(reply).ops, []);
  assert.equal(replay(ctx.chat).revision, 'start');
  ctx.saveChat = async () => {};
  ctx.extensionSettings.storyGrid.postTurn = false;
  await app.manual('retryTurn');
  assert.equal(settlements, 1);
  assert.deepEqual(metadata(reply).ops.map(op => op.kind), ['turn']);
});

function completedChapter(board, outcome) {
  board.status = 'completed';
  board.nodes[board.currentNodeId].status = 'completed';
  board.currentNodeId = 'beacon';
  board.nodes.beacon.status = 'current';
  if (outcome) board.outcome = outcome;
  return board;
}

test('结局报告分别展示兑现因果、收获和未解遗留并标出结局基调', (t) => {
  const { state, byText, find, body } = setup(t);
  const board = completedChapter(state.board, {
    tone: 'bittersweet',
    summary: '海灯重新照亮航道。',
    payoffs: ['守卫认出了旧信物。', '渡船已离岸，众人只能滞留港区。'],
    aftermath: '船主次日会来索债。',
  });
  board.flags.push(
    { id: 'safe', kind: 'state', text: '港民安全撤离。' },
    { id: 'map', kind: 'clue', text: '找到旧航海图。' },
    { id: 'key', kind: 'hidden_key', text: '拿到铜钥匙。' },
    { id: 'debt', kind: 'cost', text: '欠船主一笔钱。' },
  );
  let opens = 0;
  renderChoices({ after: (node) => body.append(node) }, board, { start: () => opens++ });
  assert.ok(byText('👑 本章结局结算'));
  assert.ok(byText('点亮海灯'));
  assert.ok(byText('海灯重新照亮航道。'));
  const badge = find((e) => e.dataset.tone === 'bittersweet');
  assert.equal(badge?.textContent, '⚖️ 带憾收束');
  const group = (name) => {
    const heading = byText(name);
    assert.ok(heading, name);
    return [...heading.parentNode.descendants()].map((e) => e.textContent);
  };
  const groups = [
    ['终局兑现的因果', ['守卫认出了旧信物。', '渡船已离岸，众人只能滞留港区。']],
    ['本章收获', ['港民安全撤离。', '找到旧航海图。', '拿到铜钥匙。']],
    ['未解代价与下章余波', ['欠船主一笔钱。', '船主次日会来索债。']],
  ];
  for (const [title, entries] of groups) {
    for (const item of entries) {
      assert.ok(group(title).includes(item));
      for (const [other] of groups) if (other !== title) assert.ok(!group(other).includes(item));
    }
  }
  byText('开启下一章新副本').click();
  assert.equal(opens, 1);
});

test('旧章节无结构化结局时显示当前局势和无隐患文案', (t) => {
  const { state, byText, find, body } = setup(t);
  const board = completedChapter(state.board);
  renderChoices({ after: (node) => body.append(node) }, board, { start() {} });
  assert.ok(byText(board.nodes.beacon.situation));
  assert.ok(byText('本章未留明显隐患'));
  assert.equal(byText('终局兑现的因果'), undefined);
  assert.equal(byText('本章收获'), undefined);
  assert.equal(find((e) => e.dataset.tone), undefined);
});

test('结章地图展示结局摘要，开局时默认提交可取消的继承数据', async (t) => {
  const starts = [];
  const { map, state, byText, find, control } = setup(t, undefined, {
    start: async (options) => starts.push(options),
  });
  const board = completedChapter(state.board, {
    tone: 'turbulent',
    summary: '船队在险潮中找到新航路。',
    payoffs: ['补好了航标。'],
    aftermath: '潮水中还有动静。',
  });
  board.flags.push(
    { id: 'supply', kind: 'cost', text: '灯油耗尽。' },
    { id: 'ferry', kind: 'state', text: '船队已集结。' },
    { id: 'clue', kind: 'clue', text: '新航路通往北岸。' },
  );
  map.open();
  const mapEnding = find((e) => e.className === 'sg-settled');
  const mapContent = [...mapEnding.descendants()];
  assert.ok(mapContent.some((e) => e.dataset.tone === 'turbulent' && e.textContent === '🔥 险变收束'));
  assert.ok(mapContent.some((e) => e.textContent === '船队在险潮中找到新航路。'));
  assert.ok(mapContent.some((e) => e.textContent === '潮水中还有动静。'));
  byText('开启下一章新副本').click();

  const toggle = () => control('继承上一章结局与未解遗留');
  assert.equal(toggle()?.checked, true);
  const preview = find((e) => e.className === 'sg-inheritance-preview');
  const previewText = [...preview.descendants()].map((e) => e.textContent ?? '').join(' ');
  assert.match(previewText, /雾港来信.*点亮海灯.*险变收束.*1 项未解代价/);
  state.revision = 'settle';
  board.flags.push({ id: 'cargo', kind: 'cost', text: '货物被扣留。' });
  byText('生成棋盘').click();
  await new Promise(setImmediate);
  assert.deepEqual(starts[0]?.carryOver, {
    chapterTitle: '雾港来信',
    endingTitle: '点亮海灯',
    tone: 'turbulent',
    toneLabel: '险变收束',
    summary: '船队在险潮中找到新航路。',
    aftermath: '潮水中还有动静。',
    unresolvedCosts: ['灯油耗尽。', '货物被扣留。'],
    keyStates: ['船队已集结。', '新航路通往北岸。'],
  });

  map.start();
  toggle().checked = false;
  byText('生成棋盘').click();
  await new Promise(setImmediate);
  assert.equal(Object.hasOwn(starts[1], 'carryOver'), false);

  map.start();
  board.status = 'active';
  byText('生成棋盘').click();
  await new Promise(setImmediate);
  assert.equal(Object.hasOwn(starts[2], 'carryOver'), false);

  map.start();
  assert.equal(toggle(), undefined);
  byText('生成棋盘').click();
  await new Promise(setImmediate);
  assert.equal(Object.hasOwn(starts[3], 'carryOver'), false);
});

test('后来继续聊天时结局报告固定在结局楼，无锚点时只在地图展示', (t) => {
  const { body, find } = installDOM(t);
  const ending = new Element('div'), later = new Element('div');
  const anchor = new Map([[1, ending], [2, later]]);
  for (const element of anchor.values()) element.after = report => element.append(report);
  body.append(ending, later);
  const query = document.querySelector;
  document.querySelector = selector => {
    const match = selector.match(/^#chat \.mes\[mesid="(\d+)"\] \.mes_text$/);
    return match ? anchor.get(Number(match[1])) : query(selector);
  };
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = callback => { callback(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const ctx = {
    chatId: 'port', chat: [{}, { mes: '海灯亮了。' }, { mes: '你还想在港口看看吗？' }],
    extensionSettings: {}, setExtensionPrompt() {},
  };
  append(ctx.chat[0], { kind: 'start', id: 'start', board: fixture() });
  append(ctx.chat[1], {
    kind: 'turn',
    id: 'ending',
    base: 'start',
    decision: verdict('skip', {
      target: 'beacon',
      recap: '穿过封锁。',
      details: [detail('beacon')],
      outcome: { tone: 'complete', summary: '归港成功。', payoffs: ['海灯重亮。'], aftermath: '新航线开放。' },
    }),
  });
  const app = mount({ context: () => ctx });
  const report = () => find((e) => e.className === 'sg-route-bar');
  assert.equal(report()?.parentNode, ending);
  app.render();
  assert.equal(report()?.parentNode, ending);
  assert.deepEqual(later.children, []);
  anchor.delete(1);
  app.render();
  assert.equal(report(), undefined);
  app.map.open();
  assert.ok(find((e) => e.className === 'sg-settled'));
});

const recommendLabel = '开启新副本时推荐 3 条剧情方向（多 1 次轻量请求）';
const nextTick = () => new Promise(setImmediate);
function sampleDirections(baseGenre, batch = 1) {
  return [baseGenre, 'thriller', 'growth'].map((genre, index) => ({
    genre,
    title: ['码头旧友', '空船疑云', '新手掌舵'][index] + batch,
    summary: ['近处有熟人招手。', '无人认领的渡船浮在港内。', '船夫在栈桥上等一位学徒。'][index],
    continued: index === 0,
  }));
}

test('默认路线图 API 独立保存，配置改名、切换和删除时保持一致', t => {
  const { map, control, byText, settings } = setup(t);
  t.after(() => clearTimeout(notice.timer));
  map.open('settings');
  byText('API 连接').click();
  assert.equal(control('默认路线图 API').value, '');
  saveNamedConfig(byText, control, '新建配置', '地图');
  change(control('默认路线图 API'), '地图');
  saveNamedConfig(byText, control, '重命名', '地图新版');
  assert.equal(settings.mapApiConfig, '地图新版');
  change(control('API 配置'), '默认配置');
  assert.equal(control('默认路线图 API').value, '地图新版');
  change(control('API 配置'), '地图新版');
  const previous = globalThis.confirm;
  t.after(() => { globalThis.confirm = previous; });
  globalThis.confirm = () => true;
  byText('删除配置').click();
  assert.equal(settings.mapApiConfig, '');
  assert.equal(control('默认路线图 API').value, '');
});

test('手动与推荐开局可临时改选路线图 API，不重发推荐或传递密钥', async t => {
  const starts = [], requests = [];
  const { settings, map, control, byText } = setup(t, undefined, {
    recommend: async options => {
      requests.push(options);
      return sampleDirections(options.baseGenre, 1);
    },
    start: async options => { starts.push(options); },
  });
  settings.savedApiConfigs = [{ apiConfigName: '绘图', key: 'test-map-key' }];
  settings.mapApiConfig = '绘图';
  map.open();
  byText('AI 推荐新副本').click();
  await nextTick();
  assert.equal(control('本次路线图 API').value, '绘图');
  change(control('本次路线图 API'), '');
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(starts[0].mapApiConfig, '');
  byText('手动开启新副本').click();
  assert.equal(control('本次路线图 API').value, '绘图');
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(starts[1].mapApiConfig, '绘图');
  assert.equal(settings.apiConfigName, '默认配置');
  assert.equal(settings.mapApiConfig, '绘图');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].mapApiConfig, undefined);
  assert.doesNotMatch(JSON.stringify(starts), /test-map-key/);
});

test('开局目标字数刷新推荐和摘要，手动和推荐开局共享本章选择', async t => {
  const requests = [], starts = [];
  const { settings, map, control, byText, find } = setup(t, undefined, {
    recommend: async options => {
      requests.push(options);
      return sampleDirections(options.baseGenre, requests.length);
    },
    start: async options => { starts.push(options); },
  });
  settings.length = 'epic';
  map.open();
  byText('AI 推荐新副本').click();
  await nextTick();
  assert.equal(control('目标字数').value, 'epic');
  change(control('目标字数'), 'saga');
  await nextTick();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].targetLength, 'saga');
  assert.ok(find(e => e.textContent?.includes('列 · 4000 字以上')));
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(starts[0].targetLength, 'saga');
  byText('手动开启新副本').click();
  assert.equal(control('目标字数').value, 'epic');
  change(control('目标字数'), 'brief');
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(starts[1].targetLength, 'brief');
  assert.equal(settings.length, 'epic');
  assert.equal(requests.length, 2);
});

test('开局默认推荐，复用同进度缓存，按继承切换与换一批，选中方向可生成', async (t) => {
  assert.equal(DEFAULTS.recommendChapters, true);
  const requests = [], starts = [];
  const { map, state, body, byText, control } = setup(t, undefined, {
    recommendKey: () => 'port:4',
    recommend: async options => {
      requests.push(options);
      return sampleDirections(options.baseGenre, requests.length);
    },
    start: async options => { starts.push(options); },
  });
  const board = completedChapter(state.board, { tone: 'complete', summary: '海灯照亮了渡口。' });
  board.genre = 'custom';
  board.genreRule = '写港口的旧行规。';
  map.open();
  assert.ok(!byText('开启新副本'));
  byText('手动开启新副本').click();
  assert.equal(requests.length, 0);
  assert.ok(!control('故事类型').parentNode.parentNode.parentNode.hidden);
  assert.ok(!byText('AI 推荐新副本'));
  assert.ok(!byText('手动开启新副本'));
  byText('取消并返回路线图').click();
  byText('AI 推荐新副本').click();
  assert.ok(byText('正在结合当前剧情构思 3 条方向…'));
  assert.equal(byText('生成棋盘').disabled, true);
  assert.ok(!byText('AI 推荐新副本'));
  await nextTick();
  const cards = () => [...body.descendants()].filter(e => e.className === 'sg-rec-card');
  assert.equal(cards().length, 3);
  assert.equal(cards()[0]['aria-pressed'], 'true');
  assert.equal(cards()[0].dataset.selected, 'true');
  assert.ok(byText('延续当前'));
  assert.equal(requests[0].baseGenre, 'custom');
  assert.equal(requests[0].baseGenreRule, board.genreRule);
  assert.equal(requests[0].carryOver.summary, '海灯照亮了渡口。');

  byText('取消并返回路线图').click();
  byText('AI 推荐新副本').click();
  assert.equal(cards().length, 3);
  assert.equal(requests.length, 1);
  map.close();
  map.start();
  assert.equal(cards().length, 3);
  assert.equal(requests.length, 1);

  const inherit = control('继承上一章结局与未解遗留');
  inherit.checked = false;
  inherit.dispatchEvent(new Event('change'));
  await nextTick();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].carryOver, undefined);
  inherit.checked = true;
  inherit.dispatchEvent(new Event('change'));
  assert.equal(requests.length, 2);
  assert.ok(byText('码头旧友1'));

  byText('换一批推荐').click();
  await nextTick();
  assert.deepEqual(requests[2].avoidTitles, ['码头旧友1', '空船疑云1', '新手掌舵1']);
  assert.ok(byText('码头旧友3'));
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(starts[0].genre, 'custom');
  assert.equal(starts[0].genreRule, board.genreRule);
  assert.equal(starts[0].direction.title, '码头旧友3');

  for (const index of [1, 2]) {
    map.start();
    cards()[index].click();
    assert.deepEqual(cards().map(e => e['aria-pressed']), index === 1 ? ['false', 'true', 'false'] : ['false', 'false', 'true']);
    change(control('副本层数'), 8);
    change(control('自动生成每层上限'), 6);
    change(control('终点数量'), 4);
    byText('生成棋盘').click();
    await nextTick();
    const selected = sampleDirections('custom', 3)[index];
    assert.deepEqual(starts[index], {
      genre: selected.genre,
      adultMode: 'natural',
      direction: { title: selected.title, summary: selected.summary },
      layers: 8,
      maxPerLayer: 6,
      endings: '4',
      carryOver: requests[0].carryOver,
    });
  }
  assert.equal(requests.length, 3);
});

test('多批推荐可本地翻页、记住选卡、从旧批换新并开局，聊天进度变化时隔离历史', async t => {
  const requests = [], starts = [];
  let progress = 1;
  const { map, byText, body } = setup(t, undefined, {
    recommendKey: () => progress,
    recommend: async options => {
      requests.push(options);
      if (requests.length === 3) throw new Error('换批超时');
      return sampleDirections(options.baseGenre, requests.length);
    },
    start: async options => { starts.push(options); },
  });
  const cards = () => [...body.descendants()].filter(e => e.className === 'sg-rec-card');
  map.start();
  await nextTick();
  assert.ok(byText('第 1 / 1 批'));
  assert.ok(byText('上一批').disabled && byText('下一批').disabled);
  cards()[1].click();
  byText('换一批推荐').click();
  assert.equal(byText('生成棋盘').disabled, true);
  await nextTick();
  const previous = n => sampleDirections(requests[0].baseGenre, n).map(({ genre, title, summary }) => ({ genre, title, summary }));
  assert.deepEqual(requests[1].previousDirections, previous(1));
  assert.ok(byText('第 2 / 2 批'));
  cards()[2].click();
  byText('上一批').click();
  assert.ok(byText('码头旧友1'));
  assert.equal(cards()[1].dataset.selected, 'true');
  byText('下一批').click();
  assert.equal(cards()[2].dataset.selected, 'true');
  assert.equal(requests.length, 2);
  byText('上一批').click();
  byText('换一批推荐').click();
  await nextTick();
  assert.ok(byText('剧情方向推荐失败。换批超时'));
  assert.ok(byText('码头旧友1'));
  assert.equal(byText('生成棋盘').disabled, false);
  assert.deepEqual(requests[2].previousDirections, [...previous(1), ...previous(2)]);
  byText('重新推荐').click();
  await nextTick();
  assert.deepEqual(requests[3].previousDirections, requests[2].previousDirections);
  assert.ok(byText('第 3 / 3 批'));
  byText('上一批').click();
  map.close();
  map.start();
  assert.ok(byText('第 2 / 3 批'));
  assert.equal(requests.length, 4);
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(starts[0].direction.title, '新手掌舵2');
  progress++;
  map.start();
  await nextTick();
  assert.equal(requests[4].previousDirections, undefined);
  assert.ok(byText('第 1 / 1 批'));
  assert.ok(byText('上一批').disabled);
});

test('切换成人向档位立即更新推荐，回到自然发展只复用原先的推荐', async t => {
  const modes = [];
  const { map, control, byText } = setup(t, undefined, {
    recommend: async ({ baseGenre, adultMode }) => {
      modes.push(adultMode);
      return sampleDirections(baseGenre, modes.length);
    },
  });
  map.start();
  await nextTick();
  const mode = control('🔞 成人向内容');
  change(mode, 'focus');
  await nextTick();
  assert.ok(byText('码头旧友2'));
  change(mode, 'natural');
  assert.ok(byText('码头旧友1'));
  assert.deepEqual(modes, ['natural', 'focus']);
});

test('推荐可关闭且零调用，失败时可重试或改为手动生成', async (t) => {
  const starts = [];
  let calls = 0;
  const { map, byText, control, settings } = setup(t, undefined, {
    recommend: async () => { calls++; throw new Error('模拟接口超时'); },
    start: async options => { starts.push(options); },
  });
  map.open('settings');
  const enabled = control(recommendLabel);
  assert.equal(enabled.checked, true);
  enabled.checked = false;
  enabled.dispatchEvent(new Event('change'));
  assert.equal(settings.recommendChapters, false);
  map.open();
  assert.equal(byText('AI 推荐新副本'), undefined);
  byText('手动开启新副本').click();
  assert.ok(control('故事类型'));
  assert.equal(byText('✨ 查看 AI 推荐'), undefined);
  assert.equal(calls, 0);

  map.open('settings');
  const restored = control(recommendLabel);
  restored.checked = true;
  restored.dispatchEvent(new Event('change'));
  map.start();
  await nextTick();
  assert.ok(byText('剧情方向推荐失败。模拟接口超时'));
  assert.equal(byText('生成棋盘').disabled, true);
  byText('重新推荐').click();
  await nextTick();
  assert.equal(calls, 2);
  byText('改为手动填写').click();
  assert.ok(byText('✨ 查看 AI 推荐'));
  change(control('故事类型'), 'angst');
  control('主题偏好（可留空）').value = '港城重逢';
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(starts[0].genre, 'angst');
  assert.equal(starts[0].theme, '港城重逢');
  assert.equal(starts[0].direction, undefined);
  assert.equal(calls, 2);
});

test('挂载推荐随关闭、切换、进度变化和手动开局取消，忽略迟到结果', async (t) => {
  const { find } = installDOM(t);
  const byText = text => find(e => e.textContent === text);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = callback => { callback(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const events = {};
  const ctx = {
    chatId: 'a', chat: [{ mes: '港口的第一楼。' }],
    extensionSettings: { storyGrid: { genre: 'survival', recommendChapters: 'legacy' } },
    eventTypes: { CHAT_CHANGED: 'switch', MESSAGE_EDITED: 'edit', USER_MESSAGE_RENDERED: 'message' },
    eventSource: { on: (name, fn) => { events[name] = fn; } },
    saveChat: async () => {}, setExtensionPrompt() {},
  };
  const pending = [];
  const app = mount({
    context: () => ctx,
    director: {
      start: async () => fixture(),
      recommend: (options, signal) => new Promise(resolve => pending.push({ options, signal, resolve })),
    },
  });
  assert.equal(ctx.extensionSettings.storyGrid.genre, 'survival');
  assert.equal(ctx.extensionSettings.storyGrid.recommendChapters, true);
  app.map.open();
  assert.equal(pending[0].options.baseGenre, 'survival');
  find(e => e.id === 'sg-board-modal').close();
  assert.equal(pending[0].signal.aborted, true);
  pending[0].resolve(sampleDirections('survival'));

  app.map.open();
  byText('改为手动填写').click();
  assert.equal(pending[1].signal.aborted, true);
  byText('✨ 查看 AI 推荐').click();
  ctx.chatId = 'b';
  ctx.chat = [{ mes: '另一段聊天。' }];
  events.switch();
  assert.equal(pending[2].signal.aborted, true);
  pending[2].resolve(sampleDirections('survival', 99));
  await nextTick();
  assert.equal(byText('码头旧友99'), undefined);
  byText('重新推荐').click();
  pending[3].resolve(sampleDirections('survival', 4));
  await nextTick();
  assert.ok(byText('码头旧友4'));

  ctx.chat.push({ is_user: true, mes: '我向栈桥走去。' });
  events.message();
  assert.equal(byText('码头旧友4'), undefined);
  byText('重新推荐').click();
  assert.equal(pending.length, 5);
  ctx.chat.at(-1).mes = '改为回码头。';
  events.edit();
  assert.equal(pending[4].signal.aborted, true);
  byText('重新推荐').click();
  await app.manual('start', {});
  assert.equal(pending[5].signal.aborted, true);
  assert.equal(replay(ctx.chat).board.genre, 'adventure');
  app.map.close();
});

test('生成推荐棋盘期间进度更新不闪现已改变提示', async (t) => {
  let progress = 0;
  let renderedStaleWarning;
  const { map, byText } = setup(t, undefined, {
    recommendKey: () => progress,
    recommend: async ({ baseGenre }) => sampleDirections(baseGenre),
    start: async () => {
      progress++;
      map.render();
      renderedStaleWarning = Boolean(byText('聊天或棋盘已改变，请按当前进度重新推荐。'));
    },
  });
  map.start();
  await nextTick();
  byText('生成棋盘').click();
  await nextTick();
  assert.equal(renderedStaleWarning, false);
  assert.ok(byText('AI 推荐新副本'));
});

test('暂停扩展与关闭推荐分别显示原因，均不调用裁判', async (t) => {
  const { find } = installDOM(t);
  const byText = text => find(e => e.textContent === text);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  const ctx = {
    chatId: 'port', chat: [{ mes: '码头上的旧友。' }],
    extensionSettings: { storyGrid: { enabled: false, recommendChapters: true } },
    setExtensionPrompt() {},
  };
  let calls = 0;
  const app = mount({ context: () => ctx, director: {
    recommend: async ({ baseGenre }) => { calls++; return sampleDirections(baseGenre); },
  } });
  app.map.start();
  await nextTick();
  assert.ok(byText('剧情方向推荐失败。请先在设置中启用剧情棋盘'));

  ctx.extensionSettings.storyGrid.enabled = true;
  ctx.extensionSettings.storyGrid.recommendChapters = false;
  byText('重新推荐').click();
  await nextTick();
  assert.ok(byText('剧情方向推荐失败。剧情方向推荐已关闭'));
  assert.equal(calls, 0);
});

test('正文重生成和裁判配置更新使推荐缓存失效，界面设置沿用缓存', async (t) => {
  const { find } = installDOM(t);
  const byText = text => find(e => e.textContent === text);
  document.addEventListener = () => {};
  globalThis.requestAnimationFrame = callback => { callback(); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.storyGridInterceptor;
  });
  let received;
  const reply = { mes: '第一版正文。', swipe_id: 0 };
  const ctx = {
    chatId: 'port', chat: [reply],
    extensionSettings: { storyGrid: { mode: 'custom', url: 'https://one.test/v1', model: 'logic-old', lore: true } },
    eventTypes: { MESSAGE_RECEIVED: 'received' },
    eventSource: { on: (_name, callback) => { received = callback; } },
    setExtensionPrompt() {},
  };
  const requests = [];
  const app = mount({ context: () => ctx, director: {
    recommend: async ({ baseGenre }) => {
      const { model, lore } = ctx.extensionSettings.storyGrid;
      requests.push({ model, lore });
      return sampleDirections(baseGenre, requests.length);
    },
  } });
  const reopen = async () => {
    app.map.close();
    app.map.open();
    await nextTick();
  };
  await reopen();
  assert.ok(byText('码头旧友1'));
  await received(0, 'quiet');
  await received(0, 'dryRun');
  await reopen();
  assert.equal(requests.length, 1);
  assert.ok(byText('码头旧友1'));

  reply.mes = '重新生成后的正文。';
  await received(0, 'regenerate');
  assert.equal(ctx.chat.length, 1);
  assert.equal(reply.swipe_id, 0);
  assert.equal(byText('码头旧友1'), undefined);
  assert.ok(byText('聊天或棋盘已改变，请按当前进度重新推荐。'));
  await reopen();
  assert.ok(byText('码头旧友2'));

  const s = ctx.extensionSettings.storyGrid;
  s.model = 'logic-new';
  await reopen();
  assert.ok(byText('码头旧友3'));
  s.lore = false;
  await reopen();
  assert.ok(byText('码头旧友4'));
  s.floatingMap = !s.floatingMap;
  s.actionMode = 'send';
  await reopen();
  assert.ok(byText('码头旧友4'));
  assert.deepEqual(requests, [
    { model: 'logic-old', lore: true }, { model: 'logic-old', lore: true },
    { model: 'logic-new', lore: true }, { model: 'logic-new', lore: false },
  ]);
  s.url = 'https://two.test/v1';
  await reopen();
  assert.ok(byText('码头旧友5'));
  s.url = ' https://two.test/v1/chat/completions ';
  await reopen();
  assert.equal(requests.length, 5);
  assert.ok(byText('码头旧友5'));
  s.customParams = '{"top_p":0.8}';
  await reopen();
  assert.ok(byText('码头旧友6'));
  assert.equal(s.narrativeMode, 'interactive');
  s.narrativeMode = 'detailed';
  await reopen();
  assert.ok(byText('码头旧友7'));
  s.viaTavern = true;
  await reopen();
  assert.ok(byText('码头旧友8'));
});

test('推演时禁用章节继承，失败后立即移除过时推荐并恢复复选框', async (t) => {
  let progress = 0;
  let rejectStart;
  t.after(() => clearTimeout(notice.timer));
  const { map, byText, control, state } = setup(t, undefined, {
    recommendKey: () => progress,
    recommend: async ({ baseGenre }) => sampleDirections(baseGenre),
    start: () => new Promise((_, reject) => { rejectStart = reject; }),
  });
  completedChapter(state.board, { tone: 'complete', summary: '海灯照亮了渡口。' });
  map.start();
  await nextTick();
  const inherit = control('继承上一章结局与未解遗留');
  assert.ok(!inherit.disabled);
  byText('生成棋盘').click();
  assert.equal(inherit.disabled, true);
  progress++;
  map.render();
  assert.ok(byText('码头旧友1'));
  rejectStart(new Error('模拟推演失败'));
  await nextTick();
  assert.equal(inherit.disabled, false);
  assert.equal(byText('码头旧友1'), undefined);
  assert.ok(byText('聊天或棋盘已改变，请按当前进度重新推荐。'));
  assert.ok(byText('重新推荐'));
});


test('当前末楼已判路但缺少结算，地图和路线栏均可补结算且只落盘一次', async t => {
  let calls = 0, finish;
  const h = setupRetry(t, '接过铜钥匙', '船长把铜钥匙交给我。', {
    decide: assert.fail,
    settleReply: async (board, text, signal, coop, options) => {
      calls++;
      assert.equal(board.currentNodeId, 'inn');
      assert.equal(options.playerInput, h.ctx.chat[1].mes);
      return new Promise(resolve => { finish = resolve; });
    },
  });
  t.after(() => clearTimeout(notice.timer));
  const turn = { kind: 'turn', id: 'move', base: 'start', decision: verdict('skip', {
    target: 'inn', recap: '抵达驿站。', details: ['inn', 'beacon', 'cove'].map(detail),
  }) };
  append(h.reply, turn);
  writeMetadata(h.reply, { turn: { base: 'start', input: h.ctx.chat[1].mes, op: turn } });
  h.app.map.open();
  h.app.render();
  const label = '补结算本楼';
  const buttons = h.find(e => e.className === 'sg-route-bar');
  const bottom = [...buttons.descendants()].find(e => e.textContent === label);
  const warning = h.find(e => e.id === 'sg-settlement-warning');
  const map = warning && [...warning.descendants()].find(e => e.textContent === label);
  assert.ok(bottom && map);
  bottom.click();
  map.click();
  assert.equal(calls, 1);
  assert.ok(h.find(e => e.textContent === '补结算中…')?.disabled);
  finish({ recap: '拿到铜钥匙', flags: [{ id: 'key', kind: 'hidden_key', text: '铜钥匙' }] });
  await new Promise(setImmediate);
  assert.deepEqual(metadata(h.reply).ops.map(op => op.kind), ['turn', 'settle']);
  assert.equal(replay(h.ctx.chat).board.currentNodeId, 'inn');
  assert.ok(replay(h.ctx.chat).board.flags.some(flag => flag.id === 'key'));
  assert.equal(h.find(e => e.textContent === label), undefined);
});


for (const phase of ['judge', 'save']) {
  test('自动结算失败后在补结算入口显示失败环节 · ' + phase, async t => {
    let fail = true, requests = 0, saves = 0;
    const h = setupRetry(t, '接过铜钥匙', '船长把铜钥匙交给我。', {
      decide: async () => verdict('stay'),
      settleReply: async () => {
        requests++;
        if (phase === 'judge' && fail) throw Error('模拟超时');
        return { recap: '收到钥匙', flags: [] };
      },
    });
    t.after(() => clearTimeout(notice.timer));
    h.ctx.chat.pop();
    h.ctx.saveChat = async () => ++saves !== 3 || phase !== 'save';
    await globalThis.storyGridInterceptor(null, 0, null, 'normal');
    h.ctx.chat.push(h.reply);
    await h.events.received(2, 'normal');
    await nextTick();
    const status = h.find(e => e.className === 'sg-route-status' && e.role === 'alert');
    assert.match(status.children[0].textContent, phase === 'judge'
      ? /^结算请求或结果校验失败：模拟超时$/ : /^结算保存失败：棋盘保存失败$/);
    assert.deepEqual(metadata(h.reply).ops.map(op => op.kind), ['turn']);
    fail = false;
    h.find(e => e.textContent === '重试补结算').click();
    await nextTick();
    assert.equal(requests, 2);
    assert.deepEqual(metadata(h.reply).ops.map(op => op.kind), ['turn', 'settle']);
  });
}

for (const type of ['crisis', 'mystery']) test('智能节省：推演时隐藏占位卡，漏写行动可原地重试，只落一次位移和代价 · ' + type, async t => {
  const prompts = [];
  let finish;
  const director = createDirector(() => h.ctx, () => h.ctx.extensionSettings.storyGrid, async (_ctx, _s, p) => {
    prompts.push(p);
    if (prompts.length === 1) return new Promise(resolve => { finish = resolve; });
    return { flags: [], recap: h.reply.mes, details: [detail('gate')],
      choices: [{ id: 'watch_gate', actionTitle: '穿过旧闸门', actionPrompt: '我拿着通行证来到了闸门。' }] };
  });
  const h = setupRetry(t, fixture().edges[0].actionPrompt, '守卫给了通行证。', director);
  t.after(() => clearTimeout(notice.timer));
  const { chat } = h.ctx;
  chat.pop();
  metadata(chat[0]).ops[0].board.nodes.watch.type = type;
  h.app.engine.select(routes(replay(chat).board)[0]);
  await globalThis.storyGridInterceptor(null, 0, null, 'normal');
  assert.equal(prompts.length, 0);
  chat.push(h.reply);
  await h.events.received(2, 'normal');
  await nextTick();
  h.app.map.open();
  assert.equal(prompts.length, 1);
  assert.ok(h.find(e => e.textContent === '正在推演下一步行动…'));
  assert.ok(h.find(e => e.textContent === '🗺️ 剧情棋盘（正在推演下一步行动…）'));
  assert.equal(h.find(e => e.className === 'sg-route-card'), undefined);
  assert.equal(h.find(e => e.textContent === '填入此路线草稿'), undefined);
  finish({ flags: [], recap: h.reply.mes, details: [detail('gate')], choices: [] });
  await nextTick();
  assert.equal(replay(chat).board.nodes.gate.hydrated, false);
  if (type === 'mystery') assert.equal(replay(chat).board.nodes.watch.revealed, true);
  assert.equal(h.find(e => e.className === 'sg-route-card'), undefined);
  assert.ok(h.find(e => e.textContent?.includes('尚未推演下一步行动')));
  h.find(e => e.textContent === '重试补结算').click();
  await nextTick();
  assert.equal(prompts.length, 2);
  assert.ok(prompts.every(p => p.includes('推演下一步行动')));
  assert.deepEqual(metadata(h.reply).ops.map(op => op.kind), ['turn', 'settle']);
  const { board } = replay(chat);
  assert.equal(board.currentNodeId, 'watch');
  assert.equal(board.flags.filter(f => f.kind === 'cost').length, 1);
  assert.equal(routes(board)[0].actionTitle, '穿过旧闸门');
  if (type === 'mystery') assert.equal(board.nodes.watch.revealed, true);
  assert.ok(h.find(e => e.className === 'sg-route-card'));
});

test('存档核对模式默认智能，三档可选择并保存',t=>{
  const {body,find}=installDOM(t);
  const s=structuredClone(DEFAULTS), saved=[];
  const render=()=>renderSettings(body,s,{profiles:()=>[],save:()=>saved.push(s.saveVerification)});
  const field=()=>find(n=>n.textContent==='存档核对模式').parentNode.children[1];
  render();
  assert.equal(field().value,'smart');
  assert.deepEqual(field().children.map(o=>o.value),['smart','strict','light']);
  for(const value of ['strict','light','smart']){
    change(field(),value);
    render();
    assert.equal(field().value,value);
  }
  assert.deepEqual(saved,['strict','light','smart']);
});

test('补判读正文偏好时切换 Swipe，不结算也不写入原楼', async t => {
  const { app, ctx, reply } = setupRetry(t, '等等。', '你在港口等待。', {
    decide: async () => verdict('stay'),
    settleReply: assert.fail,
  });
  ctx.loadWorldInfo = async () => {
    reply.swipe_id = 1;
    return { entries: {} };
  };
  await assert.rejects(app.manual('retryTurn'), /聊天或棋盘已改变/);
  assert.equal(replay(ctx.chat).revision, 'start');
  reply.swipe_id = 0;
  assert.equal(metadata(reply).turn.op, null);
});

test('开新章等候终局结算，继承正文修正的余波和收获，不重发结算', async t => {
  let finish, inherited, calls = 0;
  const h = setupRetry(t, '去海灯', '', {
    decide: async () => verdict('skip', { target:'beacon', recap:'抵达海灯', outcome:endingOutcome(), details:[detail('beacon')] }),
    settleReply: () => { calls++; return new Promise(resolve => { finish = resolve; }); },
    start: async options => { inherited = options.carryOver; return fixture(); },
  });
  h.ctx.chat.pop();
  await h.app.engine.intercept();
  const reply = {mes:'众人拿回了账本。'};
  h.ctx.chat.push(reply);
  await h.events.received(2,'normal');
  await nextTick();
  const carryOver = chapterCarryOver(replay(h.ctx.chat).board);
  assert.ok(carryOver.aftermath);
  const start = h.app.manual('start', { carryOver });
  await nextTick();
  assert.equal(inherited, undefined);
  finish({recap:reply.mes, flags:[{id:'ledger',kind:'clue',text:'追回账本'}], carryFlagIds:['ledger'], remainingAftermath:''});
  await start;
  assert.equal(calls, 1);
  assert.equal(inherited.aftermath, '');
  assert.deepEqual(inherited.keyStates, ['追回账本']);
  assert.deepEqual(metadata(reply).ops.map(o=>o.kind), ['turn','settle','start']);
});

test('极简模式首次补算已编辑的终局，用一次请求修正本楼评分并保留旧分', async t => {
  const calls = [];
  const h = setupRetry(t, '去海灯', '', {
    decide: async () => {
      calls.push('turn');
      return verdict('skip', { target:'beacon', recap:'抵达', outcome:endingOutcome(), details:[detail('beacon')],
        achievements:{core:'holding', coreReason:'修好了灯', updates:[{id:'beacon.1',level:2,reason:'修复',finalAction:true}]} });
    },
    settleReply: async (board,text,_signal,_coop,options) => {
      calls.push('settle');
      assert.equal(text,'海灯彻底毁了。');
      assert.equal(options.forecast.goals[1][2], 2);
      return {recap:text,flags:[],achievements:{core:'failed',coreReason:text,updates:[]},
        endingReview:{tone:'turbulent',payoffs:[text]}};
    },
  });
  const initial = metadata(h.ctx.chat[0]).ops[0].board;
  initial.achievements = makeBook(initial, {beacon:{achievements:['修灯','找到船长','求援'].map(name=>({name,goal:name}))}});
  Object.assign(initial.achievements.items[1], {level:2,reason:'船长已经获救'});
  h.ctx.extensionSettings.storyGrid.judgeMode = 'minimal';
  h.ctx.chat.pop();
  await h.app.engine.intercept();
  const reply = {mes:'灯修好了。'};
  h.ctx.chat.push(reply);
  await h.events.received(2,'normal');
  assert.deepEqual(calls, ['turn']);
  assert.equal(replay(h.ctx.chat).board.outcome.score.total, 70);
  reply.mes = '海灯彻底毁了。';
  selectReplyBody(reply, '灯修好了。');
  await h.app.manual('resettle');
  const b = replay(structuredClone(h.ctx.chat)).board;
  assert.equal(b.outcome.score.total, 30);
  assert.equal(b.outcome.score.core, 'failed');
  assert.equal(b.achievements.items[1].reason, '船长已经获救');
  assert.equal(b.currentNodeId,'beacon');
  assert.deepEqual(calls, ['turn','settle']);
});

test('补判自由行动要求重绘时，取消保留正文和原图，不再发楼后请求', async t => {
  let calls = 0;
  const h = setupRetry(t, '离开港口', '雾港消失在视野中。', {
    decide: async () => replan(),
    settleReply: async () => { calls++; return {flags:[], recap:'离开'}; },
  });
  const pending = h.app.manual('retryTurn');
  await nextTick();
  h.find(e => e.textContent === '保留原路线').click();
  await assert.rejects(pending, /已取消重绘/);
  assert.equal(calls, 0);
  assert.equal(h.reply.mes,'雾港消失在视野中。');
  assert.equal(metadata(h.reply).turn.op,null);
  assert.equal(replay(h.ctx.chat).revision,'start');
});
