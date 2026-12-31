import { inertModelText, string } from './types.js';

const clip = (v, n) => string(v) ? v.trim().slice(0, n) : '';
const words = v => Array.isArray(v) ? [...new Set(v.map(x => clip(x, 16)).filter(Boolean))].slice(0, 4) : [];
export const excerpt = (v, body) => string(v) && v.trim().length >= 4 && v.trim().length <= 96 &&
  body?.includes(v.trim()) ? v.trim() : '';

// A recent line without a settlement has no operation ID yet. Bind a later
// extraction to its original body and selected swipe, never to a mutable floor.
const lineHashes = new WeakMap();
export function lineKey(msg) {
  const slot = msg.swipe_info?.[msg.swipe_id];
  const stamp = slot?.send_date ?? msg.send_date ?? '';
  const old = lineHashes.get(msg);
  let hash = old?.hash;
  if (old?.text !== msg.mes) {
    hash = 2166136261;
    for (const c of msg.mes) hash = Math.imul(hash ^ c.codePointAt(0), 16777619);
    lineHashes.set(msg, {text:msg.mes, hash});
  }
  return [msg.is_user ? 'p' : 'r', stamp, slot?.send_date ? '' : msg.swipe_id ?? 0, hash >>> 0].join('_');
}

function memory(row, quote) {
  if (!quote || !string(row.fact)) return;
  return { by: row.by, quote, fact: clip(row.fact, 90), tone: clip(row.tone, 12),
    knows: words(row.knows), topics: words(row.topics) };
}

export function collectMemories(rows, player, reply) {
  const found = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const body = row?.by === 'player' ? player : row?.by === 'reply' ? reply : '';
    const item = memory(row, excerpt(row?.quote, body));
    if (item && !found.some(m => m.quote === item.quote)) found.push(item);
    if (found.length === 2) break;
  }
  return found;
}

const extraction = '每项 {by:"player"或"reply",quote,fact,tone,knows:[人名],topics:[话题]}。quote 连续摘录对应发言原文4–96字，fact 简述实际经过，保留玩笑、假设或约定的语气，knows 仅列有依据的知情人，topics 用至多4个短词，兼顾独特物件、不同说法和未来可能相关的处境。避免普通寒暄、计划当事实、重复和虚构。';
export const memoryInstructions = '若本轮有值得日后呼应的对白、动作或细节，可另给顶层 memories 数组，最多两条，只从本轮玩家输入和已写正文摘录，无合适内容可给 []。' + extraction;
export const backfillInstructions = '可另给顶层 recollections 数组，最多两条，只从近期对话里更早的已发生互动摘录，排除当前输入。仅留作回忆，不补开路线或计分，无合适内容可给 []。' + extraction;

// Only accept an unambiguous source in the actual, possibly truncated dialogue
// window. A later collection never changes that turn's ruling or exits.
export function collectRecent(rows, lines) {
  const found = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const matches = lines.filter(l => l.by === row?.by && excerpt(row?.quote, l.body));
    if (matches.length !== 1 || matches[0].processed) continue;
    const { msg, paired } = matches[0];
    const item = memory(row, row.quote.trim());
    if (!item || found.some(x => x.quote === item.quote)) continue;
    found.push({ ...item, source: lineKey(msg), ...(paired && { paired: lineKey(paired) }) });
    if (found.length === 2) break;
  }
  return found;
}

const common = /明天再说|以后再说|回头再说|知道了|怎么样|没关系|好不好|可以|我们|你们|他们|这个|那个|什么|然后|一起|已经|一个|没有|自己|现在|时候|还是|只是|这里|那里|看着|点头|对话|玩家|角色|继续|准备|开始|离开|最后|想要|今天|明天|以后/gu;
const grams = (text, pattern = /(?=(..))/gu) => new Set(text.replace(common, ' ').split(/[^\p{L}\p{N}]+/u)
  .flatMap(word => Array.from(word.toLowerCase().matchAll(pattern), m => m[1])));
const themes = [
  /生计|谋生|营生|过日子|找工作|退伍|退役|交军服|战后|开店|开.{0,6}[店铺]|招租/u,
  /归乡|故乡|家乡|回家|返乡|重逢|团聚/u,
  /迷路|失去方向|辨认方向|指路|导航|浓雾|能见度/u,
  /逃离|封锁|脱身|封港|撤离|接应|逃生/u,
  /高考|考试|考场|应试|放榜|录取/u,
  /查案|命案|破案|物证|证词|嫌疑人/u,
  /道歉|原谅|和解|赔罪|冰释前嫌/u,
  /夺嫡|继位|争储|皇位|登基/u,
];

function matchScore(item, { people, scene, context, cues, phrases, floor }) {
  const names = item.knows.flatMap(name => {
    const actor = people.find(c => c.name === name || c.aliases?.includes(name));
    return actor ? [actor.name, ...(actor.aliases ?? [])] : [name];
  }).filter(n => n && !['玩家','主角','角色','我','你'].includes(n));
  const named = names.some(name => scene.includes(name));
  const known = named || names.some(name => context.includes(name));
  let detail = [item.fact, item.quote, ...item.topics, item.last?.change].join(' ');
  for (const name of names) detail = detail.replaceAll(name, ' ');
  // A long name alone contributes multiple bigrams in a legacy summary.
  if (item.legacy) for (const c of people)
    for (const name of [c.name, ...(c.aliases ?? [])]) detail = detail.replaceAll(name, '');
  const matches = [...grams(detail)].filter(g => cues.has(g)).length;
  // A distinctive phrase can recall a private memory without putting its
  // owner in the room. A name, a common object or a theme alone cannot.
  if (names.length && !known && (matches < 3 || ![...grams(detail, /(?=(....))/gu)].some(g => phrases.has(g)))) return;
  const topic = item.topics.some(v => v.length >= 2 && scene.includes(v) && grams(v).size && !names.includes(v));
  const related = known && themes.some(t => t.test(detail) && t.test(scene));
  const direct = matches >= 2 || (matches && named) || topic;
  if (!direct && !related) return;
  const recent = item.last && floor - item.last.floor <= 3;
  if (recent && !direct) return;
  return { item, indirect: !direct, score: matches * 3 + (topic ? 5 : 0) + (named ? 4 : known ? 2 : 0) - (recent ? 7 : 0) };
}

export function selectEchoes(snapshot, input, scene, floor, recent = '') {
  const text = [input, scene?.title, scene?.situation, scene?.recap, scene?.goal, scene?.coop?.characterName].filter(Boolean).join(' ');
  if (!snapshot.echoes.records.size || !text.trim()) return [];
  // Earlier dialogue and the unrehearsed script can support a name match,
  // but the topic itself must occur in the live scene or the player's input.
  const script = scene && !scene.sceneCorrected && (scene.type !== 'mystery' || scene.revealed) ? scene.script : '';
  const query = {
    scene:text, context:[script, recent].join(' '), floor, people:Object.values(snapshot.coop.characters),
    cues:grams(text), phrases:grams(text, /(?=(....))/gu),
  };
  const ranked = [];
  for (const item of snapshot.echoes.records.values()) {
    const match = matchScore(item, query);
    if (match && match.score > 0) ranked.push(match);
  }
  let indirect = false;
  return ranked.sort((a, b) => b.score - a.score).filter(m => {
    if (!m.indirect) return true;
    if (indirect) return false;
    indirect = true;
    return true;
  }).slice(0, 3).map(m => m.item);
}

export function echoSummary(item, limit = 120) {
  const who = item.knows.join('、') || '知情人不详';
  const lead = item.floor + '楼·' + clip(who, 14) + '·' + (item.by === 'player' ? '玩家' : item.by === 'reply' ? '正文' : '旧摘要') +
    (item.tone ? '·' + item.tone : '') + ' ';
  const last = item.last ? '；后续' + clip(item.last.change, Math.floor(limit / 4)) : '';
  const quote = item.quote ? '「' + clip(item.quote, Math.floor(limit / 3)) + '」' : '';
  return inertModelText(lead + clip(item.fact, Math.max(0, limit - lead.length - last.length - quote.length)) + quote + last).slice(0, limit);
}

export function echoChoices(items, planning = false) {
  if (!items?.length) return '';
  const list = items.map((m,i) => (i + 1) + '. ' + echoSummary(m, 76)).join('\n');
  return '【往事候选·仅供参考】不推断旧资源有效或当事人在场，不让不知情者知晓私事。可安排能忽略的契机，不能预判兑现、改变路线或加分。' +
    (planning ? '' : '至多选一条适合本楼的新呼应，顶层 echoPick 写序号，不合适写 null。') + '\n' + list;
}

export function echoPrompt(item) {
  if (!item) return '';
  return '【可略过的往事】' + echoSummary(item) + '\n仅知情者可提及，勿凭旧事认定谁在场，摘要不可冒充原话，旧事不代表现状。只在能为眼前的事带来新信息、行动或意义时自然呼应，可忽略，不另起事件或复述提示。';
}
