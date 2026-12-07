import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { presentation } from '../src/ui-map.js';
import { fillRoute } from '../src/ui-choices.js';
import { prepareBoard } from '../src/board.js';
import { fixture } from './fixture.js';
import '../index.js';

test('入口清单、版本、零依赖与移动端断点', async () => {
  const json = async (name) => JSON.parse(await readFile(new URL('../' + name, import.meta.url)));
  const [m, p] = await Promise.all([json('manifest.json'), json('package.json')]);
  assert.equal(m.version, '1.0.0');
  assert.equal(m.version, p.version);
  assert.equal(m.generate_interceptor, 'storyGridInterceptor');
  assert.equal(p.type, 'module');
  assert.equal(p.dependencies, undefined);
  const css = await readFile(new URL('../' + m.css, import.meta.url), 'utf8');
  assert.match(css, /max-width:\s*600px/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\.sg-float-map :focus-visible,[^{}]*\{[^}]*outline:/);
});
test('窄屏表单按字段宽度换行，草稿按钮与标题留有间距', async () => {
  const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /\.sg-form-row\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(css, /\.sg-form-row\s+\.sg-field\s*\{[^}]*flex:\s*1 1 130px;/);
  const mobile = css.match(/@media\s*\(max-width:\s*600px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  assert.match(mobile, /\.sg-route-go strong\s*\{[^}]*padding-right:\s*84px;/);
});
test('魔棒菜单按钮重置原生背景和边框，并提供悬停反馈', async () => {
  const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  const entry = css.match(/\.sg-wand-entry\s*\{([^}]+)\}/)?.[1] ?? '';
  for (const rule of [
    'background: transparent',
    'border: 0',
    'padding: 6px 10px',
    'border-radius: 6px',
    'cursor: pointer',
  ]) {
    assert.ok(entry.includes(rule), rule);
  }
  assert.match(css, /\.sg-wand-entry:hover\s*\{[^}]*background:/);
});

test('地图明牌、远层、未知格和隐藏终点的呈现', () => {
  const b = prepareBoard(fixture());
  assert.equal(presentation(b, b.nodes.ferry).title, '???');
  assert.ok(!presentation(b, b.nodes.gate).title.includes('旧闸门'));
  assert.ok(presentation(b, b.nodes.watch).clear);
  assert.equal(presentation(b, b.nodes.beacon).title, '点亮海灯');
  assert.ok(!presentation(b, b.nodes.cove).title.includes('沉船'));
});
test('卡片主体点击发送一次，编辑锁定路线、聚焦且保留输入', () => {
  const calls = [],
    textarea = { dispatchEvent: (e) => calls.push(e.type), focus: () => calls.push('focus') };
  const edge = fixture().edges[0],
    opts = { textarea, send: { click: () => calls.push('send') }, select: (e) => calls.push(e.id) };
  fillRoute(edge, false, opts);
  assert.deepEqual(calls, [edge.id, 'input', 'send']);
  assert.equal(textarea.value, edge.actionPrompt);
  calls.length = 0;
  fillRoute(edge, true, opts);
  assert.deepEqual(calls, [edge.id, 'input', 'focus']);
  assert.throws(() => fillRoute(edge, false, { ...opts, send: { disabled: true } }));
});
