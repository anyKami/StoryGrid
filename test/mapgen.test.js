import test from 'node:test';
import assert from 'node:assert/strict';
import { generateChapterSkeleton, generateReplanSkeleton, hasEdgeCrossing } from '../src/mapgen.js';

function territory(col, ends, width) {
  const distances = ends.map(end => Math.abs(end.col - col));
  const min = Math.min(...distances);
  return col > (width - 1) / 2 ? distances.lastIndexOf(min) : distances.indexOf(min);
}

function checkSkeleton(board, { width, layers, endings, hidden, replan, startCol, startLayer = 0 }) {
  const root = board.nodes[board.currentNodeId];
  const ns = Object.values(board.nodes);
  const rows = Array.from({ length: layers }, () => []);
  const ends = board.endingNodeIds.map(id => board.nodes[id]);
  const children = new Map(ns.map(node => [node.id, []]));
  assert.equal(root.col, startCol);
  assert.equal(root.layer, startLayer);
  assert.equal(board.maxPerLayer, width);
  assert.equal(ends.length, endings);
  const hiddenCount = ends.filter(n => n.hiddenEnding).length;
  assert.equal(hiddenCount, endings >= 3 && hidden ? 1 : 0);
  if (hiddenCount) assert.ok(ends[0].hiddenEnding || ends.at(-1).hiddenEnding);
  assert.ok(endings - hiddenCount >= 2);
  assert.equal(new Set(board.edges.filter(e => e.conditionFlag).map(e => e.conditionFlag)).size, hiddenCount);
  assert.deepEqual(ends.map(n => n.col), ends.map((_, i) => Math.round(i * (width - 1) / (endings - 1))));
  for (const node of ns) {
    const layer = node.layer - startLayer;
    assert.ok(Number.isInteger(layer) && layer >= 0 && layer < layers);
    assert.ok(Number.isInteger(node.col) && node.col >= 0 && (node.col < width || (replan && node === root)));
    assert.ok(!rows[layer].some(n => n.col === node.col));
    rows[layer].push(node);
    assert.equal(node.type === 'ending', layer === layers - 1);
    if (layer === 1) assert.notEqual(node.type, 'rest');
  }
  assert.deepEqual(rows[0], [root]);
  assert.equal(rows.at(-1).length, endings);
  if (replan) assert.equal(rows[1].length, endings);
  else {
    assert.equal(root.type, 'story');
    assert.ok(rows[1].length >= Math.max(3, endings) && rows[1].length <= 5);
  }
  const split = Math.max(2, Math.floor((layers - 2) * 0.6));
  const bands = Array.from({ length: layers - 1 }, () => []);
  assert.equal(new Set(board.edges.map(edge => edge.id)).size, board.edges.length);
  for (const edge of board.edges) {
    const from = board.nodes[edge.from], to = board.nodes[edge.to];
    const layer = from.layer - startLayer;
    assert.equal(to.layer, from.layer + 1);
    assert.ok(!children.get(from.id).includes(to));
    children.get(from.id).push(to);
    assert.equal(Boolean(edge.conditionFlag), Boolean(to.hiddenEnding));
    if (['rest', 'boon', 'mystery'].includes(from.type)) assert.notEqual(from.type, to.type);
    if (layer > 0 && layer < layers - 2) {
      assert.ok(Math.abs(from.col - to.col) <= 1);
      if (layer >= split) assert.equal(territory(from.col, ends, width), territory(to.col, ends, width));
    }
    bands[layer].push({ from, to });
  }
  assert.equal(hasEdgeCrossing(board), false);
  for (const band of bands) {
    for (const a of band) for (const b of band)
      if (a.from.col < b.from.col) assert.ok(a.to.col <= b.to.col);
  }
  assert.equal(new Set(rows[1].map(n => territory(n.col, ends, width))).size, endings);
  for (const node of rows.at(-2)) {
    const assigned = ends[territory(node.col, ends, width)], next = children.get(node.id);
    assert.ok(next.includes(assigned));
    assert.equal(next.length, assigned.hiddenEnding ? 2 : 1);
    if (assigned.hiddenEnding) {
      const nearest = Math.min(...ends.filter(n => !n.hiddenEnding).map(n => Math.abs(n.col - assigned.col)));
      assert.ok(next.some(n => !n.hiddenEnding && Math.abs(n.col - assigned.col) === nearest));
    }
  }
  const reached = new Set([root]);
  for (const node of reached) for (const next of children.get(node.id)) reached.add(next);
  assert.equal(reached.size, ns.length);
  const publicPath = new Set(ends.filter(n => !n.hiddenEnding));
  for (const row of rows.slice(0, -1).reverse()) {
    for (const node of row) {
      const next = children.get(node.id);
      assert.ok(next.some(n => publicPath.has(n)));
      if (next.every(n => n.type !== 'ending'))
        assert.equal(new Set(next.map(n => n.type)).size, next.length);
      publicPath.add(node);
    }
  }
}

test('chapter walks obey geometry, reachability and pacing over 612 independent seeds', () => {
  let seed = 0, laneChanges = 0;
  const hiddenCounts = new Set();
  for (const width of [5, 6, 7]) for (let layers = 4; layers <= 20; layers++) {
    for (const endings of [2, 3, 4]) for (const includeHidden of [false, true]) for (let i = 0; i < 2; i++) {
      const options = { width, layers, endings, includeHidden, seed: seed++ };
      const board = generateChapterSkeleton(options);
      try {
        checkSkeleton(board, { ...options, startCol: Math.floor((width - 1) / 2), hidden: includeHidden });
      } catch (error) {
        error.message += ' ' + JSON.stringify(options);
        throw error;
      }
      const ends = board.endingNodeIds.map(id => board.nodes[id]);
      hiddenCounts.add(ends.filter(n => n.hiddenEnding).length);
      laneChanges += board.edges.filter(edge => {
        const from = board.nodes[edge.from], to = board.nodes[edge.to];
        return from.layer > 0 && to.type !== 'ending' && territory(from.col, ends, width) !== territory(to.col, ends, width);
      }).length;
    }
  }
  assert.deepEqual([...hiddenCounts].sort(), [0, 1]);
  assert.ok(laneChanges > 0, 'roaming walkers can switch territories before the split');
});

test('replanning preserves the anchor and grows 3–19 new layers, including from overflow columns', () => {
  let seed = -1;
  for (const width of [5, 6, 7]) for (const remainingLayers of [3, 4, 5, 12, 19])
    for (const endings of [2, 3, 4]) for (const includeHidden of [false, true]) for (let startCol = 0; startCol < 10; startCol++) {
      const startType = startCol >= width ? 'wildcard' : ['boon', 'rest', 'mystery'][startCol % 3];
      const options = { width, remainingLayers, endings, includeHidden, startLayer: 8, startCol, startType, seed: seed-- };
      const board = generateReplanSkeleton(options);
      assert.equal(board.nodes[board.currentNodeId].type, startType);
      checkSkeleton(board, { ...options, layers: remainingLayers + 1, hidden: includeHidden, replan: true });
    }
});

test('seeded chapter and replan skeletons replay exactly and automatic chapters use all three ending counts', () => {
  const options = { layers: 20, width: 7, endings: 3, includeHidden: true, seed: 437 };
  assert.deepEqual(generateChapterSkeleton(options), generateChapterSkeleton(options));
  assert.notDeepEqual(generateChapterSkeleton(options), generateChapterSkeleton({ ...options, seed: 438 }));
  const replan = { startLayer: 2, startCol: 4, remainingLayers: 4, width: 5, endings: 2, seed: 0 };
  assert.deepEqual(generateReplanSkeleton(replan), generateReplanSkeleton(replan));
  const sizes = new Set();
  for (let seed = 0; seed < 30; seed++) sizes.add(generateChapterSkeleton({ layers: 4, endings: 0, seed }).endingNodeIds.length);
  assert.deepEqual([...sizes].sort(), [2, 3, 4]);
});

test('midpoint columns split across the center for three and four endings', () => {
  for (const [width, endings, expected] of [[5, 3, [2, 1, 2]], [6, 4, [2, 1, 1, 2]], [7, 4, [2, 2, 1, 2]]]) {
    const assigned = new Map();
    // Collect every penultimate column across repeatable walks, with hidden gates off.
    for (let seed = 0; seed < 40; seed++) {
      const b = generateChapterSkeleton({ width, layers: 4, endings, seed });
      for (const e of b.edges.filter(e => b.nodes[e.to].type === 'ending'))
        assigned.set(b.nodes[e.from].col, b.endingNodeIds.indexOf(e.to));
    }
    assert.equal(assigned.size, width);
    const counts = Array(endings).fill(0);
    for (const zone of assigned.values()) counts[zone]++;
    assert.deepEqual(counts, expected);
  }
});

test('crossing detector handles long diagonals, shared endpoints, skips and dynamic wildcards', () => {
  const nodes = {
    a: { layer: 1, col: 0 }, b: { layer: 1, col: 4 },
    x: { layer: 2, col: 0 }, y: { layer: 2, col: 6 },
    z: { layer: 3, col: 0 },
  };
  const edges = [{ from: 'a', to: 'y' }, { from: 'b', to: 'x' }];
  assert.equal(hasEdgeCrossing({ nodes, edges }), true);
  assert.equal(hasEdgeCrossing({ nodes, edges: [...edges.slice(0, 1), { from: 'b', to: 'y' }, { from: 'b', to: 'z' }] }), false);
  nodes.b.origin = 'wildcard';
  assert.equal(hasEdgeCrossing({ nodes, edges }), false);
});

test('rejects parameters outside chapter and replan limits', () => {
  for (const patch of [{ width: 4 }, { width: 8 }, { layers: 3 }, { layers: 21 }, { endings: 1 }, { endings: 5 }, { seed: 0.1 }])
    assert.throws(() => generateChapterSkeleton({ layers: 6, ...patch }), RangeError);
  for (const patch of [{ startCol: 10 }, { startLayer: -1 }, { remainingLayers: 2 }, { remainingLayers: 20 }, { endings: 5 }])
    assert.throws(() => generateReplanSkeleton({ startCol: 3, startLayer: 0, remainingLayers: 4, ...patch }), RangeError);
});
