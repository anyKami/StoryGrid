import { DEFAULTS, GENRES, check, normalizeLayers } from './src/types.js';
import { createDirector } from './src/director.js';
import { createEngine } from './src/interceptor.js';
import { append, cacheSettlement, metadata, operationId, replay, resettlementReply, rollbackOperation, writeMetadata } from './src/state.js';
import { settleText } from './src/settlement.js';
import { buildPrompt } from './src/prompt.js';
import { settleBoard, transition } from './src/transitions.js';
import { routes } from './src/board.js';
import { createMap } from './src/ui-map.js';
import { renderChoices, fillRoute } from './src/ui-choices.js';
import { renderSettings } from './src/ui-settings.js';
import { resolveHostModule } from './src/main-request.js';
import { endpoint, testConnection, listModels, withDeadline } from './src/llm.js';
import { chatPresetList } from './src/presets.js';
import { el, notice, judgeError } from './src/dom.js';

// saveChatConditional in SillyTavern may resolve even when the server refused
// the write. Check the original chat and swipe, including after navigation.
async function saveManual(ctx, index, swipe, id) {
  const character = ctx.characters?.[ctx.characterId];
  const group = ctx.groupId != null && ctx.groupId !== '';
  const target = group ? { id: ctx.chatId } : character && {
    ch_name: character.name, avatar_url: character.avatar, file_name: ctx.chatId,
  };
  const saved = await ctx.saveChat();
  check(saved !== false, '棋盘保存失败');
  if (!target || !ctx.getRequestHeaders) return;
  let file;
  try {
    file = await withDeadline(async signal => {
      const url = resolveHostModule(group ? '/api/chats/group/get' : '/api/chats/get');
      const response = await fetch(url, {
        method: 'POST', headers: ctx.getRequestHeaders(), cache: 'no-store', body: JSON.stringify(target), signal,
      });
      check(response.ok, '读取聊天存档 HTTP ' + response.status);
      const rows = await response.json();
      check(Array.isArray(rows), '聊天存档格式异常');
      return rows;
    }, 10000, '读取聊天存档超时');
  } catch (cause) {
    const error = new Error('无法确认棋盘已保存，请刷新聊天核对', { cause });
    error.unverified = true;
    throw error;
  }
  const first = file[0];
  const hasHeader = first && (first.chat_metadata !== undefined ||
    (first.mes === undefined && (first.user_name !== undefined || first.character_name !== undefined)));
  const message = file[index + (hasHeader ? 1 : 0)];
  const record = metadata({ ...message, swipe_id: swipe });
  check(record.ops?.some(op => op.id === id), '存档未写入本次棋盘操作');
}

export function mount({ context, director: substitute, connectionTest, loadModels = listModels }) {
  const ctx = context();
  const hostSettings = ctx.extensionSettings;
  hostSettings.storyGrid = {
    ...structuredClone(DEFAULTS),
    ...Object.fromEntries(Object.entries(hostSettings.storyGrid ?? {}).filter(([key]) => Object.hasOwn(DEFAULTS, key))),
    maxPerLayer: [5, 6, 7].includes(hostSettings.storyGrid?.maxPerLayer) ? hostSettings.storyGrid.maxPerLayer : DEFAULTS.maxPerLayer,
    endings: [2, 3, 4].includes(hostSettings.storyGrid?.endings) ? hostSettings.storyGrid.endings : DEFAULTS.endings,
    genre: Object.hasOwn(GENRES, hostSettings.storyGrid?.genre) ? hostSettings.storyGrid.genre : DEFAULTS.genre,
    genreTemplates: { ...hostSettings.storyGrid?.genreTemplates },
    recommendChapters: typeof hostSettings.storyGrid?.recommendChapters === 'boolean'
      ? hostSettings.storyGrid.recommendChapters : DEFAULTS.recommendChapters,
    layers: normalizeLayers(hostSettings.storyGrid?.layers),
  };
  const settings = () => hostSettings.storyGrid;
  const state = () => replay(context().chat);
  const save = () => context().saveChat();
  const inject = (text) =>
    context().setExtensionPrompt('story_grid_director', text, 1, 0, false, 0);
  const director = substitute ?? createDirector(context, settings);
  // Save verification can outlive navigation. Only a new turn in the same
  // chat needs to wait for this write to commit or roll back.
  const savingChats = new Map();
  let map,
    manualRequest = null,
    retryFeedback = null,
    resettleFeedback = null,
    recommendRequest = null,
    recommendRevision = 0,
    probe = null,
    generating = false,
    generationId = 0,
    frame = 0;
  const engine = createEngine({
    context,
    settings,
    director,
    inject,
    save,
    onError: judgeError,
    onStale: message => notice(canResettle(context().chat, state())
      ? '本楼结算等待更新。可点击「按当前正文重新结算」、恢复原文或手动开启新副本。'
      : message),
    onPersistenceError: report,
    onSettlementError: (error) => notice('本楼结算未写入：' + error.message),
    changed(route) {
      render();
      map.signal(route);
    },
  });
  function report(error) {
    notice(error?.message || String(error));
  }
  function render() {
    map.render();
    scheduleChoices();
  }
  function schedule() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      try {
        render();
      } catch (e) {
        report(e);
      }
    });
  }
  function choose(edge, mode = 'default') {
    try {
      check(!manualRequest && !savingChats.has(context().chatId) && !generating && settings().enabled, '请等待当前操作完成');
      const { board, staleSettlement } = state();
      check(!staleSettlement, '结算等待更新，请恢复原文或手动开启新副本');
      check(
        routes(board).some((e) => e.id === edge.id),
        '这条路线已变化，请重新选择',
      );
      const edit = mode === 'edit' || (mode === 'default' && settings().actionMode === 'draft');
      fillRoute(edge, edit, {
        textarea: document.querySelector('#send_textarea'),
        send: document.querySelector('#send_but'),
        select: (route, editing) => {
          engine.select(route, editing);
          scheduleChoices();
        },
        close: map.close,
      });
    } catch (e) {
      report(e);
    }
  }
  function recommendKey() {
    const { chatId, chat } = context();
    const s = settings();
    let customUrl;
    if (s.mode === 'custom' && s.url?.trim()) {
      try { customUrl = endpoint(s.url.trim()); } catch { /* Invalid settings cannot generate recommendations. */ }
    }
    return JSON.stringify([
      chatId, chat.length, chat.at(-1)?.swipe_id ?? 0, state().revision, recommendRevision,
      s.mode, customUrl, s.profile, s.model, s.chatPreset, s.character, s.lore, s.recent, s.chars,
    ]);
  }
  async function recommend(options, signal) {
    check(settings().enabled, '请先在设置中启用剧情棋盘');
    check(settings().recommendChapters, '剧情方向推荐已关闭');
    const { chatId, chat } = context();
    check(chat.at(-1) && chatId, '请先打开含有消息的角色聊天');
    check(!generating && !manualRequest && !savingChats.has(chatId), '请等待本轮操作结束');
    signal?.throwIfAborted();
    recommendRequest?.abort();
    const controller = new AbortController();
    const abort = () => controller.abort();
    const key = recommendKey();
    signal?.addEventListener('abort', abort, { once: true });
    recommendRequest = controller;
    try {
      const result = await director.recommend(options, controller.signal);
      controller.signal.throwIfAborted();
      check(recommendKey() === key, '聊天或棋盘已改变，请重新推荐');
      return result;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (recommendRequest === controller) recommendRequest = null;
    }
  }
  function canResettle(chat, snapshot) {
    return typeof director.settleReply === 'function' && resettlementReply(chat, snapshot);
  }
  function settlementStatus(snapshot) {
    if (!settings().enabled) return null;
    const { chat, chatId } = context();
    const reply = chat.at(-1);
    const feedback = resettleFeedback?.chatId === chatId && resettleFeedback?.reply === reply &&
      resettleFeedback?.swipe === reply?.swipe_id && resettleFeedback?.text === reply?.mes
      ? resettleFeedback : null;
    if (!feedback?.pending && !canResettle(chat, snapshot)) return null;
    return {
      action: () => resettleHere(reply),
      pending: !!feedback?.pending || engine.settlingReply(reply),
      feedback,
    };
  }
  async function manual(kind, options, signal) {
    signal?.throwIfAborted();
    check(!manualRequest && !savingChats.has(context().chatId) && !generating, '请等待本轮操作结束');
    check(settings().enabled, '请先在设置中启用剧情棋盘');
    const initial = context(),
      chatId = initial.chatId,
      anchor = initial.chat.at(-1),
      snapshot = state(),
      { board, revision, canUndo, staleSettlement } = snapshot;
    const resettle = kind === 'resettle';
    check(anchor && chatId, '请先打开含有消息的角色聊天');
    check(resettle ? canResettle(initial.chat, snapshot) : kind === 'start' || !staleSettlement,
      '结算等待更新，请恢复原文或手动开启新副本');
    if (resettle) check(!engine.settlingReply(anchor), '请等待本轮结算结束');
    const retry = kind === 'retryTurn';
    const user = (resettle || retry) && initial.chat.slice(0, -1).findLast(m => m.is_user && !m.is_system);
    const turn = metadata(anchor).turn ?? metadata(user).receipt;
    const userText = user?.mes;
    if (kind === 'undo') check(canUndo, '没有可撤销的位移');
    if (kind === 'refresh') check(board?.status === 'active', '请先开启副本');
    const skipped = retry && metadata(anchor).turn;
    if (retry) check(!anchor.is_user && board?.status === 'active' && skipped?.op === null && skipped.base === revision,
      '当前正文没有可补判的棋盘回合');
    const swipe = anchor.swipe_id, replyText = anchor.mes;
    if (retry) check(user && skipped.input === userText && typeof replyText === 'string' &&
      !['', '...', '…'].includes(replyText.trim()), '补判需要原玩家输入和完整的本楼正文');
    if (kind === 'start') recommendRequest?.abort();
    engine.cancelSettlement();
    const controller = new AbortController();
    let saving = false;
    const abort = () => {
      controller.abort();
      if (!saving && manualRequest === controller) manualRequest = null;
    };
    signal?.addEventListener('abort', abort, { once: true });
    manualRequest = controller;
    try {
      const op = { id: operationId(), base: revision, kind };
      if (kind === 'start') op.board = await director.start(options, controller.signal);
      if (kind === 'refresh') {
        op.kind = 'turn';
        op.decision = await director.decide(
          board,
          '重推现有下格路线',
          null,
          true,
          controller.signal,
        );
      }
      function confirmCurrent() {
        controller.signal.throwIfAborted();
        const now = context();
        const latest = state();
        check(
          !generating &&
            now.chatId === chatId &&
            now.chat.at(-1) === anchor &&
            latest.revision === revision &&
            (resettle ? canResettle(now.chat, latest) : kind === 'start' || !latest.staleSettlement) &&
            anchor.swipe_id === swipe &&
            (!(retry || resettle) || (anchor.mes === replyText && user?.mes === userText &&
              user === now.chat.slice(0, -1).findLast(m => m.is_user && !m.is_system))),
          '聊天或棋盘已改变，本次结果已放弃',
        );
        return now;
      }
      let prompt, settlement;
      if (retry) {
        op.kind = 'turn';
        op.reviewed = true;
        op.decision = await director.decide(board, skipped.input, null, false, controller.signal, replyText);
        confirmCurrent();
        const next = transition(board, op.decision);
        prompt = buildPrompt(next, settings());
        if (settings().postTurn && director.settleReply) {
          options?.progress?.('正在按本楼正文结算与更新路线…');
          const result = await director.settleReply(next, replyText, controller.signal);
          settleBoard(next, result);
          settlement = { kind: 'settle', id: operationId(), base: op.id, text: replyText, result };
        } else op.reviewText = replyText;
      }
      if (resettle) {
        options?.progress?.('正在按当前正文重新结算…');
        const resolved = await settleText({
          chat: initial.chat, index: initial.chat.length - 1, user, board, base: revision, text: replyText,
          director, signal: controller.signal, current: confirmCurrent, recheck: true,
        });
        Object.assign(op, { kind: 'settle', text: replyText, ...resolved });
      }
      const now = confirmCurrent();
      if (retry) options?.progress?.('正在保存补判结果…');
      const last = settlement ?? op;
      let release, undoCache, unverified = false;
      savingChats.set(chatId, new Promise(resolve => { release = resolve; }));
      saving = true;
      try {
        append(anchor, op);
        if (retry) writeMetadata(anchor, { turn: { ...skipped, op, prompt } });
        if (settlement) append(anchor, settlement);
        if (last.kind === 'settle' && user && turn?.input === userText && (retry || turn.op?.id === revision))
          undoCache = cacheSettlement(user, last);
        await saveManual(now, now.chat.length - 1, swipe, last.id);
      } catch (error) {
        unverified = Boolean(error?.unverified);
        if (!unverified) {
          undoCache?.();
          if (settlement) rollbackOperation(anchor, swipe, settlement.id);
          rollbackOperation(anchor, swipe, op.id, skipped);
        }
        if (context().chatId === chatId) render();
        throw error;
      } finally {
        savingChats.delete(chatId);
        release(!unverified);
      }
      if (manualRequest === controller && context().chatId === chatId) {
        if (!generating) engine.reset();
        render();
      }
    } finally {
      signal?.removeEventListener('abort', abort);
      if (manualRequest === controller) manualRequest = null;
    }
  }
  map = createMap({
    state,
    settings,
    settlementStatus,
    actions: {
      choose,
      start: (o, signal) => manual('start', o, signal),
      undo: () => manual('undo').catch(report),
      recommend: typeof director.recommend === 'function' ? recommend : undefined,
      recommendKey,
    },
    settingsView: (container) =>
      renderSettings(container, settings(), {
        save: () => {
          context().saveSettingsDebounced();
          if (!settings().enabled) resetHost();
          if (!settings().postTurn) engine.cancelSettlement();
          render();
        },
        profiles: () => hostSettings.connectionManager?.profiles ?? [],
        chatPresets: () => chatPresetList(context()),
        loadModels,
        test: async () => {
          probe?.abort();
          const controller = new AbortController();
          probe = controller;
          try {
            return await (connectionTest?.() ??
              testConnection(context(), settings(), controller.signal));
          } finally {
            if (probe === controller) probe = null;
          }
        },
      }),
  });
  async function retryHere(reply) {
    const { chat, chatId } = context();
    if (chat.at(-1) !== reply || retryFeedback?.pending) return;
    const feedback = { chatId, reply, swipe: reply.swipe_id, text: reply.mes, pending: true };
    retryFeedback = feedback;
    const progress = (message) => {
      feedback.message = message;
      if (retryFeedback === feedback) scheduleChoices();
    };
    progress('正在补判本楼路线…');
    try {
      await manual('retryTurn', { progress });
      feedback.message = '本楼路线已补判。';
    } catch (error) {
      feedback.message = error?.unverified ? error.message : '补判失败：' + (error?.message || String(error));
      feedback.failed = true;
    } finally {
      feedback.pending = false;
      if (retryFeedback === feedback) scheduleChoices();
    }
  }
  async function resettleHere(reply) {
    const { chat, chatId } = context();
    if (canResettle(chat, state()) !== reply || resettleFeedback?.pending || engine.settlingReply(reply)) return;
    const feedback = { chatId, reply, swipe: reply.swipe_id, text: reply.mes, pending: true };
    resettleFeedback = feedback;
    const progress = () => {
      if (resettleFeedback === feedback) render();
    };
    try {
      await manual('resettle', { progress });
    } catch (error) {
      if (resettleFeedback === feedback) {
        if (error?.unverified) report(error);
        feedback.message = '重新结算失败：' + (error?.message || String(error));
        feedback.failed = true;
      }
    } finally {
      feedback.pending = false;
      if (resettleFeedback === feedback) {
        if (!feedback.failed) resettleFeedback = null;
        render();
      }
    }
  }
  function scheduleChoices() {
    // Preserve focus and uncommitted edits in the settings tab.
    const { chat, chatId } = context(),
      idx = chat.findLastIndex((m) => !m.is_user && !m.is_system);
    const snapshot = state();
    const { board, revision, completedAt, staleSettlement } = snapshot;
    const recovery = settlementStatus(snapshot);
    const completedReply = Number.isInteger(completedAt) && chat[completedAt];
    const targetIdx = recovery ? chat.length - 1 : board?.status === 'completed'
      ? (completedReply && !completedReply.is_user && !completedReply.is_system ? completedAt : -1)
      : idx;
    const reply = chat[targetIdx];
    const turn = metadata(reply).turn;
    const feedback = retryFeedback;
    const currentFeedback = feedback?.chatId === chatId && feedback?.reply === reply &&
      feedback?.swipe === reply?.swipe_id && feedback?.text === reply?.mes && targetIdx === chat.length - 1
      ? feedback : null;
    renderChoices(
      targetIdx < 0 ? null : document.querySelector('#chat .mes[mesid="' + targetIdx + '"] .mes_text'),
      settings().enabled && !staleSettlement ? board : null,
      {
        choose,
        actionMode: settings().actionMode,
        refresh: () => manual('refresh').catch(report),
        retryTurn: board?.status === 'active' && turn?.op === null && turn.base === revision && idx === chat.length - 1 &&
          (() => retryHere(reply)),
        retryFeedback: currentFeedback,
        settlementStatus: recovery,
        start: map.start,
        selection: engine.selectedEdge(board, revision),
        settling: engine.settling && targetIdx === idx,
        clearSelection: () => {
          engine.clearSelection();
          scheduleChoices();
        },
      },
    );
  }
  function entry() {
    const menu = document.querySelector('#extensionsMenu');
    if (menu && !document.querySelector('#sg-settings-entry')) {
      const shortcut = el('div');
      shortcut.id = 'sg-settings-entry';
      shortcut.className = 'list-group-item flex-container flexGap5 interactable';
      shortcut.tabIndex = 0;
      shortcut.setAttribute('role', 'button');
      shortcut.setAttribute('aria-haspopup', 'dialog');
      const icon = el('i');
      icon.className = 'fa-solid fa-map';
      icon.setAttribute('aria-hidden', 'true');
      shortcut.append(icon, el('span', null, '剧情棋盘设置'));
      shortcut.addEventListener('click', () => map.open('settings'));
      shortcut.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        shortcut.click();
      });
      menu.append(shortcut);
    }
  }
  globalThis.storyGridInterceptor = async (_chat, _size, _abort, type, dryRun = false) => {
    try {
      if (!dryRun && type !== 'quiet' && type !== 'dryRun') {
        generating = true;
        recommendRequest?.abort();
        const id = ++generationId;
        const { chat, chatId } = context();
        const writing = savingChats.get(chatId);
        if (writing) {
          const tail = chat.at(-1), swipe = tail?.swipe_id, text = tail?.mes;
          const ready = await writing;
          const now = context();
          if (generationId !== id || !generating || now.chatId !== chatId || now.chat.at(-1) !== tail ||
              tail?.swipe_id !== swipe || tail?.mes !== text) return;
          if (!ready) {
            engine.reset();
            return;
          }
        }
      }
      await engine.intercept(type, dryRun);
    } catch (e) {
      generating = false;
      engine.reset();
      report(e);
    }
  };
  const events = ctx.eventTypes,
    source = ctx.eventSource;
  const listen = (name, fn) => {
    if (events?.[name]) source.on(events[name], fn);
  };
  listen('MESSAGE_RECEIVED', async (i, type) => {
    if (type !== 'quiet' && type !== 'dryRun') {
      generating = false;
      recommendRevision++;
    }
    try {
      await engine.received(Number(i), type);
    } catch (e) {
      report(e);
    }
    schedule();
  });
  function resetHost() {
    retryFeedback = null;
    resettleFeedback = null;
    map.cancelPending();
    recommendRequest?.abort();
    recommendRequest = null;
    manualRequest?.abort();
    manualRequest = null;
    probe?.abort();
    probe = null;
    engine.reset();
    generating = false;
  }
  for (const name of ['CHAT_CHANGED', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SWIPED'])
    listen(name, () => {
      if (name === 'MESSAGE_EDITED') recommendRevision++;
      resetHost();
      schedule();
    });
  function updateDraft(event) {
    // ST clears its textarea programmatically as it sends. Only a player's edit releases the lock.
    if (
      event.isTrusted && !event.isComposing &&
      event.target.id === 'send_textarea' &&
      engine.updateDraft(event.target.value)
    )
      scheduleChoices();
  }
  document.addEventListener('input', updateDraft);
  document.addEventListener('compositionend', updateDraft);
  for (const name of ['CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_UPDATED'])
    listen(name, schedule);
  listen('GENERATION_STOPPED', resetHost);
  for (const name of ['GENERATION_ENDED', 'GENERATION_STOPPED'])
    listen(name, () => {
      generating = false;
      if (name === 'GENERATION_ENDED') engine.generationEnded();
      schedule();
    });
  listen('APP_READY', () => {
    entry();
    schedule();
  });
  entry();
  schedule();
  return { map, engine, render, manual, choose };
}
if (globalThis.SillyTavern?.getContext)
  mount({ context: () => globalThis.SillyTavern.getContext() });
