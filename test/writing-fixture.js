import { detail, fixture } from './fixture.js';

export function promptSkeleton(prompt, label = '开局骨架：') {
  return JSON.parse(prompt.split('\n').find((s) => s.startsWith(label)).slice(label.length));
}

export function writeSkeleton(map, opening = true) {
  const exits = map.edges.filter((e) => e.from === map.currentNodeId);
  const near = new Set(exits.map((e) => e.to));
  const nodes = {}, choices = {};
  for (const n of map.nodes) {
    if (near.has(n.id) || (opening && n.id === map.currentNodeId)) {
      const { id, ...text } = detail(n.id);
      nodes[id] = text;
    } else if (n.type === 'ending') {
      nodes[n.id] = { title: '终点' + n.col, situation: '海灯照亮航路。' };
      if (n.hiddenEnding) nodes[n.id].unlockHint = '留意失踪的信使。';
    }
  }
  for (const e of exits) choices[e.id] = {
    flavor: 'safe', actionTitle: '潮路' + e.to, actionPrompt: '我趁退潮前行。', opportunityCost: '渡船不会等候。',
  };
  return { ...opening && { title: '雾港', premise: '海灯熄灭了。' }, anchors: fixture().anchors, nodes, choices };
}

export const chapterAnswer = (prompt) => writeSkeleton(promptSkeleton(prompt));
