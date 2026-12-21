import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirector, storyContext } from '../src/director.js';
import { outgoing, prepareBoard } from '../src/board.js';
import { append } from '../src/state.js';
import { settleBoard, transition } from '../src/transitions.js';
import { detail, fixture } from './fixture.js';
import { DEFAULTS } from '../src/types.js';

function contextWithLore(chat, { depth = 2, keyword = '星银钥匙', lore = '星银钥匙只能打开旧港档案馆。' } = {}) {
  let scanned;
  const ctx = {
    chat,
    maxContext: 8192,
    getWorldInfoPrompt: async (messages, maxContext, dryRun) => {
      scanned = messages;
      assert.equal(maxContext, 8192);
      assert.equal(dryRun, true);
      // SillyTavern's WorldInfoBuffer applies scan depth to message-array items.
      const text = messages.slice(0, depth).join('\n');
      return { worldInfoString: text.includes(keyword) ? lore : '' };
    },
  };
  return { ctx, scanned: () => scanned };
}

for (const sideStory of [false, true]) {
  test('智能楼后推演扫描本楼，带上人物和同章历史，长正文只发一次 · ' + (sideStory ? '番外' : '正篇'), async () => {
    const raw = sideStory ? { ...fixture(), genre:'chemistry', adultMode:'focus', sideStory } : fixture();
    const anchor = {mes:'启程'};
    append(anchor, {kind:'start', id:'s', base:null, board:raw});
    const chat = [anchor, {mes:'钟匠失约了。'}, {is_user:true,mes:'我去探望钟匠。'}];
    const {ctx,scanned} = contextWithLore(chat, {depth:1});
    let reads = 0;
    ctx.getCharacterCardFields = () => { reads++; return {description:'擅长维修航灯的旅人'}; };
    const prompts = [];
    const board = prepareBoard(raw), edge = outgoing(board)[0];
    const director = createDirector(() => ctx, () => ({...DEFAULTS, nativeLoreScan:true,
      character:true, lore:true, recent:3, chars:120}), async (_ctx,_s,prompt) => {
      prompts.push(prompt);
      return {flags:[],recap:'抵达钟楼',details:[detail('gate')],choices:outgoing(next).map(
        ({id,actionTitle,actionPrompt}) => ({id,actionTitle,actionPrompt}))};
    });
    const local = director.localTurn(board,edge.actionPrompt,edge);
    const next = transition(board,local.decision,local);
    assert.equal(next.pendingRoutes,true);
    const text = '雨'.repeat(140) + '她取出星银钥匙。';
    chat.push({mes:text+'\n[igs-img:1]'});
    const result = await director.settleReply(next,text);
    assert.equal(prompts.length,1);
    assert.equal(reads,1);
    assert.match(scanned()[0], /她取出星银钥匙/);
    assert.match(prompts[0], /擅长维修航灯的旅人/);
    assert.match(prompts[0], /星银钥匙只能打开旧港档案馆/);
    assert.match(prompts[0], /钟匠失约了/);
    assert.equal(prompts[0].split('她取出星银钥匙。').length,2);
    assert.doesNotMatch(prompts[0], /igs-img/);
    assert.equal(settleBoard(next,result).nodes.gate.hydrated,true);
  });
}

test('纯结算保持轻量，智能推演尊重关闭的设定来源', async () => {
  const {ctx,scanned} = contextWithLore([{mes:'未传出的旧事'}]);
  ctx.getCharacterCardFields = () => assert.fail('不应读取角色卡');
  const settings = {...DEFAULTS,character:true,lore:true,recent:12};
  const director = createDirector(() => ctx, () => settings, async (_c,_s,prompt) => {
    assert.doesNotMatch(prompt,/未传出的旧事/);
    return {recap:'本楼结束',flags:[]};
  });
  const b = prepareBoard(fixture());
  await director.settleReply(b,'本楼正文');
  Object.assign(settings,{character:false,lore:false,recent:0});
  await director.settleReply({...b,pendingRoutes:true},'本楼正文');
  assert.equal(scanned(),undefined);
});

test('世界书按完整消息扫描，多段正文前部的关键词仍在两楼深度内', async () => {
  const chat = [
    { name: '莉雅', mes: '莉雅出示了星银钥匙。\n她把信封压在桌面。\n门外传来脚步。\n屋内安静了下来。' },
    { name: '玩家', is_user: true, mes: '我让她继续说。' },
  ];
  const { ctx, scanned } = contextWithLore(chat);
  const result = await storyContext(ctx, DEFAULTS);
  assert.equal(result.lore, '星银钥匙只能打开旧港档案馆。');
  assert.deepEqual(scanned(), ['玩家：' + chat[1].mes, '莉雅：' + chat[0].mes]);
  assert.equal(result.recent, '莉雅：' + chat[0].mes + '\n玩家：' + chat[1].mes);
});

test('世界书扫描不跨出消息深度，近期消息条数也不被放大', async () => {
  const chat = [
    { mes: '更早的旧事。' },
    { mes: '曾见过星银钥匙。' },
    { mes: '她坐到窗边。\n雨声渐响。' },
    { is_user: true, mes: '我继续听。' },
  ];
  const { ctx, scanned } = contextWithLore(chat);
  const result = await storyContext(ctx, { ...DEFAULTS, recent: 3 });
  assert.equal(result.lore, '', '第三条消息中的关键词不应进入深度 2');
  assert.equal(scanned().length, 3);
  assert.equal(scanned()[0], '玩家：我继续听。');
  assert.equal(scanned()[2], '角色：曾见过星银钥匙。');
  assert.doesNotMatch(result.recent, /更早的旧事/);
});

test('正文中的空行和尾随换行不会占用额外世界书扫描深度', async () => {
  const chat = [
    { mes: '她取出星银钥匙。\n\n众人停下交谈。\n\n' },
    { is_user: true, mes: '我看向门口。\n\n' },
  ];
  const { ctx, scanned } = contextWithLore(chat);
  const result = await storyContext(ctx, DEFAULTS);
  assert.equal(result.lore, '星银钥匙只能打开旧港档案馆。');
  assert.equal(scanned().length, 2);
  assert.equal(scanned()[0], '玩家：' + chat[1].mes);
  assert.equal(scanned()[1], '角色：' + chat[0].mes);
});

test('字数截断保留最新消息及上一楼后缀，不把后缀里的换行拆成楼层', async () => {
  const chat = [
    { mes: '不应进入窗口的旧消息。' },
    { mes: '丢弃关键词' + '甲'.repeat(100) + '保留关键词\n' + '乙'.repeat(20) },
    { is_user: true, mes: '我'.repeat(30) },
  ];
  const { ctx, scanned } = contextWithLore(chat, { keyword: '保留关键词', lore: '保留的世界书内容。' });
  const result = await storyContext(ctx, { ...DEFAULTS, chars: 100 });
  const expectedRecent = chat.map(m => (m.is_user ? '玩家' : '角色') + '：' + m.mes).join('\n').slice(-100);
  assert.equal(result.recent, expectedRecent);
  assert.equal(result.recent.length, 100);
  assert.equal(result.lore, '保留的世界书内容。');
  assert.equal(scanned().length, 2);
  assert.equal(scanned()[0], '玩家：' + chat[2].mes);
  assert.match(scanned()[1], /保留关键词\n乙+$/);
  assert.doesNotMatch(scanned().join('\n'), /丢弃关键词|不应进入窗口/);
  assert.equal([...scanned()].reverse().join('\n'), expectedRecent);
});

test('单条长消息的截断仍只占一楼，字数边界不会重新引入更早消息', async () => {
  const chat = [
    { mes: '星银钥匙在旧楼里。' },
    { mes: '甲'.repeat(150) + '\n' + '乙'.repeat(50) + '\n' + '丙'.repeat(20) },
  ];
  const { ctx, scanned } = contextWithLore(chat);
  const result = await storyContext(ctx, { ...DEFAULTS, chars: 100 });
  assert.equal(result.recent, ('角色：' + chat[1].mes).slice(-100));
  assert.deepEqual(scanned(), [result.recent]);
  assert.equal(result.lore, '');
});

test('近期消息条数为零时不扫描聊天，但仍可读取常驻世界书', async () => {
  let scanned;
  const ctx = {
    chat: [{ mes: '星银钥匙' }],
    getWorldInfoPrompt: async messages => {
      scanned = messages;
      return { worldInfoString: '常驻世界设定。' };
    },
  };
  const result = await storyContext(ctx, { ...DEFAULTS, recent: 0 });
  assert.deepEqual(scanned, []);
  assert.equal(result.recent, '');
  assert.equal(result.lore, '常驻世界设定。');
});
