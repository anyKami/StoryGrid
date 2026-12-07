export const TYPES = {
  story: ['💬', '剧情格', '#9784b8', '聚焦人物交锋、核心信息揭露与立场碰撞，让主线产生明确变化。'],
  crisis: ['⚔️', '危机格', '#d47c72', '展现真实危险与敌方压迫力，充分展开冲突，化险须有代价。'],
  explore: [
    '🔍',
    '探索格',
    '#79a1c7',
    '用环境细节推动搜查与异常发现，至少给出一项可利用的新情报或互动点。',
  ],
  boon: ['🎁', '奇遇格', '#d5ab67', '呈现意外收获、盟友、道具或捷径，给出清晰回报和相称的权衡。'],
  rest: ['⛺', '休整格', '#80aa91', '放慢节奏，写队友互动、情绪消化与状态整备，禁止空降战斗。'],
  mystery: ['❓', '未知格', '#a593bb', '随入场线索逐步揭示真实局面，兑现悬念。'],
  wildcard: ['⚡', '奇招格', '#c79859', '尊重并放大玩家的创意破局方式，让行动产生可信的后果。'],
  ending: ['👑', '终点格', '#caac60', '回收伏笔、世界标记与错失代价，写出高潮并落定本章结局。'],
};
export const FLAVORS = {
  aggressive: '强攻',
  stealth: '潜行',
  safe: '稳妥',
  story: '剧情',
  hidden: '隐藏',
};
export const LENGTHS = {
  brief: '精炼 800+',
  full: '饱满 1500+',
  epic: '史诗 2500+',
  custom: '按自定义篇幅说明',
};
export const LAYER_OPTIONS = { 0: 'AI 决定（5–8 层）', 4: '4 层', 5: '5 层', 6: '6 层', 7: '7 层', 8: '8 层' };
export const DEFAULTS = {
  enabled: true,
  floatingMap: true,
  actionMode: 'send',
  postTurn: true,
  mode: 'main',
  profile: '',
  url: '',
  key: '',
  model: '',
  temperature: 0.5,
  timeout: 60,
  tokens: 0,
  length: 'full',
  notes: '',
  templates: {},
  layers: 0,
  endings: 0,
  character: true,
  lore: true,
  recent: 12,
  chars: 30000,
};
export function check(ok, message) {
  if (!ok) throw new Error(message);
}
export function object(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
export function string(v) {
  return typeof v === 'string' && Boolean(v.trim());
}
// Call only on a private copy of model output. Never coerce required values.
export function dropBlank(v, optional) {
  if (!object(v)) return;
  for (const key of optional) {
    if (v[key] === null || (typeof v[key] === 'string' && !v[key].trim())) delete v[key];
  }
}
export function copyModelObject(raw) {
  check(object(raw), '需要 JSON 对象');
  const copy = structuredClone(raw);
  delete copy.reasoning;
  delete copy.comment;
  return copy;
}
export function id(v) {
  return (
    typeof v === 'string' &&
    /^[\p{L}\p{N}_-]{1,100}$/u.test(v) &&
    !(v in Object.prototype) &&
    v !== 'prototype'
  );
}
export function fields(v, required, optional = []) {
  check(
    object(v) &&
      required.every((k) => Object.hasOwn(v, k)) &&
      Object.keys(v).every((k) => required.includes(k) || optional.includes(k)),
    'JSON 字段缺失或含未知字段：' + required.join('、'),
  );
}
export function anchors(v) {
  check(
    Array.isArray(v) &&
      v.length === 3 &&
      ['stage', 'goal', 'bottleneck'].every((k) => v.some((a) => a?.id === k)),
    '必须包含三种世界锚点',
  );
  for (const a of v) {
    fields(a, ['id', 'label', 'description']);
    check(string(a.label) && string(a.description), '锚点说明为空');
  }
}
export function flags(v) {
  check(Array.isArray(v) && new Set(v.map((f) => f?.id)).size === v.length, '标记列表无效');
  for (const f of v) {
    fields(f, ['id', 'kind', 'text']);
    check(
      id(f.id) && string(f.text) && ['state', 'cost', 'clue', 'hidden_key'].includes(f.kind),
      '世界标记无效',
    );
  }
}
