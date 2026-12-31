import { awaitingCoopReply } from './board.js';
import { retainedEvent, scheduledEvent } from './coop-opening.js';
import { COOP_THRESHOLDS, COOP_TRIGGERS, coopTrigger } from './coop-model.js';
import { el, button, notice } from './dom.js';
import { roleImporter } from './ui-role-import.js';
import { field, promptBookPanel } from './ui-settings.js';

const tabs = [['roles', '管理角色'], ['event', '当前事件'], ['history', '历阶摘要'], ['settings', 'Coop 设置']];
export const stageNames = { opening: '切入', question: '等待回应', resolution: '承接结果', completed: '已归档', failed: '失败归档', missed: '已错失' };
export const relationshipNames = { friend: '挚友/伙伴', lover: '恋人' };
const splitList = value => value.split(/[、,，\n]+/u).map(s => s.trim()).filter(Boolean);

function fold(title) {
  const details = el('details', 'coop-fold');
  details.append(el('summary', null, title));
  return details;
}

function card(title) {
  const section = el('section', 'coop-card');
  section.append(el('h3', null, title));
  return section;
}

// All mutations go through the host's chat-bound save and replay path.
function actionButton(label, perform, success) {
  const control = button(label, async () => {
    if (control.disabled) return;
    control.disabled = true;
    try {
      const result = await perform();
      if (success && !result?.retried) notice(success);
    } catch (error) {
      notice(error?.message || String(error));
    } finally {
      control.disabled = false;
    }
  });
  return control;
}

export function archiveButton(label, event, dispatch) {
  return actionButton(label, async () => {
    const result = await dispatch({ type: 'archive', id: event.characterId });
    if (result?.retried) return;
    notice(result?.archived === false ? '本楼结算已补齐，当前阶仍在演出中。' : '已补齐本阶归档');
  });
}

export function relationshipBar(node, dispatch) {
  const event = node?.coop;
  if (!dispatch || !event?.requiresRelationship || event.confirmedRelationship || event.status !== 'active') return null;
  const bar = el('div', 'coop-confirm');
  bar.append(el('strong', null, (event.characterName || '当前角色') + ' · 确认关系'));
  for (const [relationship, name] of Object.entries(relationshipNames)) {
    const confirm = actionButton('确认为' + name, () => dispatch({ type: 'confirm', id: event.characterId, relationship }), '已确认为' + name);
    confirm.disabled = !event.playerResponded;
    bar.append(confirm);
  }
  if (!event.playerResponded) bar.append(el('small', null, '在正文中回应角色后可确认关系。'));
  else bar.append(el('small', 'coop-muted', '归档前可在当前事件中改选。演完最后一轮后，可按本楼归档。'));
  return bar;
}

function profileForm(profile, dispatch, drafts, captures) {
  const draftKey = profile?.id ?? null;
  const draft = drafts.get(draftKey);
  const box = fold(profile ? '编辑角色' : '添加剧情人物');
  if (draft) box.open = true;
  const name = field('主名', 'text', draft?.name ?? profile?.name, { required: true });
  const aliases = field('别名（最多 12 个）', 'text', draft?.aliases ?? profile?.aliases?.join('、'), { placeholder: '用顿号或逗号分隔' });
  const notes = field('补充设定', 'textarea', draft?.notes ?? profile?.notes);
  box.append(name.wrap, aliases.wrap, notes.wrap);
  let rankPlan = profile?.rankPlan ?? draft?.rankPlan ?? 4;
  let initial;
  const values = () => ({
    name: name.control.value, aliases: aliases.control.value, notes: notes.control.value,
    rankPlan, initial: initial?.control.value,
  });
  const remember = () => drafts.set(draftKey, values());
  if (!profile) {
    const plans = el('fieldset', 'coop-plans');
    plans.append(el('legend', null, '阶数方案'));
    const preview = el('small', 'coop-preview');
    const update = () => {
      preview.textContent = '门槛 ' + COOP_THRESHOLDS[rankPlan].join(' / ') + ' · Rank ' + (rankPlan - 1) + ' 确认关系';
    };
    for (const count of [4, 7, 10]) {
      const label = el('label', 'coop-plan');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'sg-new-coop-rank';
      radio.value = String(count);
      radio.checked = count === rankPlan;
      radio.addEventListener('change', () => {
        if (radio.checked) { rankPlan = count; update(); remember(); }
      });
      label.append(radio, el('span', null, count + ' 阶'));
      plans.append(label);
    }
    update();
    plans.append(preview);
    initial = field('初始好感', 'number', draft?.initial ?? 0, { min: 0, max: 100, step: 1, required: true });
    box.append(plans, initial.wrap);
    box.append(el('small', 'coop-muted', '建档后不能更改阶数或初始好感。达到门槛时好感封顶，超出部分不保留。'));
  } else {
    box.append(el('small', null, '已锁定 ' + rankPlan + ' 阶方案'));
  }
  // Some autofill tools set .value without dispatching input or change.
  const rendered = JSON.stringify(values());
  captures.set(draftKey, () => {
    if (JSON.stringify(values()) !== rendered) remember();
  });
  for (const f of [name, aliases, notes, initial].filter(Boolean)) {
    f.control.addEventListener('input', remember);
    f.control.addEventListener('change', remember);
  }
  box.append(actionButton(profile ? '保存角色修改' : '添加角色', async () => {
    if (!name.control.value.trim()) throw new Error('请填写角色主名');
    const list = [...new Set(splitList(aliases.control.value || ''))];
    if (list.length > 12) throw new Error('每位角色最多可填写 12 个别名');
    const data = { name: name.control.value.trim(), aliases: list, notes: (notes.control.value || '').trim() };
    if (profile) return dispatch({ type: 'edit', id: profile.id, ...data });
    const affinity = Number(initial.control.value);
    if (String(initial.control.value).trim() === '' || !Number.isInteger(affinity) || affinity < 0 || affinity > 100)
      throw new Error('初始好感须为 0 到 100 的整数');
    return dispatch({ type: 'add', ...data, rankPlan, initialAffinity: affinity });
  }, profile ? '已保存角色修改' : '已添加角色'));
  function fill(data) {
    name.control.value = data.name;
    aliases.control.value = data.aliases;
    notes.control.value = data.notes;
    box.open = true;
    remember();
    name.control.focus();
  }
  return { box, fill, values };
}

export function coopNodeStatus(node) {
  const status = node.coop.status;
  if (status === 'completed') return '已完成';
  if (status === 'failed') return '失败待重试同阶';
  if (status === 'missed' || node.status === 'missed') return '已错失';
  if (status === 'active') return '正在格内演出';
  return node.status === 'available' ? '可前往' : '迷雾';
}

const triggerHelp = {
  map: '互动达到门槛后，在新副本表单勾选角色，再前往地图上的 💎 羁绊格。',
  manual: '选择就绪人物后，下次发送时尝试演出首轮。现场不合适时保留企划，可手动沿用或取消。',
  auto: '新副本不生成羁绊格。章间有就绪人物时，生成前根据玩家输入和现场判断时机，主对话 AI 自然写出首轮。',
  always: '新副本不生成羁绊格。副本中和章间都在生成前选人并企划，首轮随正常剧情一起写出。只有实际演出后才暂停路线。',
};

function rolePage(body, characters, nodes, queue, dispatch, locate, focusCharacter, drafts, captures, actions, mode, trigger) {
  const create = profileForm(null, dispatch, drafts, captures);
  if (!characters.length) {
    create.box.open = true;
    body.append(el('p', 'coop-muted', '本聊天尚未添加剧情人物。'));
  }
  if (actions.roleBookNames) body.append(roleImporter(actions, create));
  body.append(create.box, el('small', 'coop-muted', '角色在本聊天生效。' + triggerHelp[mode]));
  for (const p of characters) {
    const node = nodes.find(n => n.coop.characterId === p.id);
    const box = card(p.name);
    if (p.aliases?.length) box.append(el('small', null, '别名 · ' + p.aliases.join('、')));
    const next = COOP_THRESHOLDS[p.rankPlan]?.[p.rank];
    const row = el('div', 'coop-line');
    row.append(el('strong', null, '好感 ' + p.affinity + '/100'), el('span', null, 'Rank ' + p.rank + '/' + p.rankPlan));
    if (p.locked) row.append(el('span', 'coop-badge', '已锁定'));
    const meter = el('progress', 'coop-meter');
    meter.setAttribute('aria-label', p.name + '的好感度');
    meter.max = 100;
    meter.value = p.affinity;
    box.append(row, meter, el('small', null, next === undefined ? '已达最高阶' : '下一阶门槛 ' + next));
    if (p.locked) box.append(el('small', 'coop-muted', '已到升阶门槛。好感增减只记入历史，完成本阶事件后恢复变化。'));
    if (node) {
      const state = coopNodeStatus(node);
      box.append(el('p', null, '已编入本章第 ' + (node.layer + 1) + ' 层 · ' + state),
        button('定位到路线图', () => locate(node.id)));
    }
    if (queue.includes(p.id)) {
      const ready = mode === 'always' ? '已就绪 · 等待合适时机' : mode === 'auto' ? '已就绪 · 等待章间时机' : mode === 'manual' ? '已就绪' : '已就绪 · 待编入下章';
      box.append(el('p', null, p.failures?.some(f => f.rank === p.pendingTargetRank) ? '失败待重试同阶' : ready));
      trigger(box, p);
    }
    const remove = fold('删除角色');
    remove.classList.add('sg-delete-role');
    remove.children[0].classList.add('sg-danger');
    const confirm = actionButton('确认删除角色', () => dispatch({ type: 'delete', id: p.id }), '已删除角色');
    confirm.classList.add('sg-danger');
    remove.append(el('p', null, '从当前聊天的 Coop 档案中移除「' + p.name + '」。'), confirm);
    box.append(profileForm(p, dispatch, drafts, captures).box, remove);
    body.append(box);
    if (p.id === focusCharacter) {
      box.tabIndex = -1;
      box.focus();
      box.scrollIntoView?.({ block: 'nearest' });
    }
  }
}

function eventPage(body, coop, nodes, current, snapshot, queue, actions, dispatch, locate, mode, trigger) {
  const { board } = snapshot;
  const scheduled = scheduledEvent(snapshot, { coopTrigger: mode });
  if (scheduled) {
    const { characterName, characterId, capsule } = scheduled.slot;
    const box = card(characterName + ' · ' + capsule.title);
    box.append(el('p', null, '已安排。下一次发送时尝试演出首轮，若未演出可再沿用企划。'),
      actionButton('暂不演出', () => dispatch({ type: 'dismiss', id: characterId }), '已取消安排，角色仍在就绪队列。'),
      actionButton('重新生成未演部分', () => dispatch({ type: 'regenerate', id: characterId }), '已更新计划'));
    body.append(box);
    return;
  }
  if (!current || (current.coop.status !== 'active' && mode !== 'map')) {
    const placed = card('本章已编入的羁绊格');
    if (!nodes.length) placed.append(el('p', 'coop-muted', '本章尚未编入羁绊格。'));
    for (const node of nodes) {
      const row = el('div', 'coop-line');
      row.append(el('span', null, '第 ' + (node.layer + 1) + ' 层 · ' + node.coop.characterName + ' · ' + coopNodeStatus(node)),
        button('定位到路线图', () => locate(node.id)));
      placed.append(row);
    }
    const ready = card(mode === 'map' ? '已达门槛 · 待编入下个副本' : '已达门槛 · ' + COOP_TRIGGERS[mode]);
    if (mode !== 'map') ready.append(el('small', 'coop-muted', triggerHelp[mode]));
    for (const id of queue) {
      const p = coop.characters[id];
      ready.append(el('p', null, p.name + ' · Rank ' + p.pendingTargetRank));
      trigger(ready, p);
    }
    if (!queue.length) ready.append(el('p', 'coop-muted', mode === 'map' ? '当前没有待编入的角色。' : '当前没有就绪角色。'));
    if (nodes.length || mode === 'map') body.append(placed);
    body.append(ready);
    return;
  }

  const e = current.coop;
  const capsule = e.capsule ?? coop.capsules?.[e.characterId];
  const box = card(e.characterName + ' · Rank ' + e.targetRank + ' · ' + (current.title || capsule?.title || '羁绊事件'));
  box.append(el('p', null, coopNodeStatus(current) + ' · 已演 ' + e.turnsPlayed + '/' + e.totalTurns + ' 轮'));
  if (e.stage) box.append(el('p', null, '当前阶段 · ' + (stageNames[e.stage] || e.stage)));
  if (e.confirmedRelationship)
    box.append(el('p', null, '已确认关系 · ' + relationshipNames[e.confirmedRelationship]));
  const confirmation = relationshipBar(current, dispatch);
  if (confirmation) box.append(confirmation);
  if (e.status === 'active') {
    const line = el('div', 'coop-line');
    if (e.confirmedRelationship && e.requiresRelationship && e.playerResponded)
      line.append(actionButton('撤销确认并重新选择', () =>
        dispatch({ type: 'reconsider', id: e.characterId }), '已撤销确认，请重新选择关系'));
    if (e.confirmedRelationship && e.turnsPlayed >= e.totalTurns)
      line.append(el('small', null, '可核对当前楼层正文并补齐归档。'));
    if (board.standaloneCoop && awaitingCoopReply(e) && !actions.missingSettlement?.(snapshot))
      line.append(el('small', null, e.inlineOpening
        ? '首轮已随本楼剧情演出。可以直接回应，暂缓会保留原文并恢复原进度。'
        : '事件已安排。回到聊天发送下一条消息开始演出。'),
        actionButton('暂不演出', () => dispatch({ type: 'dismiss', id: e.characterId }), '已返回原进度，角色仍在就绪队列。'));
    else line.append(archiveButton('核对并补齐归档', e, dispatch));
    box.append(line);
    const retry = fold('核对失败并重试同阶');
    const reason = field('本次失败的实际后果', 'textarea', '');
    retry.append(reason.wrap, actionButton('核对失败并记录', () => {
      const text = reason.control.value.trim();
      if (!text) throw new Error('请填写本次失败的实际后果');
      return dispatch({ type: 'fail', id: e.characterId, reason: text });
    }, '已记录本次失败'));
    const regenerate = fold('重新生成未演部分');
    const extra = field('额外要求（可留空）', 'textarea', '');
    regenerate.append(extra.wrap, actionButton('生成未演部分', () =>
      dispatch({ type: 'regenerate', id: e.characterId, extra: extra.control.value.trim() }), '已重新生成未演部分'));
    if (!board.standaloneCoop || !awaitingCoopReply(e))
      box.append(actions.missingSettlement?.(snapshot) ? el('small', null, '请先补结算本楼，再记录失败。') : retry);
    if (e.turnsPlayed < e.totalTurns) box.append(regenerate);
  }
  const boon = board.flags.find(f => f.id === e.boonId);
  box.append(el('p', null, '羁绊筹码 · ' + (boon?.text ?? (e.status === 'completed' ? e.boonHint || '已写入棋盘' : '尚未兑现'))));
  const spoilers = fold('幕后计划（含剧透）');
  if (capsule) {
    for (const [label, value] of [['事件形式', capsule.form], ['核心问题', capsule.coreIssue], ['成长目标', capsule.growthGoal],
      ['演出方向', capsule.promptDirection], ['羁绊筹码', capsule.boonIdea]])
      if (value) spoilers.append(el('p', null, label + ' · ' + value));
    (capsule.beatPlan ?? []).forEach((beat, i) => spoilers.append(el('p', null, '第 ' + (i + 1) + ' 轮 · ' + beat)));
  }
  box.append(spoilers);
  body.append(box);
}

const summaryFields = [['choice', '玩家选择'], ['result', '局部结果'], ['change', '人物变化'],
  ['openThreads', '未解决伏笔'], ['resolvedThreads', '已回收伏笔']];

function historyPage(body, characters, view, dispatch, refresh, history = []) {
  if (!characters.length) {
    body.append(el('p', 'coop-muted', '添加剧情人物后可在此查看历阶摘要。'));
    return;
  }
  const p = characters.find(c => c.id === view.character) ?? characters[0];
  const picker = field('选择角色', 'select', p.id, { items: characters.map(c => [c.id, c.name]) });
  picker.control.addEventListener('change', () => { view.character = picker.control.value; refresh(); });
  body.append(picker.wrap, el('p', null, '关系路线 · ' + (relationshipNames[p.relationship] || '尚未确认')));
  const summaries = p.summaries ?? [];
  const threads = new Set(), details = new Set();
  for (const s of summaries) {
    if (s.change) details.add(s.change);
    for (const thread of s.openThreads ?? []) threads.add(thread);
    for (const thread of s.resolvedThreads ?? []) threads.delete(thread);
  }
  body.append(el('p', null, '已公开人物细节 · ' + ([...details].join('；') || '暂无')),
    el('p', null, '未回收伏笔 · ' + ([...threads].join('；') || '暂无')));
  for (const s of summaries) {
    const box = card('Rank ' + s.rank);
    if (s.summary) box.append(el('p', null, s.summary));
    const edit = fold('修正本阶摘要');
    const controls = {};
    for (const [key, label] of [['summary', '本阶摘要'], ...summaryFields]) {
      const list = key === 'openThreads' || key === 'resolvedThreads';
      const value = list ? (s[key] ?? []).join('\n') : s[key] ?? '';
      if (value && key !== 'summary') box.append(el('p', null, label + ' · ' + value));
      const f = field(label, 'textarea', value, list ? { placeholder: '每行一条伏笔' } : {});
      edit.append(f.wrap);
      controls[key] = () => list ? f.control.value.split('\n').map(t => t.trim()).filter(Boolean) : f.control.value.trim();
    }
    edit.append(actionButton('保存本阶修正', () => dispatch({ type: 'correct', id: p.id, rank: s.rank,
      summary: Object.fromEntries(Object.entries(controls).map(([key, read]) => [key, read()])) }), '已保存摘要修正'));
    box.append(edit);
    body.append(box);
  }
  const failures = card('失败事件 · 未升阶');
  for (const f of p.failures ?? []) failures.append(el('p', null, 'Rank ' + f.rank + ' · ' + f.reason));
  if (!p.failures?.length) failures.append(el('p', 'coop-muted', '暂无失败记录。'));
  const detailsLog = fold('好感结算明细（最近 30 楼）');
  const score = n => n > 0 ? '+' + n : String(n);
  let hasDetails = false;
  for (const { floor, entries, status } of history.slice().reverse()) {
    const entry = entries.find(e => e.id === p.id);
    if (!entry) continue;
    const { delta, proposed, reason, frozen } = entry;
    hasDetails = true;
    let label;
    if (status === 'disabled') label = '已关闭自动结算';
    else if (status === 'missing') label = '未结算 · 未找到本楼结算记录';
    else if (status === 'omitted') label = '好感漏判 · 缺少好感字段';
    else if (frozen) label = '冻结 · 实际变化 0' + (proposed == null ? '' : '，建议 ' + score(proposed));
    else if (proposed == null) label = '未列入本楼评分';
    else if (proposed === 0) label = '已判 0 分';
    else label = '实际变化 ' + score(delta) + (delta === proposed ? '' : '，建议 ' + score(proposed));
    detailsLog.append(el('p', null, '第 ' + floor + ' 楼 · ' + label + (reason ? ' · ' + reason : '')));
  }
  if (!hasDetails) detailsLog.append(el('p', 'coop-muted', '暂无本角色的楼后结算记录。'));
  body.append(detailsLog);
  const changes = card('好感变化记录（最近 30 次）');
  const logs = (p.affinityLog ?? []).slice(-30).reverse();
  const description = l => '第 ' + l.floor + ' 楼 · ' + (l.frozen ? '锁定，已跳过' : (l.delta > 0 ? '+' : '') + l.delta) +
    ' · 好感 ' + l.affinity + '/100 · ' + l.reason;
  for (const l of logs) {
    changes.append(el('p', null, description(l)));
    if (l.frozen && Number.isSafeInteger(l.proposed))
      changes.append(el('small', 'coop-muted', '裁判建议 ' + (l.proposed > 0 ? '+' : '') + l.proposed + '，实际变化 0'));
  }
  if (!logs.length) changes.append(el('p', 'coop-muted', '暂无好感变化记录。'));
  const recent = fold('最近互动处理');
  recent.append(el('p', null, logs.length ? description(logs[0]) : '尚无互动。'));
  changes.append(recent);
  body.append(failures, changes);
}

function downloadRoster(json, name) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = el('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0); }
}

function showRestorePreview(panel, before, after, download, confirm) {
  const old = before.characters, next = after.characters;
  const added = Object.values(next).filter(c => !Object.hasOwn(old, c.id));
  const removed = Object.values(old).filter(c => !Object.hasOwn(next, c.id));
  const changed = Object.values(next).filter(c => Object.hasOwn(old, c.id) &&
    JSON.stringify([old[c.id], before.capsules[c.id]]) !== JSON.stringify([c, after.capsules[c.id]]));
  panel.replaceChildren(el('strong', null, '确认替换本聊天的 Coop 档案'),
    el('p', null, '角色 ' + Object.keys(old).length + ' → ' + Object.keys(next).length +
      ' 人。恢复会替换角色、好感、归档与事件企划，可能撤下不再符合条件的羁绊格。'));
  for (const [label, list] of [['新增', added], ['更新', changed], ['移除', removed]]) {
    if (!list.length) continue;
    const names = list.map(c => {
      if (list !== changed) return c.name;
      const prev = old[c.id];
      return (prev.name === c.name ? c.name : prev.name + ' → ' + c.name) +
        '（Rank ' + prev.rank + ' → ' + c.rank + '，好感 ' + prev.affinity + ' → ' + c.affinity + '）';
    });
    panel.append(el('p', null, label + ' ' + list.length + ' 人 · ' + names.join('、')));
  }
  const approve = actionButton('确认恢复', confirm);
  approve.classList.add('sg-danger');
  const line = el('div', 'coop-line');
  line.append(actionButton('先下载当前备份', download),
    button('取消恢复', () => panel.replaceChildren()), approve);
  panel.append(line);
}

function settingsPage(body, snapshot, settings, actions, dispatch) {
  const defaults = card('事件与好感');
  const mode = coopTrigger(settings);
  const editable = [
    ['coopTrigger', field('羁绊事件触发方式', 'select', mode, { items: COOP_TRIGGERS })],
    ['coopTurns', field('新事件默认轮数', 'select', settings.coopTurns ?? 3, { items: [[3, '三轮'], [2, '两轮']] })],
    ['coopAutoSelect', field('开启新副本时默认勾选待编入 Coop', 'checkbox', settings.coopAutoSelect !== false)],
    ['coopIdleSettlement', field('无活跃副本时结算章间闲聊好感', 'checkbox', settings.coopIdleSettlement === true)],
  ];
  for (const [key, f] of editable) {
    if (key === 'coopAutoSelect' && mode !== 'map') continue;
    f.control.addEventListener('change', async () => {
      try {
        await dispatch({ type: 'settings', values: { [key]: key === 'coopTrigger' ? f.control.value : key === 'coopTurns' ? Number(f.control.value) : f.control.checked } });
      } catch (error) { notice(error?.message || String(error)); }
    });
    defaults.append(f.wrap);
    if (key === 'coopTrigger') defaults.append(el('small', 'coop-muted', triggerHelp[mode] + ' 已生成的羁绊格保持不变。'));
  }
  const backup = card('当前聊天 Coop 档案');
  const restore = field('恢复同聊天档案', 'file');
  const preview = el('div', 'coop-fold');
  const download = async name => downloadRoster(await actions.coop({ type: 'export' }), name);
  preview.setAttribute('aria-live', 'polite');
  restore.control.accept = 'application/json,.json';
  restore.control.addEventListener('change', async () => {
    const file = restore.control.files?.[0];
    if (!file) return;
    preview.replaceChildren();
    restore.control.disabled = true;
    try {
      const text = await file.text();
      if (!preview.isConnected) return;
      const restoreFile = async () => {
        await dispatch({ type: 'import', text });
        notice('已恢复当前聊天档案');
      };
      // The extension host provides ownership and full data validation before
      // preview. Standalone renderers may instead provide their own import UI.
      if (!actions.previewCoopImport) return await restoreFile();
      const incoming = actions.previewCoopImport(text);
      showRestorePreview(preview, snapshot.coop, incoming,
        () => download('StoryGrid-Coop-before-restore-' + Date.now() + '.json'), restoreFile);
    }
    catch (error) { notice(error?.message || String(error)); }
    finally { restore.control.value = ''; restore.control.disabled = false; }
  });
  backup.append(actionButton('导出当前聊天 Coop 档案', () => download('StoryGrid-Coop.json'),
    '已导出当前聊天档案'), restore.wrap, preview);
  const diagnostics = fold('运行状态与诊断');
  const characters = Object.values(snapshot.coop?.characters ?? {});
  const rollback = snapshot.staleSettlement, saveError = actions.lastSaveError?.();
  diagnostics.append(el('p', null, '保存状态 · ' + (actions.coopSaving?.() ? '正在保存' : '当前无待保存操作')),
    el('p', null, '角色 ' + characters.length + ' 人 · 锁定 ' + characters.filter(p => p.locked).length + ' 人'),
    el('p', null, '回退记录 · ' + (rollback ? '第 ' + (rollback.index + 1) + ' 楼结算待更新' : actions.missingSettlement?.(snapshot) ? '本楼未结算，请先补结算' : '当前无待更新结算')));
  if (saveError) diagnostics.append(el('p', null, '最近保存异常 · 第 ' + saveError.floor + ' 楼 · ' +
    (saveError.confirmedMissing ? '已核对未写入' : saveError.rolledBack ? '已回滚' : '待刷新核对') + ' · ' + saveError.message));
  const raw = fold('原始 JSON');
  raw.append(el('pre', null, JSON.stringify({ coop: snapshot.coop ?? {}, staleSettlement: rollback, saveError, revision: snapshot.revision }, null, 2)));
  diagnostics.append(raw);
  body.append(defaults, backup, promptBookPanel(actions.bookStatus, () => actions.coop({ type: 'refreshBook' })), diagnostics);
}

export function renderCoop(body, { snapshot, settings, actions, view, refresh, locate, focusCharacter }) {
  const coop = snapshot.coop ?? {};
  const characters = Object.values(coop.characters ?? {});
  const queue = (coop.pendingQueue ?? []).filter(id => Object.hasOwn(coop.characters ?? {}, id));
  const board = snapshot.board;
  const nodes = Object.values(board?.nodes ?? {}).filter(n => n.type === 'coop' && n.coop).sort((a, b) => a.layer - b.layer || a.col - b.col);
  const current = nodes.find(n => n.id === board?.currentNodeId);
  const mode = coopTrigger(settings);
  function trigger(parent, character) {
    if (mode !== 'manual') return;
    const saved = retainedEvent(snapshot, settings, character.id);
    const start = actionButton((saved ? '沿用企划 · ' : '手动触发 · ') + character.name,
      () => dispatch({ type: 'trigger', id: character.id }));
    start.disabled = Boolean(scheduledEvent(snapshot, settings) || settings.enabled === false || snapshot.staleSettlement || actions.coopBusy?.() ||
      actions.missingSettlement?.(snapshot) || current?.coop.status === 'active' || (board?.status === 'active' && board.sideStory));
    parent.append(start);
    if (saved) {
      const cancel = actionButton('取消保留', () => dispatch({ type:'dismiss', id:character.id }), '已取消保留，角色仍然就绪。');
      cancel.disabled = start.disabled;
      parent.append(cancel, el('small', 'coop-muted', '已保留「' + saved.slot.capsule.title + '」，沿用无需重新企划。'));
    }
  }
  const nav = el('nav', 'coop-tabs');
  nav.setAttribute('aria-label', 'Coop 羁绊');
  for (const [key, label] of tabs) {
    const tab = button(label, () => { view.tab = key; refresh(); }, 'tab');
    tab.setAttribute('aria-pressed', String(key === view.tab));
    nav.append(tab);
  }
  body.classList.add('sg-coop');
  body.append(nav);
  const chat = actions.chatKey?.();
  if (view.draftOwner !== chat) {
    view.drafts = new Map();
    view.draftOwner = chat;
  }
  const drafts = view.drafts ??= new Map();
  async function dispatch(action) {
    if (actions.chatKey?.() !== chat) throw new Error('聊天已切换，请在当前聊天中重新打开表单');
    const result = await actions.coop(action);
    if (view.drafts === drafts && ['add', 'edit', 'delete', 'import'].includes(action.type)) {
      if (action.type === 'import') drafts.clear();
      else {
        const key = action.id ?? null;
        view.captureDrafts?.(key);
        drafts.delete(key);
      }
      delete view.captureDrafts;
    }
    if (actions.chatKey?.() === chat) {
      if (action.type === 'trigger' && !result?.retried) view.tab = 'event';
      refresh();
    }
    return result;
  }
  if (actions.coopBusy?.() && ['roles', 'event'].includes(view.tab))
    body.append(el('p', 'coop-muted', '正在准备羁绊事件…'), actionButton('中断生成', () => dispatch({ type: 'abort' })));
  if (view.tab === 'roles') {
    if (board?.standaloneCoop) body.append(button('查看演出中的羁绊事件', () => { view.tab = 'event'; refresh(); }));
    const captures = new Map();
    view.captureDrafts = except => {
      for (const [key, save] of captures) if (key !== except) save();
    };
    rolePage(body, characters, board?.standaloneCoop ? [] : nodes, queue, dispatch, locate, focusCharacter, drafts, captures, actions, mode, trigger);
  }
  if (view.tab === 'event') eventPage(body, coop, nodes, current, snapshot, queue, actions, dispatch, locate, mode, trigger);
  if (view.tab === 'history') historyPage(body, characters, view, dispatch, refresh, snapshot.affinityHistory);
  if (view.tab === 'settings') settingsPage(body, snapshot, settings, actions, dispatch);
}
