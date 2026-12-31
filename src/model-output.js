import { check, copyModelObject, id as validId, object, string } from './types.js';

const trim = value => typeof value === 'string' ? value.trim() : value;

function booleans(record, keys) {
  if (!object(record)) return;
  for (const key of keys) {
    const value = trim(record[key]);
    if (value === 'true' || value === 'false') record[key] = value === 'true';
  }
}

function updates(rows, key) {
  if (object(rows)) {
    rows = Object.entries(rows).map(([id, row]) => {
      check(object(row) && (!Object.hasOwn(row, 'id') || trim(row.id) === id.trim()),
        key + '.' + id + ' 的 id 不一致或内容无效');
      return { ...row, id };
    });
  }
  if (!Array.isArray(rows)) return rows;
  const seen = new Map();
  return rows.filter((row, i) => {
    if (!string(row?.id)) return true; // Leave malformed entries to the schema validator.
    row.id = row.id.trim();
    const prior = seen.get(row.id);
    if (!prior) {
      seen.set(row.id, row);
      return true;
    }
    check(!('recap' in prior || 'entryModifier' in prior), key + ' 中移动信息重复：' + row.id);
    check(Object.keys(prior).length === Object.keys(row).length &&
      Object.keys(prior).every(k => Object.hasOwn(row, k) && prior[k] === row[k]),
      key + '[' + i + '] 的 id 重复且内容冲突：' + row.id);
    return false;
  });
}

// Openings and replans expect dictionaries. Never infer IDs from array positions.
export function writingDictionary(value, key) {
  if (!object(value) && !Array.isArray(value)) return value;
  const entries = Array.isArray(value) ? value.map(row => [row?.id, row]) : Object.entries(value);
  const result = {};
  for (const [raw, row] of entries) {
    const id = trim(raw);
    check(validId(id) && !Object.hasOwn(result, id), key + ' 编号无效或重复：' + String(raw).slice(0, 100));
    if (object(row) && Object.hasOwn(row, 'id')) {
      check(trim(row.id) === id, key + '.' + id + ' 不能改写骨架字段：id');
      row.id = id;
    }
    result[id] = row;
  }
  return result;
}

// Only normalize fresh model output. Persisted operations use the original strict replay path.
export function normalizeReply(raw, wrapper) {
  let r = copyModelObject(raw);
  if (wrapper && Object.hasOwn(r, wrapper)) {
    check(Object.keys(r).length === 1, wrapper + ' 包装与顶层字段冲突');
    r = copyModelObject(r[wrapper]);
  }
  for (const key of ['edgeId', 'target']) if (key in r) r[key] = trim(r[key]);
  booleans(r.audit, ['stage', 'goal', 'bottleneck']);
  booleans(r.coopEvent, ['progressed', 'completed']);
  if (r.flags === null) r.flags = [];
  if (Array.isArray(r.flags)) for (const flag of r.flags) {
    if (string(flag?.id)) flag.id = flag.id.trim();
    if (string(flag?.kind)) flag.kind = flag.kind.trim().toLowerCase();
  }
  for (const key of ['choices', 'details']) if (key in r) r[key] = updates(r[key], key);
  if (wrapper === 'decision' && string(r.route) && r.route.trim().toLowerCase() === 'stay') {
    r.details ??= [];
    r.choices ??= [];
    if (typeof r.recap === 'string') delete r.recap;
  }
  return r;
}

// A malformed or contradictory score is never resolved by array order.
export function inspectScores(rows, roster) {
  const allowed = new Set(roster.map(c => c.id));
  const scores = new Map(), disputed = new Set();
  if (Array.isArray(rows)) for (const row of rows) {
    const id = trim(row?.id);
    if (!allowed.has(id)) continue;
    let delta = trim(row.delta);
    if (typeof delta === 'string' && /^[+-]?(?:0|[1-9]\d*)$/.test(delta)) delta = Number(delta);
    if (!Number.isSafeInteger(delta) || delta < -15 || delta > 8 || !string(row.reason) ||
        (scores.has(id) && scores.get(id).delta !== delta)) {
      disputed.add(id);
      scores.delete(id);
    } else if (!disputed.has(id) && !scores.has(id)) {
      scores.set(id, { id, delta, reason: row.reason.trim() });
    }
  }
  return { scores, disputed, missing: !Array.isArray(rows) || (rows.length > 0 && !scores.size && !disputed.size) };
}

// Only the request knows which fields are fixed. Store the full, replayable
// verdict, and leave contradictory values for the regular validators.
export function expandDecision(board, r, { fixed, reviewReply }) {
  if (r.audit === true || (fixed && !Object.hasOwn(r, 'audit')))
    r.audit = { stage: true, goal: true, bottleneck: true };
  if (!reviewReply && !Object.hasOwn(r, 'flags')) r.flags = [];
  if (r.route !== 'wildcard' || !object(r.node) || !Array.isArray(r.links)) return;

  const layer = board.nodes[board.currentNodeId].layer + 1;
  const used = new Set([...Object.keys(board.nodes), ...board.edges.map(e => e.id), ...r.links.map(e => e?.id)]);
  let serial = 0;
  function allocate() {
    let id;
    do { id = 'wild_' + layer + '_' + ++serial; } while (used.has(id));
    used.add(id);
    return id;
  }
  const n = r.node;
  n.id ??= allocate();
  used.add(n.id);
  n.layer ??= layer;
  n.type ??= 'wildcard';
  for (const link of r.links) if (object(link)) {
    link.from ??= n.id;
    link.id ??= allocate();
  }
  // New short form writes the scene once in node. Older replies put it in details.
  if (Array.isArray(r.details) && !r.details.some(d => d?.id === n.id) && string(n.script)) {
    const { id, script, goal, foreshadowHook } = n;
    r.details.unshift({ id, script, goal, foreshadowHook });
  }
}
