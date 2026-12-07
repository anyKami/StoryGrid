import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, routes, outgoing, hasEdgeCrossing, validateBoardGraph } from '../src/board.js';
import { createDirector } from '../src/director.js';
import { buildPrompt } from '../src/prompt.js';
import { append, replay } from '../src/state.js';
import { transition } from '../src/transitions.js';
import { DEFAULTS, genreGuidance, getFlavorMeta, getGenre, getNodeMeta } from '../src/types.js';
import { detail, edge, fixture, node, verdict, wild } from './fixture.js';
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
    const restored = replay([msg]).board;
    model.answer = redrawAnswer;
    await director.decide(restored, '我改变了局势。');
    model.answer = () => ({ flags: [], recap: '人物留在原地交谈。' });
    await director.settleReply(restored, '两个人聊了一会儿。');
    for (const prompt of model.prompts) {
      assert.ok(prompt.includes(genreGuidance(genre, customRule)));
      assert.ok(prompt.includes('crisis=' + getNodeMeta('crisis', genre)[1]));
      assert.ok(prompt.includes('aggressive=' + getFlavorMeta('aggressive', genre)));
      assert.ok(prompt.includes(getGenre(genre).ending));
      assert.doesNotMatch(prompt, /别局写法|另一局的规则/);
    }
    assert.ok(buildPrompt(board, settings).includes('本局专用写法'));
  }
  const { director } = directorMock({ genre: 'custom', customGenreRule: '聚焦家庭园艺。' });
  assert.equal((await director.start()).genreRule, '聚焦家庭园艺。');
});

test('开局只需填写近景、出发行动与终点，5–7 列均保留完整远层骨架及题材迷雾', async () => {
  const { director, model } = directorMock({ genre: 'romance' });
  for (const maxPerLayer of [5, 6, 7]) {
    for (const endings of [2, 3]) {
      const b = await director.start({ maxPerLayer, endings, layers: 20, seed: 49 });
      const map = promptSkeleton(model.prompts.at(-1));
      assert.deepEqual(b.endingNodeIds, map.endingNodeIds);
      assert.equal(b.endingNodeIds.length, endings);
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
  for (const endings of [1, 4]) await assert.rejects(director.start({ endings }), /终点数量/);
});

test('开局拒绝遗漏近景、隐藏提示、行动正文和模型擅改拓扑', async () => {
  for (const corrupt of [
    (w, m) => { delete w.nodes[m.currentNodeId]; },
    (w) => { Object.values(w.choices)[0].actionPrompt = '   '; },
    (w, m) => { delete w.nodes[m.nodes.find(n => n.hiddenEnding).id].unlockHint; },
    (w, m) => { w.nodes[m.currentNodeId].col = 4; },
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
    const end = map.nodes.find(n => n.type === 'ending' && !n.hiddenEnding);
    Object.assign(writing.nodes[end.id], { unlockHint: null, entryModifier: '  ', recap: '' });
    const [first, second] = Object.values(writing.choices);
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
  const opened = await director.start({ genre: 'daily', endings: 2 });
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
    for (const e of outgoing(board).slice(0, 2)) assert.ok(!Object.hasOwn(e, 'opportunityCost'));
    for (const id of board.endingNodeIds) assert.ok(!Object.hasOwn(board.nodes[id], 'unlockHint'));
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
  const b = await director.start({ seed: 81, layers: 9 });
  const chosen = routes(b)[0], kids = outgoing(b, chosen.to);
  const options = kids.map(({ id }) => ({ id, actionTitle: '跟踪来客', actionPrompt: '我跟上来客。' }));
  const result = verdict('align', { target: chosen.to, recap: '玩家进入港区。',
    details: [...new Set([chosen.to, ...kids.map(e => e.to)])].map(detail), choices: options });
  model.answer = () => structuredClone(result);
  const stored = await director.decide(b, '跟进', chosen);
  const compact = JSON.parse(model.prompts.at(-1).split('\n').find(s => s.startsWith('棋盘：')).slice(3));
  assert.equal(Object.keys(compact.nodes).length, Object.keys(b.nodes).length);
  assert.equal(compact.edges.length, b.edges.length);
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
  const before = await director.start({ maxPerLayer: 7, layers: 8, endings: 3 });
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
    assert.equal(routes(after).length, 3);
    assert.ok(routes(after).every(e => e.opportunityCost && after.nodes[e.to].hydrated));
    assert.equal(after.endingNodeIds.length, 3);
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
