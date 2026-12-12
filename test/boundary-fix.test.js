import test from 'node:test';
import assert from 'node:assert/strict';
import { requestMain } from '../src/main-request.js';
import { endpoint, listModels, requestJSON } from '../src/llm.js';
import { notice } from '../src/dom.js';
import { DEFAULTS, inertModelText } from '../src/types.js';
import { createDirector } from '../src/director.js';
import { buildPrompt } from '../src/prompt.js';
import { prepareBoard } from '../src/board.js';
import { fillRoute } from '../src/ui-choices.js';
import { renderSettings } from '../src/ui-settings.js';
import { PROMPT_BOOK, scanStoryLore, syncPromptWorldbook } from '../src/prompt-worldbook.js';
import { fixture } from './fixture.js';
import { installDOM } from './dom-fixture.js';

test('模型字段禁用宏，手写草稿首次提示，不弹窗也不锁定，再点同一路线填入清洗后的文本', t => {
  const { find } = installDOM(t);
  t.after(() => clearTimeout(notice.timer));
  const text = '标记 {{setglobalvar::demo::1}} {{getvar::x}} <%example%>';
  const board = prepareBoard(fixture());
  board.flags.push({ id: 'item', text, kind: 'clue' });
  const prompt = buildPrompt(board);
  assert.doesNotMatch(prompt, /\{\{|<%/);
  assert.match(prompt, /｛｛setglobalvar/);
  assert.equal(inertModelText(prompt), prompt);
  assert.equal(inertModelText('正常台词 {a}'), '正常台词 {a}');
  let selected = 0;
  const old = globalThis.confirm;
  globalThis.confirm = assert.fail;
  t.after(() => { if (old) globalThis.confirm = old; else delete globalThis.confirm; });
  const textarea = { value: '玩家草稿', dispatchEvent() {}, focus() {} };
  const controls = { textarea, select() { selected++; } };
  fillRoute({ actionPrompt: text }, true, controls);
  assert.equal(textarea.value, '玩家草稿');
  assert.equal(selected, 0);
  assert.equal(find(el => el.id === 'sg-notice').textContent, '输入框已有未发内容，再次点击该路线将替换草稿');
  fillRoute({ actionPrompt: text }, true, controls);
  assert.equal(textarea.value, inertModelText(text));
  assert.equal(selected, 1);
  assert.throws(() => fillRoute({ actionPrompt: '\n /echo demo' }, true, controls), /斜杠/);
  assert.equal(selected, 1);
});

test('同站改路径和跨端口均保留密钥，修改地址提示核实，恢复题材前允许取消', t => {
  const { body, find } = installDOM(t);
  const s = { ...DEFAULTS, mode: 'custom', url: 'https://a.invalid/v1', key: 'fake',
    genreTemplates: { adventure: { story: 'custom' } } };
  renderSettings(body, s, { save() {} });
  const url = find(el => el.type === 'url');
  url.value = 'https://a.invalid/v2';
  url.dispatchEvent(new Event('change'));
  assert.equal(s.key, 'fake');
  url.value = 'https://a.invalid:8443/v2';
  url.dispatchEvent(new Event('change'));
  assert.equal(s.key, 'fake');
  assert.equal(find(el => el.type === 'password').value, 'fake');
  assert.match(find(el => el.className === 'sg-model-status').textContent, /确认当前密钥/);
  assert.equal('keyOrigin' in DEFAULTS, false);
  const old = globalThis.confirm;
  globalThis.confirm = () => false;
  t.after(() => { if (old) globalThis.confirm = old; else delete globalThis.confirm; });
  const restore = find(el => el.textContent === '恢复此题材全部格子默认词');
  restore.click();
  assert.equal(s.genreTemplates.adventure.story, 'custom');
  globalThis.confirm = () => true;
  restore.click();
  assert.equal(s.genreTemplates.adventure, undefined);
});

test('旧配置 keyOrigin 不阻断备用地址，保留查询参数并遵循浏览器默认跳转', async () => {
  const s = { ...DEFAULTS, mode: 'custom', url: 'https://b.invalid/v1', keyOrigin: 'https://a.invalid',
    key: 'fake', model: 'demo' };
  const query = '?api-version=2024-01-01&route=a%2Fb&flag=%23x&flag=y+z';
  s.url += '/chat/completions/' + query;
  const transport = async (url, init) => {
    const list = init.method === 'GET';
    assert.equal(url, 'https://b.invalid/v1/' + (list ? 'models' : 'chat/completions') + query);
    assert.equal(init.headers.Authorization, 'Bearer fake');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, undefined);
    return Response.json(list ? { data: [{ id: 'a' }] } : { choices: [{ message: { content: '{"ok":true}' } }] });
  };
  assert.deepEqual(await listModels(s, undefined, transport), ['a']);
  assert.deepEqual(await requestJSON({}, s, 'demo', transport), { ok: true });
  assert.equal(endpoint('http://127.0.0.1:10090/v1/models' + query),
    'http://127.0.0.1:10090/v1/chat/completions' + query);
  for (const invalid of ['file:///tmp/test', 'https://name:pass@b.invalid/', 'https://b.invalid/v1?a=b#frag'])
    assert.throws(() => endpoint(invalid), /API 地址/);
});

test('分步企划在相同信号下共享原连接，新操作采用变更后的设置', async () => {
  const s = { ...DEFAULTS, mode: 'custom', url: 'https://b.invalid/v1', model: 'demo' };
  const calls = [];
  const director = createDirector(() => ({ chat: [], loadWorldInfo: async () => ({ entries: {} }) }),
    () => s, async (_, frozen) => { calls.push(frozen.url); return { coopAffinity: [] }; });
  const roster = { characters: { a: { id: 'a', name: 'demo' } } };
  const signal = new AbortController().signal;
  await director.settleIdle(roster, 'test', signal);
  s.url = 'https://a.invalid/v1';
  await director.settleIdle(roster, 'test', signal);
  await director.settleIdle(roster, 'test', new AbortController().signal);
  assert.deepEqual(calls, ['https://b.invalid/v1', 'https://b.invalid/v1', 'https://a.invalid/v1']);
});

test('请求发出后连接变化，接收有效的裁判结果', async () => {
  const s = { ...DEFAULTS, mode: 'custom', url: 'https://a.invalid/v1', model: 'demo' };
  const director = createDirector(() => ({ chat: [], loadWorldInfo: async () => ({ entries: {} }) }),
    () => s, async (_, frozen) => {
      s.url = 'https://b.invalid/v1';
      assert.equal(frozen.url, 'https://a.invalid/v1');
      return { coopAffinity: [] };
    });
  const roster = { characters: { a: { id: 'a', name: 'demo' } } };
  assert.deepEqual(await director.settleIdle(roster, 'test'), { coopAffinity: [] });
});

test('TextGen 主连接不消费正文宏禁词、不触发正文生成事件、不修改全局设置', async () => {
  const bans = ['[9876]'], settings = { send_banned_tokens: true, nested: { value: 1 } };
  const ctx = { mainApi: 'textgenerationwebui', getRequestHeaders: () => ({}), extractMessageFromData: d => d.text };
  const mod = {
    textgenerationwebui_settings: settings, textgenerationwebui_banned_in_macros: bans,
    getTextGenGenerationData: assert.fail,
    createTextGenGenerationData(local, model, prompt, length, impersonate, cont, cfg, kind) {
      if (local.send_banned_tokens) bans.length = 0;
      local.nested.value = 2;
      assert.equal(kind, 'quiet');
      return { prompt, length, stream: true };
    },
  };
  const loader = path => path === '/script.js'
    ? { createRawPrompt: x => x, getGenerateUrl: () => '/mock' } : mod;
  const result = await requestMain(ctx, 'sample', 64, new AbortController().signal, async (_, init) => {
    assert.deepEqual(JSON.parse(init.body), { prompt: 'sample', length: 64, stream: false });
    return Response.json({ text: 'ok' });
  }, loader);
  assert.equal(result, 'ok');
  assert.deepEqual(settings, { send_banned_tokens: true, nested: { value: 1 } });
  assert.deepEqual(bans, ['[9876]']);
  delete mod.createTextGenGenerationData;
  await assert.rejects(requestMain(ctx, 'test', 64, new AbortController().signal, assert.fail, loader), /无法隔离/);
});

test('关闭原生扫描时只取轻量匹配项，开启原生时调用宿主', async () => {
  let scans = 0;
  const scan = async () => { scans++; return { worldInfoString: 'native' }; };
  const ctx = { eventTypes: { WORLDINFO_FORCE_ACTIVATE: 'force' }, getWorldInfoPrompt: scan };
  const input = { native: false, messages: ['玩家：到港口查看船票', '旧消息'], fields: {}, chars: 30000 };
  const host = { getWorldInfoPrompt: scan, getWorldInfoSettings: () => ({ world_info_depth: 1 }),
    getSortedEntries: async () => [
      { content: '常驻', constant: true },
      { content: '普通', key: ['港口'] },
      { content: '辅助', key: ['港口'], selective: true, keysecondary: ['船票'] },
      { content: '旧', key: ['旧消息'] },
      { content: '错误辅助', key: ['港口'], selective: true, keysecondary: ['地图'] },
      { content: '正则', key: ['/港口/'] },
      { content: '限制', key: ['港口'], characterFilter: { names: ['a'] } },
      { content: '关闭', disable: true, constant: true },
      { content: '配置', world: PROMPT_BOOK, constant: true },
    ] };
  const r = await scanStoryLore(ctx, scan, undefined, input, async () => host);
  assert.equal(r.worldInfoString, '常驻\n普通\n辅助');
  host.getWorldInfoSettings = () => ({ world_info_depth: 1, world_info_include_names: false });
  const withoutNames = await scanStoryLore(ctx, scan, undefined,
    { ...input, messages: ['港口：查看船票'], plainMessages: ['查看船票'] }, async () => host);
  assert.equal(withoutNames.worldInfoString, '常驻');
  const wrapped = await scanStoryLore({ ...ctx, getWorldInfoPrompt: (...args) => scan(...args) },
    scan, undefined, input, async () => host);
  assert.match(wrapped.worldInfoString, /常驻/);
  const adapter = await scanStoryLore({ ...ctx, ...host }, scan, undefined, input, async () => {
    throw Error('module unavailable');
  });
  assert.equal(adapter.worldInfoString,wrapped.worldInfoString);
  assert.equal(scans, 0);
  await scanStoryLore(ctx, scan, undefined, { ...input, native: true }, async () => host);
  assert.equal(scans, 1);
  await scanStoryLore(ctx, scan, undefined, input, async () => { throw new Error('adapter'); });
  assert.equal(scans, 2);
});

test('原生世界书写入失败或未落盘不报成功，重试核对服务器，保留本地未保存修改', async t => {
  const cache = new Map();
  const ctx = { getRequestHeaders: () => ({}), loadWorldInfo: assert.fail, saveWorldInfo: assert.fail, updateWorldInfoList() {} };
  const load = async () => ({ ...ctx, worldInfoCache: cache });
  let writes = 0, disk = { entries: {} };
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, opts) => {
    assert.equal(opts.mode, 'same-origin');
    assert.equal(opts.cache, 'no-store');
    if (url.endsWith('/get')) return Response.json(disk);
    assert.ok(url.endsWith('/edit'));
    writes++;
    if (writes === 1) return new Response('', { status: 500 });
    if (writes > 2) disk = JSON.parse(opts.body).data;
    return Response.json({ ok: true });
  };
  const first = await syncPromptWorldbook(ctx, load);
  assert.equal(first.synced, false);
  assert.match(first.message, /500/);
  assert.equal((await syncPromptWorldbook(ctx, load)).synced, false);
  assert.equal(cache.size, 0);
  assert.equal((await syncPromptWorldbook(ctx, load)).synced, true);
  assert.equal(Object.keys(cache.get(PROMPT_BOOK).entries).length, 13);
  cache.get(PROMPT_BOOK).entries[0].content = 'local-change';
  assert.equal((await syncPromptWorldbook(ctx, load)).synced, false);
  assert.equal(writes, 3);
});
