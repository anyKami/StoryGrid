import { adultEnabled, ADULT_MODES } from './types.js';
import { withDeadline } from './llm.js';
import { resolveHostModule } from './main-request.js';
import { COOP_THRESHOLDS } from './coop-model.js';
import { promptSpecs as specs } from './prompt-defaults.js';

export const PROMPT_BOOK = '剧情棋盘（StoryGrid）';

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

export function adultGuidance(mode, style) {
  if (!adultEnabled(mode)) return '';
  return [
    '【成人向 · ' + ADULT_MODES[mode] + '】关键选择留给玩家亲自回应。',
    mode === 'focus'
      ? '以角色的欲望与亲密互动为核心主线。让具体偏好、相处体验和事后变化推动事件与取舍，不能只靠暧昧对白、关系分析或公务撑场。不预定亲密结果。'
      : '顺着已有的吸引和回应自然发展。主线有更紧要的事，或关系不合适，就让眼前的事继续。',
    style ?? promptText([], 'sg_adult_style'),
  ].join('\n');
}

export async function readProsePreferences(ctx, settings, signal, firstRound) {
  const entries = await withDeadline(() => readPromptEntries(ctx), settings.timeout * 1000,
    '读取正文偏好超时', signal).catch(() => {
    signal?.throwIfAborted();
    return [];
  });
  return {
    adultStyle: promptText(entries, 'sg_adult_style'),
    focus: promptText(entries, 'sg_prose_focus'),
    continuity: promptText(entries, 'sg_prose_continuity'),
    pacing: promptText(entries, 'sg_coop_pacing'),
    boon: promptText(entries, 'sg_coop_boon'),
    ...(firstRound && { coopSource: {
      blueprint: rankBlueprint(entries, firstRound.rankPlan, firstRound.targetRank, ctx.name1 || '玩家'),
      forms: promptText(entries, 'sg_coop_forms'),
      agency: promptText(entries, 'sg_coop_agency'),
      general: promptText(entries, 'sg_coop_general'),
    } }),
  };
}

function rankSection(source, rank) {
  const lines = source.split(/\r?\n/);
  const section = [];
  let matches = 0, inside = false;
  for (const line of lines) {
    // A mistyped Rank heading still ends the preceding section.
    if (/^#{1,2}(?:\s|$)|^\s*#+\s*(?:Rank\s*\d|第[^\s]+阶)/i.test(line)) {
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
