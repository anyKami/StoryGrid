import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, routes, outgoing, hasEdgeCrossing, validateBoardGraph, visibleEnding } from '../src/board.js';
import { createDirector, isFastRoute } from '../src/director.js';
import { buildPrompt } from '../src/prompt.js';
import { append, replay } from '../src/state.js';
import { settleBoard, transition } from '../src/transitions.js';
import { DEFAULTS, genreGuidance, getFlavorMeta, getGenre, getNodeMeta } from '../src/types.js';
import { afterOpening, advance, detail, edge, endingOutcome, fixture, node, verdict, wild } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';

function directorMock(prefs = {}) {
  const settings = { ...DEFAULTS, layers: 4, ...prefs };
  const model = { answer: chapterAnswer, prompts: [] };
  const director = createDirector(() => ({ chat: [] }), () => settings, async (_ctx, _s, prompt) => {
    model.prompts.push(prompt);
    return model.answer(prompt);
  });
  return { director, model, settings };
}

function redrawAnswer(prompt) {
  const replacement = writeSkeleton(promptSkeleton(prompt, '重绘候选：'), false);
  return { route: 'replan', audit: { stage: false, goal: true, bottleneck: true },
    recap: '台风改变了港湾的航线。', flags: [], replacement };
}

test('智能翻牌只接受完整剧本，下游已备齐时直接揭晓并保留原行动', () => {
  const { director } = directorMock();
  const b = prepareBoard(fixture());
  const edge = routes(b).find(e => e.to === 'ferry');
  const local = () => director.localTurn(b, edge.actionPrompt, edge);
  for (const invalid of [
    { hydrated: false }, { title: '???' }, { situation: '前方的未知格尚在迷雾中，局势将在临近时揭晓。' },
    { script: '' }, { goal: undefined }, { foreshadowHook: '  ' }, { script: '待补写' },
  ]) {
    const original = b.nodes.ferry;
    b.nodes.ferry = { ...original, ...invalid };
    assert.equal(local(), null);
    b.nodes.ferry = original;
  }
  assert.equal(isFastRoute(b, edge), false);
  const pending = local();
  assert.ok(pending.deferExits);
  const changed = structuredClone(pending.decision);
  changed.details[0].script = '篡改剧本';
  assert.throws(() => transition(b, changed, { deferExits: true }), /不能延后填活/);
  for (const key of ['gate', 'inn']) Object.assign(b.nodes[key], detail(key), { hydrated: true });
  const { decision, deferExits } = local();
  assert.equal(deferExits, false);
  const next = transition(b, decision);
  assert.equal(next.nodes.ferry.revealed, true);
  assert.ok(!b.nodes.ferry.revealed);
  assert.deepEqual(routes(next), outgoing(b, 'ferry'));
  assert.throws(() => transition(b, { ...decision, details: [] }), /缺少翻牌结果/);
});

test('智能节省只为未翻牌未知格生成外部行动，入场依旧必须翻牌', async () => {
  const { director, model } = directorMock();
  const raw = fixture();
  Object.assign(raw.nodes.gate, { type: 'mystery', title: '密室主人的身份', situation: '暗门后的会面' });
  const board = prepareBoard(raw);
  const local = director.localTurn(board, '我去钟楼', routes(board)[0]);
  const pending = transition(board, local.decision, { deferExits: local.deferExits });
  model.answer = () => ({ recap: '守卫示意。', flags: [],
    choices: [{ id: 'watch_gate', actionTitle: '听远处的动静', actionPrompt: '我侧耳听。' }] });
  const result = await director.settleReply(pending, '守卫示意。');
  assert.doesNotMatch(model.prompts[0], /密室主人的身份|暗门后的会面/);
  assert.match(model.prompts[0], /未翻牌未知格除外/);
  assert.throws(() => settleBoard(pending, { ...result, details: [detail('gate')] }), /未翻牌未知格/);
  const next = settleBoard(pending, result);
  assert.equal(next.nodes.gate.hydrated, false);
  assert.equal(next.nodes.gate.status, 'available');
  assert.equal(routes(next)[0].id, 'watch_gate');
  assert.equal(director.localTurn(next, '听动静', routes(next)[0]), null);
});

test('智能节省：保留远期隐藏终点钥匙，漏写下格剧本拒绝整次结算，普通判路仍严格填活', async () => {
  const { director, model } = directorMock();
  const raw = fixture();
  raw.nodes.west.hiddenEnding = true;
  raw.nodes.west.unlockHint = '收下港务长的戒指';
  const edge = raw.edges.find(e => e.to === 'west');
  Object.assign(edge, { flavor: 'hidden', conditionFlag: 'ring' });
  raw.edges.push({ ...raw.edges.find(e => e.to === 'beacon'), from: 'ridge', id: 'ridge_beacon' });
  const board = prepareBoard(raw);
  const selected = routes(board).find(e => e.to === 'path');
  const local = director.localTurn(board, selected.actionPrompt, selected);
  assert.throws(() => transition(board, local.decision), /遗漏/);
  const pending = transition(board, local.decision, { deferExits: true });
  model.answer = () => ({ recap: '拿到了戒指。', flags: [{ id: 'ring', kind: 'hidden_key', text: '戒指在手' }],
    choices: [{ id: 'path_ridge', actionTitle: '翻过风口', actionPrompt: '我翻过风口。' }] });
  const result = await director.settleReply(pending, '港务长送给我戒指。');
  assert.match(model.prompts[0], /收下港务长的戒指/);
  assert.match(model.prompts[0], /"conditionFlag":"ring"/);
  assert.throws(() => settleBoard(pending, result), /尚未填活下格/);
  assert.deepEqual(pending.flags, []);
  const next = settleBoard(pending, { ...result, details: [detail('ridge')] });
  assert.ok(visibleEnding(next, next.nodes.west));
});

test('开局题材快照贯穿裁判、重绘、结算和正文，设置变更仅作用于新局', async () => {
  const customRule = '围绕老唱片店的营业日常，禁止引入犯罪案件。';
  for (const genre of ['romance', 'custom']) {
    const { director, settings, model } = directorMock({ genre: 'daily' });
    const board = await director.start({ genre, genreRule: customRule });
    assert.equal(board.genre, genre);
    assert.equal(board.genreRule, genre === 'custom' ? customRule : undefined);
    settings.genre = 'intrigue';
    settings.customGenreRule = '另一局的规则';
    settings.genreTemplates = { [genre]: { story: '本局专用写法' }, intrigue: { story: '别局写法' } };
    const msg = {};
    append(msg, { kind: 'start', id: 'chapter', board });
    const pending = replay([msg]).board;
    assert.equal(pending.opening, true);
    assert.equal(routes(pending).length, 0);
    assert.throws(() => transition(pending, advance()), /开篇结算完成前/);
    const restored = afterOpening(pending);
    model.answer = redrawAnswer;
    await director.decide(restored, '我改变了局势。');
    model.answer = () => ({ flags: [], recap: '人物留在原地交谈。' });
    await director.settleReply(restored, '两个人聊了一会儿。');
    for (const prompt of model.prompts) {
      assert.ok(prompt.includes(genreGuidance(genre, customRule)));
      assert.ok(prompt.includes('crisis=' + getNodeMeta('crisis', genre)[1]));
      assert.equal(prompt.includes('1=' + getFlavorMeta('aggressive', genre)), !prompt.includes('只结算这段'));
      assert.ok(prompt.includes(getGenre(genre).ending));
      assert.doesNotMatch(prompt, /别局写法|另一局的规则/);
    }
    assert.ok(buildPrompt(board, settings).includes('本局专用写法'));
  }
  const { director } = directorMock({ genre: 'custom', customGenreRule: '聚焦家庭园艺。' });
  assert.equal((await director.start()).genreRule, '聚焦家庭园艺。');
});

test('迷雾格标题可随开局和重绘一起生成，漏写仍可使用占位名', async () => {
  const { director, model, settings } = directorMock();
  const options = { layers: 6, seed: 12 };
  await director.start(options);
  assert.match(model.prompts[0], /建议整个省略/);
  settings.showFogTitles = true;
  const b = afterOpening(await director.start(options));
  assert.ok(Object.values(b.nodes).some(n => n.status === 'fog' && !n.hydrated && n.title.startsWith('迷雾中的')));
  model.answer = redrawAnswer;
  await director.decide(b, '局势改变了，要换个办法。');
  assert.equal(model.prompts.length, 3);
  for (const prompt of model.prompts.slice(1)) {
    assert.match(prompt, /普通迷雾格逐格只写 title.*不剧透.*未知格与羁绊格/);
    assert.doesNotMatch(prompt, /建议整个省略/);
  }
});

test('开局和下游重绘要求公开终点有不同实际取舍和可识别的无剧透标题', async () => {
  const { director, model } = directorMock({ genre: 'daily' });
  const board = afterOpening(await director.start({ endings: 2, includeHidden: false, seed: 12 }));
  model.answer = redrawAnswer;
  await director.decide(board, '局势改变了，要换个办法。');
  for (const prompt of model.prompts) {
    assert.match(prompt, /同章各终点.*含隐藏终点.*不同的阶段成果或取舍/);
    assert.match(prompt, /共用主目标.*实际差异.*不能只换/);
    assert.match(prompt, /公开终点的 title.*无剧透.*路线重点/);
    assert.match(prompt, /不预告成败.*隐藏终点/);
  }
});

test('开局只需填写近景、出发行动与终点，5–7 列均保留完整远层骨架及题材迷雾', async () => {
  const { director, model } = directorMock({ genre: 'romance' });
  for (const maxPerLayer of [5, 6, 7]) {
    for (const endings of [2, 3, 4]) {
      const b = afterOpening(await director.start({ maxPerLayer, endings, layers: 20, seed: 49 }));
      const map = promptSkeleton(model.prompts.at(-1));
      assert.deepEqual(b.endingNodeIds, map.endingNodeIds);
      assert.equal(b.endingNodeIds.length, endings);
      assert.equal(b.endingNodeIds.filter(id => b.nodes[id].hiddenEnding).length, endings === 2 ? 0 : 1);
      assert.equal(b.maxPerLayer, maxPerLayer);
      assert.equal(hasEdgeCrossing(b), false);
      assert.ok(routes(b).length >= 3);
      for (const n of map.nodes) {
        const stored = b.nodes[n.id];
        assert.equal(stored.col, n.col);
        if (n.layer < 2) assert.ok(stored.hydrated && stored.script);
        else if (n.type === 'ending') {
          assert.match(stored.title, /^终点/);
          if (n.hiddenEnding) assert.ok(stored.unlockHint);
        } else {
          assert.ok(stored.title.includes(getNodeMeta(n.type, 'romance')[1]));
          assert.equal(stored.hydrated, false);
          assert.equal(stored.script, undefined);
        }
      }
      for (const e of b.edges) {
        if (e.from === b.currentNodeId) assert.ok(e.opportunityCost && !e.pendingAction);
        else {
          const n = b.nodes[e.to];
          assert.equal(e.flavor, n.hiddenEnding ? 'hidden' :
            ({ crisis: 'aggressive', explore: 'stealth', rest: 'safe', boon: 'safe' }[n.type] ?? 'story'));
          assert.equal(e.pendingAction, true);
        }
      }
    }
  }
  for (const maxPerLayer of [0, 1, 3, 4, 8, 1.5]) await assert.rejects(director.start({ maxPerLayer }), /上限/);
  for (const endings of [1, 5]) await assert.rejects(director.start({ endings }), /终点数量/);
});

test('七列长篇接受公开终点按普通格多写的剧本字段', async () => {
  const { director, model } = directorMock();
  model.answer = prompt => {
    const map = promptSkeleton(prompt);
    const writing = writeSkeleton(map);
    for (const id of map.endingNodeIds) {
      Object.assign(writing.nodes[id], { script: '回收伏笔。', goal: '结束本章。', foreshadowHook: '留下余韵。', unlockHint: '继续冒险。' });
    }
    return writing;
  };
  const board = await director.start({ layers: 'long', maxPerLayer: 7, endings: 2, includeHidden: false, seed: 108 });
  assert.equal(model.prompts.length, 1);
  assert.equal(board.maxPerLayer, 7);
  for (const id of board.endingNodeIds) {
    assert.match(board.nodes[id].title, /^终点/);
    assert.equal(board.nodes[id].script, undefined);
    assert.equal(board.nodes[id].unlockHint, undefined);
  }
  assert.equal(validateBoardGraph(board), true);
});

function legacyEndings(count = 3) {
  const raw = fixture();
  Object.assign(raw.nodes.west, { hiddenEnding: true, unlockHint: '找到风口的信物。' });
  const westEdge = raw.edges.find(e => e.to === 'west');
  Object.assign(westEdge, { flavor: 'hidden', conditionFlag: 'hidden_key_0' });
  raw.edges.push(edge('ridge', 'beacon'));
  if (count === 2) {
    delete raw.nodes.cove;
    raw.edges = raw.edges.filter(e => e.to !== 'cove');
    raw.endingNodeIds = raw.endingNodeIds.filter(id => id !== 'cove');
  } else {
    raw.nodes.cove.unlockHint = '找到沉船的信物。';
    raw.edges.find(e => e.to === 'cove').conditionFlag = 'hidden_key_4';
  }
  return raw;
}

test('缺少 genre 的旧棋盘回放为 adventure，存档和显式题材保留', () => {
  const old = fixture();
  delete old.genre;
  const chat = [{}];
  append(chat[0], { id: 'legacy', kind: 'start', board: old });
  append(chat[0], { id: 'step', kind: 'turn', base: 'legacy', decision: advance() });
  const saved = JSON.parse(JSON.stringify(chat));
  const { board, revision } = replay(saved);
  assert.equal(board.genre, 'adventure');
  assert.equal(board.currentNodeId, 'watch');
  assert.equal(revision, 'step');
  assert.match(buildPrompt(board), /冒险探索/);
  assert.equal(Object.hasOwn(saved[0].extra.storyGridMap.ops[0].board, 'genre'), false);
  assert.equal(prepareBoard({ ...old, genre: 'romance' }).genre, 'romance');
  for (const genre of ['', null, 'unsupported'])
    assert.throws(() => prepareBoard({ ...old, genre }), /故事类型无效/);
});

test('旧档仍可回放 2 含 1 隐藏和 3 含 2 隐藏，公开保底不依赖解锁标记', () => {
  for (const count of [2, 3]) {
    const reply = {};
    append(reply, { id: 'old', kind: 'start', board: legacyEndings(count) });
    const { board } = replay(JSON.parse(JSON.stringify([reply])));
    assert.equal(board.endingNodeIds.length, count);
    assert.equal(board.endingNodeIds.filter(id => board.nodes[id].hiddenEnding).length, count - 1);
    assert.equal(validateBoardGraph(board), true);
  }
  const board = prepareBoard(legacyEndings());
  const hidden = board.endingNodeIds.filter(id => board.nodes[id].hiddenEnding);
  assert.equal(hidden.length, 2);
  assert.equal(validateBoardGraph(board), true);
  const gatedEdge = board.edges.find(e => e.to === hidden[0]);
  assert.ok(hidden.every(id => !visibleEnding(board, board.nodes[id])));
  board.flags = [{ id: gatedEdge.conditionFlag, text: '对应信物', kind: 'hidden_key' }];
  assert.equal(visibleEnding(board, board.nodes[hidden[0]]), true);
  assert.equal(visibleEnding(board, board.nodes[hidden[1]]), false);
  const gate = gatedEdge.from;
  const backup = outgoing(board, gate).find(e => !board.nodes[e.to].hiddenEnding);
  assert.ok(backup && !backup.conditionFlag);
  backup.conditionFlag = 'bonus';
  board.flags = [{ id: 'bonus', text: '额外道具', kind: 'state' }];
  assert.throws(() => validateBoardGraph(board), /公开终点/);
  board.nodes[backup.to].hiddenEnding = true;
  assert.throws(() => validateBoardGraph(board), /至少一个公开终点/);
});

test('七列长篇仅补写遗漏的终点字段，忽略回显的完整终点，保留已有标题和路线', async () => {
  const { director, model } = directorMock();
  let omitted, partial, intact, title, intactScene;
  model.answer = prompt => {
    if (model.prompts.length === 2) {
      assert.ok(prompt.includes(omitted) && prompt.includes(partial));
      assert.ok(!prompt.includes(intact));
      assert.match(prompt, /同章各终点.*含隐藏终点.*不同的阶段成果或取舍/);
      assert.deepEqual(promptData(prompt, '已写好的公开终点：'), [intactScene]);
      return { note: '已补写', nodes: {
        [omitted]: { title: '归潮', situation: '渡船返航。', score: 3 },
        [partial]: { situation: '钟声停了。' },
        [intact]: { ...intactScene, title: '不得覆盖原终点' },
      } };
    }
    const map = promptSkeleton(prompt);
    const writing = writeSkeleton(map);
    [omitted, partial, intact] = map.endingNodeIds;
    intactScene = { ...writing.nodes[intact] };
    delete writing.nodes[omitted];
    title = writing.nodes[partial].title;
    writing.nodes[partial].situation = ' ';
    return writing;
  };
  const board = await director.start({ layers: 'long', maxPerLayer: 7, endings: 3, includeHidden: false, seed: 108 });
  assert.equal(model.prompts.length, 2);
  assert.equal(board.nodes[omitted].title, '归潮');
  assert.ok(!Object.hasOwn(board.nodes[omitted], 'score'));
  assert.equal(board.nodes[partial].title, title);
  assert.equal(board.nodes[partial].situation, '钟声停了。');
  assert.match(board.nodes[intact].title, /^终点/);
  assert.equal(board.nodes[intact].title, intactScene.title);
  assert.equal(validateBoardGraph(board), true);
});

test('推演中切换连接不作废结果，终点补写沿用原连接，下一次推演采用新设置', async () => {
  const first = { mode: 'custom', url: 'https://a.invalid/v1', model: 'A', key: 'test-a' };
  const second = { mode: 'custom', url: 'https://b.invalid/v1', model: 'B', key: 'test-b' };
  const settings = { ...DEFAULTS, ...first };
  const calls = [];
  let id;
  const director = createDirector(() => ({ chat: [] }), () => settings, async (_, s, prompt) => {
    const { mode, url, model, key } = s;
    calls.push({ mode, url, model, key });
    if (calls.length === 2) return { nodes: { [id]: { title: '归航' } } };
    const map = promptSkeleton(prompt);
    const answer = writeSkeleton(map);
    if (calls.length === 1) {
      [id] = map.endingNodeIds;
      delete answer.nodes[id].title;
      Object.assign(settings, second);
    }
    return answer;
  });
  const options = { layers: 4, endings: 2, seed: 12 };
  const board = await director.start(options);
  assert.equal(board.nodes[id].title, '归航');
  await director.start(options);
  assert.deepEqual(calls, [first, first, second]);
});

test('推演已被主动取消时仍丢弃迟到的完整响应', async () => {
  const controller = new AbortController();
  const director = createDirector(() => ({ chat: [] }), () => DEFAULTS, async (_, _s, prompt) => {
    controller.abort();
    return chapterAnswer(prompt);
  });
  await assert.rejects(director.start({ layers: 4, endings: 2 }, controller.signal), { name: 'AbortError' });
});

test('开局拒绝遗漏近景、行动正文和模型擅改拓扑', async () => {
  for (const corrupt of [
    (w, m) => { delete w.nodes[m.currentNodeId]; },
    (w) => { Object.values(w.choices)[0].actionPrompt = '   '; },
    (w, m) => { const n = m.nodes.find(n => n.layer === 2); w.nodes[n.id] = { title: '钟楼', col: n.col + 1 }; },
    (w, m) => { w.nodes[m.currentNodeId].col = 4; },
    (w) => { Object.values(w.choices)[0].to = 'fake'; },
    (w) => { w.nodes.fake = { title: '新点' }; },
    (w) => { w.choices.fake = {}; },
    (w) => { w.edges = []; },
  ]) {
    const { director, model } = directorMock();
    model.answer = (p) => { const m = promptSkeleton(p), w = writeSkeleton(m); corrupt(w, m); return w; };
    await assert.rejects(director.start({ endings: 3, seed: 9 }));
  }
});

test('开局与重绘清洗模型附言和空字段，保留原响应与无代价路线', async () => {
  const { director, model } = directorMock();
  let original, snapshot;
  function noisy(writing, map) {
    writing.modelNote = '附言';
    writing.anchors[0].modelNote = '锚点附言';
    for (const scene of Object.values(writing.nodes)) scene.modelNote = '场景附言';
    const exit = map.edges.find(edge => edge.from === map.currentNodeId);
    Object.assign(writing.choices[exit.id], exit);
    Object.assign(writing.nodes[exit.to], map.nodes.find(n => n.id === exit.to));
    const end = map.nodes.find(n => n.type === 'ending' && !n.hiddenEnding);
    Object.assign(writing.nodes[end.id], { unlockHint: null, entryModifier: '  ', recap: '' });
    const [first, second] = Object.values(writing.choices);
    first.modelNote = { score: 1 };
    delete first.opportunityCost;
    second.opportunityCost = '';
  }
  model.answer = prompt => {
    const map = promptSkeleton(prompt);
    original = { ...writeSkeleton(map), reasoning: '分析', comment: '附言' };
    noisy(original, map);
    snapshot = structuredClone(original);
    return original;
  };
  const opened = afterOpening(await director.start({ genre: 'daily', endings: 2, includeHidden: false }));
  assert.deepEqual(original, snapshot);
  model.answer = prompt => {
    const map = promptSkeleton(prompt, '重绘候选：');
    original = redrawAnswer(prompt);
    noisy(original.replacement, map);
    original.replacement.nodes[map.currentNodeId] = { title: '多余的原格' };
    snapshot = structuredClone(original);
    return original;
  };
  const result = await director.decide(opened, '我另找新航路。');
  const redrawn = transition(opened, result);
  assert.deepEqual(original, snapshot);
  assert.equal(redrawn.nodes[redrawn.currentNodeId].title, opened.nodes[opened.currentNodeId].title);
  for (const board of [opened, redrawn]) {
    assert.doesNotMatch(JSON.stringify(board), /modelNote/);
    for (const e of outgoing(board).slice(0, 2)) assert.ok(!Object.hasOwn(e, 'opportunityCost'));
    for (const id of board.endingNodeIds) assert.ok(!Object.hasOwn(board.nodes[id], 'unlockHint'));
  }
});

test('开局与重绘把英文变体和题材中文风味还原为协议键', async () => {
  const { director, model } = directorMock({ genre: 'romance' });
  function localize(writing, map) {
    const [first, second] = map.edges.filter(e => e.from === map.currentNodeId);
    writing.choices[first.id].flavor = '  SAFE ';
    writing.choices[second.id].flavor = '直球路线';
    for (const e of map.edges.filter(e => e.conditionFlag)) writing.choices[e.id] = { flavor: '隐藏' };
    return [first.id, second.id];
  }
  let startIds, redrawIds, original;
  model.answer = prompt => {
    const map = promptSkeleton(prompt);
    original = writeSkeleton(map);
    startIds = localize(original, map);
    return original;
  };
  const opened = afterOpening(await director.start({ seed: 23, endings: 3, layers: 8 }));
  assert.deepEqual(startIds.map(id => opened.edges.find(e => e.id === id).flavor), ['safe', 'aggressive']);
  assert.equal(original.choices[startIds[0]].flavor, '  SAFE ');
  assert.ok(opened.edges.some(e => e.conditionFlag && e.flavor === 'hidden'));
  assert.match(model.prompts[0], /conditionFlag.*hidden/);

  model.answer = prompt => {
    const map = promptSkeleton(prompt, '重绘候选：');
    const result = redrawAnswer(prompt);
    redrawIds = localize(result.replacement, map);
    return result;
  };
  const decision = await director.decide(opened, '她决定改变今晚的安排。');
  const redrawn = transition(opened, decision);
  assert.deepEqual(redrawIds.map(id => redrawn.edges.find(e => e.id === id).flavor), ['safe', 'aggressive']);
});

test('开局与重绘接受 1–4 数字风味，隐藏边省略风味也能还原', async () => {
  const { director, model } = directorMock({ genre: 'romance' });
  function numberedChoices(writing, map) {
    const open = map.edges.filter(e => !e.conditionFlag);
    const root = open.filter(e => e.from === map.currentNodeId);
    const [first, second] = root;
    const [third, fourth] = open.filter(e => e.from !== map.currentNodeId);
    writing.choices[first.id].flavor = 1;
    writing.choices[second.id].flavor = '2';
    writing.choices[third.id] = { flavor: 3 };
    writing.choices[fourth.id] = { flavor: '4' };
    for (const e of map.edges.filter(e => e.conditionFlag))
      writing.choices[e.id] = { opportunityCost: '' };
    return [first.id, second.id, third.id, fourth.id];
  }
  let ids;
  model.answer = prompt => {
    const map = promptSkeleton(prompt);
    const writing = writeSkeleton(map);
    ids = numberedChoices(writing, map);
    return writing;
  };
  const opened = afterOpening(await director.start({ seed: 23, endings: 3, layers: 8 }));
  const flavors = ['aggressive', 'stealth', 'safe', 'story'];
  assert.deepEqual(ids.map(id => opened.edges.find(e => e.id === id).flavor), flavors);
  assert.ok(opened.edges.some(e => e.conditionFlag && e.flavor === 'hidden'));
  assert.match(model.prompts[0], /1=直球、2=婉转、3=温柔、4=顺势/);
  assert.match(model.prompts[0], /conditionFlag.*省略 flavor/);

  model.answer = prompt => {
    const map = promptSkeleton(prompt, '重绘候选：');
    const result = redrawAnswer(prompt);
    ids = numberedChoices(result.replacement, map);
    return result;
  };
  const result = await director.decide(opened, '我决定另找一条路。');
  assert.deepEqual(ids.map(id => result.replacement.edges.find(e => e.id === id).flavor), flavors);
});

test('奇招连线可以用数字风味，最终裁决和棋盘仍保存英文键', async () => {
  const { director, model } = directorMock({ genre: 'romance' });
  const answer = wild();
  answer.links[0].flavor = 3;
  model.answer = () => answer;
  const board = prepareBoard(fixture());
  const result = await director.decide(board, '我临时找了一条岔路。');
  assert.match(model.prompts[0], /links 中的 flavor 按上面的编号填写/);
  assert.equal(answer.links[0].flavor, 3);
  assert.equal(result.links[0].flavor, 'safe');
  assert.equal(transition(board, result).edges.find(e => e.id === result.links[0].id).flavor, 'safe');
});

test('按正文重判发前选定的终点时限制原路线，拒绝模型改道', async () => {
  const { director, model } = directorMock();
  const b = prepareBoard(fixture());
  const ending = verdict('skip', { target: 'beacon', recap: '抵达海灯。',
    details: [detail('beacon')], outcome: endingOutcome() });
  model.answer = () => ending;
  const judge = () => director.decide(b, '出发', null, false, undefined, '海灯亮了。', ending);
  assert.equal((await judge()).target, 'beacon');
  assert.match(model.prompts[0], /固定 route=skip、target=beacon/);
  const example = JSON.parse(model.prompts[0].split('\n').find(line=>line.startsWith('{"route":')));
  assert.equal(example.route,'skip');
  assert.equal(example.target,'beacon');
  assert.ok(example.outcome?.payoffs.length);
  assert.doesNotMatch(model.prompts[0], /重绘候选：/);
  const {target,...withoutTarget}=ending;
  model.answer = () => withoutTarget;
  assert.equal((await judge()).target, target);
  model.answer = () => ({...ending,target:'west'});
  await assert.rejects(judge(), /不能更改已选终点/);
  model.answer = () => verdict('stay');
  await assert.rejects(judge(), /不能更改已选终点/);
});

test('重判多出口终点，漏写目标沿用已选路线，明确给出另一条边则拒绝', async () => {
  const {director,model}=directorMock();
  const b=transition(prepareBoard(fixture()),verdict('skip',{
    target:'inn', recap:'抵达驿站', details:['inn','beacon','cove'].map(detail),
    flags:[{id:'key',kind:'hidden_key',text:'铜钥匙'}],
  }));
  assert.equal(routes(b).length,2);
  const ending=verdict('align',{target:'beacon',edgeId:'inn_beacon',recap:'点亮海灯',outcome:endingOutcome()});
  const judge=()=>director.decide(b,'出发',null,false,undefined,'海灯亮了。',ending);
  model.answer=()=>verdict('align',{recap:'点亮海灯',outcome:endingOutcome()});
  assert.equal((await judge()).target,'beacon');
  model.answer=()=>verdict('align',{edgeId:'inn_cove',recap:'突然转向',outcome:endingOutcome()});
  await assert.rejects(judge(),/不能更改已选终点/);
});

test('奇招先规范路由再清理空条件，保留模型返回的原始文本', async () => {
  const { director, model } = directorMock();
  const answer = wild();
  answer.route = ' WILDCARD ';
  answer.choices = null;
  answer.node.note = '新格说明';
  Object.assign(answer.links[0], { flavor: 3, conditionFlag: ' ', note: '路线说明' });
  const original = structuredClone(answer);
  model.answer = () => answer;
  const result = await director.decide(prepareBoard(fixture()), '我打算混进城。');
  assert.equal(result.route, 'wildcard');
  assert.deepEqual(result.choices, []);
  assert.equal(result.links[0].flavor, 'safe');
  assert.ok(!Object.hasOwn(result.links[0], 'conditionFlag'));
  assert.ok(!Object.hasOwn(result.links[0], 'note') && !Object.hasOwn(result.node, 'note'));
  assert.deepEqual(answer, original);
  model.answer = () => verdict(' MOVE ');
  await assert.rejects(director.decide(prepareBoard(fixture()), '出发。'), /收到 " MOVE "/);
});

test('奇招接回隐藏终点只能沿用原入边条件，省略风味和显式 hidden 均受约束', async () => {
  const { director, model } = directorMock();
  const board = transition(prepareBoard(fixture()), verdict('align', {
    target: 'ferry', recap: '登船。', details: ['ferry', 'gate', 'inn'].map(detail),
    flags: [{ id: 'weather', kind: 'state', text: '海面晴朗' }],
  }));
  const link = { ...edge('detour', 'cove', 'hidden'), conditionFlag: 'weather' };
  const answer = verdict('wildcard', {
    node: node('detour', 2, 'wildcard', '绕行'), recap: '绕过驿站。',
    details: ['detour', 'beacon', 'cove'].map(detail),
    links: [edge('detour', 'beacon'), link],
  });
  model.answer = () => answer;
  assert.throws(() => transition(board, answer), /隐藏终点.*条件/);
  // 已有存档可能带有旧版允许的其它条件。历史回放仍需保留后续操作。
  assert.equal(transition(board, answer, { fromHistory: true }).currentNodeId, 'detour');
  await assert.rejects(director.decide(board, '绕路。'), /隐藏终点.*条件/);
  delete link.flavor;
  await assert.rejects(director.decide(board, '绕路。'), /隐藏终点.*条件/);
  link.conditionFlag = 'key';
  const result = await director.decide(board, '绕路。');
  assert.match(model.prompts[0], /接回隐藏终点.*conditionFlag.*省略 flavor/);
  assert.equal(result.links[1].flavor, 'hidden');
  const gated = transition(board, result);
  assert.equal(visibleEnding(gated, gated.nodes.cove), false);
  assert.deepEqual(routes(gated).map(e => e.to), ['beacon']);
  const unlocked = settleBoard(gated, { recap: '取得钥匙。', flags: [
    { id: 'key', kind: 'hidden_key', text: '铜钥匙' },
  ] });
  assert.deepEqual(routes(unlocked).map(e => e.to), ['beacon', 'cove']);
});

test('未知风味和公开隐藏冲突保留拦截并指出路线及实际返回值', async () => {
  for (const [value, conditional, expected] of [
    ['浪漫攻略', false, /未知风味|允许/],
    [0, false, /1–4/],
    ['5', false, /1–4/],
    [2.5, false, /1–4/],
    [true, false, /1–4/],
    ['隐藏路线', false, /公开路线/],
    ['safe', true, /隐藏路线/],
  ]) {
    const { director, model } = directorMock();
    let id;
    model.answer = prompt => {
      const map = promptSkeleton(prompt), writing = writeSkeleton(map);
      id = map.edges.find(e => conditional ? e.conditionFlag : e.from === map.currentNodeId && !e.conditionFlag).id;
      writing.choices[id] = { ...writing.choices[id], flavor: value };
      return writing;
    };
    await assert.rejects(director.start({ seed: 23, endings: 3, layers: 8 }),
      error => error.message.includes('行动风味无效') && error.message.includes(id) &&
        error.message.includes(typeof value === 'boolean' ? '非数字或字符串' : String(value)) && expected.test(error.message));
  }
});

test('中远层可只命名或只定风味，其余剧情与行动仍待临近时补写', async () => {
  const { director, model } = directorMock();
  let tagged, flavored;
  model.answer = (prompt) => {
    const map = promptSkeleton(prompt), writing = writeSkeleton(map);
    tagged = map.nodes.find(n => n.layer === 2).id;
    flavored = map.edges.find(e => e.from !== map.currentNodeId && e.to === tagged).id;
    writing.nodes[tagged] = { title: '暮色中的钟楼' };
    writing.choices[flavored] = { flavor: 'safe' };
    return writing;
  };
  const b = await director.start({ layers: 6 });
  assert.equal(b.nodes[tagged].title, '暮色中的钟楼');
  assert.equal(b.nodes[tagged].hydrated, false);
  const e = b.edges.find(e => e.id === flavored);
  assert.equal(e.flavor, 'safe');
  assert.equal(e.pendingAction, true);
});

test('临近迷雾格一次补上正式标题、局势、剧本和出边，拒绝沿用占位文本', async () => {
  const { director, model } = directorMock();
  const b = afterOpening(await director.start({ seed: 81, layers: 9 }));
  const chosen = routes(b)[0], kids = outgoing(b, chosen.to);
  const options = kids.map(({ id }) => ({ id, actionTitle: '跟踪来客', actionPrompt: '我跟上来客。' }));
  const result = verdict('align', { target: chosen.to, recap: '玩家进入港区。',
    details: [...new Set([chosen.to, ...kids.map(e => e.to)])].map(detail), choices: options });
  model.answer = () => structuredClone(result);
  const stored = await director.decide(b, '跟进', chosen);
  assert.match(model.prompts.at(-1), /已有远景 title 时可沿用或细化，仍须写出 title/);
  const compact = JSON.parse(model.prompts.at(-1).split('\n').find(s => s.startsWith('棋盘：')).slice(3));
  // A locked choice needs its own exits, plus the ending briefs for future revisions.
  assert.deepEqual(new Set(Object.keys(compact.nodes)),
    new Set([b.currentNodeId, chosen.to, ...kids.map(e => e.to), ...b.endingNodeIds]));
  assert.deepEqual(new Set(compact.edges.map(e => e.id ?? e[0])), new Set([chosen.id, ...kids.map(e => e.id)]));
  assert.doesNotMatch(JSON.stringify(compact), /局势将在临近时揭晓|我向前探看接下来的路/);
  const next = transition(b, stored);
  for (const e of kids) {
    assert.equal(next.nodes[e.to].title, detail(e.to).title);
    assert.equal(next.nodes[e.to].situation, detail(e.to).situation);
    assert.equal(next.nodes[e.to].hydrated, true);
    assert.equal(next.edges.find(x => x.id === e.id).pendingAction, undefined);
  }
  delete result.details.at(-1).title;
  await assert.rejects(director.decide(b, '跟进', chosen), /正式标题/);
  assert.equal(b.nodes[kids[0].to].hydrated, false);
});

test('重绘一次请求提供全部新选择，连续重绘不碰撞且重放不取随机数', async () => {
  const { director, model } = directorMock();
  const before = afterOpening(await director.start({ maxPerLayer: 7, layers: 8, endings: 4 }));
  const current = before.nodes[before.currentNodeId];
  model.answer = redrawAnswer;
  let previous = before;
  for (let i = 1; i <= 2; i++) {
    const d = await director.decide(previous, '离开旧港');
    assert.equal(model.prompts.length, i + 1);
    const after = transition(previous, d);
    assert.deepEqual(after, transition(previous, JSON.parse(JSON.stringify(d))));
    assert.equal(after.currentNodeId, current.id);
    assert.equal(after.nodes[current.id].col, current.col);
    assert.equal(after.archive.length, i);
    assert.equal(routes(after).length, 4);
    assert.ok(routes(after).every(e => e.opportunityCost && after.nodes[e.to].hydrated));
    assert.equal(after.endingNodeIds.length, 4);
    assert.equal(after.endingNodeIds.filter(id => after.nodes[id].hiddenEnding).length, 1);
    assert.equal(after.nodes[after.endingNodeIds[0]].layer, 7);
    assert.ok(after.endingNodeIds.every(id => !previous.nodes[id] && after.nodes[id].situation));
    assert.equal(validateBoardGraph(after), true);
    previous = after;
  }
  model.answer = (p) => { const r = redrawAnswer(p); r.replacement.edges = []; return r; };
  await assert.rejects(director.decide(before, '改写'), /字段/);
});

test('奇招按父格距离分列，同距离靠左、满宽后占溢出列，十列全满拒绝', () => {
  const b = prepareBoard(fixture());
  const move = wild();
  const first = transition(b, move);
  assert.equal(first.nodes.cart.col, 1);
  for (const col of [1, 4, 5, 6, 7, 8, 9]) {
    const n = node('extra' + col, 1, 'wildcard', '旧奇招', col);
    Object.assign(n, { origin: 'wildcard', status: 'missed' });
    b.nodes[n.id] = n;
    b.edges.push(edge('dock', n.id), edge(n.id, 'gate'));
    if (col < 9) {
      const next = transition(b, move);
      assert.equal(next.nodes.cart.col, col === 1 ? 4 : col + 1);
      assert.deepEqual(next, transition(b, structuredClone(move)));
    }
  }
  assert.throws(() => transition(b, move), /单层上限 10/);
});


const hiddenEndingOptions = { layers: 10, maxPerLayer: 7, endings: 4, seed: 0 };

function promptData(prompt, prefix) {
  return JSON.parse(prompt.split('\n').find(line => line.startsWith(prefix)).slice(prefix.length));
}

test('楼后结算在起点按远处两个隐藏终点的信物独立解锁', async () => {
  const { director, model } = directorMock();
  let board = prepareBoard(legacyEndings());
  const hidden = board.endingNodeIds.map(id => board.nodes[id]).filter(n => n.hiddenEnding);
  const targets = hidden.map(n => ({
    id: n.id, unlockHint: '取得第' + n.col + '号信物', conditionFlag: 'hidden_key_' + n.col,
  }));
  hidden.forEach((n, i) => { n.unlockHint = targets[i].unlockHint; });
  const gate = board.edges.find(e => e.to === hidden[0].id);
  assert.equal(hidden.length, 2);
  for (let i = 0; i <= targets.length; i++) {
    model.answer = prompt => {
      const { hiddenTargets, exits } = promptData(prompt, '当前局势：');
      assert.ok(exits.every(({ edge, node }) => node.id === edge.to && board.nodes[node.id].layer === 1));
      assert.deepEqual(hiddenTargets, i < 2 ? targets.slice(i) : undefined);
      if (i === 2) return { flags: [], recap: '信物已集齐。' };
      assert.match(prompt, /conditionFlag.*flag\.id.*hidden_key/);
      const { conditionFlag, unlockHint } = hiddenTargets[0];
      return { flags: [{ id: conditionFlag, text: unlockHint, kind: 'hidden_key' }], recap: '收到信物。' };
    };
    // Exercise duplicate incoming conditions in the prompt while settling the original playable board.
    const promptBoard = { ...board, edges: [...board.edges, { ...gate, id: 'second_gate' }] };
    const settlement = await director.settleReply(promptBoard, targets[i]?.unlockHint ?? '休息');
    board = settleBoard(board, settlement);
    assert.ok(visibleEnding(board, board.nodes[hidden[0].id]));
    assert.equal(visibleEnding(board, board.nodes[hidden[1].id]), i >= 1);
  }
});

test('楼后裁判只看到未翻牌未知格的公开信息，翻牌后可读取完整场景', async () => {
  const { director, model } = directorMock();
  const b = prepareBoard(fixture());
  const target = b.nodes.ferry;
  const secret = {
    title: '暗舱代理人的真名',
    situation: '守在暗舱的是伪装的船主。',
    script: '谈判结束后亮出私印。',
    goal: '查明船主的真实身份。',
    foreshadowHook: '封漆刻着私印图案。',
  };
  Object.assign(target, secret);
  model.answer = () => ({ flags: [], recap: '在岸边听见一阵水声。' });
  for (const revealed of [false, true]) {
    target.revealed = revealed;
    await director.settleReply(b, '在岸边听见一阵水声。');
    const prompt = model.prompts.at(-1);
    const { edge, node } = promptData(prompt, '当前局势：').exits.find(exit => exit.edge.to === target.id);
    assert.equal(edge.id, 'dock_ferry');
    assert.match(prompt, /未翻牌未知格.*行动与代价只能描写可观察到的外部迹象.*严禁提前揭露/);
    for (const value of Object.values(secret)) assert.equal(prompt.includes(value), revealed, value);
    assert.deepEqual(node, revealed ? target : { id: target.id, type: 'mystery', revealed: false });
  }
});

test('楼后结算只列出进行中章节尚未错失的隐藏终点', async () => {
  const { director, model } = directorMock();
  const b = prepareBoard(legacyEndings());
  const [missed, eligible] = b.endingNodeIds.map(id => b.nodes[id]).filter(n => n.hiddenEnding);
  missed.status = 'missed';
  model.answer = () => ({ flags: [], recap: '在港口休整。' });

  await director.settleReply(b, '在港口休整。');
  const activePrompt = model.prompts.at(-1);
  assert.deepEqual(promptData(activePrompt, '当前局势：').hiddenTargets, [{
    id: eligible.id, unlockHint: eligible.unlockHint, conditionFlag: 'hidden_key_' + eligible.col,
  }]);
  assert.doesNotMatch(activePrompt, new RegExp('hidden_key_' + missed.col));

  const finished = { ...b, status: 'completed', currentNodeId: b.endingNodeIds.find(id => !b.nodes[id].hiddenEnding) };
  await director.settleReply(finished, '本章结束。');
  const lastPrompt = model.prompts.at(-1);
  assert.equal(Object.hasOwn(promptData(lastPrompt, '当前局势：'), 'hiddenTargets'), false);
  assert.doesNotMatch(lastPrompt, /hiddenTargets|hidden_key_\d/);
});

test('生成和终点补写锁定同一份路线图 API，后续结算仍走当前裁判', async () => {
  const map = { apiConfigName: '绘图', mode: 'custom', url: 'https://map.invalid', key: 'test-map-key',
    model: 'writer', chatPreset: '', tokens: 7000, temperature: 0, timeout: 90, viaTavern: true,
    customParams: '{"top_p":0.8}' };
  const original = { ...map };
  const settings = { ...DEFAULTS, mode: 'profile', profile: 'judge', model: 'judge',
    mapApiConfig: '绘图', savedApiConfigs: [map] };
  const calls = [];
  let patch;
  const director = createDirector(() => ({ chat: [] }), () => settings, async (_, s, prompt) => {
    calls.push(s);
    assert.doesNotMatch(prompt, /test-map-key/);
    if (calls.length === 1) {
      const result = chapterAnswer(prompt);
      const id = promptSkeleton(prompt).endingNodeIds[0];
      patch = { nodes: { [id]: { situation: result.nodes[id].situation } } };
      delete result.nodes[id].situation;
      map.model = 'changed';
      return result;
    }
    if (calls.length === 2) return patch;
    if (calls.length === 3) return { flags: [], recap: '守卫离去' };
    return chapterAnswer(prompt);
  });
  const signal = new AbortController().signal;
  const board = await director.start({ seed: 20, layers: 4, targetLength: 'epic' }, signal);
  assert.equal(calls.length, 2);
  for (const s of calls) {
    for (const [key, value] of Object.entries(original)) assert.equal(s[key], value);
    assert.equal(s.length, 'epic');
    assert.equal(s.profile, '');
  }
  assert.doesNotMatch(JSON.stringify(board), /test-map-key|mapApiConfig|map\.invalid/);
  await director.settleReply(afterOpening(board), '守卫离去', signal);
  await director.start({ seed: 20, layers: 4, mapApiConfig: '' });
  assert.deepEqual(calls.slice(2).map(s => s.profile), ['judge', 'judge']);
  assert.equal(settings.model, 'judge');
  await assert.rejects(director.start({ mapApiConfig: '已删除' }), /重新选择/);
  assert.equal(calls.length, 4);
});

test('四终点局只补缺失字段，传递唯一隐藏条件并保留已有文本和模型原响应', async () => {
  const { director, model } = directorMock();
  let original, saved, patch, savedPatch, first, second;
  model.answer = prompt => {
    if (model.prompts.length === 1) {
      const map = promptSkeleton(prompt);
      first = map.nodes.find(n => n.hiddenEnding);
      second = map.nodes.find(n => n.type === 'ending' && !n.hiddenEnding);
      original = writeSkeleton(map);
      delete original.nodes[first.id].unlockHint;
      delete original.nodes[second.id].situation;
      saved = structuredClone(original);
      return original;
    }
    const needed = promptData(prompt, '待补终点：');
    assert.deepEqual(needed.map(n => n.conditionFlag), ['hidden_key_' + first.col, undefined]);
    assert.deepEqual(needed.map(n => n.missing), [['unlockHint'], ['situation']]);
    assert.deepEqual(needed.map(n => n.existing), [original.nodes[first.id], original.nodes[second.id]]);
    patch = { nodes: {
      [first.id]: { title: '重复标题', unlockHint: '找到半封信', script: '多写的剧本' },
      [second.id]: { situation: '等待来信', unlockHint: null, goal: '   ' },
    } };
    savedPatch = structuredClone(patch);
    return patch;
  };
  const board = await director.start(hiddenEndingOptions);
  assert.equal(model.prompts.length, 2);
  assert.equal(board.endingNodeIds.length, 4);
  assert.equal(board.endingNodeIds.filter(id => board.nodes[id].hiddenEnding).length, 1);
  assert.equal(board.nodes[first.id].unlockHint, '找到半封信');
  assert.equal(board.nodes[first.id].title, saved.nodes[first.id].title);
  assert.equal(board.nodes[first.id].script, undefined);
  assert.equal(board.nodes[second.id].unlockHint, saved.nodes[second.id].unlockHint);
  assert.equal(board.nodes[second.id].situation, '等待来信');
  assert.deepEqual(original, saved);
  assert.deepEqual(patch, savedPatch);
});

test('终点补写仍缺有效提示或擅改坐标时明确拒绝且只补一次', async () => {
  for (const invalid of [{ unlockHint: null }, { unlockHint: '拿到信物', col: 1 }]) {
    const { director, model } = directorMock();
    let id;
    model.answer = prompt => {
      if (id) return { nodes: { [id]: invalid } };
      const map = promptSkeleton(prompt), writing = writeSkeleton(map);
      id = map.nodes.find(n => n.hiddenEnding).id;
      delete writing.nodes[id].unlockHint;
      return writing;
    };
    await assert.rejects(director.start(hiddenEndingOptions), /开局终点补写失败/);
    assert.equal(model.prompts.length, 2);
  }
});

test('远景多写剧本与行动时只取标题和匹配的风味，冲突风味仍拒绝', async () => {
  const { director, model } = directorMock();
  let node, edge, hidden;
  for (const invalid of [undefined, 'hidden', 'unknown', 'publicOnHidden']) {
    model.answer = prompt => {
      const map = promptSkeleton(prompt), writing = writeSkeleton(map);
      node = map.nodes.find(n => n.layer === 2);
      edge = map.edges.find(e => e.to === node.id);
      hidden = map.edges.find(e => e.conditionFlag);
      writing.nodes[node.id] = { title: '钟楼', situation: '提前写出的局势', script: '提前写出的剧本' };
      writing.choices[edge.id] = { actionTitle: '提前行动', actionPrompt: '我提前行动。',
        ...(invalid && invalid !== 'publicOnHidden' && { flavor: invalid }) };
      writing.choices[hidden.id] = { flavor: invalid === 'publicOnHidden' ? 'safe' : 'hidden', opportunityCost: '提前代价' };
      return writing;
    };
    if (invalid) {
      await assert.rejects(director.start(hiddenEndingOptions), /风味/);
      continue;
    }
    const board = await director.start(hiddenEndingOptions);
    const fog = board.nodes[node.id], route = board.edges.find(e => e.id === edge.id);
    assert.equal(fog.title, '钟楼');
    assert.match(fog.situation, /迷雾/);
    assert.equal(fog.script, undefined);
    assert.equal(fog.hydrated, false);
    assert.equal(route.pendingAction, true);
    assert.notEqual(route.actionTitle, '提前行动');
    assert.notEqual(route.actionPrompt, '我提前行动。');
    assert.equal(route.flavor, ({ crisis: 'aggressive', explore: 'stealth', rest: 'safe', boon: 'safe' })[node.type] ?? 'story');
    assert.equal(board.edges.find(e => e.id === hidden.id).opportunityCost, undefined);
  }
});

test('同一隐藏终点允许成功、落空或重大失败，正文、结算与回放均承接实际结果', async () => {
  const { director, model, settings } = directorMock();
  const start = fixture();
  const approach = verdict('skip', {target:'inn', recap:'抵达驿站',
    details:['inn','beacon','cove'].map(detail), flags:[{id:'key',kind:'hidden_key',text:'铜钥匙'}]});
  const b = transition(prepareBoard(start), approach);
  const selected = routes(b).find(edge => edge.to === 'cove');
  for (const [tone, summary] of [
    ['complete','取回了账本。'], ['bittersweet','没找到原件，只带回一页抄本。'], ['turbulent','抢救账本失败，舱室已被淹没。'],
  ]) {
    const outcome = {tone, summary, payoffs:['铜钥匙打开了舱门。']};
    model.answer = () => verdict('align', {target:'cove', recap:'进入沉船。', outcome});
    const decision = await director.decide(b, selected.actionPrompt, selected);
    assert.match(model.prompts.at(-1), /隐藏终点也可能失败.*钥匙只保证准入.*失败、意外收获或复杂得失/s);
    const end = transition(b, decision);
    assert.equal(end.currentNodeId, 'cove');
    assert.equal(end.status, 'completed');
    assert.ok(buildPrompt(end, settings).includes(summary));
    model.answer = () => ({flags:[], recap:summary});
    const result = await director.settleReply(end, summary);
    assert.match(model.prompts.at(-1), /只记正文实际呈现的成败/);
    const msg = {mes:summary};
    append(msg, {kind:'start',id:'s',board:start});
    append(msg, {kind:'turn',id:'t',base:'s',decision:approach});
    append(msg, {kind:'turn',id:'e',base:'t',decision});
    append(msg, {kind:'settle',id:'f',base:'e',text:summary,result});
    assert.deepEqual(replay([msg]).board.outcome, outcome);
  }
});

test('已填活终点无快路，锁定路线和自由输入均交由裁判判定成色及因果', async () => {
  const { director, model } = directorMock();
  const b = transition(prepareBoard(fixture()), advance());
  const mid = transition(b, verdict('align', { target: 'gate', recap: '打开旧闸门。', details: [detail('beacon')] }));
  const [selected] = routes(mid);
  selected.opportunityCost = '海灯只能再燃烧一晚。';
  assert.equal(isFastRoute(mid, selected), false);
  model.answer = () => verdict('align', { target: 'beacon', recap: '登塔。', outcome: endingOutcome() });
  const ending = await director.decide(mid, selected.actionPrompt, selected);
  assert.equal(ending.edgeId, selected.id);
  assert.deepEqual(ending.outcome, endingOutcome());
  assert.equal(model.prompts.length, 1);
  assert.match(model.prompts.at(-1), /进入终点格必须.*outcome/);
  assert.match(model.prompts.at(-1), /complete.*bittersweet.*turbulent/);
  assert.match(model.prompts.at(-1), /未解.*cost.*付账/);
  assert.match(model.prompts.at(-1), /海灯只能再燃烧一晚/);
  assert.deepEqual(ending.details, []);
  assert.deepEqual(ending.choices, []);
  model.answer = () => verdict('skip', {
    target: 'beacon', recap: '绕路登塔。', details: [detail('beacon')], outcome: endingOutcome(),
  });
  assert.equal((await director.decide(b, '我绕过闸门直接登塔。')).route, 'skip');
  assert.match(model.prompts.at(-1), /进入终点格必须.*outcome/);
  model.answer = () => verdict('align', { target: 'beacon', recap: '登塔。' });
  await assert.rejects(director.decide(mid, selected.actionPrompt, selected), /outcome|终局/);
});

test('锁定普通路线或重推路线时忽略终点规则，远处仍可存在公开终点', async () => {
  const { director, model } = directorMock();
  const b = prepareBoard(fixture());
  const selected = routes(b).find(e => e.to === 'watch');
  const choice = outgoing(b, selected.to).map(({ id, actionTitle, actionPrompt }) => ({ id, actionTitle, actionPrompt }));
  model.answer = () => ({ ...advance(), choices: choice });
  const decision = await director.decide(b, selected.actionPrompt, selected);
  assert.equal(decision.target, 'watch');
  assert.match(model.prompts.at(-1), /玩家已锁定路线/);
  assert.doesNotMatch(model.prompts.at(-1), /\boutcome\b/);

  const options = routes(b);
  model.answer = () => verdict('refresh', {
    details: options.map(e => detail(e.to)),
    choices: options.map(({ id, actionTitle, actionPrompt }) => ({ id, actionTitle, actionPrompt })),
  });
  await director.decide(b, '重推路线', null, true);
  assert.doesNotMatch(model.prompts.at(-1), /\boutcome\b/);
});

test('跨章遗留按结构传入开局裁判，取消继承时无额外上下文', async () => {
  const { director, model } = directorMock();
  const carryOver = {
    chapterTitle: '雾港来信', endingTitle: '点亮海灯', tone: 'bittersweet', toneLabel: '带憾收束',
    summary: '海灯重亮。', aftermath: '账本仍在走私船上。',
    unresolvedCosts: ['错过了撤离渡船。'], keyStates: ['得到铜钥匙。'],
  };
  await director.start({ carryOver });
  const prompt = model.prompts[0];
  assert.match(prompt, /【上一章结局与跨章遗留】/);
  assert.deepEqual(promptData(prompt, '跨章遗留：'), carryOver);
  assert.match(prompt, /premise.*anchors.*前段/);
  assert.match(prompt, /避免重演/);
  await director.start();
  assert.doesNotMatch(model.prompts.at(-1), /【上一章结局与跨章遗留】/);
});

test('开局推荐区分左卡正统延续与中右换轨，延续世界观并防剧透', async () => {
  const { director, model } = directorMock({ genre: 'growth' });
  const carryOver = { endingTitle: '北岸靠泊', aftermath: '旧船依然漏水。', unresolvedCosts: ['欠下修船费。'] };
  for (const baseGenre of ['growth', 'custom']) {
    const base = { genre: baseGenre, title: '  晨雾靠岸  ', summary: '  礁石上亮起一盏灯。 ' };
    const middle = { genre: 'thriller', title: '潮声忽止', summary: '船头听不见水声。' };
    const right = { genre: 'daily', title: '栈桥茶摊', summary: '摊主临时缺人招呼船客。' };
    const response = { reasoning: '模型附言', note: '备注', recommendations: [
      { ...base, genre: '  ' + baseGenre.toUpperCase() + '\t', comment: '左卡附言' },
      { ...middle, genre: ' THRILLER ' },
      { ...right, genre: '\nDaily ', bonus: '额外字段' },
    ] };
    model.answer = () => response;
    const options = baseGenre === 'growth' ? {} : { baseGenre, baseGenreRule: '只写港口生活。' };
    const result = await director.recommend({ ...options, carryOver, avoidTitles: ['  港边旧事  ', ' '] });
    assert.deepEqual(result, [
      { genre: baseGenre, title: '晨雾靠岸', summary: '礁石上亮起一盏灯。', continued: true },
      { ...middle, continued: false }, { ...right, continued: false },
    ]);
    assert.equal(response.recommendations[0].title, base.title);
    const prompt = model.prompts.at(-1);
    assert.match(prompt, /3 套整章副本主线企划.*短章可合并阶段.*严禁.*单回合即时反应/);
    assert.match(prompt, /第 1 项.*genre.*基准流派 id.*紧扣正在发生的事件、眼前矛盾、关键物件与人物处境.*顺势推进整章/);
    assert.match(prompt, /第 2、3 项.*候选流派.*互不相同.*严禁与第 1 项同题换皮/);
    assert.match(prompt, /贴合当前世界观与人物处境的自然逻辑契机.*主舞台、核心矛盾或目标/);
    assert.match(prompt, /拉开流派气质、节奏与体验维度.*核心事件与主舞台.*明显区隔/);
    assert.match(prompt, /summary.*1–2 句.*35–80 字.*整章.*看点与氛围.*第 2、3 项.*转折契机.*即时动作/);
    assert.match(prompt, /世界观、时代背景、力量体系与整体基调/);
    assert.match(prompt, /现实日常不能凭空加入魔法.*中世纪西幻不得强塞现代科技.*轻松治愈.*不强塞极端血腥死斗/);
    assert.match(prompt, /自然承接上一章的结局、余波与未解代价，避免重演已结束的情节/);
    assert.match(prompt, /避开这些已经推荐过的方向，构思新的切入点/);
    assert.match(prompt, /genre.*英文 id.*禁止填写中文流派名或图标/);
    assert.doesNotMatch(prompt, /actionPrompt|世界锚点数组|标记数组/);
    assert.match(prompt, /防剧透.*隐藏终点条件和最终成败/);
    assert.ok(prompt.includes('基准流派 id：' + baseGenre));
    assert.ok(prompt.includes(baseGenre === 'custom' ? '只写港口生活。' : getGenre('growth').rule));
    assert.ok(prompt.includes(JSON.stringify(carryOver)));
    assert.ok(prompt.includes(JSON.stringify(['港边旧事'])));
    const candidates = JSON.parse(prompt.split('\n').find(line => line.startsWith('候选流派：')).slice('候选流派：'.length));
    assert.equal(candidates.length, baseGenre === 'custom' ? 13 : 12);
    assert.ok(candidates.every(({ id, name, rule }) => id !== 'custom' && id !== baseGenre && name && rule));
  }
});

test('换批三项都可换流派，回传历次主线并拒绝旧标题、原样简介和非法流派', async () => {
  const { director, model } = directorMock({ genre: 'growth' });
  const previousDirections = [
    { genre: 'growth', title: '接过船舵', summary: '学徒第一次独自撑船。' },
    { genre: 'daily', title: '归港日', summary: '渔家筹办团圆宴。' },
  ];
  const options = { previousDirections, adultMode: 'off' };
  const items = [
    { genre: 'mystery', title: '无主的货单', summary: '追查一批消失的货物。' },
    { genre: 'growth', title: '港口译员', summary: '船员要在两种方言间化解误会。' },
    { genre: 'intrigue', title: '两岸税约', summary: '渡口的关税谈判陷入僵局。' },
  ];
  model.answer = () => ({ recommendations: items });
  assert.deepEqual(await director.recommend(options), items.map(item => ({ ...item, continued: false })));
  const prompt = model.prompts.at(-1);
  assert.deepEqual(promptData(prompt, '历次推荐：'), previousDirections);
  assert.match(prompt, /第 1 项无需延续原流派.*三个互不相同/);
  assert.match(prompt, /核心事件.*主舞台.*目标.*取舍.*禁止只换标题/);
  assert.doesNotMatch(prompt, /首项参考节奏|必须原样等于基准流派|第 1 项同题换皮/);
  assert.match(prompt, /严格防剧透/);
  for (const [change, error] of [
    [{ genre: 'growth' }, /候选流派/], [{ genre: 'secret' }, /候选流派/],
    [{ genre: '未知' }, /候选流派/], [{ title: ' 接过船舵 ' }, /标题重复/],
    [{ summary: ' 渔家筹办团圆宴。 ' }, /简介与之前重复/],
  ]) {
    model.answer = () => ({ recommendations: [{ ...items[0], ...change }, ...items.slice(1)] });
    await assert.rejects(director.recommend(options), error);
  }
});

test('推荐随本章档位过滤题材，关闭时上章的成人题材也不混入基准', async () => {
  const { director, model } = directorMock({ genre: 'secret', adultMode: 'natural' });
  const items = ids => ({ recommendations: ids.map(genre => ({genre, title: genre, summary: '沿岸灯光亮起'})) });
  model.answer = () => items(['secret', 'chemistry', 'daily']);
  await director.recommend();
  assert.match(model.prompts.at(-1), /成人向 · 自然发展/);
  model.answer = () => items(['romance', 'desire', 'daily']);
  await assert.rejects(director.recommend({ adultMode: 'off' }), /候选流派/);
  assert.doesNotMatch(model.prompts.at(-1), /成人向|秘密情缘|欲望交织|调教游戏|极乐剧场/);
  await assert.rejects(director.start({ genre: 'secret', adultMode: 'off' }), /请先开启/);
});

test('无大纲的旧版成人题材重绘续接原流派，面板与正文不会退回开篇', async () => {
  const {director, model} = directorMock();
  model.answer = redrawAnswer;
  for (const genre of ['chemistry','reverie']) {
    const original = {...fixture(), genre, adultMode:'focus'};
    const b = prepareBoard(original);
    const legacy = getGenre(b);
    const decision = await director.decide(b, '换条路线。');
    const next = transition(b, decision);
    const prompt = model.prompts.at(-1);
    assert.ok(prompt.includes(legacy.name));
    assert.doesNotMatch(prompt, /调教游戏|极乐剧场|NSFW/);
    assert.match(prompt, /戏剧节奏：发展与深化 → 高点与收束/);
    assert.equal(next.chapterPlan.acts.map(a => a.goal).join('，'), legacy.rhythm.slice(1).join('，'));
    const target = routes(next)[0].to;
    const exits = outgoing(next, target);
    const moved = transition(next, verdict('align', {
      target, recap:'启程',
      details:[target, ...new Set(exits.map(e => e.to))].map(detail),
      choices:exits.map(e => ({id:e.id,actionTitle:'沿河前进',actionPrompt:'我沿河前进。'})),
    }));
    assert.match(buildPrompt(moved), /本幕节奏：发展与深化/);
    const msg = {};
    append(msg, {kind:'start',id:'s',board:original});
    append(msg, {kind:'turn',id:'t',base:'s',decision});
    assert.deepEqual(replay([msg]).board.chapterPlan, next.chapterPlan);
    assert.equal(original.chapterPlan, undefined);
  }
});

test('成人向随棋盘回放并穿过重绘、结算与正文，旧档不读取新默认', async () => {
  const { director, model, settings } = directorMock();
  const msg = {};
  const board = await director.start({ genre: 'desire', adultMode: 'focus' });
  append(msg, { kind: 'start', id: 'chapter', board });
  const restored = afterOpening(replay([msg]).board);
  assert.equal(restored.adultMode, 'focus');
  model.answer = redrawAnswer;
  await director.decide(restored, '换条路线。');
  model.answer = () => ({ flags: [], recap: '一同启程。' });
  await director.settleReply(restored, '一同启程。');
  for (const p of [...model.prompts, buildPrompt(restored, settings)]) assert.match(p, /成人向 · 重点描写/);
  settings.adultMode = 'focus';
  assert.doesNotMatch(buildPrompt(prepareBoard(fixture()), settings), /成人向/);
});

test('开局推荐拒绝数量、流派、字段或内容不合法的模型输出', async () => {
  const { director, model } = directorMock({ genre: 'growth' });
  const item = genre => ({ genre, title: '晨雾靠岸' + genre, summary: '礁石上亮起一盏灯。' });
  const valid = [item('growth'), item('mystery'), item('daily')];
  for (const [items, error] of [
    [[valid[0], { ...valid[1], title: '  ' + valid[0].title }, valid[2]], /标题重复/],
    [valid.slice(0, 2), /3 条/],
    [[...valid, item('adventure')], /3 条/],
    [[item('survival'), ...valid.slice(1)], /延续基准/],
    [[item('🏆 成长试炼'), ...valid.slice(1)], /延续基准/],
    [[valid[0], item('悬疑推理'), valid[2]], /候选流派/],
    [[valid[0], item('custom'), valid[2]], /候选流派/],
    [[valid[0], valid[1], valid[1]], /候选流派/],
    [[valid[0], valid[1], valid[0]], /候选流派/],
    [[valid[0], valid[1], { genre: 'daily', title: '无简介' }], /summary/],
    [[valid[0], valid[1], { ...valid[2], summary: ' ' }], /有效标题或简介/],
  ]) {
    model.answer = () => ({ recommendations: items });
    await assert.rejects(director.recommend(), error);
  }
  model.answer = () => ({ recommendations: valid });
  await assert.rejects(director.recommend({ avoidTitles: ['  ' + valid[2].title + '  '] }), /标题重复/);
});

test('选择推荐方向时将标题和简介注入开局，手动主题继续生效', async () => {
  const { director, model } = directorMock();
  const direction = { title: '  晨雾靠岸  ', summary: ' 船刚靠岸，礁石上的灯就亮了。 ' };
  const board = await director.start({ genre: 'survival', direction, seed: 8 });
  assert.equal(board.genre, 'survival');
  assert.match(model.prompts[0], /【已选定剧情方向】[\s\S]*中远层迷雾.*同章各终点/);
  assert.match(model.prompts[0], /actionPrompt.*玩家可以直接发送/);
  assert.ok(model.prompts[0].includes(JSON.stringify({ title: direction.title.trim(), summary: direction.summary.trim() })));
  await director.start({ theme: '沿旧栈桥进城', seed: 8 });
  assert.match(model.prompts[1], /主题偏好：沿旧栈桥进城/);
  assert.doesNotMatch(model.prompts[1], /已选定剧情方向/);
});

// Reduced from the reported calibration hall → service corridor → bridge response.
function corridorCase() {
  const raw = fixture();
  const names = { dock:'n11_1', watch:'n12_0', gate:'n13_1' };
  for (const [key, id] of Object.entries(names)) {
    raw.nodes[id] = { ...raw.nodes[key], id };
    delete raw.nodes[key];
  }
  raw.currentNodeId = 'n11_1';
  for (const e of raw.edges) {
    e.from = names[e.from] ?? e.from;
    e.to = names[e.to] ?? e.to;
    e.id = e.from + '-' + e.to;
  }
  const board = prepareBoard(raw);
  const reply = verdict('align', {
    flags: [
      { id:'state_aux_corridor_entered', kind:'state', text:'三人一同踏入天枢辅脉暗廊。' },
      { id:'clue_tuning_prism_secured', kind:'clue', text:'芙伊丝收执暗银匣与秘银应急规程。' },
    ],
    details: [
      { ...detail('n11_1'), title:'皇室校准侧殿', recap:'报明铭牌，完成侧翼辅道坐标校准。' },
      { ...detail('n12_0'), title:'天枢辅脉暗廊的幽光脉动', entryModifier:'我叫上护卫队长，三人一同沿辅道探进。' },
      { ...detail('n13_1'), title:'断脉悬桥的弧光夹击' },
    ],
    choices:[{ id:'n12_0-n13_1', actionTitle:'前往悬桥', actionPrompt:'我前往悬桥。', opportunityCost:'错过另一条通路。' }],
  });
  return {board, reply};
}

for (const locked of [true,false]) {
  test('校准侧殿漏 target 且小结和入场词误放在 details · '+(locked?'锁定':'自由'),async()=>{
    const {director,model} = directorMock();
    const {board,reply} = corridorCase();
    const original = structuredClone(reply);
    model.answer = () => reply;
    const input = '我招呼队长一起出发。';
    const chosen = locked ? routes(board)[0] : null;
    const decision = await director.decide(board,input,chosen);
    assert.equal(model.prompts.length,1);
    assert.deepEqual(reply,original);
    assert.equal(decision.target,'n12_0');
    assert.equal(decision.recap,reply.details[0].recap);
    assert.equal(decision.entryModifier,locked ? input : reply.details[1].entryModifier);
    assert.deepEqual(decision.details.map(d=>d.id),['n12_0','n13_1']);
    assert.ok(decision.details.every(d=>!('entryModifier' in d || 'recap' in d)));
    const next = transition(board,decision);
    assert.equal(next.currentNodeId,'n12_0');
    assert.equal(next.nodes.n11_1.title,board.nodes.n11_1.title);
    assert.equal(next.nodes.n11_1.recap,decision.recap);
    assert.equal(next.nodes.n12_0.entryModifier,decision.entryModifier);
    assert.equal(next.nodes.n13_1.hydrated,true);
    assert.equal(routes(next)[0].actionPrompt,reply.choices[0].actionPrompt);
    assert.deepEqual(next.flags.map(f=>f.kind),['cost']);
    assert.deepEqual(settleBoard(next, {recap:'进入暗廊',flags:reply.flags}).flags.slice(1),reply.flags);
    const prompt = model.prompts[0];
    assert.match(prompt,/顶层.*target.*recap.*entryModifier.*禁止.*details/);
    const examples = prompt.split('\n').filter(line=>line.startsWith('{"route":')).map(line=>JSON.parse(line));
    assert.deepEqual(examples.map(e=>e.route),locked?['align']:['stay','align','wildcard','skip','replan']);
    const align = examples.find(e=>e.route==='align');
    assert.ok(align.recap && align.target && align.entryModifier);
    if (locked) {
      assert.equal(align.target,chosen.to);
      assert.deepEqual(align.details.map(d=>d.id),['n12_0','n13_1']);
      assert.equal(align.choices[0].id,'n12_0-n13_1');
    }
  });
}

test('顶层优先，锁定冲突、跨层杂项和多解目标均不得猜测',async()=>{
  const {director,model} = directorMock();
  const {board,reply} = corridorCase();
  const chosen = routes(board)[0];
  const decide = (patch,edge=null) => {
    model.answer = () => ({...reply,...patch});
    return director.decide(board,'进暗廊',edge);
  };
  const normal = await decide({target:'n12_0',recap:'顶层小结',entryModifier:'顶层入场'});
  assert.equal(normal.recap,'顶层小结');
  assert.equal(normal.entryModifier,'顶层入场');
  await assert.rejects(decide({target:'ferry'},chosen),/已锁定路线/);
  await assert.rejects(decide({edgeId:'wrong'},chosen),/已锁定路线/);
  await assert.rejects(decide({details:[...reply.details,detail('beacon')]},chosen),/超出视野/);
  await assert.rejects(decide({details:[reply.details[0],detail('n13_1')],choices:[]}),/target/);
  await assert.rejects(decide({details:reply.details.slice(1)}),/缺少本格小结/);
  await assert.rejects(decide({details:[...reply.details,reply.details[0]]}),/重复/);
  await assert.rejects(decide({choices:[],details:[],recap:'离开侧殿'}),/target/);
  assert.throws(()=>transition(board,reply),/缺少本格小结/);
});
