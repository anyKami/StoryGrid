import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBoard, routes } from '../src/board.js';
import { createDirector } from '../src/director.js';
import { buildPrompt, readPromptSnapshot } from '../src/prompt.js';
import { DEFAULTS, NARRATIVE_MODES } from '../src/types.js';
import { renderSettings } from '../src/ui-settings.js';
import { installDOM } from './dom-fixture.js';
import { fixture, detail, verdict, endingOutcome } from './fixture.js';
import { chapterAnswer, promptSkeleton, writeSkeleton } from './writing-fixture.js';

const input = '和芙伊丝说自己感觉快到了控制中枢了。和芙伊丝一起研究开门方法';
function scene() {
  const b = prepareBoard(fixture());
  Object.assign(b.nodes.dock, {
    title: '中枢前的门', situation: '队长在门外警戒。', goal: '和芙伊丝打开通往控制中枢的门。',
    script: '芙伊丝拿出棱镜，等玩家决定是否先松开阀门。', recap: '一路同行，已经接近控制中枢。',
  });
  return b;
}

test('第 52 楼同场景留格，内置可读性规则不依赖世界书、备注或降低字数', async () => {
  const b = scene();
  const text = buildPrompt(b);
  assert.equal(DEFAULTS.narrativeMode, 'interactive');
  for (const keyword of ['互动小说可读性与叙事重心', '1500 字左右 · 完整场景', '0–2', '玩家明确要求深入分析',
    '同一信息只完整传达一次', '略过这一段，玩家会错过什么', '角色智力', '玩家决定权', '原有标签、变量', '芙伊丝拿出棱镜', '已经接近控制中枢'])
    assert.ok(text.includes(keyword), keyword);
  assert.equal(buildPrompt(b, { narrativeMode: '旧配置' }), text);
  assert.equal(readPromptSnapshot({ prompt: '旧版剧本单', promptFieldsClean: true }), '旧版剧本单');
  const calls = [];
  const director = createDirector(() => ({ chat: [] }), () => DEFAULTS, async (_, __, prompt) => {
    calls.push(prompt);
    return verdict('stay');
  });
  assert.equal((await director.decide(b, input)).route, 'stay');
  assert.ok(calls[0].includes(input));
  assert.match(calls[0], /每格突出一个主要事件.*避免连续多格/);
  assert.match(calls[0], /actionPrompt.*第一人称口语.*30–70.*复杂行动.*opportunityCost/);
  assert.match(calls[0], /flags 每项只记一项新事实/);
  assert.match(calls[0], /只返回单个 JSON 对象/);
  assert.equal(calls.length, 1);
});

test('三个偏好同步影响正文、开局、重推、楼后改写，保留自定义写法及超长行动', async () => {
  for (const [mode, label] of Object.entries(NARRATIVE_MODES)) {
    const prefs = { ...DEFAULTS, narrativeMode: mode, length: 'epic', notes: '用有限视角',
      genreTemplates: { adventure: { story: '我自己的导演词' } } };
    const b = scene(), calls = [];
    const text = buildPrompt(b, prefs);
    assert.ok(text.includes('【' + label + '可读性与叙事重心】'));
    assert.match(text, /2500 字左右 · 完整事件。.*用有限视角/);
    assert.match(text, /我自己的导演词/);
    assert.doesNotMatch(text, /10%|合作写信任与配合/);
    assert.equal(text.split('略过这一段，玩家会错过什么').length, 2);
    if (mode === 'detailed') assert.match(text, /允许深入呈现世界设定/);
    const actionPrompt = '我请芙伊丝确认同伴已经到齐，再和队长商量是否继续。'.repeat(5);
    const choices = routes(b).map(e => ({ id: e.id, actionPrompt, actionTitle: '商量去路' }));
    const director = createDirector(() => ({ chat: [] }), () => prefs, async (_, __, prompt) => {
      calls.push(prompt);
      if (calls.length === 1) return chapterAnswer(prompt);
      if (calls.length === 2) return verdict('refresh', { details: routes(b).map(e => detail(e.to)), choices });
      return { flags: [], recap: '赶到门前', choices };
    });
    await director.start({ layers: 5, endings: 3, seed: 9 });
    await director.decide(b, '重推', null, true);
    const settlement = await director.settleReply(b, '赶到门前');
    assert.equal(settlement.choices[0].actionPrompt, actionPrompt);
    assert.equal(calls.length, 3);
    for (const prompt of calls) {
      assert.ok(prompt.includes('叙事偏好（' + label));
      assert.doesNotMatch(prompt, /略过这一段，玩家会错过什么/);
      assert.match(prompt, /30–70 个汉字/);
      assert.match(prompt, /只返回单个 JSON 对象/);
    }
  }
});

test('长章状态和代价仅摘录相关事实，不改原记录、隐藏解锁、终局兑现和回放结果', t => {
  const b = scene();
  const add = (id, kind, text) => b.flags.push({ id, kind, text });
  add('key', 'hidden_key', '旧钥匙仍能开启暗门。');
  add('coop_boon_1_1', 'state', '芙伊丝答应共担风险。');
  add('prism', 'clue', '棱镜能开启控制中枢。');
  add('debt', 'cost', '使用棱镜会耗尽芙伊丝的力量。');
  for (let i = 0; i < 35; i++) {
    add('history_' + i, 'state', '第' + i + '次经过外城，沿途的商铺早已关门，运粮车停在仓库旁。'.repeat(2));
    if (i % 2 === 0) add('loss_' + i, 'cost', '第' + i + '次绕路耽搁了时间，城东小店的货物可能已经售罄。'.repeat(2));
  }
  add('repeat', 'state', '芙伊丝答应共担风险。');
  add('last', 'state', '队长发来约定的手势。');
  add('lost', 'cost', '最后一盏灯已经熄灭。');
  const original = structuredClone(b);
  const prompt = buildPrompt(b);
  const history = prompt.split('\n').filter(line => /^已获得|^已背负/.test(line));
  const lengths = history.map(line => line.split('：').slice(1).join('：').length);
  assert.ok(lengths[0] <= 520 && lengths[1] <= 270);
  t.diagnostic('模拟历史标记原文 ' + b.flags.reduce((n, f) => n + f.text.length, 0) + ' 字符，正文摘录 ' + lengths.join(' + '));
  for (const id of ['key', 'prism', 'debt', 'last', 'lost']) assert.ok(prompt.includes(b.flags.find(f => f.id === id).text), id);
  assert.equal(prompt.split('芙伊丝答应共担风险。').length, 2);
  assert.doesNotMatch(prompt, /第0次经过外城/);
  assert.ok(prompt.includes('沉船密约'));
  assert.equal(buildPrompt(b), prompt);
  assert.deepEqual(b, original);
  const ending = { ...b, status: 'completed', currentNodeId: 'beacon', outcome: endingOutcome() };
  const final = buildPrompt(ending);
  for (const payoff of ending.outcome.payoffs) assert.ok(final.includes(payoff));
  assert.ok(final.includes(ending.outcome.aftermath));
});

test('历史只选完整句，旧的关键线索保留且宏不会执行', () => {
  const b = scene();
  b.flags = [{ id: 'important', kind: 'clue', text: '街上铺着石砖。'.repeat(100) + '控制中枢的棱镜已经交给芙伊丝。' },
    { id: 'macro', kind: 'state', text: '{{setvar::x::1}}' }];
  const text = buildPrompt(b);
  assert.match(text, /控制中枢的棱镜已经交给芙伊丝。/);
  assert.doesNotMatch(text, /街上铺着石砖|\{\{setvar/);
  assert.match(text, /｛｛setvar/);
});

test('叙事偏好可保存，切换不覆盖篇幅、题材和玩家备注', t => {
  const { body, find } = installDOM(t);
  const s = { ...DEFAULTS, notes: '保留我的设定' };
  let saved;
  renderSettings(body, s, { save: () => { saved = s.narrativeMode; }, profiles: () => [] });
  const pick = find(e => e.textContent === '叙事偏好').parentNode.children[1];
  assert.equal(pick.value, 'interactive');
  assert.deepEqual(pick.children.map(o => o.textContent), ['互动小说', '均衡', '深度设定']);
  pick.value = 'detailed';
  pick.dispatchEvent(new Event('change'));
  assert.equal(saved, 'detailed');
  assert.deepEqual([s.length, s.genre, s.notes], ['full', 'adventure', '保留我的设定']);
});

test('自定义世界书与内置规则共存，推荐和重绘按偏好生成，纯好感请求不混入行动协议', async () => {
  const calls = [];
  const ctx = { chat: [], loadWorldInfo: async () => ({ entries: [
    { comment: '[sg_field_node_script]', disable: false, content: '玩家自定义风格' },
    { comment: '[sg_field_recommend]', disable: false, content: '留一处意外' },
    { comment: '[sg_field_node_actions]', disable: true, content: '关闭的要求' },
  ] }) };
  const director = createDirector(() => ctx, () => ({ ...DEFAULTS, narrativeMode: 'balanced' }),
    async (_, __, prompt) => {
      calls.push(prompt);
      if (calls.length === 1) return {
        recommendations: ['adventure', 'mystery', 'daily'].map((genre, i) => ({ genre, title: '企划' + i, summary: '探访旧友。' })),
      };
      if (calls.length === 2) return verdict('replan', { recap: '舞台改变', audit: { stage: false, goal: true, bottleneck: true },
        replacement: writeSkeleton(promptSkeleton(prompt, '重绘候选：'), false) });
      return { coopAffinity: [] };
    });
  await director.recommend({ baseGenre: 'adventure' });
  await director.decide(scene(), '离开这里');
  await director.settleIdle({ characters: { f: { id: 'f', name: '芙伊丝', rankPlan: 4 } } }, '闲聊');
  assert.match(calls[0], /叙事偏好（均衡/);
  assert.match(calls[0], /留一处意外/);
  assert.doesNotMatch(calls[0], /actionPrompt|35–80 字/);
  assert.doesNotMatch(calls[1], /留一处意外/);
  for (const rule of ['玩家自定义风格', '叙事偏好（均衡', '每格突出一个主要事件', '30–70 个汉字'])
    assert.ok(calls[1].includes(rule), rule);
  assert.doesNotMatch(calls[1], /关闭的要求/);
  assert.doesNotMatch(calls[2], /叙事偏好|actionPrompt/);
  assert.equal(calls.length, 3);
});

test('详略偏好与题材、连续叙事和亲密场景各自生效，关闭或留空回退默认', async () => {
  const { promptText, readProsePreferences } = await import('../src/prompt-worldbook.js');
  const b = scene();
  Object.assign(b, { genre: 'secret', adultMode: 'natural' });
  const focus = { comment: '[sg_prose_focus]', disable: false, content: '{{user}}留意{{char}}改口的瞬间{{run}}' };
  const ctx = { loadWorldInfo: async () => ({ entries: [focus] }) };
  const builtin = promptText([], 'sg_prose_focus');
  const prose = async () => buildPrompt(b, DEFAULTS, await readProsePreferences(ctx, DEFAULTS));
  const text = await prose();
  assert.ok(text.includes('{{user}}留意{{char}}改口的瞬间｛｛run｝｝'));
  assert.ok(!text.includes(builtin));
  assert.match(text, /秘密情缘/);
  assert.match(text, /成人向 · 自然发展/);
  assert.ok(text.includes(promptText([], 'sg_prose_continuity')));
  focus.disable = true;
  assert.ok((await prose()).includes(builtin));
  Object.assign(focus, { disable: false, content: '  ' });
  assert.ok((await prose()).includes(builtin));
});

test('普通格按自定义节奏跨楼展开，保留分岔和玩家篇幅，正文不执行世界书宏', () => {
  const prompt = buildPrompt(scene(), DEFAULTS, { continuity:'半句留白{{run}}', pacing:'仅限羁绊' });
  assert.match(prompt, /半句留白｛｛run｝｝/);
  assert.match(prompt, /1500 字左右/);
  assert.match(prompt, /分岔/);
  assert.doesNotMatch(prompt, /完整单元剧|仅限羁绊/);
});
