import { mount } from '../index.js';
import { append, foldBoardState } from '../src/state.js';
import { routes, outgoing, reachable } from '../src/board.js';
import { createDirector, fillSkeleton, isFastRoute } from '../src/director.js';
import { generateChapterSkeleton } from '../src/mapgen.js';
import { verdict } from './fixture.js';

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
  getWorldInfoNames: () => ['雾港人物志'],
  loadWorldInfo: async name => name === '雾港人物志' ? { entries: [
    { comment: '灯塔看守 · 阿澜', key: ['阿澜', '小澜'], content: '熟悉港口的潮汐，常在傍晚巡视栈桥。' },
    { comment: '邮差', key: ['林舟'], content: '负责递送渡口两岸的信件。' },
  ] } : null,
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
const anchors = [
  { id: 'stage', label: '舞台', description: '潮雾封港，末班渡船尚未离岸。' },
  { id: 'goal', label: '目标', description: '查明海灯熄灭之谜。' },
  { id: 'bottleneck', label: '必经局面', description: '在涨潮之前穿过港区封锁。' },
];
const names = {
  story: ['雾港来信', '潮声密谈', '旧船契'],
  crisis: ['钟楼守卫', '拦海铁索', '追灯人'],
  explore: ['旧闸门', '潮间石道', '钟匠铺'],
  mystery: ['蒙面渡客', '暗门来客', '盐仓低语'],
  rest: ['潮汐驿站', '避风船坞', '海堤茶棚'],
  boon: ['摆渡人的礼物', '黄铜罗盘', '领航灯'],
};
function story(n, endingIds) {
  let title;
  if (n.type === 'ending') {
    title = n.hiddenEnding ? '沉船密约' : ['点亮海灯', '破雾归航', '驶向外海', '重开北航线'][endingIds.indexOf(n.id)];
  } else if (n.type === 'coop') title = (n.coop?.characterName ?? '同行者') + '的邀约';
  else if (n.type === 'wildcard') title = '借潮偷渡';
  else if (n.layer === 0) title = '雾港来信';
  else title = names[n.type][(n.layer + n.col) % 3];
  const situation = title + '近在眼前，雾中的铃声逐渐清晰。';
  return {
    title, situation,
    script: '以' + title + '为中心，写出潮水上涨前的一次交涉。',
    goal: '辨认下一段安全的航路。',
    foreshadowHook: '一盏蓝色领航灯忽明忽暗。',
  };
}
function action(n, endingIds) {
  const title = story(n, endingIds).title;
  const flavor = n.hiddenEnding ? 'hidden' : ({
    crisis: 'aggressive', explore: 'stealth', rest: 'safe', boon: 'safe',
  }[n.type] ?? 'story');
  const concealed = n.type === 'mystery' || n.hiddenEnding;
  return {
    flavor,
    actionTitle: concealed ? '追寻雾中灯影' : '前往' + title,
    actionPrompt: concealed ? '我循着雾里一盏孤灯，探查岸边的动静。' : '我沿着潮痕前往' + title + '。',
    opportunityCost: ({
      aggressive: '钟声会暴露行踪。', stealth: '绕行可能错过渡船。', safe: '等候期间潮水将上涨。',
    }[flavor] ?? '潮水会淹没另一条小径。'),
  };
}
function writingFor(skeleton, includeRoot) {
  const list = Object.values(skeleton.nodes);
  const near = skeleton.edges.filter(e => e.from === skeleton.currentNodeId);
  const visible = new Set(near.map(e => e.to));
  if (includeRoot) visible.add(skeleton.currentNodeId);
  const nodes = {}, choices = {};
  for (const n of list) {
    if (!visible.has(n.id) && n.type !== 'ending') continue;
    const content = story(n, skeleton.endingNodeIds);
    if (n.type === 'ending') {
      nodes[n.id] = { title: content.title, situation: content.situation };
      if (n.hiddenEnding) nodes[n.id].unlockHint = '留意正文中出现的铜钥匙。';
    } else nodes[n.id] = content;
  }
  for (const e of near) choices[e.id] = action(list.find(n => n.id === e.to), skeleton.endingNodeIds);
  return { nodes, choices };
}
const harborBeats = [
  { kind: '刺激', title: '日志下的铜钥匙', when: '有人愿意透露旧航线的消息', event: '一把旧钥匙让失踪多年的沉船有了线索。' },
  { kind: '困难', title: '潮水封路', when: '一行人设法离港', event: '潮水淹过堤岸，得在绕行和求助之间取舍。' },
  { kind: '刺激', title: '雾中的回声', when: '岸上传出信号', event: '失联已久的船只从雾中回应。' },
  { kind: '高潮', title: '最后一盏灯', when: '发现两艘船偏离航线', event: '两艘船都在求助，仅存的灯油该交给谁？' },
];
async function rewriteBeats(board, signal) {
  calls++;
  await new Promise(resolve => setTimeout(resolve, 400));
  signal.throwIfAborted();
  return board.chapterPlan.beats.filter(p => !p.result).map((p, i) => ({
    ...p, title: '潮汐之变 · ' + (i + 1), when: '改走沿岸小径', event: '堤岸上的守灯人传来消息。' + p.event,
  }));
}
function demoBoard() {
  const map = generateChapterSkeleton({
    layers: 8, width: Number($('#sg-width').value), endings: Number($('#sg-endings').value),
    includeHidden: true, seed: 8217,
  });
  return {
    id: 'harbor_demo', title: '雾港来信', genre: 'adventure', flags: [], anchors,
    chapterPlan: {
      acts: [
        {from:1,to:2,goal:'寻找登船的机会',turn:'意外的线索'},
        {from:3,to:5,goal:'追查海灯熄灭的原因',turn:'潮水改变了计划'},
        {from:6,to:8,goal:'决定如何接引归船',turn:'灯油将尽'},
      ],
      beats: harborBeats.map((p, i) => ({ ...p, id: 'p' + (i + 1) })),
    },
    premise: '最后一班渡船即将离岸。一封无名来信指向熄灭多年的海灯。',
    currentNodeId: map.currentNodeId, maxPerLayer: map.maxPerLayer,
    ...fillSkeleton(map, writingFor(map, true), 'adventure'),
  };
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
  return [...new Set(ids)].map(id => ({ id, ...story(b.nodes[id], b.endingNodeIds) }));
}
function choicesFor(b, edges) {
  return edges.map(e => {
    const { flavor, ...choice } = action(b.nodes[e.to], b.endingNodeIds);
    return { id: e.id, ...choice };
  });
}
function promptSkeleton(prompt, prefix) {
  const line = prompt.split('\n').find(line => line.startsWith(prefix));
  return JSON.parse(line.slice(prefix.length));
}
function decide(b, input, selected, refresh = false, signal) {
  const chosen = selected ? 'align' : $('#sg-preview-route').value,
    old = b.nodes[b.currentNodeId],
    options = routes(b);
  const common = { recap: '穿过' + old.title + '，局势有了新的变化。', entryModifier: input };
  if (old.coop?.status === 'active') return verdict('stay');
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
      flags: [{ id: 'clue', text: '听到了三短一长的钟声。', kind: 'clue' }],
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
    const key = 'boat' + ++sequence;
    const node = { id: key, layer: old.layer + 1, type: 'wildcard', title: '借潮偷渡', situation: '趁涨潮借用一艘平底船。' };
    const targets = next.filter(k => !b.nodes[k].hiddenEnding);
    return verdict('wildcard', {
      ...common, node,
      links: targets.map(k => ({ id: key + '_' + k, from: key, to: k, ...action(b.nodes[k], b.endingNodeIds) })),
      details: [{ id: key, ...story(node, b.endingNodeIds) }, ...detailsFor(b, targets)],
    });
  }
  if (chosen === 'replan') {
    const writer = createDirector(() => ctx, () => ctx.extensionSettings.storyGrid, async (_ctx, _settings, request) => {
      const map = promptSkeleton(request, '重绘候选：');
      return {
        route: 'replan', audit: { stage: false, goal: true, bottleneck: false },
        recap: '风暴淹没港区，航道已改。', flags: [],
        replacement: {
          anchors: b.anchors.map(a => ({ ...a, description: '风暴后的港区 · ' + a.label })),
          ...writingFor(map, false),
        },
      };
    });
    return writer.decide(b, input, selected, false, signal);
  }
  const targetNode = b.nodes[target];
  const selectedRoute = chosen === 'align' ? (selected ?? options[0]) : null;
  const costs = b.flags.filter(f => f.kind === 'cost').map(f => f.text);
  if (selectedRoute?.opportunityCost) costs.push(selectedRoute.opportunityCost);
  const payoff = b.flags.find(f => f.kind === 'hidden_key')?.text ??
    '众人循着早先辨认出的航路越过封锁。';
  const outcome = targetNode.type === 'ending' ? {
    tone: costs.length === 0 ? 'complete' : costs.length < 3 ? 'bittersweet' : 'turbulent',
    summary: costs.length ? '雾港的危机暂时平息，但来时付出的代价改变了归途。' : '众人借着重亮的海灯平安抵岸。',
    payoffs: [payoff, ...costs.slice(0, 2).map(cost => '抵岸时仍需面对这个后果：' + cost)],
    aftermath: '远岸有人在寻找雾港的领航灯。',
  } : null;
  return verdict(chosen, {
    ...common,
    target,
    ...(outcome && { outcome }),
    details: detailsFor(b, [target, ...outgoing(b, target).map((e) => e.to)]),
    choices: choicesFor(b, outgoing(b, target)),
    ...(selected ? { edgeId: selected.id } : {}),
  });
}
async function prepareCoopCapsule(character, { turns = 3, played = 0, currentCapsule, extra }, signal) {
  signal?.throwIfAborted();
  calls++;
  const beats = turns === 2 ? ['在灯塔碰面，询问分工。', '共同守灯，约定下次再会。'] :
    ['在灯塔碰面。', '潮水上涨，讨论谁要留在岸上。', '共同守灯，约定下次再会。'];
  if (currentCapsule) return { ...currentCapsule, beatPlan: beats.map((beat, i) =>
    i < played ? currentCapsule.beatPlan[i] : [extra, beat].filter(Boolean).join(' ')) };
  return {
    title: character.name + '与最后一盏灯', form: '合作守灯', coreIssue: '如何分工',
    growthGoal: '学会彼此信任', promptDirection: '让玩家亲自回应守灯的邀约。',
    boonIdea: '夜航信号', beatPlan: beats, requiresRelationship: character.pendingTargetRank === character.rankPlan - 1 };
}
function previewAffinity(coop, text) {
  return Object.values(coop?.characters ?? {}).filter(p => [p.name, ...p.aliases].some(name => text.includes(name)))
    .map(p => ({ id: p.id, delta: 5, reason: '演练中提及同行角色' }));
}
async function planCoop(options, input, signal) {
  const actor = options.candidates.find(c => [c.name, ...c.aliases].some(name => input.includes(name)));
  if (!actor) return null;
  return { ...await prepareCoopCapsule(actor, options, signal), characterId: actor.id };
}
function previewInteraction(coop, text, opening) {
  return { coopAffinity: previewAffinity(coop, text), ...(opening && { coopOpened: text.includes(opening.characterName) }) };
}
async function settleIdle(coop, text, signal, { playerInput = '', opening } = {}) {
  signal?.throwIfAborted();
  calls++;
  return previewInteraction(coop, playerInput + text, opening);
}
async function settleReply(board, replyText, signal, coop, { playerInput = '', opening } = {}) {
  calls++;
  await new Promise((resolve) => setTimeout(resolve, 220));
  signal?.throwIfAborted();
  const condition = board.edges.find(e => e.conditionFlag)?.conditionFlag;
  const found = condition && replyText.includes('你接过铜钥匙');
  const flags = found && !board.flags.some(f => f.id === condition)
    ? [{ id: condition, kind: 'hidden_key', text: '得到了能开启暗舱的铜钥匙。' }] : [];
  const result = { flags, recap: replyText, ...previewInteraction(coop, playerInput + replyText, opening) };
  if (replyText.includes('你接过铜钥匙') && board.chapterPlan?.beats?.[0]?.title === harborBeats[0].title)
    result.beatReview = { hits:[{ id:'p1', quote:'你接过铜钥匙', result:'老船长交出了铜钥匙，指明了退潮时机。' }] };
  if (board.pendingRoutes) {
    const exits = outgoing(board);
    result.details = detailsFor(board, exits.map(e => e.to).filter(id => board.nodes[id].type !== 'mystery'));
    result.choices = choicesFor(board, exits);
  }
  const event = board.nodes[board.currentNodeId]?.coop;
  if (event?.status === 'active') {
    const completed = event.turnsPlayed + 1 >= event.totalTurns &&
      (!event.requiresRelationship || Boolean(event.confirmedRelationship));
    result.coopEvent = { progressed: true, completed, ...(completed && {
      summary: { choice: playerInput || '共同守灯', result: '航灯点亮，夜船入港。', change: '学会互相托付。',
        openHooks: [], resolvedHooks: ['灯塔的约定'] }, boon: '夜航信号',
    }) };
  }
  return result;
}
async function recommend({ baseGenre, avoidTitles = [] }, signal) {
  signal?.throwIfAborted();
  calls++;
  const continuations = [
    ['码头来了一封信', '晨雾还未散尽，渡船上的旧相识递来一封没有署名的信，想请你在船开前听完一件往事。'],
    ['北岸灯下再会', '前几日还空着的栈桥挂起了新灯，等待渡船的人里有张熟面孔，隔着水朝你挥了挥手。'],
  ];
  const alternatives = {
    intrigue: [
      ['航线尚未画定', '两家船行同时在船坞贴出招募告示，条件写得都很诚恳，码头工人却迟迟不肯应声。'],
      ['换班前的议事桌', '有人在港务厅外摆出一排椅子，船主、渡工和摆摊人都收到请帖，唯独没有人说要谈什么。'],
      ['灯油的价码', '岛上灯塔只剩三夜的灯油，愿意送油的商会却要求今后独占沿岸仓库。'],
    ],
    mystery: [
      ['无人登记的渡船', '第一班渡船系着陌生的绳结，登记簿上却找不到它的名字。船夫说，昨夜有人替他换过班。'],
      ['退潮后的脚印', '石阶下露出两串方向相反的脚印，旧渡船仍拴在原处。看潮人坐在灯边，等你问起昨夜。'],
      ['隔河回信', '一封寄到废弃邮站的回信，竟用了明年才会启用的新邮戳。'],
    ],
    growth: [
      ['试掌第一班渡船', '老船夫把掌舵的位置空了出来，让你趁风浪将歇带客人渡河，自己则拎着水壶坐到船尾。'],
      ['绳结学徒的晨练', '学徒们在栈桥下练习赶潮靠岸，有人悄悄让出一个位置，邀你试试用同一条缆绳稳住两艘船。'],
    ],
  };
  const result = avoidTitles.length ? Object.entries(alternatives) : [[baseGenre, continuations], ...Object.entries(alternatives)
    .filter(([genre]) => genre !== baseGenre).slice(0, 2)];
  return result.map(([genre, options], i) => {
    const pick = options.find(([title]) => !avoidTitles.includes(title));
    if (!pick) throw new Error('预览示例已用完，可翻页查看已有推荐。');
    const [title, summary] = pick;
    return { genre, title, summary, continued: !avoidTitles.length && i === 0 };
  });
}
async function startChapter(options, signal) {
  const writer = createDirector(() => ctx, () => ctx.extensionSettings.storyGrid, async (_ctx, _settings, request) => {
    calls++;
    const map = promptSkeleton(request, '开局骨架：');
    const carry = options.carryOver && promptSkeleton(request, '跨章遗留：');
    const lingering = carry && (carry.aftermath || carry.unresolvedCosts[0]);
    const opening = options.direction?.summary || '海雾正在聚拢，码头外传来了新的求救信号。';
    return {
      title: options.direction?.title || options.theme?.trim() || '潮路新章',
      premise: carry ? carry.endingTitle + '之后，' + (lingering || carry.summary) + opening : opening,
      anchors: lingering ? anchors.map(a => a.id === 'bottleneck' ? { ...a, description: lingering } : a) : anchors,
      beats: harborBeats, ...writingFor(map, true),
    };
  });
  return writer.start(options, signal);
}
drawChat();
const app = mount({
  context: () => ctx,
  director: { start: startChapter, decide, settleReply, recommend, prepareCoopCapsule, planCoop, settleIdle, rewriteBeats,
    localTurn: createDirector(() => ctx, () => ctx.extensionSettings.storyGrid).localTurn },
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
    let cancelled = false;
    await globalThis.storyGridInterceptor(chat, 8192, () => { cancelled = true; }, type);
    if (cancelled) {
      if (type === 'normal' && chat.at(-1)?.is_user) {
        const draft = chat.pop().mes;
        if (!input.value) input.value = draft;
      }
      await emit('GENERATION_ENDED');
      draw();
      return;
    }
    const reply =
      type === 'swipe' ? chat.at(-1) : { name: '叙事者', swipe_id: 0, swipe_info: [{}] };
    reply.mes = prompt ? '潮声渐近，眼前的局势有了回应。' : '雾色未散，交谈继续。';
    if (prompt && chat.filter(m => m.is_user).length === 1) {
      reply.mes =
        reply.swipe_id % 2 === 0
          ? '驿站的火刚升起来，老船长从航海日志下摸出一把铜钥匙。你接过铜钥匙，他低声说：“趁退潮去，沉船的暗舱还开得了。”'
          : '驿站炉边只剩一本合拢的航海日志。老船长一夜未归，你在窗前等到了退潮。';
    }
    const actor = prompt.match(/【本楼羁绊首轮 · (.*?) · Rank /)?.[1];
    if (actor) reply.mes = '海风吹得灯焰一偏，' + actor + '用手护住灯罩，把一直贴身收着的钥匙递给你。“今晚的灯，咱俩一起守，好吗？”';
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
$('#sg-open-map').onclick = () => $('#sg-floating-pill').click();
$('#sg-loading').remove();
draw();
