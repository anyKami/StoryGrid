import { lineKey } from './echoes.js';

// These indexes live only for the duration of a replay. Persist just the delta
// on the selected reply. Movement snapshots point into the change log.
const scope = () => ({ records: new Map(), processed: new Map(), facts: new Map() });

export function echoHistory(chat, sideFloors, body) {
  const main = scope(), changes = [];
  const lines = new Map();
  let current = main, side, sideData, indexed = -1;
  function put(map, key, value) {
    changes.push({ map, key, before: map.get(key), value });
    map.set(key, value);
  }
  // Never let a later repeated line change the identity of an earlier one.
  function indexThrough(end) {
    while (indexed < end) {
      const msg = chat[++indexed];
      if (typeof msg?.mes !== 'string') continue;
      const key = lineKey(msg);
      lines.set(key, lines.has(key) ? null : indexed);
    }
  }
  function earlier(op, i) {
    if (!op.recollections?.length) return;
    indexThrough(op.kind === 'turn' ? i - 1 : i);
    const consumed = new Set();
    for (const m of op.recollections) {
      const at = lines.get(m.source);
      if (at == null || at > i || sideFloors.get(at) !== side || !chat[at].mes.includes(m.quote) ||
          (m.paired && (at + 1 > i || lines.get(m.paired) !== at + 1))) continue;
      const key = m.source + ':' + m.quote;
      if (current.processed.get(at) || current.records.has(key)) continue;
      consumed.add(at);
      put(current.records, key, { ...m, id:key, floor:at + 1 });
    }
    for (const at of consumed) put(current.processed, at, true);
  }
  function remember(op, i, board, data, echo) {
    const floor = i + 1, reply = body(chat[i]), player = chat[i-1];
    const { processed, records, facts } = current;
    put(processed, i, true);
    if (player?.is_user) put(processed, i - 1, true);
    if (board && !board.standaloneCoop) {
      const node = board.nodes[board.currentNodeId];
      put(facts, op.id, { id:op.id, floor, node:node.id, layer:node.layer + 1, recap:data.recap, text:reply });
    }
    if (echo) {
      const record = records.get(echo.id);
      const { level, quote, change } = echo;
      put(records, echo.id, { ...record, last:{ floor, level, quote, change } });
    }
    if (!data.memories && data.recap) {
      // Older saves have a summary, not a verbatim quote or a list of witnesses.
      put(records, op.id, { id:op.id, floor, recap:data.recap, fact:data.recap, knows:[], topics:[], legacy:true });
    }
    for (const [j,m] of (data.memories ?? []).entries()) {
      const source = m.by === 'player' ? player?.is_user && player.mes : reply;
      if (!source || !source.includes(m.quote) || m.quote === echo?.quote) continue;
      const id = op.id + '_' + j;
      put(records, id, { ...m, id, floor:m.by === 'player' ? i : floor });
    }
  }
  function summary(c, row) {
    if (!row || !row.floor) return;
    const id = 'rank_' + c.id + '_' + row.rank;
    const existing = main.records.get(id) ?? main.records.get(main.factsByFloor?.get(row.floor));
    const key = existing?.id ?? id;
    const recap = main.facts.get(key)?.recap ?? existing?.recap;
    const fact = [...new Set([row.choice, row.result, row.change, row.summary, recap].filter(Boolean))].join('，');
    put(main.records, key, { id:key, floor:row.floor, fact, recap, knows:[c.name], topics:[], legacy:true,
      ...(existing?.last && {last:existing.last}) });
  }
  return {
    get data() { return current; },
    get mark() { return changes.length; },
    undo(mark) {
      const removed = changes.splice(mark);
      for (let j = removed.length - 1; j >= 0; j--) {
        const {map, key, before} = removed[j];
        if (before === undefined) map.delete(key);
        else map.set(key, before);
      }
      return removed;
    },
    redo(rows) { for (const {map, key, value} of rows) put(map, key, value); },
    enter(sideStart) {
      side = sideStart;
      if (sideStart != null) sideData = scope();
      current = sideStart == null ? main : sideData;
      current.facts = new Map();
      changes.length = 0;
    },
    select(sideStart) { side = sideStart; current = sideStart == null ? main : sideData; },
    earlier, remember,
    turn(op, i) {
      earlier(op, i);
      // A live turn without a settlement can be collected later. Undo removes
      // this marker along with the move, even though the prose stays in chat.
      if (op.decision.route !== 'refresh') put(current.processed, i, false);
    },
    archive(coop, actorId, floor, op) {
      const c = coop.characters[actorId], row = c?.summaries.at(-1);
      if (!row || row.floor !== floor) return;
      if (op && main.records.get(op.id)?.legacy) {
        main.factsByFloor ??= new Map();
        put(main.factsByFloor, floor, op.id);
      }
      summary(c, row);
    },
    edited(action, coop) {
      if (action.type === 'import') {
        for (const c of Object.values(coop.characters)) for (const row of c.summaries) summary(c, row);
      }
      if (action.type === 'correct') {
        const c = coop.characters[action.id];
        summary(c, c?.summaries.find(s => s.rank === action.rank));
      }
    },
  };
}
