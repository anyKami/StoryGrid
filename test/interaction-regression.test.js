// Place in StoryGrid/test, then run node --test test/interaction-regression.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {installDOM} from './dom-fixture.js';
import {fixture,replan} from './fixture.js';
import {createMap} from '../src/ui-map.js';
import {prepareBoard} from '../src/board.js';
import {transition} from '../src/transitions.js';
import {DEFAULTS} from '../src/types.js';
import {emptyCoop} from '../src/coop-model.js';
import {mount} from '../index.js';
import {notice} from '../src/dom.js';

function setup(t, actions = {}) {
  const {body, find}=installDOM(t);
  const byText = text=>find(e=>e.textContent===text);
  const field = text=>byText(text).parentNode.children[1];
  const snap={board:prepareBoard(fixture()),coop:emptyCoop()};
  const settings={...DEFAULTS,recommendChapters:!!actions.recommend};
  const map=createMap({state:()=>snap,settings:()=>settings,actions:{undo(){},...actions}});
  const node = id=>find(e=>e.tagName==='BUTTON' && e.dataset.nodeId===id);
  return {map,byText,field,snap,node,body};
}
const tick=()=>new Promise(setImmediate);
test('重绘后重新打开路线图，应当回退到仍存在的当前格', t=>{
  const {map,node,snap}=setup(t);
  map.open();
  node('watch').click();
  map.close();
  snap.board=transition(snap.board,replan());
  assert.equal(snap.board.currentNodeId,'dock');
  assert.ok(!snap.board.nodes.watch);
  map.render();
  assert.doesNotThrow(()=>map.open());
  assert.equal(node('dock').dataset.selected,'true');
});
test('甲乙都无待编入人物，手动开局未提交时切换聊天，不应将甲的主题交给乙', async t=>{
  let chat='A', submitted;
  const {map,field,byText,snap}=setup(t,{chatKey:()=>chat,start:async options=>{submitted={chat,...options}}});
  map.open('map','new-manual');
  const label='主题偏好（可留空）';
  field(label).value='仅用于甲的主题';
  chat='B';snap.board=prepareBoard({...fixture(),id:'second',title:'乙聊天'});
  map.cancelPending();map.render();
  const go=byText('生成棋盘');
  if (go && !go.disabled) go.click();
  await tick();
  assert.notEqual(submitted?.theme,'仅用于甲的主题');
});
test('提交推荐方向后，等待期间不能把方向 A 的生成进度显示到 B 上', async t=>{
  const recs=['方向甲','方向乙','方向丙'].map(title=>({title,genre:'adventure',summary:'清晨遇见旅人。'}));
  let submitted,finish;
  const {map,byText}=setup(t,{recommend:async()=>recs,start:options=>new Promise(resolve=>{submitted=options;finish=resolve})});
  map.start();await tick();
  byText('生成棋盘').click();
  assert.equal(submitted.direction.title,'方向甲');
  const second=byText('方向乙').parentNode;
  if(!second.disabled)second.click();
  const shown=second.dataset.selected;
  finish(); await tick();
  assert.notEqual(shown,'true');
});
test('同群同一聊天切换发言成员，导出归属应保持一致',async t=>{
  installDOM(t);document.addEventListener=()=>{};
  globalThis.requestAnimationFrame=()=>1;globalThis.cancelAnimationFrame=()=>{};
  t.after(()=>{delete globalThis.storyGridInterceptor;delete globalThis.requestAnimationFrame;delete globalThis.cancelAnimationFrame;clearTimeout(notice.timer)});
  const ctx={chatId:'shared',groupId:'group1',characters:[{avatar:'A.png'}],characterId:0,chat:[{mes:'开场'}],
    chatMetadata:{},extensionSettings:{},saveChat:async()=>true,setExtensionPrompt(){},saveSettingsDebounced(){}};
  const app=mount({context:()=>ctx,director:{}});
  // The export action is wired through the UI. Intercept the local blob, without writing a file.
  let current; t.mock.method(URL,'createObjectURL',blob=>{current=blob;return 'blob:test';});
  async function exportOwner(){
    app.map.open('coop','settings');
    const button=[...document.body.descendants()].find(e=>e.textContent==='导出当前聊天 Coop 档案');
    button.click();await tick();
    return JSON.parse(await current.text()).owner;
  }
  const before=await exportOwner();ctx.characterId=undefined;
  assert.equal(await exportOwner(),before);
});
test('角色管理草稿失焦后收到同聊天刷新，不能直接清空未保存的编辑',t=>{
  const {map,field,byText}=setup(t);
  map.open('coop');
  const name=field('主名');
  name.value='新角色';
  name.focus(); map.render();
  assert.equal(field('主名').value,'新角色');
  byText('添加剧情人物').focus();map.render();
  assert.equal(field('主名').value,'新角色');
});
