import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCoopAction, emptyCoop, exportCoop, importCoop } from '../src/coop-model.js';
import { prepareBoard, routes, visibleEnding } from '../src/board.js';
import { transition } from '../src/transitions.js';
import { withPlayerResponse } from '../src/settlement.js';
import { notice } from '../src/dom.js';
import { renderCoop } from '../src/ui-coop.js';
import { installDOM } from './dom-fixture.js';
import { detail, endingOutcome, fixture, verdict } from './fixture.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const roster = () => applyCoopAction(emptyCoop(), {
  type: 'add', id: 'p', name: '菲碧', notes: '守灯人', rankPlan: 4, createdAt: 'today',
});

test('旧群聊备份只允许导入同群同聊天，单聊严格比对头像', () => {
  const from = (group, avatar, file = '港口') => JSON.stringify([group, avatar, file]);
  const archive = exportCoop(roster(), from('group', 'a.png'));
  assert.deepEqual(importCoop(archive, from('group', null)), roster());
  for (const foreign of [from(null, 'a.png'), from('other', null), from('group', null, '另一章')])
    assert.throws(() => importCoop(archive, foreign), /当前聊天/);
  const personal = exportCoop(roster(), from(null, 'a.png'));
  assert.throws(() => importCoop(personal, from(null, null)), /当前聊天/);
  assert.throws(() => importCoop(personal, from(null, 'b.png')), /当前聊天/);
});

test('修正历阶摘要后旧企划过期，不变的档案仍能复用', () => {
  const state = roster();
  const summary = { rank: 1, summary: '共同修灯', change: '信任', choice: '协作', result: '亮灯',
    openThreads: [], resolvedThreads: [] };
  state.characters.p.summaries.push(summary);
  state.capsules.p = { id: 'old' };
  const correct = text => applyCoopAction(state, { type: 'correct', id: 'p', rank: 1, summary: { ...summary, summary: text } });
  assert.ok(!correct(summary.summary).capsules.p.stale);
  assert.equal(correct('修好旧船').capsules.p.stale, true);
  assert.ok(!state.capsules.p.stale);
});

test('关系确认须有玩家实际正文和本轮演出推进，包装指令不能冒充回答', () => {
  const board = { currentNodeId: 'a', nodes: { a: { coop: { status: 'active', totalTurns: 2, turnsPlayed: 1 } } } };
  const result = { coopPlayerResponded: true, coopEvent: { progressed: true, completed: false } };
  const answer = mes => withPlayerResponse(result, board, { mes, is_user: true }, { decision: { route: 'stay' } });
  assert.ok(!answer('<本轮用户输入>…</本轮用户输入>').coopPlayerResponded);
  assert.ok(!answer('<本轮用户输入>\n> **本轮指令**\n继续</本轮用户输入>').coopPlayerResponded);
  assert.equal(answer('<本轮用户输入>我愿意守灯。</本轮用户输入>').coopPlayerResponded, true);
});

test('旧档已走通的隐藏入口可重放，同名代价标记不可开启新行动', () => {
  const start = prepareBoard(fixture());
  const b = transition(start, verdict('skip', {
    target: 'inn', recap: '到达', details: ['inn','beacon','cove'].map(detail),
    flags: [{ id: 'key', kind: 'cost', text: '丢失钥匙' }],
  }));
  assert.equal(visibleEnding(b, b.nodes.cove), false);
  assert.ok(!routes(b).some(e => e.to === 'cove'));
  const decision = verdict('align', { target: 'cove', recap: '离开', outcome: endingOutcome() });
  assert.throws(() => transition(b, decision), /路线不可用/);
  assert.equal(transition(b, decision, { fromHistory: true }).currentNodeId, 'cove');
});

function panel(t, tab) {
  const { body, find } = installDOM(t);
  t.after(() => clearTimeout(notice.timer));
  const view = { tab }, snapshot = { coop: roster() }, imports = [];
  let key = 'port';
  const actions = {
    chatKey: () => key,
    previewCoopImport: text => importCoop(text, key),
    coop: async action => {
      if (action.type === 'export') return exportCoop(snapshot.coop, key);
      if (action.type === 'import') imports.push(action.text);
    },
  };
  function refresh() {
    view.captureDrafts?.();
    delete view.captureDrafts;
    body.replaceChildren();
    renderCoop(body, { snapshot, view, actions, refresh, settings: {} });
  }
  refresh();
  return { find, imports, snapshot, refresh, switchChat() { key = 'new'; refresh(); } };
}

test('同聊天切换页签和失焦刷新后保留角色草稿，跨聊天清除', t => {
  const h = panel(t, 'roles');
  const name = () => h.find(e => e.textContent === '主名').parentNode.children[1];
  name().value = '未保存人物';
  name().dispatchEvent(new Event('input'));
  h.find(e => e.textContent === '当前事件').click();
  h.find(e => e.textContent === '管理角色').click();
  h.refresh();
  assert.equal(name().value, '未保存人物');
  h.switchChat();
  assert.equal(name().value, '');
});

test('自动填充后提交角色，移除已提交草稿并保留其他表单尚未保存的值', async t => {
  const h = panel(t, 'roles');
  const names = () => [...document.body.descendants()].filter(e => e.textContent === '主名')
    .map(e => e.parentNode.children[1]);
  const [add, edit] = names();
  add.value = '新角色';
  edit.value = '未保存名字';
  h.find(e => e.textContent === '添加角色').click();
  await tick();
  assert.deepEqual(names().map(e => e.value), ['', '未保存名字']);
});

test('导入先核对差异，允许取消或单独备份，直接确认不触发下载也不强等复核', async t => {
  const h = panel(t, 'settings');
  const button = text => h.find(e => e.textContent === text);
  const downloads = [];
  t.mock.method(URL, 'createObjectURL', blob => { downloads.push(blob); return 'blob:test'; });
  const next = applyCoopAction(roster(), { type: 'add', id: 'b', name: '凯特', rankPlan: 4, createdAt: 'today' });
  next.characters.p.name = '菲菲';
  const incoming = exportCoop(next, 'port');
  const current = exportCoop(h.snapshot.coop, 'port');
  let file = exportCoop(emptyCoop(), 'port');
  const load = async () => {
    const input = h.find(e => e.type === 'file');
    input.files = [{ text: async () => file }];
    input.dispatchEvent(new Event('change'));
    await tick();
  };
  await load();
  assert.ok(button('移除 1 人 · 菲碧'));
  button('取消恢复').click();
  assert.equal(h.imports.length, 0);
  assert.equal(button('确认恢复'), undefined);
  file = incoming;
  await load();
  assert.ok(button('新增 1 人 · 凯特'));
  assert.ok(h.find(e => e.textContent?.startsWith('更新 1 人 · 菲碧 → 菲菲')));
  assert.ok(button('确认恢复').classList.contains('sg-danger'));
  h.snapshot.coop.characters.p.notes = '新设定';
  button('确认恢复').click();
  await tick();
  assert.deepEqual(h.imports, [incoming]);
  assert.equal(downloads.length, 0);
  await load();
  button('先下载当前备份').click();
  await tick();
  assert.deepEqual(h.imports, [incoming]);
  assert.equal(downloads.length, 1);
  assert.equal(await downloads[0].text(), exportCoop(h.snapshot.coop, 'port'));
  assert.notEqual(await downloads[0].text(), current);
  button('确认恢复').click();
  await tick();
  assert.equal(downloads.length, 1);
  assert.deepEqual(h.imports, [incoming, incoming]);
});
