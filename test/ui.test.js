import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { presentation } from '../src/ui-map.js';
import { fillRoute } from '../src/ui-choices.js';
import { prepareBoard } from '../src/board.js';
import { fixture } from './fixture.js';
import '../index.js';

test('README 中的世界书扫描、补写与聊天预设路径对应当前设置页签', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /设置 → 上下文 → 使用酒馆原生世界书扫描/);
  assert.match(readme, /裁判漏写格子或行动时自动补写.*设置 → 常规/);
  assert.match(readme, /设置 → API 连接 → 聊天预设/);
});

test('入口清单、版本、零依赖与移动端断点', async () => {
  const json = async (name) => JSON.parse(await readFile(new URL('../' + name, import.meta.url)));
  const [m, p] = await Promise.all([json('manifest.json'), json('package.json')]);
  assert.equal(m.version, '2.0.0');
  assert.equal(m.version, p.version);
  assert.equal(m.generate_interceptor, 'storyGridInterceptor');
  assert.equal(p.type, 'module');
  assert.equal(p.dependencies, undefined);
  const css = await readFile(new URL('../' + m.css, import.meta.url), 'utf8');
  assert.match(css, /max-width:\s*600px/);
  assert.doesNotMatch(css, /#sg-settings-entry\b/);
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
test('主图层号独占窄轨，终点标题向上，窄屏选中节点置顶', async () => {
  const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /\.sg-plot\s*\{[^}]*left:\s*var\(--sg-rail\)/);
  assert.match(css, /\.sg-layer-label\s*\{[^}]*width:\s*var\(--sg-rail\)/);
  assert.match(css, /\[data-role='ending'\] \.sg-node-title\s*\{[^}]*bottom:\s*calc\(100% \+ 4px\)/);
  const mobile = css.slice(css.indexOf('@media (max-width: 600px)'));
  assert.match(mobile, /\.sg-node-title\s*\{[^}]*max-width:\s*calc\(var\(--sg-track\) \+ 4px\)/);
  assert.match(mobile, /\.sg-node:is\(:hover, \[data-selected='true'\]\)\s*\{[^}]*z-index:\s*2/);
});
test('相邻终点标题在整列范围内居中，窄屏边缘规则不偏移终点', async () => {
  const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /\.sg-plot\s*\{[^}]*container-type:\s*inline-size/);
  assert.match(css, /\.sg-node\[data-role='ending'\] \.sg-node-title\s*\{[^}]*box-sizing:\s*border-box;[^}]*max-width:\s*calc\(100cqw \/ var\(--sg-cols\) - 6px\)/);
  for (const edge of ['left', 'right']) {
    assert.ok(css.includes("[data-edge='" + edge + "']:not([data-role='ending']) .sg-node-title"));
  }
});

test('地图明牌、远层、未知格和隐藏终点的呈现', () => {
  const b = prepareBoard(fixture());
  assert.equal(presentation(b, b.nodes.ferry).title, '???');
  assert.equal(presentation(b, b.nodes.gate).title, b.nodes.gate.title);
  assert.ok(presentation(b, b.nodes.watch).clear);
  assert.equal(presentation(b, b.nodes.beacon).title, '终点2');
  assert.equal(presentation(b, b.nodes.beacon).text, '抵达后揭晓结局。');
  const locked = presentation(b, b.nodes.cove);
  assert.equal(locked.title, '???');
  assert.equal(locked.icon, '🔒');
  assert.ok(!locked.text.includes(b.nodes.cove.situation));
  b.flags.push({ id: 'key', kind: 'hidden_key', text: '铜钥匙' });
  assert.equal(presentation(b, b.nodes.cove).title, '终点3');
  assert.equal(presentation(b, b.nodes.cove).text, '抵达后揭晓结局。');
});

test('未抵达终点的编号稳定，预先填活或解锁也不公开结局', () => {
  const b = prepareBoard(fixture());
  b.flags.push({ id: 'key', kind: 'hidden_key', text: '铜钥匙' });
  for (const [id, title] of [['west', '终点1'], ['beacon', '终点2'], ['cove', '终点3']]) {
    const n = b.nodes[id];
    for (const status of ['fog', 'available', 'missed']) for (const hydrated of [false, true]) {
      Object.assign(n, { status, hydrated, revealed: true });
      const p = presentation(b, n);
      const context = `${id}/${status}/hydrated=${hydrated}`;
      assert.equal(p.title, title, context);
      assert.equal(p.text, '抵达后揭晓结局。', context);
      assert.equal(p.clear, false, context);
    }
  }
});

test('抵达或已走过的公开与隐藏终点才展示真实结局', () => {
  const b = prepareBoard(fixture());
  for (const id of ['beacon', 'cove']) {
    const n = b.nodes[id];
    for (const status of ['current', 'completed']) for (const hydrated of [false, true]) {
      Object.assign(n, { status, hydrated });
      const p = presentation(b, n);
      assert.equal(p.title, n.title);
      assert.equal(p.text, n.situation);
      assert.equal(p.clear, true);
      assert.notEqual(p.icon, '🔒');
    }
  }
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

test('推荐卡片桌面三列，720px 及以下改为单列', async () => {
  const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /\.sg-rec-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 720px\)\s*\{\s*\.sg-rec-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(css, /\.sg-rec-card\[data-selected='true'\]\s*\{[^}]*border-color:\s*var\(--sg-accent\)/);
});

test('模态框禁用按钮使用不可操作的光标', async () => {
  const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  const disabled = css.match(/\.sg-modal button:disabled\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(disabled, /cursor:\s*not-allowed;/);
});

test('浅深主题下使用独立勾选标记，系统强制配色保留原生控件', async () => {
  const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /#sg-board-modal :is\(\.sg-check input\[type="checkbox"\].*?\) \{[^}]*background: #fff !important/);
  assert.match(css, /#sg-board-modal :is\(\.sg-check, \.sg-coop-plan\) input:checked \{[^}]*background: var\(--sg-check-bg, #096454\)/);
  assert.match(css, /input:checked::after \{[^}]*clip-path: polygon/);
  assert.match(css, /input\[type="radio"\]:checked::after \{[^}]*clip-path: circle/);
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*appearance: auto !important/);
});
