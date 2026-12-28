// Place this file in StoryGrid/test/ and run with node --test.
// All addresses and credentials are synthetic. Both transports are local doubles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector } from '../src/director.js';
import { DEFAULTS } from '../src/types.js';
import { requestJSON, listModels, parseJSON } from '../src/llm.js';
import { renderSettings } from '../src/ui-settings.js';
import { fillRoute } from '../src/ui-choices.js';
import { routes } from '../src/board.js';
import { afterOpening } from './fixture.js';
import { chapterAnswer } from './writing-fixture.js';
import { installDOM } from './dom-fixture.js';

test('切换备用地址后读取模型沿用密钥，在途章节只由原地址完成', async t => {
  const { body, find } = installDOM(t);
  const settings = { ...DEFAULTS, mode: 'custom', model: 'demo', chatPreset: '',
    url: 'https://first.invalid/v1', key: 'synthetic-A-only' };
  const calls = [];
  const transport = async (url, options) => {
    const site = new URL(url).origin;
    calls.push({ site, method: options.method,
      sentOldCredential: options.headers.Authorization === 'Bearer synthetic-A-only',
      sentOldContext: (options.body ?? '').includes('synthetic-A-context') });
    return { ok: true, json: async () => options.method === 'GET' ? { data: [{ id: 'demo' }] } : {
      choices: [{ message: { content: JSON.stringify(chapterAnswer(JSON.parse(options.body).messages[0].content)) } }],
    } };
  };
  renderSettings(body, settings, { save() {}, profiles: () => [], test: async () => {},
    loadModels: (s, signal) => listModels(s, signal, transport) });
  const loading = Promise.withResolvers(), resume = Promise.withResolvers();
  const ctx = { chat: [{ name: 'demo', mes: 'synthetic-A-context' }],
    loadWorldInfo: async () => { loading.resolve(); await resume.promise; return { entries: {} }; } };
  const director = createDirector(() => ctx, () => settings,
    (c, s, p, _, signal) => requestJSON(c, s, p, transport, signal));
  const opening = director.start({ seed: 123, layers: 4, endings: 2 });
  await loading.promise;
  const url = find(e => e.type === 'url');
  url.value = 'https://second.invalid/v1';
  url.dispatchEvent(new Event('input'));
  url.dispatchEvent(new Event('change'));
  find(e => e.textContent === '读取模型').click();
  resume.resolve();
  assert.equal((await opening).title, '雾港');
  assert.deepEqual(calls, [
    { site: 'https://second.invalid', method: 'GET', sentOldCredential: true, sentOldContext: false },
    { site: 'https://first.invalid', method: 'POST', sentOldCredential: true, sentOldContext: true },
  ]);
});

test('Generated route text starting with a slash must never reach the send button', async () => {
  const sent = [];
  const ctx = { chat: [], loadWorldInfo: async () => ({ entries: {} }) };
  const director = createDirector(() => ctx, () => DEFAULTS, async (_ctx, _settings, prompt) => {
    const answer = chapterAnswer(prompt);
    for (const edge of Object.values(answer.choices)) edge.actionPrompt = '  /echo SG_AUDIT';
    return parseJSON(JSON.stringify(answer));
  });
  const submit = edge => {
    const textarea = { value: '', dispatchEvent() {} };
    try {
      fillRoute(edge, false, { textarea, select() {},
        send: { click: () => sent.push(textarea.value) } });
    } catch (error) {
      // Rejecting command-like text before it reaches the textarea is also acceptable.
      if (error instanceof TypeError || error instanceof ReferenceError) throw error;
    }
  };
  const board = await director.start({ seed: 123, layers: 4, endings: 2 }).catch(error => {
    if (error instanceof TypeError || error instanceof ReferenceError) throw error;
    return null;
  });
  if (board) submit(routes(afterOpening(board))[0]);
  // Previously saved routes still reach the send path even if new model responses are rejected.
  submit({ id: 'old', actionTitle: '旧路线', actionPrompt: '  /echo SG_AUDIT' });
  assert.deepEqual(sent.filter(line => line.trimStart().startsWith('/')), [],
    'Generated command-like text must not be sent, even for a previously saved route');
});
