import { getGenre, getNodeMeta, inertModelText, judgeMode, LAYER_RANGES, LENGTHS, normalizeLength, normalizeLayers } from './types.js';
import { actPhase, chapterIntent } from './chapter-plan.js';
import { pendingBeats } from './story-beats.js';
import { routes, visibleEnding } from './board.js';
import { chapterCoopIds } from './coop-model.js';
import { coopCandidates, generateChapterSkeleton } from './mapgen.js';
import { coopNodeStatus, relationshipNames, renderCoop } from './ui-coop.js';
import { el, button, notice, replyDetails } from './dom.js';
import { chapterSummary, chapterCarryOver, outcomeBadge, settlementNotice, settlementProgress } from './ui-choices.js';
import { field, genreFields, layerItems, mapApiItems, sizeFields } from './ui-settings.js';
import { groupedEarned } from './ui-achievements.js';
import { sourceId, visibleItems } from './achievements.js';

const states = {
  fog: '迷雾',
  available: '可前往',
  current: '当前位置',
  completed: '已走过',
  missed: '已错失',
};
function nodeStatus(b, n) {
  return n.hiddenEnding && !visibleEnding(b, n) ? '未解锁' : states[n.status];
}

function queueSignature(snapshot, ids) {
  const { coop } = snapshot;
  return JSON.stringify(ids.map(id => {
    const { name, pendingTargetRank } = coop.characters[id];
    return [id, name, pendingTargetRank];
  }));
}

export function presentation(b, n) {
  const unknown = n.type === 'mystery' && !n.revealed;
  const hidden = n.hiddenEnding && !visibleEnding(b, n);
  const visited = ['completed', 'current'].includes(n.status);
  const unreachedEnding = n.type === 'ending' && !visited;
  const clear = !unknown && !hidden && !unreachedEnding && (n.hydrated || visited);
  const [icon, name, color] = getNodeMeta(n.type, b);
  if (n.type === 'coop' && n.coop && (!clear || n.status === 'fog')) {
    const invitee = n.coop.characterName + ' · Rank ' + n.coop.targetRank;
    return {
      icon, typeName: name, color, title: n.hydrated ? n.title : invitee, clear: false,
      text: '尚未抵达的羁绊邀约（' + invitee + '），抵达后按真实现场展开。',
    };
  }
  return {
    icon: hidden ? '🔒' : icon,
    typeName: hidden ? '隐藏格' : name,
    color,
    title: hidden || unknown ? '???'
      : unreachedEnding ? '终点' + (b.endingNodeIds.indexOf(n.id) + 1) : n.title,
    clear,
    text: clear
      ? n.situation
      : unknown
        ? '入场时揭晓局面。'
        : hidden
          ? '解锁条件尚未达成。'
          : unreachedEnding
            ? '抵达后揭晓结局。'
            : '仅能辨认远处的轮廓。',
  };
}
export function createMap({ state, actions, settings, settingsView, settlementStatus }) {
  const pill = button('🗺️ 剧情棋盘', () => open(), 'pill');
  pill.id = 'sg-floating-pill';
  pill.setAttribute('aria-haspopup', 'dialog');
  const modal = el('dialog', 'modal');
  modal.id = 'sg-board-modal';
  modal.setAttribute('aria-label', '剧情棋盘');
  const content = el('div');
  const alerts = el('div');
  modal.append(content);
  const floating = el('aside', 'float-map');
  floating.id = 'sg-float-map';
  floating.setAttribute('aria-label', '悬浮路线图');
  floating.hidden = true;
  const compact = () => !!globalThis.matchMedia?.('(max-width: 600px)').matches;
  let collapsed = compact();
  let floatDrag = null;
  let floatPosition = null;
  let floatMoved = false;
  const floatingHeader = button('', (event) => {
    const wasDrag = floatMoved;
    floatMoved = false;
    if (wasDrag && event.detail > 0) return;
    collapsed = !collapsed;
    render();
  }, 'float-heading');
  const overviewBody = el('div');
  overviewBody.id = 'sg-float-overview';
  floatingHeader.setAttribute('aria-controls', overviewBody.id);
  floating.append(floatingHeader, overviewBody);
  document.body.append(pill, modal, floating);

  function positionFloating() {
    if (!floatPosition || floating.hidden) return;
    const left = Math.max(8, Math.min(floatPosition.left, innerWidth - floating.offsetWidth - 8));
    const top = Math.max(8, Math.min(floatPosition.top, innerHeight - floating.offsetHeight - 8));
    floating.style.left = left + 'px';
    floating.style.top = top + 'px';
    floating.style.right = 'auto';
    return { left, top };
  }
  floatingHeader.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const { left, top } = floating.getBoundingClientRect();
    floatDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top };
    floatMoved = false;
    floatingHeader.setPointerCapture(event.pointerId);
  });
  floatingHeader.addEventListener('pointermove', (event) => {
    if (floatDrag?.id !== event.pointerId) return;
    const dx = event.clientX - floatDrag.x;
    const dy = event.clientY - floatDrag.y;
    if (!floatMoved && Math.hypot(dx, dy) < 8) return;
    floatMoved = true;
    floatPosition = { left: floatDrag.left + dx, top: floatDrag.top + dy };
    floatPosition = positionFloating() ?? floatPosition;
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    floatingHeader.addEventListener(event, (e) => {
      if (floatDrag?.id === e.pointerId) floatDrag = null;
    });
  }
  function positionPill() {
    if (!pill.style.top || pill.hidden) return;
    pill.style.top = Math.max(8, Math.min(parseFloat(pill.style.top), innerHeight - pill.offsetHeight - 8)) + 'px';
  }
  document.defaultView?.addEventListener('resize', () => {
    positionFloating();
    positionPill();
  });

  let tab = 'map',
    selected = null,
    pinned = false,
    drawer = null,
    scroll = null,
    oldId = null,
    oldNodeId = null;
  const coopView = { tab: 'roles', character: null };
  let coopBadge = null;
  let lastChat;
  let recommendationRequest = null;
  let chapterRequest = null;
  let chapterView = null;
  let chapterProgressButton = null;
  let undoButton, redoButton, historyPending = false;
  function syncHistory(snapshot, recovery) {
    const busy = historyPending || settings().enabled === false || snapshot.staleSettlement ||
      recovery?.pending || actions.historyBusy?.();
    if (undoButton) undoButton.disabled = !snapshot.canUndo || !!busy;
    if (redoButton) redoButton.disabled = !snapshot.canRedo || !!busy;
  }
  async function runHistory(action) {
    if (historyPending) return;
    historyPending = true;
    try {
      syncHistory(state());
      await action();
    } finally {
      historyPending = false;
      const latest = state();
      syncHistory(latest, settlementStatus?.(latest));
    }
  }
  let checkRecommendationProgress = null;
  const recommendationCache = new Map();
  function cancelRecommendation() {
    const request = recommendationRequest;
    recommendationRequest = null;
    request?.abort();
    // Submitted forms survive navigation, so a cancelled refresh needs a retry state.
    if (request) chapterView?.recommendationCancelled();
  }
  function cancelChapter() {
    const request = chapterRequest;
    chapterRequest = null;
    request?.abort();
    chapterView?.reset();
    chapterView = null;
  }
  const close = () => {
    cancelRecommendation();
    modal.close();
  };
  modal.addEventListener('cancel', () => {
    cancelRecommendation();
  });
  function moveRecovery(parent) {
    const recovery = document.querySelector('.sg-recovery');
    if (recovery) parent.append(recovery);
  }
  modal.addEventListener('close', () => {
    if (!modal.open) {
      cancelRecommendation();
      checkRecommendationProgress = null;
      moveRecovery(document.body);
      render();
    }
  });
  function open(name = 'map', view = null, character = null) {
    cancelRecommendation();
    checkRecommendationProgress = null;
    if (!modal.open) scroll = null;
    tab = name;
    drawer = name === 'map' ? view : null;
    if (!modal.open) modal.showModal();
    moveRecovery(modal);
    render(true, name === 'coop' && view ? { tab: view, character } : null);
  }
  function start() {
    open('map', 'new');
  }
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      const r = modal.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        close();
    }
  });
  let drag = null,
    moved = false;
  pill.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, top: pill.getBoundingClientRect().top };
    moved = false;
    pill.setPointerCapture(e.pointerId);
  });
  pill.addEventListener('pointermove', (e) => {
    if (!drag || Math.abs(e.clientY - drag.y) + Math.abs(e.clientX - drag.x) < 8) return;
    moved = true;
    pill.style.top =
      Math.max(8, Math.min(innerHeight - pill.offsetHeight - 8, drag.top + e.clientY - drag.y)) +
      'px';
    pill.style.bottom = 'auto';
    pill.style.left = e.clientX < innerWidth / 2 ? '10px' : 'auto';
    pill.style.right = e.clientX < innerWidth / 2 ? 'auto' : '10px';
  });
  pill.addEventListener('pointerup', () => (drag = null));
  pill.addEventListener('pointercancel', () => (drag = null));
  pill.addEventListener(
    'click',
    (e) => {
      if (moved) {
        e.stopImmediatePropagation();
        moved = false;
      }
    },
    true,
  );
  const canRecommend = () => settings().recommendChapters === true && typeof actions.recommend === 'function';
  function chapterForm(body, snapshot, changedChat) {
    const { board, coop: roster } = snapshot;
    const formChat = actions.chatKey?.();
    body.append(el('h3', null, '开启新剧情副本'));
    const previous = snapshot.staleSettlement ? null : chapterCarryOver(board);
    const inherit = previous && field('继承上一章结局与未解遗留', 'checkbox', true);
    if (inherit) {
      const panel = el('section', 'inheritance');
      const preview = el('div', 'inheritance-preview');
      const badge = outcomeBadge(previous.tone);
      preview.append(el('span', null, previous.chapterTitle + ' · ' + previous.endingTitle));
      if (badge) preview.append(badge);
      preview.append(el('span', null, '将继承 ' + previous.keyStates.length + ' 项收获、' + previous.unresolvedCosts.length + ' 项未解代价'));
      panel.append(inherit.wrap, preview);
      body.append(panel);
    }
    function selectedCarryOver(current) {
      if (inherit?.control.checked && !state().staleSettlement && current?.status === 'completed' &&
          current.id === board.id && current.currentNodeId === board.currentNodeId) {
        return chapterCarryOver(current);
      }
    }

    const s = settings();
    const recommendEnabled = canRecommend();
    const manualFields = el('div');
    const theme = field('主题偏好（可留空）', 'textarea', '', {
      placeholder: '例如：围城前夜，寻找最后一条出港航线',
    });
    const { wrap: genreWrap, genre, rule, adult } = genreFields('故事类型', s);
    manualFields.append(genreWrap, theme.wrap);
    const extra = field('番外模式', 'checkbox', true);
    const extraPanel = el('section', 'inheritance');
    const warning = el('small');
    extraPanel.append(warning, extra.wrap, el('small', null,
      '勾选后不继承上章结算，不编入羁绊格或结算 Coop 好感，番外结局不传给下章。酒馆聊天记录仍保留。'));
    const layers = field('副本层数', 'select', normalizeLayers(s.layers), { items: layerItems });
    const { width, ends } = sizeFields(s);
    const mapApi = field('本次路线图 API', 'select', s.mapApiConfig, { items: mapApiItems(s) });
    const defaultLength = normalizeLength(s.length, s.notes);
    const lengthField = field('目标字数', 'select', defaultLength, { items: LENGTHS });
    const lengthOption = () => lengthField.control.value === defaultLength ? {} : { targetLength: lengthField.control.value };
    const row = el('div', 'form-row');
    row.append(layers.wrap, width.wrap, ends.wrap, lengthField.wrap);

    const preferences = el('details', 'log');
    const chapterGoal = field('章节目标（可留空）', 'text', '', { placeholder: '例如：把失散的船员都带回港口' });
    const endingPreference = field('结局偏好（可留空）', 'text', '', { placeholder: '例如：希望和解，但允许留下遗憾' });
    const intent = () => chapterIntent({ chapterGoal: chapterGoal.control.value, endingPreference: endingPreference.control.value });
    preferences.append(el('summary', null, '章节目标与结局偏好（可选）'), chapterGoal.wrap, endingPreference.wrap,
      el('small', null, '生成时会参考这些意向，具体方式和代价取决于你的选择。'));
    const applyIntent = button('按当前偏好推荐', () => loadRecommendations());
    if (recommendEnabled) preferences.append(applyIntent);

    const queue = chapterCoopIds(snapshot, s);
    let submitting = false;
    const picks = [];
    let pickerPanel;
    let plannedMap;
    let capacity = 0;
    let syncPicker = () => {};
    if (queue.length) {
      pickerPanel = el('fieldset', 'settings-group');
      const list = el('div', 'coop-picks');
      pickerPanel.append(el('legend', null, '💎 本章编入的 Coop 羁绊格'), list);
      const count = el('small', 'coop-preview');
      let previousDimensions;
      function updateCapacity() {
        const dimensions = [layers.control.value, width.control.value, ends.control.value].join('/');
        if (dimensions === previousDimensions) return;
        previousDimensions = dimensions;
        const pickInteger = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
        const range = normalizeLayers(layers.control.value);
        const length = typeof range === 'number' ? range : pickInteger(...LAYER_RANGES[range]);
        plannedMap = { layers: length, maxPerLayer: Number(width.control.value),
          endings: Number(ends.control.value) || pickInteger(2, 4), seed: pickInteger(0, 0xffffffff) };
        const skeleton = generateChapterSkeleton({ ...plannedMap, width: plannedMap.maxPerLayer, includeHidden: true });
        capacity = coopCandidates(skeleton.nodes, length).length;
        syncPicker();
      }
      syncPicker = () => {
        let selected = 0;
        for (const pick of picks) {
          if (pick.control.checked && selected >= capacity) pick.control.checked = false;
          if (pick.control.checked) selected++;
        }
        for (const pick of picks) pick.control.disabled = submitting || (!pick.control.checked && selected >= capacity);
        count.textContent = '已选 ' + selected + ' 人 · 前半程可用格位 ' + capacity;
      };
      for (const id of queue) {
        const p = roster.characters[id];
        const pick = field(p.name + ' · Rank ' + p.pendingTargetRank, 'checkbox', s.coopAutoSelect !== false);
        picks.push({ id, control: pick.control });
        pick.control.addEventListener('change', syncPicker);
        list.append(pick.wrap);
      }
      pickerPanel.append(count, el('small', 'coop-preview', '未勾选的角色会留在待编入队列，下个副本仍可编入。'));
      for (const f of [layers, width, ends]) f.control.addEventListener('change', updateCapacity);
      // Preparing the local skeleton samples the same dimensions and seed sent to the director.
      updateCapacity();
    }

    const recommendation = el('section');
    const result = el('div');
    recommendation.append(result);
    const generationStatus = el('p', 'rec-loading');
    generationStatus.setAttribute('role', 'status');
    generationStatus.hidden = true;
    const generationError = el('div', 'rec-error');
    generationError.setAttribute('role', 'alert');
    generationError.hidden = true;
    let recommended = recommendEnabled && drawer !== 'new-manual';
    let direction = null;
    let history = { batches: [], page: 0 };
    let visibleKey;
    let retryRefresh = false;
    let directionCards = [];
    const plan = el('p', 'chapter-summary');
    function selectedGenre() {
      const id = recommended ? direction?.genre : genre.value;
      return id && getGenre(id);
    }
    function describePlan() {
      const preset = selectedGenre();
      const isolated = preset?.sideStoryDefault && extra.control.checked;
      extraPanel.hidden = !preset?.sideStoryDefault;
      warning.textContent = recommended ? preset?.warning ?? '' : '';
      warning.hidden = !warning.textContent;
      extra.control.disabled = submitting;
      if (pickerPanel) pickerPanel.hidden = !!isolated;
      if (inherit) inherit.control.disabled = submitting || !!isolated;
      const chosen = isolated ? 0 : picks.filter(p => p.control.checked).length;
      const size = chosen ? plannedMap.layers : layerItems.find(([k]) => String(k) === String(layers.control.value))?.[1];
      const title = recommended ? direction?.title : theme.control.value?.trim() || getGenre(genre.value).name;
      plan.textContent = [title, isolated ? '独立番外' : inherit?.control.checked ? '继承上章' : '独立开局',
        typeof size === 'number' ? size + ' 层' : size, width.control.value + ' 列', LENGTHS[lengthField.control.value],
        chosen ? '编入 ' + chosen + ' 人，未缓存的事件将逐人生成' : null].filter(Boolean).join(' · ');
    }
    for (const control of [extra.control, theme.control, genre, layers.control, width.control, ends.control, inherit?.control, ...picks.map(p => p.control)]) {
      control?.addEventListener('change', describePlan);
    }

    function selectionContext() {
      const current = state().board;
      const adultMode = adult.control.value;
      const baseGenre = current?.sideStory ? s.genre : current?.genre ?? s.genre;
      const baseGenreRule = current?.genre === 'custom' ? current.genreRule ?? '' : s.customGenreRule ?? '';
      const carryOver = selectedCarryOver(current);
      const key = JSON.stringify([actions.recommendKey?.(), baseGenre, baseGenreRule, adultMode, carryOver, current?.id, lengthField.control.value]);
      return { key, options: { baseGenre, baseGenreRule, adultMode, ...lengthOption(), ...(carryOver && { carryOver }) } };
    }

    function updateControls() {
      manualFields.hidden = recommended;
      recommendation.hidden = !recommended;
      submit.disabled = submitting || (recommended && !direction);
      applyIntent.hidden = !recommended;
      applyIntent.disabled = submitting;
      chapterGoal.control.disabled = endingPreference.control.disabled = submitting;
      for (const f of [layers, width, ends, lengthField, mapApi]) f.control.disabled = submitting;
      for (const field of [theme.control, genre, rule, adult.control, ...directionCards]) field.disabled = submitting;
      syncPicker();
      describePlan();
      const count = history.batches.length;
      pager.hidden = !direction;
      pageLabel.textContent = count ? '第 ' + (history.page + 1) + ' / ' + count + ' 批' : '';
      previousBatch.disabled = submitting || !direction || history.page === 0;
      nextBatch.disabled = submitting || !direction || history.page >= count - 1;
      refresh.disabled = submitting || !direction;
      toggle.disabled = submitting;
      cancel.hidden = !submitting;
      toggle.textContent = recommended ? '改为手动填写' : '✨ 查看 AI 推荐';
    }
    function renderBatch(page) {
      history.page = page;
      const batch = history.batches[page];
      const { items } = batch;
      direction = batch.selected;
      const grid = el('div', 'rec-grid');
      const cards = items.map(item => {
        const card = button('', () => {
          if (submitting || formChat !== actions.chatKey?.()) return;
          batch.selected = direction = item;
          cards.forEach((entry, index) => {
            const selected = String(items[index] === item);
            entry.dataset.selected = selected;
            entry.setAttribute('aria-pressed', selected);
          });
          updateControls();
        }, 'rec-card');
        const selected = String(item === direction);
        card.dataset.selected = selected;
        card.setAttribute('aria-pressed', selected);
        const preset = getGenre(item.genre);
        const head = el('span', 'rec-head', preset.name);
        if (preset.warning) head.append(el('span', 'rec-tag', '可能 OOC'));
        if (item.continued) head.append(el('span', 'rec-tag', '延续当前'));
        card.append(head, el('strong', 'rec-title', item.title), el('span', 'rec-summary', item.summary));
        return card;
      });
      directionCards = cards;
      grid.append(...cards);
      result.replaceChildren(grid);
      updateControls();
    }
    function showRecommendationError(message, error) {
      const box = el('div', 'rec-error');
      const detail = el('p', null, message);
      detail.setAttribute('role', 'status');
      box.append(detail, button('重新推荐', () => loadRecommendations(retryRefresh)));
      replyDetails(box, error);
      if (history.batches.length) {
        renderBatch(history.page);
        result.append(box);
      } else {
        result.replaceChildren(box);
        updateControls();
      }
    }
    async function loadRecommendations(refreshBatch = false) {
      if (submitting || formChat !== actions.chatKey?.() || body.parentNode !== content) return;
      cancelRecommendation();
      const { key, options } = selectionContext();
      if (refreshBatch && visibleKey !== key) {
        checkRecommendationProgress();
        return;
      }
      visibleKey = key;
      retryRefresh = refreshBatch;
      // Editing preferences never spends a request or discards the selected card.
      // Only an explicit recommendation uses the new values as a cache key.
      Object.assign(options, intent(), { layers: normalizeLayers(layers.control.value) });
      const cacheKey = JSON.stringify([key, options.layers, options.chapterGoal, options.endingPreference]);
      const cached = recommendationCache.get(cacheKey);
      // A refresh after editing preferences still compares against the displayed history.
      history = cached ?? (refreshBatch
        ? { batches: history.batches.map(batch => ({ ...batch })), page: history.page }
        : { batches: [], page: 0 });
      if (cached && !refreshBatch) {
        renderBatch(history.page);
        return;
      }
      if (refreshBatch) {
        options.previousDirections = history.batches.flatMap(batch =>
          batch.items.map(({ genre, title, summary }) => ({ genre, title, summary })));
        options.avoidTitles = options.previousDirections.map(item => item.title);
      }

      directionCards = [];
      direction = null;
      const status = el('p', 'rec-loading', '正在结合当前剧情构思 3 条方向…');
      status.setAttribute('role', 'status');
      result.replaceChildren(status);
      updateControls();
      const controller = new AbortController();
      recommendationRequest = controller;
      try {
        const items = await actions.recommend(options, controller.signal);
        if (controller.signal.aborted || !modal.open || body.parentNode !== content) return;
        if (selectionContext().key !== key) {
          checkRecommendationProgress();
          return;
        }
        recommendationCache.delete(cacheKey);
        history.batches.push({ items, selected: items[0] });
        recommendationCache.set(cacheKey, history);
        if (recommendationCache.size > 8) recommendationCache.delete(recommendationCache.keys().next().value);
        renderBatch(history.batches.length - 1);
      } catch (error) {
        if (!controller.signal.aborted && modal.open && body.parentNode === content) {
          if (selectionContext().key !== key) checkRecommendationProgress();
          else showRecommendationError('剧情方向推荐失败。' + error.message, error);
        }
      } finally {
        if (recommendationRequest === controller) recommendationRequest = null;
      }
    }

    const submit = button('生成棋盘', async () => {
      if (submitting || (recommended && !direction)) return;
      if (formChat !== actions.chatKey?.() || body.parentNode !== content) {
        notice('聊天已切换，请重新打开开局表单');
        return;
      }
      const current = state().board;
      if (recommended && selectionContext().key !== visibleKey) {
        checkRecommendationProgress();
        return;
      }
      const options = recommended ? {
        genre: direction.genre,
        ...(direction.genre === 'custom' && { genreRule: selectionContext().options.baseGenreRule }),
        direction: { title: direction.title, summary: direction.summary },
      } : {
        theme: theme.control.value,
        genre: genre.value,
        genreRule: genre.value === 'custom' ? rule.value.trim() : getGenre(genre.value).rule,
      };
      Object.assign(options, intent(), lengthOption());
      if (mapApi.control.value || s.mapApiConfig) options.mapApiConfig = mapApi.control.value;
      options.adultMode = adult.control.value;
      if (selectedGenre()?.sideStoryDefault) options.sideStory = extra.control.checked;
      options.layers = normalizeLayers(layers.control.value);
      options.maxPerLayer = Number(width.control.value);
      options.endings = ends.control.value;
      if (queue.length && !options.sideStory) {
        options.coopIds = picks.filter(p => p.control.checked).map(p => p.id);
        if (options.coopIds.length) Object.assign(options, plannedMap);
      }
      const carryOver = selectedCarryOver(current);
      if (!options.sideStory && carryOver) options.carryOver = carryOver;
      const controller = new AbortController();
      chapterRequest = controller;
      chapterView = view;
      generationStatus.textContent = options.coopIds?.length ? '' : '正在生成本章棋盘…';
      generationStatus.hidden = !generationStatus.textContent;
      if (options.coopIds?.length || actions.historyBusy?.()) options.progress = message => {
        if (chapterRequest !== controller || controller.signal.aborted) return;
        generationStatus.textContent = message;
        generationStatus.hidden = false;
      };
      generationError.hidden = true;
      submitting = true;
      submit.textContent = '推演中…';
      updateControls();
      try {
        await actions.start(options, controller.signal);
        if (controller.signal.aborted || chapterRequest !== controller) return;
        chapterRequest = null;
        chapterView = null;
        view.reset();
        drawer = null;
        if (modal.open && body.parentNode === content) open('map');
        else render();
      } catch (error) {
        if (!controller.signal.aborted && chapterRequest === controller) {
          const detail = error?.message || String(error);
          generationError.textContent = error?.name === 'AbortError'
            ? '棋盘生成中断，请检查连接后重试。' + detail
            : '棋盘生成失败：' + detail;
          generationError.hidden = false;
          notice(generationError.textContent);
          replyDetails(generationError, error);
        }
      } finally {
        // An older cancelled request must not reset a newer submission's controls.
        if (chapterRequest === controller) {
          chapterRequest = null;
          view.reset();
          view.checkProgress();
          render();
        }
      }
    }, 'primary');

    const controls = el('div', 'form-row');
    function changePage(delta) {
      if (submitting || !direction || formChat !== actions.chatKey?.()) return;
      if (visibleKey !== selectionContext().key) return checkRecommendationProgress();
      const page = history.page + delta;
      if (history.batches[page]) renderBatch(page);
    }
    const pager = el('div', 'rec-pager');
    const pageLabel = el('small');
    pageLabel.setAttribute('aria-live', 'polite');
    const previousBatch = button('上一批', () => changePage(-1));
    const nextBatch = button('下一批', () => changePage(1));
    const refresh = button('换一批推荐', () => loadRecommendations(true));
    pager.append(previousBatch, pageLabel, nextBatch, refresh);
    recommendation.append(pager);
    const toggle = button('', () => {
      if (submitting) return;
      recommended = !recommended;
      if (recommended) loadRecommendations();
      else {
        cancelRecommendation();
        updateControls();
      }
    });
    const cancel = button('取消生成', () => {
      cancelChapter();
      generationError.hidden = true;
      render();
    });
    controls.append(submit, cancel);
    if (recommendEnabled) controls.append(toggle);
    if (board) controls.append(button('取消并返回路线图', () => {
      cancelChapter();
      open('map');
    }));
    body.append(adult.wrap, el('small', null, '开启后可选另外四种题材，也可沿用当前题材。'));
    body.append(preferences);
    if (recommendEnabled) body.append(recommendation);
    body.append(manualFields, extraPanel);
    if (pickerPanel) body.append(pickerPanel);
    body.append(row, mapApi.wrap, el('small', null, '仅用于本次生成和终点补写。可在「设置 → API 连接」添加配置或指定默认值。'),
      plan, generationError, generationStatus, controls);
    checkRecommendationProgress = () => {
      if (!recommended || submitting || visibleKey === selectionContext().key) return;
      cancelRecommendation();
      visibleKey = selectionContext().key;
      history = { batches: [], page: 0 };
      direction = null;
      retryRefresh = false;
      showRecommendationError('聊天或棋盘已改变，请按当前进度重新推荐。');
    };
    const view = {
      body,
      queueSignature: queueSignature(snapshot, queue),
      checkProgress: checkRecommendationProgress,
      recommendationCancelled() {
        if (recommended && !submitting) showRecommendationError('剧情方向推荐已取消，请点击“重新推荐”。');
      },
      reset() {
        submitting = false;
        generationStatus.hidden = true;
        generationStatus.textContent = '';
        submit.textContent = '生成棋盘';
        updateControls();
      },
    };
    for (const control of [adult.control, lengthField.control]) control.addEventListener('change', () => {
      if (recommended) loadRecommendations();
      else describePlan();
    });
    updateControls();
    if (recommendEnabled) {
      inherit?.control.addEventListener('change', () => {
        if (recommended && !submitting) loadRecommendations();
      });
    }
    if (recommended && changedChat) {
      visibleKey = selectionContext().key;
      showRecommendationError('聊天已切换，请按当前进度重新推荐。');
    } else if (recommended) loadRecommendations();
  }
  function chart(body, b, inspect) {
    const overview = !inspect;
    const showFogTitles = !overview && settings().showFogTitles;
    const nodes = Object.values(b.nodes);
    const cols = Math.max(b.maxPerLayer, ...nodes.map((n) => n.col + 1));
    const last = Math.max(...nodes.map((n) => n.layer));
    const track = 100; // Horizontal SVG units per column. CSS scales the entire track on mobile.
    const row = overview ? 30 : 104;
    // Space for half a badge and a two-line title beyond the first and last row.
    const inset = overview ? 15 : 68;
    const layerY = layer => inset + (last - layer) * row;
    const width = cols * track;
    const height = inset * 2 + last * row;
    const exits = new Map(routes(b).map((e) => [e.to, e]));
    const walked = new Set(b.walkedEdges);
    const positions = new Map();
    const cards = new Map();
    const scroller = el('div', 'map-scroll');
    const plane = el('div', 'plane');
    const plot = overview ? plane : el('div', 'plot');
    if (!overview) plane.append(plot);
    plane.style.setProperty('--sg-cols', cols);
    plane.style.width = 'calc(var(--sg-track) * var(--sg-cols) + var(--sg-rail, 0px))';
    if (cols === 5 && !overview) plane.style.maxWidth = '100%';
    plane.style.height = height + 'px';
    if (overview) floating.style.setProperty('--sg-cols', cols);
    scroller.tabIndex = 0;
    scroller.setAttribute('aria-label', '分层路线图，从下往上推进');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    plot.append(svg);

    function select(id) {
      if (selected === id) return;
      const previous = cards.get(selected);
      if (previous) previous.dataset.selected = 'false';
      selected = id;
      cards.get(id).dataset.selected = 'true';
      inspect();
    }
    if (!overview) {
      for (let layer = 0; layer <= last; layer++) {
        const label = el('span', 'layer-label', '第 ' + (layer + 1) + ' 层');
        label.style.top = layerY(layer) + 'px';
        plane.append(label);
      }
    }
    for (const n of nodes) {
      let dx = 0, dy = 0;
      if (n.layer > 0 && n.layer < last) {
        let hash = 2166136261;
        for (const ch of n.id) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
        dx = hash % 13 - 6;
        dy = ((hash >>> 8) % 11 - 5) * (overview ? 0.3 : 1);
      }
      const x = (n.col + 0.5) * track + dx;
      const y = layerY(n.layer) + dy;
      positions.set(n.id, { x, y });
      const p = presentation(b, n);
      const exit = exits.get(n.id);
      const role = n.type === 'ending' ? 'ending'
        : n.id === b.currentNodeId ? 'current' : exit ? 'choice' : 'token';
      const card = overview ? el('span', 'node') : button('', () => {
        pinned = true;
        select(n.id);
        if (compact()) showInspector(true);
      }, 'node');
      const label = p.typeName + ' · ' + nodeStatus(b, n) + ' · ' + p.title;
      cards.set(n.id, card);
      card.dataset.nodeId = n.id;
      card.dataset.type = n.type;
      card.dataset.status = n.status;
      card.dataset.role = role;
      if (!overview && (n.col === 0 || n.col === cols - 1))
        card.dataset.edge = n.col === 0 ? 'left' : 'right';
      card.dataset.selected = String(!overview && selected === n.id);
      card.dataset.locked = String(Boolean(n.hiddenEnding) && !visibleEnding(b, n));
      if (exit) card.dataset.flavor = exit.flavor;
      card.style.setProperty('--sg-type', p.color);
      card.style.left = (100 * x / width) + '%';
      card.style.top = y + 'px';
      card.setAttribute('aria-label', label);
      card.title = label;
      card.append(el('span', 'node-icon', p.icon));
      if (!overview && b.achievements?.log?.length && ['current', 'completed'].includes(n.status) &&
          b.achievements.log.some(r => r.node === n.id && (r.level === 2 || r.effect))) {
        const medal = el('span', 'node-medal', '🏅');
        medal.setAttribute('aria-hidden', 'true');
        card.append(medal);
      }
      if (!overview) {
        card.setAttribute('aria-controls', 'sg-node-intel');
        if (role !== 'token' || n.coop || (showFogTitles && n.status === 'fog'))
          card.append(el('strong', 'node-title', p.title));
        card.addEventListener('pointerenter', (event) => {
          if (!pinned && event.pointerType === 'mouse') select(n.id);
        });
        card.addEventListener('focus', () => select(n.id));
      }
      plot.append(card);
    }
    const groups = {};
    for (const state of ['missed', 'future', 'choice', 'walked']) {
      groups[state] = document.createElementNS(svg.namespaceURI, 'g');
      svg.append(groups[state]);
    }
    for (const e of b.edges) {
      const a = positions.get(e.from), z = positions.get(e.to);
      const bend = b.nodes[e.from].layer === b.nodes[e.to].layer
        ? Math.min(a.y, z.y) - row / 2 : (a.y + z.y) / 2;
      const line = document.createElementNS(svg.namespaceURI, 'path');
      line.setAttribute('d', `M ${a.x} ${a.y} C ${a.x} ${bend}, ${z.x} ${bend}, ${z.x} ${z.y}`);
      line.dataset.flavor = e.flavor;
      const missed = b.nodes[e.from].status === 'missed' || b.nodes[e.to].status === 'missed'
        || b.nodes[e.from].status === 'completed';
      const state = walked.has(e.id) ? 'walked' : exits.get(e.to)?.id === e.id ? 'choice'
        : missed ? 'missed' : 'future';
      line.dataset.state = state;
      groups[state].append(line);
    }
    scroller.append(plane);
    if (!overview) {
      const tools = el('div', 'map-tools');
      tools.append(el('small', null, cols > 5 && compact() ? '左右滑动查看分支 · 点击固定详情' : '从下向上推进 · 点击固定详情'),
        button('回到当前格', () => {
          pinned = false;
          select(b.currentNodeId);
          center(positions.get(b.currentNodeId));
        }, 'text-button'));
      body.append(tools);
    }
    body.append(scroller);
    const here = positions.get(!overview && selected) ?? positions.get(b.currentNodeId);
    const saved = !overview && scroll;
    function center(point) {
      scroller.scrollTop = point.y - scroller.clientHeight / 2;
      scroller.scrollLeft = (overview ? 0 : plot.offsetLeft) + point.x / width * plot.clientWidth - scroller.clientWidth / 2;
    }
    if (saved) {
      scroller.scrollTop = saved.top;
      scroller.scrollLeft = saved.left;
    } else center(here);
    if (!overview) scroller.addEventListener('scroll', () => {
      if (scroller.isConnected) scroll = { top: scroller.scrollTop, left: scroller.scrollLeft };
    });
  }
  function intel(body, b, lastReview, staleSettlement) {
    const n = b.nodes[selected] ?? b.nodes[b.currentNodeId],
      p = presentation(b, n);
    const box = el('div', 'intel');
    box.append(
      el('small', 'section-label', nodeStatus(b, n)),
      el('h3', null, p.icon + ' ' + p.title),
      el('p', null, p.clear ? n.recap ?? p.text : p.text),
    );
    if (p.clear && n.status === 'current') box.append(el('small', null, '本格目标 · ' + n.goal));
    if (p.clear && ['current', 'available'].includes(n.status)) {
      const script = el('details', 'log');
      script.append(el('summary', null, '本格剧本'), el('p', null, n.script));
      if (n.entryModifier) script.append(el('p', null, '入场方式 · ' + n.entryModifier));
      if (n.status === 'available') script.append(el('p', null, '收束条件 · ' + n.goal));
      box.append(script);
    }
    if (n.type === 'coop' && n.coop) {
      const event = n.coop;
      const info = el('section', 'coop-card');
      const relationship = relationshipNames[event.confirmedRelationship] || (event.requiresRelationship ? '待确认' : '本阶无需确认');
      const boon = b.flags.find(flag => flag.id === event.boonId);
      info.append(el('strong', null, event.characterName + ' · Rank ' + event.targetRank),
        el('p', null, coopNodeStatus(n) + ' · 已演 ' + event.turnsPlayed + '/' + event.totalTurns + ' 轮'),
        el('p', null, '关系 · ' + relationship),
        el('p', null, '羁绊筹码 · ' + (boon?.text ?? '尚未兑现')));
      if (event.status === 'active')
        info.append(button('前往当前事件', () => open('coop', 'event')));
      else info.append(button('查看角色档案', () => open('coop', 'roles', event.characterId)));
      box.append(info);
    }
    if (n.unlockHint) box.append(el('small', null, '线索 · ' + n.unlockHint));
    if (n.type === 'ending' && n.status !== 'missed' && visibleEnding(b, n) &&
        (n.origin !== 'echo' || b.currentNodeId === n.id) &&
        settings().achievementView === 'hints' && b.achievements?.items.some(i => i.end === n.id)) {
      const endRows = b.achievements.items.filter(i => i.end === n.id);
      const hintBox = el('section', 'ach-hint-box');
      hintBox.append(el('strong', null, '本终点关键目标'));
      const currentLayer = b.nodes[b.currentNodeId].layer;
      if (b.status === 'active' && n.layer - currentLayer <= 2) {
        const ready = endRows[0]?.level === 2;
        hintBox.append(el('small', 'ach-hint-state', ready ? '蓄势待发' : '尚缺关键'));
      }
      const ul = el('ul');
      for (const row of endRows) {
        const icon = row.level === 2 ? '●' : row.level === 1 ? '◐' : '○';
        ul.append(el('li', null, `${icon} ${row.max === 40 ? '[核心] ' : ''}${row.name}`));
      }
      hintBox.append(ul);
      box.append(hintBox);
    }
    const access = staleSettlement ? [] : routes(b).filter((e) => e.to === n.id);
    const displayedChat = actions.chatKey?.();
    const actionLabel = settings().actionMode === 'draft' ? '填入此路线草稿' : '从此路线出发';
    for (const e of access) {
      if (e.opportunityCost) box.append(el('small', 'cost', '⚠ ' + e.opportunityCost));
      box.append(el('p', 'action-preview', '行动内容 · ' + inertModelText(e.actionPrompt)));
      box.append(button(actionLabel, () => {
        if (actions.chatKey?.() === displayedChat) actions.choose(e);
        else notice('聊天已切换，请重新选择路线');
      }));
    }
    const log = el('details', 'log'),
      sum = el('summary', null, '世界标记 ' + b.flags.length + ' · 世界锚点 ' + b.anchors.length);
    log.append(sum);
    if (b.genre === 'custom' && b.genreRule)
      log.append(el('p', null, '自定义题材 · ' + b.genreRule));
    for (const f of b.flags)
      log.append(
        el(
          'p',
          null,
          (f.resolved ? '已解决 · ' : '') + { cost: '代价', clue: '线索', hidden_key: '钥匙', state: '状态' }[f.kind] +
            ' · ' +
            f.text,
        ),
      );
    for (const a of b.anchors) log.append(el('p', null, a.label + ' · ' + a.description));
    if (lastReview) {
      const names = {
        stay: '格内继续',
        align: '沿路线入场',
        wildcard: '同级奇招',
        skip: '跳格直达',
        replan: '重绘下游',
      };
      log.append(el('strong', null, '上次路线判定 · ' + names[lastReview.route]));
      for (const a of lastReview.anchors) {
        log.append(
          el(
            'p',
            null,
            a.label + ' · ' + (lastReview.audit[a.id] ? '成立' : '断裂') + ' · ' + a.description,
          ),
        );
      }
    }
    box.append(log);
    if (b.archive?.length) {
      const vault = el('details', 'log');
      vault.append(el('summary', null, '已封存的旧路线 · ' + b.archive.length + ' 次重绘'));
      b.archive.forEach((v, i) =>
        vault.append(el('p', null, '第 ' + (i + 1) + ' 次 · 封存 ' + v.nodes.length + ' 个旧格子')),
      );
      box.append(vault);
    }
    body.append(box);
  }
  let outlineView, beatsView, beatsRequest, achievementsView, pillFlashTimer;
  function flashPill() {
    pill.dataset.flash = 'true';
    clearTimeout(pillFlashTimer);
    pillFlashTimer = setTimeout(() => { delete pill.dataset.flash; }, 1500);
  }
  function achievementsPanel(board, revision, editable, chat) {
    const panel = el('details', 'achievements-panel');
    panel.open = Boolean(achievementsView?.panel.open);
    const view = { panel, revision, boardId: board.id, editing: 0 };
    achievementsView = view;
    const list = groupedEarned(board);
    panel.append(el('summary', null, `本章成就 · 已得 ${list.length} 项`));
    if (list.length) {
      for (const { item, effects } of list) {
        const row = el('div', 'ach-row');
        const head = el('div', 'ach-row-head');
        head.append(el('span', null, (item.bonus ? '✦ ' : item.max === 40 ? '👑 ' : '🏅 ') + item.name));
        const toggle = button('查看 / 使用', () => {
          const existing = Array.from(row.children).find(c => c.className === 'sg-ach-detail');
          if (existing) {
            if (existing.dataset.editing === 'true') view.editing = Math.max(0, view.editing - 1);
            existing.remove();
            return;
          }
          const detail = el('div', 'ach-detail');
          detail.append(el('p', null, '获得依据：' + (item.reason || '已达成')));
          if (effects.length) {
            for (const u of effects) {
              detail.append(el('small', null, `第 ${u.floor} 楼生效：${u.reason}` + (u.waived ? `（免除：${u.waived}）` : '')));
            }
          }
          if (editable && board.status === 'active' && actions.useExperience) {
            const input = field('如何利用这项经历？', 'textarea', '');
            detail.dataset.editing = 'true';
            view.editing++;
            const apply = button('填入输入框', () => {
              if (actions.chatKey?.() !== chat) return notice('聊天已切换，请重新打开路线图');
              const prompt = input.control.value.trim();
              if (!prompt) return notice('请先写下你想如何使用这项经历');
              if (actions.useExperience(item, prompt)) {
                detail.dataset.editing = 'false';
                view.editing = Math.max(0, view.editing - 1);
                detail.remove();
              }
            });
            const closeBtn = button('收起', () => {
              if (detail.dataset.editing === 'true') {
                detail.dataset.editing = 'false';
                view.editing = Math.max(0, view.editing - 1);
              }
              detail.remove();
            }, 'text-button');
            detail.append(input.wrap, apply, closeBtn);
          }
          row.append(detail);
        }, 'text-button');
        head.append(toggle);
        row.append(head);
        panel.append(row);
      }
    } else {
      panel.append(el('small', null, '本章尚未获得完整成就，自由行动或推进剧情即可触发。'));
    }
    const vis = visibleItems(board);
    if (settings().achievementView === 'hints') {
      const endIds = [...new Set(vis.map(i => i.end))];
      const currentLayer = board.nodes[board.currentNodeId].layer;
      for (const endId of endIds) {
        const node = board.nodes[endId];
        if (!node) continue;
        const rows = vis.filter(i => i.end === endId);
        const group = el('div', 'ach-hint-box');
        const label = presentation(board, node).title;
        const near = board.status === 'active' && node.layer - currentLayer <= 2;
        group.append(el('strong', null, label + (near ? (rows[0]?.level === 2 ? ' · 蓄势待发' : ' · 尚缺关键') : '')));
        const ul = el('ul');
        for (const r of rows) {
          const icon = r.level === 2 ? '●' : r.level === 1 ? '◐' : '○';
          ul.append(el('li', null, `${icon} ${r.max === 40 ? '[核心] ' : ''}${r.name}`));
        }
        group.append(ul);
        panel.append(group);
      }
    } else {
      const started = new Set(vis.filter(i => i.level === 1).map(i => sourceId(i))).size;
      if (started) panel.append(el('small', null, `已有 ${started} 项未知目标露出眉目。`));
    }
    return panel;
  }
  function cancelBeats() {
    beatsRequest?.abort();
    beatsRequest = null;
  }
  function beatsPanel(board, revision, editable, chat) {
    const beats = board.chapterPlan.beats;
    const done = beats.filter(p => p.result).sort((a, b) => a.floor - b.floor);
    const pending = pendingBeats(board);
    const panel = el('details', 'beats');
    panel.open = Boolean(beatsView?.panel.open);
    const view = { panel, boardId: board.id, revision, reveal: beatsView?.reveal && beatsView.revision === revision };
    beatsView = view;
    panel.append(el('summary', null, '本章剧情点 · 已发生 ' + done.length + ' / ' + beats.length));
    function row(p, detail) {
      const item = el('div', 'beat');
      const tag = el('span', 'beat-kind', p.kind);
      tag.dataset.kind = p.kind;
      item.append(tag, el('strong', null, p.title), el('p', null, detail));
      return item;
    }
    for (const p of done) panel.append(row(p, '第 ' + p.layer + ' 层' + (p.floor ? ' · 第 ' + p.floor + ' 楼' : '') + '　' + p.result));
    if (!done.length && board.status !== 'active')
      panel.append(el('p', 'beat-note', '本章没有已记录的剧情点。'));
    if (!pending.length || board.status !== 'active') return panel;
    panel.append(el('p', 'beat-note', '剧情点随故事发展择机发生，不按数量计分。' +
      (judgeMode(settings()) === 'minimal' ? '极简模式下可点「补结算本楼」记录实际结果。' : '') +
      (editable && actions.rewriteBeats ? '重拟只更新未发生的剧情点，调用一次裁判。' : '')));
    const controls = el('div', 'beat-controls');
    const future = el('div');
    const toggle = button('', () => { view.reveal = !view.reveal; showFuture(); }, 'text-button');
    function showFuture() {
      toggle.textContent = view.reveal ? '收起待演内容' : '查看待演内容（含剧透）';
      toggle.setAttribute('aria-expanded', String(Boolean(view.reveal)));
      future.replaceChildren();
      if (view.reveal) for (const p of pending) future.append(row(p, p.when + ' → ' + p.event));
    }
    showFuture();
    controls.append(toggle);
    if (editable && actions.rewriteBeats) {
      const rewrite = button(beatsRequest ? '正在重拟…' : '重拟剩余剧情点', async () => {
        if (beatsRequest || !panel.isConnected || actions.chatKey?.() !== chat) return;
        const controller = new AbortController();
        beatsRequest = controller;
        rewrite.disabled = true;
        rewrite.textContent = '正在重拟…';
        try {
          const result = await actions.rewriteBeats(revision, controller.signal);
          if (!result?.retried && actions.chatKey?.() === chat) notice('已重拟剩余剧情点，路线和已发生的结果保持不变。');
        } catch (error) {
          if (!controller.signal.aborted && actions.chatKey?.() === chat) notice(error.message);
        } finally {
          if (beatsRequest === controller) {
            beatsRequest = null;
            render();
          }
        }
      }, 'text-button');
      rewrite.disabled = Boolean(beatsRequest);
      controls.append(rewrite);
    }
    panel.append(controls, future);
    return panel;
  }
  function outlinePanel(board, revision, editable, chat) {
    const panel = el('details', 'outline');
    panel.open = Boolean(outlineView?.panel.open);
    const view = { panel, revision, boardId: board.id, editing: 0 };
    outlineView = view;
    panel.append(el('summary', null, '章节大纲 · 阶段目标'));
    const layer = board.nodes[board.currentNodeId].layer + 1;
    if (board.chapterPlan.chapterGoal) panel.append(el('p', null, '本章目标 · ' + board.chapterPlan.chapterGoal));
    for (const act of board.chapterPlan.acts) {
      const range = '第 ' + act.from + (act.from === act.to ? '' : '–' + act.to) + ' 层';
      const current = act.from <= layer && layer <= act.to;
      const line = el('div', 'act-row');
      const label = el('span', null, (current ? '当前 · ' : '') + range + ' · ' + actPhase(board.chapterPlan.acts, act) + '　' + act.goal +
        (act.edited ? '（已调整）' : ''));
      line.append(label);
      panel.append(line);
      if (!editable || act.from <= layer || !actions.editAct) continue;
      const adjust = button('调整目标', () => {
        view.editing++;
        const input = field(range + ' 目标', 'text', act.goal);
        function restore() {
          view.editing--;
          line.replaceChildren(label, adjust);
        }
        const buttons = el('div', 'model-actions');
        const cancel = button('取消', restore);
        const save = button('保存目标', async () => {
          if (save.disabled || !panel.isConnected || actions.chatKey?.() !== chat) return;
          const goal = input.control.value.trim();
          if (goal === act.goal.trim()) {
            restore();
            return notice('目标未改动');
          }
          save.disabled = cancel.disabled = input.control.disabled = true;
          try {
            const result = await actions.editAct({ from: act.from, goal, revision });
            if (!result?.retried && actions.chatKey?.() === chat) notice('阶段目标已保存，后续推演将参考新目标。');
          } catch (error) {
            if (actions.chatKey?.() === chat) notice(error.message);
          } finally {
            save.disabled = cancel.disabled = input.control.disabled = false;
          }
        });
        buttons.append(save, cancel);
        line.replaceChildren(input.wrap, buttons);
        input.control.focus();
      }, 'text-button');
      line.append(adjust);
    }
    return panel;
  }
  let inspectorPanel, inspectorToggle;
  function showInspector(expanded) {
    if (!inspectorPanel || !inspectorToggle) return;
    inspectorPanel.hidden = !expanded;
    inspectorToggle.textContent = expanded ? '收起详情' : '展开详情';
    inspectorToggle.setAttribute('aria-expanded', String(expanded));
  }
  function render(userAction = false, coopTarget = null, snapshot = state()) {
    modal.dataset.checkColor = settings().checkColor ?? 'green';
    const { board: b, lastReview, staleSettlement } = snapshot,
      n = b?.nodes[b.currentNodeId];
    const recovery = settlementStatus?.(snapshot);
    if (b?.standaloneCoop && !staleSettlement) {
      cancelBeats();
      drawer = null;
      cancelRecommendation();
      cancelChapter();
    }
    const showingChapter = tab === 'map' && (!b || drawer !== null);
    const chat = actions.chatKey?.();
    const chatChanged = lastChat !== chat;
    if (chatChanged || outlineView?.boardId !== b?.id || tab !== 'map' || showingChapter || !modal.open)
      outlineView = null;
    if (chatChanged || beatsView?.boardId !== b?.id || tab !== 'map' || showingChapter || !modal.open)
      beatsView = null;
    if (chatChanged || achievementsView?.boardId !== b?.id || tab !== 'map' || showingChapter || !modal.open)
      achievementsView = null;
    lastChat = chat;
    if (chatChanged) {
      cancelBeats();
      cancelRecommendation();
      cancelChapter();
      checkRecommendationProgress = null;
      scroll = selected = oldId = oldNodeId = null;
      pinned = false;
      coopView.tab = 'roles';
      coopView.character = null;
      delete coopView.drafts;
      delete coopView.captureDrafts;
    }
    // Failed submissions keep their form until the selectable characters change.
    const queueChanged = showingChapter && chapterView && !chapterRequest &&
      chapterView.queueSignature !== queueSignature(snapshot, chapterCoopIds(snapshot, settings()));
    if (queueChanged) {
      cancelRecommendation();
      chapterView = null;
      checkRecommendationProgress = null;
    }
    if (coopTarget) Object.assign(coopView, coopTarget);
    const queueCount = snapshot.coop?.pendingQueue?.length ?? 0;
    const coopStatus = n?.coop?.status === 'active' ? '演出中' : queueCount ? String(queueCount) : '';
    if (coopBadge) {
      coopBadge.textContent = coopStatus;
      coopBadge.hidden = !coopStatus;
    }
    if (chapterProgressButton) {
      chapterProgressButton.hidden = !chapterView || showingChapter;
      chapterProgressButton.textContent = chapterRequest ? '查看推演进度' : '返回生成表单';
    }
    syncHistory(snapshot, recovery);
    alerts.replaceChildren();
    const saveErrors = actions.saveErrors?.() ?? [actions.lastSaveError?.()].filter(Boolean);
    if (snapshot.replayWarning) {
      const warning = el('p', 'route-status', snapshot.replayWarning);
      warning.setAttribute('role', 'alert');
      alerts.append(warning);
    }
    for (const saveError of saveErrors) {
      const detail = saveError.confirmedMissing
        ? (saveError.operation === 'history' ? '历史结算恢复未完整写入存档，请刷新聊天核对。'
          : '已核对服务器：本次操作未写入存档，请刷新聊天同步。')
        : (saveError.rolledBack ? '本次保存失败，已撤销。' : '保存待核对，请刷新聊天确认。') + saveError.message;
      const operation = {start:'开局',turn:'裁决',settle:'楼后结算',coop:'羁绊',coopIdle:'章间羁绊',coopStart:'触发羁绊',coopQueue:'安排羁绊',coopCache:'羁绊计划',finish:'主动结章',outline:'调整章节规划',undo:'撤销',redo:'恢复',history:'历史结算恢复'};
      const label = !saveError.confirmedMissing && !saveError.rolledBack ? (operation[saveError.operation] ?? '棋盘') + ' · ' : '';
      const status = el('p', 'route-status', '第 ' + saveError.floor + ' 楼 · ' + label + detail);
      status.setAttribute('role', 'alert');
      if (!saveError.rolledBack && !saveError.confirmedMissing && actions.recheckSave) {
        const retry = button('重新核对保存', async () => {
          if (retry.disabled || actions.chatKey?.() !== chat) return;
          retry.disabled = true;
          try {
            const checked = await actions.recheckSave(saveError);
            if (actions.chatKey?.() === chat && checked) notice('已确认存档包含本次操作');
          } catch (error) {
            if (actions.chatKey?.() === chat) notice(error.message);
          } finally { retry.disabled = false; }
        });
        status.append(retry);
      }
      alerts.append(status);
    }
    if (recovery) {
      const warning = settlementNotice(recovery);
      warning.id = 'sg-settlement-warning';
      alerts.append(warning);
    } else if (staleSettlement) {
      const warning = el('p', 'route-status',
        staleSettlement.ambiguous
          ? `第 ${staleSettlement.index + 1} 条消息有多份匹配的结算，无法确定分支。已暂停回放，请恢复原文及插图位置。`
          : `第 ${staleSettlement.index + 1} 条消息正文已改写，结算等待更新。依赖这次结算的后续棋盘进度暂不回放，原记录仍保留。恢复原文后可继续重放，或手动开启新副本。`);
      warning.id = 'sg-settlement-warning';
      warning.setAttribute('role', 'status');
      alerts.append(warning);
    }
    if (staleSettlement && !recovery?.pending && actions.trustHistory)
      alerts.append(button('信任历史结算并恢复进度', actions.trustHistory));
    const total = b ? Math.max(...Object.values(b.nodes).map((n) => n.layer)) + 1 : 0;
    const progress = b?.standaloneCoop ? n.coop.characterName + ' · 已演 ' + n.coop.turnsPlayed + '/' + n.coop.totalTurns + ' 轮'
      : b?.endedEarly ? '本章已主动结束' : b ? '第 ' + (n.layer + 1) + '/' + total + ' 层' : '';
    const paused = settings().enabled === false;
    pill.hidden = settings().hideFloatingPill === true;
    pill.dataset.paused = String(paused);
    pill.textContent = paused
      ? '🗺️ 剧情棋盘（已暂停）'
      : recovery?.pending
        ? '🗺️ 剧情棋盘（' + settlementProgress(recovery, true) + '）'
        : staleSettlement
          ? '🗺️ 剧情棋盘（结算等待更新）'
          : n
            ? '🗺️ ' + progress + ' · ' + getNodeMeta(n.type, b)[0] + ' ' + n.title
            : '🗺️ 剧情棋盘';
    positionPill();
    floating.hidden = !b || !!b.standaloneCoop || paused || !settings().floatingMap || Boolean(modal.open);
    overviewBody.replaceChildren();
    if (!floating.hidden) {
      floating.dataset.collapsed = String(collapsed);
      floatingHeader.textContent = collapsed ? (compact() ? progress + (coopStatus ? ' · 羁绊 ' + coopStatus : '') + ' ▸' : '路线图 ▸') : '路线图 · ' + progress + ' ▾';
      floatingHeader.setAttribute('aria-expanded', String(!collapsed));
      overviewBody.hidden = collapsed;
      if (!collapsed) chart(overviewBody, b);
      positionFloating();
    }
    if (!modal.open) return;
    // Keep the live inputs (including IME composition) only on the same playable revision.
    if (!userAction && outlineView?.editing && outlineView.panel.isConnected &&
        outlineView.revision === snapshot.revision && !paused && !staleSettlement && !recovery?.pending) return;
    if (!userAction && achievementsView?.editing && achievementsView.panel.isConnected &&
        achievementsView.revision === snapshot.revision && !paused && !staleSettlement && !recovery?.pending) return;
    if (!userAction && !chatChanged && tab === 'coop' &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      for (let ancestor = document.activeElement; ancestor; ancestor = ancestor.parentNode) {
        if (ancestor === content) return;
      }
    }
    if (!userAction && (tab === 'settings' || (!chatChanged && !queueChanged && drawer !== null))) {
      checkRecommendationProgress?.();
      return;
    }
    if (oldId !== b?.id) {
      selected = null;
      scroll = null;
      oldId = b?.id;
    }
    if (oldNodeId !== n?.id || (b && !Object.hasOwn(b.nodes, selected))) {
      pinned = false;
      scroll = null;
      selected = n?.id;
      oldNodeId = n?.id;
    }
    const header = el('header', 'header'),
      heading = el('div');
    heading.append(
      el('small', 'section-label', tab === 'map' && b ? '剧情棋盘 · ' + getGenre(b).name + (b.sideStory ? ' · 番外' : '') : '剧情棋盘'),
      el('h2', null, tab === 'coop' ? 'Coop 羁绊' : tab === 'settings' ? '扩展设置' : b?.title || '剧情棋盘'),
    );
    header.append(heading, button('关闭', close, 'close'));
    const tabs = el('nav', 'toolbar');
    for (const [key, title] of [
      ['map', '路线图'],
      ['coop', '♡ Coop 羁绊'],
      ['settings', '设置'],
    ]) {
      const t = button(title, () => open(key), 'tab');
      t.setAttribute('aria-pressed', String(tab === key));
      if (key === 'coop') {
        coopBadge = el('span', 'coop-badge', coopStatus);
        coopBadge.hidden = !coopStatus;
        t.append(coopBadge);
      }
      tabs.append(t);
    }
    chapterProgressButton = button(chapterRequest ? '查看推演进度' : '返回生成表单', start);
    chapterProgressButton.hidden = !chapterView || showingChapter;
    tabs.append(chapterProgressButton);
    if (b && !b.standaloneCoop && tab === 'map') {
      tabs.append(el('span', 'progress', progress));
      undoButton = button(b.endedEarly ? '撤销结章' : '撤销本次位移', () => runHistory(actions.undo));
      redoButton = null;
      tabs.append(undoButton);
      if (snapshot.canRedo && !staleSettlement && actions.redo && drawer === null) {
        redoButton = button(snapshot.redoFinish ? '恢复结章' : '恢复上次位移', () => runHistory(actions.redo));
        tabs.append(redoButton);
      }
      syncHistory(snapshot, recovery);
      const reviewBody = (!recovery || (recovery.optional && !recovery.pending)) && actions.reviewBody?.();
      if (reviewBody) tabs.append(button('按当前正文重新结算', reviewBody));
      if (drawer === null && !chapterView) {
        if (b.status === 'active' && actions.finish) {
          const finish = button('主动结束本章', () => {
            if (actions.chatKey?.() !== chat || state().revision !== snapshot.revision)
              return notice('棋盘已改变，请重新打开路线图');
            if (globalThis.confirm('在当前位置结束《' + b.title + '》？已结算的好感和线索会保留，未完成的羁绊可在下章重新编入。不会自动生成结局。'))
              actions.finish();
          });
          finish.disabled = paused || Boolean(staleSettlement || recovery?.pending);
          tabs.append(finish);
        }
        if (canRecommend()) tabs.append(button('AI 推荐新副本', start));
        tabs.append(button('手动开启新副本', () => open('map', 'new-manual')));
      }
    }
    const restoreChapter = showingChapter && chapterView;
    const body = restoreChapter ? chapterView.body : el('div', 'body');
    coopView.captureDrafts?.();
    delete coopView.captureDrafts;
    content.replaceChildren(header, tabs, alerts, body);
    if (tab === 'coop') {
      renderCoop(body, { snapshot, settings: settings(), actions, view: coopView, focusCharacter: coopTarget?.character,
        refresh: () => { if (modal.open && tab === 'coop') render(true); },
        locate: id => {
          selected = id;
          scroll = null;
          open('map');
        },
      });
      return;
    }
    if (tab === 'settings') {
      settingsView(body);
      return;
    }
    if (b?.standaloneCoop && drawer === null) {
      if (staleSettlement && !recovery) body.append(button('手动开启新副本', () => open('map', 'new-manual')));
      body.append(el('h3', null, '💎 独立羁绊事件 · ' + progress),
        el('p', null, n.coop.inlineOpening ? '首轮已随剧情演出。回到聊天回应角色即可继续。' : '回到聊天发送消息继续演出。事件结束后自动返回原进度。'),
        button('打开当前事件面板', () => open('coop', 'event'), 'primary'));
      return;
    }
    if (!b || drawer !== null) {
      drawer ??= 'new';
      if (restoreChapter) {
        checkRecommendationProgress = chapterView.checkProgress;
        checkRecommendationProgress();
      } else chapterForm(body, snapshot, chatChanged && !userAction);
      return;
    }
    body.append(el('p', 'premise', b.premise));
    if (b.status === 'active' && b.opening && !b.pendingRoutes && !paused && !staleSettlement)
      body.append(button('开始本章剧情', () => actions.playOpening(b.id, chat)));
    if (b.chapterPlan && b.status === 'active')
      body.append(outlinePanel(b, snapshot.revision, !paused && !staleSettlement && !recovery?.pending, chat));
    if (b.chapterPlan?.beats?.length && !b.standaloneCoop)
      body.append(beatsPanel(b, snapshot.revision, !paused && !staleSettlement && !recovery?.pending, chat));
    if (b.achievements && !b.standaloneCoop)
      body.append(achievementsPanel(b, snapshot.revision, !paused && !staleSettlement && !recovery?.pending, chat));
    if (b.status === 'completed' && !staleSettlement && !recovery?.pending) {
      const { endingTitle, tone, summary, aftermath } = chapterSummary(b, true);
      const card = el('section', 'settled');
      const heading = el('div', 'outcome-head');
      heading.append(el('strong', null, (b.endedEarly ? '本章已主动结束 · ' : '👑 本章结局结算 · ') + endingTitle));
      const badge = outcomeBadge(tone);
      if (badge) heading.append(badge);
      card.append(heading, el('p', null, summary));
      if (aftermath) card.append(el('p', 'ending-aftermath', aftermath));
      card.append(button('开启下一章新副本', start));
      body.append(card);
    }
    const inspector = el('div');
    inspector.id = 'sg-node-intel';
    const inspect = () => {
      inspector.replaceChildren();
      intel(inspector, b, lastReview, staleSettlement || recovery?.pending);
    };
    chart(body, b, inspect);
    const panel = el('section', 'map-panel');
    inspectorPanel = inspector;
    inspectorToggle = button('收起详情', () => showInspector(inspector.hidden), 'text-button');
    inspectorToggle.setAttribute('aria-controls', inspector.id);
    showInspector(true);
    panel.append(inspectorToggle, inspector);
    body.append(panel);
    inspect();
  }
  return {
    render,
    open,
    close,
    start,
    flashPill,
    cancelBeats,
    cancelPending() {
      cancelBeats();
      const view = chapterView;
      cancelRecommendation();
      cancelChapter();
      if (view?.body.parentNode === content) {
        checkRecommendationProgress = null;
        drawer = null;
      }
    },
    signal(route) {
      if (route === 'wildcard')
        notice(
          getNodeMeta('wildcard', state().board.genre)[0] +
            ' 你的行动开辟了新路径：' + state().board.nodes[state().board.currentNodeId].title,
        );
      if (route === 'replan') notice('🔥 局势剧变，前方路线已重新推演');
    },
  };
}
