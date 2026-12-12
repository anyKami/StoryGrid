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
  coop: ['💎', '羁绊格', '#d484a6', '展开角色专属羁绊事件，在当前副本的真实舞台里推进人物成长与情感互动，达成后兑现羁绊升阶并反哺本章局势。'],
  ending: ['👑', '终点格', '#caac60', '回收伏笔与世界标记，兑现积累的真实代价，写出高潮并落定本章结局。'],
};
export const OUTCOMES = {
  complete: ['🌟', '完满收束'],
  bittersweet: ['⚖️', '带憾收束'],
  turbulent: ['🔥', '险变收束'],
};
export function getOutcomeMeta(tone) {
  return Object.hasOwn(OUTCOMES, tone) ? OUTCOMES[tone] : undefined;
}

export const FLAVORS = {
  aggressive: '强攻',
  stealth: '潜行',
  safe: '稳妥',
  story: '剧情',
  hidden: '隐藏',
};
const chapterEnding = '👑 终点格只承接当前章节的阶段高潮与阶段收束，不是整部故事的大结局，须自然保留后续新章节的延展空间。';

// Dynamic nodes supply an icon, a name and a director instruction. Colors and
// the three shared landmarks always come from the stable protocol in TYPES.
export const GENRES = {
  adventure: {
    id: 'adventure', name: '🗡️ 冒险探索',
    rule: '围绕冒险探索、潜行侦查与险境对抗展开，让发现与抉择带来真实后果。',
    nodes: {}, flavors: FLAVORS, ending: TYPES.ending[3],
  },
  romance: {
    id: 'romance', name: '💕 情感恋爱',
    rule: '聚焦暧昧拉扯、误会、吃醋、观念分歧、现实小阻力与真诚和解。严禁无端加入暴力血斗、强行黑化或脱离当前世界观的突兀元素。',
    nodes: {
      story: ['💞', '升温格', '写一次关键交心、关系推进或态度转变，让两人的距离产生实质变化。'],
      crisis: ['💔', '摩擦格', '展开误会、吃醋、观念碰撞、冷战或现实阻力，写足情绪拉扯。缓和须有真诚回应，严禁无端暴力冲突。'],
      explore: ['💌', '试探格', '借生活细节、闲聊或旧物摸清对方心意与顾虑，至少揭示一项新的情感信息。'],
      boon: ['✨', '心动格', '写意外独处、浪漫偶遇或贴心惊喜，让好感升温有迹可循。'],
      rest: ['☕', '甜蜜格', '放慢节奏，展开轻松约会、日常拌嘴、温柔陪伴或情绪安抚，禁止空降狗血矛盾。'],
    },
    flavors: { aggressive: '直球', stealth: '婉转', safe: '温柔', story: '顺势', hidden: '隐藏' },
    ending: '回收情感伏笔和小误会，让关系前进一小步或留下一段难忘回忆。玩家未主动推进时，严禁强行告白、定终生或完结整部故事。',
  },
  mystery: {
    id: 'mystery', name: '🔎 悬疑推理',
    rule: '围绕搜集线索、比对证言、心理博弈与疑点反转营造悬疑压迫感，避免沦为无脑正面肉搏。',
    nodes: {
      story: ['💬', '进展格', '让证言或关键事实推动案情，指出一处可供核对的矛盾。'],
      crisis: ['⚠️', '险情格', '以证据流失、证人动摇或时间压力制造险情，给出可信的应对代价。'],
      explore: ['🔍', '勘查格', '勘查现场或核对证词，交付一条玩家能自行验证的线索。'],
      boon: ['🗂️', '突破格', '让已有线索相互印证，形成能推进调查的新突破。'],
      rest: ['🕯️', '复盘格', '整理时间线，区分证实的事实、仍待验证的推断和下一步疑问。'],
    },
    flavors: { aggressive: '质询', stealth: '暗查', safe: '慎行', story: '顺势', hidden: '隐藏' },
    ending: '用已铺设的证据解释本章核心疑点，留下值得追问的线索。',
  },
  daily: {
    id: 'daily', name: '🌿 轻松日常',
    rule: '主打贴合当前世界观的日常趣事、生活小麻烦与乌龙插曲，保持轻松治愈。严禁血腥暴力、恶意黑化与沉重死斗。',
    nodes: {
      story: ['💬', '互动格', '用一次具体的生活互动推进人物相处，给小事一个新变化。'],
      crisis: ['🌀', '乌龙格', '写一个有来由的小误会或忙中出错，让人物能一起收拾局面。'],
      explore: ['🔎', '闲逛格', '从熟悉街角或生活细节中发现新去处、小爱好或新话题。'],
      boon: ['🎁', '小确幸格', '给出贴近日常的小幸运，让人物享受一份具体可感的收获。'],
      rest: ['☕', '惬意格', '描写闲坐、做饭或片刻陪伴，让人物自然放松下来。'],
    },
    flavors: { aggressive: '热络', stealth: '机灵', safe: '佛系', story: '顺势', hidden: '隐藏' },
    ending: '让本章的小事得到温暖的回应，给往后的普通日子留下期待。',
  },
  intrigue: {
    id: 'intrigue', name: '🏛️ 权谋博弈',
    rule: '侧重利益交换、舆论攻防、派系周旋、借力打力与局势洗牌，减少脱离当前逻辑的纯武力硬刚。',
    nodes: {
      story: ['💬', '交锋格', '让谈判双方亮出部分立场或筹码，推动利益关系发生变化。'],
      crisis: ['⚖️', '博弈格', '制造资源、声誉或派系压力，让各方在可见代价间取舍。'],
      explore: ['🕵️', '打探格', '通过人脉与消息比对摸清对手动机，交付可利用的情报。'],
      boon: ['🤝', '结盟格', '以具体利益交换达成协作，说明盟友承诺与附带条件。'],
      rest: ['🍵', '筹谋格', '清点筹码、梳理派系与各自底线，为下一轮周旋留出余地。'],
    },
    flavors: { aggressive: '施压', stealth: '暗度', safe: '观望', story: '顺势', hidden: '隐藏' },
    ending: '兑现本章谈判与布局的后果，交代新的利益格局和后续变数。',
  },
  angst: {
    id: 'angst', name: '🥀 虐恋纠葛',
    rule: '聚焦高张力情感拉扯、隐忍误解、身份或立场对立、嫉妒占有、背叛与痛后救赎，重在细腻刻画内心挣扎与情绪刺痛，不把冲突简化为无脑打斗。',
    nodes: {
      story: ['💔', '摊牌格', '揭开压抑已久的心结、旧事或立场裂痕，让人物关系发生不可逆的触动。'],
      crisis: ['🌧️', '撕扯格', '将误会、信任动摇、身份对立或被迫抉择推向高潮，每次逼近或退让都带着情绪刺痛。'],
      explore: ['🗝️', '溯源格', '从旧物、旁人证词或隐秘细节中拼出对方藏起的真心与苦衷。'],
      boon: ['🌙', '破冰格', '在紧绷间隙给出一次短暂坦诚、失控护短或心软靠近，让裂痕透进微光。'],
      rest: ['🍷', '独处格', '放慢脚步，写沉默陪伴、情绪消化或各自暗自思量，沉淀未说出口的在意。'],
    },
    flavors: { aggressive: '逼问', stealth: '试探', safe: '克制', story: '顺势', hidden: '隐藏' },
    ending: '让本章压抑的情绪或旧账迎来一次正面碰撞与阶段落点，留下余痛、执念或重新靠近的契机。',
  },
  thriller: {
    id: 'thriller', name: '🕯️ 惊悚诡谲',
    rule: '聚焦未知异象、心理压迫、步步惊魂的疑云与禁忌试探，贴合当前世界观营造细思极恐的紧张感，重在察觉异常规律与保住冷静，避免沦为无脑硬拼。',
    nodes: {
      story: ['👁️', '异象格', '让诡异异常或反常真相露出一角，动摇人物对当前安全边界的认知。'],
      crisis: ['🩸', '逼近格', '触发禁忌反噬、危险逼近或心理崩溃边缘，脱身与保命必须付出明确代价。'],
      explore: ['🔦', '探秘格', '查验旧记录、反常痕迹或隐秘守则，交付一条可验证的规律或暗线。'],
      boon: ['🧿', '护身格', '找到临时庇护、关键物件或破局空子，同时写明使用限制与隐患。'],
      rest: ['🕯️', '喘息格', '在短暂安全区内复盘异常、安抚惊魂与核对同伴状态，禁止突脸强杀。'],
    },
    flavors: { aggressive: '破禁', stealth: '隐匿', safe: '守规', story: '顺势', hidden: '隐藏' },
    ending: '揭开本章诡谲事件的阶段真相或找到脱身缺口，留下挥之不去的余悸与更深层的疑团。',
  },
  survival: {
    id: 'survival', name: '🔥 绝境求生',
    rule: '聚焦受困突围、极端处境、资源紧缺、险境协作与人性考验，贴合当前世界观展开高压生存博弈，每一次搜寻、救助或撤离都要权衡体力、补给与信任代价。',
    nodes: {
      story: ['🧭', '遭遇格', '遇见新变故、其他受困者或关键转机，迫使人物重新站队或调整求生路线。'],
      crisis: ['🔥', '绝境格', '制造环境恶化、退路封锁、资源见底或内部动摇等生存危机，脱困必须付出真实损耗。'],
      explore: ['🎒', '搜寻格', '勘查周边环境、隐秘通道或可用设施，带回关键物资、出路线索或警示情报。'],
      boon: ['🛡️', '补给格', '找到可靠庇护点、紧缺物资或得力援手，明确收获与随之而来的额外负担。'],
      rest: ['🏕️', '扎营格', '在临时落脚处分配资源、处理疲惫伤势与守夜交心，缓解紧绷情绪。'],
    },
    flavors: { aggressive: '强突', stealth: '避险', safe: '固守', story: '顺势', hidden: '隐藏' },
    ending: '落定本章绝境突围或坚守的阶段去向，清算留下的资源、伤势与同伴羁绊，指向新的落脚点。',
  },
  growth: {
    id: 'growth', name: '🏆 成长试炼',
    rule: '聚焦考核比试、技艺精进、直面心障、逆袭翻盘与赢得认可，贴合当前世界观呈现人物从受挫到蜕变的扎实成长曲线，让每次努力与选择都带来可感知的进步。',
    nodes: {
      story: ['📣', '交手格', '安排正面对决、关键考核或前辈点拨，让人物看清差距并明确突破方向。'],
      crisis: ['⚡', '瓶颈格', '抛出强劲对手、临场失误、质疑压力或心障反扑，迈过这道坎须付出汗水、面子或筹码代价。'],
      explore: ['📖', '研习格', '通过观察对手、请教行家或反复尝试，摸清一条可实际运用的窍门或弱点。'],
      boon: ['🌟', '顿悟格', '迎来状态回暖、灵感突破或意外助力，明确实力、口碑或信心的扎实提升。'],
      rest: ['🍵', '沉淀格', '放慢脚步，写复盘得失、同伴打气或调整心态，为关键一战蓄力。'],
    },
    flavors: { aggressive: '硬拼', stealth: '巧破', safe: '稳扎', story: '顺势', hidden: '隐藏' },
    ending: '迎来本章试炼、考核或目标的阶段揭晓，兑现人物成长、名声或心态蜕变，并开启更高一级的新舞台。',
  },
  custom: {
    id: 'custom', name: '✍️ 自定义题材',
    rule: '按当前角色卡与世界观自然发挥。',
    nodes: {
      story: ['💬', '剧情格', '按本章题材推动人物关系或局势，给出一个明确变化。'],
      crisis: ['⚠️', '冲突格', '从角色目标与现实阻力中展开符合题材的冲突，说明解决它的代价。'],
      explore: ['🔍', '探索格', '通过观察与尝试揭示符合世界观的新信息。'],
      boon: ['🎁', '契机格', '给出符合题材的新机会，明确可得到的回报与取舍。'],
      rest: ['☕', '休整格', '让人物整理经历、平复情绪或为下一步做准备。'],
    },
    flavors: { aggressive: '主动', stealth: '迂回', safe: '稳妥', story: '顺势', hidden: '隐藏' },
    ending: '依据本章题材回应已铺设的伏笔和玩家选择。',
  },
};
export function getGenre(id) {
  check(Object.hasOwn(GENRES, id), '故事类型无效');
  return GENRES[id];
}
export function getNodeMeta(type, genreId) {
  const base = TYPES[type], preset = getGenre(genreId);
  if (type === 'ending') return [base[0], base[1], base[2], preset.ending + chapterEnding];
  const node = preset.nodes[type];
  return node ? [node[0], node[1], base[2], node[2]] : base;
}
export function getFlavorMeta(flavor, genreId) {
  return getGenre(genreId).flavors[flavor];
}
export function getDefaultTemplate(type, genreId) {
  return getNodeMeta(type, genreId)[3];
}
export function resolveTemplate(settings, type, genreId) {
  const { id } = getGenre(genreId);
  const override = settings.genreTemplates?.[id]?.[type];
  return string(override) ? override.trim() : getDefaultTemplate(type, id);
}
export function genreGuidance(id, rule) {
  const preset = getGenre(id);
  const tone = preset.id === 'custom' && string(rule) ? rule.trim() : preset.rule;
  return preset.name + '：' + tone + '\n' + chapterEnding;
}
export const NARRATIVE_MODES = { interactive: '互动小说', balanced: '均衡', detailed: '深度设定' };
export const LENGTHS = {
  brief: '精炼 800+',
  full: '饱满 1500+',
  epic: '史诗 2500+',
  custom: '按自定义篇幅说明',
};
export const MAX_NODES_PER_LAYER = 10;
export const LAYER_RANGES = { short: [4, 7], medium: [7, 10], long: [10, 20] };
export const LAYER_OPTIONS = {
  short: 'AI 短篇（4–7 层）', medium: 'AI 中篇（7–10 层）', long: 'AI 长篇（10–20 层）',
  ...Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i + 4, (i + 4) + ' 层'])),
};
export function normalizeLayers(value) {
  if (Object.hasOwn(LAYER_RANGES, value)) return value;
  const count = Number(value);
  return Number.isInteger(count) && count >= 4 && count <= 20 ? count : 'medium';
}
export const SAVE_VERIFICATION = {
  smart: '智能核对（默认）',
  strict: '严格核对',
  light: '轻量模式',
};

export function shouldVerifySave(mode, critical, strict) {
  return mode !== 'light' && Boolean(critical || (mode === 'strict' && strict));
}

export const DEFAULTS = {
  enabled: true,
  floatingMap: true,
  hideFloatingPill: false,
  actionMode: 'draft',
  postTurn: true,
  repairWriting: false,
  saveVerification: 'smart',
  coopTurns: 3,
  coopAutoSelect: true,
  coopIdleSettlement: false,
  chatPreset: '@oracle',
  mode: 'main',
  profile: '',
  url: '',
  key: '',
  model: '',
  customParams: '',
  temperature: 0.5,
  timeout: 60,
  tokens: 0,
  narrativeMode: 'interactive',
  length: 'full',
  notes: '',
  genre: 'adventure',
  customGenreRule: '',
  genreTemplates: {},
  recommendChapters: true,
  layers: 'medium',
  maxPerLayer: 5,
  endings: 0,
  character: true,
  lore: true,
  nativeLoreScan: true,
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
// Host prompt assembly and the chat input both run macro expansion. Treat
// generated text (including historical snapshots) as data at these boundaries.
export function inertModelText(value) {
  return String(value ?? '').replaceAll('{{', '｛｛').replaceAll('}}', '｝｝').replaceAll('<%', '＜%');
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
// Only trim private copies of model output. Board and history validation stays strict.
export function retainFields(v, allowed) {
  if (!object(v)) return;
  for (const key of Object.keys(v)) if (!allowed.includes(key)) delete v[key];
}
export function fields(v, required, optional = [], path = 'JSON') {
  check(object(v), path + ' 应为 JSON 对象');
  const missing = required.filter(k => !Object.hasOwn(v, k));
  check(!missing.length, path + ' 缺少必填字段：' + missing.join('、'));
  const unknown = Object.keys(v).filter(k => !required.includes(k) && !optional.includes(k));
  check(!unknown.length, path + ' 含未知字段：' + unknown.join('、').slice(0, 120));
}
export function anchors(v) {
  check(
    Array.isArray(v) &&
      v.length === 3 &&
      ['stage', 'goal', 'bottleneck'].every((k) => v.some((a) => a?.id === k)),
    '必须包含三种世界锚点',
  );
  for (const [i, a] of v.entries()) {
    fields(a, ['id', 'label', 'description'], [], 'anchors[' + i + ']');
    check(string(a.label) && string(a.description), '锚点说明为空');
  }
}
export function flags(v) {
  check(Array.isArray(v) && new Set(v.map((f) => f?.id)).size === v.length, '标记列表无效');
  for (const [i, f] of v.entries()) {
    fields(f, ['id', 'kind', 'text'], [], 'flags[' + i + ']');
    check(
      id(f.id) && string(f.text) && ['state', 'cost', 'clue', 'hidden_key'].includes(f.kind),
      '世界标记无效',
    );
  }
}
