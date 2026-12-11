import test from 'node:test';
import assert from 'node:assert/strict';
import { installDOM } from './dom-fixture.js';
import { fixture, advance } from './fixture.js';
import { generateChapterSkeleton } from '../src/mapgen.js';
import { createMap } from '../src/ui-map.js';
import { DEFAULTS } from '../src/types.js';
import { prepareBoard } from '../src/board.js';
import { transition, applyCoopControl, settleBoard } from '../src/transitions.js';
import { notice } from '../src/dom.js';

function mapHarness(t, actions = {}) {
  const { find } = installDOM(t);
  let owner = 'port';
  const snapshot = { board: prepareBoard(fixture()), coop: { characters: {}, pendingQueue: [] } };
  const map = createMap({ state: () => snapshot, settings: () => ({ ...DEFAULTS, recommendChapters: false }),
    actions: { undo() {}, chatKey: () => owner, ...actions } });
  const node = id => find(e => e.tagName === 'BUTTON' && e.dataset.nodeId === id);
  const byText = text => find(e => e.textContent === text);
  t.after(() => clearTimeout(notice.timer));
  return { map, byText, find, snapshot, node, switchChat: () => { owner = 'hill'; } };
}
test('窄屏悬浮图初始收起，点选固定详情，回到当前格解除固定', t => {
  globalThis.matchMedia = () => ({ matches: true });
  t.after(() => { delete globalThis.matchMedia; });
  const { map, find, byText, node } = mapHarness(t);
  map.render();
  assert.equal(find(e => e.id === 'sg-float-overview').hidden, true);
  map.open();
  node('watch').click();
  const hover = id => node(id).dispatchEvent(Object.assign(new Event('pointerenter'),{pointerType:'mouse'}));
  hover('gate');
  assert.equal(node('watch').dataset.selected,'true');
  assert.ok(find(e => e.className === 'sg-action-preview').textContent.includes(fixture().edges[0].actionPrompt));
  byText('收起详情').click();
  assert.equal(find(e => e.id === 'sg-node-intel').hidden,true);
  node('watch').click();
  assert.equal(find(e => e.id === 'sg-node-intel').hidden,false);
  byText('回到当前格').click();
  assert.equal(node('dock').dataset.selected,'true');
  hover('gate');
  assert.equal(node('gate').dataset.selected,'true');
});
test('提交手动开局时锁定主题、题材，取消后解除，切聊天的迟到点击无效', async t => {
  const calls = [];
  const h = mapHarness(t,{start: (o,signal) => new Promise(resolve => {
    calls.push(o); signal.addEventListener('abort',()=>resolve());
  })});
  h.map.open('map','new-manual');
  const field = label => h.byText(label).parentNode.children[1];
  const theme = field('主题偏好（可留空）'), genre = field('故事类型');
  theme.value='仅供旧聊天';
  const submit = h.byText('生成棋盘');
  submit.click();
  assert.ok(theme.disabled && genre.disabled);
  assert.equal(calls[0].theme,theme.value);
  h.byText('取消生成').click();
  await new Promise(setImmediate);
  assert.ok(!theme.disabled && !genre.disabled);
  h.switchChat();
  submit.click();
  assert.equal(calls.length,1);
});
test('关系仅可在归档前主动撤销确认并改选，不能直接覆盖',()=>{
  const slot = { characterId:'p',characterName:'守灯人',targetRank:3,capsuleId:'cap',totalTurns:2,
    capsule:{title:'托付',form:'合作',coreIssue:'钥匙',growthGoal:'信赖',promptDirection:'询问',boonIdea:'信号灯',
      requiresRelationship:true,beatPlan:['提问','回应']} };
  const raw = fixture();
  const coop = Object.values(generateChapterSkeleton({layers:4,width:5,endings:2,seed:12,coopSlots:[slot]}).nodes).find(n=>n.coop).coop;
  Object.assign(raw.nodes.watch,{type:'coop',coop});
  let board = transition(prepareBoard(raw), advance());
  const control = (action,relationship) => applyCoopControl(board,{nodeId:'watch',action,relationship});
  for(const responded of [false,true]) board=settleBoard(board,{flags:[],recap:'接过钥匙',coopPlayerResponded:responded,
    coopEvent:{progressed:true,completed:false}});
  board=control('confirm','friend');
  assert.throws(()=>control('confirm','lover'));
  board=control('reconsider');
  assert.equal(board.nodes.watch.coop.confirmedRelationship,'');
  board=control('confirm','lover');
  assert.equal(board.nodes.watch.coop.confirmedRelationship,'lover');
  board=settleBoard(board,{flags:[],recap:'守灯',coopEvent:{progressed:true,completed:true,boon:'信号灯',
    summary:{choice:'接受',result:'守灯',change:'相伴',openHooks:[],resolvedHooks:[]}}});
  assert.throws(()=>control('reconsider'));
});
