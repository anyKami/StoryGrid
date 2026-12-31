import {
  apiConfig, DEFAULTS, JUDGE_MODES, judgeMode, CHECK_COLORS, SAVE_VERIFICATION, ACHIEVEMENT_VIEWS, TYPES, NARRATIVE_MODES, LENGTHS, LAYER_OPTIONS, ADULT_MODES, availableGenres, getGenre, getNodeMeta, normalizeLayers, normalizeLength, resolveTemplate,
} from './types.js';
import { parseCustomParams } from './llm.js';
import { el, button, notice } from './dom.js';
import { FOLLOW_CHAT_PRESET, ORACLE_PRESET, ORACLE_PRESET_LABEL } from './presets.js';

function setOptions(select, entries) {
  const options = entries.map(([value, name]) => {
    const option = el('option', null, name);
    option.value = String(value);
    return option;
  });
  select.replaceChildren(...options);
}

export function field(label, kind, value, options = {}) {
  const wrap = el('label', 'field'),
    title = el('span', null, label);
  const control = el(kind === 'select' ? 'select' : kind === 'textarea' ? 'textarea' : 'input');
  if (control.tagName === 'INPUT') control.type = kind;
  if (kind === 'select')
    setOptions(control, Array.isArray(options.items) ? options.items : Object.entries(options.items));
  if (kind === 'checkbox') {
    control.checked = !!value;
    wrap.classList.add('sg-check');
  } else control.value = value ?? '';
  for (const key of ['min', 'max', 'step', 'placeholder', 'autocomplete', 'required'])
    if (key in options) control[key] = options[key];
  wrap.append(title, control);
  return { wrap, control };
}

// JavaScript enumerates numeric object keys first. Keep the three named ranges above exact counts.
export const layerItems = [
  ...['short', 'medium', 'long'].map((key) => [key, LAYER_OPTIONS[key]]),
  ...Object.entries(LAYER_OPTIONS).filter(([key]) => /^\d+$/.test(key)),
];
export function sizeFields(s, defaults = false) {
  const width = field(defaults ? '默认自动生成每层上限' : '自动生成每层上限', 'select', s.maxPerLayer, {
    items: [[5, '5 格（默认）'], [6, '6 格'], [7, '7 格']],
  });
  const ends = field(defaults ? '默认终点数' : '终点数量', 'select', s.endings, {
    items: [
      [0, '自动（2–4 个）'], [2, '2 个终点（无隐藏）'],
      [3, '3 个终点（含 1 隐藏）'], [4, '4 个终点（含 1 隐藏）'],
    ],
  });
  return { width, ends };
}

export function genreFields(label, s) {
  const adult = field('🔞 成人向内容', 'select', s.adultMode ?? DEFAULTS.adultMode, { items: ADULT_MODES });
  const genre = field(label, 'select', s.genre, { items: [] });
  function updateGenres(selected) {
    const choices = availableGenres(adult.control.value);
    setOptions(genre.control, choices.map(g => [g.id, g.name]));
    genre.control.value = choices.some(g => g.id === selected) ? selected : 'romance';
  }
  updateGenres(s.genre);
  adult.control.addEventListener('change', () => {
    updateGenres(genre.control.value);
    showRule();
  });
  const rule = field('自定义题材说明与禁忌', 'textarea', s.customGenreRule ?? '', {
    placeholder: '描述本题材的世界规则、常见冲突和叙事风格',
  });
  const wrap = el('div');
  const warning = el('small');
  wrap.append(genre.wrap, warning);
  function showRule() {
    warning.textContent = getGenre(genre.control.value).warning ?? '';
    warning.hidden = !warning.textContent;
    if (genre.control.value === 'custom') wrap.append(rule.wrap);
    else rule.wrap.remove();
  }
  genre.control.addEventListener('change', showRule);
  showRule();
  return { wrap, genre: genre.control, rule: rule.control, adult };
}
export function promptBookPanel(bookStatus, refreshBook) {
  const panel = el('section', 'settings-group');
  panel.append(el('h3', null, '专属提示词世界书'));
  const status = el('p', null, bookStatus?.()?.message || '尚未同步');
  status.setAttribute('role', 'status');
  const refresh = button('刷新提示词世界书', async () => {
    if (refresh.disabled) return;
    refresh.disabled = true;
    status.textContent = '正在同步…';
    try {
      const result = await refreshBook();
      status.textContent = result?.message || bookStatus?.()?.message || '已同步';
    } catch (error) {
      status.textContent = error?.message || String(error);
    } finally {
      refresh.disabled = !refreshBook;
    }
  });
  refresh.disabled = !refreshBook;
  panel.append(el('strong', null, '剧情棋盘（StoryGrid）'),
    el('p', null, '在同名世界书中编辑并启用条目即可覆盖默认。关闭或留空时用内置写法。蓝图保留 ## Rank N 标题，只读当前阶。preThink 可选，用于一句可公开的创作方向。'), status, refresh);
  return panel;
}

// The selected configuration stays in the existing flat settings. Only inactive
// configurations need a separate copy, so ordinary field edits still autosave.
export function mapApiItems(s) {
  const names = [s.apiConfigName, ...s.savedApiConfigs.map(item => item.apiConfigName)];
  return [['', '跟随当前裁判（' + s.apiConfigName + '）'], ...names.sort((a, b) => a.localeCompare(b)).map(name => [name, name])];
}

function apiConfigPicker(s, refresh, saveCurrent) {
  const box = el('div', 'api-config');
  const active = s.apiConfigName;
  const others = s.savedApiConfigs;
  const names = [active, ...others.map(item => item.apiConfigName)].sort((a, b) => a.localeCompare(b));
  const picker = field('API 配置', 'select', active, { items: names.map(name => [name, name]) });
  function activate(config, keepCurrent = true) {
    const remaining = others.filter(item => item !== config);
    if (keepCurrent) remaining.push(apiConfig(s));
    Object.assign(s, apiConfig(config), { savedApiConfigs: remaining });
    refresh();
  }
  picker.control.addEventListener('change', () => {
    const target = others.find(item => item.apiConfigName === picker.control.value);
    if (target) activate(target);
  });
  const tools = el('div', 'model-actions');
  const editor = el('div');
  function edit(action) {
    const rename = action === 'rename';
    const copy = action === 'copy';
    const input = field('配置名称', 'text', rename ? active : copy ? active + ' 副本' : '',
      { placeholder: '例如：日常裁判', autocomplete: 'off' });
    const submit = () => {
      const name = input.control.value.trim();
      if (!name || (names.includes(name) && !(rename && name === active))) {
        notice(name ? '已有同名配置，请换一个名称' : '请填写配置名称');
        input.control.focus();
        return;
      }
      if (rename) {
        if (s.mapApiConfig === active) s.mapApiConfig = name;
        s.apiConfigName = name;
        refresh();
      } else {
        const source = copy ? apiConfig(s) : { mode: 'custom', chatPreset: s.chatPreset };
        activate({ ...source, apiConfigName: name });
      }
    };
    const buttons = el('div', 'model-actions');
    buttons.append(button('保存配置', submit, 'primary'), button('取消', () => editor.replaceChildren()));
    editor.replaceChildren(input.wrap, buttons);
    input.control.focus();
  }
  const remove = button('删除配置', () => {
    const next = others[0];
    if (next && globalThis.confirm('删除「' + active + '」及其保存的连接信息？将切换到「' + next.apiConfigName + '」。')) {
      if (s.mapApiConfig === active) s.mapApiConfig = '';
      activate(next, false);
    }
  });
  remove.disabled = !others.length;
  tools.append(
    button('保存当前配置', saveCurrent, 'primary'),
    button('新建配置', () => edit('new')),
    button('复制配置', () => edit('copy')),
    button('重命名', () => edit('rename')),
    remove,
  );
  box.append(picker.wrap, tools, editor, el('small', null, '修改会自动保存到当前配置。新建时密钥留空，复制会保留密钥。'));
  return box;
}

function promptStatsPanel(read) {
  const panel = el('details', 'prompt-stats');
  const list = el('div');
  panel.append(el('summary', null, '提示词诊断'),
    el('small', null, '按字符统计最近 8 次裁判请求与正文注入，未计入外部预设及宏展开。仅在本地保留统计，切换聊天即清空。可选字段未返回时，无法判断模型是否核对。'),
    list);
  panel.addEventListener('toggle', () => {
    if (!panel.open) return;
    const rows = read();
    list.replaceChildren();
    if (!rows.length) list.append(el('p', null, '本次聊天还没有记录。'));
    for (const { time, label, total, sizes, skipped, fields, status, review } of rows) {
      const row = el('details', 'prompt-record');
      row.append(el('summary', null, time + ' · ' + label + ' · ' + total.toLocaleString() + ' 字符'));
      for (const [name, size] of Object.entries(sizes).sort((a, b) => b[1] - a[1])) {
        const line = el('div', 'prompt-size');
        const bar = el('progress');
        bar.max = total;
        bar.value = size;
        bar.setAttribute('aria-label', name);
        line.append(el('span', null, name), bar, el('span', null, size.toLocaleString()));
        row.append(line);
      }
      if (skipped.length) row.append(el('small', null, '未带入　' + skipped.join('、')));
      if (status) row.append(el('small', null, status));
      if (fields) for (const state of new Set(Object.values(fields))) {
        const keys = Object.keys(fields).filter(key => fields[key] === state);
        row.append(el('small', null, state + '　' + keys.join('、')));
      }
      if (review?.exit) row.append(el('small', null, '回响出口未采纳　' + review.exit));
      list.append(row);
    }
  });
  return panel;
}

export function renderSettings(container, s, actions, active = '常规') {
  const { save, profiles, test, loadModels, chatPresets = () => ({ current: '', names: [] }), bookStatus, refreshBook } = actions;
  container.replaceChildren();
  let request = null;
  function refreshConnection() {
    request?.abort();
    actions.cancelTest?.();
    save();
    renderSettings(container, s, actions, active);
  }
  function group(title) {
    const g = el('fieldset', 'settings-group');
    g.append(el('legend', null, title));

    return g;
  }
  function add(g, key, label, kind, options = {}) {
    const value = key === 'layers' ? normalizeLayers(s.layers) :
      key === 'length' ? normalizeLength(s.length, s.notes) : s[key];
    const { wrap, control } = field(label, kind, value, options);
    g.append(wrap);
    control.addEventListener('change', () => {
      if (key === 'url' || key === 'key') control.value = control.value.trim();
      const emptyRequired = options.required && control.value === '';
      const output = key === 'tokens' ? Number(control.value) : 0;
      const belowMinimum = output > 0 && output < 32;
      if (belowMinimum) control.setCustomValidity('请输入 0 或至少 32 的整数');
      if (emptyRequired || belowMinimum || !control.checkValidity()) {
        control.reportValidity();
        control.value = s[key];
        if (belowMinimum) control.setCustomValidity('');
        return;
      }
      if (kind === 'checkbox') s[key] = control.checked;
      else if (kind === 'number') s[key] = Number(control.value);
      else if (key === 'layers') s[key] = normalizeLayers(control.value);
      else s[key] = control.value;
      if (key === 'judgeMode') s.postTurn = control.value !== 'minimal';
      if (key === 'mode') refreshConnection();
      else save();
    });
    return control;
  }
  const general = group('运行与结算');
  add(general, 'enabled', '启用剧情棋盘', 'checkbox');
  add(general, 'judgeMode', '裁判运行模式', 'select', { items: JUDGE_MODES }).value = judgeMode(s);
  general.append(el('small', null, '智能节省在普通选卡或选中已有完整剧本的未知格时直接写正文，楼后一次推演新行动、解锁路线并结算好感。自由输入、缺少剧本的未知格和终点等仍先判路。精准模式提前填活下格。极简模式不自动结算普通楼，需手动补算本楼的新线索和成就。开篇和羁绊演出仍会结算。'));
  add(general, 'repairWriting', '裁判漏写格子或行动时自动补写', 'checkbox');
  general.append(el('small', null, '默认关闭。沿路线移动、跳格或重推时，仅补写缺失文本，最多额外请求一次。'));
  add(general, 'saveVerification', '存档核对模式', 'select', { items: SAVE_VERIFICATION });
  general.append(el('small', null, '智能仅核对开局、结局、羁绊升阶门槛、归档和手动关键操作。严格还会核对移动、线索和好感变化，可能多次下载完整聊天。轻量只依赖酒馆保存，无法发现静默失败。'));

  if (actions.trustHistory) {
    general.append(button('信任历史结算并恢复进度', actions.trustHistory),
      el('small', null, '批量改词导致进度丢失时使用。先试回放当前聊天的已选回复，确认后保存。'));
  }
  const link = group('逻辑裁判');
  let validateParams, paramsInput;
  link.append(apiConfigPicker(s, refreshConnection, () => {
    if (validateParams && !validateParams()) {
      notice('请先修正自定义请求参数（JSON）');
      return;
    }
    if (paramsInput) s.customParams = paramsInput.value.trim();
    save();
    notice('已提交保存 API 配置「' + s.apiConfigName + '」');
  }));
  add(link, 'mapApiConfig', '默认路线图 API', 'select', { items: mapApiItems(s) });
  link.append(el('small', null, '仅用于生成新副本路线图和补写终点。开局时可临时改选，推荐、羁绊准备和后续判路与结算仍用当前裁判。'));
  const { current, names } = chatPresets();
  const items = [
    [ORACLE_PRESET, ORACLE_PRESET_LABEL],
    [FOLLOW_CHAT_PRESET, current ? '跟随当前酒馆预设（' + current + '）' : '跟随当前酒馆预设'],
    ['', '不使用预设'],
    ...[...new Set(names)].filter(name => typeof name === 'string' && name && name !== ORACLE_PRESET && name !== FOLLOW_CHAT_PRESET)
      .map(name => [name, name]),
  ];
  if (s.chatPreset && !items.some(([value]) => value === s.chatPreset))
    items.push([s.chatPreset, s.chatPreset + '（已不可用）']);
  add(link, 'chatPreset', '聊天预设', 'select', { items });
  link.append(el('small', null, '内置破限默认开启。若接口风控拒答或复杂预设导致 JSON 报错，可改为「不使用预设」或改选精简预设。'));
  add(link, 'mode', '连接方式', 'select', {
    items: {
      main: '酒馆当前主连接',
      profile: 'Connection Manager Profile',
      custom: '独立 OpenAI 兼容接口',
    },
  });
  if (s.mode === 'profile')
    add(link, 'profile', '连接配置', 'select', {
      items: { '': '选择 Profile', ...Object.fromEntries(profiles().map((p) => [p.id, p.name])) },
    });
  if (s.mode === 'custom') {
    const url = add(link, 'url', 'API 地址', 'url', { placeholder: 'https://…/v1' });
    const key = add(link, 'key', 'API Key（保存在酒馆扩展设置中）', 'password', { autocomplete: 'off' });
    const relay = add(link, 'viaTavern', '通过酒馆后端转发请求', 'checkbox');
    link.append(el('small', null, '浏览器跨域报错时可开启。模型列表、测试和裁判请求将经酒馆服务器发送，密钥也会交给该服务器。请确认服务器可信且能访问 API 地址。'));
    const picker = field('可用模型', 'select', '', { items: {} });
    const model = field('模型名', 'text', s.model, { placeholder: '也可手动填写' });
    const status = el('small', 'model-status');
    status.setAttribute('role', 'status');
    url.addEventListener('change', () => {
      if (key.value.trim()) status.textContent = '已变更 API 地址，请确认当前密钥适用于新地址。';
    });
    let ids = [];
    function updatePicker() {
      const prompt = el('option', null, ids.length ? '选择模型' : '请先读取模型');
      prompt.value = '';
      picker.control.replaceChildren(prompt);
      for (const id of ids) {
        const option = el('option', null, id);
        option.value = id;
        picker.control.append(option);
      }
      picker.control.disabled = !ids.length;
      picker.control.value = ids.includes(model.control.value) ? model.control.value : '';
    }
    updatePicker();
    model.control.addEventListener('change', () => {
      s.model = model.control.value.trim();
      model.control.value = s.model;
      picker.control.value = ids.includes(s.model) ? s.model : '';
      save();
    });
    picker.control.addEventListener('change', () => {
      if (!picker.control.value) return;
      model.control.value = picker.control.value;
      model.control.dispatchEvent(new Event('change'));
    });
    const load = button('读取模型', async () => {
      const controller = new AbortController();
      request = controller;
      load.disabled = true;
      status.textContent = '正在读取模型…';
      try {
        const loaded = await loadModels(
          { ...apiConfig(s), url: url.value.trim(), key: key.value.trim() },
          controller.signal,
        );
        if (controller.signal.aborted || !load.isConnected) return;
        ids = loaded;
        updatePicker();
        status.textContent = `已读取 ${ids.length} 个模型`;
      } catch (error) {
        if (!controller.signal.aborted && load.isConnected) status.textContent = error.message;
      } finally {
        if (request === controller) {
          request = null;
          load.disabled = false;
        }
      }
    });
    function clearModels() {
      request?.abort();
      request = null;
      load.disabled = false;
      status.textContent = '';
      ids = [];
      updatePicker();
    }
    for (const control of [url, key]) control.addEventListener('input', clearModels);
    relay.addEventListener('change', () => {
      actions.cancelTest?.();
      clearModels();
    });
    const modelActions = el('div', 'model-actions');
    modelActions.append(load, status);
    link.append(modelActions, picker.wrap, model.wrap);
    add(link, 'temperature', '温度', 'number', { min: 0, max: 2, step: 0.1, required: true });
    const params = field('自定义请求参数（JSON）', 'textarea', s.customParams, {
      placeholder: '{"top_p": 0.95, "enable_thinking": false}',
    });
    const hint = el('small');
    hint.setAttribute('role', 'status');
    validateParams = () => {
      try {
        parseCustomParams(params.control.value);
        params.control.setAttribute('aria-invalid', 'false');
        hint.textContent = '留空使用原有设置。仅对测试连接和独立裁判请求生效。';
        return true;
      } catch (error) {
        params.control.setAttribute('aria-invalid', 'true');
        hint.textContent = error.message + '。请修正后再测试，当前输入未保存。';
        return false;
      }
    };
    paramsInput = params.control;
    function saveParams() {
      if (!validateParams() || s.customParams === paramsInput.value.trim()) return;
      s.customParams = paramsInput.value.trim();
      save();
    }
    paramsInput.addEventListener('input', saveParams);
    paramsInput.addEventListener('change', saveParams);
    validateParams();
    params.wrap.append(hint);
    link.append(params.wrap);
  }
  add(link, 'timeout', '超时（秒）', 'number', { min: 1, max: 600, required: true });
  add(link, 'tokens', '最大输出 Token', 'number', {
    min: 0,
    max: 131072,
    placeholder: '0 或留空表示使用接口默认',
  });
  const probe = button('测试连接', async () => {
    if (validateParams && !validateParams()) return;
    probe.disabled = true;
    try {
      await test();
      if (probe.isConnected) notice('逻辑模型连接成功');
    } catch (e) {
      if (probe.isConnected) notice(e.message);
    } finally {
      probe.disabled = false;
    }
  });
  link.append(probe);
  const writing = group('单元剧篇幅与导演规则');
  const { wrap: genreWrap, genre, rule, adult } = genreFields('默认故事类型', s);
  writing.append(adult.wrap, el('small', null, '自然发展随剧情推进，重点描写会把亲密互动写进章节大纲。高 OOC 题材开局默认勾选番外模式。'), genreWrap);
  rule.addEventListener('change', () => {
    s.customGenreRule = rule.value;
    save();
  });
  add(writing, 'narrativeMode', '叙事偏好', 'select', { items: NARRATIVE_MODES });
  writing.append(el('small', null, '同步影响正文与裁判。互动小说侧重人物和选择，均衡兼顾世界细节，深度设定可展开原理。目标字数不变。'));
  add(writing, 'length', '目标字数', 'select', { items: LENGTHS });
  writing.append(el('small', null, '同时调整普通格的剧情进度。长篇可以转场，关键选择仍由你决定。闲聊和羁绊互动可以慢慢来。'));
  add(writing, 'notes', '结构与风格补充', 'textarea', {
    placeholder: '例如：使用有限第三人称，保留对话留白。',
  });
  const picker = field('格子类型', 'select', 'story', { items: {} });
  const editor = field('类型导演提示词', 'textarea', '');
  const populate = () =>
    (editor.control.value = resolveTemplate(s, picker.control.value, genre.value));
  function updateTypes() {
    const selected = picker.control.value || 'story';
    const items = Object.keys(TYPES).map((type) => {
      const [icon, name] = getNodeMeta(type, genre.value);
      return [type, icon + ' ' + name];
    });
    setOptions(picker.control, items);
    picker.control.value = selected;
    populate();
  }
  updateTypes();
  function saveGenre() {
    s.adultMode = adult.control.value;
    s.genre = genre.value;
    updateTypes();
    save();
  }
  genre.addEventListener('change', saveGenre);
  adult.control.addEventListener('change', saveGenre);
  picker.control.addEventListener('change', populate);
  function clearTemplate() {
    delete s.genreTemplates?.[genre.value]?.[picker.control.value];
  }
  editor.control.addEventListener('change', () => {
    const text = editor.control.value.trim();
    if (text) {
      s.genreTemplates ??= {};
      s.genreTemplates[genre.value] ??= {};
      s.genreTemplates[genre.value][picker.control.value] = text;
    } else {
      clearTemplate();
    }
    populate();
    save();
  });
  writing.append(
    picker.wrap,
    editor.wrap,
    button('恢复此类型默认词', () => {
      clearTemplate();
      populate();
      save();
    }),
    button('恢复此题材全部格子默认词', () => {
      if (typeof globalThis.confirm === 'function' &&
          !globalThis.confirm('确定恢复「' + getGenre(genre.value).name + '」的全部格子默认词？该题材的自定义导演词将被清除。')) return;
      delete s.genreTemplates?.[genre.value];
      populate();
      save();
    }),
  );
  const chapter = group('副本设置');
  add(chapter, 'recommendChapters', '开启新副本时推荐 3 条剧情方向（多 1 次轻量请求）', 'checkbox');
  add(chapter, 'actionMode', '点击行动选项后', 'select', {
    items: { send: '直接发送', draft: '填入输入框，手动发送' },
  });
  add(chapter, 'layers', '默认总层数（含起点）', 'select', {
    items: layerItems,
  });
  const { width, ends } = sizeFields(s, true);
  chapter.append(width.wrap, ends.wrap);
  for (const control of [width.control, ends.control]) {
    control.addEventListener('change', () => {
      s.maxPerLayer = Number(width.control.value);
      s.endings = Number(ends.control.value);
      save();
    });
  }

  const context = group('上下文读取');
  add(context, 'character', '读取角色卡', 'checkbox');
  add(context, 'lore', '读取激活的世界书', 'checkbox');
  add(context, 'nativeLoreScan', '使用酒馆原生世界书扫描（高级）', 'checkbox');
  context.append(el('small', null, '默认使用酒馆原生完整扫描并自动排除专属配置书。若遇到第三方扩展副作用，可关闭此项切换为轻量只读匹配器。仅提供扫描接口且无法加载酒馆模块的适配器仍会调用适配器扫描。'));
  add(context, 'recent', '近期消息条数', 'number', { min: 0, max: 100, required: true });
  add(context, 'chars', '每种来源字数上限', 'number', { min: 100, max: 100000, required: true });

  if (actions.promptStats) context.append(promptStatsPanel(actions.promptStats));

  const display = group('界面显示');
  add(display, 'showFogTitles', '显示迷雾格标题', 'checkbox');
  display.append(el('small', null, '主地图显示已有标题。开启后，新开局和重绘会请 AI 为远处普通格起名，输出会稍长。'));
  add(display, 'floatingMap', '显示悬浮路线图', 'checkbox');
  add(display, 'hideFloatingPill', '隐藏悬浮按钮', 'checkbox');
  add(display, 'checkColor', '勾选框选中底色', 'select', { items: CHECK_COLORS });
  add(display, 'achievementView', '成就查看模式', 'select', { items: ACHIEVEMENT_VIEWS });
  display.append(el('small', null, '沉浸模式只展示已获经历与笼统进展。提示模式会在公开或已解锁终点显示目标名称、核心标识与三态图标，不透露分值、攻略或未揭晓内容。'));
  add(display, 'achievementPopup', '成就达成弹窗', 'checkbox');
  add(display, 'achievementProgressToast', '部分进度微提示', 'checkbox');
  add(display, 'achievementFloorBadges', 'AI 楼层迷你勋章', 'checkbox');
  add(display, 'achievementSound', '成就达成音效', 'checkbox');
  add(display, 'achievementEndingAnim', '首次结章结算动画', 'checkbox');

  const tabs = el('div', 'settings-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', '设置分类');
  const pages = [
    ['常规', general, display],
    ['API 连接', link],
    ['剧情导演', writing],
    ['副本', chapter],
    ['上下文', context],
    ['世界书', promptBookPanel(bookStatus, refreshBook)],
  ];
  function select(name) {
    active = name;
    pages.forEach(([label, ...groups], i) => {
      tabs.children[i].setAttribute('aria-pressed', String(label === active));
      for (const group of groups) group.hidden = label !== active;
    });
  }
  container.append(tabs);
  for (const [name, ...groups] of pages) {
    tabs.append(button(name, () => select(name), 'tab'));
    container.append(...groups);
  }
  select(active);
}
