import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, unlocked } from '../src/board.js';
import { createDirector } from '../src/director.js';
import { buildPrompt } from '../src/prompt.js';
import { append, replay } from '../src/state.js';
import { settleBoard, transition } from '../src/transitions.js';
import { DEFAULTS } from '../src/types.js';
import { chapterCarryOver, renderChoices } from '../src/ui-choices.js';
import { installDOM } from './dom-fixture.js';
import { fixture, verdict, detail, endingOutcome } from './fixture.js';

function chapter() {
  const b = prepareBoard(fixture());
  b.flags = [
    { id: 'debt', kind: 'cost', text: '旧账尚未付清' },
    { id: 'key', kind: 'hidden_key', text: '灯房钥匙在手' },
    { id: 'friend', kind: 'state', text: '船主愿意作证' },
  ];
  return b;
}

function finish(b) {
  return transition(b, verdict('skip', { target: 'beacon', details:[detail('beacon')], recap:'抵港', outcome:endingOutcome() }));
}

test('楼后归档不撤销路线资格，不再向正文、判路和楼后裁判发送过期标记', async () => {
  const b = chapter(), prompts = [];
  const director = createDirector(() => ({chat:[]}), () => DEFAULTS, async (_, __, prompt) => {
    prompts.push(prompt);
    return prompt.includes('只结算这段') ? {recap:'交还钥匙并结清旧账',flags:[],resolvedFlagIds:['debt','key','bad']} : verdict('stay');
  });
  const r = await director.settleReply(b, '交还钥匙并结清旧账');
  const after = settleBoard(b, r);
  assert.equal(after.flags.filter(f => f.resolved).length, 2);
  assert.equal(b.flags[0].resolved, undefined);
  assert.ok(unlocked(after, after.edges.find(e => e.conditionFlag === 'key')));
  await director.decide(after, '等候');
  await director.settleReply(after, '等候');
  assert.equal(prompts.length, 3);
  assert.match(prompts[0], /resolvedFlagIds/);
  for (const text of [buildPrompt(after), ...prompts.slice(1)]) {
    assert.doesNotMatch(text, /旧账尚未付清|灯房钥匙在手/);
    assert.match(text, /船主愿意作证/);
  }
  const renewed = settleBoard(after, {recap:'再借',flags:[{id:'debt',kind:'cost',text:'新欠船费'}]});
  assert.match(buildPrompt(renewed), /新欠船费/);
});

test('跨章只带走终局确认的有效遗留，新标记可继承，空数组清空，缺省和错误编号有回退', async () => {
  const end = finish(chapter());
  const result = {recap:'结清旧账',flags:[{id:'fresh',kind:'cost',text:'要赔付船帆'}],
    resolvedFlagIds:['debt'],carryFlagIds:['debt','fresh','friend','friend','bad']};
  const dir = createDirector(() => ({chat:[]}), () => DEFAULTS, async (_,__,prompt) => {
    assert.match(prompt,/carryFlagIds/);
    return result;
  });
  const next = chapterCarryOver(settleBoard(end, await dir.settleReply(end,'正文')));
  assert.deepEqual(next.keyStates,['船主愿意作证']);
  assert.deepEqual(next.unresolvedCosts,['要赔付船帆']);
  for (const ids of [[], ['debt']]) {
    const none = chapterCarryOver(settleBoard(end,{...result,carryFlagIds:ids}));
    assert.deepEqual(none.keyStates,[]);
    assert.deepEqual(none.unresolvedCosts,[]);
  }
  for (const ids of [undefined,'bad',['unknown']]) {
    const fallback = chapterCarryOver(settleBoard(end,{...result,carryFlagIds:ids}));
    assert.deepEqual(fallback.unresolvedCosts,['要赔付船帆']);
  }
});

test('长章的默认面板、跨章资料均有上限，完整记录仍可展开', t => {
  const {body, find} = installDOM(t);
  const b = finish(chapter());
  b.outcome.summary = '潮'.repeat(700);
  b.outcome.aftermath = '雨'.repeat(600);
  b.outcome.payoffs = ['兑现'.repeat(200)];
  for (let i=0; i<50; i++) b.flags.push({id:'x'+i, kind:i%2?'state':'cost',text:'记录'+i+'风'.repeat(140)});
  const after = settleBoard(b,{recap:'归还', flags:[],resolvedFlagIds:['key']});
  const next = chapterCarryOver(after);
  assert.equal(next.keyStates.length, 5);
  assert.equal(next.unresolvedCosts.length, 3);
  assert.ok(next.summary.length <= 150 && next.aftermath.length <= 120);
  assert.ok(next.keyStates.concat(next.unresolvedCosts).every(text => text.length <= 100));
  renderChoices({after: node => body.append(node)},after,{start(){}});
  const details = find(e => e.className === 'sg-ending-history');
  assert.ok(details && !details.open);
  const full = [...details.descendants()].map(e => e.textContent).join('\n');
  for (const text of [b.outcome.summary, b.outcome.aftermath, ...b.outcome.payoffs, ...b.flags.map(f=>f.text)])
    assert.ok(full.includes(text));
  assert.match(full,/已解决/);
  const groups = find(e => e.className === 'sg-ending-groups');
  assert.equal([...groups.descendants()].filter(e => e.tagName === 'LI').length, 9);
});

test('同文记录只展示和继承一次，编辑终局后按对应版本恢复', () => {
  const b = fixture();
  b.flags.push({id:'p',kind:'cost',text:'欠船费。'},{id:'p2',kind:'cost',text:'欠船费'});
  const msg = {mes:'已付清'};
  append(msg,{kind:'start',id:'s',board:b});
  append(msg,{kind:'turn',id:'t',base:'s',decision:verdict('skip',{target: 'beacon', details:[detail('beacon')],recap:'抵港',outcome:endingOutcome()})});
  for (const [id,text,resolvedFlagIds] of [['a','已付清',['p','p2']],['b','尚未付',[]]]) {
    append(msg,{kind:'settle',id,base:'t',text,result:{flags:[],recap:text,resolvedFlagIds}});
  }
  for (const [text,n] of [['已付清',0],['尚未付',1],['已付清',0]]) {
    msg.mes=text;
    const state=replay([msg]);
    assert.equal(chapterCarryOver(state.board).unresolvedCosts.length,n);
  }
});

test('终局实际解决了预判的余波时，不再把它带给下章', async () => {
  const board = finish(chapter());
  const director = createDirector(() => ({chat:[]}), () => DEFAULTS, async (_,__,prompt) => {
    assert.ok(prompt.includes(board.outcome.aftermath));
    return {recap:'账本已归还',flags:[],carryFlagIds:[],remainingAftermath:''};
  });
  const settled = settleBoard(board, await director.settleReply(board,'船长已归还账本。'));
  assert.equal(chapterCarryOver(settled).aftermath,'');
  assert.equal(chapterCarryOver(board).aftermath,'未追回走私船的账本。');
});

test('继承的标记不重复摘要、余波或另一组的内容，旧档跳过本章开锁凭证', () => {
  const board = finish(chapter());
  board.flags.push(
    {id:'duplicate',kind:'state',text:board.outcome.summary},
    {id:'repeat',kind:'cost',text:board.outcome.aftermath},
    {id:'duplicate_cost',kind:'state',text:'旧账尚未付清。'},
  );
  const next = chapterCarryOver(board);
  assert.deepEqual(next.keyStates,['船主愿意作证']);
  assert.deepEqual(next.unresolvedCosts,['旧账尚未付清']);
});
