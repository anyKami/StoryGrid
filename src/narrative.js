import { DEFAULTS, NARRATIVE_MODES } from './types.js';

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
    mode === 'interactive' && '技术说明原则上不超过正文的 10%，每楼通常只引入 0–2 个值得记住的新专名，普通器物和一次性障碍无需命名。仅在玩家明确要求深入分析或详细操作时展开技术细节。',
    '遵守原定篇幅，不靠讲原理凑字数。避免堆叠材质、方位、功能和复合术语，已知事物用简称。同一信息只完整传达一次，旁白、内心、对白和总结不复述。熟手用判断和行动表现专业能力。',
    '多写交流、试探、分歧、默契、顾虑与真实反应。合作写信任与配合，探索写发现与未知感，险境写节奏、临场判断与取舍。环境只选少量鲜明细节。',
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
    scenes && '每格突出一个主要事件或矛盾，围绕人物处境、事件变化、关系张力和玩家抉择。设施或魔法提供行动条件，简明写用途、障碍与风险。避免连续多格重复检查、分析、校准、解机关。探索要带来发现、互动、立场变化、意外或有意义的选择。保留关键物品、设定和必要因果。',
    actions && '行动像玩家自然输入。actionPrompt 用第一人称口语和简称，通常 30–70 个汉字，复杂行动可适当放宽。突出意图、关键做法、合作对象和必要取舍，避免逐步工程操作和冗长方位修饰。用目的、态度、风险、人物关系和实际后果区分路线。opportunityCost 直说可能失去什么、引起什么麻烦或影响谁。',
    actions && (phase === 'settle' || phase === 'decide') && '若任务要求 recap，简述最新处境、变化与未决问题。flags 每项只记一项新事实或变化，保留关键因果，不重复历史和操作过程。',
  ].filter(Boolean).join('\n') + '\n';
}
