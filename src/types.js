export const TYPES = {
  story: ['💬', '剧情格', '#9784b8', '聚焦人物交锋、核心信息揭露与立场碰撞，让主线产生明确变化。'],
  crisis: ['⚔️', '危机格', '#d47c72', '展现真实危险与敌方压迫力，充分展开冲突，化险须有代价。'],
  explore: [
    '🔍',
    '探索格',
    '#79a1c7',
    '用环境细节推动搜查与异常发现，至少给出一项可利用的新情报或互动点。',
  ],
  boon: ['🎁', '奇遇格', '#d5ab67', '呈现意外收获、盟友、道具或捷径，给出清晰回报和相称的权衡。'],
  rest: ['⛺', '休整格', '#80aa91', '放慢节奏，写队友互动、情绪消化与状态整备，禁止空降战斗。'],
  mystery: ['❓', '未知格', '#a593bb', '随入场线索逐步揭示真实局面，兑现悬念。'],
  wildcard: ['⚡', '奇招格', '#c79859', '尊重并放大玩家的创意破局方式，让行动产生可信的后果。'],
  coop: ['💎', '羁绊格', '#d484a6', '让角色按自己的动机行事，用玩家能察觉的细节表现关系变化，保留尚未解决的分歧。'],
  ending: ['👑', '终点格', '#caac60', '回收探索中的发现与伏笔，说明尝试改变了什么，哪些地方仍然无法抵达。'],
};
export const OUTCOMES = {
  complete: ['🌟', '完满收束'],
  bittersweet: ['⚖️', '带憾收束'],
  turbulent: ['🔥', '险变收束'],
};
export function getOutcomeMeta(tone) {
  return Object.hasOwn(OUTCOMES, tone) ? OUTCOMES[tone] : undefined;
}

export const FLAVORS = {
  aggressive: '强攻',
  stealth: '潜行',
  safe: '稳妥',
  story: '剧情',
  hidden: '隐藏',
};
export const genrePrinciple = '题材名只提示创作方向。事件从当前处境、人物动机、世界观和玩家选择中生长。场所、演出、比赛、组织或固定活动须有剧情铺垫或玩家指定，不因题材名凭空安排。';
const chapterEnding = '👑 终点格只负责当前章节的阶段收束，为后续新章节留出空间。高潮是张力或体验的高点，与成败无关。终点只决定走向，隐藏终点也可能失败。按实际行动、代价、伏笔和世界状态兑现得失，轻重贴合题材，不保送成功、不强造失败。';

// Dynamic nodes supply an icon, a name and a director instruction. Colors and
// the three shared landmarks always come from the stable protocol in TYPES.
export const GENRES = {
  adventure: {
    id: 'adventure', name: '🗡️ 冒险探索',
    rhythm: ['抓住冒险契机', '探索可走的路', '从发现中重估方向', '尝试突破关键阻碍', '面对冒险留下的后果'],
    rule: '围绕冒险探索、潜行侦查与险境对抗展开，让发现与抉择带来真实后果。',
    nodes: {}, flavors: FLAVORS, ending: TYPES.ending[3],
  },
  romance: {
    id: 'romance', name: '💕 情感恋爱',
    rhythm: ['从当下相处看见彼此', '回应吸引或迟疑', '重新理解对方', '面对关键的情感选择', '看清关系落在何处'],
    rule: '聚焦暧昧拉扯、误会、吃醋、观念分歧、现实小阻力与真诚和解。严禁无端加入暴力血斗、强行黑化或脱离当前世界观的突兀元素。',
    nodes: {
      story: ['💞', '升温格', '写一次关键交心、关系推进或态度转变，让两人的距离产生实质变化。'],
      crisis: ['💔', '摩擦格', '展开误会、吃醋、观念碰撞、冷战或现实阻力，写足情绪拉扯。缓和须有真诚回应，严禁无端暴力冲突。'],
      explore: ['💌', '试探格', '借生活细节、闲聊或旧物摸清对方心意与顾虑，至少揭示一项新的情感信息。'],
      boon: ['✨', '心动格', '写意外独处、浪漫偶遇或贴心惊喜，让好感升温有迹可循。'],
      rest: ['☕', '甜蜜格', '放慢节奏，展开轻松约会、日常拌嘴、温柔陪伴或情绪安抚，禁止空降狗血矛盾。'],
    },
    flavors: { aggressive: '直球', stealth: '婉转', safe: '温柔', story: '顺势', hidden: '隐藏' },
    ending: '回收情感伏笔和未说完的话，按彼此的回应落定关系，允许亲近、疏远或未明。玩家未主动推进时，严禁强行告白、定终生或完结整部故事。',
  },
  mystery: {
    id: 'mystery', name: '🔎 悬疑推理',
    rhythm: ['辨认谜团', '追索线索', '重新审视原有解释', '验证关键推断', '梳理因果与未解之处'],
    rule: '从不合常理的现象、信息落差或矛盾的理解中展开追索。线索可验证，推断可推翻，不局限于刑侦。',
    nodes: {
      story: ['💬', '进展格', '让关键事实动摇一种解释，留下一处可供核对的矛盾。'],
      crisis: ['⚠️', '险情格', '让误判、信息缺失或时机变化影响追索，展示继续验证的风险。'],
      explore: ['🔍', '勘查格', '对照细节或尝试验证猜想，交付一条可以自行核对的线索。'],
      boon: ['🗂️', '突破格', '让已有线索相互印证，形成能推进调查的新突破。'],
      rest: ['🕯️', '复盘格', '整理时间线，区分证实的事实、仍待验证的推断和下一步疑问。'],
    },
    flavors: { aggressive: '质询', stealth: '暗查', safe: '慎行', story: '顺势', hidden: '隐藏' },
    ending: '回看最初的疑点，区分已验证、已推翻与尚无定论的解释，兑现判断的后果。',
  },
  daily: {
    id: 'daily', name: '🌿 轻松日常',
    rhythm: ['留意身边小事', '顺着兴致展开', '发现意外的变化', '体验最有意思的片刻', '看看日常留下的余韵'],
    rule: '主打贴合当前世界观的日常趣事、生活小麻烦与乌龙插曲，保持轻松治愈。严禁血腥暴力、恶意黑化与沉重死斗。',
    nodes: {
      story: ['💬', '互动格', '用一次具体的生活互动推进人物相处，给小事一个新变化。'],
      crisis: ['🌀', '乌龙格', '写一个有来由的小误会或忙中出错，让人物能一起收拾局面。'],
      explore: ['🔎', '闲逛格', '从熟悉街角或生活细节中发现新去处、小爱好或新话题。'],
      boon: ['🎁', '小确幸格', '给出贴近日常的小幸运，让人物享受一份具体可感的收获。'],
      rest: ['☕', '惬意格', '描写闲坐、做饭或片刻陪伴，让人物自然放松下来。'],
    },
    flavors: { aggressive: '热络', stealth: '机灵', safe: '佛系', story: '顺势', hidden: '隐藏' },
    ending: '让小事落回生活，写出留下的惊喜、遗憾或细微改变，分量贴近日常。',
  },
  intrigue: {
    id: 'intrigue', name: '🏛️ 权谋博弈',
    rhythm: ['看清局势和诉求', '运用手中筹码布局', '应对利益变化', '在交锋中决定取舍', '衡量新格局下的得失'],
    rule: '侧重利益交换、舆论攻防、派系周旋、借力打力与局势洗牌，减少脱离当前逻辑的纯武力硬刚。',
    nodes: {
      story: ['💬', '交锋格', '让谈判双方亮出部分立场或筹码，推动利益关系发生变化。'],
      crisis: ['⚖️', '博弈格', '制造资源、声誉或派系压力，让各方在可见代价间取舍。'],
      explore: ['🕵️', '打探格', '通过人脉与消息比对摸清对手动机，交付可利用的情报。'],
      boon: ['🤝', '结盟格', '以具体利益交换达成协作，说明盟友承诺与附带条件。'],
      rest: ['🍵', '筹谋格', '清点筹码、梳理派系与各自底线，为下一轮周旋留出余地。'],
    },
    flavors: { aggressive: '施压', stealth: '暗度', safe: '观望', story: '顺势', hidden: '隐藏' },
    ending: '兑现本章谈判与布局的后果，交代新的利益格局和后续变数。',
  },
  angst: {
    id: 'angst', name: '🥀 虐恋纠葛',
    rhythm: ['察觉关系中的隐患', '感受逐渐积累的压力', '直面裂痕', '回应积压情绪的爆发', '承接关系的余波'],
    rule: '聚焦高张力情感拉扯、隐忍误解、身份或立场对立、嫉妒占有、背叛与痛后救赎，重在细腻刻画内心挣扎与情绪刺痛，不把冲突简化为无脑打斗。',
    nodes: {
      story: ['💔', '摊牌格', '揭开压抑已久的心结、旧事或立场裂痕，让人物关系发生不可逆的触动。'],
      crisis: ['🌧️', '撕扯格', '将误会、信任动摇、身份对立或被迫抉择推向高潮，每次逼近或退让都带着情绪刺痛。'],
      explore: ['🗝️', '溯源格', '从旧物、旁人证词或隐秘细节中拼出对方藏起的真心与苦衷。'],
      boon: ['🌙', '破冰格', '在紧绷间隙给出一次短暂坦诚、失控护短或心软靠近，让裂痕透进微光。'],
      rest: ['🍷', '独处格', '放慢脚步，写沉默陪伴、情绪消化或各自暗自思量，沉淀未说出口的在意。'],
    },
    flavors: { aggressive: '逼问', stealth: '试探', safe: '克制', story: '顺势', hidden: '隐藏' },
    ending: '让本章压抑的情绪或旧账迎来一次正面碰撞与阶段落点，留下余痛、执念或重新靠近的契机。',
  },
  thriller: {
    id: 'thriller', name: '🕯️ 惊悚诡谲',
    rhythm: ['留意异样', '追随加深的不安', '重新判断熟悉的事物', '直面最深的恐惧', '辨认余悸留下的痕迹'],
    rule: '从不协调的细节、心理压迫或未知现象中积累不安。动摇人物对熟悉事物的判断，不局限于规则怪谈。',
    nodes: {
      story: ['👁️', '异象格', '让诡异异常或反常真相露出一角，动摇人物对当前安全边界的认知。'],
      crisis: ['🩸', '逼近格', '让此前的不安逼近人物最信赖的事物，呈现对判断和行动的影响。'],
      explore: ['🔦', '探秘格', '追索怪异的细节，让一条线索支持或动摇原有判断。'],
      boon: ['🧿', '护身格', '找到临时庇护、关键物件或破局空子，同时写明使用限制与隐患。'],
      rest: ['🕯️', '喘息格', '在短暂安全区内复盘异常、安抚惊魂与核对同伴状态，禁止突脸强杀。'],
    },
    flavors: { aggressive: '直面', stealth: '隐匿', safe: '谨慎', story: '顺势', hidden: '隐藏' },
    ending: '让先前的异常在结尾产生回响，交代恐惧留下的影响，允许真相未明、困境未解。',
  },
  survival: {
    id: 'survival', name: '🔥 绝境求生',
    rhythm: ['认清眼前的生存压力', '寻找生机', '重新评估处境', '作出生存抉择', '确认剩余资源与处境'],
    rule: '聚焦受困突围、极端处境、资源紧缺、险境协作与人性考验，贴合当前世界观展开高压生存博弈，每一次搜寻、救助或撤离都要权衡体力、补给与信任代价。',
    nodes: {
      story: ['🧭', '遭遇格', '遇见新变故、其他受困者或关键转机，迫使人物重新站队或调整求生路线。'],
      crisis: ['🔥', '绝境格', '制造环境恶化、退路封锁、资源见底或内部动摇等生存危机，脱困必须付出真实损耗。'],
      explore: ['🎒', '搜寻格', '勘查周边环境、隐秘通道或可用设施，带回关键物资、出路线索或警示情报。'],
      boon: ['🛡️', '补给格', '找到可靠庇护点、紧缺物资或得力援手，明确收获与随之而来的额外负担。'],
      rest: ['🏕️', '扎营格', '在临时落脚处分配资源、处理疲惫伤势与守夜交心，缓解紧绷情绪。'],
    },
    flavors: { aggressive: '强突', stealth: '避险', safe: '固守', story: '顺势', hidden: '隐藏' },
    ending: '核对当下能否脱困或继续坚守，交代资源、伤势、同伴去向及尚存的生机。',
  },
  growth: {
    id: 'growth', name: '🏆 成长试炼',
    rhythm: ['弄清想改变什么', '亲自实践', '从反馈中调整认识', '验证新的做法', '沉淀尝试的得失'],
    rule: '围绕人物想做到的事，在实践中展现能力、认识和心态的变化。努力可能无功而返，验证变化不必靠考试、比赛或决战。',
    nodes: {
      story: ['📣', '实践格', '让人物亲自试一次，从反馈里看清目前能做到什么。'],
      crisis: ['⚡', '瓶颈格', '让旧习惯、能力限制或心障影响尝试，留下调整办法的余地。'],
      explore: ['📖', '研习格', '观察、求教或尝试另一种做法，找出可以验证的差别。'],
      boon: ['🌟', '顿悟格', '让经历带来一种新认识或可借用的帮助，效果留待实践。'],
      rest: ['🍵', '沉淀格', '消化得失，允许休息、反思或重新考虑原先的目标。'],
    },
    flavors: { aggressive: '迎难', stealth: '巧试', safe: '稳扎', story: '顺势', hidden: '隐藏' },
    ending: '对照最初动机与实际表现，交代尝试的得失，允许仍有不足、暂未突破或转变方向。',
  },
  desire: {
    id: 'desire', name: '💋 欲望交织', adult: true,
    rhythm: ['辨认各方欲望', '回应彼此牵动的愿望', '看清交织的动机', '面对多方欲望间的取舍', '确认彼此关系的新位置'],
    rule: '多方欲望彼此牵动。让每个人各有所求，吸引、默契和分歧可以同时存在，选择一方的提议也会改变其他人的打算。不预设争宠或唯一伴侣。',
    nodes: {
      story: ['💋', '牵动格', '让一个人表露的愿望改变另一个人的态度或行动。'],
      crisis: ['🔥', '取舍格', '让不同需要之间的张力显现，留给玩家回应、拒绝或另想办法的空间。'],
      explore: ['🪞', '试探格', '从偏好、犹豫或意外的坦率里，发现先前猜错了什么。'],
      boon: ['🫦', '契合格', '让看似相悖的愿望显出一处契合，能否把握由当事人决定。'],
      rest: ['🌙', '余韵格', '回看亲近或退让后，谁对谁多了一份期待，谁改变了打算。'],
    },
    flavors: { aggressive: '直言', stealth: '暗示', safe: '留白', story: '顺势', hidden: '隐藏' },
    ending: '按各方实际选择交代谁得到什么、谁仍有未尽之愿，以及关系如何重新定位。',
  },
  secret: {
    id: 'secret', name: '🍷 秘密情缘', adult: true,
    rhythm: ['察觉隐秘情感的契机', '试探彼此的默契', '体会双重身份下的牵挂', '决定如何对待这段秘密', '看清秘密与关系的去向'],
    rule: '隐秘关系的张力来自公开身份和私下心意的反差。关注只有彼此明白的细节，保密本身也可以是选择，不必反复制造暴露风险。',
    nodes: {
      story: ['🍷', '默契格', '从当前处境里写出只对彼此有特殊意义的动作或话语。'],
      crisis: ['👁️', '两难格', '让公开立场和私下心意对同一件事提出不同要求，选择留给当事人。'],
      explore: ['🗝️', '窥秘格', '从公开说辞与私下默契的落差里，看清对方在保护什么。'],
      boon: ['🕯️', '会心格', '让一句话或一个细节得到意外的理解，呈现默契带来的可能。'],
      rest: ['⛺', '缓息格', '从维持两种身份的张力中获得片刻喘息，写出仍未出口的心事。'],
    },
    flavors: { aggressive: '挑明', stealth: '掩护', safe: '静观', story: '默契', hidden: '隐藏' },
    ending: '回应为秘密付过的代价。公开多少、向谁坦白或依旧保留，都取决于当事人的选择。',
  },
  chemistry: {
    id: 'chemistry', name: '👑 调教游戏', adult: true, sideStoryDefault: true,
    rhythm: ['辨明意愿与边界', '试探主导与回应', '深入彼此的心理与信任', '面对主导关系的张力高点', '体察真实感受与后果'],
    warning: '特殊成人题材 · 支配与服从、心理互动及主导权变化，角色可能出现明显 OOC。',
    rule: '围绕主导关系、心理互动与信任。谁掌握节奏、谁愿意交出主动、何时进退，都由当事人的回应决定。允许按玩家意愿偏离日常性格（OOC）。',
    nodes: {
      story: ['♟️', '主导格', '用语气和动作写出谁在引导、另一方如何回应，让主动权可以变化。'],
      crisis: ['⚖️', '张力格', '在期待与真实感受的落差里呈现进退的分量，允许暂停或改变方向。'],
      explore: ['🃏', '探意格', '从反应中辨认偏好、犹豫与界限，留下继续或退让的选择。'],
      boon: ['🔄', '共鸣格', '让一次恰当的回应显出彼此理解的可能，观察信任是否变化。'],
      rest: ['🍵', '调息格', '留出缓和的时间，确认感受，让当事人决定接下来如何相处。'],
    },
    flavors: { aggressive: '主导', stealth: '试探', safe: '放缓', story: '回应', hidden: '隐藏' },
    ending: '按实际互动交代掌控与信任留下的感受、落差和关系后果。暂时交出主动不代表永久服从。',
  },
  reverie: {
    id: 'reverie', name: '🔞 极乐剧场', adult: true, sideStoryDefault: true,
    rhythm: ['感受欲望的唤起', '大胆探索偏好', '深入欲望与感官体验', '直面体验高点的选择', '承接实际后果与余韵'],
    warning: '高自由度 NSFW 成人幻想 · 含物化审美、特殊偏好和强烈的感官表现，可能出现明显 OOC。剧场仅为比喻。',
    rule: '高自由度 NSFW 成人幻想，写直接大胆的极乐故事。「剧场」仅为比喻。以欲望和感官体验推动情节，可突出物化审美、造型与视觉冲击、特殊偏好、身份反差或多人互动。强度可夸张、极端或激烈，按玩家意愿允许明显 OOC。无需恋爱升温、成长、说教或外部危机。',
    nodes: {
      story: ['💫', '欲念格', '抓住眼前最有吸引力的细节，写出它怎样牵动下一步欲望。'],
      crisis: ['🔥', '激荡格', '从强烈感受、反差或期待落差中写出张力，留给玩家继续、转向或停下的选择。'],
      explore: ['🪞', '探趣格', '沿着已显露的偏好探索不同感受，突出感官和视觉上的差别。'],
      boon: ['✨', '惊艳格', '把某个意想不到的吸引点写足，让现场反应决定它的意义。'],
      rest: ['🛋️', '回味格', '落回当下的感受，写出余兴、疲惫或意犹未尽，不强求感情变化。'],
    },
    flavors: { aggressive: '放纵', stealth: '挑逗', safe: '慢享', story: '随兴', hidden: '隐藏' },
    ending: '从实际体验落到身体感受与后续影响，允许满足、未尽、落差或失败，不强求升温或圆满。',
  },
  custom: {
    id: 'custom', name: '✍️ 自定义题材',
    rhythm: ['从设定中找到动机与诱因', '依题材展开行动', '顺着变化深入主题', '回应核心事件的关键选择', '按本章基调承接后果与余韵'],
    rule: '按当前角色卡与世界观自然发挥。',
    nodes: {
      story: ['💬', '剧情格', '按本章题材推动人物关系或局势，给出一个明确变化。'],
      crisis: ['⚠️', '冲突格', '从角色目标与现实阻力中展开符合题材的冲突，说明解决它的代价。'],
      explore: ['🔍', '探索格', '通过观察与尝试揭示符合世界观的新信息。'],
      boon: ['🎁', '契机格', '给出符合题材的新机会，明确可得到的回报与取舍。'],
      rest: ['☕', '休整格', '让人物整理经历、平复情绪或为下一步做准备。'],
    },
    flavors: { aggressive: '主动', stealth: '迂回', safe: '稳妥', story: '顺势', hidden: '隐藏' },
    ending: '依据本章题材回应已铺设的伏笔和玩家选择。',
  },
};
export const ADULT_MODES = { off: '关闭', natural: '自然发展', focus: '重点描写' };
export const adultEnabled = mode => mode === 'natural' || mode === 'focus';
export function availableGenres(mode) {
  return Object.values(GENRES).filter(g => !g.adult || adultEnabled(mode));
}
export function isSideStory(genre, choice) {
  return getGenre(genre).sideStoryDefault === true && choice !== false;
}

// These two ids predate role-play. Only new boards explicitly record
// sideStory (including false). Old saves keep their original writing rules.
const legacyGenres = {
  chemistry: {
    id: 'chemistry', name: '👑 情欲博弈', adult: true,
    rhythm: ['看清双方所求', '试探彼此的主动权', '辨认真心与姿态', '决定进退', '面对较量后的关系'],
    rule: '让旗鼓相当的两人在相互欣赏中争取主动。挑衅、示弱、坦白都可能改变局面。',
    nodes: {
      story: ['♟️', '交锋格', '让双方带着各自的目的接招，一句真话也能让原本胸有成竹的人乱了分寸。'],
      crisis: ['⚖️', '对峙格', '让各自的底线浮出来。有人当真了，另一方会收手、换个提议，还是也认真起来？'],
      explore: ['🃏', '探底格', '从对方愿意让出的先手，或偏偏不肯拿来开玩笑的事，看出真实在意之处。'],
      boon: ['🔄', '反转格', '把改变节奏的机会交给先前被动的一方。可以反客为主，也可以大方认输。'],
      rest: ['🍵', '停战格', '给两人一段不用争输赢的相处，留意谁先露出了平时藏好的那一面。'],
    },
    flavors: { aggressive: '出招', stealth: '示弱', safe: '收手', story: '接招', hidden: '隐藏' },
    ending: '落定这一回合真正改变的事。谁赢了表面上的较量，和谁更愿意交付信任，可以是两回事。',
  },
  reverie: {
    id: 'reverie', name: '🌙 沉溺之夜', adult: true,
    rhythm: ['感受当下的吸引', '顺着回应相处', '留意更深的心绪', '面对最牵动心绪的片刻', '承接相处后的余温或落差'],
    rule: '把镜头留给一段舍不得结束的相处。借光影、声息、触感和熟悉的习惯写亲密，顺着现场的时间与地点展开。',
    nodes: {
      story: ['🌙', '亲近格', '从当下两人都愿意延续的事写起，让亲近发生在彼此的回应里。'],
      crisis: ['🌊', '波澜格', '用眼前真实的小牵挂打破片刻安逸，给对方顺势说出心里话的机会。'],
      explore: ['💌', '心事格', '一件寻常物件或一个旧习惯，或许能引出一段平时没机会聊的往事。'],
      boon: ['✨', '惊喜格', '让被记住的细小偏好有一次回响，心意可以笨拙，也可以很懂对方。'],
      rest: ['🛋️', '温存格', '放慢下来，留给两人闲谈、依偎或自在共处的时间。安静也有内容。'],
    },
    flavors: { aggressive: '邀约', stealth: '逗趣', safe: '陪伴', story: '随心', hidden: '隐藏' },
    ending: '让这一段时光有个自然的停顿。用道别、日常里的小变化或共同记住的细节留住余温。',
  },
};

export function getGenre(id) {
  if (object(id)) {
    if (id.sideStory === undefined && Object.hasOwn(legacyGenres, id.genre)) return legacyGenres[id.genre];
    id = id.genre;
  }
  check(Object.hasOwn(GENRES, id), '故事类型无效');
  return GENRES[id];
}
export function getNodeMeta(type, genreId) {
  const base = TYPES[type], preset = getGenre(genreId);
  if (type === 'ending') return [base[0], base[1], base[2], preset.ending + chapterEnding];
  const node = preset.nodes[type];
  return node ? [node[0], node[1], base[2], node[2]] : base;
}
export function getFlavorMeta(flavor, genreId) {
  return getGenre(genreId).flavors[flavor];
}
export function getDefaultTemplate(type, genreId) {
  return getNodeMeta(type, genreId)[3];
}
export function resolveTemplate(settings, type, genreId) {
  const { id } = getGenre(genreId);
  const override = settings.genreTemplates?.[id]?.[type];
  return string(override) ? override.trim() : getDefaultTemplate(type, genreId);
}
export function genreTone(id, rule) {
  const preset = getGenre(id);
  return preset.id === 'custom' && string(rule) ? rule.trim() : preset.rule;
}
export function genreGuidance(id, rule, includeEnding = true) {
  return getGenre(id).name + '：' + genreTone(id, rule) + '\n' + genrePrinciple + (includeEnding ? '\n' + chapterEnding : '');
}
export const CHECK_COLORS = {
  green: '松绿（默认）', blue: '海蓝', purple: '紫罗兰', rose: '玫红', amber: '琥珀棕', graphite: '石墨黑',
};
export const NARRATIVE_MODES = { interactive: '互动小说', balanced: '均衡', detailed: '深度设定' };
export const LENGTHS = {
  brief: '800 字左右 · 细腻互动',
  full: '1500 字左右 · 完整场景',
  epic: '2500 字左右 · 完整事件',
  saga: '4000 字以上 · 阶段性大事件',
};
export function normalizeLength(value, notes = '') {
  if (Object.hasOwn(LENGTHS, value)) return value;
  // Old custom settings had only a free-text instruction, never a numeric limit.
  const words = value === 'custom' && Number(String(notes).match(/(\d+)\s*\+?\s*(?:个?汉)?字/u)?.[1]);
  if (!words) return 'full';
  return words < 1150 ? 'brief' : words < 2000 ? 'full' : words < 3250 ? 'epic' : 'saga';
}
export const MAX_NODES_PER_LAYER = 10;
export const LAYER_RANGES = { short: [4, 7], medium: [7, 10], long: [10, 20] };
export const LAYER_OPTIONS = {
  short: 'AI 短篇（4–7 层）', medium: 'AI 中篇（7–10 层）', long: 'AI 长篇（10–20 层）',
  ...Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i + 4, (i + 4) + ' 层'])),
};
export function normalizeLayers(value) {
  if (Object.hasOwn(LAYER_RANGES, value)) return value;
  const count = Number(value);
  return Number.isInteger(count) && count >= 4 && count <= 20 ? count : 'medium';
}
export const JUDGE_MODES = {
  smart: '智能节省模式（默认）',
  precise: '精准模式',
  minimal: '极简模式',
};

export function judgeMode(settings) {
  if (settings.postTurn === false) return 'minimal';
  return Object.hasOwn(JUDGE_MODES, settings.judgeMode) ? settings.judgeMode : 'smart';
}

export const SAVE_VERIFICATION = {
  smart: '智能核对（默认）',
  strict: '严格核对',
  light: '轻量模式',
};

export const ACHIEVEMENT_VIEWS = {
  immersive: '沉浸模式（默认，仅显示已得与笼统进展）',
  hints: '提示模式（显示公开/已解锁终点目标名与三态图标）',
};

export function shouldVerifySave(mode, critical, strict) {
  return mode !== 'light' && Boolean(critical || (mode === 'strict' && strict));
}

export const DEFAULTS = {
  enabled: true,
  checkColor: 'green',
  showFogTitles: false,
  floatingMap: true,
  hideFloatingPill: false,
  achievementView: 'immersive',
  achievementPopup: true,
  achievementProgressToast: true,
  achievementFloorBadges: true,
  achievementSound: false,
  achievementEndingAnim: true,
  actionMode: 'draft',
  judgeMode: 'smart',
  postTurn: true,
  repairWriting: false,
  saveVerification: 'smart',
  coopTrigger: 'map',
  coopTurns: 3,
  coopAutoSelect: true,
  coopIdleSettlement: false,
  apiConfigName: '默认配置',
  savedApiConfigs: [],
  mapApiConfig: '',
  chatPreset: '@oracle',
  mode: 'main',
  profile: '',
  url: '',
  key: '',
  model: '',
  customParams: '',
  viaTavern: false,
  temperature: 0.5,
  timeout: 600,
  tokens: 0,
  narrativeMode: 'interactive',
  length: 'full',
  notes: '',
  genre: 'adventure',
  adultMode: 'natural',
  customGenreRule: '',
  genreTemplates: {},
  recommendChapters: true,
  layers: 'medium',
  maxPerLayer: 5,
  endings: 0,
  character: true,
  lore: true,
  nativeLoreScan: true,
  recent: 12,
  chars: 30000,
};
const apiFields = ['apiConfigName', 'mode', 'profile', 'url', 'key', 'model', 'customParams', 'viaTavern',
  'temperature', 'timeout', 'tokens', 'chatPreset'];

export function apiConfig(source) {
  return Object.fromEntries(apiFields.map(key => [key, source[key] ?? DEFAULTS[key]]));
}

export function check(ok, message) {
  if (!ok) throw new Error(message);
}
export function object(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
export function string(v) {
  return typeof v === 'string' && Boolean(v.trim());
}
// Host prompt assembly and the chat input both run macro expansion. Treat
// generated text (including historical snapshots) as data at these boundaries.
export function inertModelText(value) {
  return String(value ?? '').replaceAll('{{', '｛｛').replaceAll('}}', '｝｝').replaceAll('<%', '＜%');
}
// Authored prose preferences and old snapshots can use the host's name substitutions.
export function proseWithNames(text) {
  return text.split(/(\{\{(?:user|char)\}\})/i)
    .map((part, index) => index % 2 ? part : inertModelText(part)).join('');
}
// Call only on a private copy of model output. Never coerce required values.
export function dropBlank(v, optional) {
  if (!object(v)) return;
  for (const key of optional) {
    if (v[key] === null || (typeof v[key] === 'string' && !v[key].trim())) delete v[key];
  }
}
export function copyModelObject(raw) {
  check(object(raw), '需要 JSON 对象');
  const copy = structuredClone(raw);
  delete copy.reasoning;
  delete copy.comment;
  delete copy.preThink;
  return copy;
}
export function id(v) {
  return (
    typeof v === 'string' &&
    /^[\p{L}\p{N}_-]{1,100}$/u.test(v) &&
    !(v in Object.prototype) &&
    v !== 'prototype'
  );
}
// Only trim private copies of model output. Board and history validation stays strict.
export function retainFields(v, allowed) {
  if (!object(v)) return;
  for (const key of Object.keys(v)) if (!allowed.includes(key)) delete v[key];
}
export function fields(v, required, optional = [], path = 'JSON') {
  check(object(v), path + ' 应为 JSON 对象');
  const missing = required.filter(k => !Object.hasOwn(v, k));
  check(!missing.length, path + ' 缺少必填字段：' + missing.join('、'));
  const unknown = Object.keys(v).filter(k => !required.includes(k) && !optional.includes(k));
  check(!unknown.length, path + ' 含未知字段：' + unknown.join('、').slice(0, 120));
}
export function anchors(v) {
  check(
    Array.isArray(v) &&
      v.length === 3 &&
      ['stage', 'goal', 'bottleneck'].every((k) => v.some((a) => a?.id === k)),
    '必须包含三种世界锚点',
  );
  for (const [i, a] of v.entries()) {
    fields(a, ['id', 'label', 'description'], [], 'anchors[' + i + ']');
    check(string(a.label) && string(a.description), '锚点说明为空');
  }
}
export function flags(v) {
  check(Array.isArray(v) && new Set(v.map((f) => f?.id)).size === v.length, '标记列表无效');
  for (const [i, f] of v.entries()) {
    fields(f, ['id', 'kind', 'text'], [], 'flags[' + i + ']');
    check(
      id(f.id) && string(f.text) && ['state', 'cost', 'clue', 'hidden_key'].includes(f.kind),
      '世界标记无效',
    );
  }
}
