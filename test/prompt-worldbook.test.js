import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { storyContext } from '../src/director.js';
import { DEFAULTS } from '../src/types.js';
import { PROMPT_BOOK, promptHash, promptText, rankBlueprint, readPromptEntries, scanStoryLore, syncPromptWorldbook } from '../src/prompt-worldbook.js';

const row = (key, content) => ({ comment: '自定义 [' + key + ']', content, disable: false });

test('专属书安装 20 条独立规则，默认关闭且不可触发；再次同步无写入', async () => {
  let book, writes = 0;
  const ctx = {
    loadWorldInfo: async name => { assert.equal(name, PROMPT_BOOK); return book; },
    saveWorldInfo: async (name, data, now) => { assert.equal(name, PROMPT_BOOK); assert.equal(now, true); book = data; writes++; },
  };
  assert.equal((await syncPromptWorldbook(ctx)).synced, true);
  const entries = Object.values(book.entries);
  assert.equal(entries.length, 20);
  for (const e of entries) {
    assert.equal(e.disable, true);
    assert.equal(e.constant, false);
    assert.deepEqual([e.key, e.keysecondary], [[], []]);
    assert.equal(e.sgPromptDefaultHash, promptHash(e.content));
  }
  assert.ok(entries.every(e => !e.content.includes('[mvu_update]')));
  assert.equal(entries.filter(e => !e.content).length, 4);
  assert.match(promptText(entries, 'sg_coop_forms'), /自创/);
  for (const plan of [4, 7, 10]) {
    for (let rank = 1; rank <= plan; rank++) {
      const part = rankBlueprint(entries, plan, rank);
      assert.ok(part.includes('好感门槛'));
      assert.equal(part.includes('面板确认'), rank === plan - 1);
    }
  }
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
  assert.equal(Object.values(book.entries).length, 21);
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

test('默认原生扫描按来源排除专属世界书，其他书同名条目与已挂载设置保持原样', async () => {
  assert.equal(DEFAULTS.nativeLoreScan, true);
  const bus = new EventEmitter(), event = 'worldinfo_entries_loaded';
  const config = { world: PROMPT_BOOK, content: '导演规则' }, lore = { world: '港口', content: '钟楼上有守卫' };
  const source = [config, lore];
  const ctx = {
    chat: [], eventSource: bus, eventTypes: { WORLDINFO_ENTRIES_LOADED: event, WORLDINFO_FORCE_ACTIVATE: 'force' },
    getRequestHeaders() {}, getWorldInfoNames() {},
    getWorldInfoPrompt: async (_messages, _limit, dryRun) => {
      assert.equal(dryRun, true);
      const lists = { characterLore: source.slice(), chatLore: [config], globalLore: [config], personaLore: [config] };
      bus.emit(event, lists);
      return { worldInfoString: Object.values(lists).flat().map(row => row.content).join('\n') };
    },
  };
  assert.equal((await storyContext(ctx, DEFAULTS)).lore, lore.content);
  const result = await scanStoryLore(ctx, () => ctx.getWorldInfoPrompt([], 4096, true), undefined, {}, assert.fail);
  assert.equal(result.worldInfoString, lore.content);
  assert.deepEqual(source, [config, lore]);
  assert.equal(bus.listenerCount(event), 0);
  ctx.getWorldInfoPrompt = async () => { throw new Error('扫描失败'); };
  await assert.rejects(storyContext(ctx, DEFAULTS), /扫描失败/);
  assert.equal(bus.listenerCount(event), 0);
});

test('关闭原生扫描时按默认百分比或独立上限计算预算，跳过超限项后继续匹配，零深度仅读取勾选的角色字段', async () => {
  const ctx = { maxContext: 40, getWorldInfoPrompt: assert.fail, getTokenCountAsync: async text => text.length };
  const input = {
    native: false, messages: ['聊天里的标记'], fields: { characterDescription: '卡片里的水手' }, chars: 30000,
  };
  for (const settings of [{}, { world_info_budget: 0, world_info_budget_cap: 10 }]) {
    const host = {
      getWorldInfoPrompt: ctx.getWorldInfoPrompt,
      getWorldInfoSettings: () => ({ world_info_depth: 2, ...settings }),
      getSortedEntries: async () => [
        { constant: true, content: '大'.repeat(11) },
        { key: ['标记'], scanDepth: 0, content: '错' },
        { key: ['水手'], scanDepth: 0, content: '错' },
        { key: ['水手'], scanDepth: 0, matchCharacterDescription: true, content: '水手' },
        { constant: true, content: '海'.repeat(8) },
        { constant: true, content: '帆'.repeat(6) },
        { constant: true, ignoreBudget: true, content: '风'.repeat(12) },
      ],
    };
    const info = await scanStoryLore(ctx, assert.fail, undefined, input, async () => host);
    assert.equal(info.worldInfoString, ['水手', '帆'.repeat(6), '风'.repeat(12)].join('\n'));
  }
});

test('直写接口允许键顺序、默认属性和缓存运行时信息不同，但拦截实际编辑与服务器并发修改', async t => {
  const local = { uid: 42, comment: '用户条目', content: '已有', key: ['港口'] };
  const cache = new Map([[PROMPT_BOOK, { entries: { 42: { runtime: true, ...local, constant: false, keysecondary: [] } } }]]);
  const ctx = {
    getRequestHeaders: () => ({}), loadWorldInfo: assert.fail, saveWorldInfo: assert.fail, updateWorldInfoList() {},
  };
  const load = async () => ({ ...ctx, worldInfoCache: cache });
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let disk = { entries: { 42: local } }, reads = 0, writes = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.redirect, undefined);
    if (url.endsWith('/get')) {
      if (++reads === 2) disk.entries[42].content = '其他窗口的编辑';
      return Response.json({ ...disk, runtime: reads });
    }
    assert.ok(url.endsWith('/edit'));
    writes++;
    disk = JSON.parse(options.body).data;
    for (const [id, entry] of Object.entries(disk.entries))
      disk.entries[id] = { position: 0, depth: 4, ...Object.fromEntries(Object.entries(entry).reverse()) };
    return Response.json({ ok: true });
  };
  assert.match((await syncPromptWorldbook(ctx, load)).message, /同步期间/);
  assert.equal(writes, 0);
  cache.get(PROMPT_BOOK).entries[42].content = disk.entries[42].content;
  assert.equal((await syncPromptWorldbook(ctx, load)).synced, true);
  assert.equal(cache.get(PROMPT_BOOK).entries[0].depth, 4);
  cache.get(PROMPT_BOOK).entries[42].key.push('新关键词');
  assert.match((await syncPromptWorldbook(ctx, load)).message, /未保存/);
  assert.equal(writes, 1);
});

test('普通保存仅核对内置条目的内容、开关、版本哈希和触发条件，并能发现写入对象被宿主直接改坏', async () => {
  async function saveWith(edit) {
    let stored;
    return syncPromptWorldbook({
      loadWorldInfo: async () => stored,
      saveWorldInfo: async (_name, book) => { stored = book; edit(book.entries); },
    });
  }
  assert.equal((await saveWith(entries => {
    entries[0] = { extra: '运行时字段', ...entries[0] };
    entries[100] = { uid: 100, content: '额外条目' };
  })).synced, true);
  for (const patch of [
    { content: '被改写' }, { disable: false }, { sgPromptDefaultHash: '变动' },
    { constant: true }, { key: ['港口'] }, { keysecondary: null },
  ]) assert.equal((await saveWith(entries => Object.assign(entries[0], patch))).synced, false);
  assert.equal((await saveWith(entries => { delete entries[0]; })).synced, false);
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
  assert.equal((await readPromptEntries({}, load)).length, 20);
  assert.equal(loads, 2);
  assert.equal((await readPromptEntries(ctx, load)).length, 20);
  assert.equal(loads, 2);
});

test('手动维护且没有默认哈希的蓝图在同步后仍只覆盖有效小节', async () => {
  const content = '说明\n## Rank 1\n保留旧友身份\n## Rank 2\n';
  let book = { entries: { 0: { uid: 0, ...row('sg_coop_rank_4', content) } } };
  const ctx = { loadWorldInfo: async () => book, saveWorldInfo: async (_, data) => { book = data; } };
  await syncPromptWorldbook(ctx);
  const entries = await readPromptEntries(ctx);
  assert.equal(entries[0].content, content);
  assert.equal(rankBlueprint(entries, 4, 1), '保留旧友身份');
  assert.equal(rankBlueprint(entries, 4, 2), rankBlueprint([], 4, 2));
});

test('正文偏好读取可中止，超时退回内置值', async () => {
  const { readProsePreferences } = await import('../src/prompt-worldbook.js');
  const ctx = { loadWorldInfo: () => new Promise(() => {}) };
  const controller = new AbortController();
  const pending = readProsePreferences(ctx, DEFAULTS, controller.signal);
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
  const prefs = await readProsePreferences(ctx, { ...DEFAULTS, timeout:0.01 });
  assert.equal(prefs.pacing, promptText([], 'sg_coop_pacing'));
});

test('格式错误的下一阶不能混入上一阶，其他手改小节照常生效', () => {
  for (const bad of ['### Rank 2', '##Rank 2', '  ## Rank 2', '### 第二阶']) {
    const entries = [row('sg_coop_rank_4', ['## Rank 1','甲',bad,'乙','## Rank 3','丙'].join('\n'))];
    assert.equal(rankBlueprint(entries, 4, 1), '甲');
    assert.equal(rankBlueprint(entries, 4, 2), rankBlueprint([], 4, 2));
    assert.equal(rankBlueprint(entries, 4, 3), '丙');
  }
});
