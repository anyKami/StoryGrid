import { addEndingGoals, itemCount, makeBook } from './achievements.js';
import { coopInProgress, outgoing, validateBoardGraph } from './board.js';
import { echoSummary, excerpt } from './echoes.js';
import { MAX_NODES_PER_LAYER, string } from './types.js';

function routeKind(board) {
  if (board?.status !== 'active' || board.standaloneCoop) return;
  const node = board.nodes[board.currentNodeId];
  if (coopInProgress(node)) return;
  const remaining = board.nodes[board.endingNodeIds[0]].layer - node.layer;
  if (remaining > 1) return 'branch';
  if (remaining === 1 && board.endingNodeIds.length < 5) return 'ending';
}

// Keep the proof window compact even after many turns in a single scene.
function chapterProof(facts) {
  const layers = new Map();
  for (const row of facts.values()) {
    const part = layers.get(row.layer) ?? [];
    part.push(row.floor + '楼 ' + row.recap.slice(0, 60));
    layers.set(row.layer, part);
  }
  return [...layers.values()].map(group => group.slice(-2).join(' / ')).join('\n').slice(-1600);
}

export function echoReview(item, board, facts) {
  if (!item) return '';
  const kind = routeKind(board);
  const joins = kind === 'branch' ? publicJoins(board) : [];
  return [
    '【核对本楼回响】仅此一条往事：' + echoSummary(item),
    '仅当本楼正文确有知情人带来新信息、行动或意义，才返回 echo:{level,quote,change}。level 为 feeling（情感）、plot（改变解法）、fate（改变去向），quote 连续摘录本楼正文4–96字，change 写新增事实。单纯复述、忽略或尚未发生可写 echo:null。不要再把同一变化写进 memories。',
    (kind === 'ending' || joins.length) && '命运回响优先使用相符的原路线和原解锁条件。只有旧事直接促成本楼新行动、条件仍有效且玩家尚能选择，才可另给 echo.exit:{kind,cause,ready,canAct:true,title,situation,script,goal,foreshadowHook,actionTitle,actionPrompt}。cause 写人物动机及因果，ready 另摘本楼已具备现实条件的原句，勿与 quote 重叠。暗示、意愿、失效机会均不算。行动只写玩家能做的事，不剧透、不预判选择或成败。',
    joins.length && 'kind 写 branch，在下一层新增一条支路。join 选能合理接回的下游格编号，另给 joinTitle、joinPrompt 写回归行动。无合适去向时不加支路。可接回格：' +
      JSON.stringify(joins.map(n => [n.id, n.type === 'mystery' && !n.revealed ? '未知' : n.title])),
    kind === 'ending' && '只有事件分量足以改变本章收场方式、确有独立去向与取舍时，kind 写 ending。exit.goals 恰好 ' + itemCount(board) +
      ' 项 {name,goal,level,floor,quote}，首项是尚未达成的终局核心，其他是独立成果，不剧透。level 0未完成、1部分、2完成。有分须摘录本章已有的实际成果及楼号，本楼另有已完成的准备可用 floor:0 和正文原句。各项用独立引文，不重复计分，不计旧约、意图、接应机会或解锁本身，失效成果不计。仅供核对的本章记录：\n' + chapterProof(facts),
  ].filter(Boolean).join('\n');
}

// Compare new proposals before recording them. Offsets are local to the source
// text, so repeating a name in two distinct sentences is not a shared excerpt.
const proofKey = text => text.replace(/[\s\p{P}]/gu, '');
function evidence(quote, body) {
  if (!quote) return;
  const key = proofKey(quote);
  const start = body ? body.indexOf(quote) : 0;
  if (key) return { key, quote, body, start, end:start + quote.length };
}

function overlapsProof(a, b) {
  if (!a || !b) return false;
  if (a.key.includes(b.key) || b.key.includes(a.key)) return true;
  if (!a.body || a.body !== b.body) return false;
  const shared = a.body.slice(Math.max(a.start, b.start), Math.min(a.end, b.end));
  if (proofKey(shared).length < Math.max(3, Math.min(a.key.length, b.key.length) / 2)) return false;
  // Repeating the entire shared passage is still one proof. Either excerpt
  // may also occur independently elsewhere in the same source.
  const joined = a.body.slice(Math.min(a.start, b.start), Math.max(a.end, b.end));
  return !a.body.split(joined).some(part => part.includes(a.quote) || part.includes(b.quote));
}

function decline(review, reason) {
  if (review) review.exit = reason;
}

function verifiedExit(raw, board, facts, text, quote, item, review) {
  if (!raw) return;
  if (!board) return decline(review, '章间没有可新增出口的棋盘');
  const kind = routeKind(board);
  if (!kind || raw.kind !== kind) return decline(review, '当前格不支持这种出口');
  if (raw.canAct !== true) return decline(review, '尚无可选行动');
  const ready = excerpt(raw.ready, text);
  const action = evidence(quote, text), condition = evidence(ready, text);
  if (!action || !condition) return decline(review, '缺少可核对的本楼引文');
  if (overlapsProof(action, condition)) return decline(review, '回响和行动条件的引文重叠');
  const fields = ['cause','title','situation','script','goal','foreshadowHook','actionTitle','actionPrompt'];
  if (kind === 'branch') fields.push('joinTitle','joinPrompt');
  if (!fields.every(k => string(raw[k]))) return decline(review, '出口的行动或场景信息不完整');
  const exit = { kind, ready };
  for (const key of fields) exit[key] = raw[key].trim().slice(0, 240);
  if (kind === 'branch') {
    const joins = publicJoins(board);
    const target = raw.join ?? (joins.length === 1 && joins[0].id);
    if (!joins.some(n => n.id === target)) return decline(review, '支路无法接回可达的公开路线');
    exit.join = target;
  } else {
    if (!Array.isArray(raw.goals) || raw.goals.length !== itemCount(board) ||
        raw.goals.some(g => !string(g?.name) || !string(g.goal))) return decline(review, '终点目标不完整');
    const byFloor = new Map([...facts.values()].map(row => [row.floor, row]));
    const excluded = [action, condition, evidence(item.quote), evidence(item.fact)];
    exit.goals = raw.goals.map((g,i) => {
      const goal = { name:g.name.slice(0,24), goal:g.goal.slice(0,120) };
      if (!i || ![1,2].includes(g?.level)) return goal;
      const source = byFloor.get(g.floor);
      const body = g.floor === 0 ? text : excerpt(g.quote, source?.text) ? source.text : source?.recap;
      const proof = excerpt(g.quote, body);
      const span = evidence(proof, body);
      if (span && !excluded.some(piece => overlapsProof(span, piece))) {
        excluded.push(span);
        Object.assign(goal, { quote:proof, source:source?.id ?? 'now', level:g.level });
      }
      return goal;
    });
  }
  return exit;
}

export function verifyEcho(raw, item, board, facts, text, review) {
  if (!item || !string(raw?.change) || !['feeling','plot','fate'].includes(raw.level)) {
    if (raw?.exit) decline(review, '没有有效的回响进展');
    return;
  }
  const quote = excerpt(raw.quote, text);
  const change = raw.change.trim().slice(0, 100);
  if (!quote || quote === item.last?.quote || change === item.last?.change || change === item.fact) {
    if (raw.exit) decline(review, '缺少本楼引文或重复了已有进展');
    return;
  }
  if (raw.exit && raw.level !== 'fate') decline(review, '仅命运回响可新增路线');
  const exit = raw.level === 'fate' && verifiedExit(raw.exit, board, facts, text, quote, item, review);
  return { id:item.id, level:raw.level, quote, change, ...(exit && {exit}) };
}

function publicJoins(board) {
  const targets = new Set();
  for (const edge of outgoing(board)) {
    for (const link of outgoing(board, edge.to)) {
      const node = board.nodes[link.to];
      if (!link.locked && !link.conditionFlag && !node.hiddenEnding && node.status !== 'missed' &&
          !edge.locked && !edge.conditionFlag && board.nodes[edge.to].status !== 'missed') targets.add(node);
    }
  }
  return [...targets];
}

// An optional exit is additive. Validate a tentative graph before touching the
// settled board. No wildcard travel, movement, or outcome is recorded here.
export function offerEchoExit(board, echo, facts, floor, review) {
  const exit = echo?.exit;
  if (!exit || exit.kind !== routeKind(board)) return decline(review, '结算后的现场不支持该出口');
  const from = board.nodes[board.currentNodeId], layer = from.layer + 1;
  const ending = exit.kind === 'ending';
  const join = !ending && publicJoins(board).find(n => n.id === exit.join);
  if (!ending && !join) return decline(review, '支路无法接回可达的公开路线');
  const peers = Object.values(board.nodes).filter(n => n.layer === layer);
  const space = ending ? board.maxPerLayer : MAX_NODES_PER_LAYER;
  const cols = Array.from({length:space}, (_,i) => i).filter(i => !peers.some(n => n.col === i));
  if (!cols.length) return decline(review, '下一层已无空位');
  if (outgoing(board).some(e => e.actionPrompt === exit.actionPrompt ||
      board.nodes[e.to].title === exit.title)) return decline(review, '与现有路线的行动或名称重复');
  const col = cols.sort((a,b) => Math.abs(a-from.col)-Math.abs(b-from.col))[0];
  const id = 'echo_' + board.replanCount + '_' + layer + '_' + col;
  if (board.nodes[id] || board.achievements?.items.some(row => row.end === id)) return decline(review, '出口编号已占用');
  const { title,situation,script,goal,foreshadowHook,actionTitle,actionPrompt } = exit;
  const node = { id,layer,col,title,situation,script,goal,foreshadowHook,hydrated:true,status:'available',
    type:ending ? 'ending' : 'wildcard', origin:ending ? 'echo' : 'wildcard' };
  const edges = [...board.edges, {id:id+'_in',from:from.id,to:id,flavor:'story',actionTitle,actionPrompt}];
  if (join) edges.push({id:id+'_out',from:id,to:join.id,flavor:'story',
    actionTitle:exit.joinTitle, actionPrompt:exit.joinPrompt});
  const trial = { ...board, nodes:{...board.nodes,[id]:node}, edges };
  if (ending) trial.endingNodeIds = [...board.endingNodeIds,id];
  try { validateBoardGraph(trial); } catch { return decline(review, '新增出口未通过棋盘连通性或布局检查'); }
  if (ending) {
    const book = makeBook({nodes:trial.nodes,endingNodeIds:[id]}, {[id]:{achievements:exit.goals}});
    if (!book.items.length) return decline(review, '终点目标的名称或内容重复');
    board.achievements ??= {items:[],bonuses:[],log:[]};
    addEndingGoals(board.achievements, book.items, exit.goals, facts, {floor,layer,node:from.id});
    board.endingNodeIds = trial.endingNodeIds;
  }
  board.nodes = trial.nodes;
  board.edges = edges;
}
