import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULTS, GENRES, TYPES, FLAVORS, getGenre, getNodeMeta, getFlavorMeta,
  getDefaultTemplate, resolveTemplate, genreGuidance, LAYER_OPTIONS, normalizeLayers,
} from '../src/types.js';
import { append, foldBoardState } from '../src/state.js';
import { fixture, advance } from './fixture.js';

const presets = {
  adventure: ['💬剧情格 ⚔️危机格 🔍探索格 🎁奇遇格 ⛺休整格', '强攻 潜行 稳妥 剧情 隐藏'],
  romance: ['💞升温格 💔摩擦格 💌试探格 ✨心动格 ☕甜蜜格', '直球 婉转 温柔 顺势 隐藏'],
  mystery: ['💬进展格 ⚠️险情格 🔍勘查格 🗂️突破格 🕯️复盘格', '质询 暗查 慎行 顺势 隐藏'],
  daily: ['💬互动格 🌀乌龙格 🔎闲逛格 🎁小确幸格 ☕惬意格', '热络 机灵 佛系 顺势 隐藏'],
  intrigue: ['💬交锋格 ⚖️博弈格 🕵️打探格 🤝结盟格 🍵筹谋格', '施压 暗度 观望 顺势 隐藏'],
  custom: ['💬剧情格 ⚠️冲突格 🔍探索格 🎁契机格 ☕休整格', '主动 迂回 稳妥 顺势 隐藏'],
};
test('六种题材的八类格子和五种路线映射准确，三种路标及颜色保持一致', () => {
  assert.deepEqual(Object.keys(GENRES).sort(), Object.keys(presets).sort());
  for (const [genre, [nodes, flavors]] of Object.entries(presets)) {
    assert.deepEqual(Object.keys(TYPES).map(type => getNodeMeta(type, genre).slice(0, 2).join('')),
      [...nodes.split(' '), '❓未知格', '⚡奇招格', '👑终点格']);
    assert.deepEqual(Object.keys(FLAVORS).map(flavor => getFlavorMeta(flavor, genre)), flavors.split(' '));
    for (const type of Object.keys(TYPES)) {
      assert.equal(getNodeMeta(type, genre)[2], TYPES[type][2]);
      assert.ok(getDefaultTemplate(type, genre).trim());
    }
    assert.match(getDefaultTemplate('ending', genre), /当前章节.*阶段收束.*后续新章节/);
  }
  assert.match(getDefaultTemplate('ending', 'romance'), /玩家未主动.*告白、定终生/);
});
test('旧设置只为冒险提供覆盖，新设置按题材优先，自定义留空采用角色世界观', () => {
  const old = { templates: { crisis: '旧词' } };
  assert.equal(resolveTemplate(old, 'crisis'), '旧词');
  assert.equal(resolveTemplate(old, 'crisis', 'romance'), getDefaultTemplate('crisis', 'romance'));
  const s = { ...old, genreTemplates: { adventure: { crisis: '新冒险词' }, romance: { crisis: '摩擦词' } } };
  assert.equal(resolveTemplate(s, 'crisis', 'adventure'), '新冒险词');
  assert.equal(resolveTemplate(s, 'crisis', 'romance'), '摩擦词');
  assert.equal(getGenre('toString').id, 'adventure');
  assert.match(genreGuidance('custom', '   '), /角色卡与世界观/);
  assert.doesNotMatch(genreGuidance('daily', '旧自定义规则'), /旧自定义规则/);
});
test('模板去除首尾空白，空白覆盖继续查找本题材的有效导演词', () => {
  const s = { genreTemplates: { adventure: { story: ' \t ' }, romance: { story: '  ' } },
    templates: { story: '  旧导演词  ' } };
  assert.equal(resolveTemplate(s, 'story', 'adventure'), '旧导演词');
  assert.equal(resolveTemplate(s, 'story', 'romance'), getDefaultTemplate('story', 'romance'));
  s.templates.story = '\n';
  assert.equal(resolveTemplate(s, 'story', 'adventure'), getDefaultTemplate('story', 'adventure'));
  s.genreTemplates.romance.story = '  描写相处细节。  ';
  assert.equal(resolveTemplate(s, 'story', 'romance'), '描写相处细节。');
});
test('旧自动层数映射到中篇，原有精确层数和扩展至 20 层的选择均可用', () => {
  assert.equal(DEFAULTS.layers, 'medium');
  assert.equal(DEFAULTS.maxPerLayer, 3);
  for (const value of [0, '0', undefined]) assert.equal(normalizeLayers(value), 'medium');
  for (const preset of ['short', 'medium', 'long']) {
    assert.equal(normalizeLayers(preset), preset);
    assert.ok(LAYER_OPTIONS[preset]);
  }
  for (let count = 4; count <= 20; count++) {
    assert.equal(normalizeLayers(String(count)), count);
    assert.ok(LAYER_OPTIONS[count]);
  }
});
test('切换 Swipe 按所选分支重放题材和宽度，旧分支保持冒险语义', () => {
  const root = { swipe_id: 0, swipe_info: [{}, {}] };
  append(root, { kind: 'start', id: 'old', board: fixture() });
  root.swipe_id = 1;
  append(root, { kind: 'start', id: 'new', board: {
    ...fixture(), genre: 'custom', genreRule: '围绕烘焙，不写魔法。', maxPerLayer: 4,
  } });
  const turn = {};
  append(turn, { kind: 'turn', id: 'move', base: 'new', decision: advance() });
  const chat = [root, turn];
  const before = foldBoardState(chat);
  assert.equal(before.currentNodeId, 'watch');
  assert.equal(before.genreRule, '围绕烘焙，不写魔法。');
  assert.equal(before.maxPerLayer, 4);
  root.swipe_id = 0;
  const old = foldBoardState(chat);
  assert.equal(getGenre(old.genre).id, 'adventure');
  assert.equal(old.currentNodeId, 'dock');
  root.swipe_id = 1;
  assert.deepEqual(foldBoardState(chat), before);
});
