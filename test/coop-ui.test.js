import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareBoard } from '../src/board.js';
import { applyCoopAction, emptyCoop, queuedCoop } from '../src/coop-model.js';
import { notice } from '../src/dom.js';
import { generateChapterSkeleton } from '../src/mapgen.js';
import { DEFAULTS } from '../src/types.js';
import { fillRoute, renderChoices } from '../src/ui-choices.js';
import { createMap, presentation } from '../src/ui-map.js';
import { renderSettings } from '../src/ui-settings.js';
import { Element, installDOM } from './dom-fixture.js';
import { fixture } from './fixture.js';

const tick = () => new Promise(setImmediate);
const change = control => control.dispatchEvent(new Event('change'));

function setup(t, actions = {}) {
  const { body, find } = installDOM(t);
  const byText = text => find(e => e.textContent === text);
  const field = (text, parent = body) => [...parent.descendants()].find(e => e.textContent === text)?.parentNode.children[1];
  const snapshot = { board: prepareBoard(fixture()), coop: emptyCoop() };
  const settings = { ...DEFAULTS, recommendChapters: false };
  let chatId = 'port';
  const calls = [];
  const handlers = {
    chatKey: () => chatId,
    undo() {},
    coop: async a => {
      calls.push(a);
      if (['edit','add','delete','correct'].includes(a.type)) snapshot.coop = applyCoopAction(snapshot.coop,
        a.type === 'add' ? { ...a, id: 'p' + calls.length, createdAt: 'today' } : a);
      if (a.type === 'settings') Object.assign(settings, a.values);
    },
    ...actions,
  };
  const map = createMap({ state: () => snapshot, actions: handlers, settings: () => settings,
    settingsView: b => renderSettings(b, settings, { save() {}, bookStatus: handlers.bookStatus,
      refreshBook: () => handlers.coop({ type: 'refreshBook' }) }) });
  const add = (id, name, affinity = 30) => {
    snapshot.coop = applyCoopAction(snapshot.coop, { type: 'add', id, name, initialAffinity: affinity, rankPlan: 4, createdAt: 'today' });
  };
  t.after(() => clearTimeout(notice.timer));
  return { body, find, byText, field, snapshot, settings, calls, map, add, chat: id => { chatId = id; } };
}

function place(board, where = 'watch', extra = {}) {
  const n = board.nodes[where];
  n.type = 'coop';
  n.coop = { characterId: 'a', characterName: '菲碧', targetRank: 3, totalTurns: 3, turnsPlayed: 1,
    status: 'pending', stage: 'opening', requiresRelationship: true, confirmedRelationship: '', playerResponded: false,
    capsule: { title: '围栏之约', coreIssue: '信任凯特', beatPlan: ['切入','选择','回应'] }, ...extra };
  return n;
}

test('Coop 设置切换触发方式，手动入口只列出就绪角色，非地图模式隐藏开局勾选', async t => {
  const {map, add, field, byText, settings, calls} = setup(t);
  add('a','菲碧');
  add('b','阿晴',2);
  map.open('coop','settings');
  const mode = field('羁绊事件触发方式');
  assert.equal(mode.value,'map');
  assert.deepEqual([...mode.children].map(o => o.value), ['map','manual','auto','always']);
  mode.value = 'manual';
  change(mode);
  await tick();
  assert.equal(settings.coopTrigger,'manual');
  assert.equal(field('开启新副本时默认勾选待编入 Coop'),undefined);
  byText('管理角色').click();
  assert.ok(byText('手动触发 · 菲碧'));
  assert.ok(!byText('手动触发 · 阿晴'));
  byText('当前事件').click();
  byText('手动触发 · 菲碧').click();
  await tick();
  assert.deepEqual(calls.at(-1), {type:'trigger',id:'a'});
  for (const next of ['manual','always','auto']) {
    settings.coopTrigger=next;
    map.start();
    assert.equal(field('菲碧 · Rank 1'),undefined);
  }
  settings.coopTrigger='map';
  map.start();
  assert.ok(field('菲碧 · Rank 1').checked);
});

test('三顶层页签、待编入角标、聚焦草稿与同聊天刷新，切换存档清除旧草稿', t => {
  const { map, add, byText, field, snapshot, chat } = setup(t);
  add('a', '菲碧');
  map.open();
  const tab = byText('♡ Coop 羁绊');
  assert.ok(byText('路线图') && byText('设置'));
  assert.equal(tab.children[0].textContent, '1');
  tab.click();
  for (const label of ['管理角色','当前事件','历阶摘要','Coop 设置']) assert.ok(byText(label));
  const draft = field('主名');
  draft.value = '尚未保存的名字';
  draft.focus();
  snapshot.coop.pendingQueue = [];
  map.render();
  assert.equal(field('主名'), draft);
  assert.equal(draft.value, '尚未保存的名字');
  assert.equal(byText('♡ Coop 羁绊').children[0].hidden, true);
  chat('new');
  snapshot.coop = emptyCoop();
  map.render();
  assert.notEqual(field('主名'), draft);
  assert.equal(field('主名').value, '');
  assert.ok(byText('本聊天尚未添加剧情人物。'));
});

test('管理角色：切换阶数预览，校验别名、保存与编辑锁定阶数、删除二次确认', async t => {
  const { map, field, byText, find, calls, snapshot } = setup(t);
  map.open('coop');
  const radio = find(e => e.type === 'radio' && e.value === '7');
  radio.checked = true;
  change(radio);
  assert.ok(byText('门槛 15 / 30 / 45 / 60 / 75 / 90 / 100 · Rank 6 确认关系'));
  field('主名').value = '菲碧';
  field('别名（最多 12 个）').value = Array.from({ length: 13 }, (_, i) => 'a' + i).join(',');
  byText('添加角色').click();
  await tick();
  assert.equal(calls.length, 0);
  field('别名（最多 12 个）').value = '小菲，菲菲';
  field('初始好感').value = '15';
  byText('添加角色').click();
  await tick();
  assert.deepEqual(calls[0], { type: 'add', name: '菲碧', aliases: ['小菲','菲菲'], notes: '', rankPlan: 7, initialAffinity: 15 });
  assert.ok(byText('已就绪 · 待编入下章'));
  assert.equal(find(e => e.id === 'sg-notice').textContent, '已添加角色');
  const edit = byText('编辑角色').parentNode;
  assert.ok(byText('已锁定 7 阶方案'));
  field('补充设定', edit).value = '熟悉东侧围栏';
  byText('保存角色修改').click();
  await tick();
  assert.equal(find(e => e.id === 'sg-notice').textContent, '已保存角色修改');
  assert.equal(snapshot.coop.characters.p1.notes, '熟悉东侧围栏');
  assert.equal(snapshot.coop.characters.p1.rankPlan, 7);
  const remove = byText('删除角色');
  assert.ok(remove.classList.contains('sg-danger'));
  remove.click();
  assert.deepEqual(calls.map(a => a.type), ['add', 'edit']);
  byText('确认删除角色').click();
  await tick();
  assert.deepEqual(snapshot.coop.pendingQueue, []);
  assert.equal(find(e => e.id === 'sg-notice').textContent, '已删除角色');
});

test('定位已编入格子后切回路线图，选中对应节点和详情', t => {
  const { map, snapshot, byText, find, add } = setup(t);
  add('a', '菲碧');
  const node = place(snapshot.board);
  map.open('coop');
  byText('当前事件').click();
  assert.ok(byText('第 2 层 · 菲碧 · 可前往'));
  byText('定位到路线图').click();
  assert.equal(byText('路线图')['aria-pressed'], 'true');
  const selected = find(e => e.dataset.nodeId === node.id && e.dataset.selected === 'true');
  assert.equal(selected.dataset.type, 'coop');
  assert.ok(find(e => e.tagName === 'H3' && e.textContent === '💎 ' + node.title));
});

test('关系确认按钮等真实回应，页签与路线栏共享操作；事件核对与未演部分重设携带输入', async t => {
  const { map, byText, field, snapshot, calls, add } = setup(t);
  add('a', '菲碧');
  const n = place(snapshot.board, 'dock', { status: 'active' });
  map.open('coop');
  assert.equal(byText('♡ Coop 羁绊').children[0].textContent, '演出中');
  byText('当前事件').click();
  assert.ok(byText('幕后计划（含剧透）'));
  assert.equal(byText('确认为恋人').disabled, true);
  n.coop.playerResponded = true;
  map.render();
  byText('确认为恋人').click();
  await tick();
  assert.deepEqual(calls.at(-1), { type: 'confirm', id: 'a', relationship: 'lover' });
  assert.ok(byText('已确认为恋人'));
  byText('核对并补齐归档').click();
  await tick();
  assert.deepEqual(calls.at(-1), { type: 'archive', id: 'a' });
  assert.ok(byText('已补齐本阶归档'));
  field('额外要求（可留空）').value = '沿用围栏';
  byText('生成未演部分').click();
  await tick();
  assert.deepEqual(calls.at(-1), { type: 'regenerate', id: 'a', extra: '沿用围栏' });
  assert.ok(byText('已重新生成未演部分'));
  field('本次失败的实际后果').value = '目击者离开营地';
  byText('核对失败并记录').click();
  await tick();
  assert.deepEqual(calls.at(-1), { type: 'fail', id: 'a', reason: '目击者离开营地' });
  assert.ok(byText('已记录本次失败'));
  map.close();
  const anchor = new Element('article');
  anchor.after = node => anchor.append(node);
  renderChoices(anchor, snapshot.board, { coop: action => calls.push(action), refresh() {} });
  assert.equal([...anchor.descendants()].find(e => e.textContent === '↻ 重推下格路线'), undefined);
  const confirm = [...anchor.descendants()].find(e => e.textContent === '确认为挚友/伙伴');
  confirm.click();
  await tick();
  assert.deepEqual(calls.at(-1), { type: 'confirm', id: 'a', relationship: 'friend' });
  n.coop.confirmedRelationship = 'friend';
  anchor.replaceChildren();
  renderChoices(anchor, snapshot.board, { coop: () => assert.fail(), refresh() {} });
  assert.equal([...anchor.descendants()].find(e => e.className === 'sg-coop-confirm'), undefined);
});

test('历阶摘要可切角色、修正与查看失败和互动；同聊天导入、设置、世界书刷新', async t => {
  const { map, snapshot, byText, field, calls, add, settings } = setup(t, {
    bookStatus: () => ({ synced: true, message: '世界书已就绪' }),
  });
  add('a','菲碧');
  add('b','凯特');
  const p = snapshot.coop.characters.b;
  const summary = { rank: 1, summary: '看见河岸', choice: '渡河', result: '重逢', change: '信任队友', openThreads: ['线索'], resolvedThreads: [] };
  Object.assign(p, { rank: 1, relationship: 'friend', summaries: [summary], failures: [{rank: 2,reason:'失去钥匙'}],
    affinityLog: [{floor: 3, frozen: true, proposed: -4, delta: 0, reason: '迟到', affinity: 60}] });
  map.open('coop');
  byText('历阶摘要').click();
  const picker = field('选择角色');
  picker.value = 'b';
  change(picker);
  assert.ok(byText('关系路线 · 挚友/伙伴') && byText('未回收伏笔 · 线索') && byText('Rank 2 · 失去钥匙'));
  assert.ok(byText('最近互动处理') && byText('第 3 楼 · 锁定，已跳过 · 好感 60/100 · 迟到'));
  field('本阶摘要').value = '补记了渡河者';
  byText('保存本阶修正').click();
  await tick();
  assert.ok(byText('已保存摘要修正'));
  assert.equal(snapshot.coop.characters.b.summaries[0].summary, '补记了渡河者');
  byText('Coop 设置').click();
  assert.ok(byText('在同名世界书中编辑并启用条目即可覆盖默认。关闭或留空时用内置写法。蓝图保留 ## Rank N 标题，只读当前阶。preThink 可选，用于一句可公开的创作方向。'));
  assert.ok(byText('世界书已就绪') && byText('运行状态与诊断'));
  const turns = field('新事件默认轮数');
  turns.value = '2';
  change(turns);
  await tick();
  assert.equal(settings.coopTurns, 2);
  const file = field('恢复同聊天档案');
  file.files = [{ text: async () => '{"owner":"port"}' }];
  change(file);
  await tick();
  assert.ok(byText('已恢复当前聊天档案'));
  assert.deepEqual(calls.at(-1), { type: 'import', text: '{"owner":"port"}' });
  byText('刷新提示词世界书').click();
  await tick();
  assert.deepEqual(calls.at(-1), { type: 'refreshBook' });
  byText('设置').click();
  assert.ok(byText('专属提示词世界书') && byText('世界书已就绪'));
});

test('重开优先列出旧图未演邀约，允许取消，演出中不重复编入', async t => {
  let ids;
  const { map, add, byText, field, snapshot, settings } = setup(t, {
    start: async options => { ids = options.coopIds; },
  });
  add('b', '凯特');
  add('a', '菲碧');
  const roster = snapshot.coop;
  const node = place(snapshot.board, 'watch', { targetRank: 1, turnsPlayed: 0 });
  snapshot.coop = queuedCoop(roster, snapshot.board);
  assert.deepEqual(snapshot.coop.pendingQueue, ['b']);
  map.start();
  byText('生成棋盘').click();
  assert.deepEqual(ids, ['a', 'b']);
  await tick();
  map.start();
  const invite = field('菲碧 · Rank 1');
  assert.ok(invite?.checked);
  invite.checked = false;
  change(invite);
  byText('生成棋盘').click();
  assert.deepEqual(ids, ['b']);
  await tick();
  settings.coopAutoSelect = false;
  map.start();
  assert.equal(field('菲碧 · Rank 1').checked, false);
  settings.coopAutoSelect = true;
  node.coop.status = 'active';
  snapshot.board.currentNodeId = node.id;
  snapshot.coop = queuedCoop(roster, snapshot.board);
  map.start();
  assert.equal(field('菲碧 · Rank 1'), undefined);
  assert.ok(field('凯特 · Rank 1').checked);
});

test('开局支持多选和取消，切到 Coop 保留后台推演、可返回进度或中断', async t => {
  let submission, finish;
  let capsuleBusy = false;
  const { map, byText, field, snapshot, add, settings, calls } = setup(t, {
    start: (options, signal) => new Promise(resolve => { submission = { options, signal }; finish = resolve; }),
    coopBusy: () => capsuleBusy,
  });
  add('a','菲碧');
  add('b','凯特');
  add('c','艾伦');
  map.start();
  const label = '💎 本章编入的 Coop 羁绊格';
  assert.ok(byText(label));
  assert.ok(field('菲碧 · Rank 1').checked && field('凯特 · Rank 1').checked && field('艾伦 · Rank 1').checked);
  field('凯特 · Rank 1').checked = false;
  change(field('凯特 · Rank 1'));
  byText('生成棋盘').click();
  assert.deepEqual(submission.options.coopIds, ['a','c']);
  const { layers, maxPerLayer: width, endings, seed } = submission.options;
  const skeleton = generateChapterSkeleton({ layers, width, endings, seed, includeHidden: true });
  const capacity = Object.values(skeleton.nodes).filter(n => n.layer > 0 && (n.layer + 1) * 2 <= layers).length;
  assert.ok(byText('已选 2 人 · 前半程可用格位 ' + capacity));
  capsuleBusy = true;
  byText('♡ Coop 羁绊').click();
  assert.equal(submission.signal.aborted, false);
  assert.equal(byText('查看推演进度').hidden, false);
  byText('当前事件').click();
  byText('中断生成').click();
  await tick();
  assert.deepEqual(calls.at(-1), { type: 'abort' });
  byText('查看推演进度').click();
  submission.options.progress('正在准备菲碧的羁绊事件（1/2）…');
  assert.ok(byText('正在准备菲碧的羁绊事件（1/2）…'));
  submission.options.progress('正在准备艾伦的羁绊事件（2/2）…');
  assert.ok(byText('正在准备艾伦的羁绊事件（2/2）…'));
  submission.options.progress('正在生成本章棋盘…');
  assert.ok(byText('正在生成本章棋盘…'));
  assert.equal(field('凯特 · Rank 1').checked, false);
  finish();
  await tick();
  settings.coopAutoSelect = false;
  map.start();
  assert.ok(!field('凯特 · Rank 1').checked && !field('菲碧 · Rank 1').checked);
  byText('生成棋盘').click();
  assert.deepEqual(submission.options.coopIds, []);
  assert.equal(byText('正在生成本章棋盘…').hidden, false);
  assert.deepEqual(snapshot.coop.pendingQueue, ['a','b','c']);
  finish();
  await tick();
  map.start();
  byText('♡ Coop 羁绊').click();
  snapshot.coop = undefined;
  byText('路线图').click();
  map.start();
  assert.equal(byText(label), undefined);
});

test('首局失败后切回开局表单更新增删、改名和目标阶数，未变化则保留失败表单', async t => {
  const submissions = [];
  const { snapshot, map, add, byText, field } = setup(t, {
    start: async opts => { submissions.push(opts.coopIds); throw new Error('模拟失败'); },
  });
  snapshot.board = null;
  map.open();
  async function fail() {
    byText('生成棋盘').click();
    await tick();
    assert.ok(byText('棋盘生成失败：模拟失败'));
    byText('♡ Coop 羁绊').click();
  }
  const initial = field('主题偏好（可留空）');
  initial.value = '雾港';
  await fail();
  byText('路线图').click();
  assert.equal(field('主题偏好（可留空）'), initial);
  await fail();
  add('a', '守灯人');
  byText('路线图').click();
  assert.equal(field('守灯人 · Rank 1').checked, true);
  await fail();
  snapshot.coop.characters.a.name = '船长';
  byText('路线图').click();
  assert.ok(field('船长 · Rank 1'));
  await fail();
  snapshot.coop.characters.a.pendingTargetRank = 2;
  byText('路线图').click();
  assert.ok(field('船长 · Rank 2'));
  await fail();
  snapshot.coop = applyCoopAction(snapshot.coop, { type: 'delete', id: 'a' });
  add('b', '船长');
  snapshot.coop.characters.b.pendingTargetRank = 2;
  byText('路线图').click();
  await fail();
  snapshot.coop = applyCoopAction(snapshot.coop, { type: 'delete', id: 'b' });
  byText('路线图').click();
  assert.equal(byText('💎 本章编入的 Coop 羁绊格'), undefined);
  await fail();
  assert.deepEqual(submissions, [undefined, undefined, ['a'], ['a'], ['a'], ['b'], undefined]);
});

test('首局仍在推演时队列变化不会替换进度视图，失败后恢复最新名单', async t => {
  const task = Promise.withResolvers();
  const { snapshot, map, byText, field, add } = setup(t, { start: () => task.promise });
  snapshot.board = null;
  map.open();
  byText('生成棋盘').click();
  const progress = byText('推演中…');
  assert.ok(progress.disabled);
  byText('♡ Coop 羁绊').click();
  add('guard', '守卫');
  byText('路线图').click();
  assert.equal(byText('推演中…'), progress);
  assert.equal(field('守卫 · Rank 1'), undefined);
  task.reject(new Error('停止'));
  await tick();
  assert.equal(field('守卫 · Rank 1').checked, true);
  assert.equal(byText('生成棋盘').disabled, false);
});

test('开局选人以前半程格位为上限，手动取消后可换选队尾角色', t => {
  const { map, body, field, byText, add, settings } = setup(t);
  settings.layers = 4;
  for (let i = 0; i < 16; i++) add('p' + i, '角色' + i);
  map.start();
  const count = [...body.descendants()].find(e => e.className === 'sg-coop-preview').textContent.match(/已选 (\d+) 人 · 前半程可用格位 (\d+)/);
  assert.equal(count[1], count[2]);
  assert.ok(Number(count[1]) >= 3 && Number(count[1]) <= 5);
  const last = field('角色15 · Rank 1');
  assert.ok(last.disabled && !last.checked);
  const first = field('角色0 · Rank 1');
  first.checked = false;
  change(first);
  assert.equal(last.disabled, false);
  last.checked = true;
  change(last);
  assert.equal(first.disabled, true);
  assert.ok(byText('已选 ' + count[1] + ' 人 · 前半程可用格位 ' + count[2]));
});

test('导出可下载的 UTF-8 JSON 并释放地址；恢复与导出使用当前聊天', async t => {
  const text = '{"owner":"port","name":"菲碧"}';
  const actions = [];
  const { map, byText, field } = setup(t, {
    coop: async a => { actions.push(a); return a.type === 'export' ? text : undefined; },
  });
  let file, downloaded;
  const revoked = [];
  t.mock.method(URL, 'createObjectURL', blob => { file = blob; return 'blob:fixture'; });
  t.mock.method(URL, 'revokeObjectURL', url => { revoked.push(url); });
  const create = document.createElement;
  t.mock.method(document, 'createElement', tag => {
    const element = create(tag);
    if (tag === 'a') element.click = () => { downloaded = { href: element.href, name: element.download }; };
    return element;
  });
  map.open('coop');
  byText('Coop 设置').click();
  byText('导出当前聊天 Coop 档案').click();
  await tick();
  assert.ok(byText('已导出当前聊天档案'));
  assert.deepEqual(downloaded, { href: 'blob:fixture', name: 'StoryGrid-Coop.json' });
  assert.equal(file.type, 'application/json');
  assert.equal(await file.text(), text);
  const input = field('恢复同聊天档案');
  input.files = [file];
  change(input);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(actions, [{ type:'export' }, { type:'import', text }]);
  assert.deepEqual(revoked, ['blob:fixture']);
});

test('窄屏 Coop 子页签双列，按钮支持换行，长摘要和原始档案可换行', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width: 600px\)\s*\{\s*\.sg-coop-tabs\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.sg-coop-confirm\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.sg-coop-fold pre\s*\{[^}]*white-space:\s*pre-wrap/);
  assert.match(css, /\.sg-coop-fold\s*\{\s*overflow-wrap:\s*anywhere/);
});

test('迷雾羁绊格显示邀约、轮次、关系与筹码，定位对应角色且不剧透', t => {
  const { map, byText, find, snapshot, add } = setup(t);
  for (let i = 0; i < 20; i++) add('b' + i, '角色' + i);
  add('a', '菲碧');
  const n = place(snapshot.board, 'inn', { turnsPlayed: 0, boonHint: '藏在井底的钥匙' });
  const p = presentation(snapshot.board, n);
  assert.equal(p.title, '菲碧 · Rank 3');
  assert.equal(p.text, '尚未抵达的羁绊邀约（菲碧 · Rank 3），抵达后按真实现场展开。');
  map.open();
  const card = find(e => e.tagName === 'BUTTON' && e.dataset.nodeId === n.id);
  assert.ok([...card.descendants()].some(e => e.textContent === p.title));
  card.click();
  function intelText() {
    return [...find(e => e.id === 'sg-node-intel').descendants()].map(e => e.textContent || '').join('\n');
  }
  for (const text of [p.text, '迷雾', '已演 0/3 轮', '关系 · 待确认', '羁绊筹码 · 尚未兑现'])
    assert.ok(intelText().includes(text), text);
  assert.doesNotMatch(intelText(), /信任凯特|藏在井底的钥匙|围栏之约/);
  const make = document.createElement;
  const scrolls = [];
  t.mock.method(document, 'createElement', tag => {
    const element = make(tag);
    element.scrollIntoView = options => scrolls.push([document.activeElement === element, options]);
    return element;
  });
  byText('查看角色档案').click();
  assert.equal(byText('管理角色')['aria-pressed'], 'true');
  assert.equal(document.activeElement.children[0].textContent, '菲碧');
  assert.deepEqual(scrolls, [[true, { block: 'nearest' }]]);
  n.hydrated = true;
  const hydrated = presentation(snapshot.board, n);
  assert.equal(hydrated.title, n.title);
  assert.equal(hydrated.text, p.text);
});

test('活跃羁绊格路线栏定位事件、显示下一轮与阶段，确认后可在末轮直接归档', async t => {
  const { map, byText, find, snapshot, calls, body } = setup(t);
  const n = place(snapshot.board, 'dock', { status: 'active', stage: 'question' });
  const anchor = new Element('article');
  body.append(anchor);
  anchor.after = node => body.append(node);
  let archived = true;
  const renderBar = () => renderChoices(anchor, snapshot.board, {
    coop: async action => { calls.push(action); return { archived }; }, openCoopEvent: () => map.open('coop', 'event'),
  });
  renderBar();
  assert.ok(byText('💎 菲碧 · Rank 3 · 第 2/3 轮 · 等待回应'));
  const live = byText('打开当前事件面板').parentNode;
  assert.equal(live.className, 'sg-coop-line');
  assert.equal(byText('可直接输入你的回应，继续当前格的演出。').parentNode, live);
  byText('打开当前事件面板').click();
  assert.equal(byText('当前事件')['aria-pressed'], 'true');
  map.open();
  assert.ok(find(e => e.textContent === '前往当前事件'));
  byText('前往当前事件').click();
  assert.equal(byText('当前事件')['aria-pressed'], 'true');
  map.close();
  assert.equal(byText('按本楼归档'), undefined);
  n.coop.confirmedRelationship = 'friend';
  renderBar();
  assert.equal(byText('按本楼归档'), undefined);
  Object.assign(n.coop, { turnsPlayed: 3, stage: 'resolution', playerResponded: true });
  renderBar();
  assert.ok(byText('💎 菲碧 · Rank 3 · 第 3/3 轮 · 承接结果'));
  const line = byText('按本楼归档').parentNode;
  assert.equal(line.className, 'sg-coop-line');
  assert.equal(byText('打开当前事件面板').parentNode, line);
  assert.equal(byText('也可继续发送消息收束后自动归档').parentNode, line);
  byText('打开当前事件面板').click();
  const event = byText('核对并补齐归档').parentNode;
  assert.equal(event.className, 'sg-coop-line');
  assert.equal(byText('撤销确认并重新选择').parentNode, event);
  assert.equal(byText('可核对当前楼层正文并补齐归档。').parentNode, event);
  map.close();
  byText('按本楼归档').click();
  await tick();
  assert.deepEqual(calls.at(-1), { type: 'archive', id: 'a' });
  assert.ok(byText('已补齐本阶归档'));
  archived = false;
  byText('按本楼归档').click();
  await tick();
  assert.ok(byText('本楼结算已补齐，当前阶仍在演出中。'));
});

test('手写草稿仅同聊天同路线连续点击才替换，换路线、改草稿或换聊天都需重新点击', t => {
  const { find } = installDOM(t);
  const previous = globalThis.confirm;
  globalThis.confirm = () => assert.fail('不应弹出系统确认框');
  t.after(() => {
    if (previous === undefined) delete globalThis.confirm;
    else globalThis.confirm = previous;
    clearTimeout(notice.timer);
  });
  const calls = [];
  const textarea = new Element('textarea');
  textarea.value = '玩家草稿';
  const controls = { textarea, chatKey: 'port', send: { click: () => calls.push('send') },
    select: edge => calls.push(edge.id), close: () => calls.push('close') };
  const edge = { id: 'a', actionPrompt: '检查码头' };
  const other = { ...edge, id: 'b' };
  fillRoute(edge, false, controls);
  assert.equal(find(e => e.id === 'sg-notice').textContent, '输入框已有未发内容，再次点击该路线将替换草稿');
  assert.equal(textarea.value, '玩家草稿');
  fillRoute(other, false, controls);
  textarea.value += '，继续写';
  fillRoute(other, false, controls);
  controls.chatKey = 'hill';
  fillRoute(other, false, controls);
  assert.deepEqual(calls, []);
  assert.equal(textarea.value, '玩家草稿，继续写');
  fillRoute({ ...other }, false, controls);
  assert.deepEqual(calls, ['b', 'close', 'send']);
  assert.equal(textarea.value, '检查码头');
  fillRoute({ id: 'c', actionPrompt: '前往港口' }, true, controls);
  assert.equal(textarea.value, '前往港口');
  assert.deepEqual(calls, ['b', 'close', 'send', 'c', 'close']);
});

test('正常行动允许宿主 input 处理后继续发送，斜杠命令仍在填入前拦截', t => {
  installDOM(t);
  const sent = [];
  const textarea = new Element('textarea');
  textarea.addEventListener('input', () => { textarea.value += ' {{user}}'; });
  const opts = { textarea, select() {}, send: { click: () => sent.push(textarea.value) } };
  fillRoute({ id: 'a', actionPrompt: '上船{{setvar::abc::1}}' }, false, opts);
  assert.deepEqual(sent, ['上船｛｛setvar::abc::1｝｝ {{user}}']);
  assert.throws(() => fillRoute({ id: 'b', actionPrompt: ' /echo test' }, false, opts), /斜杠/);
  assert.equal(sent.length, 1);
});

test('推荐卡、手动题材与尺寸之间的羁绊勾选区保持同一张预排地图', async t => {
  const items = ['港口', '码头', '围栏'].map(title => ({ title, genre: 'adventure', summary: title }));
  const { map, byText, field, body, add, settings } = setup(t, { recommend: async () => items });
  settings.recommendChapters = true;
  settings.layers = 'short';
  add('a', '菲碧');
  add('b', '凯特');
  const random = t.mock.method(Math, 'random', () => 0.5);
  map.start();
  await tick();
  const nodes = [...body.descendants()];
  const panel = byText('💎 本章编入的 Coop 羁绊格').parentNode;
  assert.ok(nodes.indexOf(byText('围栏')) < nodes.indexOf(panel));
  assert.ok(nodes.indexOf(field('主题偏好（可留空）')) < nodes.indexOf(panel));
  assert.ok(nodes.indexOf(panel) < nodes.indexOf(field('副本层数')));
  assert.ok(byText('未勾选的角色会留在待编入队列，下个副本仍可编入。'));
  const capacity = () => [...panel.descendants()].find(e => e.className === 'sg-coop-preview').textContent.split('前半程可用格位 ')[1];
  const slots = capacity(), samples = random.mock.callCount();
  field('菲碧 · Rank 1').checked = false;
  change(field('菲碧 · Rank 1'));
  byText('改为手动填写').click();
  change(field('副本层数'));
  assert.equal(capacity(), slots);
  assert.equal(random.mock.callCount(), samples);
  field('副本层数').value = 6;
  change(field('副本层数'));
  assert.ok(random.mock.callCount() > samples);
  assert.equal(field('菲碧 · Rank 1').checked, false);
});

test('开局表单切换聊天时及时加入或移除新聊天的待编入者', t => {
  const { map, byText, field, add, snapshot, chat } = setup(t);
  map.start();
  assert.equal(byText('💎 本章编入的 Coop 羁绊格'), undefined);
  chat('second');
  add('a', '菲碧');
  map.render();
  assert.equal(field('菲碧 · Rank 1').checked, true);
  chat('third');
  snapshot.coop = emptyCoop();
  map.render();
  assert.equal(byText('💎 本章编入的 Coop 羁绊格'), undefined);
});

test('好感明细区分缺结算、缺字段、明确零分、冻结和有效变化', t => {
  const { map, snapshot, byText, add } = setup(t);
  add('a','菲碧');
  snapshot.affinityHistory = ['missing','omitted','settled','settled','settled','disabled'].map((status,i) => ({
    floor:i+1, status, entries:[{id:'a', frozen:i===3, proposed:i===2 ? 0 : 2, delta:i===4 ? 2 : 0}],
  }));
  map.open('coop');
  byText('历阶摘要').click();
  for (const [i,label] of ['未结算 · 未找到本楼结算记录','好感漏判 · 缺少好感字段','已判 0 分',
    '冻结 · 实际变化 0，建议 +2','实际变化 +2','已关闭自动结算'].entries())
    assert.ok(byText('第 ' + (i+1) + ' 楼 · ' + label),label);
});

test('世界书角色导入只读预填，可调整并通过原有建档流程保存', async t => {
  const reads = [];
  const data = { entries: {
    1: { comment: '旧港口', key: ['港口'], content: '这是一个地点。' },
    2: { comment: '人物 · 公爵芙伊丝', key: ['芙伊丝', '小芙', '小芙', '/正则/i'], content: '姓名：芙伊丝\n<em>谨慎</em>' },
  } };
  const original = structuredClone(data);
  const { map, byText, field, calls, snapshot, find } = setup(t, {
    roleBookNames: async () => ['人物志', '设定集'],
    loadRoleBook: async name => { reads.push(name); return data; },
  });
  map.open('coop');
  byText('从世界书导入角色').click();
  await tick();
  assert.deepEqual(reads, []);
  const book = field('选择世界书');
  book.value = '人物志'; change(book); await tick();
  assert.deepEqual(reads, ['人物志']);
  const search = field('搜索标题或关键词');
  search.value = '小芙'; search.dispatchEvent(new Event('input'));
  const pick = field('选择人物条目');
  assert.equal(pick.children.length, 2);
  assert.equal(pick.children[1].textContent, '人物 · 公爵芙伊丝');
  pick.value = '1'; change(pick);
  assert.equal(find(e => e.className === 'sg-role-preview').textContent, data.entries[2].content);
  byText('填入角色表单').click();
  assert.equal(field('主名').value, '芙伊丝');
  assert.equal(field('别名（最多 12 个）').value, '小芙');
  assert.equal(field('补充设定').value, data.entries[2].content);
  assert.equal(calls.length, 0);
  field('初始好感').value = '7';
  field('补充设定').value = '谨慎';
  byText('添加角色').click(); await tick();
  assert.deepEqual(calls, [{ type:'add', name:'芙伊丝', aliases:['小芙'], notes:'谨慎', initialAffinity:7, rankPlan:4 }]);
  assert.equal(snapshot.coop.characters.p1.name, '芙伊丝');
  assert.deepEqual(data, original);
});

test('世界书切换、取消和跨聊天均丢弃迟到结果，保留原草稿', async t => {
  let resolve;
  const { map, byText, field, calls, chat } = setup(t, {
    roleBookNames: async () => ['甲', '乙'],
    loadRoleBook: name => name === '甲' ? new Promise(done => { resolve = done; }) : { entries: [] },
  });
  map.open('coop');
  field('主名').value = '草稿';
  byText('从世界书导入角色').click(); await tick();
  const book = field('选择世界书');
  const late = () => resolve({ entries: [{ comment: '旧书' }] });
  book.value = '甲'; change(book);
  book.value = '乙'; change(book); await tick();
  late(); await tick();
  assert.ok(byText('该世界书没有条目。'));
  assert.equal(field('选择人物条目'), undefined);
  book.value = '甲'; change(book);
  byText('取消导入').click();
  late(); await tick();
  assert.equal(field('主名').value, '草稿');
  byText('从世界书导入角色').click(); await tick();
  const next = field('选择世界书');
  next.value = '甲'; change(next);
  chat('new'); late(); await tick();
  assert.equal(field('选择人物条目'), undefined);
  assert.deepEqual(calls, []);
});

test('世界书同名不覆盖已建档角色，失败后可修正', async t => {
  const { map, add, byText, field, snapshot } = setup(t, {
    roleBookNames: async () => ['书'],
    loadRoleBook: async () => ({ entries: [{ comment: '菲碧', content: '来自书中' }] }),
  });
  add('old', '菲碧');
  map.open('coop');
  byText('从世界书导入角色').click(); await tick();
  const book = field('选择世界书');
  book.value = '书'; change(book); await tick();
  const pick = field('选择人物条目');
  pick.value = '0'; change(pick);
  byText('填入角色表单').click();
  byText('添加角色').click(); await tick();
  assert.ok(byText('姓名或别名已由其他角色使用'));
  assert.deepEqual(Object.keys(snapshot.coop.characters), ['old']);
  field('主名').value = '小菲';
  byText('添加角色').click(); await tick();
  assert.equal(Object.keys(snapshot.coop.characters).length, 2);
});

test('勾选框底色默认松绿，六种预设切换后同步应用于角色管理', t => {
  const { map, settings, field, find } = setup(t);
  map.open('settings');
  const color = field('勾选框选中底色');
  const display = color.parentNode.parentNode;
  assert.equal(display.children[0].textContent, '界面显示');
  assert.deepEqual(display.children.slice(1).filter(row => row.tagName === 'LABEL').map(row => row.children[0].textContent),
    ['显示迷雾格标题', '显示悬浮路线图', '隐藏悬浮按钮', '勾选框选中底色', '成就查看模式', '成就达成弹窗', '部分进度微提示', 'AI 楼层迷你勋章', '成就达成音效', '首次结章结算动画']);
  assert.equal(color.value, 'green');
  const modal = find(e => e.id === 'sg-board-modal');
  assert.equal(modal.dataset.checkColor, 'green');
  assert.deepEqual(color.children.map(o => o.value), ['green', 'blue', 'purple', 'rose', 'amber', 'graphite']);
  color.value = 'purple';
  change(color);
  assert.equal(settings.checkColor, 'purple');
  map.open('coop');
  assert.equal(modal.dataset.checkColor, 'purple');
});

test('首轮融入当前楼时路线栏显示人物与事件名，直接提示玩家回应', t => {
  const { body, byText, snapshot } = setup(t);
  snapshot.board.standaloneCoop = true;
  place(snapshot.board, 'dock', { status:'active', stage:'question', inlineOpening:true });
  const anchor = new Element('article');
  body.append(anchor);
  anchor.after = node => body.append(node);
  renderChoices(anchor, snapshot.board, {openCoopEvent() {}});
  assert.ok(byText('💎 菲碧 · 围栏之约 · 首轮已融入本楼（1/3）'));
  assert.ok(byText('直接回应角色，下一条回复进入第 2 轮。'));
  assert.equal(byText('事件已安排。发送下一条消息开始演出。'), undefined);
});
