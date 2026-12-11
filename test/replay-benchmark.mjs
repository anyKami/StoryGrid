// Copy into StoryGrid/test. Time real board replay and rendering with a DOM double, no model or disk I/O.
import {createDirector} from '../src/director.js';
import {DEFAULTS} from '../src/types.js';
import {append, replay} from '../src/state.js';
import {mount} from '../index.js';
import {installDOM} from './dom-fixture.js';
import {verdict} from './fixture.js';
import {chapterAnswer} from './writing-fixture.js';
import {performance} from 'node:perf_hooks';
const ctx={chatId:'isolated', chat:[], chatMetadata:{}, extensionSettings:{}, loadWorldInfo:async()=>({entries:{}}),
  saveChat:async()=>true, setExtensionPrompt(){},saveSettingsDebounced(){}};
const d=createDirector(()=>ctx,()=>DEFAULTS,async(_c,_s,p)=>chapterAnswer(p));
const board=await d.start({layers:8,maxPerLayer:5,endings:3,seed:123});
const first={mes:'开场'};
append(first,{kind:'start',id:'s',board});
const chat=[first];
let prev='s';
for(let c=0;c<5;c++){
  const op={kind:'coop', id:'c'+c, base:prev, rosterAt:0, action:{type:'add',id:'p'+c,name:'角色'+c,
    rankPlan:4,initialAffinity:0,createdAt:'2026-12-11'}};
  append(first,op); (ctx.chatMetadata.storyGridCoopOps??=[]).push(op);
}
for(let i=1;i<=300;i++){
  const reply={mes:'第'+i+'次交谈',swipe_id:0};
  append(reply,{kind:'turn',id:'t'+i,base:prev,decision:verdict('stay')});
  append(reply,{kind:'settle',id:'u'+i,base:'t'+i,text:reply.mes,
    result:{recap:reply.mes, flags:[], coopAffinity:Array.from({length:5},(_,c)=>({id:'p'+c,delta:0,reason:'无实质互动'}))}});
  chat.push({is_user:true,mes:'继续交谈'},reply);
  prev='u'+i;
}
installDOM({after:()=>{}}); document.addEventListener=()=>{};
globalThis.requestAnimationFrame=()=>1;globalThis.cancelAnimationFrame=()=>{};
const app=mount({context:()=>ctx,director:d});
function median(f){
  for(let i=0;i<2;i++)f();
  const times=Array.from({length:9},()=>{const t=performance.now();f();return performance.now()-t;});
  return +times.sort((a,b)=>a-b)[4].toFixed(2);
}
console.log(JSON.stringify({node:process.version,nodes:Object.keys(board.nodes).length,roster:5,warmup:2,runs:9,unit:'ms'}));
for (const n of [30,100,300]){
  ctx.chat=chat.slice(0,n*2+1);
  const compute=()=>replay(ctx.chat,undefined,ctx.chatMetadata);
  if(compute().revision!=='u'+n)throw Error('unexpected replay');
  console.log(JSON.stringify({rounds:n, messages:ctx.chat.length, replayMedian:median(compute),renderMedian:median(app.render)}));
}
