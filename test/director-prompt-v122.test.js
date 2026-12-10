import test from 'node:test';
import assert from 'node:assert/strict';
import { outgoing, prepareBoard, routes } from '../src/board.js';
import { createDirector } from '../src/director.js';
import { DEFAULTS } from '../src/types.js';
import { advance, detail, endingOutcome, fixture, verdict } from './fixture.js';
import { chapterAnswer } from './writing-fixture.js';

function capture() {
  const model = { prompts: [] };
  model.director = createDirector(() => ({ chat: [] }), () => DEFAULTS, async (_ctx, _settings, prompt) => {
    model.prompts.push(prompt);
    return model.answer(prompt);
  });
  return model;
}

const codes = /1=[^、\n]+、2=[^、\n]+、3=[^、\n]+、4=/;
const choice = ({ id, actionTitle, actionPrompt }) => ({ id, actionTitle, actionPrompt });

function checkUpdates(prompt) {
  assert.match(prompt, /顶层 choices 每项只写 \{id,actionTitle,actionPrompt,opportunityCost\?\}/);
  assert.match(prompt, /禁止.*flavor、from、to、locked、conditionFlag/);
}

test('锁定判路、重推、终局重判和楼后结算不要求生成路线风味', async () => {
  const model = capture();
  const b = prepareBoard(fixture()), chosen = routes(b)[0];
  model.answer = () => ({ ...advance(), choices: outgoing(b, chosen.to).map(choice) });
  await model.director.decide(b, chosen.actionPrompt, chosen);
  model.answer = () => verdict('refresh', { details: routes(b).map(e => detail(e.to)), choices: routes(b).map(choice) });
  await model.director.decide(b, '刷新', null, true);
  const ending = verdict('skip', { target: 'beacon', recap: '到达海灯。', details: [detail('beacon')], outcome: endingOutcome() });
  model.answer = () => ending;
  await model.director.decide(b, '去海灯', null, false, undefined, '海灯重亮。', ending);
  model.answer = () => ({ recap: '继续等待。', flags: [] });
  await model.director.settleReply(b, '等待返航。');
  assert.equal(model.prompts.length, 4);
  for (const prompt of model.prompts) {
    checkUpdates(prompt);
    assert.doesNotMatch(prompt, codes);
    assert.doesNotMatch(prompt, /公开 links|重绘候选：/);
  }
});

test('开局、自由判路和补判仅给新路线分配风味编号，已有出口只更新行动', async () => {
  const model = capture();
  model.answer = chapterAnswer;
  await model.director.start({ layers: 4, endings: 2, seed: 22 });
  assert.match(model.prompts[0], codes);
  assert.doesNotMatch(model.prompts[0], /顶层 choices 每项只写/);
  const b = prepareBoard(fixture());
  model.answer = () => ({ ...advance(), choices: outgoing(b, 'watch').map(choice) });
  for (const text of [undefined, '我已经进了钟楼。']) {
    await model.director.decide(b, '去钟楼', null, false, undefined, text);
    const prompt = model.prompts.at(-1);
    checkUpdates(prompt);
    assert.match(prompt, /仅.*replacement\.choices.*wildcard.*links.*flavor/);
    assert.match(prompt, codes);
  }
});
