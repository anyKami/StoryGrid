import { resolveHostModule } from './main-request.js';
import { COOP_THRESHOLDS } from './coop-model.js';

export const PROMPT_BOOK = '剧情棋盘（StoryGrid）';

const forms = {
  生活合作: ['合伙经营', '同做一餐', '手艺修缮', '分工打理', '互换职责', '教学互换'],
  探索调查: ['双人踏勘', '物件溯源', '比对证词', '假设实验', '现场重构', '协同脱困'],
  共同创造: ['联合作品', '活动筹备', '资源合用', '友好竞赛', '履行旧约', '完成长期工程的一步'],
  社交责任: ['社交引荐', '共同接待', '局部谈判', '第三方调停', '分配功劳', '承担公共事务'],
  信任边界: ['坦诚分歧', '双向托付', '主动照顾', '道歉与补偿', '合理拒绝', '检验旧约'],
  轻松纪念: ['节庆游玩', '低风险乌龙', '分享兴趣', '纪念共同经历', '庆祝小胜利', '试行未来安排'],
};

const goals = {
  4: ['依靠彼此的专长完成眼前的一件事，建立可继续的联系。', '通过实际分歧协商各自的边界。', '共同承担责任，向玩家表达关系期待。', '沿用已确认的关系，兑现一路积累的约定。'],
  7: ['建立具体的私人联系。', '在日常分工中认识彼此。', '从具体取舍理解角色的价值标准。', '在责任与资源的约束下协商代价。', '让角色发挥已经学会的能力，承担行动后果。', '承接共同经历，明确希望建立的关系。', '让双方确认的未来安排得到一次实际履行。'],
  10: ['从共同需要建立联系。', '在日常小事中发现彼此偏好。', '协调分工完成任务。', '从当下的选择认识人物来由。', '就一次有后果的方法分歧协商边界。', '为真实存在的责任拟定可行安排。', '让角色在重要行动中主动担当。', '面对既成结果并调整生活。', '在积累的信任之上明确定义关系。', '把确认的关系落实为能持续的共同实践。'],
};

const specs = [
  ['sg_coop_forms', 'Coop · 事件形式素材库', Object.entries(forms)
    .map(([category, items]) => category + '：' + items.join('、')).join('\n')],
  ...[4, 7, 10].map(count => ['sg_coop_rank_' + count, 'Coop · ' + count + ' 阶蓝图', goals[count].map((goal, i) =>
    '## Rank ' + (i + 1) + '\n好感门槛 ' + COOP_THRESHOLDS[count][i] + '。' + goal +
    (i + 1 === count - 1 ? '留出玩家回应，等待面板确认伙伴或恋人。' : '')).join('\n\n')]),
  ['sg_field_start_premise', '字段写法 · 章节开篇', '从正在发生的一件事切入开篇，写出可观察的局势和眼前的阻碍。'],
  ['sg_field_node_script', '字段写法 · 格内剧本', '写明谁在做什么、遇到了什么变化，为玩家留出能回应的停笔处。'],
  ['sg_field_node_actions', '字段写法 · 行动选项', '行动要能从眼前执行，交代具体对象和做法，据信息和风险区分每条路。'],
  ['sg_field_endings', '字段写法 · 终局与代价', '用已经发生的选择和代价兑现终点的具体得失。'],
  ['sg_field_recommend', '字段写法 · 开局三方向', '每个方向写一项足以支撑整章的具体目标和矛盾。'],
  ...Object.entries({ start: '开局与推荐', decide: '判路与填活', settle: '楼后结算', coop: 'Coop 事件' })
    .map(([task, name]) => ['sg_return_prethink_' + task, '返回前置内容 · preThink（' + name + '）', '']),
];
const defaults = new Map(specs.map(([key,, content]) => [key, content]));
const entryKey = entry => String(entry?.comment ?? entry?.name ?? '').match(/\[(sg_[a-z0-9_]+)\]/i)?.[1]?.toLowerCase();

export function promptHash(content) {
  let hash = 2166136261;
  for (let i = 0; i < content.length; i++) hash = Math.imul(hash ^ content.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

let status = { available: false, synced: false, message: '使用内置提示词' };
export const getPromptWorldbookStatus = () => ({ ...status });
let syncing;
const importModule = url => import(url);
async function worldInfoMethods(ctx, names, load) {
  let host;
  if (names.some(name => typeof ctx?.[name] !== 'function')) {
    try { host = await load(resolveHostModule('/scripts/world-info.js')); }
    catch { /* Older hosts may expose only the context API. */ }
  }
  return Object.fromEntries(names.map(name => {
    const source = typeof ctx?.[name] === 'function' ? ctx : host;
    return [name, source?.[name]?.bind(source)];
  }));
}

export function syncPromptWorldbook(ctx, load = importModule) {
  if (!syncing) syncing = syncBook(ctx, load).finally(() => { syncing = undefined; });
  return syncing;
}

async function syncBook(ctx, load) {
  const api = await worldInfoMethods(ctx, ['loadWorldInfo', 'saveWorldInfo', 'updateWorldInfoList'], load);
  if (!api.loadWorldInfo || !api.saveWorldInfo) {
    return status = { available: false, synced: false, message: '酒馆未提供世界书读写接口，使用内置提示词' };
  }
  try {
    const installed = await api.loadWorldInfo(PROMPT_BOOK);
    if (!installed && ctx?.getWorldInfoNames?.().includes(PROMPT_BOOK)) throw new Error('未能读取现有世界书');
    if (installed != null && (!installed.entries || typeof installed.entries !== 'object')) throw new Error('现有世界书的 entries 无效');
    const book = structuredClone(installed ?? { entries: {} });
    const entries = Object.values(book.entries);
    let uid = 0, changed = false;
    for (const [key, label, builtin] of specs) {
      const hash = promptHash(builtin);
      let entry = entries.find(row => entryKey(row) === key);
      if (!entry) {
        while (Object.hasOwn(book.entries, uid)) uid++;
        entry = { uid, comment: label + ' [' + key + ']', content: builtin, sgPromptDefaultHash: hash,
          disable: true, constant: false, key: [], keysecondary: [], order: 100, position: 0 };
        book.entries[uid++] = entry;
        changed = true;
      } else if (typeof entry.content === 'string' && promptHash(entry.content) === entry.sgPromptDefaultHash &&
          entry.sgPromptDefaultHash !== hash) {
        entry.content = builtin;
        entry.sgPromptDefaultHash = hash;
        changed = true;
      }
      // The editor's enable toggle controls this plugin only. Keep triggers inert.
      if (entry.constant !== false || !Array.isArray(entry.key) || entry.key.length ||
          !Array.isArray(entry.keysecondary) || entry.keysecondary.length) {
        Object.assign(entry, { constant: false, key: [], keysecondary: [] });
        changed = true;
      }
    }
    if (changed) {
      await api.saveWorldInfo(PROMPT_BOOK, book, true);
      await api.updateWorldInfoList?.();
    }
    return status = { available: true, synced: true, message: '专属提示词世界书已同步' };
  } catch (error) {
    return status = { available: true, synced: false, message: '同步失败：' + error.message };
  }
}

export async function readPromptEntries(ctx, load = importModule) {
  try {
    const api = await worldInfoMethods(ctx, ['loadWorldInfo'], load);
    return Object.values((await api.loadWorldInfo?.(PROMPT_BOOK))?.entries ?? {});
  } catch { return []; }
}

export function promptText(entries, key) {
  const entry = entries.find(e => entryKey(e) === key && e.disable === false &&
    typeof e.content === 'string' && e.content.trim());
  return entry?.content.trim() ?? defaults.get(key) ?? '';
}

function rankSection(source, rank) {
  const lines = source.split(/\r?\n/);
  const section = [];
  let matches = 0, inside = false;
  for (const line of lines) {
    if (/^#{1,2}(?:\s|$)/.test(line)) {
      const number = /^##[ \t]+Rank[ \t]+(\d+)[ \t]*#*[ \t]*$/i.exec(line)?.[1];
      inside = Number(number) === rank;
      if (inside) matches++;
    } else if (inside) section.push(line);
  }
  return matches === 1 ? section.join('\n').trim() : '';
}

export function rankBlueprint(entries, plan, rank, user = '玩家') {
  const key = 'sg_coop_rank_' + plan;
  const source = rankSection(promptText(entries, key), rank) || rankSection(defaults.get(key) ?? '', rank);
  const variables = { 'coop.rankCount': plan, 'coop.relationshipRank': plan - 1,
    'coop.thresholds': COOP_THRESHOLDS[plan].join(' / '), 'coop.targetRank': rank, user };
  return source.replace(/\{\{(coop\.\w+|user)\}\}/g, (all, name) => Object.hasOwn(variables, name) ? String(variables[name]) : all);
}

// Native SillyTavern exposes the source book before flattening entries into text.
// Mutate only the temporary scan arrays; never touch mounted books or card settings.
export async function scanStoryLore(ctx, scan, signal) {
  const bus = ctx.eventSource, event = ctx.eventTypes?.WORLDINFO_ENTRIES_LOADED ?? ctx.event_types?.WORLDINFO_ENTRIES_LOADED;
  const off = bus?.removeListener ?? bus?.off;
  if (!(event && bus?.on && off)) return scan();
  const excludeBook = groups => {
    for (const list of Object.values(groups)) if (Array.isArray(list)) {
      for (let i = list.length - 1; i >= 0; --i) if (list[i]?.world === PROMPT_BOOK) list.splice(i, 1);
    }
  };
  signal?.throwIfAborted();
  const release = () => off.call(bus, event, excludeBook);
  bus.on(event, excludeBook);
  signal?.addEventListener('abort', release, { once: true });
  try { return await scan(); }
  finally {
    release();
    signal?.removeEventListener('abort', release);
  }
}
