import { ACHIEVEMENT_VIEWS, isSideStory, adultEnabled, ADULT_MODES, DEFAULTS, judgeMode, GENRES, NARRATIVE_MODES, SAVE_VERIFICATION, check, normalizeLayers, normalizeLength, shouldVerifySave } from './src/types.js';
import { bindRecovery, planRecovery } from './src/history-recovery.js';
import { editAct } from './src/chapter-plan.js';
import { pendingBeats } from './src/story-beats.js';
import { createDirector, playerAction, samePlayerAction } from './src/director.js';
import { createEngine, hasCompletedReply, sameRoute } from './src/interceptor.js';
import { watchReplyEdits } from './src/reply-edit.js';
import { append, settlementBase, settlementBody, replySource, selectReplyBody, tailAllowsSettlement, cacheSettlement, metadata, operationId, replay, resettlementReply, unsettledReply, unsettledTurn, rollbackOperation, sameSettlementText, usableReply, writeMetadata } from './src/state.js';
import { collectMemories } from './src/echoes.js';
import { verifyEcho } from './src/echo-routes.js';
import { settleText } from './src/settlement.js';
import { buildPrompt } from './src/prompt.js';
import { createPromptStats } from './src/prompt-stats.js';
import { transition } from './src/transitions.js';
import { awaitingCoopReply, routes } from './src/board.js';
import { openingOptions, plannedEvent, playedOpening, retainedEvent, scheduledEvent } from './src/coop-opening.js';
import { applyAffinity, applyCoopAction, chapterCoopIds, coopSlot, coopTrigger, exportCoop, importCoop, reachesCoopThreshold } from './src/coop-model.js';
import { PROMPT_BOOK, getPromptWorldbookStatus, syncPromptWorldbook, readProsePreferences } from './src/prompt-worldbook.js';
import { applyCoopControl } from './src/transitions.js';
import { createMap } from './src/ui-map.js';
import { renderChoices, fillRoute, chapterCarryOver } from './src/ui-choices.js';
import { renderSettings } from './src/ui-settings.js';
import { resolveHostModule } from './src/main-request.js';
import { endpoint, testConnection, listModels, withDeadline } from './src/llm.js';
import { chatPresetList } from './src/presets.js';
import { button, confirmDialog, el, notice, judgeError } from './src/dom.js';
import { findEarned } from './src/achievements.js';
import { createAchievementNotifier, diffAchievementEvents, renderFloorBadges, seedNotifiedKeys } from './src/ui-achievements.js';

// saveChatConditional in SillyTavern may resolve even when the server refused
// the write. Check the original chat and swipe, including after navigation.
function saveTarget(ctx, index, swipe, id, rosterLocation, branchId) {
  const character = ctx.characters?.[ctx.characterId];
  const group = ctx.groupId != null && ctx.groupId !== '';
  const target = group ? { id: ctx.chatId } : character && {
    ch_name: character.name, avatar_url: character.avatar, file_name: ctx.chatId,
  };
  return target && ctx.getRequestHeaders ? { group, target, index, swipe, id, rosterLocation, branchId } : null;
}
async function readSaved(ctx, { group, target }) {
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
  return file;
}
function hasChatHeader(first) {
  return first && (first.chat_metadata !== undefined ||
    (first.mes === undefined && (first.user_name !== undefined || first.character_name !== undefined)));
}
function containsWrite(file, { index, swipe, id, rosterLocation, branchId, bindings, bodyId }) {
  if (bindings) return bindings.every(binding => containsWrite(file, binding));
  const first = file[0];
  const hasHeader = hasChatHeader(first);
  if (rosterLocation) {
    const savedRoster = rosterLocation === 'header' ? first?.chat_metadata : file[hasHeader ? 1 : 0];
    return savedRoster?.storyGridCoopOps?.some(op => op.id === id);
  }
  const message = file[index + (hasHeader ? 1 : 0)];
  const branch = branchId && message?.swipe_info?.find(row => row?.extra?.storyGridMap?.branchId === branchId);
  const record = branch?.extra.storyGridMap ?? metadata({ ...message, swipe_id: swipe });
  return (!branchId || record.branchId === branchId) &&
    (!bodyId || record.bodyId === bodyId) && record.ops?.some(op => op.id === (bodyId ?? id));
}

export function mount({ context, director: substitute, connectionTest, loadModels }) {
  const ctx = context();
  const hostSettings = ctx.extensionSettings;
  hostSettings.storyGrid = {
    ...structuredClone(DEFAULTS),
    ...Object.fromEntries(Object.entries(hostSettings.storyGrid ?? {}).filter(([key]) => Object.hasOwn(DEFAULTS, key))),
    coopTrigger: coopTrigger(hostSettings.storyGrid),
    maxPerLayer: [5, 6, 7].includes(hostSettings.storyGrid?.maxPerLayer) ? hostSettings.storyGrid.maxPerLayer : DEFAULTS.maxPerLayer,
    endings: [2, 3, 4].includes(hostSettings.storyGrid?.endings) ? hostSettings.storyGrid.endings : DEFAULTS.endings,
    genre: Object.hasOwn(GENRES, hostSettings.storyGrid?.genre) ? hostSettings.storyGrid.genre : DEFAULTS.genre,
    adultMode: Object.hasOwn(ADULT_MODES, hostSettings.storyGrid?.adultMode) ? hostSettings.storyGrid.adultMode : DEFAULTS.adultMode,
    narrativeMode: Object.hasOwn(NARRATIVE_MODES, hostSettings.storyGrid?.narrativeMode)
      ? hostSettings.storyGrid.narrativeMode : DEFAULTS.narrativeMode,
    genreTemplates: { ...hostSettings.storyGrid?.genreTemplates },
    recommendChapters: typeof hostSettings.storyGrid?.recommendChapters === 'boolean'
      ? hostSettings.storyGrid.recommendChapters : DEFAULTS.recommendChapters,
    saveVerification: Object.hasOwn(SAVE_VERIFICATION, hostSettings.storyGrid?.saveVerification)
      ? hostSettings.storyGrid.saveVerification : DEFAULTS.saveVerification,
    achievementView: Object.hasOwn(ACHIEVEMENT_VIEWS, hostSettings.storyGrid?.achievementView)
      ? hostSettings.storyGrid.achievementView : DEFAULTS.achievementView,
    achievementPopup: typeof hostSettings.storyGrid?.achievementPopup === 'boolean'
      ? hostSettings.storyGrid.achievementPopup : DEFAULTS.achievementPopup,
    achievementProgressToast: typeof hostSettings.storyGrid?.achievementProgressToast === 'boolean'
      ? hostSettings.storyGrid.achievementProgressToast : DEFAULTS.achievementProgressToast,
    achievementFloorBadges: typeof hostSettings.storyGrid?.achievementFloorBadges === 'boolean'
      ? hostSettings.storyGrid.achievementFloorBadges : DEFAULTS.achievementFloorBadges,
    achievementSound: typeof hostSettings.storyGrid?.achievementSound === 'boolean'
      ? hostSettings.storyGrid.achievementSound : DEFAULTS.achievementSound,
    achievementEndingAnim: typeof hostSettings.storyGrid?.achievementEndingAnim === 'boolean'
      ? hostSettings.storyGrid.achievementEndingAnim : DEFAULTS.achievementEndingAnim,
    length: normalizeLength(hostSettings.storyGrid?.length, hostSettings.storyGrid?.notes),
    layers: normalizeLayers(hostSettings.storyGrid?.layers),
  };
  const settings = () => hostSettings.storyGrid;
  const state = () => {
    const { chat, chatMetadata } = context();
    return replay(chat, undefined, chatMetadata);
  };
  const save = () => context().saveChat();
  const stats = createPromptStats();
  const inject = (text, sections) => {
    context().setExtensionPrompt('story_grid_director', text, 1, 0, false, 0);
    stats.prose(text, sections);
  };
  const director = substitute ?? createDirector(context, settings, undefined, stats);
  // Save verification can outlive navigation. Only a new turn in the same
  // chat needs to wait for this write to commit or roll back.
  const savingChats = new Map();
  // SillyTavern can reuse the same array for different chats. Diagnostics
  // belong to the original owner captured before saving, not the live array.
  const saveDiagnostics = new Map();
  // Keep unverified writes independent of the latest definite error.
  const pendingChecks = new Map();
  const notifiedByChat = new Map();
  const pendingNotify = new Map();
  const animatedEndings = new Map();
  let recentSent = null;
  function notifiedSet(key) {
    let set = notifiedByChat.get(key);
    if (!set) { set = new Set(); notifiedByChat.set(key, set); }
    return set;
  }
  function syncNotifiedBaseline(key = owner(context())) {
    const snap = state();
    if (snap.board) seedNotifiedKeys(snap.board, notifiedSet(key));
  }
  const notifier = createAchievementNotifier({ getSettings: settings, flashPill: () => map?.flashPill?.() });
  function queueCheck(key, target, issue) {
    const entries = pendingChecks.get(key) ?? [];
    entries.push({ ...issue, target });
    pendingChecks.set(key, entries);
  }
  function saveErrors() {
    const key = owner(context());
    return [...(pendingChecks.get(key) ?? []), saveDiagnostics.get(key)].filter(Boolean);
  }
  // Reuse an already downloaded snapshot. Never dismiss unrelated pending checks.
  function reconcileMissing(key, file, reloaded = false) {
    const entries = pendingChecks.get(key);
    if (!entries) return;
    // After a reload the rejected write may already be absent locally as well.
    const remaining = entries.filter(row => {
      if (!row.confirmedMissing) return true;
      const present = containsWrite(file, row.target);
      return reloaded ? present : !present;
    });
    if (remaining.length) pendingChecks.set(key, remaining);
    else pendingChecks.delete(key);
  }
  async function recheckSave(pending) {
    const ctx = context(), key = owner(ctx);
    const active = () => pendingChecks.get(key)?.includes(pending);
    check(!savingChats.has(key), '请先等待保存完成');
    check(active() && ctx.getRequestHeaders, '当前没有可重新核对的写入');
    const file = await readSaved(ctx, pending.target);
    const missing = !containsWrite(file, pending.target);
    check(key === owner(context()) && active() && !savingChats.has(key),
      '聊天或保存状态已改变，请重新核对');
    if (missing) {
      pending.confirmedMissing = true;
      pending.message = '存档未写入本次操作';
    } else {
      const remaining = pendingChecks.get(key).filter(row => row !== pending);
      if (remaining.length) pendingChecks.set(key, remaining);
      else pendingChecks.delete(key);
      const deferred = pendingNotify.get(pending);
      if (deferred) {
        pendingNotify.delete(pending);
        if (owner(context()) === deferred.chatId && deferred.anchor.swipe_id === deferred.swipe &&
            metadata(deferred.anchor).branchId === deferred.branchId) {
          const seen = notifiedSet(deferred.chatId);
          const { events, keys } = diffAchievementEvents(deferred.beforeBoard, state().board, seen);
          for (const k of keys) seen.add(k);
          notifier.enqueue(events);
        }
      }
    }
    reconcileMissing(key, file);
    render();
    return !missing;
  }
  const idleRetries = new Map();
  // One message object may host many swipes, or be replaced on chat reload.
  const stopped = new Map();
  function branchKey(ctx, index, reply) {
    return JSON.stringify([owner(ctx), index, metadata(reply).branchId ?? (reply?.swipe_id ?? 0)]);
  }
  function rememberStop(ctx, index) {
    const reply = ctx.chat[index];
    if (!usableReply(reply)) return;
    if (Number.isInteger(reply.swipe_id) && !metadata(reply).branchId) writeMetadata(reply, {});
    const key = branchKey(ctx, index, reply);
    stopped.set(key, { date: reply.send_date, text: reply.mes });
    if (stopped.size > 64) stopped.delete(stopped.keys().next().value);
  }
  function isPartial(ctx, index, reply) {
    const entry = stopped.get(branchKey(ctx, index, reply));
    // The host can replace send_date when displaying a different swipe.
    return entry && (metadata(reply).branchId || entry.date === reply.send_date) &&
      sameSettlementText(entry.text, reply.mes);
  }
  let map,
    manualRequest = null,
    capsuleController = null,
    retryFeedback = null,
    resettleFeedback = null,
    automaticSettlementFailure = null,
    settlingEdit = null,
    waitingInput = null,
    recommendRequest = null,
    recommendRevision = 0,
    probe = null,
    generating = false,
    generationId = 0,
    frame = 0;
  const confirmSkip = signal => confirmDialog({
    title: '上一楼还没有结算',
    message: '继续后，上一楼尚未结算的线索、好感和剧情进展会被跳过。也可以返回，先补结算。',
    confirmText: '放弃本楼结算并继续', cancelText: '返回补结算', signal,
  });
  const confirmReplan = (recap, signal, afterReply = false) => confirmDialog({
    title: '⚠ 确认改变整个副本的后续走向？',
    message: (recap ? '判定结果：' + recap + '\n' : '') + '此行动将重绘后续大纲、路线与终点。' +
      (afterReply ? '取消会保留原路线和已生成的正文。' : '返回改写会停止生成并保留输入。'),
    confirmText: '确认改变走向', cancelText: afterReply ? '保留原路线' : '返回改写', signal,
  });
  const engine = createEngine({
    confirmSkip,
    confirmReplan,
    context,
    chatKey: owner,
    settings,
    director,
    inject,
    save,
    onError: judgeError,
    persistSettlement: persistRecord,
    persistOrdinary: (ctx, reply, index, op, user, turn) =>
      persistRecord(ctx, reply, index, op, user, turn, null, false),
    onStale: message => notice(canResettle(context().chat, state())
      ? '本楼结算等待更新。可点击「按当前正文重新结算」、恢复原文或手动开启新副本。'
      : message),
    onRouteChanged: () => notice('路线行动或代价已改变。已保留草稿并解除锁定，可重新选卡或自由发送。'),
    onPersistenceError: report,
    onPlanError: error => notice('本楼未安排羁绊，继续原剧情。' + error.message),
    onSettlementError(error, details) {
      const stage = details.phase === 'save' ? '结算保存失败：' : '结算请求或结果校验失败：';
      const message = stage + error.message;
      automaticSettlementFailure = { ...details, chatId: owner(context()), failed: true, automatic: true, message, rawReply: error.rawReply };
      notice(message);
    },
    changed(route) {
      render();
      map.signal(route);
    },
  });
  async function persistRecord(ctx, anchor, index, op, user, turn, settlement, verify = true) {
    const last = settlement ?? op;
    const chatId = owner(ctx), swipe = anchor.swipe_id, previous = metadata(anchor);
    check(!savingChats.has(chatId), '请等待本轮保存完成');
    // An ending roll directs prose. Announce its awards only once the reply is checked.
    const forecast = last.kind === 'turn' && last.decision?.outcome && !last.reviewed && director.settleReply;
    const tracksAch = !forecast && ['turn', 'settle'].includes(last.kind);
    const firstEndingReview = op.kind === 'settle' && !op.corePatch && previous.turn?.op?.decision?.outcome &&
      !previous.ops?.some(row => row.kind === 'settle' && row.base === op.base);
    const beforeBoard = firstEndingReview ? replay(ctx.chat, index - 1, ctx.chatMetadata).board : tracksAch ? state().board : null;
    // Mirror independent roster edits outside swipe-bound message metadata.
    const rosterStore = Number.isInteger(op.rosterAt) ? (ctx.chatMetadata ?? ctx.chat[0]) : null;
    const hadRoster = rosterStore && Object.hasOwn(rosterStore, 'storyGridCoopOps');
    const rosterLocation = rosterStore && (ctx.chatMetadata ? 'header' : 'firstMessage');
    let release, undoCache, branchId, readback, unverified = false;
    savingChats.set(chatId, new Promise(resolve => { release = resolve; }));
    try {
      if (rosterStore) rosterStore.storyGridCoopOps = [...(rosterStore.storyGridCoopOps ?? []), op];
      append(anchor, op, !op.corePatch);
      if (turn) writeMetadata(anchor, { turn });
      branchId = metadata(anchor).branchId;
      if (settlement) append(anchor, settlement, true);
      if (user && last.kind === 'settle') undoCache = cacheSettlement(user, last, ctx.chat);
      if (verify && settings().saveVerification !== 'light') readback = saveTarget(ctx, index, swipe, last.id, rosterLocation, branchId);
      check(await ctx.saveChat() !== false, '棋盘保存失败');
      if (readback) {
        const file = await readSaved(ctx, readback);
        reconcileMissing(chatId, file);
        check(containsWrite(file, readback), rosterLocation ? '存档未写入本次角色维护操作' : '存档未写入本次棋盘操作');
      }
      saveDiagnostics.delete(chatId);
      if (tracksAch && owner(context()) === chatId && anchor.swipe_id === swipe &&
          metadata(anchor).branchId === branchId) {
        const seen = notifiedSet(chatId);
        const { events, keys } = diffAchievementEvents(beforeBoard, state().board, seen);
        for (const k of keys) seen.add(k);
        notifier.enqueue(events);
      }
      return branchId;
    } catch (error) {
      unverified = Boolean(error?.unverified);
      const issue = { floor: index + 1, operation: last.kind, rolledBack: !unverified, message: error.message };
      if (unverified && readback) {
        queueCheck(chatId, readback, issue);
        const queued = pendingChecks.get(chatId)?.at(-1);
        if (tracksAch && queued) pendingNotify.set(queued, { chatId, anchor, swipe, branchId, beforeBoard });
      }
      else saveDiagnostics.set(chatId, issue);
      if (!unverified) {
        if (rosterStore?.storyGridCoopOps?.some(row => row.id === op.id)) {
          rosterStore.storyGridCoopOps = rosterStore.storyGridCoopOps.filter(row => row.id !== op.id);
          if (!hadRoster && !rosterStore.storyGridCoopOps.length) delete rosterStore.storyGridCoopOps;
        }
        undoCache?.();
        if (settlement) rollbackOperation(anchor, swipe, settlement.id, undefined, branchId, previous.bodyId);
        if (!previous.ops?.some(row => row.id === op.id))
          rollbackOperation(anchor, swipe, op.id, previous.turn, branchId, previous.bodyId);
      }
      throw error;
    } finally {
      savingChats.delete(chatId);
      // A readback timeout keeps the in-memory revision. The next turn uses
      // that revision after the same identity checks as a verified save.
      release();
    }
  }
  function owner(ctx) {
    // Single-chat filenames are scoped to a character. A group's current speaker is transient.
    const group = ctx.groupId === '' ? null : ctx.groupId ?? null;
    const avatar = group == null ? ctx.characters?.[ctx.characterId]?.avatar ?? null : null;
    return JSON.stringify([group, avatar, ctx.chatId]);
  }
  async function coopAction(action) {
    if (action.type === 'abort') { capsuleController?.abort(); return; }
    if (action.type === 'refreshBook') return syncPromptWorldbook(context());
    if (action.type === 'settings') {
      const s = settings(), v = action.values;
      if (v.coopTrigger !== undefined) s.coopTrigger = coopTrigger(v);
      if ([2,3].includes(v.coopTurns)) s.coopTurns = v.coopTurns;
      for (const key of ['coopAutoSelect','coopIdleSettlement'])
        if (typeof v[key] === 'boolean') s[key] = v[key];
      context().saveSettingsDebounced();
      render();
      return;
    }
    if (action.type === 'export') {
      check(context().chatId, '请先打开聊天');
      return exportCoop(state().coop, owner(context()));
    }
    return manual('coop', action, undefined, askSkipped);
  }
  function report(error) {
    notice(error?.message || String(error));
  }
  function render() {
    // Share only within this synchronous paint. Async commits must still replay the live chat.
    const snapshot = state();
    map.render(false, null, snapshot);
    scheduleChoices(snapshot);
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
  function playOpening(id, chatId) {
    try {
      const { board, staleSettlement } = state();
      check(owner(context()) === chatId && board?.id === id && board.status === 'active' &&
        board.opening && !board.pendingRoutes && !staleSettlement, '开篇状态已变化，请重新查看棋盘');
      check(!manualRequest && !savingChats.has(chatId) && !generating && settings().enabled, '请等待当前操作完成');
      const textarea = document.querySelector('#send_textarea');
      check(!textarea?.value?.trim(), '输入框已有草稿，直接发送即可演出开篇，或清空后再点击开始。');
      fillRoute({ id: 'opening', actionPrompt: '（开始本章剧情）' }, false, {
        chatKey: chatId, textarea, send: document.querySelector('#send_but'),
        select: () => engine.clearSelection(), close: map.close,
      });
    } catch (e) {
      report(e);
    }
  }
  function choose(edge, mode = 'default') {
    try {
      check(!manualRequest && !savingChats.has(owner(context())) && !generating && settings().enabled, '请等待当前操作完成');
      const { board, staleSettlement } = state();
      check(!staleSettlement, '结算等待更新，请恢复原文或手动开启新副本');
      check(!board?.pendingRoutes, '请先完成本楼的行动推演');
      const currentEdge = board && routes(board).find(e => e.id === edge.id);
      check(sameRoute(currentEdge, edge),
        '这条路线已变化，请重新选择');
      edge = currentEdge;
      const edit = mode === 'edit' || (mode === 'default' && settings().actionMode === 'draft');
      fillRoute(edge, edit, {
        chatKey: owner(context()),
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
  function chooseSpecial(special, mode = 'default') {
    try {
      check(!manualRequest && !savingChats.has(owner(context())) && !generating && settings().enabled, '请等待当前操作完成');
      const { board, staleSettlement } = state();
      check(!staleSettlement, '结算等待更新，请恢复原文或手动开启新副本');
      check(!board?.pendingRoutes, '请先完成本楼的行动推演');
      const current = board?.achievements?.special;
      check(current && current.id === special.id && current.actionPrompt === special.actionPrompt,
        '该特殊行动已变化，请重新选择');
      const edit = mode === 'edit' || (mode === 'default' && settings().actionMode === 'draft');
      fillRoute({ id: 'special:' + current.id, actionPrompt: current.actionPrompt }, edit, {
        chatKey: owner(context()),
        textarea: document.querySelector('#send_textarea'),
        send: document.querySelector('#send_but'),
        select: () => {
          engine.selectAchievement(current.id, current.actionPrompt, { special: true, actionTitle: current.actionTitle });
          scheduleChoices();
        },
        close: map.close,
      });
    } catch (e) {
      report(e);
    }
  }
  function useExperience(item, customPrompt) {
    try {
      check(!manualRequest && !savingChats.has(owner(context())) && !generating && settings().enabled, '请等待当前操作完成');
      const { board, staleSettlement } = state();
      check(!staleSettlement, '结算等待更新，请恢复原文或手动开启新副本');
      check(!board?.pendingRoutes, '请先完成本楼的行动推演');
      check(board?.status === 'active' && !board.standaloneCoop && findEarned(board, item?.id),
        '该经历当前不可用，请重新打开路线图');
      check(typeof customPrompt === 'string' && customPrompt.trim(), '请先填写如何使用该经历');
      fillRoute({ id: 'exp:' + item.id, actionPrompt: customPrompt }, true, {
        chatKey: owner(context()),
        textarea: document.querySelector('#send_textarea'),
        send: document.querySelector('#send_but'),
        select: () => {
          engine.selectAchievement(item.id, customPrompt, { special: false, name: item.name });
          scheduleChoices();
        },
        close: map.close,
      });
      return true;
    } catch (e) {
      report(e);
      return false;
    }
  }
  function recommendKey() {
    const current = context(), { chat } = current, chatId = owner(current);
    const s = settings();
    let customUrl;
    if (s.mode === 'custom' && s.url?.trim()) {
      try { customUrl = endpoint(s.url.trim()); } catch { /* Invalid settings cannot generate recommendations. */ }
    }
    return JSON.stringify([
      chatId, chat.length, chat.at(-1)?.swipe_id ?? 0, state().revision, recommendRevision,
      s.apiConfigName, s.mode, customUrl, s.mode === 'custom' ? [s.customParams, s.viaTavern] : undefined,
      s.profile, s.model, s.chatPreset, s.character, s.lore, s.nativeLoreScan, s.recent, s.chars, s.narrativeMode, s.length,
    ]);
  }
  async function recommend(options, signal) {
    check(settings().enabled, '请先在设置中启用剧情棋盘');
    check(settings().recommendChapters, '剧情方向推荐已关闭');
    const current = context(), { chat } = current, chatId = owner(current);
    check(chat.at(-1) && current.chatId, '请先打开含有消息的角色聊天');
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
  function idleOpening(snapshot) {
    const user = context().chat.findLast(m => m.is_user && !m.is_system);
    const receipt = metadata(user).receipt;
    if (!receipt?.idle || !receipt.opening || receipt.base !== snapshot.revision ||
        receipt.rosterRevision !== snapshot.rosterRevision || !samePlayerAction(receipt.input, user.mes)) return;
    return receipt.opening;
  }
  const wantsIdle = snapshot => settings().coopIdleSettlement || !!idleOpening(snapshot);
  const idleMaintenance = op => op.kind === 'coopCache' || (op.kind === 'coop' && !op.control);
  function canRepairIdle(chat, snapshot) {
    const reply = chat.at(-1), stale = snapshot.idleStale;
    if (!stale || stale.index !== chat.length - 1 || stale.base !== snapshot.revision ||
        !usableReply(reply)) return false;
    const ops = metadata(reply).ops ?? [];
    const index = ops.findIndex(op => op.kind === 'coopIdle' && op.base === stale.base);
    return index >= 0 && ops.slice(index).every(op =>
      (op.kind === 'coopIdle' && op.base === stale.base) || idleMaintenance(op));
  }
  function canResettle(chat, snapshot) {
    return typeof director.settleReply === 'function' && resettlementReply(chat, snapshot);
  }
  function pendingEndingTarget(chat, chatMetadata, snapshot) {
    if (typeof director.settleReply !== 'function' || snapshot?.board?.status !== 'completed' ||
        !snapshot.board.outcome?.score?.pending || snapshot.staleSettlement || snapshot.board.standaloneCoop ||
        !Number.isInteger(snapshot.completedAt)) return null;
    const index = snapshot.completedAt, reply = chat[index];
    if (!usableReply(reply)) return null;
    // Allow subsequent interlude affinity/roster ops while verifying the ending board itself is still pending.
    const endSnap = replay(chat, index, chatMetadata);
    if (endSnap.board?.id !== snapshot.board.id || endSnap.board?.status !== 'completed' ||
        !endSnap.board.outcome?.score?.pending || endSnap.staleSettlement) return null;
    const ops = metadata(reply).ops ?? [];
    const latestRev = settlementBase(reply, endSnap.revision);
    let cursor = latestRev, baseTurnId = null;
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const op = ops.find(row => row.id === cursor);
      if (op?.kind === 'turn') { baseTurnId = op.id; break; }
      cursor = op?.kind === 'settle' ? op.base : null;
    }
    if (!baseTurnId) return null;
    const alreadySettled = ops.some(op => op.kind === 'settle' && !op.corePatch && (op.base === baseTurnId || op.id === latestRev));
    const hasSubsequentOps = endSnap.revision !== snapshot.revision;
    const useCorePatch = alreadySettled || hasSubsequentOps;
    return { index, reply, baseTurnId, endRevision: endSnap.revision, alreadySettled, useCorePatch };
  }
  function settlementCandidate(chat, snapshot, chatMetadata = context().chatMetadata) {
    if (canResettle(chat, snapshot)) return 'stale';
    if (typeof director.settleReply === 'function' && usableReply(chat.at(-1))) {
      const turn = unsettledTurn(chat, snapshot);
      if (turn) return turn.postDisabled ? 'optional' : 'missing';
    }
    if (pendingEndingTarget(chat, chatMetadata, snapshot)) return 'pendingEnding';
    return null;
  }
  function idleRetryKey(ctx, reply) {
    return branchKey(ctx, ctx.chat.length - 1, reply);
  }
  function idleRetry(ctx, reply, base) {
    const row = idleRetries.get(idleRetryKey(ctx, reply));
    if (!row || !usableReply(reply) || row.base !== base || row.date !== reply.send_date ||
        row.branch !== metadata(reply).branchId ||
        !(sameSettlementText(row.text, reply.mes) || sameSettlementText(row.display, reply.mes))) return null;
    const user = ctx.chat.findLast(m => m.is_user && !m.is_system);
    return row.userDate === user?.send_date && samePlayerAction(row.input, user?.mes) ? row : null;
  }
  function settlementStatus(snapshot) {
    if (!settings().enabled) return null;
    const current = context(), { chat } = current, chatId = owner(current);
    const reply = chat.at(-1);
    const matches = row => row?.chatId === chatId && row.reply === reply &&
      (row.swipe ?? 0) === (reply?.swipe_id ?? 0);
    const feedback = matches(resettleFeedback) ? resettleFeedback
      : matches(automaticSettlementFailure) ? automaticSettlementFailure : null;
    const idleFeedback = feedback?.idle && feedback.pending && snapshot.revision === feedback.base
      ? feedback : idleRetry(current, reply, snapshot.revision);
    const repairIdle = canRepairIdle(chat, snapshot);
    if (repairIdle || (idleFeedback && wantsIdle(snapshot) &&
        !metadata(reply).turn && !snapshot.staleSettlement && snapshot.board?.status !== 'active' &&
        (metadata(reply).ops ?? []).every(idleMaintenance))) {
      return { pending: !!idleFeedback?.pending, feedback: idleFeedback, idle: true, opening: !!idleOpening(snapshot),
        action: () => settleIdleHere(reply, idleFeedback) };
    }
    const candidate = settlementCandidate(chat, snapshot, current.chatMetadata);
    if (!feedback?.pending && !candidate) return null;
    const pendingTarget = candidate === 'pendingEnding' ? pendingEndingTarget(chat, current.chatMetadata, snapshot) : null;
    const targetIndex = pendingTarget ? pendingTarget.index : chat.length - 1;
    const targetReply = pendingTarget ? pendingTarget.reply : reply;
    const targetFeedback = targetReply === reply ? feedback
      : (resettleFeedback?.chatId === chatId && resettleFeedback.reply === targetReply &&
          (resettleFeedback.swipe ?? 0) === (targetReply?.swipe_id ?? 0) ? resettleFeedback : null);
    const missing = candidate === 'missing' || candidate === 'optional' || candidate === 'pendingEnding' || targetFeedback?.missing === true;
    return {
      action: () => resettleHere(targetReply, targetIndex),
      pending: !!targetFeedback?.pending || engine.settlingReply(targetReply) ||
        (missing && (generating || savingChats.has(chatId))),
      feedback: targetFeedback,
      targetIndex,
      planning: missing && !!snapshot.board?.pendingRoutes,
      pendingCore: Boolean(pendingTarget || snapshot.board?.outcome?.score?.pending),
      optional: candidate === 'optional' || candidate === 'pendingEnding',
      missing,
    };
  }
  let cancelSkipped;
  async function recoverHistory() {
    const ctx = context(), key = owner(ctx);
    check(ctx.chatId && ctx.chat.length, '请先打开聊天');
    check(settings().enabled, '请先在设置中启用剧情棋盘');
    check(!generating && !manualRequest && !savingChats.has(key) && !engine.settling &&
      !engine.settlingReply(ctx.chat.at(-1)), '请等待本轮操作结束');
    const { changes, snapshot } = planRecovery(ctx.chat, ctx.chatMetadata, (index, choices, characters) => {
      const unnamed = new Map();
      const name = id => {
        if (characters[id]?.name) return characters[id].name;
        if (!unnamed.has(id)) unnamed.set(id, '未建档角色 ' + (unnamed.size + 1));
        return unnamed.get(id);
      };
      const list = choices.map((op, i) => {
        const delta = (op.affinity ?? op.result?.coopAffinity ?? []).map(row => name(row.id) + ' ' + (row.delta > 0 ? '+' : '') + row.delta);
        return (i + 1) + '. ' + (op.result?.recap || op.text || op.reviewText).slice(0, 90) +
          (delta.length ? '（好感变化 ' + delta.join('、') + '）' : '');
      });
      const input = globalThis.prompt?.('第 ' + (index + 1) + ' 条消息有多份历史结算，请输入版本编号。取消将放弃整次恢复。\\n' + list.join('\\n'));
      return choices[Number(input) - 1];
    });
    if (!changes.length) return notice('当前分支没有需要重新绑定的历史结算。');
    const { board, coop } = snapshot;
    const position = board ? board.title + ' · 第 ' + (board.nodes[board.currentNodeId].layer + 1) + ' 层' : '尚未开局';
    const summary = Object.values(coop.characters).map(c => c.name + ' ' + c.affinity);
    if (!globalThis.confirm?.([
      '信任历史结算并恢复进度？',
      '当前聊天第 ' + (changes[0].index + 1) + ' 至 ' + (changes.at(-1).index + 1) + ' 条消息中，共 ' + changes.length + ' 条需要恢复。',
      '试回放结果：' + position,
      summary.length ? '好感度：' + summary.slice(0, 8).join('、') + (summary.length > 8 ? ' 等' : '') : '',
      '仅绑定各楼当前选中的回复版本，保留现有正文和其他 Swipe，不调用 AI。',
      '旧结算可能与新正文冲突。请先备份，仅在剧情事实未改变时确认保存。',
    ].filter(Boolean).join('\\n'))) return;
    const now = context();
    check(owner(now) === key && changes.every(({ index, message, swipe, copy }) =>
      now.chat[index] === message && message.swipe_id === swipe && message.mes === copy.mes),
      '聊天已改变，请重新恢复');
    const target = settings().saveVerification === 'light' ? null : saveTarget(now);
    // The operations already existed before recovery. Verify their selected
    // versions on every affected swipe, without retaining whole chat messages.
    if (target) target.bindings = changes.map(({ index, swipe, id, copy }) =>
      ({ index, swipe, bodyId: id, branchId: metadata(copy).branchId }));
    let release, rollback, retained = false;
    savingChats.set(key, new Promise(resolve => { release = resolve; }));
    try {
      rollback = bindRecovery(changes);
      check(await now.saveChat() !== false, '历史结算恢复保存失败');
      if (target) {
        const file = await readSaved(now, target);
        reconcileMissing(key, file);
        check(containsWrite(file, target), '历史结算未完整保存，请刷新聊天核对');
      }
      retained = true;
      if (owner(context()) === key) notice('已恢复 ' + changes.length + ' 条历史结算。' + position);
    } catch (error) {
      if (error?.unverified && target) {
        retained = true;
        queueCheck(key, target, {
          floor: changes[0].index + 1, operation: 'history',
          message: '可重新核对本次恢复的 ' + changes.length + ' 条历史结算。',
        });
      } else rollback?.();
      throw error;
    } finally {
      savingChats.delete(key);
      release();
      if (owner(context()) === key) {
        if (retained) {
          engine.reset();
          automaticSettlementFailure = resettleFeedback = null;
          recommendRevision++;
          syncNotifiedBaseline(key);
        }
        render();
      }
    }
  }
  const trustHistory = () => recoverHistory().catch(report);
  function askSkipped() {
    cancelSkipped?.();
    const modal = document.querySelector('#sg-board-modal[open]');
    const box = el('div', 'recovery');
    box.setAttribute('role', 'alertdialog');
    return new Promise(resolve => {
      const finish = choice => {
        modal?.removeEventListener('close', cancel);
        box.remove();
        cancelSkipped = null;
        resolve(choice);
      };
      const cancel = () => finish('cancel');
      cancelSkipped = cancel;
      modal?.addEventListener('close', cancel);
      box.append(el('strong', null, '本楼跳过了裁判，继续操作将无法再补判。'),
        button('先补判', () => finish('retry'), 'primary'),
        button('放弃补判并继续', () => finish('discard')),
        button('取消', cancel));
      (modal ?? document.body).append(box);
    });
  }
  async function manual(kind, options, signal, skippedChoice) {
    signal?.throwIfAborted();
    if (kind === 'start' && settings().enabled && director.settleReply) {
      const ctx = context(), chatId = owner(ctx), last = ctx.chat.at(-1);
      const branch = metadata(last).branchId, swipe = last?.swipe_id;
      const current = () => owner(context()) === chatId && context().chat.at(-1) === last &&
        last?.swipe_id === swipe && metadata(last).branchId === branch;
      const job = engine.settlementFor(last);
      if (job) {
        options?.progress?.('正在等待上一楼结算…');
        await job;
        signal?.throwIfAborted();
        check(current(), '聊天已改变，请重新开启副本');
      }
      const latest = state();
      const owed = unsettledTurn(ctx.chat, latest);
      if (owed && !owed.postDisabled) {
        check(await confirmSkip(signal), '已取消开局，请先补结算本楼');
        check(current() && state().revision === latest.revision, '棋盘已改变，请重新开启副本');
      }
      if (options?.carryOver && job) {
        const carryOver = !latest.staleSettlement && chapterCarryOver(latest.board);
        check(carryOver, '上章结局已变化，请核对后再开局');
        options = { ...options, carryOver };
      }
    }
    check(!manualRequest && !savingChats.has(owner(context())) && !generating, '请等待本轮操作结束');
    check(settings().enabled, '请先在设置中启用剧情棋盘');
    const initial = context(),
      chatId = owner(initial),
      snapshot = state(),
      { board, revision, canUndo, staleSettlement } = snapshot;
    const resettle = kind === 'resettle';
    const recovery = resettle && settlementCandidate(initial.chat, snapshot, initial.chatMetadata);
    const pendingTarget = resettle && recovery === 'pendingEnding'
      ? pendingEndingTarget(initial.chat, initial.chatMetadata, snapshot) : null;
    const anchorIndex = pendingTarget ? pendingTarget.index
      : (resettle && Number.isInteger(options?.targetIndex) ? options.targetIndex : initial.chat.length - 1);
    const anchor = initial.chat[anchorIndex];
    const mode = coopTrigger(settings());
    const trigger = kind === 'coop' && options.type === 'trigger';
    const idle = kind === 'coopIdle';
    const opening = idle && idleOpening(snapshot);
    const skipAffinity = !!opening && !settings().coopIdleSettlement;
    const queued = scheduledEvent(snapshot, settings());
    const retained = kind === 'coop' && !queued && retainedEvent(snapshot, settings(), options.id);
    const cancelledQueue = kind === 'coop' && options.type === 'dismiss' && (queued || retained);
    const reviseQueue = kind === 'coop' && options.type === 'regenerate' && queued;
    if (queued && (kind === 'start' || kind === 'finish')) throw Error('请先暂缓已安排的羁绊事件');
    if (queued && kind === 'coop' && options.type === 'fail') throw Error('尚未演出，请选择暂不演出');
    check(anchor && initial.chatId, '请先打开含有消息的角色聊天');
    if (resettle && Number.isInteger(options?.targetIndex) && recovery === 'pendingEnding') {
      check(pendingTarget && pendingTarget.index === options.targetIndex, '结局楼已变化，请重新打开路线图');
    }
    if (trigger) check(usableReply(anchor), '请等待角色回复后再手动触发羁绊事件');
    check(resettle ? recovery : kind === 'start' || !staleSettlement ||
      (kind === 'coopIdle' && canRepairIdle(initial.chat,snapshot)),
      '结算等待更新，请恢复原文或手动开启新副本');
    if (board?.standaloneCoop && !staleSettlement) {
      check(['coop', 'retryTurn', 'resettle'].includes(kind), '请先完成当前羁绊事件');
      if (kind === 'coop') check(options.type !== 'import' &&
        !(options.type === 'delete' && options.id === board.nodes[board.currentNodeId].coop.characterId),
        '请先完成当前羁绊事件再替换角色档案');
    }
    if (trigger) {
      check(!scheduledEvent(snapshot, settings()), '已有待演羁绊事件，请先暂缓再更换人物');
      check(mode === 'manual', '请先将羁绊事件设为手动触发');
      check(!board?.standaloneCoop && !(board?.status === 'active' &&
        (board.sideStory || board.nodes[board.currentNodeId].coop?.status === 'active')), '番外或羁绊演出中不能开启新事件');
      check(snapshot.coop.pendingQueue.includes(options.id), '该角色尚未就绪或已有羁绊格');
    }
    const finish = kind === 'finish';
    if (finish) check(board?.status === 'active', '当前没有进行中的章节');
    const editingPlan = kind === 'outline';
    const rewrite = editingPlan && options.rewriteBeats;
    if (editingPlan) {
      check(options.revision === revision, '章节进度已改变，请重新调整目标');
      if (rewrite) check(board?.status === 'active' && pendingBeats(board).length, '本章没有待重拟的剧情点');
      else if (editAct(board, options.from, options.goal) === board) return { unchanged: true };
    }
    const historyAction = kind === 'undo' || kind === 'redo';
    if (historyAction || editingPlan || finish || resettle || kind === 'coop' || kind === 'refresh') check(!engine.settlingReply(anchor), '请等待本轮结算结束');
    const altersTurn = trigger || editingPlan || finish || kind === 'refresh' || (kind === 'coop' &&
      ['confirm','reconsider','regenerate','archive','fail','dismiss'].includes(options.type));
    if (historyAction || altersTurn) {
      const entry = metadata(anchor).turn;
      if (entry?.op === null && entry.base === revision && skippedChoice !== 'discard') {
        check(typeof skippedChoice === 'function', '请先补判本楼路线，或明确放弃补判');
        const swipe = anchor.swipe_id, text = anchor.mes;
        const choice = await skippedChoice();
        const now = context();
        check(choice !== 'cancel', '已取消操作，仍可补判本楼路线');
        check(owner(now) === chatId && now.chat.at(-1) === anchor && anchor.swipe_id === swipe &&
          sameSettlementText(text, anchor.mes) && metadata(anchor).turn === entry && state().revision === revision,
          '聊天或棋盘已改变，请重新操作');
        if (choice === 'retry') {
          await manual('retryTurn', { progress: notice });
          notice('本楼已补判，请核对结果后再操作');
          return { retried: true };
        }
        check(choice === 'discard', '未确认放弃补判');
        return manual(kind, options, signal, 'discard');
      }
    }
    if (altersTurn) {
      // A disabled switch or temporary placeholder cannot erase a previously owed verdict.
      const owed = unsettledTurn(initial.chat, snapshot);
      if (owed && !owed.postDisabled && director.settleReply && !(kind === 'coop' && options.type === 'archive'))
        throw Error(usableReply(anchor) ? '请先补结算本楼，再操作路线或羁绊事件' : '请恢复本楼正文并补结算本楼');
    }
    const retry = kind === 'retryTurn';
    const archive = kind === 'coop' && options.type === 'archive';
    const event = board?.nodes[board.currentNodeId]?.coop;
    const archiveConfirmed = archive && event?.turnsPlayed >= event?.totalTurns;
    const repairCoop = archive && revision &&
      (metadata(anchor).turn?.op?.id === revision || unsettledReply(initial.chat, snapshot));
    if (archive && board?.standaloneCoop) check(!awaitingCoopReply(event) || repairCoop, '请先回应角色，再核对归档');
    const usesInput = resettle || retry || archive || idle;
    const user = usesInput && initial.chat.slice(0, anchorIndex).findLast(m => m.is_user && !m.is_system);
    const turn = metadata(anchor).turn ?? metadata(user).receipt;
    const userText = user?.mes;
    if (kind === 'undo') check(canUndo, '没有可撤销的位移');
    if (kind === 'redo') check(snapshot.canRedo, '没有可恢复的操作');
    if (kind === 'refresh') check(board?.status === 'active', '请先开启副本');
    const skipped = retry && metadata(anchor).turn;
    if (retry) check(!anchor.is_user && board?.status === 'active' && skipped?.op === null && skipped.base === revision,
      '当前正文没有可补判的棋盘回合');
    const swipe = anchor.swipe_id, replyText = anchor.mes;
    let branch = metadata(anchor).branchId;
    if (retry) check(user && samePlayerAction(skipped.input, userText) && usableReply(anchor),
      '补判需要原玩家输入和完整的本楼正文');
    if (usesInput) {
      check(usableReply(anchor), '需要当前楼完整正文');
      const stream = initial.streamingProcessor;
      const partial = isPartial(initial, anchorIndex, anchor);
      const interrupted = stream?.messageId === anchorIndex &&
        (stream.isStopped || stream.abortController?.signal?.aborted);
      check(interrupted || hasCompletedReply(initial, anchor, initial.chat.length - 1), '请等待本楼正文生成完成');
      if (interrupted || partial) {
        check(globalThis.confirm?.('本楼生成已中止，正文可能不完整。仍要按当前片段结算吗？'),
          '已取消片段结算，请续写完成后再试');
      }
    }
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
    if (usesInput) settlingEdit = { controller, user, userText };
    if (rewrite) settlingEdit = { controller, anchor, replyText, abort };
    try {
      const op = { id: operationId(), base: revision, kind };
      if (rewrite) op.beats = await director.rewriteBeats(board, controller.signal);
      else if (editingPlan) Object.assign(op, { from: options.from, goal: options.goal.trim() });
      if (kind === 'start') {
        const ids = mode !== 'map' || isSideStory(options?.genre ?? settings().genre, options?.sideStory) ? [] : options?.coopIds ?? [];
        const available = chapterCoopIds(snapshot, settings());
        check(Array.isArray(ids) && new Set(ids).size === ids.length &&
          ids.every(id => available.includes(id)), '所选角色已不在待编入队列');
        const coopSlots = [];
        const adultMode = options?.adultMode ?? settings().adultMode;
        const genre = options?.genre ?? settings().genre;
        const adultGenre = adultEnabled(adultMode) ? genre : undefined;
        const genreRule = adultGenre === 'custom' ? (options?.genreRule ?? settings().customGenreRule ?? '').trim() : '';
        const direction = options?.direction;
        const chapterIntent = [
          direction?.title && direction.summary ? direction.title + '\n' + direction.summary : options?.theme,
          options?.chapterGoal, options?.endingPreference,
        ].filter(Boolean).join('\n');
        for (const [index, id] of ids.entries()) {
          const character = snapshot.coop.characters[id], targetRank = character.pendingTargetRank;
          let capsule = state().coop.capsules[id];
          if (!capsule || capsule.targetRank !== targetRank || capsule.stale === true ||
              (capsule.adultMode ?? 'off') !== adultMode || capsule.adultGenre !== adultGenre ||
              (capsule.genreRule ?? '') !== genreRule) {
            options.progress?.('正在准备' + character.name + '的羁绊事件（' + (index + 1) + '/' + ids.length + '）…');
            capsuleController = controller;
            render();
            const result = await director.prepareCoopCapsule(character, {
              targetLength: options.targetLength, adultMode, genre, genreRule, chapterIntent, turns: settings().coopTurns, previous: coopSlots.map(s => ({form:s.capsule.form,coreIssue:s.capsule.coreIssue})),
            }, controller.signal);
            const now = confirmCurrent();
            capsule = { ...result, id: operationId(), characterId: id, targetRank, ...(adultGenre && { adultMode, adultGenre }), ...(genreRule && { genreRule }) };
            const action = { type: 'cache', id, capsule };
            applyCoopAction(state().coop, action);
            saving = true;
            try {
              const savedBranch = await persistRecord(now, anchor, now.chat.length - 1, {kind:'coopCache',id:operationId(),base:revision,action},
                null, null, null, settings().saveVerification === 'strict');
              branch ??= savedBranch;
            } finally {
              saving = false;
            }
            confirmCurrent();
          }
          coopSlots.push(coopSlot(character, capsule));
        }
        if (capsuleController === controller) { capsuleController = null; render(); }
        options?.progress?.('正在生成本章棋盘…');
        const startOptions = mode === 'map' ? options : { ...options, coopIds: [], coopSlots: [] };
        op.board = await director.start(coopSlots.length ? {...startOptions,coopSlots} : startOptions, controller.signal, {
          snapshot, collect(rows) { if (rows.length) op.recollections = rows; },
        });
      }
      if (idle) {
        check(board?.status !== 'active' && Object.keys(snapshot.coop.characters).length, '没有可结算的章间正文');
        op.text = replySource(anchor);
        const receipt = metadata(user).receipt;
        const memory = receipt?.idle && receipt.base === revision && samePlayerAction(receipt.input, userText) &&
          snapshot.echoes.records.get(receipt.echoId);
        const review = {};
        const result = skipAffinity && !opening ? { coopAffinity: [] } :
          await director.settleIdle(snapshot.coop, op.text, controller.signal, {
            playerInput: userText ?? '', sideFloors: snapshot.sideFloors, skipAffinity, review,
            ...(memory && {memory}),
            ...(opening && { opening: opening.slot }),
          });
        confirmCurrent();
        op.memories = collectMemories(result.memories, playerAction(userText ?? ''), op.text);
        const echo = verifyEcho(result.echo, memory, null, null, op.text, review);
        if (echo) op.echo = echo;
        op.affinity = skipAffinity ? [] : result.coopAffinity;
        check(Array.isArray(op.affinity) || (op.affinity === undefined &&
          Object.values(snapshot.coop.characters).every(c => c.locked)), '缺少好感结算');
        const ready = applyAffinity(snapshot.coop, op.affinity, initial.chat.length);
        const event = playedOpening(opening, ready, result.coopOpened);
        if (event) op.event = event;
        if (skipAffinity) op.triggerOnly = true;
      }
      if (trigger && retained) {
        op.kind = 'coopQueue';
        op.event = retained;
      } else if (trigger || reviseQueue) {
        if (reviseQueue) check(queued.slot.characterId === options.id, '请确认要改写的角色');
        capsuleController = controller;
        render();
        const actor = snapshot.coop.characters[options.id];
        const planning = reviseQueue ? { ...openingOptions(snapshot, settings()), turns: queued.slot.totalTurns } : openingOptions(snapshot, settings());
        const plan = await director.prepareCoopCapsule(actor, {
          ...planning, ...(reviseQueue && { currentCapsule: queued.slot.capsule, played: 0, extra: options.extra }),
          chapterIntent: '在下一次主对话回复中自然融入首轮互动，顺着玩家的行动展开。只写企划，不代写正文。',
        }, controller.signal);
        op.kind = 'coopQueue';
        op.event = plannedEvent(actor, plan, planning, operationId());
      } else if (cancelledQueue) {
        check(cancelledQueue.slot.characterId === options.id, '请确认要取消的企划');
        if (queued) op.deferredId = options.id;
        else op.discardedId = options.id;
        op.kind = 'coopQueue';
      }
      if (repairCoop) {
        const node = board?.nodes[board.currentNodeId];
        check(node?.coop?.status === 'active' && node.coop.characterId === options.id &&
          hasCompletedReply(initial, anchor, initial.chat.length - 1) && samePlayerAction(user?.mes, turn?.input),
          '需要当前演出的完整玩家输入及正文');
        const resolved = await settleText({ chat: initial.chat, chatMetadata: initial.chatMetadata,
          archiveConfirmed, index: initial.chat.length - 1,
          user, board, base: revision, text: replyText, director, signal: controller.signal, current: confirmCurrent });
        Object.assign(op, { kind: 'settle', text: replyText, ...resolved.record });
      } else if (kind === 'coop' && !trigger && !cancelledQueue && !reviseQueue) {
        const action = { ...options };
        if (['confirm','reconsider','fail','regenerate','archive','dismiss'].includes(action.type)) {
          const node = board?.nodes[board.currentNodeId], event = node?.coop;
          check(event?.status === 'active' && event.characterId === action.id, '请选择当前演出中的羁绊格');
          const control = { nodeId: node.id, action: action.type };
          if (action.type === 'confirm') control.relationship = action.relationship;
          if (action.type === 'fail') {
            check(typeof action.reason === 'string' && action.reason.trim(), '请填写本格实际发生的失败后果');
            control.reason = action.reason.trim();
          }
          if (action.type === 'regenerate') {
            capsuleController = controller;
            render();
            const revised = await director.prepareCoopCapsule(snapshot.coop.characters[action.id], {
              adultMode: board.adultMode, genre: board, genreRule: board.genreRule, turns:event.totalTurns, previous:[], extra: action.extra ?? '', currentCapsule:event.capsule,
              played:event.turnsPlayed,
            }, controller.signal);
            control.beatPlan = revised.beatPlan;
          }
          if (action.type === 'archive') {
            check(!anchor.is_user && !anchor.is_system && replyText?.trim(), '需要当前楼完整正文');
            check(turn?.input === undefined || samePlayerAction(turn.input, userText), '本轮玩家输入已改变，请恢复原输入后重试');
            const result = await director.settleReply(board, replyText, controller.signal, snapshot.coop, {
              archiveConfirmed, skipAffinity: true, playerInput: userText ?? '',
            });
            check(result.coopEvent?.completed, '当前正文尚未满足升阶条件');
            control.event = result.coopEvent;
          }
          applyCoopControl(board, control);
          op.control = control;
          op.text = settlementBody(anchor) ?? replyText;
        } else {
          if (action.type === 'add') {
            action.id = operationId();
            action.createdAt = new Date().toISOString();
          }
          if (action.type === 'import') action.data = importCoop(action.text, owner(initial));
          check(['add','edit','delete','correct','import'].includes(action.type), '未知羁绊操作');
          const updated = applyCoopAction(snapshot.coop, action);
          if (action.type === 'edit') {
            // An old save may have created this character only on the outgoing swipe.
            const { name, aliases, notes, rankPlan, initialAffinity, createdAt } = updated.characters[action.id];
            Object.assign(action, { name, aliases, notes, rankPlan, initialAffinity, createdAt });
          }
          delete action.text;
          op.action = action;
          op.rosterAt = initial.chat.length - 1;
          op.rosterPrevious = replay(initial.chat, op.rosterAt - 1, initial.chatMetadata).revision;
          // Existing alternate replies earned their outcomes before this edit.
          const otherTails = (anchor.swipe_info ?? []).flatMap((info, i) => {
            const last = i !== swipe && info?.extra?.storyGridMap?.ops?.at(-1);
            return last?.id ? [last.id] : [];
          });
          if (otherTails.length) op.rosterAfter = otherTails;
        }
      }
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
            owner(now) === chatId &&
            (pendingTarget ? now.chat[anchorIndex] === anchor : now.chat.at(-1) === anchor) &&
            latest.revision === revision &&
            (!(idle || trigger || reviseQueue || kind === 'start') || (mode === coopTrigger(settings()) && latest.rosterRevision === snapshot.rosterRevision)) &&
            (!rewrite || sameSettlementText(anchor.mes, replyText)) &&
            (!(idle || trigger || reviseQueue) || (usableReply(anchor) && anchor.mes === replyText)) &&
            (!opening || skipAffinity === !settings().coopIdleSettlement) &&
            (resettle ? settlementCandidate(now.chat, latest, now.chatMetadata) === recovery &&
              (!pendingTarget || (pendingEndingTarget(now.chat, now.chatMetadata, latest)?.index === anchorIndex &&
                pendingEndingTarget(now.chat, now.chatMetadata, latest)?.endRevision === pendingTarget.endRevision))
              : kind === 'start' || !latest.staleSettlement ||
              (kind === 'coopIdle' && canRepairIdle(now.chat,latest))) &&
            anchor.swipe_id === swipe && metadata(anchor).branchId === branch &&
            (!usesInput || (usableReply(anchor) && samePlayerAction(userText, user?.mes) &&
              user === now.chat.slice(0, anchorIndex).findLast(m => m.is_user && !m.is_system))),
          '聊天或棋盘已改变，本次结果已放弃',
        );
        return now;
      }
      let prompt, settlement;
      if (retry) {
        options?.progress?.('正在补判本楼路线…');
        op.kind = 'turn';
        op.reviewed = true;
        op.decision = await director.decide(board, skipped.input, null, false, controller.signal, replyText);
        confirmCurrent();
        const next = transition(board, op.decision);
        if (op.decision.route === 'replan') {
          check(await confirmReplan(op.decision.recap, controller.signal, true), '已取消重绘，原路线未改变');
          confirmCurrent();
        }
        const preferences = await readProsePreferences(initial, settings(), controller.signal);
        confirmCurrent();
        prompt = buildPrompt(next, settings(), preferences, op.decision.route);
        if ((judgeMode(settings()) !== 'minimal' || next.pendingRoutes || next.nodes[next.currentNodeId]?.coop?.status === 'active') && director.settleReply) {
          options?.progress?.('正在按本楼正文结算与更新路线…');
          const resolved = await settleText({
            chat: initial.chat, chatMetadata: initial.chatMetadata, index: initial.chat.length - 1, user,
            board: next, base: op.id, pendingTurn: op, text: replyText, director, signal: controller.signal,
            current: confirmCurrent, keepDecision: true, settings,
          });
          settlement = { kind: 'settle', id: operationId(), base: op.id, text: replyText, ...resolved.record };
        } else {
          op.reviewText = replyText;
          op.postDisabled = true;
        }
      }
      if (resettle) {
        options?.progress?.(recovery !== 'stale' ? '正在补结算本楼…' : '正在按当前正文重新结算…');
        // An optional catch-up belongs to the reviewed version. Only an explicit
        // recheck selects a different display body and reopens a retrospective move.
        const text = (recovery === 'optional' || recovery === 'pendingEnding') ? settlementBody(anchor) ?? replyText : replySource(anchor);
        // Overlay core-only patches onto the ending's own revision so original settlement data and later interlude ops stay intact.
        op.base = pendingTarget
          ? (pendingTarget.useCorePatch ? pendingTarget.endRevision : pendingTarget.baseTurnId)
          : (unsettledTurn(initial.chat, snapshot)?.id ?? revision);
        if (pendingTarget?.useCorePatch) op.corePatch = true;
        const resolved = await settleText({
          chat: initial.chat, chatMetadata: initial.chatMetadata, index: anchorIndex, user, board, base: op.base, text,
          director, signal: controller.signal, current: confirmCurrent, recheck: recovery === 'stale',
          keepDecision: recovery !== 'stale', settings, confirmReplan,
          skipAffinity: Boolean(pendingTarget?.useCorePatch),
          corePatch: Boolean(pendingTarget?.useCorePatch),
        });
        if (!pendingTarget?.useCorePatch) applyAffinity(snapshot.coop, resolved.record.result.coopAffinity, anchorIndex + 1);
        Object.assign(op, { kind: 'settle', text, ...resolved.record });
      }
      const now = confirmCurrent();
      if (retry) options?.progress?.('正在保存补判结果…');
      saving = true;
      const profileOnly = op.action?.type === 'edit' && op.action.name === snapshot.coop.characters[op.action.id]?.name;
      const critical = kind === 'coopIdle' ? !!op.event || !options?.automatic || reachesCoopThreshold(snapshot.coop, op.affinity)
        : kind !== 'refresh' && !profileOnly;
      const cacheUser = user && samePlayerAction(turn?.input, userText) && (retry || turn?.op?.id === op.base) ? user : null;
      try {
        await persistRecord(now, anchor, anchorIndex, op, cacheUser,
          retry ? { ...skipped, op, prompt, promptFieldsClean: true } : null, settlement,
          shouldVerifySave(settings().saveVerification, critical, true));
      } catch (error) {
        if (owner(context()) === chatId) render();
        throw error;
      }
      if (manualRequest === controller && owner(context()) === chatId) {
        if (!generating) engine.reset();
        if (historyAction) syncNotifiedBaseline(chatId);
        render();
        if (archive) {
          const current = state().board;
          return { archived: board?.standaloneCoop ? !current?.standaloneCoop : current?.nodes[current.currentNodeId]?.coop?.status === 'completed' };
        }
      }
    } finally {
      signal?.removeEventListener('abort', abort);
      if (manualRequest === controller) manualRequest = null;
      if (settlingEdit?.controller === controller) settlingEdit = null;
      if (capsuleController === controller) { capsuleController = null; render(); }
    }
  }
  map = createMap({
    state,
    settings,
    settlementStatus,
    actions: {
      choose,
      playOpening,
      useExperience,
      coop: coopAction,
      trustHistory,
      coopBusy: () => !!capsuleController,
      coopSaving: () => savingChats.has(owner(context())),
      saveErrors,
      lastSaveError: () => saveErrors().at(-1),
      reviewBody: () => {
        const ctx = context(), chatId = owner(ctx), reply = ctx.chat.at(-1), info = metadata(reply);
        const result = info.ops?.find(op => op.id === info.bodyId);
        const base = result?.kind === 'settle' ? result.base : result?.reviewText && result.id;
        if (!base || !usableReply(reply) || sameSettlementText(settlementBody(reply), replySource(reply)) ||
            !tailAllowsSettlement(reply, base)) return;
        return async () => {
          const now = context();
          if (owner(now) !== chatId || now.chat.at(-1) !== reply || metadata(reply).bodyId !== result.id ||
              !tailAllowsSettlement(reply, base) || generating || manualRequest || engine.settling || savingChats.has(chatId)) return;
          if (!selectReplyBody(reply)) return;
          if (settlementCandidate(now.chat, state())) {
            await resettleHere(reply);
            if (owner(context()) !== chatId || context().chat.at(-1) !== reply || metadata(reply).bodyId !== null) return;
          }
          await saveBodySelection(reply, chatId).catch(report);
          render();
        };
      },
      missingSettlement: snapshot => settlementCandidate(context().chat, snapshot) === 'missing',
      recheckSave,
      chatKey: () => owner(context()),
      roleBookNames: async () => {
        const ctx = context();
        check(typeof ctx.getWorldInfoNames === 'function' && typeof ctx.loadWorldInfo === 'function',
          '当前酒馆不支持读取世界书，请手动添加角色。');
        return (await ctx.getWorldInfoNames()).filter(name => name && name !== PROMPT_BOOK);
      },
      loadRoleBook: name => context().loadWorldInfo(name),
      previewCoopImport: text => importCoop(text, owner(context())),
      bookStatus: getPromptWorldbookStatus,
      start: (o, signal) => manual('start', o, signal),
      editAct: options => manual('outline', options, undefined, askSkipped),
      rewriteBeats: director.rewriteBeats && ((revision, signal) => manual('outline', { revision, rewriteBeats: true }, signal, askSkipped)),
      finish: () => manual('finish', undefined, undefined, askSkipped).catch(report),
      historyBusy: () => engine.settlingReply(context().chat.at(-1)),
      undo: () => manual('undo', undefined, undefined, askSkipped).catch(report),
      redo: () => manual('redo', undefined, undefined, askSkipped).catch(report),
      recommend: typeof director.recommend === 'function' ? recommend : undefined,
      recommendKey,
    },
    settingsView: (container) =>
      renderSettings(container, settings(), {
        trustHistory,
        save: () => {
          context().saveSettingsDebounced();
          if (!settings().enabled) resetHost();
          if (!settings().enabled || (!settings().achievementPopup && !settings().achievementProgressToast))
            notifier.clear();
          const snapshot = state(), { board } = snapshot;
          if (judgeMode(settings()) === 'minimal' && !board?.pendingRoutes &&
              board?.nodes[board.currentNodeId]?.coop?.status !== 'active' &&
              !metadata(context().chat.at(-1)).turn?.op?.opening) engine.cancelSettlement();
          render();
        },
        promptStats: stats.read,
        bookStatus: getPromptWorldbookStatus,
        refreshBook: () => coopAction({type:'refreshBook'}),
        profiles: () => hostSettings.connectionManager?.profiles ?? [],
        chatPresets: () => chatPresetList(context()),
        loadModels: loadModels ?? ((config, signal) => listModels(config, signal, globalThis.fetch, context())),
        cancelTest: () => probe?.abort(),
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
    const current = context(), { chat } = current, chatId = owner(current);
    if (chat.at(-1) !== reply || retryFeedback?.pending) return;
    const feedback = { chatId, reply, swipe: reply.swipe_id, text: reply.mes, pending: true };
    retryFeedback = feedback;
    const progress = (message) => {
      feedback.message = message;
      if (retryFeedback === feedback) scheduleChoices();
    };
    try {
      await manual('retryTurn', { progress });
      feedback.message = '本楼路线已补判。';
    } catch (error) {
      feedback.rawReply = error?.rawReply;
      feedback.message = error?.unverified ? error.message : '补判失败：' + (error?.message || String(error));
      feedback.failed = true;
    } finally {
      feedback.pending = false;
      if (retryFeedback === feedback) scheduleChoices();
    }
  }
  async function settleIdleHere(reply, retry, automatic = false) {
    const ctx = context(), chatId = owner(ctx), base = state().revision;
    const key = idleRetryKey(ctx, reply);
    if (ctx.chat.at(-1) !== reply || manualRequest || generating || savingChats.has(chatId) ||
        metadata(reply).ops?.some(op => op.kind === 'coopIdle' && sameSettlementText(op.text, settlementBody(reply))) ||
        (retry && retry !== idleRetry(ctx, reply, base))) return;
    const user = ctx.chat.findLast(m => m.is_user && !m.is_system);
    const identity = { date: reply.send_date, input: user?.mes, userDate: user?.send_date };
    const opening = idleOpening(state());
    const feedback = { idle: true, reply, chatId, base, text: reply.mes, swipe: reply.swipe_id, pending: true };
    resettleFeedback = feedback;
    try {
      render();
      await manual('coopIdle', { automatic });
      idleRetries.delete(key);
      if (resettleFeedback === feedback) resettleFeedback = null;
    } catch (error) {
      if (resettleFeedback !== feedback) return;
      if (error?.unverified) resettleFeedback = null;
      feedback.rawReply = error.rawReply;
      feedback.message = (opening ? '章间羁绊首轮核对失败：' : '章间好感结算失败：') + error.message;
      feedback.failed = true;
      if (error?.unverified) idleRetries.delete(key);
      else {
        const { reply: _, ...row } = feedback;
        // A failed first append can allocate a branch even after the op rolls back.
        // Stamp a model failure too, so later profile edits and swipe splices keep its identity.
        if (Number.isInteger(reply.swipe_id) && !metadata(reply).branchId) writeMetadata(reply, {});
        idleRetries.set(idleRetryKey(ctx, reply), { ...row, ...identity, display: reply.mes, branch: metadata(reply).branchId, pending: false });
        if (idleRetries.size > 64) idleRetries.delete(idleRetries.keys().next().value);
      }
      report(error);
    } finally {
      feedback.pending = false;
      if (owner(context()) === chatId) render();
    }
  }
  async function resettleHere(reply, targetIndex) {
    const current = context(), { chat } = current, chatId = owner(current);
    const snap = state();
    const candidate = settlementCandidate(chat, snap, current.chatMetadata);
    const idx = candidate === 'pendingEnding' && Number.isInteger(targetIndex) ? targetIndex : chat.length - 1;
    if (!candidate || chat[idx] !== reply || resettleFeedback?.pending || engine.settlingReply(reply) ||
        generating || savingChats.has(chatId)) return;
    const missing = candidate !== 'stale';
    const feedback = { chatId, reply, swipe: reply.swipe_id, text: reply.mes, pending: true, missing };
    resettleFeedback = feedback;
    const progress = () => {
      if (resettleFeedback === feedback) render();
    };
    try {
      await manual('resettle', { progress, ...(candidate === 'pendingEnding' && { targetIndex: idx }) });
    } catch (error) {
      if (resettleFeedback === feedback) {
        if (error?.unverified) report(error);
        feedback.rawReply = error?.rawReply;
        feedback.message = (missing ? '补结算失败：' : '重新结算失败：') + (error?.message || String(error));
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
  function scheduleChoices(snapshot = state()) {
    // Preserve focus and uncommitted edits in the settings tab.
    const current = context(), { chat } = current, chatId = owner(current),
      idx = chat.findLastIndex((m) => !m.is_user && !m.is_system);
    const { board, revision, completedAt, staleSettlement } = snapshot;
    const recovery = settlementStatus(snapshot);
    const completedReply = Number.isInteger(completedAt) && chat[completedAt];
    const targetIdx = recovery ? (recovery.targetIndex ?? chat.length - 1) : board?.status === 'completed'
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
        playOpening: () => playOpening(board.id, chatId),
        choose: (edge, mode) => {
          if (owner(context()) !== chatId) return notice('聊天已切换，请重新选择路线');
          choose(edge, mode);
        },
        chooseSpecial: (special, mode) => {
          if (owner(context()) !== chatId) return notice('聊天已切换，请重新选择行动');
          chooseSpecial(special, mode);
        },
        shouldAnimateEnding: b => {
          if (!settings().achievementEndingAnim || !b?.outcome?.score || b.outcome.score.pending || b.endedEarly) return false;
          const key = chatId + ':' + b.id + ':' + b.currentNodeId;
          const now = Date.now();
          const until = animatedEndings.get(key);
          if (until !== undefined) return now < until;
          animatedEndings.set(key, now + 1500);
          return true;
        },
        markEndingAnimated: b => {
          if (b) animatedEndings.set(chatId + ':' + b.id + ':' + b.currentNodeId, 0);
        },
        coop: action => owner(context()) === chatId ? coopAction(action) : Promise.reject(new Error('聊天已切换，请重新打开面板')),
        openCoopEvent: () => map.open('coop', 'event'),
        actionMode: settings().actionMode,
        refresh: () => manual('refresh', undefined, undefined, askSkipped).catch(report),
        retryTurn: board?.status === 'active' && turn?.op === null && turn.base === revision && idx === chat.length - 1 &&
          (() => retryHere(reply)),
        retryFeedback: currentFeedback,
        settlementStatus: recovery,
        start: map.start,
        selection: engine.selectedEdge(board, revision),
        achievementSelection: engine.selectedAchievementMeta(board, revision),
        settling: engine.settling && targetIdx === idx,
        clearSelection: () => {
          engine.clearSelection();
          scheduleChoices();
        },
      },
    );
    renderFloorBadges(chat, settings().enabled && !staleSettlement ? board : null, settings());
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
    const startChatId = owner(context());
    try {
      if (!dryRun && type !== 'quiet' && type !== 'dryRun') {
        cancelSkipped?.();
        generating = true;
        recommendRequest?.abort();
        const id = ++generationId;
        const current = context(), { chat } = current, chatId = owner(current);
        const writing = savingChats.get(chatId);
        if (writing) {
          const tail = chat.at(-1), swipe = tail?.swipe_id, text = tail?.mes;
          waitingInput = { id, chatId, tail, swipe, text };
          await writing;
          if (waitingInput?.id === id) waitingInput = null;
          const now = context();
          if (generationId !== id || !generating || owner(now) !== chatId || now.chat.at(-1) !== tail ||
              tail?.swipe_id !== swipe || !(tail?.is_user ? samePlayerAction(text, tail.mes) : sameSettlementText(text, tail?.mes))) return;
        }
      }
      const outcome = await engine.intercept(type, dryRun);
      if (outcome?.interrupted) {
        _abort?.(true);
        return;
      }
      if (outcome?.cancelled) {
        _abort?.(true);
        generating = false;
        inject('');
        engine.clearSelection();
        const now = context();
        if (owner(now) !== startChatId) return;
        const box = document.querySelector('#send_textarea');
        const cleanInput = playerAction(outcome.input);
        const currentDraft = box?.value?.trim() ?? '';
        const hasOtherDraft = Boolean(currentDraft && currentDraft !== cleanInput.trim());
        const restoreDraft = () => {
          if (box && !box.value?.trim()) {
            box.value = cleanInput;
            box.dispatchEvent(new Event('input', { bubbles: true }));
            box.focus?.();
          }
        };
        const canRollback = !hasOtherDraft && now.chat.at(-1) === outcome.user && !metadata(outcome.user).receipt &&
          recentSent?.chatId === startChatId && recentSent.message === outcome.user &&
          typeof now.deleteLastMessage === 'function';
        if (canRollback) {
          recentSent = null;
          // Restore the player's draft before deleting or saving so a save failure cannot lose it.
          restoreDraft();
          let rollbackFailed = false;
          try {
            await now.deleteLastMessage();
            const saved = await save();
            if (saved === false) rollbackFailed = true;
          } catch {
            rollbackFailed = true;
          }
          restoreDraft();
          notice(rollbackFailed
            ? '已取消发送并恢复原输入，但删除聊天消息保存失败，请检查聊天记录后再发送。'
            : outcome.missing ? '已保留原输入，请先补结算上一楼。' : '已取消改变走向，原输入已放回输入框供改写。');
        } else if (hasOtherDraft && now.chat.at(-1) === outcome.user && !metadata(outcome.user).receipt) {
          notice('已取消发送。检测到输入框已有新草稿，已保留新草稿与上一条消息，你可以直接编辑或调整后再发送。');
        } else if (now.chat.at(-1) === outcome.user && !metadata(outcome.user).receipt) {
          notice(outcome.missing ? '已取消发送，请撤回刚发出的消息后补结算上一楼。' : '已取消改变走向，请直接编辑上一条消息后重新发送。');
        } else {
          restoreDraft();
          notice(outcome.missing ? '已保留原输入，请先补结算上一楼。' : '已取消改变走向，原输入已放回输入框供改写。');
        }
        scheduleChoices();
      }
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
  listen('MESSAGE_SENT', index => {
    const c = context(), msg = c.chat[Number(index)];
    if (msg?.is_user) recentSent = { chatId: owner(c), message: msg };
  });
  listen('MESSAGE_RECEIVED', async (i, type) => {
    recentSent = null;
    if (type !== 'quiet' && type !== 'dryRun') {
      generating = false;
      recommendRevision++;
    }
    try {
      const observed = context(), reply = observed.chat[Number(i)], chatId = owner(observed);
      if (!['quiet', 'dryRun', 'impersonate'].includes(type) && usableReply(reply)) {
        if (!hasCompletedReply(observed, reply, Number(i))) rememberStop(observed, Number(i));
        else if (observed.streamingProcessor?.messageId !== Number(i) && isPartial(observed, Number(i), reply)) {
          // A late delivery may arrive after the stopped stream was already disposed.
          engine.reset();
          schedule();
          return;
        } else stopped.delete(branchKey(observed, Number(i), reply));
      }
      await engine.received(Number(i), type);
      const c = context();
      if (owner(c) !== chatId || c.chat[Number(i)] !== reply) return;
      if (settings().enabled && director.settleIdle &&
          !['quiet','dryRun','impersonate'].includes(type) && c.chat.length === Number(i) + 1 &&
          !metadata(reply).turn &&
          (metadata(reply).ops ?? []).every(op => idleMaintenance(op) || op.kind === 'coopIdle') &&
          !manualRequest && !savingChats.has(owner(c)) && hasCompletedReply(c, reply, Number(i))) {
        const snapshot = state();
        if (snapshot.board?.status !== 'active' && !snapshot.staleSettlement &&
            (!snapshot.idleStale || canRepairIdle(c.chat, snapshot)) &&
            wantsIdle(snapshot) && Object.keys(snapshot.coop.characters).length) await settleIdleHere(reply, null, true);
      }
    } catch (e) {
      report(e);
    }
    schedule();
  });
  // The host can save the text before the player finishes editing or rechecking it.
  async function saveBodySelection(reply, chatId) {
    await savingChats.get(chatId);
    const ctx = context();
    if (owner(ctx) === chatId && ctx.chat.includes(reply) && await save() === false)
      throw Error('正文版本保存失败');
  }
  const edits = watchReplyEdits(context, owner, (reply, original) => {
    resetHost(false);
    if (selectReplyBody(reply, original)) saveBodySelection(reply, owner(context())).catch(report);
    schedule();
  });
  function resetHost(clearEdit = true) {
    if (clearEdit) edits.clear();
    notifier.clear();
    waitingInput = null;
    cancelSkipped?.();
    retryFeedback = null;
    resettleFeedback = null;
    automaticSettlementFailure = null;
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
  for (const name of ['CHAT_CHANGED', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED'])
    listen(name, index => {
      if (name === 'CHAT_CHANGED') {
        stats.clear();
        recentSent = null;
        notifier.clear();
        const c = context(), key = owner(c);
        if (pendingChecks.get(key)?.some(row => row.confirmedMissing))
          reconcileMissing(key, [{ chat_metadata: c.chatMetadata ?? {} }, ...c.chat], true);
        syncNotifiedBaseline(key);
      } else if (name === 'MESSAGE_DELETED' || name === 'MESSAGE_SWIPED' || name === 'MESSAGE_SWIPE_DELETED') {
        if (name === 'MESSAGE_DELETED') recentSent = null;
        syncNotifiedBaseline();
      }
      if (name === 'MESSAGE_EDITED' || name === 'MESSAGE_SWIPE_DELETED') recommendRevision++;
      if (name === 'MESSAGE_EDITED') {
        if (edits.finish(index, true)) return;
        const edit = settlingEdit, message = context().chat[index];
        if (message && edit?.anchor === message && manualRequest === edit.controller &&
            !sameSettlementText(edit.replyText, message.mes) && !savingChats.has(owner(context()))) {
          map.cancelBeats();
          if (manualRequest === edit.controller) edit.abort();
          schedule();
          return;
        }
        if (waitingInput && waitingInput.chatId === owner(context()) && message?.is_user &&
            waitingInput.tail === message && waitingInput.swipe === message.swipe_id &&
            samePlayerAction(waitingInput.text, message.mes)) return;
        if (engine.retainsEdit(index) || (edit && manualRequest === edit.controller && message &&
            message === edit.user && samePlayerAction(message.mes, edit.userText))) {
          schedule();
          return;
        }
      }
      resetHost(name !== 'MESSAGE_EDITED');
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
  listen('MESSAGE_UPDATED', index => {
    if (!edits.finish(index)) schedule();
  });
  for (const name of ['CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MORE_MESSAGES_LOADED'])
    listen(name, schedule);
  listen('GENERATION_STOPPED', () => {
    const c = context();
    if (c.streamingProcessor?.messageId === c.chat.length - 1) rememberStop(c, c.chat.length - 1);
    resetHost();
    schedule();
  });
  listen('GENERATION_ENDED', () => {
    generating = false;
    const c = context(), index = c.chat.length - 1;
    if (c.streamingProcessor?.messageId === index && !hasCompletedReply(c, c.chat[index], index))
      rememberStop(c, index);
    engine.generationEnded();
    schedule();
  });
  listen('APP_READY', () => {
    entry();
    schedule();
  });
  void syncPromptWorldbook(ctx).catch(report);
  syncNotifiedBaseline(owner(ctx));
  entry();
  schedule();
  return { map, engine, render, manual, choose, chooseSpecial, useExperience };
}
if (globalThis.SillyTavern?.getContext)
  mount({ context: () => globalThis.SillyTavern.getContext() });
