import { append, beforeTurn, cacheSettlement, metadata, replySource, operationId, replay, rollbackOperation, sameSettlementText, selectReplyBody, usableReply, unsettledTurn, settlementBase, tailAllowsSettlement, writeMetadata } from './state.js';
import { echoPrompt, selectEchoes } from './echoes.js';
import { findEarned, hasAchievementPayload } from './achievements.js';
import { playerAction, recentSources, samePlayerAction } from './director.js';
import { readProsePreferences } from './prompt-worldbook.js';
import { proseSections, readPromptSnapshot } from './prompt.js';
import { coopInProgress, routes } from './board.js';
import { transition } from './transitions.js';
import { settleText } from './settlement.js';
import { coopTrigger, reachesCoopThreshold } from './coop-model.js';
import { canOpenHere, openingCandidates, openingOptions, plannedEvent, scheduledEvent } from './coop-opening.js';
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
    const refused = /^(?:并没有|没有|没再|没去|没|并未|未曾|取消|不要|不再|不想|不打算|不会|并不|暂不|别|不|放弃|拒绝)(.+)$/u.exec(intent)?.[1]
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
  onPlanError = () => {},
  persistSettlement,
  persistOrdinary,
  confirmReplan = () => false,
  confirmSkip = () => false,
  onStale = () => {},
  onRouteChanged = () => {},
  uid = operationId,
}) {
  let waiting;
  let selection = null,
    pending = null,
    inflight = null,
    settlement = null,
    continuation = null;
  const lastUser = (chat, before = chat.length) => chat.findLastIndex((m, i) => i < before && m.is_user && !m.is_system);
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
    settlement?.release();
    settlement = null;
  }
  function reset() {
    waiting?.controller.abort();
    waiting = null;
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
  function restoredPrompt(entry, snapshot) {
    const prompt = readPromptSnapshot(entry);
    if (entry?.echoStart == null) return prompt;
    const item = snapshot.echoes.records.get(entry.op?.echoId ?? entry.echoId);
    return [prompt.slice(0, entry.echoStart), echoPrompt(item)].filter(Boolean).join('\n');
  }
  function restore(chat, ctx) {
    const i = lastUser(chat),
      user = chat[i],
      tail = chat.at(-1);
    const receipt = metadata(user).receipt;
    const selected = tail && !tail.is_user && metadata(tail).turn;
    const snapshot = replayContext(ctx, i), base = snapshot.revision;
    const entry =
      (selected?.base === base && samePlayerAction(selected.input, user?.mes) ? selected : null) ||
      (receipt?.base === base && samePlayerAction(receipt.input, user?.mes) ? receipt : null);
    pending = entry ? { entry, user, chatId: chatKey(ctx) } : null;
    inject(restoredPrompt(entry, snapshot));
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
  function settlementFor(reply) {
    return settlement && settlement.reply === reply && settlement.chatId === chatKey(context()) &&
      settlement.swipe === (reply.swipe_id ?? 0) ? settlement.done : null;
  }
  async function intercept(type = 'normal', dryRun = false) {
    if (dryRun || type === 'dryRun') return;
    if (ignored.has(type) || !settings().enabled) {
      inject('');
      return;
    }
    const ctx = context(), chat = ctx.chat;
    const sent = chat.at(-1), prior = chat.at(-2);
    let snapshot;
    if (sent?.is_user && !sent.is_system && !['continue','regenerate','swipe'].includes(type) &&
        director.settleReply && metadata(prior).turn?.op) {
      // The host has appended the new user message, but hasn't generated its reply yet.
      const job = settlementFor(prior);
      const owner = chatKey(ctx), input = sent.mes, branch = metadata(prior).branchId;
      const valid = () => chatKey(context()) === owner && context().chat.at(-1) === sent &&
        context().chat.at(-2) === prior && metadata(prior).branchId === branch && samePlayerAction(input, sent.mes);
      const controller = new AbortController();
      waiting?.controller.abort();
      waiting = { controller, user: sent, input };
      try {
        if (job) await job;
        if (controller.signal.aborted || !valid()) return { interrupted: true };
        snapshot = replayContext(ctx);
        const owed = unsettledTurn(chat.slice(0, -1), snapshot);
        if (owed && !owed.postDisabled) {
          const skip = await confirmSkip(controller.signal);
          if (controller.signal.aborted || !valid()) return { interrupted: true };
          if (!skip) return { cancelled: true, missing: true, user: sent, input };
          snapshot = null;
        }
      } finally {
        if (waiting?.controller === controller) waiting = null;
      }
    }
    cancelSettlement();
    continuation = null;
    if (type === 'continue') {
      pending = null;
      continuation = captureContinuation(ctx);
      inject('');
      return;
    }
    snapshot ??= replayContext(ctx);
    const { board, revision, staleSettlement } = snapshot;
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
    const idle = board?.status !== 'active';
    const mode = coopTrigger(settings());
    const scheduled = scheduledEvent(snapshot, settings());
    const candidates = openingCandidates(snapshot, settings());
    const sources = snapshot.echoes.records.size ? recentSources(ctx, settings(), snapshot) : undefined;
    const recent = sources?.slice(0, 2).filter(row => !row.discarded);
    const witnesses = recent?.map(row => row.body.slice(-180)).join(' ');
    const currentScene = idle ? { recap:recent?.find(row => row.by === 'reply')?.body.slice(-180) } : board.nodes[board.currentNodeId];
    const past = selectEchoes(snapshot, playerAction(user.mes), currentScene, chat.length, witnesses);
    if (idle && !scheduled && !candidates.length && !past.length) {
      pending = null;
      inject('');
      return;
    }
    const chatId = chatKey(ctx),
      input = user.mes;
    const existing = metadata(user).receipt;
    if (existing?.base === revision && samePlayerAction(existing.input, input) &&
        (!existing.coopMode || (existing.coopMode === mode && existing.rosterRevision === snapshot.rosterRevision))) {
      pending = { entry: existing, user, chatId };
      inject(restoredPrompt(existing, snapshot));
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
    const edge = !idle && selectedEdge(board, revision);
    const experience = !idle && selectedAchievement(board, revision);
    selection = null;
    pending = null;
    inject('');
    async function judge() {
      let op = null, prompt = '', opening, memory, echoStart, sections;
      const destination = board?.nodes[edge?.to];
      const invitation = candidates.length && !['ending', 'coop'].includes(destination?.type)
        ? { ...openingOptions(snapshot, settings()), candidates } : null;
      while (current()) {
        try {
          let next, decision, coopPlan, echoPick, recollections;
          if (!idle) {
            const local = board.opening ? { decision: {
              route: 'stay', audit: { stage: true, goal: true, bottleneck: true },
              flags: [], details: [], choices: [],
            } } : !experience && judgeMode(settings()) === 'smart' && director.settleReply && director.localTurn?.(board, input, edge);
            const judged = local?.decision ?? await director.decide(board, input, edge, false, signal,
              undefined, undefined, snapshot.coop, experience, invitation, {snapshot, candidates:past, sources});
            ({ coopPlan, echoPick, recollections, ...decision } = judged);
            if (experience) decision.usedAchievementId = experience.id;
            const deferExits = local?.deferExits === true;
            next = transition(board, decision, { deferExits });
            if (!current()) return;
            if (decision.route === 'replan' && !await confirmReplan(decision.recap, signal))
              return { cancelled: true, user, input };
            op = { kind: 'turn', id: uid(), base: revision, decision, ...(deferExits && { deferExits }),
              ...(recollections?.length && {recollections}) };
          }
          if (!current()) return;
          const scene = next?.nodes[next.currentNodeId];
          opening = null;
          if (canOpenHere(next)) {
            if (scheduled) opening = scheduled;
            else if (invitation) {
              try {
                // A null plan means the route judge declined. Only local turns lack a verdict.
                if (coopPlan === undefined) coopPlan = await director.planCoop({
                  ...invitation, scene: scene && { title: scene.title, situation: scene.situation, recap: scene.recap },
                }, input, signal);
                if (!current()) return;
                const actor = candidates.find(c => c.id === coopPlan?.characterId);
                if (actor) opening = plannedEvent(actor, coopPlan, invitation, uid());
              } catch (error) {
                if (!current()) return;
                onPlanError(error);
              }
            }
          }
          const first = opening?.slot ?? (scene?.coop?.turnsPlayed === 0 && scene.coop);
          const actor = first && snapshot.coop.characters[first.characterId];
          const preferences = idle && !opening ? null : await readProsePreferences(ctx, settings(), signal,
            actor && { rankPlan: actor.rankPlan, targetRank: first.targetRank });
          if (!current()) return;
          // A second message before the opening settles continues the scene, never restarts it.
          if (opening && coopTrigger(settings()) === mode && replayContext(context()).rosterRevision === snapshot.rosterRevision) {
            if (op) op.opening = opening;
          } else opening = null;
          sections = proseSections(next, settings(), preferences, decision?.route,
            !idle && board.opening && !board.pendingRoutes, opening?.slot);
          prompt = Object.values(sections).filter(Boolean).join('\n');
          memory = idle ? past[0] : echoPick === undefined
            ? selectEchoes(snapshot, playerAction(input), scene, chat.length, witnesses)[0]
            : Number.isInteger(echoPick) ? past[echoPick - 1] : undefined;
          if (memory) {
            echoStart = prompt.length;
            sections.回响 = echoPrompt(memory);
            prompt = [prompt, sections.回响].filter(Boolean).join('\n');
            if (op) op.echoId = memory.id;
          }
          break;
        } catch (error) {
          op = null;
          opening = null;
          if (!current() || (await onError(error, signal)) !== 'retry') break;
        }
      }
      if (!current()) return;
      const entry = { base: revision, input, prompt, op, promptFieldsClean: true,
        ...(memory && {echoStart}),
        ...(idle && { idle: true, ...(opening && { opening }), ...(memory && {echoId:memory.id}) }),
        ...((invitation || scheduled) && { coopMode: mode, rosterRevision: snapshot.rosterRevision }) };
      writeMetadata(user, { receipt: entry });
      pending = { entry, user, chatId };
      inject(prompt, sections);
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

  function beginSettlement(task, reply, index, savedTurn, prior) {
    const { user, entry, chatId } = task;
    if (!entry.op || !director.settleReply) return;
    const snapshot = replayContext(context());
    const { board, revision, coop } = snapshot;
    const mandatory = activeEvent(board) || board?.pendingRoutes || Boolean(entry.op.opening);
    if (judgeMode(settings()) === 'minimal' && !mandatory) return;
    const base = entry.op.id,
      text = replySource(reply),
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
        (c.chat.length === index + 1 || (c.chat.length === index + 2 && c.chat.at(-1).is_user && !metadata(c.chat.at(-1)).receipt)) &&
        c.chat[index] === reply &&
        (reply.swipe_id ?? 0) === swipe &&
        metadata(reply).branchId === branchId && metadata(reply).bodyId === bodyId && usableReply(reply) &&
        c.chat[lastUser(c.chat, index)] === user && samePlayerAction(entry.input, user.mes) &&
        (!task.operations || operationIds(reply) === task.operations) &&
        replayContext(c).revision === revision
      );
    };
    if (!current()) return;
    cancelSettlement();
    const operation = settlement = { controller, reply, swipe, current, user, chatId };
    operation.done = new Promise(resolve => { operation.release = resolve; });
    changed();
    async function run() {
      let phase = 'judge';
      try {
        if (await savedTurn === false) return;
        if (!current()) return;
        const cache = metadata(user).postCache;
        const { chat, chatMetadata } = context();
        const resolved = await settleText({
          chat, chatMetadata, index, user, board, base, text, director, signal, current, settings, prior, confirmReplan,
          cache: cache?.base === base && sameSettlementText(cache.text, text) ? cache : null,
          recheck: Boolean(task.operations),
        });
        if (!resolved || !current()) return;
        const { archived, record } = resolved;
        const op = { kind: 'settle', id: uid(), base, text, ...record };
        const critical = !!op.event || !!op.result.echo?.exit || reachesCoopThreshold(coop, op.result.coopAffinity) ||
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
      } catch (error) {
        // A readback failure intentionally retains the new revision. current()
        // compares against the old revision and would suppress this warning.
        if (error?.unverified) {
          const c = context();
          if (chatKey(c) === chatId && c.chat[index] === reply && (reply.swipe_id ?? 0) === swipe)
            onPersistenceError(error);
        } else if (current()) onSettlementError(error, { phase, reply, swipe, text });
      } finally {
        operation.release();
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
    if (entry.idle) return; // Interlude scoring and proof of the opening share the idle settlement.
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
    if (entry.op && judgeMode(settings()) === 'minimal' && !event && !deferred && !entry.op.opening)
      entry.op = { ...entry.op, postDisabled: true };
    const persist = (verify && persistSettlement) || persistOrdinary;
    // Register the job while the turn save is pending. A queued send can resume as
    // soon as the host releases that write, even before received() resumes here.
    const saveTurn = entry.op && persist ? persist : saveLocal;
    const savedTurn = saveTurn(ctx, reply, index, entry.op, null, entry).catch(error => {
      if (chatKey(context()) === task.chatId && context().chat[index] === reply) {
        onPersistenceError(error);
        changed();
      }
      // Failed verification leaves the turn committed in memory.
      return Boolean(error?.unverified);
    });
    changed(entry.op?.decision.route);
    beginSettlement(task, reply, index, savedTurn, before);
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
    settlementFor,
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
      if (waiting && edited === waiting.user) return samePlayerAction(waiting.input, edited.mes);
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
      return !!(board?.pendingRoutes || activeEvent(board) || task.entry?.op?.opening);
    },
    get settling() {
      return !!settlement;
    },
    clearSelection() {
      selection = null;
    },
  };
}
