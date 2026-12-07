import { TYPES, LENGTHS, LAYER_OPTIONS } from './types.js';
import { el, button, notice } from './dom.js';

export function field(label, kind, value, options = {}) {
  const wrap = el('label', 'field'),
    title = el('span', null, label);
  const control = el(kind === 'select' ? 'select' : kind === 'textarea' ? 'textarea' : 'input');
  if (control.tagName === 'INPUT') control.type = kind;
  if (kind === 'select')
    for (const [key, name] of Object.entries(options.items)) {
      const option = el('option', null, name);
      option.value = key;
      control.append(option);
    }
  if (kind === 'checkbox') {
    control.checked = !!value;
    wrap.classList.add('sg-check');
  } else control.value = value ?? '';
  for (const key of ['min', 'max', 'step', 'placeholder', 'autocomplete', 'required'])
    if (key in options) control[key] = options[key];
  wrap.append(title, control);
  return { wrap, control };
}
export function renderSettings(container, s, { save, profiles, test, loadModels }) {
  container.replaceChildren();
  let request = null;
  function group(title) {
    const g = el('fieldset', 'settings-group');
    g.append(el('legend', null, title));
    container.append(g);
    return g;
  }
  function add(g, key, label, kind, options = {}) {
    const { wrap, control } = field(label, kind, s[key], options);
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
      s[key] =
        kind === 'checkbox'
          ? control.checked
          : kind === 'number'
            ? Number(control.value)
            : control.value;
      if (key === 'mode') request?.abort();
      save();
      if (key === 'mode') renderSettings(container, s, { save, profiles, test, loadModels });
    });
    return control;
  }
  const link = group('逻辑裁判');
  add(link, 'enabled', '启用剧情棋盘', 'checkbox');
  add(link, 'postTurn', '回复后自动结算线索与隐藏路线', 'checkbox');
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
    const picker = field('可用模型', 'select', '', { items: {} });
    const model = field('模型名', 'text', s.model, { placeholder: '也可手动填写' });
    const status = el('small', 'model-status');
    status.setAttribute('role', 'status');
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
          { ...s, url: url.value.trim(), key: key.value.trim() },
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
    for (const control of [url, key]) {
      control.addEventListener('input', () => {
        request?.abort();
        request = null;
        load.disabled = false;
        status.textContent = '';
        ids = [];
        updatePicker();
      });
    }
    const modelActions = el('div', 'model-actions');
    modelActions.append(load, status);
    link.append(modelActions, picker.wrap, model.wrap);
    add(link, 'temperature', '温度', 'number', { min: 0, max: 2, step: 0.1, required: true });
  }
  add(link, 'timeout', '超时（秒）', 'number', { min: 1, max: 600, required: true });
  add(link, 'tokens', '最大输出 Token', 'number', {
    min: 0,
    max: 131072,
    placeholder: '0 或留空表示使用接口默认',
  });
  const probe = button('测试连接', async () => {
    probe.disabled = true;
    try {
      await test();
      notice('逻辑模型连接成功');
    } catch (e) {
      notice(e.message);
    } finally {
      probe.disabled = false;
    }
  });
  link.append(probe);
  const writing = group('单元剧篇幅与导演规则');
  add(writing, 'length', '目标字数', 'select', { items: LENGTHS });
  add(writing, 'notes', '结构与风格补充', 'textarea', {
    placeholder: '例如：使用有限第三人称，保留对话留白。',
  });
  const picker = field('格子类型', 'select', 'story', {
    items: Object.fromEntries(Object.entries(TYPES).map(([k, t]) => [k, t[0] + ' ' + t[1]])),
  });
  const editor = field('类型导演提示词', 'textarea', '');
  const populate = () =>
    (editor.control.value = s.templates[picker.control.value] || TYPES[picker.control.value][3]);
  populate();
  picker.control.addEventListener('change', populate);
  editor.control.addEventListener('change', () => {
    s.templates = { ...s.templates, [picker.control.value]: editor.control.value };
    save();
  });
  writing.append(
    picker.wrap,
    editor.wrap,
    button('恢复此类型默认词', () => {
      delete s.templates[picker.control.value];
      populate();
      save();
    }),
    button('恢复全部八种默认词', () => {
      s.templates = {};
      populate();
      save();
    }),
  );
  const chapter = group('副本与上下文');
  add(chapter, 'floatingMap', '显示悬浮路线图', 'checkbox');
  add(chapter, 'actionMode', '点击行动选项后', 'select', {
    items: { send: '直接发送', draft: '填入输入框，手动发送' },
  });
  add(chapter, 'layers', '默认总层数（含起点）', 'select', {
    items: LAYER_OPTIONS,
  });
  add(chapter, 'endings', '默认终点数', 'select', {
    items: { 0: 'AI 决定（1–3）', 1: '1 个', 2: '2 个', 3: '3 个' },
  });
  add(chapter, 'character', '读取角色卡', 'checkbox');
  add(chapter, 'lore', '读取激活的世界书', 'checkbox');
  add(chapter, 'recent', '近期消息条数', 'number', { min: 0, max: 100, required: true });
  add(chapter, 'chars', '每种来源字数上限', 'number', { min: 100, max: 100000, required: true });
}
