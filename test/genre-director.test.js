import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, routes, validateBoardGraph } from '../src/board.js';
import { createDirector } from '../src/director.js';
import { buildPrompt } from '../src/prompt.js';
import { append, replay } from '../src/state.js';
import { transition } from '../src/transitions.js';
import { DEFAULTS, genreGuidance, getFlavorMeta, getGenre, getNodeMeta } from '../src/types.js';
import { edge, fixture, node, replan, wild } from './fixture.js';

function directorMock(prefs = {}) {
  const settings = { ...DEFAULTS, layers: 4, ...prefs };
  const model = { output: fixture(), prompts: [] };
  const director = createDirector(() => ({ chat: [] }), () => settings, async (_ctx, _s, prompt) => {
    model.prompts.push(prompt);
    return structuredClone(model.output);
  });
  return { director, model, settings };
}

test('开局题材快照用于导演生成、奇招、重绘、楼后结算和正文', async () => {
  const customRule = '围绕老唱片店的营业日常，禁止引入犯罪案件。';
  for (const genre of ['romance', 'custom']) {
    const { director, settings, model } = directorMock({ genre: 'daily', customGenreRule: '旧设置' });
    const board = await director.start({ genre, genreRule: customRule });
    assert.equal(board.genre, genre);
    assert.equal(board.maxPerLayer, 3);
    if (genre === 'custom') assert.equal(board.genreRule, customRule);
    else assert.equal(Object.hasOwn(board, 'genreRule'), false);
    settings.genre = 'intrigue';
    settings.customGenreRule = '另一局的规则';
    settings.genreTemplates = {
      [genre]: { story: '本局专用写法' }, intrigue: { story: '别局写法' },
    };
    const msg = {};
    append(msg, { kind: 'start', id: 'chapter', board });
    const restored = replay([msg]).board;
    for (const result of [wild(), replan()]) {
      model.output = result;
      await director.decide(restored, '我打算换个方式。');
    }
    model.output = { flags: [], recap: '人物留在原地交谈。' };
    await director.settleReply(restored, '两个人聊了一会儿。');
    for (const prompt of model.prompts) {
      assert.ok(prompt.includes(genreGuidance(genre, customRule)));
      assert.ok(prompt.includes('crisis=' + getNodeMeta('crisis', genre)[1]));
      assert.ok(prompt.includes('aggressive=' + getFlavorMeta('aggressive', genre)));
      assert.ok(prompt.includes(getGenre(genre).ending));
      assert.doesNotMatch(prompt, /别局写法|另一局的规则|战报/);
    }
    const writer = buildPrompt(restored, settings);
    assert.match(writer, /【故事题材与风格红线】/);
    assert.ok(writer.includes(genreGuidance(genre, customRule)));
    assert.ok(writer.includes(getNodeMeta('story', genre)[1]));
    assert.match(writer, /本局专用写法/);
    assert.doesNotMatch(writer, /别局写法|另一局的规则/);
    const ending = transition(restored, {
      route: 'skip', audit: { stage: true, goal: true, bottleneck: true },
      flags: [], choices: [], target: 'beacon', recap: '众人商定了今晚的安排。',
      details: [{ id: 'beacon', script: '晚餐后分别。', goal: '留下下次见面的机会。', foreshadowHook: '一张便签。' }],
    });
    assert.ok(buildPrompt(ending, settings).includes(getGenre(genre).ending));
  }
});

test('未覆盖题材的开局使用当前设置，旧棋盘使用冒险题材', async () => {
  const { director, settings } = directorMock({ genre: 'custom', customGenreRule: '聚焦家庭园艺。' });
  const board = await director.start();
  assert.equal(board.genreRule, settings.customGenreRule);
  assert.ok(buildPrompt(board, settings).includes(genreGuidance('custom', board.genreRule)));
  const legacy = prepareBoard(fixture());
  assert.equal(legacy.genre, 'adventure');
  assert.ok(buildPrompt(legacy, settings).includes(genreGuidance('adventure')));
});

function branchingBoard(width) {
  const b = fixture();
  const { dock, gate, beacon } = b.nodes;
  b.nodes = { dock, gate, beacon };
  b.endingNodeIds = ['beacon'];
  b.edges = [edge('gate', 'beacon')];
  for (let i = 0; i < width; i++) {
    const id = 'choice' + i;
    b.nodes[id] = node(id, 1, 'story', '候选' + i);
    b.edges.push(edge('dock', id), edge(id, 'gate'));
  }
  return b;
}

test('开局宽度 1 至 6 按设置校验，宽层可以给出超过三条行动', async () => {
  const { director, model, settings } = directorMock();
  for (const width of [1, 3, 4, 6]) {
    model.output = branchingBoard(width);
    settings.maxPerLayer = width;
    const b = await director.start();
    assert.equal(b.maxPerLayer, width);
    assert.equal(routes(b).length, width);
    assert.ok(model.prompts.at(-1).includes('每层最多 ' + width + ' 个格子'));
    model.output = branchingBoard(width + 1);
    await assert.rejects(director.start(), new RegExp('第 2 层超过自动生成每层上限 ' + width));
  }
  await assert.rejects(director.start({ endings: 3, maxPerLayer: 2 }), /终点数量/);
  for (const maxPerLayer of [0, 7, 1.5]) await assert.rejects(director.start({ maxPerLayer }), /上限/);
});

test('开局自动生成已满仍可奇招插格，落盘后可重放', async () => {
  for (const width of [1, 3, 6]) {
    const { director, model } = directorMock({ maxPerLayer: width });
    model.output = branchingBoard(width);
    const board = await director.start();
    model.output = wild();
    const decision = await director.decide(board, '借酒车通过。');
    assert.match(model.prompts.at(-1), new RegExp('replan 重绘时每层最多生成 ' + width));
    assert.match(model.prompts.at(-1), /wildcard[^。]*单层硬上限 10/);
    const first = {}, turn = {};
    append(first, { kind: 'start', id: 'start', board });
    append(turn, { kind: 'turn', id: 'move', base: 'start', decision });
    const restored = replay([first, turn]).board;
    assert.equal(restored.currentNodeId, 'cart');
    assert.equal(Object.values(restored.nodes).filter(n => n.layer === 1).length, width + 1);
    assert.equal(restored.maxPerLayer, width);
  }
});

test('整层最多容纳十格，旧棋盘也受硬上限约束', () => {
  for (const limit of [{ maxPerLayer: 3 }, {}]) {
    assert.equal(validateBoardGraph({ ...branchingBoard(10), ...limit }), true);
    assert.throws(() => validateBoardGraph({ ...branchingBoard(11), ...limit }), /第 2 层超过单层上限 10/);
  }
  assert.throws(() => transition(prepareBoard(branchingBoard(10)), wild()), /第 2 层超过单层上限 10/);
});

test('重绘遵守自动生成宽度，未配置生成宽度的旧局仍可重放', () => {
  const limited = prepareBoard({ ...fixture(), maxPerLayer: 2 });
  const redraw = replan();
  for (const id of ['shore', 'ridge']) {
    redraw.replacement.nodes.push(node(id, 2, 'ending', id));
    redraw.replacement.edges.push(edge('sea', id));
    redraw.replacement.endingNodeIds.push(id);
    redraw.details.push({ ...redraw.details.at(-1), id });
  }
  assert.throws(() => transition(limited, redraw), /第 3 层超过自动生成每层上限 2/);
  const first = {}, turn = {};
  append(first, { kind: 'start', id: 'start', board: branchingBoard(5) });
  append(turn, { kind: 'turn', id: 'turn', base: 'start', decision: wild() });
  const restored = replay([first, turn]).board;
  assert.equal(restored.maxPerLayer, undefined);
  assert.equal(restored.currentNodeId, 'cart');
  assert.equal(Object.values(restored.nodes).filter((n) => n.layer === 1).length, 6);
});
