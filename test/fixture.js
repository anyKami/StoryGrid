import { transition, settleBoard } from '../src/transitions.js';

export function openingFacts(board) {
  const choices = board.edges.filter(e => e.from === board.currentNodeId)
    .map(({ id, actionTitle, actionPrompt }) => ({ id, actionTitle, actionPrompt }));
  return { flags: [], recap: '开篇已经演出', details: [], choices };
}

export function afterOpening(board) {
  return settleBoard(transition(board, verdict('stay')), openingFacts(board));
}

export const detail = (id) => ({
  id,
  title: '场景' + id,
  situation: '港口的局面发生变化。',
  script: '剧本：' + id,
  goal: '局势落定',
  foreshadowHook: '声响' + id,
});
export const node = (id, layer, type, title, col = 2) => ({
  ...detail(id),
  id,
  layer,
  col,
  type,
  title,
  situation: '港口雾气渐浓。',
});
export const edge = (from, to, flavor = 'story') => ({
  id: from + '_' + to,
  from,
  to,
  flavor,
  actionTitle: '前往' + to,
  actionPrompt: '我朝' + to + '的方向前进。',
});
export const endingOutcome = () => ({
  tone: 'bittersweet',
  summary: '海灯重亮，但错过了末班渡船。',
  payoffs: ['修好的航灯照出了安全水道。', '渡船已离岸，众人只能留在封锁区。'],
  aftermath: '未追回走私船的账本。',
});
export const audit = { stage: true, goal: true, bottleneck: true };
export const verdict = (route, more = {}) => ({
  route,
  audit: { ...audit },
  flags: [],
  details: [],
  choices: [],
  ...more,
});
export function fixture() {
  const ns = [
    node('dock', 0, 'story', '雾港来信'),
    node('watch', 1, 'crisis', '钟楼守卫', 2),
    node('ferry', 1, 'mystery', '蒙面渡客', 3),
    node('gate', 2, 'explore', '旧闸门'),
    node('inn', 2, 'rest', '潮汐驿站', 4),
    node('beacon', 3, 'ending', '点亮海灯'),
    node('path', 1, 'story', '悬崖小路', 0),
    node('ridge', 2, 'crisis', '风口', 0),
    node('west', 3, 'ending', '西岸', 0),
    node('cove', 3, 'ending', '沉船密约', 4),
  ];
  ns.at(-1).hiddenEnding = true;
  const es = [
    edge('dock', 'watch', 'aggressive'),
    edge('dock', 'ferry', 'stealth'),
    edge('dock', 'path'), edge('path', 'ridge'), edge('ridge', 'west'),
    edge('watch', 'gate', 'safe'),
    edge('ferry', 'gate'),
    edge('ferry', 'inn', 'safe'),
    edge('gate', 'beacon'),
    edge('inn', 'beacon'),
    { ...edge('inn', 'cove', 'hidden'), conditionFlag: 'key' },
  ];
  Object.assign(es[0], {
    actionTitle: '叩响钟楼',
    actionPrompt: '我走上石阶，向守卫出示封着火漆的信。',
    opportunityCost: '渡船会在交涉时离岸。',
  });
  Object.assign(es[1], {
    actionTitle: '随雾登舟',
    actionPrompt: '我收好信件，踏上隐入雾中的小舟。',
  });
  return {
    id: 'harbor', genre: 'adventure', maxPerLayer: 5,
    title: '雾港来信',
    premise: '最后一班渡船即将离岸。一封无名来信指向熄灭多年的海灯。',
    anchors: ['stage', 'goal', 'bottleneck'].map((id, i) => ({
      id,
      label: ['舞台', '目标', '必经局面'][i],
      description: ['潮雾封港', '查明海灯熄灭之谜', '穿过港区封锁'][i],
    })),
    flags: [],
    nodes: Object.fromEntries(ns.map((n) => [n.id, n])),
    edges: es,
    currentNodeId: 'dock',
    endingNodeIds: ['west', 'beacon', 'cove'],
  };
}
export const advance = () =>
  verdict('align', { target: 'watch', recap: '在雾港收到密信。', details: [detail('gate')] });
export function wild() {
  return verdict('wildcard', {
    node: node('cart', 1, 'wildcard', '酒车混城'),
    links: [edge('cart', 'gate')],
    recap: '借酒车通过封锁。',
    details: ['cart', 'gate'].map(detail),
  });
}
export function replan(parent = 'dock', layer = 0) {
  return verdict('replan', {
    audit: { ...audit, stage: false },
    recap: '旧港沉没，众人撤离。',
    replacement: {
      nodes: [
        node('sea', layer + 1, 'crisis', '弃港出海', 1),
        node('shore', layer + 1, 'explore', '沿岸寻路', 3),
        node('boat', layer + 2, 'story', '小舟', 1),
        node('trail', layer + 2, 'story', '小径', 3),
        node('isle', layer + 3, 'ending', '岛上新居', 0),
        node('town', layer + 3, 'ending', '沿岸市镇', 4),
      ],
      edges: [edge(parent, 'sea'), edge(parent, 'shore'), edge('sea', 'boat'),
        edge('shore', 'trail'), edge('boat', 'isle'), edge('trail', 'town')],
      anchors: fixture().anchors.map((a) => ({ ...a, description: '海上局面' + a.label })),
      endingNodeIds: ['isle', 'town'],
    },
  });
}

export function mainConnection(reply) {
  return {
    mainApi: 'openai',
    chatCompletionSettings: { stream_openai: true },
    getChatCompletionModel: () => 'fixture',
    substituteParams: text => text,
    ChatCompletionService: {
      presetToGeneratePayload: async (settings, overrides, request) => ({
        ...request, stream: request.stream ?? overrides.stream_openai ?? settings.stream_openai,
        max_tokens: overrides.openai_max_tokens ?? settings.openai_max_tokens,
      }),
      sendRequest: async (payload, extract, signal) => {
        if (payload.stream) return async function* () {};
        return { content: await reply(payload.messages[0].content, payload, signal) };
      },
    },
  };
}
