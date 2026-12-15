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
  angst: ['💔摊牌格 🌧️撕扯格 🗝️溯源格 🌙破冰格 🍷独处格', '逼问 试探 克制 顺势 隐藏'],
  thriller: ['👁️异象格 🩸逼近格 🔦探秘格 🧿护身格 🕯️喘息格', '直面 隐匿 谨慎 顺势 隐藏'],
  survival: ['🧭遭遇格 🔥绝境格 🎒搜寻格 🛡️补给格 🏕️扎营格', '强突 避险 固守 顺势 隐藏'],
  growth: ['📣实践格 ⚡瓶颈格 📖研习格 🌟顿悟格 🍵沉淀格', '迎难 巧试 稳扎 顺势 隐藏'],
  desire: ['💋牵动格 🔥取舍格 🪞试探格 🫦契合格 🌙余韵格', '直言 暗示 留白 顺势 隐藏'],
  secret: ['🍷默契格 👁️两难格 🗝️窥秘格 🕯️会心格 ⛺缓息格', '挑明 掩护 静观 默契 隐藏'],
  chemistry: ['♟️主导格 ⚖️张力格 🃏探意格 🔄共鸣格 🍵调息格', '主导 试探 放缓 回应 隐藏'],
  reverie: ['💫欲念格 🔥激荡格 🪞探趣格 ✨惊艳格 🛋️回味格', '放纵 挑逗 慢享 随兴 隐藏'],
  custom: ['💬剧情格 ⚠️冲突格 🔍探索格 🎁契机格 ☕休整格', '主动 迂回 稳妥 顺势 隐藏'],
};
test('十三种内置流派与自定义题材的九类格子和五种路线映射准确，三种路标及颜色保持一致', () => {
  assert.deepEqual(Object.keys(GENRES), Object.keys(presets));
  assert.deepEqual(Object.values(GENRES).map(g => g.name), [
    '🗡️ 冒险探索', '💕 情感恋爱', '🔎 悬疑推理', '🌿 轻松日常', '🏛️ 权谋博弈',
    '🥀 虐恋纠葛', '🕯️ 惊悚诡谲', '🔥 绝境求生', '🏆 成长试炼',
    '💋 欲望交织', '🍷 秘密情缘', '👑 调教游戏', '🔞 极乐剧场', '✍️ 自定义题材',
  ]);
  for (const [id, genre] of Object.entries(GENRES)) {
    assert.equal(genre.id, id);
    assert.ok(genre.rule.trim() && genre.ending.trim());
  }
  for (const [genre, [nodes, flavors]] of Object.entries(presets)) {
    assert.deepEqual(Object.keys(TYPES).map(type => getNodeMeta(type, genre).slice(0, 2).join('')),
      [...nodes.split(' '), '❓未知格', '⚡奇招格', '💎羁绊格', '👑终点格']);
    assert.deepEqual(Object.keys(FLAVORS).map(flavor => getFlavorMeta(flavor, genre)), flavors.split(' '));
    for (const type of Object.keys(TYPES)) {
      assert.equal(getNodeMeta(type, genre)[2], TYPES[type][2]);
      assert.ok(getDefaultTemplate(type, genre).trim());
    }
    assert.match(getDefaultTemplate('ending', genre), /当前章节.*阶段收束.*后续新章节/);
  }
  assert.match(getDefaultTemplate('ending', 'romance'), /玩家未主动.*告白、定终生/);
});
test('十四种创作方向各有五步，题材名称不强制活动，隐藏路线不保证成功', () => {
  const highPoints = {
    adventure:'突破', romance:'情感选择', mystery:'验证', daily:'片刻', intrigue:'交锋',
    angst:'爆发', thriller:'恐惧', survival:'生存抉择', growth:'验证新的做法',
    desire:'多方欲望', secret:'秘密', chemistry:'主导关系', reverie:'体验高点', custom:'核心事件',
  };
  for (const [id, g] of Object.entries(GENRES)) {
    assert.equal(g.rhythm.length, 5);
    assert.ok(g.rhythm.every(step => step.trim()));
    assert.ok(g.rhythm[3].includes(highPoints[id]), id);
    assert.match(genreGuidance(id), /题材名.*人物动机.*剧情铺垫或玩家指定/);
    assert.match(getDefaultTemplate('ending', id), /高点.*成败无关.*隐藏终点也可能失败/);
  }
  assert.equal(new Set(Object.values(GENRES).map(g => g.rhythm.join())).size, 14);
  assert.doesNotMatch(JSON.stringify(GENRES), /约会撞期|意外来客|暴露危机|试演|最终挑战|主题派对|假面舞会|压轴|谢幕/);
  assert.match(GENRES.reverie.rule, /NSFW.*剧场.*比喻.*特殊偏好.*多人互动.*OOC/);
  assert.match(getGenre({genre:'reverie'}).name, /沉溺之夜/);
  assert.equal(getGenre({genre:'reverie', sideStory:false}), GENRES.reverie);
});

test('导演词按题材隔离，自定义说明留空时采用角色世界观', () => {
  const s = { genreTemplates: { adventure: { crisis: '新冒险词' }, romance: { crisis: '摩擦词' } } };
  assert.equal(resolveTemplate(s, 'crisis', 'adventure'), '新冒险词');
  assert.equal(resolveTemplate(s, 'crisis', 'romance'), '摩擦词');
  assert.throws(() => getGenre('toString'), /故事类型/);
  assert.match(genreGuidance('custom', '   '), /角色卡与世界观/);
  assert.doesNotMatch(genreGuidance('daily', '旧自定义规则'), /旧自定义规则/);
});
test('模板去除首尾空白，空白覆盖继续查找本题材的有效导演词', () => {
  const s = { genreTemplates: { adventure: { story: ' \t ' }, romance: { story: '  ' } } };
  assert.equal(resolveTemplate(s, 'story', 'adventure'), getDefaultTemplate('story', 'adventure'));
  s.genreTemplates.romance.story = '  描写相处细节。  ';
  assert.equal(resolveTemplate(s, 'story', 'romance'), '描写相处细节。');
});
test('默认中篇和 4–20 层选择均可用', () => {
  assert.equal(DEFAULTS.layers, 'medium');
  assert.equal(DEFAULTS.maxPerLayer, 5);
  for (const preset of ['short', 'medium', 'long']) {
    assert.equal(normalizeLayers(preset), preset);
    assert.ok(LAYER_OPTIONS[preset]);
  }
  for (let count = 4; count <= 20; count++) {
    assert.equal(normalizeLayers(String(count)), count);
    assert.ok(LAYER_OPTIONS[count]);
  }
});
test('切换 Swipe 按所选分支重放题材和宽度，冒险分支保持自己的设置', () => {
  const root = { swipe_id: 0, swipe_info: [{}, {}] };
  append(root, { kind: 'start', id: 'old', board: fixture() });
  root.swipe_id = 1;
  append(root, { kind: 'start', id: 'new', board: {
    ...fixture(), genre: 'custom', genreRule: '围绕烘焙，不写魔法。', maxPerLayer: 6,
  } });
  const turn = {};
  append(turn, { kind: 'turn', id: 'move', base: 'new', decision: advance() });
  const chat = [root, turn];
  const before = foldBoardState(chat);
  assert.equal(before.currentNodeId, 'watch');
  assert.equal(before.genreRule, '围绕烘焙，不写魔法。');
  assert.equal(before.maxPerLayer, 6);
  root.swipe_id = 0;
  const old = foldBoardState(chat);
  assert.equal(getGenre(old.genre).id, 'adventure');
  assert.equal(old.currentNodeId, 'dock');
  root.swipe_id = 1;
  assert.deepEqual(foldBoardState(chat), before);
});
