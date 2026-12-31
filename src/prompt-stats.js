// Measure StoryGrid's own strings before host macros, presets and transport.
// Never retain the request, the reply or any identifiers from a chat.
export function promptMeter() {
  const sizes = {}, fields = [];
  function part(name, text, ...keys) {
    if (text) {
      sizes[name] = (sizes[name] ?? 0) + text.length;
      fields.push(...keys);
    }
    return text;
  }
  return { sizes, fields, part };
}

const names = {
  start:'开局与推荐', decide:'判路与填活', settle:'楼后结算', coop:'羁绊企划',
};
const modules = {
  decide:['剧情点','成就','羁绊','回响','往事补收','重绘'],
  settle:['剧情点','成就','羁绊','好感','回响','往事收集'],
  prose:['剧情点','经历','羁绊','回响','伏笔','终局'],
};

// An omitted optional key says nothing about whether the model reviewed it.
function fieldStatus(value, key) {
  if (value === undefined) return '未返回';
  if (key === 'coopOpened' && typeof value !== 'boolean') return '类型不符';
  if ((key === 'coopOpened' && value === false) ||
      (value === null && ['coopPlan','echoPick','echo','beatReview','achievements'].includes(key)) ||
      (Array.isArray(value) && !value.length) ||
      (key === 'coopEvent' && value?.progressed === false && value.completed === false))
    return '明确无变化';
  return '已返回';
}

export function createPromptStats() {
  const rows = [];
  function add(phase, label, total, sizes) {
    const skipped = (modules[phase] ?? []).filter(name => !sizes[name]);
    const rest = total - Object.values(sizes).reduce((sum, n) => sum + n, 0);
    if (rest > 0) sizes[phase === 'prose' ? '分隔符' : '其余指令与格式'] = rest;
    const row = { label, total, sizes, skipped, time:new Date().toLocaleTimeString() };
    rows.unshift(row);
    if (rows.length > 8) rows.pop();
    return row;
  }
  return {
    read: () => rows.slice(),
    clear: () => { rows.length = 0; },
    prose(text, sections) {
      if (!text) return;
      if (!sections) return add('snapshot', '正文 · 复用快照', text.length, { 快照:text.length });
      const { sizes, part } = promptMeter();
      for (const [key, value] of Object.entries(sections)) part(key, value);
      add('prose', '正文注入', text.length, sizes);
    },
    judge(phase, total, { sizes, fields }, label, review) {
      const row = add(label ? 'repair' : phase, label ?? names[phase], total, sizes);
      if (review) row.review = review;
      row.status = '等待返回';
      return answer => {
        const raw = answer?.decision ?? answer?.settlement ?? answer;
        row.status = raw ? '' : '未取得结果';
        if (raw) row.fields = Object.fromEntries(fields.map(key => [key, fieldStatus(raw[key], key)]));
      };
    },
  };
}
