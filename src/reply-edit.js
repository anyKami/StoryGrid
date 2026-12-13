import { metadata, sameSettlementText } from './state.js';

// The host can save every keystroke. Wait for the end of a native edit with real input.
export function watchReplyEdits(context, owner, changed) {
  // A click on the next edit button can precede the host's previous save event.
  let session, closing;
  const editor = target => target.id === 'curEditTextarea' || target.matches?.('.edit_textarea');
  const floor = target => Number(target.closest('.mes')?.getAttribute('mesid'));
  function begin(target) {
    const ctx = context(), index = floor(target), reply = ctx.chat[index];
    if (editor(target) && session && session.reply === reply && session.swipe === reply.swipe_id && session.chat === owner(ctx)) return;
    if (session?.editor && session.index !== index) closing = session;
    else if (closing?.index === index) closing = null;
    session = null;
    if (!reply || reply.is_user || reply.is_system) return;
    session = { chat: owner(ctx), index, reply, original: reply.mes, swipe: reply.swipe_id,
      branch: metadata(reply).branchId, turn: metadata(reply).turn?.op?.id };
  }
  document.addEventListener('focusin', ({ target }) => {
    if (editor(target)) begin(target);
  }, true);
  document.addEventListener('click', ({ target }) => {
    if (target.closest?.('.mes_edit')) begin(target);
    else if (session && target.closest?.('.mes_edit_done, .mes_edit_cancel') && floor(target) === session.index) {
      session.action = target.closest('.mes_edit_cancel') ? 'cancel' : 'save';
    }
  }, true);
  document.addEventListener('input', ({ target, isTrusted }) => {
    if (!session || !isTrusted || !editor(target) || floor(target) !== session.index) return;
    session.editor = target;
    session.value = target.value;
  }, true);

  return {
    clear() { session = closing = null; },
    finish(index, committed = false) {
      const edit = session?.index === Number(index) ? session : closing;
      if (!edit || edit.index !== Number(index)) return false;
      // A detached editor can also mean a discarded draft. Only accept an
      // implicit save if the host retained the player's actual input.
      const retained = edit.editor && sameSettlementText(edit.value, edit.reply.mes);
      if (!edit.action && (!edit.editor || (edit.editor.isConnected && (!committed || !retained)))) return false;
      if (edit === session) session = null;
      else closing = null;
      const ctx = context(), reply = ctx.chat[edit.index];
      if (!edit.editor || reply !== edit.reply || edit.chat !== owner(ctx) ||
          reply.swipe_id !== edit.swipe || metadata(reply).branchId !== edit.branch ||
          metadata(reply).turn?.op?.id !== edit.turn || reply.mes === edit.original ||
          (edit.action !== 'save' && !retained)) return false;
      // An exact, different saved version can disambiguate legacy illustration variants.
      const { ops, bodyId } = metadata(reply);
      if (sameSettlementText(edit.original, edit.value) || sameSettlementText(edit.original, reply.mes)) {
        if (edit.value !== reply.mes || !ops?.some(op => op.kind === 'settle' &&
            op.id !== bodyId && op.text === reply.mes)) return false;
      }
      changed(reply, edit.original);
      return true;
    },
  };
}
