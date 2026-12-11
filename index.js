import { DEFAULTS, GENRES, check, normalizeLayers } from './src/types.js';
import { createDirector } from './src/director.js';
import { createEngine, hasCompletedReply } from './src/interceptor.js';
import { append, cacheSettlement, metadata, operationId, replay, resettlementReply, rollbackOperation, sameSettlementText, writeMetadata } from './src/state.js';
import { settleText, settlementKey, withPlayerResponse } from './src/settlement.js';
import { buildPrompt } from './src/prompt.js';
import { settleBoard, transition } from './src/transitions.js';
import { routes } from './src/board.js';
import { applyAffinity, applyCoopAction, exportCoop, importCoop } from './src/coop-model.js';
import { getPromptWorldbookStatus, syncPromptWorldbook } from './src/prompt-worldbook.js';
import { applyCoopControl } from './src/transitions.js';
import { createMap } from './src/ui-map.js';
import { renderChoices, fillRoute } from './src/ui-choices.js';
import { renderSettings } from './src/ui-settings.js';
import { resolveHostModule } from './src/main-request.js';
import { endpoint, testConnection, listModels, withDeadline } from './src/llm.js';
import { chatPresetList } from './src/presets.js';
import { el, notice, judgeError } from './src/dom.js';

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
async function verifySaved(ctx, { group, target, index, swipe, id, rosterLocation, branchId }) {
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
  if (rosterLocation) {
    const savedRoster = rosterLocation === 'header' ? first?.chat_metadata : file[hasHeader ? 1 : 0];
    check(savedRoster?.storyGridCoopOps?.some(op => op.id === id), '存档未写入本次角色维护操作');
    return;
  }
  const message = file[index + (hasHeader ? 1 : 0)];
  const branch = branchId && message?.swipe_info?.find(row => row?.extra?.storyGridMap?.branchId === branchId);
  const record = branch?.extra.storyGridMap ?? metadata({ ...message, swipe_id: swipe });
  check((!branchId || record.branchId === branchId) && record.ops?.some(op => op.id === id), '存档未写入本次棋盘操作');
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
  const state = () => {
    const { chat, chatMetadata } = context();
    return replay(chat, undefined, chatMetadata);
  };
  const save = () => context().saveChat();
  const inject = (text) =>
    context().setExtensionPrompt('story_grid_director', text, 1, 0, false, 0);
  const director = substitute ?? createDirector(context, settings);
  // Save verification can outlive navigation. Only a new turn in the same
  // chat needs to wait for this write to commit or roll back.
  const savingChats = new Map();
  // SillyTavern can reuse the same array for different chats. Diagnostics
  // belong to the original owner captured before saving, not the live array.
  const saveDiagnostics = new Map();
  const pendingChecks = new Map();
  async function recheckSave() {
    const ctx = context(), key = owner(ctx), pending = pendingChecks.get(key);
    check(!savingChats.has(key), '请先等待保存完成');
    check(pending && ctx.getRequestHeaders, '当前没有可重新核对的写入');
    // Read the exact original target only. Do not reapply an operation or
    // save the current in-memory chat over a newer server copy.
    let missing;
    try {
      await verifySaved(ctx, pending);
    } catch (error) {
      if (error?.unverified) throw error;
      missing = error;
    }
    check(key === owner(context()) && pendingChecks.get(key) === pending && !savingChats.has(key),
      '聊天或保存状态已改变，请重新核对');
    pendingChecks.delete(key);
    if (missing) {
      const previous = saveDiagnostics.get(key);
      saveDiagnostics.set(key, { ...previous, confirmedMissing: true, message: missing.message });
    } else saveDiagnostics.delete(key);
    render();
    return !missing;
  }
  let map,
    manualRequest = null,
    capsuleController = null,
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
    onPersistenceError: report,
    onSettlementError: (error) => notice('本楼结算未写入：' + error.message),
    changed(route) {
      render();
      map.signal(route);
    },
  });
  async function persistRecord(ctx, anchor, index, op, user, turn, settlement, verify = true) {
    const last = settlement ?? op;
    const chatId = owner(ctx), swipe = anchor.swipe_id, previous = metadata(anchor);
    check(!savingChats.has(chatId), '请等待本轮保存完成');
    // Mirror independent roster edits outside swipe-bound message metadata.
    const rosterStore = Number.isInteger(op.rosterAt) ? (ctx.chatMetadata ?? ctx.chat[0]) : null;
    const hadRoster = rosterStore && Object.hasOwn(rosterStore, 'storyGridCoopOps');
    const rosterLocation = rosterStore && (ctx.chatMetadata ? 'header' : 'firstMessage');
    let release, undoCache, branchId, readback, unverified = false;
    savingChats.set(chatId, new Promise(resolve => { release = resolve; }));
    try {
      if (rosterStore) rosterStore.storyGridCoopOps = [...(rosterStore.storyGridCoopOps ?? []), op];
      append(anchor, op);
      branchId = metadata(anchor).branchId;
      if (turn) writeMetadata(anchor, { turn });
      if (settlement) append(anchor, settlement);
      if (user && last.kind === 'settle') undoCache = cacheSettlement(user, last);
      if (verify) readback = saveTarget(ctx, index, swipe, last.id, rosterLocation, branchId);
      check(await ctx.saveChat() !== false, '棋盘保存失败');
      if (readback) await verifySaved(ctx, readback);
      // An unverified write remains visible until a verified save succeeds.
      if (readback || saveDiagnostics.get(chatId)?.rolledBack) {
        pendingChecks.delete(chatId);
        saveDiagnostics.delete(chatId);
      }
    } catch (error) {
      unverified = Boolean(error?.unverified);
      if (unverified && readback) pendingChecks.set(chatId, readback);
      else pendingChecks.delete(chatId);
      saveDiagnostics.set(chatId, {
        floor: index + 1, operation: last.kind, rolledBack: !unverified, message: error.message,
      });
      if (!unverified) {
        if (rosterStore?.storyGridCoopOps?.some(row => row.id === op.id)) {
          rosterStore.storyGridCoopOps = rosterStore.storyGridCoopOps.filter(row => row.id !== op.id);
          if (!hadRoster && !rosterStore.storyGridCoopOps.length) delete rosterStore.storyGridCoopOps;
        }
        undoCache?.();
        if (settlement) rollbackOperation(anchor, swipe, settlement.id, undefined, branchId);
        if (!previous.ops?.some(row => row.id === op.id))
          rollbackOperation(anchor, swipe, op.id, previous.turn, branchId);
      }
      throw error;
    } finally {
      savingChats.delete(chatId);
      release(!unverified);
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
    return manual('coop', action);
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
  function choose(edge, mode = 'default') {
    try {
      check(!manualRequest && !savingChats.has(owner(context())) && !generating && settings().enabled, '请等待当前操作完成');
      const { board, staleSettlement } = state();
      check(!staleSettlement, '结算等待更新，请恢复原文或手动开启新副本');
      const currentEdge = board && routes(board).find(e => e.id === edge.id);
      check(currentEdge && currentEdge.to === edge.to && currentEdge.actionPrompt === edge.actionPrompt,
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
  function recommendKey() {
    const current = context(), { chat } = current, chatId = owner(current);
    const s = settings();
    let customUrl;
    if (s.mode === 'custom' && s.url?.trim()) {
      try { customUrl = endpoint(s.url.trim()); } catch { /* Invalid settings cannot generate recommendations. */ }
    }
    return JSON.stringify([
      chatId, chat.length, chat.at(-1)?.swipe_id ?? 0, state().revision, recommendRevision,
      s.mode, customUrl, s.profile, s.model, s.chatPreset, s.character, s.lore, s.nativeLoreScan, s.recent, s.chars,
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
  function canRepairIdle(chat, snapshot) {
    const reply = chat.at(-1), stale = snapshot.idleStale;
    if (!stale || stale.index !== chat.length - 1 || stale.base !== snapshot.revision ||
        reply.is_user || reply.is_system || !reply.mes?.trim() || ['...', '…'].includes(reply.mes.trim())) return false;
    const ops = metadata(reply).ops ?? [];
    const index = ops.findIndex(op => op.kind === 'coopIdle' && op.base === stale.base);
    return index >= 0 && ops.slice(index).every(op =>
      (op.kind === 'coopIdle' && op.base === stale.base) || op.kind === 'coopCache' ||
      (op.kind === 'coop' && !op.control));
  }
  function canResettle(chat, snapshot) {
    return typeof director.settleReply === 'function' && resettlementReply(chat, snapshot);
  }
  function settlementStatus(snapshot) {
    if (!settings().enabled) return null;
    const current = context(), { chat } = current, chatId = owner(current);
    const reply = chat.at(-1);
    const feedback = resettleFeedback?.chatId === chatId && resettleFeedback?.reply === reply &&
      resettleFeedback?.swipe === reply?.swipe_id && resettleFeedback?.text === reply?.mes
      ? resettleFeedback : null;
    if (canRepairIdle(chat, snapshot)) {
      return { pending: !!manualRequest, action: () => manual('coopIdle').catch(report) };
    }
    if (!feedback?.pending && !canResettle(chat, snapshot)) return null;
    return {
      action: () => resettleHere(reply),
      pending: !!feedback?.pending || engine.settlingReply(reply),
      feedback,
    };
  }
  async function manual(kind, options, signal) {
    signal?.throwIfAborted();
    check(!manualRequest && !savingChats.has(owner(context())) && !generating, '请等待本轮操作结束');
    check(settings().enabled, '请先在设置中启用剧情棋盘');
    const initial = context(),
      chatId = owner(initial),
      anchor = initial.chat.at(-1),
      snapshot = state(),
      { board, revision, canUndo, staleSettlement } = snapshot;
    const resettle = kind === 'resettle';
    check(anchor && initial.chatId, '请先打开含有消息的角色聊天');
    check(resettle ? canResettle(initial.chat, snapshot) : kind === 'start' || !staleSettlement ||
      (kind === 'coopIdle' && canRepairIdle(initial.chat,snapshot)),
      '结算等待更新，请恢复原文或手动开启新副本');
    if (resettle || kind === 'coop') check(!engine.settlingReply(anchor), '请等待本轮结算结束');
    const retry = kind === 'retryTurn';
    const archive = kind === 'coop' && options.type === 'archive';
    const event = board?.nodes[board.currentNodeId]?.coop;
    const archiveConfirmed = archive && event?.turnsPlayed >= event?.totalTurns;
    const repairCoop = archive && revision &&
      metadata(anchor).turn?.op?.id === revision;
    const usesInput = resettle || retry || archive || kind === 'coopIdle';
    const user = usesInput && initial.chat.slice(0, -1).findLast(m => m.is_user && !m.is_system);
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
      if (kind === 'start') {
        const ids = options?.coopIds ?? [];
        check(Array.isArray(ids) && new Set(ids).size === ids.length &&
          ids.every(id => snapshot.coop.pendingQueue.includes(id)), '所选角色已不在待编入队列');
        const coopSlots = [];
        for (const [index, id] of ids.entries()) {
          const character = snapshot.coop.characters[id], targetRank = character.pendingTargetRank;
          let capsule = state().coop.capsules[id];
          if (!capsule || capsule.targetRank !== targetRank || capsule.stale === true) {
            options.progress?.('正在准备' + character.name + '的羁绊事件（' + (index + 1) + '/' + ids.length + '）…');
            capsuleController = controller;
            render();
            const result = await director.prepareCoopCapsule(character, {
              turns: settings().coopTurns, previous: coopSlots.map(s => ({form:s.capsule.form,coreIssue:s.capsule.coreIssue})),
            }, controller.signal);
            const now = confirmCurrent();
            capsule = { ...result, id: operationId(), characterId: id, targetRank };
            const action = { type: 'cache', id, capsule };
            applyCoopAction(state().coop, action);
            saving = true;
            try {
              await persistRecord(now, anchor, now.chat.length - 1, {kind:'coopCache',id:operationId(),base:revision,action});
            } finally {
              saving = false;
            }
            confirmCurrent();
          }
          coopSlots.push({characterId:id,characterName:character.name,targetRank,capsuleId:capsule.id,
            totalTurns:capsule.beatPlan.length,capsule: {
              title:capsule.title, form:capsule.form, coreIssue:capsule.coreIssue, growthGoal:capsule.growthGoal,
              promptDirection:capsule.promptDirection, requiresRelationship:capsule.requiresRelationship,
              boonIdea:capsule.boonIdea, beatPlan:capsule.beatPlan,
            }});
        }
        if (capsuleController === controller) { capsuleController = null; render(); }
        options?.progress?.('正在生成本章棋盘…');
        op.board = await director.start(coopSlots.length ? {...options,coopSlots} : options, controller.signal);
      }
      if (kind === 'coopIdle') {
        check(board?.status !== 'active' && !anchor.is_user && !anchor.is_system &&
          typeof replyText === 'string' && !['', '...', '…'].includes(replyText.trim()) &&
          Object.keys(snapshot.coop.characters).length, '没有可结算的章间正文');
        op.text = replyText;
        const result = await director.settleIdle(snapshot.coop, replyText, controller.signal, { playerInput: userText ?? '' });
        op.affinity = result.coopAffinity;
        check(Array.isArray(op.affinity), '缺少好感结算');
        applyAffinity(snapshot.coop, op.affinity, initial.chat.length);
      }
      if (repairCoop) {
        const node = board?.nodes[board.currentNodeId];
        check(node?.coop?.status === 'active' && node.coop.characterId === options.id &&
          hasCompletedReply(initial, anchor, initial.chat.length - 1) && user?.mes === turn.input,
          '需要当前演出的完整玩家输入及正文');
        const resolved = await settleText({ chat: initial.chat, chatMetadata: initial.chatMetadata,
          archiveConfirmed, index: initial.chat.length - 1,
          user, board, base: revision, text: replyText, director, signal: controller.signal, current: confirmCurrent });
        Object.assign(op, { kind: 'settle', text: replyText, ...resolved });
      } else if (kind === 'coop') {
        const action = { ...options };
        if (['confirm','reconsider','fail','regenerate','archive'].includes(action.type)) {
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
              turns:event.totalTurns, previous:[], extra: action.extra ?? '', currentCapsule:event.capsule,
              played:event.turnsPlayed,
            }, controller.signal);
            control.beatPlan = revised.beatPlan;
          }
          if (action.type === 'archive') {
            check(!anchor.is_user && !anchor.is_system && replyText?.trim(), '需要当前楼完整正文');
            check(turn?.input === undefined || turn.input === userText, '本轮玩家输入已改变，请恢复原输入后重试');
            const result = await director.settleReply(board, replyText, controller.signal, snapshot.coop, {
              archiveConfirmed, playerInput: userText ?? '',
            });
            check(result.coopEvent?.completed, '当前正文尚未满足升阶条件');
            control.event = result.coopEvent;
          }
          applyCoopControl(board, control);
          op.control = control;
          op.text = replyText;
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
            now.chat.at(-1) === anchor &&
            latest.revision === revision &&
            (resettle ? canResettle(now.chat, latest) : kind === 'start' || !latest.staleSettlement ||
              (kind === 'coopIdle' && canRepairIdle(now.chat,latest))) &&
            anchor.swipe_id === swipe &&
            (!(kind === 'coop' || kind === 'coopIdle') || anchor.mes === replyText) &&
            (!usesInput || (anchor.mes === replyText && user?.mes === userText &&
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
        if ((settings().postTurn || next.nodes[next.currentNodeId]?.coop?.status === 'active') && director.settleReply) {
          options?.progress?.('正在按本楼正文结算与更新路线…');
          const raw = await director.settleReply(next, replyText, controller.signal, snapshot.coop, { playerInput: userText });
          const result = withPlayerResponse(raw, next, user, op);
          applyAffinity(snapshot.coop, result.coopAffinity, initial.chat.length);
          settleBoard(next, result);
          settlement = { kind: 'settle', id: operationId(), base: op.id, text: replyText, result, settlementKey: settlementKey(snapshot, next) };
        } else op.reviewText = replyText;
      }
      if (resettle) {
        options?.progress?.('正在按当前正文重新结算…');
        const resolved = await settleText({
          chat: initial.chat, chatMetadata: initial.chatMetadata, index: initial.chat.length - 1, user, board, base: revision, text: replyText,
          director, signal: controller.signal, current: confirmCurrent, recheck: true,
        });
        applyAffinity(snapshot.coop, resolved.result.coopAffinity, initial.chat.length);
        Object.assign(op, { kind: 'settle', text: replyText, ...resolved });
      }
      const now = confirmCurrent();
      if (retry) options?.progress?.('正在保存补判结果…');
      saving = true;
      const cacheUser = user && turn?.input === userText && (retry || turn.op?.id === revision) ? user : null;
      try {
        await persistRecord(now, anchor, now.chat.length - 1, op, cacheUser,
          retry ? { ...skipped, op, prompt, promptFieldsClean: true } : null, settlement);
      } catch (error) {
        if (owner(context()) === chatId) render();
        throw error;
      }
      if (manualRequest === controller && owner(context()) === chatId) {
        if (!generating) engine.reset();
        render();
        if (archive) {
          const current = state().board;
          return { archived: current?.nodes[current.currentNodeId]?.coop?.status === 'completed' };
        }
      }
    } finally {
      signal?.removeEventListener('abort', abort);
      if (manualRequest === controller) manualRequest = null;
      if (capsuleController === controller) { capsuleController = null; render(); }
    }
  }
  map = createMap({
    state,
    settings,
    settlementStatus,
    actions: {
      choose,
      coop: coopAction,
      coopBusy: () => !!capsuleController,
      coopSaving: () => savingChats.has(owner(context())),
      lastSaveError: () => saveDiagnostics.get(owner(context())),
      recheckSave,
      chatKey: () => owner(context()),
      previewCoopImport: text => importCoop(text, owner(context())),
      bookStatus: getPromptWorldbookStatus,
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
          const { board } = state();
          if (!settings().postTurn && board?.nodes[board.currentNodeId]?.coop?.status !== 'active') engine.cancelSettlement();
          render();
        },
        bookStatus: getPromptWorldbookStatus,
        refreshBook: () => coopAction({type:'refreshBook'}),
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
    const current = context(), { chat } = current, chatId = owner(current);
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
    const current = context(), { chat } = current, chatId = owner(current);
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
  function scheduleChoices(snapshot = state()) {
    // Preserve focus and uncommitted edits in the settings tab.
    const current = context(), { chat } = current, chatId = owner(current),
      idx = chat.findLastIndex((m) => !m.is_user && !m.is_system);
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
        choose: (edge, mode) => {
          if (owner(context()) !== chatId) return notice('聊天已切换，请重新选择路线');
          choose(edge, mode);
        },
        coop: action => owner(context()) === chatId ? coopAction(action) : Promise.reject(new Error('聊天已切换，请重新打开面板')),
        openCoopEvent: () => map.open('coop', 'event'),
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
        const current = context(), { chat } = current, chatId = owner(current);
        const writing = savingChats.get(chatId);
        if (writing) {
          const tail = chat.at(-1), swipe = tail?.swipe_id, text = tail?.mes;
          const ready = await writing;
          const now = context();
          if (generationId !== id || !generating || owner(now) !== chatId || now.chat.at(-1) !== tail ||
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
      const observed = context(), reply = observed.chat[Number(i)], chatId = owner(observed);
      await engine.received(Number(i), type);
      const c = context();
      if (owner(c) !== chatId || c.chat[Number(i)] !== reply) return;
      if (settings().enabled && settings().coopIdleSettlement && director.settleIdle &&
          !['quiet','dryRun','impersonate'].includes(type) && c.chat.length === Number(i) + 1 &&
          reply && !reply.is_user && !reply.is_system && typeof reply.mes === 'string' &&
          !['', '...', '…'].includes(reply.mes.trim()) && !metadata(reply).turn &&
          !(metadata(reply).ops ?? []).some(o => o.kind !== 'coopIdle' || sameSettlementText(o.text, reply.mes)) &&
          !manualRequest && !savingChats.has(owner(c)) && hasCompletedReply(c, reply, Number(i))) {
        const snapshot = state();
        if (snapshot.board?.status !== 'active' && (!snapshot.staleSettlement || canRepairIdle(c.chat,snapshot)) &&
            Object.keys(snapshot.coop.characters).length) await manual('coopIdle');
      }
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
  for (const name of ['CHAT_CHANGED', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED'])
    listen(name, () => {
      if (name === 'MESSAGE_EDITED' || name === 'MESSAGE_SWIPE_DELETED') recommendRevision++;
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
  void syncPromptWorldbook(ctx).catch(report);
  entry();
  schedule();
  return { map, engine, render, manual, choose };
}
if (globalThis.SillyTavern?.getContext)
  mount({ context: () => globalThis.SillyTavern.getContext() });
