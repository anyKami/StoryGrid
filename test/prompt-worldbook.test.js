import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { storyContext } from '../src/director.js';
import { DEFAULTS } from '../src/types.js';
import { PROMPT_BOOK, promptHash, promptText, rankBlueprint, readPromptEntries, syncPromptWorldbook } from '../src/prompt-worldbook.js';

const row = (key, content) => ({ comment: '自定义 [' + key + ']', content, disable: false });

test('专属书安装 13 条独立规则，默认关闭且不可触发；再次同步无写入', async () => {
  let book, writes = 0;
  const ctx = {
    loadWorldInfo: async name => { assert.equal(name, PROMPT_BOOK); return book; },
    saveWorldInfo: async (name, data, now) => { assert.equal(name, PROMPT_BOOK); assert.equal(now, true); book = data; writes++; },
  };
  assert.equal((await syncPromptWorldbook(ctx)).synced, true);
  const entries = Object.values(book.entries);
  assert.equal(entries.length, 13);
  for (const e of entries) {
    assert.equal(e.disable, true);
    assert.equal(e.constant, false);
    assert.deepEqual([e.key, e.keysecondary], [[], []]);
    assert.equal(e.sgPromptDefaultHash, promptHash(e.content));
  }
  assert.ok(entries.every(e => !e.content.includes('[mvu_update]')));
  assert.equal(entries.filter(e => !e.content).length, 4);
  const forms = promptText(entries, 'sg_coop_forms').split('\n');
  assert.equal(forms.length, 6);
  for (const line of forms) assert.equal(line.split('：')[1].split('、').length, 6);
  await syncPromptWorldbook(ctx);
  assert.equal(writes, 1);
});

test('升级仅覆盖仍匹配出厂哈希的正文，保留已编辑正文、启用开关和其他条目', async () => {
  const a = { uid: 2, ...row('sg_field_start_premise', '旧出厂文本'), sgPromptDefaultHash: promptHash('旧出厂文本') };
  const b = { uid: 5, ...row('sg_field_node_actions', '玩家的行动写法\n'), sgPromptDefaultHash: promptHash('旧行动文本') };
  const custom = { uid: 0, comment: '自己的条目', content: '额外规则' };
  let book = { title: '保留元数据', entries: { 0: custom, 2: a, 5: b } };
  const ctx = { loadWorldInfo: async () => book, saveWorldInfo: async (_name, copy) => { book = copy; } };
  await syncPromptWorldbook(ctx);
  assert.equal(book.title, '保留元数据');
  assert.deepEqual(book.entries[0], custom);
  assert.equal(Object.values(book.entries).length, 14);
  assert.equal(book.entries[2].content, promptText([], 'sg_field_start_premise'));
  assert.equal(book.entries[2].sgPromptDefaultHash, promptHash(book.entries[2].content));
  assert.equal(book.entries[2].disable, false);
  assert.equal(book.entries[5].content, b.content);
  assert.equal(book.entries[5].disable, false);
  assert.equal(promptText(await readPromptEntries(ctx), 'sg_field_node_actions'), '玩家的行动写法');
  book.entries[5].disable = true;
  assert.equal(promptText(await readPromptEntries(ctx), 'sg_field_node_actions'), promptText([], 'sg_field_node_actions'));
});

test('4/7/10 阶只取目标小节，安全替换五种宏；缺失、空白及重复回退', () => {
  for (const [plan, thresholds] of [[4,'30 / 60 / 90 / 100'], [7,'15 / 30 / 45 / 60 / 75 / 90 / 100'], [10,'10 / 20 / 30 / 40 / 50 / 60 / 70 / 80 / 90 / 100']]) {
    const target = plan - 1, key = 'sg_coop_rank_' + plan;
    const heading = '## Rank ' + target, other = '\n## Rank ' + plan + '\n别阶秘密';
    const text = '{{user}} {{coop.rankCount}} {{coop.relationshipRank}} {{coop.thresholds}} {{coop.targetRank}}';
    const blueprint = [row(key, '前言\n' + heading + '\r\n' + text + other)];
    assert.equal(rankBlueprint(blueprint, plan, target, '$&'), ['$&', plan, target, thresholds, target].join(' '));
    for (const bad of [other, heading + '\n \n' + other, heading + '\n一\n' + heading + '\n二']) {
      assert.equal(rankBlueprint([row(key, bad)], plan, target), rankBlueprint([], plan, target));
    }
  }
});

test('无 API 安全回退；读取异常不覆盖已有书', async () => {
  assert.equal((await syncPromptWorldbook({})).available, false);
  assert.deepEqual(await readPromptEntries({}), []);
  let wrote = false;
  const broken = { loadWorldInfo: async () => null, getWorldInfoNames: () => [PROMPT_BOOK], saveWorldInfo: async () => { wrote = true; } };
  assert.equal((await syncPromptWorldbook(broken)).synced, false);
  assert.equal(wrote, false);
});

test('原生扫描按来源排除专属世界书，其他书同名条目与已挂载设置保持原样', async () => {
  const bus = new EventEmitter(), event = 'worldinfo_entries_loaded';
  const config = { world: PROMPT_BOOK, content: '导演规则' }, lore = { world: '港口', content: '钟楼上有守卫' };
  const source = [config, lore];
  const ctx = {
    chat: [], eventSource: bus, eventTypes: { WORLDINFO_ENTRIES_LOADED: event },
    getWorldInfoPrompt: async () => {
      const lists = { characterLore: source.slice(), chatLore: [config], globalLore: [config], personaLore: [config] };
      bus.emit(event, lists);
      return { worldInfoString: Object.values(lists).flat().map(row => row.content).join('\n') };
    },
  };
  assert.equal((await storyContext(ctx, DEFAULTS)).lore, lore.content);
  assert.deepEqual(source, [config, lore]);
  assert.equal(bus.listenerCount(event), 0);
  ctx.getWorldInfoPrompt = async () => { throw new Error('扫描失败'); };
  await assert.rejects(storyContext(ctx, DEFAULTS), /扫描失败/);
  assert.equal(bus.listenerCount(event), 0);
});

test('上下文缺少部分或全部方法时从宿主世界书模块读取、保存并刷新列表', async () => {
  let book, loads = 0, lists = 0;
  const host = {
    async loadWorldInfo(name) { assert.equal(name, PROMPT_BOOK); return book; },
    async saveWorldInfo(name, value, immediately) {
      assert.equal(name, PROMPT_BOOK);
      assert.equal(immediately, true);
      book = value;
    },
    async updateWorldInfoList() { lists++; },
  };
  const load = async url => { assert.match(url, /\/scripts\/world-info\.js$/); loads++; return host; };
  const ctx = { loadWorldInfo(name) { assert.equal(this, ctx); return host.loadWorldInfo(name); } };
  assert.equal((await syncPromptWorldbook(ctx, load)).synced, true);
  assert.equal(lists, 1);
  assert.equal((await readPromptEntries({}, load)).length, 13);
  assert.equal(loads, 2);
  assert.equal((await readPromptEntries(ctx, load)).length, 13);
  assert.equal(loads, 2);
});
