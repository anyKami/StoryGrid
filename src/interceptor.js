import { append, metadata, operationId, replay, writeMetadata } from './state.js';
import { playerAction } from './director.js';
import { buildPrompt } from './prompt.js';
import { routes } from './board.js';
import { settleBoard, transition } from './transitions.js';

const ignored = new Set(['quiet', 'impersonate', 'continue', 'dryRun']);
function relatedDraft(original, draft) {
  const words = (text) => (text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const source = Array.from(words(original));
  const edited = words(draft);
  if (!source.length || !edited) return false;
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

export function createEngine({
  context,
  settings,
  director,
  inject,
  save,
  onError,
  changed,
  onPersistenceError = () => {},
  onSettlementError = () => {},
  uid = operationId,
}) {
  let selection = null,
    pending = null,
    inflight = null,
    settlement = null;
  const lastUser = (chat) => chat.findLastIndex((m) => m.is_user && !m.is_system);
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
    inject('');
  }
  function select(edge, edit = false) {
    const ctx = context();
    selection = {
      chatId: ctx.chatId,
      base: replay(ctx.chat).revision,
      edgeId: edge.id,
      actionPrompt: edge.actionPrompt,
      edit,
    };
  }
  function selectedEdge(board, revision) {
    return board && selection?.chatId === context().chatId && selection.base === revision
      ? (routes(board).find((e) => e.id === selection.edgeId) ?? null)
      : null;
  }
  function updateDraft(text) {
    if (selection?.edit && !relatedDraft(selection.actionPrompt, text)) {
      selection = null;
      return true;
    }
    return false;
  }
  function restore(chat, ctx) {
    const i = lastUser(chat),
      user = chat[i],
      tail = chat.at(-1);
    const receipt = metadata(user).receipt;
    const selected = tail && !tail.is_user && metadata(tail).turn;
    const base = replay(chat, i).revision;
    const entry =
      (selected?.base === base && selected.input === user?.mes ? selected : null) ||
      (receipt?.base === base && receipt.input === user?.mes ? receipt : null);
    pending = entry ? { entry, user, chatId: ctx.chatId } : null;
    inject(entry?.prompt ?? '');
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
    if (type === 'regenerate' || type === 'swipe') {
      restore(chat, ctx);
      return;
    }
    const user = chat.at(-1);
    if (!user?.is_user || user.is_system) {
      inject('');
      return;
    }
    const { board, revision } = replay(chat);
    if (board?.status !== 'active') {
      inject('');
      return;
    }
    const chatId = ctx.chatId,
      input = user.mes;
    const existing = metadata(user).receipt;
    if (existing?.base === revision && existing.input === input) {
      pending = { entry: existing, user, chatId };
      inject(existing.prompt);
      return;
    }
    if (inflight?.user === user && inflight.base === revision && inflight.input === input)
      return inflight.job;
    inflight?.controller.abort();
    const controller = new AbortController(),
      signal = controller.signal;
    const current = () =>
      !signal.aborted &&
      settings().enabled &&
      context().chatId === chatId &&
      context().chat.at(-1) === user &&
      user.mes === input &&
      replay(context().chat).revision === revision;
    updateDraft(playerAction(input));
    const edge = selectedEdge(board, revision);
    selection = null;
    pending = null;
    inject('');
    async function judge() {
      let op = null,
        prompt = '';
      while (current()) {
        try {
          const decision = await director.decide(board, input, edge, false, signal);
          const next = transition(board, decision);
          prompt = buildPrompt(next, settings());
          op = { kind: 'turn', id: uid(), base: revision, decision };
          break;
        } catch (error) {
          if (!current() || (await onError(error, signal)) !== 'retry') break;
        }
      }
      if (!current()) return;
      const entry = { base: revision, input, prompt, op };
      writeMetadata(user, { receipt: entry });
      pending = { entry, user, chatId };
      inject(prompt);
      try {
        await save();
      } catch (error) {
        onPersistenceError(error);
      }
    }
    const job = judge();
    inflight = { job, user, base: revision, input, controller };
    try {
      await job;
    } finally {
      if (inflight?.job === job) inflight = null;
    }
  }

  function beginSettlement(task, reply, index, savedTurn) {
    const { user, entry, chatId } = task;
    if (!entry.op || !settings().postTurn || !director.settleReply) return;
    const base = entry.op.id,
      text = reply.mes,
      swipe = reply.swipe_id ?? 0;
    if (typeof text !== 'string' || !text.trim()) return;
    const controller = new AbortController(),
      signal = controller.signal;
    const current = () => {
      const c = context();
      return (
        !signal.aborted &&
        settings().enabled &&
        settings().postTurn &&
        c.chatId === chatId &&
        c.chat.length === index + 1 &&
        c.chat[index] === reply &&
        (reply.swipe_id ?? 0) === swipe &&
        reply.mes === text &&
        replay(c.chat).revision === base
      );
    };
    if (!current()) return;
    const board = replay(context().chat).board;
    cancelSettlement();
    settlement = { controller, reply, swipe };
    changed();
    async function run() {
      try {
        await savedTurn;
        if (!current()) return;
        const cache = metadata(user).postCache;
        const result =
          cache?.base === base && cache.text === text
            ? cache.result
            : await director.settleReply(board, text, signal);
        if (!current()) return;
        settleBoard(board, result); // Validate before committing either metadata record.
        const op = { kind: 'settle', id: uid(), base, text, result };
        append(reply, op);
        writeMetadata(user, { postCache: { base, text, result } });
        if (selection?.chatId === chatId && selection.base === base) selection.base = op.id;
        try {
          await save();
        } catch (error) {
          onPersistenceError(error);
        }
      } catch (error) {
        if (current()) onSettlementError(error);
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
      reply = ctx.chat[index],
      task = pending;
    if (!reply || reply.is_user || reply.is_system || !task) return;
    const user = ctx.chat[lastUser(ctx.chat.slice(0, index))];
    if (task.chatId !== ctx.chatId || task.user !== user || task.entry.input !== user?.mes) return;
    const entry = task.entry;
    if (replay(ctx.chat, index - 1).revision !== entry.base) return;
    pending = null;
    if (entry.op) append(reply, entry.op);
    writeMetadata(reply, { turn: entry });
    changed(entry.op?.decision.route);
    // Start while the reply and its selected swipe are still the ones received.
    // Do not await the post-turn request in SillyTavern's event chain.
    const savedTurn = (async () => {
      try {
        await save();
      } catch (error) {
        onPersistenceError(error);
      }
    })();
    beginSettlement(task, reply, index, savedTurn);
    await savedTurn;
  }
  return {
    intercept,
    received,
    select,
    reset,
    selectedEdge,
    updateDraft,
    cancelSettlement,
    get settling() {
      return !!settlement;
    },
    clearSelection() {
      selection = null;
    },
  };
}
