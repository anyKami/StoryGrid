import { DEFAULTS, LENGTHS, NARRATIVE_MODES, normalizeLength } from './types.js';

const pace = {
  brief: '写一次互动、探索、试探或小型转折，让人物或局势有一处可感知的变化。',
  full: '写出一个场景的起因、发展和结果，带来明确的局势变化。',
  epic: '完成一个重要事件，可串联多个连续场景、自然转场。根据事件的自然周期，可跨越数小时、数日乃至数周。训练、调查、旅行、筹备等持续性活动可略写重复过程，重点描写关键进展、转折与实际后果。不强制跳时，遇到需要玩家决定的重要分岔就停下。',
  saga: '展开阶段性大事件，写出发展、转折和阶段性高潮。也可以用理解或体验的深化达到高点，不提前决定全章成败。根据事件的自然周期，一格可跨越数日、数周、数月，必要时甚至数年。修炼、求学、经营、建设、远征、养伤等长期事件可用时间蒙太奇略写重复过程，交代时间流逝和阶段成果，详写关键转折。短时事件可聚焦当下，不为凑字数强行跳时，遇到需要玩家决定的分岔就停下。',
};

export function pacing(settings, limited = false) {
  const key = normalizeLength(settings.length, settings.notes);
  if (limited) return LENGTHS[key].split(' · ')[0] + '。按本轮互动展开，不强求完成整件事。';
  return LENGTHS[key] + '。' + pace[key];
}

const emphasis = {
  interactive: '以人物、互动、选择与真实后果为中心。大幅压缩工程、机械、能量、魔法、装置构造和操作流程等专业说明。只交代理解处境和选择所需的用途、可见现象、影响与风险，原理通常一句带过或省略。',
  balanced: '兼顾人物互动与世界细节。通过行动和发现解释影响选择的规则，适度展开必要原理，避免连续讲解。',
  detailed: '允许深入呈现世界设定、专业原理和操作细节。用人物的观察、判断和试验带出限制与代价，保持互动和事件推进。',
};

function preference(settings) {
  const key = settings?.narrativeMode;
  return Object.hasOwn(NARRATIVE_MODES, key) ? key : DEFAULTS.narrativeMode;
}

export function proseGuidance(settings) {
  const mode = preference(settings);
  return [
    '【' + NARRATIVE_MODES[mode] + '可读性与叙事重心】',
    emphasis[mode],
    mode === 'interactive' && '每楼通常只引入 0–2 个值得记住的新专名，普通器物和一次性障碍无需命名。玩家明确要求深入分析或详细操作时，可按需展开技术细节。',
    '遵守原定篇幅，不靠讲原理凑字数。避免堆叠材质、方位、功能和复合术语，已知事物用简称。同一信息只完整传达一次，旁白、内心、对白和总结不复述。熟手用判断和行动表现专业能力。',
    '尊重角色智力与玩家决定权，保留重要设定、因果、线索、难度和风险。不强加暧昧、冲突、好感变化或新机关。以上只影响叙事表现，保留原有标签、变量及输出协议，尊重玩家明确的风格要求。',
  ].filter(Boolean).join('\n');
}

export function judgeGuidance(settings, phase, slots) {
  const actions = slots.includes('node_actions');
  const scenes = slots.includes('node_script') || slots.includes('endings') || phase === 'coop' || (actions && phase === 'settle');
  if (!actions && !scenes && !slots.includes('recommend')) return '';
  const mode = preference(settings);
  return [
    '叙事偏好（' + NARRATIVE_MODES[mode] + '，只用于 JSON 内剧情文本，遵守任务字段与玩家自定义要求）：' + emphasis[mode],
    '普通推进格按正文目标规划：' + pacing(settings) + '这是正文的叙事幅度，裁判 JSON 保持精简。不得按实际字数跳格、强行跳时或代替玩家跨分岔。留格闲聊与多轮羁绊按实际互动推进。',
    scenes && '把赶路、反复观察、确认等准备合进同一事件，避免拆成数格。每条路线在目标、取舍或实际后果上须有明显区别，不能只换途径或说法。',
    scenes && ['epic', 'saga'].includes(normalizeLength(settings.length, settings.notes)) &&
      '长篇每幕按所占层数安排足量事件，普通推进格各完成一件有结果的事。平行出口尽量进入不同主要事件，至少改变目标、参与者或核心处境，并产生不同得失。即使终将汇合，也不能只分先后快慢、态度或入口。',
    scenes && '每格突出一个主要事件或矛盾，围绕人物处境、事件变化、关系张力和玩家抉择。设施或魔法提供行动条件，简明写用途、障碍与风险。避免连续多格重复检查、分析、校准、解机关。探索要带来发现、互动、立场变化、意外或有意义的选择。保留关键物品、设定和必要因果。',
    actions && (phase === 'settle' || phase === 'decide') && '若任务要求 recap，简述最新处境、变化与未决问题。flags 每项只记一项新事实或变化，保留关键因果，不重复历史和操作过程。',
  ].filter(Boolean).join('\n') + '\n';
}
