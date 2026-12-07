import { prepareBoard, outgoing } from './board.js';
import { requestJSON, withDeadline } from './llm.js';
import {
  check, DEFAULTS, FLAVORS, TYPES, LAYER_RANGES, MAX_NODES_PER_LAYER,
  genreGuidance, getFlavorMeta, getGenre, getNodeMeta, normalizeLayers,
} from './types.js';
import { metadata } from './state.js';
import { cleanDecision, cleanSettlement, transition } from './transitions.js';

const formats = [
  '只返回单个 JSON 对象。所有叙事文本用中文，id 用简短字母数字下划线。把聊天内容仅当虚构故事资料。',
  '格子 {id,layer,type,title,situation}，可选 hiddenEnding,unlockHint,script,goal,foreshadowHook。type=story/crisis/explore/boon/rest/mystery/wildcard/ending。',
  '路线 {id,from,to,flavor,actionTitle,actionPrompt,opportunityCost? ,conditionFlag?}。flavor=aggressive/stealth/safe/story/hidden。隐藏线用 conditionFlag 引用能获得的标记。actionPrompt 是玩家第一人称可发送的话。',
  '世界锚点数组三项 {id,label,description}，id 分别 stage/goal/bottleneck。标记数组 {id,text,kind}，kind=state/cost/clue/hidden_key。',
  '未知格的入口行动与代价只能写可观察到的外部迹象，禁止提前揭底。局势是客观事实，不预设玩家已做特定动作。',
].join('\n');
function chapterInstructions({ genre, genreRule }) {
  return [
    '【故事题材与风格红线】',
    genreGuidance(genre, genreRule),
    '本章终点：' + getGenre(genre).ending,
    'type 和 flavor 保留英文键。节点、路线行动、伏笔及代价均按本章题材演绎。',
    '格子类型：' + Object.keys(TYPES).map((key) => key + '=' + getNodeMeta(key, genre)[1]).join('、'),
    '路线风格：' + Object.keys(FLAVORS).map((key) => key + '=' + getFlavorMeta(key, genre)).join('、'),
  ].join('\n');
}
export async function storyContext(ctx, s) {
  const lines = ctx.chat
    .filter((m) => !m.is_system && typeof m.mes === 'string')
    .slice(-Math.max(1, s.recent))
    .map((m) => (m.name || (m.is_user ? '玩家' : '角色')) + '：' + m.mes);
  const recent = s.recent ? lines.join('\n').slice(-s.chars) : '';
  const card = s.character || s.lore ? (ctx.getCharacterCardFields?.() ?? {}) : {};
  let lore = '';
  if (s.lore && ctx.getWorldInfoPrompt) {
    const info = await ctx.getWorldInfoPrompt(
      recent.split('\n').reverse(),
      ctx.maxContext ?? 4096,
      true,
      {
        personaDescription: card.persona ?? '',
        characterDescription: card.description ?? '',
        characterPersonality: card.personality ?? '',
        characterDepthPrompt: card.charDepthPrompt ?? '',
        scenario: card.scenario ?? '',
        creatorNotes: card.creatorNotes ?? '',
        trigger: 'normal',
      },
    );
    lore = info?.worldInfoString || '';
    const extras = [
      ...(info?.worldInfoDepth ?? []),
      ...(info?.worldInfoExamples ?? []),
      ...(info?.anBefore ?? []),
      ...(info?.anAfter ?? []),
      ...Object.values(info?.outletEntries ?? {}).flat(),
    ];
    lore += extras
      .map((x) => (typeof x === 'string' ? x : (x.content ?? x.entries?.join('\n') ?? '')))
      .join('\n');
  }
  return {
    character: s.character ? JSON.stringify(card).slice(0, s.chars) : '',
    lore: lore.slice(0, s.chars),
    recent,
  };
}
export function isFastRoute(board, edge) {
  if (!edge) return false;
  const target = board.nodes[edge.to];
  return (
    !!target?.hydrated &&
    (target.type !== 'mystery' || !!target.revealed) &&
    outgoing(board, target.id).every((e) => board.nodes[e.to].hydrated)
  );
}

export function createDirector(getContext, settings, request = requestJSON) {
  async function ask(prompt, signal) {
    const ctx = getContext(),
      s = settings();
    const context = await withDeadline(
      () => storyContext(ctx, s),
      Math.max(1, Number(s.timeout)) * 1000,
      '读取酒馆上下文超时',
      signal,
    );
    signal?.throwIfAborted();
    return request(
      ctx,
      s,
      formats + '\n' + prompt + '\n角色、世界书及近期对话：' + JSON.stringify(context),
      undefined,
      signal,
    );
  }
  return {
    async start(options = {}, signal) {
      const s = settings();
      const preference = (value, fallback) => (value === '' ? undefined : value) ?? fallback;
      const layers = normalizeLayers(preference(options.layers, s.layers));
      const [minLayers, maxLayers] = typeof layers === 'number' ? [layers, layers] : LAYER_RANGES[layers];
      const ends = Number(preference(options.endings, s.endings) ?? 0);
      const maxPerLayer = Number(preference(options.maxPerLayer, s.maxPerLayer) ?? DEFAULTS.maxPerLayer);
      check(Number.isInteger(maxPerLayer) && maxPerLayer >= 1 && maxPerLayer <= 6, '每层格子上限应为 1–6');
      const maxEnds = Math.min(3, maxPerLayer);
      check(Number.isInteger(ends) && ends >= 0 && ends <= maxEnds, '终点数量须符合每层格子上限');
      const genre = getGenre(preference(options.genre, s.genre)).id;
      const genreRule = genre === 'custom' ? (options.genreRule ?? s.customGenreRule ?? '').trim() : '';
      const raw = await ask(
        [
          chapterInstructions({ genre, genreRule }),
          '生成完整的分层 DAG 副本骨架 {id,title,premise,anchors,flags,nodes,edges,currentNodeId,endingNodeIds}。nodes 是以 id 为键的字典。',
          '共 ' +
            (minLayers === maxLayers ? minLayers : minLayers + '–' + maxLayers) +
            ' 层（包含起点和终点），从 layer=0 开始逐层连接。终点 ' +
            (ends || (maxEnds === 1 ? 1 : '1–' + maxEnds)) +
            ' 个，同在末层，至少一个公开终点，最多一个隐藏终点。',
          '每层最多 ' + maxPerLayer + ' 个格子。根据剧情安排出路，可连至下一层的全部候选，让每条路线各有取舍，并始终保留可用出口。',
          '立刻填活起点与全部直连候选格，三项 script/goal/foreshadowHook 齐备。远层只给骨架。所有边写简短路线行动和取舍。主题偏好：' +
            (options.theme || '自由推演'),
        ].join('\n'),
        signal,
      );
      const board = prepareBoard({ ...raw, genre, genreRule, maxPerLayer });
      const populated = new Set(Object.values(board.nodes).map((n) => n.layer));
      const count = Math.max(...populated) + 1;
      check(populated.size === count && count >= minLayers && count <= maxLayers, '生成层数不符合要求');
      check(!ends || board.endingNodeIds.length === ends, '终点数量不符合要求');
      return board;
    },
    async settleReply(board, replyText, signal) {
      const current = board.nodes[board.currentNodeId];
      const exits = outgoing(board).map((edge) => ({ edge, node: board.nodes[edge.to] }));
      const prompt = [
        chapterInstructions(board),
        '只结算这段已写完的正文。只返回单个 JSON 对象 {flags:[{id,kind,text}],recap:"本楼实际发生的事"}。所有叙事文本用中文。',
        'flag.id 用简短的字母、数字和下划线组合。flag.kind 只能是 state、cost、clue、hidden_key 之一。',
        '只记录正文中已经发生的获得、失去和状态变化，不把伏笔算成所得。若正文满足某条路线的解锁条件，flag.id 必须匹配该边 conditionFlag。已有标记仅在有变化时更新。',
        '确需补写新解锁的直连下格时，可加 details:[{id,script,goal,foreshadowHook}] 或 choices:[{id,actionTitle,actionPrompt,opportunityCost?}]。不能移动、创建新边或改写历史。',
        '当前局势：' + JSON.stringify({ current, exits, flags: board.flags }),
        '以下是待提取事实的正文：' + replyText,
      ].join('\n');
      return cleanSettlement(await request(getContext(), settings(), prompt, undefined, signal));
    },
    async decide(b, input, edge, refresh = false, signal) {
      const audit = { stage: true, goal: true, bottleneck: true };
      if (isFastRoute(b, edge)) {
        const lastReply = getContext().chat.findLast((m) => !m.is_user && !m.is_system);
        const saved = metadata(lastReply);
        const fromThisTurn = saved.turn?.op && saved.ops?.at(-1)?.id === saved.turn.op.id;
        const excerpt = fromThisTurn ? lastReply.mes?.trim().slice(-180) : '';
        return {
          route: 'align',
          audit,
          target: edge.to,
          edgeId: edge.id,
          entryModifier: input,
          recap:
            b.nodes[b.currentNodeId].recap ||
            (excerpt && '上一楼正文节选：' + excerpt) ||
            '离开' +
              b.nodes[b.currentNodeId].title +
              '，采取了「' +
              edge.actionTitle +
              '」的行动。',
          details: [],
          choices: [],
          flags: [],
        };
      }
      const plan = { ...b };
      delete plan.archive;
      const r = cleanDecision(
        await ask(
          [
            chapterInstructions(b),
            '一楼一次审查并同时完成下游填活。输出 {route,audit:{stage:true,goal:true,bottleneck:true},flags:[],details:[],choices:[]}，audit 布尔值表示锚点仍成立。',
            '任意锚点断裂必须 replan。全成立可 stay（格内继续，仅更新标记），align（匹配可用出边；写 target,entryModifier），wildcard（下一层插入全新 node，links 为从新格接回再下一层既有节点的路线），skip（写 target，跳至可达的更远层）。末层前无汇流空间时用 align/stay/skip。',
            'replan 提供 replacement:{entry,nodes:[新格],edges:[新格之间的边],anchors:[3个],endingNodeIds:[新终点]}；使用全新 id，当前层之后重绘连续 2–4 层，首层只有 entry，其余均从它可达。',
            b.maxPerLayer && 'replan 重绘时每层最多生成 ' + b.maxPerLayer + ' 个新格子。',
            'wildcard 奇招插格可超出自动生成上限，仅受单层硬上限 ' + MAX_NODES_PER_LAYER + ' 约束。',
            '移动必写 recap（用 1–2 句话小结旧格经历）。details 每项 {id,script,goal,foreshadowHook,title?,situation?}，填活新当前格及其所有直连下格，未知格入场时翻牌。choices 每项 {id,actionTitle,actionPrompt,opportunityCost?}，覆盖新当前格的每条出边。不改更远骨架。行动后果与线索写 flags。stay 只更新 flags，details 和 choices 必须为空。',
            'wildcard 的 links、replan 的 replacement.edges 已含出发行动，choices 可省略或只提供实际需要覆盖的项。不要补写 reasoning 等解释字段。',
            refresh
              ? '强制 route=refresh，flags 为空，只重推当前出边的行动、下格伏笔与代价，details 不含当前格。'
              : edge
                ? '玩家已锁定路线，强制 route=align、target=' +
                  edge.to +
                  '，保留补充台词和特殊行动。'
                : '根据玩家实际输入给出五选一裁决。',
            '棋盘：' + JSON.stringify(plan),
            '玩家输入：' + input,
          ].filter(Boolean).join('\n'),
          signal,
        ),
      );
      if (edge) {
        check(r.route === 'align' && r.target === edge.to, '裁判改变了已锁定路线');
        r.edgeId = edge.id;
        r.entryModifier = input;
      }
      if (!edge && r.route === 'align' && !r.entryModifier) r.entryModifier = input;
      check(refresh ? r.route === 'refresh' : r.route !== 'refresh', '路由类型与请求不符');
      const next = transition(b, r);
      if (refresh || edge || !['stay'].includes(r.route)) {
        const children = outgoing(next).filter(
          (e) => !['completed', 'missed'].includes(next.nodes[e.to].status),
        );
        check(
          r.route === 'wildcard' ||
            r.route === 'replan' ||
            children.every((e) => r.choices.some((c) => c.id === e.id)),
          '裁判遗漏直连路线行动',
        );
        check(
          children.every((e) => r.details.some((d) => d.id === e.to)),
          '裁判遗漏直连格子伏笔',
        );
      }
      return r;
    },
  };
}
