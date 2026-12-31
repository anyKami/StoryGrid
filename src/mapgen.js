// Mulberry32. All random choices for one skeleton share this local stream.
function randomSource(seed) {
  if (seed === undefined) return Math.random;
  if (!Number.isSafeInteger(seed)) throw new RangeError('seed must be an integer');
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (items, random) => items[Math.floor(random() * items.length)];
const columns = (width) => Array.from({ length: width }, (_, i) => i);

function integerIn(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new RangeError(label + ' must be in ' + min + '..' + max);
}

function crosses(from, to, otherFrom, otherTo) {
  return (from - otherFrom) * (to - otherTo) < 0;
}

export function hasEdgeCrossing({ nodes, edges }) {
  const bands = new Map();
  for (const edge of edges) {
    const from = nodes[edge.from], to = nodes[edge.to];
    if (from.origin === 'wildcard' || to.origin === 'wildcard' || to.origin === 'echo' || to.layer !== from.layer + 1)
      continue;
    if (!bands.has(from.layer)) bands.set(from.layer, []);
    const band = bands.get(from.layer);
    if (band.some(([left, right]) => crosses(from.col, to.col, left, right))) return true;
    band.push([from.col, to.col]);
  }
  return false;
}

function nearestEnding(col, endCols, width) {
  // Break ties outward from the center, keeping the center column on the left.
  let best = 0;
  for (let i = 1; i < endCols.length; i++) {
    const distance = Math.abs(col - endCols[i]), previous = Math.abs(col - endCols[best]);
    if (distance < previous || (distance === previous && col > (width - 1) / 2)) best = i;
  }
  return best;
}

const pacingTypes = ['crisis', 'story', 'rest', 'explore', 'boon', 'mystery'];
const noRepeat = new Set(['rest', 'boon', 'mystery']);

function assignTypes(row, links, first, penultimate, random) {
  // A left-to-right pass can see every earlier sibling. For interior layers
  // at most the previous two columns can share a parent with this child.
  const usedByParent = new Map();
  for (const node of row) {
    const parents = links.filter(link => link.to === node).map(link => link.from);
    let choices = pacingTypes.filter(type =>
      !(first && type === 'rest') &&
      !(noRepeat.has(type) && parents.some(parent => parent.type === type)));
    const distinct = choices.filter(type =>
      parents.every(parent => !usedByParent.get(parent)?.has(type)));
    if (distinct.length) choices = distinct;
    if (penultimate) {
      const dramatic = choices.filter(type => ['crisis', 'story', 'rest'].includes(type));
      if (dramatic.length) choices = dramatic;
    }
    node.type = pick(choices, random);
    for (const parent of parents) {
      if (!usedByParent.has(parent)) usedByParent.set(parent, new Set());
      usedByParent.get(parent).add(node.type);
    }
  }
}

// Displayed layers include the start at 1, while node.layer is zero-based.
export function coopCandidates(nodes, layers) {
  const cutoff = Math.floor(layers / 2);
  return Object.values(nodes).filter(n => n.layer > 0 && n.layer < cutoff);
}

export function createCoopEvent(slot, status = 'pending') {
  const { characterId, characterName, targetRank, capsuleId, totalTurns, capsule } = slot;
  if (![2, 3].includes(totalTurns) || capsule?.beatPlan?.length !== totalTurns)
    throw new Error('羁绊格的胶囊与演出轮数不符');
  return {
    characterId, characterName, targetRank, capsuleId, totalTurns, capsule: structuredClone(capsule),
    turnsPlayed: 0, stage: 'opening', status, boonHint: capsule.boonIdea,
    requiresRelationship: capsule.requiresRelationship, confirmedRelationship: '', playerResponded: false,
  };
}

function placeCoopSlots(nodes, edges, slots, layers, random) {
  if (!Array.isArray(slots)) throw new TypeError('羁绊格列表无效');
  if (!slots.length) return;
  const available = coopCandidates(nodes, layers);
  if (slots.length > available.length)
    throw new RangeError('本章前半程只有 ' + available.length + ' 个可用羁绊格位，请减少人数或增加层数');
  if (new Set(slots.map(s => s.characterId)).size !== slots.length)
    throw new Error('本章编入的羁绊角色重复');
  const exits = new Map();
  for (const edge of edges) {
    if (!edge.conditionFlag) exits.set(edge.from, (exits.get(edge.from) ?? 0) + 1);
  }
  const counts = new Map();
  for (const n of available) counts.set(n.layer, (counts.get(n.layer) ?? 0) + 1);
  for (const slot of slots) {
    // Reserve one ordinary choice in each layer whenever total capacity permits.
    const alternatives = available.filter(n => counts.get(n.layer) > 1);
    const pool = alternatives.length ? alternatives : available;
    const forks = pool.filter(n => exits.get(n.id) > 1);
    const node = pick(forks.length ? forks : pool, random);
    available.splice(available.indexOf(node), 1);
    counts.set(node.layer, counts.get(node.layer) - 1);
    node.type = 'coop';
    node.coop = createCoopEvent(slot);
  }
}

function generate({ startLayer, startCol, startType, layers, width, endings, includeHidden, seed, replan, coopSlots = [] }) {
  integerIn(width, 5, 7, 'width');
  const random = randomSource(seed);
  if (endings === 0) endings = pick([2, 3, 4], random);
  integerIn(endings, 2, 4, 'endings');
  const cols = columns(width);
  const endCols = columns(endings).map(i => Math.round(i * (width - 1) / (endings - 1)));
  const owner = cols.map(col => nearestEnding(col, endCols, width));
  const hidden = new Set(endings >= 3 && includeHidden ? [pick([0, endings - 1], random)] : []);
  const backup = new Map([...hidden].map(zone => [zone, zone === 0 ? 1 : zone - 1]));
  const gates = new Map([...backup].map(([zone, publicZone]) => {
    const territory = cols.filter(col => owner[col] === zone);
    return [zone, zone < publicZone ? territory.at(-1) : territory[0]];
  }));

  // A hidden territory funnels into one gate so its two final edges cannot
  // cross each other. Start the funnel early enough even on a four-layer map.
  function canReachGate(col, steps) {
    return !gates.has(owner[col]) || Math.abs(col - gates.get(owner[col])) <= steps;
  }
  const entryCols = cols.filter(col => canReachGate(col, layers - 3));
  const prefix = replan ? 'r' + startLayer + '_' : 'n';
  const nodes = {}, edges = [];
  function addNode(layer, col, type) {
    const id = prefix + (startLayer + layer) + '_' + col;
    return nodes[id] ??= { id, layer: startLayer + layer, col, type };
  }
  function connect(from, to) {
    edges.push({
      id: from.id + '-' + to.id, from: from.id, to: to.id,
      ...(to.hiddenEnding ? { conditionFlag: 'hidden_key_' + to.col } : {}),
    });
  }
  const root = addNode(0, startCol, startType);
  const endpoints = endCols.map((col, index) => {
    const end = addNode(layers - 1, col, 'ending');
    if (hidden.has(index)) end.hiddenEnding = true;
    return end;
  });

  // One walker stays inside each territory from the start, so every ending
  // survives even if all roaming walkers converge or switch lanes.
  const walkers = endCols.map((_, zone) => ({
    col: pick(entryCols.filter(col => owner[col] === zone), random), zone,
  }));
  const entries = walkers.map(walker => walker.col);
  const entryCount = replan ? endings : Math.min(entryCols.length, Math.max(endings, pick([3, 4, 5], random)));
  while (entries.length < entryCount) {
    const col = pick(entryCols.filter(col => !entries.includes(col)), random);
    entries.push(col);
    walkers.push({ col });
  }
  while (walkers.length < width + 2) walkers.push({ col: pick(entries, random) });

  let row = entries.sort((a, b) => a - b).map(col => addNode(1, col, 'story'));
  row.forEach(node => connect(root, node));
  assignTypes(row, row.map(to => ({ from: root, to })), true, false, random);
  const splitLayer = Math.max(2, Math.floor((layers - 2) * 0.6));
  for (let layer = 1; layer < layers - 2; layer++) {
    const links = [];
    const penultimate = layer + 1 === layers - 2;
    for (const walker of walkers) {
      const col = walker.col;
      const zone = walker.zone ?? (layer >= splitLayer ? owner[col] : undefined);
      const candidates = [col - 1, col, col + 1].filter(next =>
        next >= 0 && next < width &&
        (zone === undefined || owner[next] === zone) &&
        canReachGate(next, layers - 3 - layer) &&
        links.every(({ from, to }) => !crosses(col, next, from.col, to.col)));
      const next = pick(candidates, random);
      const from = nodes[prefix + (startLayer + layer) + '_' + col];
      const to = addNode(layer + 1, next, 'story');
      if (!links.some(link => link.from === from && link.to === to)) {
        links.push({ from, to });
        connect(from, to);
      }
      walker.col = next;
    }
    row = [...new Set(links.map(link => link.to))].sort((a, b) => a.col - b.col);
    assignTypes(row, links, false, penultimate, random);
  }
  for (const node of row) {
    const zone = owner[node.col];
    connect(node, endpoints[zone]);
    if (backup.has(zone)) connect(node, endpoints[backup.get(zone)]);
  }
  placeCoopSlots(nodes, edges, coopSlots, layers, random);
  return { nodes, edges, currentNodeId: root.id, endingNodeIds: endpoints.map(n => n.id), maxPerLayer: width };
}

export function generateChapterSkeleton({ layers, width = 5, endings = 0, includeHidden = false, seed, coopSlots = [] }) {
  integerIn(layers, 4, 20, 'layers');
  return generate({
    startLayer: 0, startCol: Math.floor((width - 1) / 2), startType: 'story',
    layers, width, endings, includeHidden, seed, replan: false, coopSlots,
  });
}

export function generateReplanSkeleton({ startLayer, startCol, startType = 'story', remainingLayers, width = 5, endings = 0, includeHidden = false, seed }) {
  integerIn(startLayer, 0, Number.MAX_SAFE_INTEGER - 19, 'startLayer');
  integerIn(startCol, 0, 9, 'startCol');
  integerIn(remainingLayers, 3, 19, 'remainingLayers');
  return generate({
    startLayer, startCol, startType, layers: remainingLayers + 1,
    width, endings, includeHidden, seed, replan: true,
  });
}
