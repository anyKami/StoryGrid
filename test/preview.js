import { mount } from '../index.js';
import { append, foldBoardState } from '../src/state.js';
import { routes, outgoing, reachable } from '../src/board.js';
import { createDirector, isFastRoute } from '../src/director.js';
import { getNodeMeta, normalizeLayers, LAYER_RANGES } from '../src/types.js';
import { fixture, verdict, detail, edge, node } from './fixture.js';

const $ = (s) => document.querySelector(s);
const chat = [],
  events = new Map();
let calls = 0,
  prompt = '',
  busy = false,
  failOnce = true,
  sequence = 0;
const ctx = {
  chat,
  chatId: 'preview',
  extensionSettings: {},
  eventTypes: new Proxy({}, { get: (_, k) => k }),
  eventSource: {
    on: (e, fn) => {
      if (!events.has(e)) events.set(e, []);
      events.get(e).push(fn);
    },
  },
  setExtensionPrompt: (_id, text) => (prompt = text),
  saveChat: async () => status(),
  saveSettingsDebounced() {},
};
async function emit(e, ...args) {
  for (const fn of events.get(e) ?? []) await fn(...args);
}
function demoBoard() {
  const b = fixture();
  const places = {
    dock: '缆绳已经解开，码头只剩一封尚温的火漆信。',
    watch: '守卫挡住通往钟楼的石阶，要求查看通行文书。',
    ferry: '戴兜帽的船夫把船靠岸，在灯影里认出了你的信封。',
    gate: '退潮露出闸门下的石缝，石壁上留下了新刻的潮位线。',
    inn: '驿站壁炉旁，老船长把一枚铜钥匙压在航海日志下。',
    beacon: '灯芯完好，最后一罐鲸油就在塔顶。',
    cove: '旧船长的信物打开了沉船暗舱。',
  };
  for (const n of Object.values(b.nodes)) {
    n.situation = places[n.id];
    n.script = '围绕眼前局势展开人物交锋：' + n.situation;
    n.foreshadowHook =
      n.type === 'crisis' ? '风带来了金属靴踏在石阶上的响声。' : '水面映出一盏晃动的灯。';
  }
  b.nodes.cove.unlockHint = '留意潮汐驿站的航海日志。';
  // The ferry also docks at both endings, so its reveal hydrates the inn's exits.
  b.edges.push(edge('ferry', 'beacon'), {
    ...edge('ferry', 'cove', 'hidden'),
    conditionFlag: 'key',
  });
  const paths = { gate: '探查旧闸', inn: '投宿驿站', beacon: '登塔点灯', cove: '开启暗舱' };
  for (const e of b.edges.filter((e) => e.from !== 'dock')) {
    e.actionTitle = paths[e.to];
    e.actionPrompt = '我沿岸边的石道前往' + b.nodes[e.to].title + '。';
  }
  return b;
}
function initial() {
  const seed = {
    name: '叙事者',
    mes: '钟楼敲过三下，灰白的雾在码头石阶上翻涌。守卫将一封信推到你面前。岸边的渡船解开了第一根缆绳。',
    swipe_id: 0,
    swipe_info: [{}],
  };
  append(seed, { id: crypto.randomUUID(), kind: 'start', board: demoBoard() });
  chat.splice(0, chat.length, seed);
  calls = 0;
  prompt = '';
  failOnce = true;
}
initial();
function drawChat() {
  const list = $('#chat');
  list.replaceChildren();
  chat.forEach((m, i) => {
    const outer = document.createElement('article');
    outer.className = 'mes';
    outer.setAttribute('mesid', i);
    const block = document.createElement('div'),
      name = document.createElement('strong'),
      body = document.createElement('p');
    name.textContent = m.is_user ? '玩家' : '叙事者';
    body.className = 'mes_text';
    body.textContent = m.mes;
    block.append(name, body);
    outer.append(block);
    list.append(outer);
  });
}
function detailsFor(b, ids) {
  return [...new Set(ids)].map((id) => ({
    ...detail(id),
    script: '围绕「' + (b.nodes[id]?.title ?? id) + '」展开当楼事件。',
    foreshadowHook: '远处传来一阵清晰的潮声。',
  }));
}
function decide(b, input, selected, refresh = false) {
  const chosen = selected ? 'align' : $('#sg-preview-route').value,
    old = b.nodes[b.currentNodeId],
    options = routes(b);
  const common = { recap: '穿过' + old.title + '，局势有了新的变化。', entryModifier: input };
  if (isFastRoute(b, selected)) {
    return verdict('align', { ...common, target: selected.to, edgeId: selected.id });
  }
  calls++;
  if (refresh)
    return verdict('refresh', {
      details: detailsFor(
        b,
        options.map((e) => e.to),
      ),
      choices: options.map((e) => ({
        id: e.id,
        actionTitle: e.actionTitle + ' · 再探',
        actionPrompt: '我仔细观察，' + e.actionPrompt,
      })),
    });
  if (chosen === 'error' && failOnce) {
    failOnce = false;
    throw Error('模拟逻辑接口离线。可重试恢复或跳过本轮。');
  }
  if (['stay', 'error'].includes(chosen))
    return verdict('stay', {
      flags: old.id === 'inn' ? [] : [{ id: 'clue', text: '听到了三短一长的钟声。', kind: 'clue' }],
    });
  let target = (selected ?? options[0]).to;
  if (chosen === 'skip') {
    target = [...reachable(b, old.id, true)].find((k) => b.nodes[k].layer > old.layer + 1);
    if (!target) throw Error('当前没有可以跨越的中间层；重置演练可测试跳格。');
  }
  if (chosen === 'wildcard') {
    const next = [...new Set(options.flatMap((e) => outgoing(b, e.to).map((x) => x.to)))].filter(
      (k) => b.nodes[k].layer === old.layer + 2,
    );
    if (!next.length) throw Error('终点前没有可汇流的新层，重置演练可测试奇招。');
    const key = 'cart' + ++sequence;
    return verdict('wildcard', {
      ...common,
      node: node(key, old.layer + 1, 'wildcard', '酒车混城'),
      links: next.map((k) => edge(key, k)),
      details: detailsFor(b, [key, ...next]),
    });
  }
  if (chosen === 'replan') {
    const k = 'sea' + ++sequence,
      z = 'isle' + sequence;
    return verdict('replan', {
      ...common,
      audit: { stage: false, goal: true, bottleneck: false },
      replacement: {
        entry: k,
        nodes: [
          node(k, old.layer + 1, 'crisis', '弃港出海'),
          node(z, old.layer + 2, 'ending', '海岛余生'),
        ],
        edges: [edge(k, z)],
        endingNodeIds: [z],
        anchors: b.anchors.map((a) => ({ ...a, description: '岛屿与风暴 · ' + a.label })),
      },
      details: detailsFor(b, [k, z]),
    });
  }
  return verdict(chosen, {
    ...common,
    target,
    details: detailsFor(b, [target, ...outgoing(b, target).map((e) => e.to)]),
    ...(selected ? { edgeId: selected.id } : {}),
  });
}
async function settleReply(board, replyText, signal) {
  calls++;
  await new Promise((resolve) => setTimeout(resolve, 220));
  signal?.throwIfAborted();
  const found = board.currentNodeId === 'inn' && replyText.includes('你接过铜钥匙');
  const flags =
    found && !board.flags.some((f) => f.id === 'key')
      ? [{ id: 'key', kind: 'hidden_key', text: '得到了能开启暗舱的铜钥匙。' }]
      : [];
  return { flags, recap: replyText };
}
// Newly opened chapters exercise the real start validator against an offline
// model response. Keep the original harbor fixture for the key/Swipe rehearsal.
async function startChapter(options, signal) {
  const settings = () => ctx.extensionSettings.storyGrid;
  const length = normalizeLayers(options.layers);
  const count = LAYER_RANGES[length]?.[0] ?? length;
  const width = Number(options.maxPerLayer ?? settings().maxPerLayer);
  const ends = Number(options.endings) || 1;
  const types = ['story', 'crisis', 'explore', 'boon', 'rest', 'mystery'];
  const flavors = ['story', 'aggressive', 'stealth', 'safe'];
  const board = {
    ...fixture(), title: options.theme?.trim() || '本章演练',
    nodes: {}, edges: [], currentNodeId: 'step0_0', endingNodeIds: [],
  };
  let previous = [];
  for (let layer = 0; layer < count; layer++) {
    const last = layer === count - 1;
    const size = layer === 0 ? 1 : last ? ends : width;
    const row = [];
    for (let col = 0; col < size; col++) {
      const id = 'step' + layer + '_' + col;
      const type = last ? 'ending' : types[col];
      const title = getNodeMeta(type, options.genre)[1] + ' · 第' + (layer + 1) + '层';
      row.push(id);
      board.nodes[id] = node(id, layer, type, title);
      if (last) board.endingNodeIds.push(id);
    }
    for (const from of previous) {
      row.forEach((to, col) => board.edges.push({
        ...edge(from, to, flavors[col % flavors.length]),
        actionTitle: board.nodes[to].title,
        actionPrompt: '我想去看看' + board.nodes[to].title + '。',
      }));
    }
    previous = row;
  }
  return createDirector(() => ctx, settings, async () => board).start(options, signal);
}
drawChat();
const app = mount({
  context: () => ctx,
  director: { start: startChapter, decide, settleReply },
  connectionTest: async () => {},
  loadModels: async () => ['demo-chat', 'demo-reasoning'],
});
$('#extensionsMenu').addEventListener('click', (event) => {
  event.currentTarget.parentElement.open = false;
});
function status() {
  const b = foldBoardState(chat);
  $('#sg-action-status').textContent =
    '裁判调用 ' +
    calls +
    ' 次 · ' +
    (b?.nodes[b.currentNodeId]?.title ?? '无副本') +
    (b?.status === 'completed' ? ' · 本章通关' : '');
}
function draw() {
  drawChat();
  app.render();
  status();
}
async function generate(type = 'normal') {
  if (busy) return;
  if (type !== 'normal' && (chat.length < 3 || chat.at(-1).is_user)) return;
  const input = $('#send_textarea');
  if (type === 'normal' && !input.value.trim()) return;
  busy = true;
  try {
    if (type === 'normal') {
      chat.push({ is_user: true, name: '玩家', mes: input.value });
      input.value = '';
    }
    if (type === 'regenerate') chat.pop();
    if (type === 'swipe') {
      const m = chat.at(-1);
      m.swipe_id++;
      m.swipe_info[m.swipe_id] = {};
    }
    await emit('GENERATION_STARTED', type, {}, false);
    draw();
    await globalThis.storyGridInterceptor(chat, 8192, () => {}, type);
    const reply =
      type === 'swipe' ? chat.at(-1) : { name: '叙事者', swipe_id: 0, swipe_info: [{}] };
    reply.mes = prompt ? '潮声渐近，眼前的局势有了回应。' : '雾色未散，交谈继续。';
    if (prompt.split('\n').includes('休整格 · 潮汐驿站')) {
      reply.mes =
        reply.swipe_id % 2 === 0
          ? '驿站的火刚升起来，老船长从航海日志下摸出一把铜钥匙。你接过铜钥匙，他低声说：“趁退潮去，沉船的暗舱还开得了。”'
          : '驿站炉边只剩一本合拢的航海日志。老船长一夜未归，你在窗前等到了退潮。';
    }
    if (type !== 'swipe') chat.push(reply);
    await emit('MESSAGE_RECEIVED', chat.length - 1, type);
    await emit('GENERATION_ENDED');
    draw();
  } finally {
    busy = false;
  }
}
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  void generate();
});
$('#sg-swipe').onclick = () => generate('swipe');
$('#sg-regen').onclick = () => generate('regenerate');
$('#sg-delete').onclick = async () => {
  if (!busy && chat.length > 1) {
    chat.pop();
    await emit('MESSAGE_DELETED');
    draw();
  }
};
$('#sg-reset').onclick = async () => {
  if (busy) return;
  initial();
  await emit('CHAT_CHANGED');
  draw();
};
$('#sg-theme').onclick = () => {
  const dark = document.body.dataset.dark !== 'true';
  document.body.dataset.dark = dark;
  document.body.style.setProperty('--SmartThemeBodyColor', dark ? '#e4e6df' : '#283d35');
  document.body.style.setProperty('--SmartThemeBlurTintColor', dark ? '#242e29' : '#faf8ef');
};
$('#sg-loading').remove();
draw();
