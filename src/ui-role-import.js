import { button, el } from './dom.js';
import { field } from './ui-settings.js';

// World books have no universal character schema. Keep suggestions editable
// and never use the displayed title or a guessed name as a persistent ID.
function suggestion(row, index) {
  const notes = typeof row.content === 'string' ? row.content.trim() : '';
  const title = String(row.comment || row.name || '').trim();
  const keys = (Array.isArray(row.key) ? row.key : []).filter(k => typeof k === 'string')
    .map(k => k.trim()).filter(k => k && !k.startsWith('/') && !/[、,，\n{}]/.test(k));
  const explicit = notes.match(/^(?:姓名|角色名|名字|name)\s*[:：]\s*([^\n\r，,。]{1,40})\s*$/im)?.[1]?.trim();
  const name = explicit || keys.find(k => title.includes(k)) || keys[0] || title;
  const aliases = [...new Set(keys)].filter(k => k !== name).slice(0, 12).join('、');
  return { title: title || name || '无标题条目 ' + (index + 1), name, aliases, notes, disabled: row.disable };
}

export function roleImporter(actions, create) {
  const root = el('div', 'role-import');
  const chat = actions.chatKey?.();
  let revision = 0;
  const current = token => token === revision && root.isConnected && actions.chatKey?.() === chat;
  function close() {
    revision++;
    root.replaceChildren(button('从世界书导入角色', open));
  }
  async function open() {
    const token = ++revision;
    const status = el('small', 'coop-muted', '正在读取世界书列表…');
    status.setAttribute('role', 'status');
    const panel = el('div');
    root.replaceChildren(button('取消导入', close), status, panel);
    try {
      const names = await actions.roleBookNames();
      if (!current(token)) return;
      if (!names.length) {
        status.textContent = '没有可用的世界书。';
        return;
      }
      const book = field('选择世界书', 'select', '', {
        items: [['', '请选择世界书'], ...names.map(name => [name, name])],
      });
      const entries = el('div');
      panel.append(book.wrap, entries);
      status.textContent = '只读取选中的世界书，无需全局启用。';
      book.control.addEventListener('change', async () => {
        const id = ++revision;
        entries.replaceChildren();
        const name = book.control.value;
        status.textContent = name ? '正在读取条目…' : '请选择世界书。';
        if (!name || !current(id)) return;
        try {
          const data = await actions.loadRoleBook(name);
          if (!current(id)) return;
          if (!data?.entries) throw new Error('世界书读取失败，请重新选择。');
          const rows = Object.values(data.entries).filter(row => row && typeof row === 'object').map(suggestion);
          status.textContent = rows.length ? '请自行辨别人物条目，关键词可能含非人名。填入后可编辑，点击“添加角色”才保存。' : '该世界书没有条目。';
          if (rows.length) picker(entries, rows, id);
        } catch (error) {
          if (current(id)) status.textContent = error.message;
        }
      });
    } catch (error) {
      if (current(token)) status.textContent = error.message;
    }
  }

  function picker(container, rows, token) {
    const search = field('搜索标题或关键词', 'search', '');
    const pick = field('选择人物条目', 'select', '', { items: [] });
    const preview = el('div');
    function filter() {
      const query = search.control.value.trim().toLowerCase();
      const options = [];
      rows.forEach((row, i) => {
        const { title, name, aliases } = row;
        if (!(title + ' ' + name + ' ' + aliases).toLowerCase().includes(query)) return;
        const option = el('option', null, (row.disabled ? '〔已停用〕' : '') + title + (name && !title.includes(name) ? ' · ' + name : ''));
        option.value = String(i);
        options.push(option);
      });
      const empty = el('option', null, options.length ? '请选择条目' : '没有匹配的条目');
      empty.value = '';
      pick.control.replaceChildren(empty, ...options);
      pick.control.value = '';
      preview.replaceChildren();
    }
    pick.control.addEventListener('change', () => {
      preview.replaceChildren();
      const row = rows[pick.control.value];
      if (!row) return;
      const { name, aliases, notes } = row;
      const old = create.values();
      const overwrite = old.name || old.aliases || old.notes;
      const fill = button(overwrite ? '替换草稿中的姓名、别名和设定' : '填入角色表单', () => {
        if (!current(token)) return;
        const draft = create.values();
        if (!overwrite && (draft.name || draft.aliases || draft.notes)) {
          pick.control.dispatchEvent(new Event('change'));
          return;
        }
        close();
        create.fill({ name, aliases, notes });
      });
      preview.append(el('strong', null, name || '请在表单中填写主名'),
        el('p', null, '别名 · ' + (aliases || '无')),
        el('div', 'role-preview', notes || '无补充设定'), fill);
    });
    search.control.addEventListener('input', filter);
    filter();
    container.append(search.wrap, pick.wrap, preview);
  }
  close();
  return root;
}
