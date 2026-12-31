import { activeFlags, outgoing, unlocked } from './board.js';
import { generateReplanSkeleton } from './mapgen.js';

export function endingConditions(board, id) {
  return [...new Set(board.edges.filter(e => e.to === id && e.conditionFlag).map(e => e.conditionFlag))];
}

// Keep the draft graph local. Only its writing targets and the background
// topology cross the wire. Use the same tuple order for both maps.
export const mapKey = 'nodes 以格子 id 为键，简写格为 [layer,col,type,title?]，简写边为 [id,from,to,flavor?]。条件边保留 conditionFlag。';

export function replanContext(map) {
  const { currentNodeId, endingNodeIds } = map;
  const near = new Set(outgoing(map).map(e => e.to));
  const nodes = {};
  for (const n of Object.values(map.nodes)) {
    nodes[n.id] = n.id === currentNodeId || near.has(n.id) || n.type === 'ending'
      ? n : [n.layer, n.col, n.type];
  }
  const edges = map.edges.map(e => e.from === currentNodeId || e.conditionFlag ? e : [e.id, e.from, e.to]);
  return { currentNodeId, endingNodeIds, nodes, edges };
}

export function decisionContext(board, nearby, free) {
  const nodes = {};
  for (const n of Object.values(board.nodes)) {
    if (n.status === 'missed') continue;
    if (n.status === 'completed') {
      nodes[n.id] = { layer: n.layer, status: n.status, title: n.title, recap: n.recap };
    } else if (nearby.has(n.id) && (n.hydrated || n.status === 'current')) {
      nodes[n.id] = n;
    } else if (nearby.has(n.id) && n.coop) {
      nodes[n.id] = { layer: n.layer, col: n.col, type: n.type, coop: n.coop };
    } else if (n.type === 'ending') {
      const { layer, col, type, status, title, situation, hiddenEnding, unlockHint } = n;
      nodes[n.id] = { layer, col, type, status, title, situation, hiddenEnding, unlockHint,
        ...(!free && hiddenEnding && { conditions: endingConditions(board, n.id) }) };
    } else if (free || nearby.has(n.id)) {
      const row = [n.layer, n.col, n.type];
      if (n.hydrated || !n.title.startsWith('迷雾中的')) row.push(n.title);
      nodes[n.id] = row;
    }
  }
  const edges = board.edges.filter(e => free
    ? Object.hasOwn(nodes, e.from) && Object.hasOwn(nodes, e.to)
    : nearby.has(e.from) && nearby.has(e.to) && board.nodes[e.to].status !== 'missed')
    .map(e => {
      // A key may have been spent after unlocking the route. Report its actual state.
      const { id, from, to, flavor, conditionFlag } = e;
      if (conditionFlag || e.locked) {
        const edge = e.pendingAction ? { id, from, to, flavor, conditionFlag } : e;
        return { ...edge, locked: !unlocked(board, e) };
      }
      return e.pendingAction ? [id, from, to, flavor] : e;
    });
  return {
    title: board.title, premise: board.premise, anchors: board.anchors, flags: activeFlags(board),
    currentNodeId: board.currentNodeId, maxPerLayer: board.maxPerLayer,
    endingNodeIds: board.endingNodeIds.filter(id => Object.hasOwn(nodes, id)), nodes, edges,
  };
}

export function replanCandidate(board) {
  const current = board.nodes[board.currentNodeId];
  const ends = board.endingNodeIds.map(id => board.nodes[id]);
  const hidden = ends.find(n => n.hiddenEnding && n.status !== 'missed');
  const gate = hidden && endingConditions(board, hidden.id)[0];
  const map = generateReplanSkeleton({
    startLayer: current.layer, startCol: current.col, startType: current.type,
    remainingLayers: Math.max(3, ends[0].layer - current.layer), width: board.maxPerLayer,
    endings: Math.min(4, ends.length), includeHidden: Boolean(gate),
  });
  if (gate) {
    const link = map.edges.find(e => e.conditionFlag);
    if (link) {
      link.conditionFlag = gate;
      map.nodes[link.to].unlockHint = hidden.unlockHint;
    }
  }
  const prefix = 'p' + (board.replanCount + 1) + '_';
  const name = (id) => id === map.currentNodeId ? current.id : prefix + id;
  return {
    currentNodeId: current.id, endingNodeIds: map.endingNodeIds.map(name),
    nodes: Object.fromEntries(Object.values(map.nodes).map((n) => [name(n.id), { ...n, id: name(n.id) }])),
    edges: map.edges.map((e) => ({ ...e, id: prefix + e.id, from: name(e.from), to: name(e.to) })),
  };
}
