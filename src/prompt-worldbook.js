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

// An editor can fill in defaults or attach transient metadata to cached rows.
function sameEditableEntries(a, b) {
  if (!a?.entries || !b?.entries) return false;
  const ids = Object.keys(a.entries);
  const sameKeys = (x = [], y = []) => x === y || (Array.isArray(x) && Array.isArray(y) &&
    x.length === y.length && x.every((key, i) => key === y[i]));
  return ids.length === Object.keys(b.entries).length && ids.every(id => {
    const x = a.entries[id], y = b.entries[id];
    if (!x || !y) return x === y;
    return String(x.uid ?? id) === String(y.uid ?? id) &&
      (x.comment ?? '') === (y.comment ?? '') && (x.content ?? '') === (y.content ?? '') &&
      (x.disable ?? false) === (y.disable ?? false) && (x.constant ?? false) === (y.constant ?? false) &&
      sameKeys(x.key, y.key) && sameKeys(x.keysecondary, y.keysecondary);
  });
}

function verifyPromptEntries(saved, expected) {
  const rows = Object.values(saved?.entries ?? {}), originals = Object.values(expected.entries);
  for (const [key] of specs) {
    const actual = rows.find(e => entryKey(e) === key);
    const wanted = originals.find(e => entryKey(e) === key);
    if (!actual || !wanted || actual.content !== wanted.content || actual.disable !== wanted.disable ||
        actual.sgPromptDefaultHash !== wanted.sgPromptDefaultHash || actual.constant !== false ||
        !Array.isArray(actual.key) || actual.key.length || !Array.isArray(actual.keysecondary) || actual.keysecondary.length)
      throw new Error('服务器未保存完整的专属世界书。请检查 [' + key + ']。');
  }
}

// Native saveWorldInfo populates its cache before the server answers, ignores
// HTTP errors, and cancels a shared pending editor save. Use the same endpoints
// directly, then update only this book's cache after an uncached read-back.
async function verifiedBookIO(ctx, api, load) {
  if (typeof ctx?.getRequestHeaders !== 'function') return api;
  let host;
  try { host = await load(resolveHostModule('/scripts/world-info.js')); }
  catch { return api; }
  const cache = host?.worldInfoCache;
  if (!cache?.get || !cache?.set || host.loadWorldInfo !== ctx.loadWorldInfo ||
      host.saveWorldInfo !== ctx.saveWorldInfo) return api;
  async function post(action, body) {
    const response = await fetch(resolveHostModule('/api/worldinfo/' + action), {
      method: 'POST', headers: ctx.getRequestHeaders(), cache: 'no-store',
      mode: 'same-origin', body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('世界书 ' + action + ' HTTP ' + response.status);
    return response.json();
  }
  const checkCache = (name, base) => {
    const cached = cache.get(name);
    if (cached && !sameEditableEntries(cached, base))
      throw new Error('世界书有未保存的修改或已在其他窗口变更，请先保存并刷新酒馆。');
  };
  return {
    ...api,
    loadWorldInfo: async name => {
      const disk = await post('get', { name });
      if (!disk?.entries) throw new Error('无法核对服务器中的世界书。');
      checkCache(name, disk);
      return disk;
    },
    saveWorldInfo: async (name, data, _immediate, base) => {
      if (!sameEditableEntries(await post('get', { name }), base))
        throw new Error('同步期间世界书发生变化，请刷新后重试。');
      checkCache(name, base);
      await post('edit', { name, data });
      const saved = await post('get', { name });
      verifyPromptEntries(saved, data);
      checkCache(name, base);
      cache.set(name, saved);
      const event = ctx.eventTypes?.WORLDINFO_UPDATED;
      if (event) await ctx.eventSource?.emit?.(event, name, structuredClone(saved));
    },
  };
}

async function syncBook(ctx, load) {
  const methods = await worldInfoMethods(ctx, ['loadWorldInfo', 'saveWorldInfo', 'updateWorldInfoList'], load);
  if (!methods.loadWorldInfo || !methods.saveWorldInfo) {
    return status = { available: false, synced: false, message: '酒馆未提供世界书读写接口，使用内置提示词' };
  }
  try {
    const api = await verifiedBookIO(ctx, methods, load);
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
      if (api !== methods) await api.saveWorldInfo(PROMPT_BOOK, book, true, installed);
      else {
        // Some adapters normalize the passed object in place. Keep the expected rows intact.
        const result = await api.saveWorldInfo(PROMPT_BOOK, structuredClone(book), true);
        if (result === false || result?.ok === false) throw new Error('宿主未保存专属世界书。');
        const saved = await api.loadWorldInfo(PROMPT_BOOK);
        verifyPromptEntries(saved, book);
      }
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

// In optional read-only mode skip unsupported filters so a conditional entry
// (especially a negative secondary key) cannot become unconditional.
function simpleMatch(entry, messages, fields, settings) {
  if (!entry || entry.world === PROMPT_BOOK || entry.disable || !entry.content?.trim() ||
      entry.group || entry.characterFilter?.names?.length || entry.characterFilter?.tags?.length ||
      entry.delay || entry.cooldown || entry.sticky || entry.delayUntilRecursion ||
      (entry.useProbability && entry.probability !== 100) ||
      (entry.triggers?.length && !entry.triggers.includes('normal')) ||
      entry.decorators?.includes('@@dont_activate')) return false;
  if (entry.constant || entry.decorators?.includes('@@activate')) return true;
  const depth = entry.scanDepth ?? settings.world_info_depth;
  if (!Number.isInteger(depth) || depth < 0 || !Array.isArray(entry.key) || !entry.key.length) return false;
  const parts = messages.slice(0, Math.min(1000, depth));
  for (const [name, value] of Object.entries(fields)) {
    if (name !== 'trigger' && entry['match' + name[0].toUpperCase() + name.slice(1)] && value) parts.push(value);
  }
  const sensitive = entry.caseSensitive ?? settings.world_info_case_sensitive;
  const normalize = value => sensitive ? value : value.toLowerCase();
  const source = normalize(parts.join('\n\x01'));
  const secondary = entry.selective ? entry.keysecondary ?? [] : [];
  if (!Array.isArray(secondary) || [...entry.key, ...secondary].some(key =>
    typeof key !== 'string' || !key.trim() || key.trimStart().startsWith('/') || key.includes('{{'))) return false;
  const matches = raw => {
    const key = normalize(raw.trim());
    if (!(entry.matchWholeWords ?? settings.world_info_match_whole_words) || /\s/.test(key))
      return source.includes(key);
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?:^|\\W)' + escaped + '(?:$|\\W)').test(source);
  };
  if (!entry.key.some(matches)) return false;
  if (!secondary.length) return true;
  const logic = entry.selectiveLogic ?? 0;
  // Negative selectors may depend on injected prompts or recursive matches.
  return logic === 0 ? secondary.some(matches) : logic === 3 && secondary.every(matches);
}

async function readOnlyLore(ctx, host, input, signal) {
  if (!host?.getSortedEntries || !host.getWorldInfoSettings) return { worldInfoString: '' };
  const settings = host.getWorldInfoSettings();
  const messages = settings.world_info_include_names === false ? input.plainMessages ?? [] : input.messages;
  const rows = await host.getSortedEntries();
  const { world_info_budget: percent = 25, world_info_budget_cap: cap = 0 } = settings;
  const budget = percent === 0 && cap > 0 ? cap :
    Math.min(Math.round((ctx.maxContext ?? 4096) * percent / 100) || 1, cap || Infinity);
  let result = '';
  for (const entry of rows) {
    signal?.throwIfAborted();
    if (!simpleMatch(entry, messages, input.fields, settings)) continue;
    const content = result + (result ? '\n' : '') + entry.content;
    if (!entry.ignoreBudget && ctx.getTokenCountAsync && await ctx.getTokenCountAsync(content) >= budget) continue;
    result = content;
    if (result.length >= input.chars) break;
  }
  return { worldInfoString: result };
}

let warnedReadOnly = false;
function warnReadOnly() {
  if (warnedReadOnly) return;
  warnedReadOnly = true;
  const message = '当前酒馆缺少只读世界书接口，本次已跳过世界书匹配。';
  if (globalThis.toastr?.warning) globalThis.toastr.warning(message);
  else console.warn('[StoryGrid]', message);
}

export async function scanStoryLore(ctx, scan, signal, input, load = importModule) {
  const bus = ctx.eventSource, event = ctx.eventTypes?.WORLDINFO_ENTRIES_LOADED ?? ctx.event_types?.WORLDINFO_ENTRIES_LOADED;
  if (input?.native === false) {
    signal?.throwIfAborted();
    let host;
    try { host = await load(resolveHostModule('/scripts/world-info.js')); }
    catch {
      // A host with only the adapter API has no importable browser module.
      signal?.throwIfAborted();
    }
    // A wrapped getWorldInfoPrompt need not share the module's function identity.
    for (const source of [host, ctx]) {
      if (typeof source?.getSortedEntries === 'function' && typeof source.getWorldInfoSettings === 'function')
        return readOnlyLore(ctx, source, input, signal);
    }
    if (host || (ctx.getRequestHeaders && ctx.getWorldInfoNames)) {
      warnReadOnly();
      return { worldInfoString: '' };
    }
  }
  // The default native scanner handles filters, regex, macros and recursion.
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
