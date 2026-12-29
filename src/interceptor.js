import { append, beforeTurn, cacheSettlement, metadata, operationId, replay, rollbackOperation, sameSettlementText, selectReplyBody, usableReply, settlementBase, tailAllowsSettlement, writeMetadata } from './state.js';
import { findEarned, hasAchievementPayload } from './achievements.js';
import { playerAction, samePlayerAction } from './director.js';
import { readProsePreferences } from './prompt-worldbook.js';
import { buildPrompt, readPromptSnapshot } from './prompt.js';
import { coopInProgress, routes } from './board.js';
import { transition } from './transitions.js';
import { settleText } from './settlement.js';
import { autoInChapter, hasReadyCandidate, reachesCoopThreshold } from './coop-model.js';
import { judgeMode, shouldVerifySave } from './types.js';

const ignored = new Set(['quiet', 'impersonate', 'dryRun']);
export function hasCompletedReply(ctx, reply, index) {
  if (!usableReply(reply)) return false;
  // SillyTavern also emits MESSAGE_RECEIVED from its streaming error handler.
  const stream = ctx.streamingProcessor;
  return stream?.messageId !== index || !(stream.isStopped || stream.isFinished === false || stream.abortController?.signal?.aborted);
}
const operationIds = (reply) => (metadata(reply).ops ?? []).map(op => op.id).join('\n');
const replayContext = (ctx, until) => replay(ctx.chat, until, ctx.chatMetadata);
const activeEvent = board => coopInProgress(board?.nodes[board.currentNodeId]);

const actionWords = (text) => (text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const movement = /改走|改去|改往|改道|改从|另走|前往|赶往|奔向|走向|返回|撤往/u;
const quotes = /“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"[^"]*(?:"|$)/gu;

function actionClauses(text) {
  // Ignore dialogue even before its closing quote is typed. A quoted name
  // directly following a movement verb is part of the destination.
  return text.replace(quotes, (span, offset) =>
    movement.test(text.slice(0, offset).trimEnd().slice(-2)) ? actionWords(span) : ''
  ).split(/[，。！？；、,.!?;：:\n]+/u);
}

function travelGoal(clause) {
  // In “改从侧门前往海灯”, the last movement gives the destination.
  const parts = clause.split(movement);
  return parts.length > 1 ? parts.at(-1) : '';
}

function changesRoute(original, draft, destination) {
  // Only inspect new action clauses. An unchanged route can itself contain a
  // detour or a negative instruction, and appended dialogue may mention them.
  const clauses = actionClauses(original).map(actionWords);
  const existing = clauses.join('');
  const target = actionWords(destination);
  const goals = clauses.map(travelGoal).filter(Boolean);
  for (const clause of actionClauses(draft)) {
    const text = clause.trim();
    const normalized = actionWords(text);
    if (!normalized || existing.includes(normalized)) continue;
    const intent = normalized.replace(/^(?:(?:我(?:们)?|然后|接着|后来|于是|再|先|现在|决定|打算|还是|也|暂时))+/u, '');
    const refused = /^(?:不要|不再|不想|不打算|不会|并不|暂不|别|不|放弃|拒绝)(.+)$/u.exec(intent)?.[1]
      ?? /^(?:(?:i|we)\s+)?(?:(?:will|do)\s+)?(?:not|don['’]t|won['’]t)\s+(.+)$/iu.exec(text)?.[1];
    if (refused) {
      const named = actionWords(refused).replace(/^(?:走|去|前往|沿着|进入|回到)/u, '');
      if (/^(?:原(?:路|计划|行动)|这(?:条路|个选项))/u.test(named)) return true;
      // Match the start of what was refused, rather than a later incidental
      // reference to a place or person in the same clause.
      if ([actionWords(refused), named].some(part => {
        const head = part.length < 4 ? part.replace(/了$/u, '') : part.slice(0, 4);
        return head.length >= 2 && (existing.includes(head) || target.includes(head));
      })) return true;
    }
    const next = travelGoal(intent);
    if (next) {
      const goal = Array.from(next).slice(0, 4).join('');
      const sameDestination = [target, ...goals].some(place =>
        place.length >= 2 && next.length >= 2 && (next.startsWith(place) || place.startsWith(goal)));
      // A shared action later in the sentence doesn't cancel a change of destination.
      if (!sameDestination && (goals.length || goal.length < 4 || !existing.includes(goal))) return true;
      continue;
    }
    const replacement = /^(?:改(?:为|做|成|用)|转而|转身(?=去|离开|前往)|而是|换(?:一)?条路)(.*)$/u.exec(intent)?.[1]
      ?? /^instead\b\s*(.*)$/iu.exec(text)?.[1];
    if (replacement === undefined) continue;
    const phrases = Array.from(replacement);
    const retainsAction = phrases.some((_, i) =>
      i + 4 <= phrases.length && existing.includes(phrases.slice(i, i + 4).join('')));
    if (!retainsAction) return true;
  }
  return false;
}

function relatedDraft(original, draft, destination) {
  if (original === draft) return true;
  const comparable = text => actionWords(text).replace(/赶往|奔向|走向/gu, '前往');
  const source = Array.from(comparable(original));
  const edited = comparable(draft);
  if (!source.length || !edited || changesRoute(original, draft, destination)) return false;
  if (source.length === 1) return source[0] === edited;

  const pairs = new Map();
  for (let i = 0; i + 1 < source.length; i++) {
    if (i + 4 <= source.length && edited.includes(source.slice(i, i + 4).join(''))) return true;
    const pair = source[i] + source[i + 1];
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  const required = source.length < 4 ? 1 : Math.ceil((source.length - 1) * 0.3);
  let previous = '';
  let matches = 0;
  for (const char of edited) {
    const pair = previous + char;
    const remaining = pairs.get(pair);
    if (remaining) {
      pairs.set(pair, remaining - 1);
      if (++matches >= required) return true;
    }
    previous = char;
  }
  return false;
}

export function sameRoute(edge, selected) {
  return !!edge && ['id', 'to', 'actionPrompt', 'opportunityCost', 'flavor']
    .every(key => edge[key] === selected[key]);
}
export function createEngine({
  context,
  chatKey = ctx => ctx.chatId,
  settings,
  director,
  inject,
  save,
  onError,
  changed,
  onPersistenceError = () => {},
  onSettlementError = () => {},
  onTrigger,
  persistSettlement,
  persistOrdinary,
  confirmReplan = () => false,
  onStale = () => {},
  onRouteChanged = () => {},
  uid = operationId,
}) {
  let selection = null,
    pending = null,
    inflight = null,
    settlement = null,
    continuation = null;
  const lastUser = (chat) => chat.findLastIndex((m) => m.is_user && !m.is_system);
  // Host mounts use a per-chat transaction for ordinary writes too. Keep the
  // standalone engine atomic without imposing readback on zero-delta turns.
  async function saveLocal(ctx, reply, _index, op, user, turn) {
    const swipe = reply.swipe_id, previous = metadata(reply);
    if (op) append(reply, op, true);
    if (turn) writeMetadata(reply, { turn });
    const branchId = metadata(reply).branchId;
    const undoCache = user && op?.kind === 'settle' ? cacheSettlement(user, op, ctx.chat) : null;
    try {
      if (await save() === false) throw Error('棋盘保存失败');
    } catch (error) {
      undoCache?.();
      if (op && !previous.ops?.some(row => row.id === op.id))
        rollbackOperation(reply, swipe, op.id, previous.turn, branchId, previous.bodyId);
      throw error;
    }
  }
  function cancelSettlement() {
    settlement?.controller.abort();
    settlement = null;
  }
  function reset() {
    inflight?.controller.abort();
    inflight = null;
    cancelSettlement();
    selection = null;
    pending = null;
    continuation = null;
    inject('');
  }
  function select(edge, edit = false) {
    const ctx = context();
    const { board, revision } = replayContext(ctx);
    selection = {
      chatId: chatKey(ctx),
      base: revision,
      edge: { ...(board?.edges.find(e => e.id === edge.id) ?? edge) },
      actionPrompt: edge.actionPrompt,
      destination: board?.nodes[edge.to]?.title,
      locked: true,
      edit,
    };
  }
  function selectAchievement(id, actionPrompt, meta = {}) {
    const ctx = context(), { revision } = replayContext(ctx);
    selection = { chatId: chatKey(ctx), base: revision, achievementId: id, actionPrompt, edit: true, locked: true, meta };
  }
  function selectedAchievement(board, revision) {
    if (!selection?.achievementId || !selection.locked || selection.base !== revision || selection.chatId !== chatKey(context())) return null;
    return findEarned(board, selection.achievementId);
  }
  function selectedAchievementMeta(board, revision) {
    const item = selectedAchievement(board, revision);
    return item ? { item, ...selection.meta, actionPrompt: selection.actionPrompt } : null;
  }
  function selectedEdge(board, revision) {
    return board && selection?.edge && selection.locked && selection.chatId === chatKey(context()) && selection.base === revision
      ? (routes(board).find(e => sameRoute(e, selection.edge)) ?? null)
      : null;
  }
  function updateDraft(text) {
    if (!selection?.edit) return false;
    const wasLocked = selection.locked;
    if (!text?.trim()) {
      selection = null;
      return wasLocked;
    }
    // A transient edit can be undone. Clearing the field or cancelling the
    // choice discards it altogether, so later free input cannot relock it.
    selection.locked = relatedDraft(selection.actionPrompt, text, selection.destination);
    return selection.locked !== wasLocked;
  }
  function restore(chat, ctx) {
    const i = lastUser(chat),
      user = chat[i],
      tail = chat.at(-1);
    const receipt = metadata(user).receipt;
    const selected = tail && !tail.is_user && metadata(tail).turn;
    const base = replayContext(ctx, i).revision;
    const entry =
      (selected?.base === base && samePlayerAction(selected.input, user?.mes) ? selected : null) ||
      (receipt?.base === base && samePlayerAction(receipt.input, user?.mes) ? receipt : null);
    pending = entry ? { entry, user, chatId: chatKey(ctx) } : null;
    inject(readPromptSnapshot(entry));
  }
  function captureContinuation(ctx) {
    const index = ctx.chat.length - 1, reply = ctx.chat[index];
    if (!reply || reply.is_user || reply.is_system) return null;
    const user = ctx.chat[lastUser(ctx.chat.slice(0, index))], info = metadata(reply);
    const commitTurn = !info.turn && !(info.ops?.length);
    const entry = info.turn ?? (commitTurn ? metadata(user).receipt : null);
    const task = { entry, user, chatId: chatKey(ctx), reply, index, swipe: reply.swipe_id ?? 0,
      branch: info.branchId, operations: operationIds(reply), commitTurn, original: reply.mes };
    if (!info.turn && info.ops?.some(op => op.kind === 'coopIdle')) return { ...task, idle: true };
    if (!entry?.op || !user || !samePlayerAction(entry.input, user.mes)) return null;
    if (!commitTurn && !tailAllowsSettlement(reply, entry.op.id)) return { ...task, blocked: true };
    const state = replayContext(ctx);
    if (state.staleSettlement?.ambiguous) return null;
    const ownsRevision = commitTurn ? state.revision === entry.base && !state.staleSettlement :
      info.ops.slice(info.ops.findIndex(op => op.id === entry.op.id)).some(op => op.id === state.revision);
    if (!ownsRevision || beforeTurn(ctx.chat, index, ctx.chatMetadata, entry.op).revision !== entry.base) return null;
    return task;
  }
  async function intercept(type = 'normal', dryRun = false) {
    if (dryRun || type === 'dryRun') return;
    if (ignored.has(type) || !settings().enabled) {
      inject('');
      return;
    }
    cancelSettlement();
    const ctx = context(),
      chat = ctx.chat;
    continuation = null;
    if (type === 'continue') {
      pending = null;
      continuation = captureContinuation(ctx);
      inject('');
      return;
    }
    const { board, revision, staleSettlement } = replayContext(ctx);
    if (staleSettlement) {
      pending = null;
      selection = null;
      inject('');
      onStale(staleSettlement.ambiguous ? '本楼存在多份匹配结算，请恢复原文及插图位置后继续。' : '第 ' + (staleSettlement.index + 1) + ' 条消息的正文已改写，棋盘结算等待更新。恢复原文可恢复原进度，也可手动开启新副本。');
      return;
    }
    if (type === 'regenerate' || type === 'swipe') {
      restore(chat, ctx);
      return;
    }
    const user = chat.at(-1);
    if (!user?.is_user || user.is_system) {
      inject('');
      return;
    }
    if (board?.status !== 'active') {
      inject('');
      return;
    }
    const chatId = chatKey(ctx),
      input = user.mes;
    const existing = metadata(user).receipt;
    if (existing?.base === revision && samePlayerAction(existing.input, input)) {
      pending = { entry: existing, user, chatId };
      inject(readPromptSnapshot(existing));
      return;
    }
    if (inflight?.user === user && inflight.base === revision && samePlayerAction(inflight.input, input))
      return inflight.job;
    inflight?.controller.abort();
    const controller = new AbortController(),
      signal = controller.signal;
    const current = () =>
      !signal.aborted &&
      settings().enabled &&
      chatKey(context()) === chatId &&
      context().chat.at(-1) === user &&
      samePlayerAction(input, user.mes) &&
      replayContext(context()).revision === revision;
    updateDraft(playerAction(input));
    const edge = selectedEdge(board, revision);
    const experience = selectedAchievement(board, revision);
    selection = null;
    pending = null;
    inject('');
    async function judge() {
      let op = null,
        prompt = '';
      while (current()) {
        try {
          const local = board.opening ? { decision: {
            route: 'stay', audit: { stage: true, goal: true, bottleneck: true },
            flags: [], details: [], choices: [],
          } } : !experience && judgeMode(settings()) === 'smart' && director.settleReply && director.localTurn?.(board, input, edge);
          const decision = local?.decision ?? await director.decide(board, input, edge, false, signal, undefined, undefined, undefined, experience);
          if (experience) decision.usedAchievementId = experience.id;
          const deferExits = local?.deferExits === true;
          const next = transition(board, decision, { deferExits });
          if (!current()) return;
          if (experience && decision.route === 'replan' && !await confirmReplan(decision.recap, signal)) {
            return { cancelled: true, user, input };
          }
          if (!current()) return;
          const preferences = await readProsePreferences(ctx, settings(), signal);
          if (!current()) return;
          // A second message before the opening settles continues the scene, never restarts it.
          prompt = buildPrompt(next, settings(), preferences, decision.route, board.opening && !board.pendingRoutes);
          op = { kind: 'turn', id: uid(), base: revision, decision, ...(deferExits && { deferExits }) };
          break;
        } catch (error) {
          if (!current() || (await onError(error, signal)) !== 'retry') break;
        }
      }
      if (!current()) return;
      const entry = { base: revision, input, prompt, op, promptFieldsClean: true };
      writeMetadata(user, { receipt: entry });
      pending = { entry, user, chatId };
      inject(prompt);
      try {
        // A receipt is also the recovery snapshot for a failed stream. Keep
        // it in memory and retry it with the delivered reply on a write error.
        if (await save() === false) throw Error('裁判快照保存失败，收到正文后将再次保存');
      } catch (error) {
        onPersistenceError(error);
      }
    }
    const job = judge();
    inflight = { job, chatId, user, base: revision, input, controller };
    try {
      return await job;
    } finally {
      if (inflight?.job === job) inflight = null;
    }
  }

  function beginSettlement(task, reply, index, savedTurn) {
    const { user, entry, chatId } = task;
    if (!entry.op || !director.settleReply) return;
    const snapshot = replayContext(context());
    const { board, revision, coop } = snapshot;
    const mandatory = activeEvent(board) || board?.pendingRoutes ||
      (autoInChapter(settings(), board) && hasReadyCandidate(snapshot));
    if (judgeMode(settings()) === 'minimal' && !mandatory) return;
    const base = entry.op.id,
      text = reply.mes,
      { branchId, bodyId } = metadata(reply),
      swipe = reply.swipe_id ?? 0;
    if (!usableReply(reply) || settlementBase(reply, revision) !== base) return;
    const controller = new AbortController(),
      signal = controller.signal;
    const current = () => {
      const c = context();
      return (
        !signal.aborted &&
        settings().enabled &&
        (judgeMode(settings()) !== 'minimal' || mandatory) &&
        chatKey(c) === chatId &&
        c.chat.length === index + 1 &&
        c.chat[index] === reply &&
        (reply.swipe_id ?? 0) === swipe &&
        metadata(reply).branchId === branchId && metadata(reply).bodyId === bodyId && usableReply(reply) &&
        c.chat[lastUser(c.chat)] === user && samePlayerAction(entry.input, user.mes) &&
        (!task.operations || operationIds(reply) === task.operations) &&
        replayContext(c).revision === revision
      );
    };
    if (!current()) return;
    cancelSettlement();
    settlement = { controller, reply, swipe, current, user };
    changed();
    async function run() {
      let phase = 'judge';
      try {
        if (await savedTurn === false) return;
        if (!current()) return;
        const cache = metadata(user).postCache;
        const { chat, chatMetadata } = context();
        const resolved = await settleText({
          chat, chatMetadata, index, user, board, base, text, director, signal, current, settings,
          cache: cache?.base === base && sameSettlementText(cache.text, text) ? cache : null,
          recheck: Boolean(task.operations),
        });
        if (!resolved || !current()) return;
        const { archived, record } = resolved;
        const op = { kind: 'settle', id: uid(), base, text, ...record };
        const critical = !!op.event || reachesCoopThreshold(coop, op.result.coopAffinity) ||
          archived || op.revisedDecision?.outcome || (board.outcome?.score?.pending && Boolean(op.result.achievements?.core));
        const verify = shouldVerifySave(settings().saveVerification, critical,
          mandatory || op.result.flags?.length || op.result.resolvedFlagIds?.length ||
          op.result.carryFlagIds || op.result.choices?.length ||
          op.result.details?.length || op.result.planUpdates || op.result.currentScene || op.result.beatReview || op.revisedDecision ||
          hasAchievementPayload(op.result.achievements) || op.result.coopAffinity?.some(row => row.delta !== 0));
        const persist = (verify && persistSettlement) || persistOrdinary || saveLocal;
        phase = 'save';
        await persist(context(), reply, index, op, user);
        if (selection?.chatId === chatId && selection.base === base && chatKey(context()) === chatId) {
          const latest = replayContext(context());
          selection.base = op.id;
          if (selection.locked && !selectedEdge(latest.board, latest.revision) && !selectedAchievement(latest.board, latest.revision)) {
            selection = null;
            onRouteChanged();
          }
        }
        if (resolved.triggerId && !signal.aborted) await onTrigger?.(reply, op.id, resolved.triggerId, signal);
      } catch (error) {
        // A readback failure intentionally retains the new revision. current()
        // compares against the old revision and would suppress this warning.
        if (error?.unverified) {
          const c = context();
          if (chatKey(c) === chatId && c.chat[index] === reply && (reply.swipe_id ?? 0) === swipe)
            onPersistenceError(error);
        } else if (current()) onSettlementError(error, { phase, reply, swipe, text });
      } finally {
        if (settlement?.controller === controller) {
          settlement = null;
          changed();
        }
      }
    }
    void run();
  }

  async function received(index, type) {
    if (ignored.has(type) || !settings().enabled) return;
    const ctx = context(),
      reply = ctx.chat[index];
    // SillyTavern labels a non-streaming continuation's completed body appendFinal.
    if (type === 'continue' || type === 'appendFinal') {
      const task = continuation;
      continuation = null;
      if (!task || task.chatId !== chatKey(ctx) || task.reply !== reply || task.index !== index ||
        (reply.swipe_id ?? 0) !== task.swipe || metadata(reply).branchId !== task.branch ||
        task.operations !== operationIds(reply) || task.user !== ctx.chat[lastUser(ctx.chat.slice(0, index))]) return;
      if (!task.idle && !samePlayerAction(task.entry.input, task.user.mes)) return;
      // Pin the selection even when judgment is off or fails. beginSettlement
      // captures the current branch now and waits for the write before judging.
      const changedBody = !sameSettlementText(reply.mes, task.original) && usableReply(reply) && selectReplyBody(reply, task.original);
      const saved = changedBody ? saveLocal(ctx, reply, index).catch(error => {
        onPersistenceError(error);
        return false;
      }) : Promise.resolve();
      if (task.idle || task.blocked || !hasCompletedReply(ctx, reply, index) ||
        beforeTurn(ctx.chat, index, ctx.chatMetadata, task.entry.op).revision !== task.entry.base) return saved;
      if (task.commitTurn) {
        // A failed stream has a user receipt but no committed turn yet. Completing that
        // same reply is its first successful delivery, not a second move.
        pending = task;
        return received(index, 'normal');
      }
      beginSettlement(task, reply, index, saved);
      return saved;
    }
    const task = pending;
    if (!reply || reply.is_user || reply.is_system || !task) return;
    const delivery = task.delivery;
    if (delivery && (delivery.reply !== reply || delivery.swipe !== reply.swipe_id)) { pending = null; return; }
    const user = ctx.chat[lastUser(ctx.chat.slice(0, index))];
    if (task.chatId !== chatKey(ctx) || task.user !== user || !samePlayerAction(task.entry.input, user?.mes)) return;
    const entry = task.entry;
    const before = replayContext(ctx, index - 1);
    if (before.revision !== entry.base) return;
    pending = null;
    if (!hasCompletedReply(ctx, reply, index)) {
      inject('');
      return;
    }
    // Regenerate may reuse the original message and turn instead of inserting a new one.
    if (type === 'regenerate' && entry.op && metadata(reply).turn?.op?.id === entry.op.id) {
      if (!tailAllowsSettlement(reply, entry.op.id)) return;
      selectReplyBody(reply);
      task.operations = operationIds(reply);
    }
    const destination = before.board?.nodes[entry.op?.decision.target];
    const decision = entry.op?.decision;
    const event = activeEvent(before.board) || destination?.type === 'coop';
    const verify = shouldVerifySave(settings().saveVerification, destination?.type === 'ending',
      event || (decision && (decision.route !== 'stay' || decision.flags?.length ||
        decision.choices?.length || decision.details?.length || hasAchievementPayload(decision.achievements))));
    const deferred = entry.op?.deferExits || ((before.board?.opening || before.board?.pendingRoutes) && decision?.route === 'stay');
    // The current reply can be the first one after a cooldown expires.
    const needsTiming = autoInChapter(settings(), before.board) && destination?.type !== 'ending' &&
      hasReadyCandidate(before.cooldownIds ? replayContext(ctx, index) : before);
    if (entry.op && judgeMode(settings()) === 'minimal' && !event && !deferred && !needsTiming)
      entry.op = { ...entry.op, postDisabled: true };
    const persist = (verify && persistSettlement) || persistOrdinary;
    if (entry.op && persist) {
      const swipe = reply.swipe_id, bodyId = metadata(reply).bodyId;
      try {
        const saving = persist(ctx, reply, index, entry.op, null, entry);
        task.branch = metadata(reply).branchId;
        await saving;
      } catch (error) {
        if (chatKey(context()) === task.chatId && context().chat[index] === reply) {
          onPersistenceError(error);
          changed();
        }
        // Failed verification leaves the turn committed in memory.
        if (!error?.unverified) return;
      }
      if (chatKey(context()) === task.chatId && context().chat[index] === reply &&
          reply.swipe_id === swipe && metadata(reply).branchId === task.branch && metadata(reply).bodyId === bodyId) {
        changed(entry.op.decision.route);
        beginSettlement(task, reply, index, Promise.resolve());
      }
      return;
    }
    // Start while the reply and its selected swipe are still the ones received.
    // Do not await the post-turn request in SillyTavern's event chain.
    const savedTurn = saveLocal(ctx, reply, index, entry.op, null, entry).catch(error => {
      if (chatKey(context()) === task.chatId && context().chat[index] === reply) {
        onPersistenceError(error);
        changed();
      }
      return false;
    });
    changed(entry.op?.decision.route);
    beginSettlement(task, reply, index, savedTurn);
    await savedTurn;
  }
  return {
    intercept,
    received,
    select,
    reset,
    selectedEdge,
    selectAchievement,
    selectedAchievement,
    selectedAchievementMeta,
    updateDraft,
    cancelSettlement,
    generationEnded() {
      if (!continuation) return;
      // Streaming unlocks the UI before emitting MESSAGE_RECEIVED. Only a
      // successful stream for this reply can still have a delivery pending.
      const ctx = context(), stream = ctx.streamingProcessor;
      const { index, reply } = continuation;
      if (stream?.messageId !== index || !stream.isFinished || !hasCompletedReply(ctx, reply, index))
        continuation = null;
    },
    retainsEdit(index) {
      const c = context(), edited = c.chat[index];
      if (settlement && edited === settlement.user) return settlement.current();
      if (continuation?.entry && continuation.chatId === chatKey(c) && edited === continuation.user &&
          samePlayerAction(continuation.entry.input, edited.mes)) return true;
      if (inflight && inflight.chatId === chatKey(c) && edited === inflight.user &&
          edited === c.chat.at(-1) && samePlayerAction(inflight.input, edited.mes)) return true;
      // An extension may format the newly inserted assistant message before
      // MESSAGE_RECEIVED. Bind that pending delivery to this message and swipe.
      if (pending && pending.chatId === chatKey(c) && index === c.chat.length - 1 &&
          c.chat[index - 1] === pending.user && usableReply(edited) &&
          !metadata(edited).ops?.length && samePlayerAction(pending.entry.input, pending.user.mes) &&
          replayContext(c, index - 1).revision === pending.entry.base) {
        pending.delivery ??= { reply: edited, swipe: edited.swipe_id };
        const d = pending.delivery;
        return d.reply === edited && d.swipe === edited.swipe_id;
      }
      if (edited && !edited.is_user && !edited.is_system) return true;
      return !!pending && pending.chatId === chatKey(c) && edited === pending.user &&
        samePlayerAction(pending.entry.input, edited.mes);
    },
    settlingReply(reply) {
      const task = settlement ?? continuation;
      if (!task || task.reply !== reply || task.swipe !== (reply.swipe_id ?? 0)) return false;
      if (settlement || judgeMode(settings()) !== 'minimal') return true;
      const snapshot = replayContext(context()), { board } = snapshot;
      return !!(board?.pendingRoutes || activeEvent(board) || (autoInChapter(settings(), board) && hasReadyCandidate(snapshot)));
    },
    get settling() {
      return !!settlement;
    },
    clearSelection() {
      selection = null;
    },
  };
}
