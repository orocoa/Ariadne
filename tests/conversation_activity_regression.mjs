import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/conversation-activity.js',import.meta.url),'utf8');
function fixture(){
 const timers=new Map(),listeners=new Map(),observers=[],animations=[];let clock=0,sequence=0,reduced=false;
 class Node{
  constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.attrs={};this.handlers={};this.writes=0;this.textContent='';this.isConnected=true;this.hidden=false;this.style={};this.classList={add:(name)=>{this.className=[this.className,name].filter(Boolean).join(' ')}};}
  get textContent(){return this.text||''} set textContent(value){this.writes++;this.text=value}
  cloneNode(){const n=new Node(this.tag);n.className=this.className;n.textContent=this.textContent;return n;}
  remove(){if(this.parent){this.parent.children=this.parent.children.filter(n=>n!==this);this.parent=null;}}
  append(...children){for(const n of children){n.parent=this;this.children.push(n);}}
  replaceChildren(...children){this.children=[];this.append(...children);}
  setAttribute(k,v){this.attrs[k]=v;}
  removeAttribute(k){delete this.attrs[k];}
  addEventListener(k,v){this.handlers[k]=v;}
  querySelector(selector){return this.children.find(n=>(n.className||'').split(' ').includes(selector.slice(1)))||this.children.map(n=>n.querySelector(selector)).find(Boolean)||null;}
  closest(){return null;}
  focus(){}
  animate(){this.animated=true;let resolve;const animation={finished:new Promise(done=>{resolve=done}),pause(){this.paused=true},play(){this.paused=false},finish(){this.finishedState=true;resolve()},cancel(){this.cancelled=true;resolve()}};animations.push(animation);return animation;}
 }
 const view={performance:{now:()=>clock},setInterval:fn=>{timers.set(++sequence,fn);return sequence},clearInterval:id=>timers.delete(id),matchMedia:()=>({matches:reduced}),addEventListener:(n,fn)=>listeners.set('window:'+n,fn),removeEventListener:n=>listeners.delete('window:'+n),
 IntersectionObserver:class{constructor(fn){this.fn=fn;observers.push(this)}observe(){}disconnect(){this.closed=true}},MutationObserver:class{constructor(fn){this.fn=fn;observers.push(this)}observe(){}disconnect(){this.closed=true}}};
 const doc={defaultView:view,documentElement:{lang:'zh-CN'},head:new Node('head'),body:new Node('body'),hidden:false,createElement:tag=>new Node(tag),querySelector:()=>null,addEventListener:(n,fn)=>listeners.set(n,fn),removeEventListener:n=>listeners.delete(n)};
 const root={document:doc,URL};vm.runInNewContext(source,root);
 return{api:root.AriadneConversationActivity,doc,timers,listeners,observers,animations,clock:value=>{clock=value;[...timers.values()].forEach(fn=>fn());},reduced:()=>{reduced=true}};
}
{
 const f=fixture(),status=f.api.createStatus(f.doc);assert.equal(f.timers.size,1);f.clock(1200);status.update('researching');f.clock(2800);status.update('writing');assert.equal(status.node.querySelector('.v1-ai-status-time').textContent,'2s','working states share one run timer');assert.equal(f.timers.size,1);
 f.doc.hidden=true;f.listeners.get('visibilitychange')();assert.equal(f.timers.size,0);f.doc.hidden=false;f.listeners.get('visibilitychange')();assert.equal(f.timers.size,1);f.clock(65000);status.finish(true);assert.equal(status.node.dataset.state,'done');assert.equal(status.node.querySelector('.v1-ai-status-label').textContent,'已完成，用时 1m 05s');assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);assert.ok(f.observers.every(o=>o.closed));status.update('writing');assert.equal(status.node.dataset.state,'done','terminal state cannot restart');
}
{
 const f=fixture(),status=f.api.createStatus(f.doc);status.node.isConnected=false;f.observers[1].fn();assert.equal(f.timers.size,0,'unmounted status cleans up timers');assert.equal(f.listeners.size,0);
}
{
 const f=fixture();f.reduced();const s=f.api.createStatus(f.doc);s.update('writing');assert.equal(s.node.querySelector('.v1-ai-status-label').animated,undefined);s.finish(false);assert.equal(s.node.dataset.state,'error');assert.equal(f.timers.size,0);
}
{
 const f=fixture(),status=f.api.createStatus(f.doc,{state:'done'});assert.equal(f.timers.size,0);assert.equal(status.node.querySelector('.v1-ai-status-label').textContent,'已完成');assert.equal(status.node.querySelector('.v1-ai-status-time').hidden,true,'historical status has no invented duration');
 const external=f.api.createStatus(f.doc,{state:'error',elapsed:62.9});assert.equal(external.node.querySelector('.v1-ai-status-label').textContent,'本轮未完成，用时 1m 02s');assert.equal(f.timers.size,0);
 const untimed=f.api.createStatus(f.doc,{timer:false});f.clock(5000);untimed.finish(true);assert.equal(untimed.node.querySelector('.v1-ai-status-label').textContent,'已完成');assert.equal(f.timers.size,0);
}
{
 const f=fixture(),status=f.api.createStatus(f.doc);status.update('researching',null,{detail:'<script> inert public page label',favicon:'https://external.invalid/favicon.ico'});
 const detail=status.node.querySelector('.v1-ai-status-detail');assert.equal(detail.children.length,1,'status does not fetch unapproved external favicons');assert.equal(detail.children[0].textContent,'<script> inert public page label');
 status.update('writing');assert.equal(detail.hidden,true,'stage details clear when execution moves on');status.dispose();assert.equal(f.timers.size,0);
}
{
 const f=fixture(),status=f.api.createStatus(f.doc);status.update('writing');
 const time=status.node.querySelector('.v1-ai-status-time'),label=status.node.querySelector('.v1-ai-status-label'),writes=[time.writes,label.writes],count=f.animations.length;
 for(let i=0;i<1000;i++)status.update('writing');
 assert.deepEqual([time.writes,label.writes],writes,'identical streamed stages do not rewrite the timer or label');assert.equal(f.animations.length,count,'identical stages do not restart animations');
 for(let i=0;i<40;i++)status.update(i%2?'thinking':'writing');
 assert.ok(status.node.querySelector('.v1-ai-status-label-stack').children.length<=2,'rapid state changes retain at most one outgoing label');
 f.clock(9999);assert.equal(time.textContent,'9s');f.clock(10000);assert.equal(time.textContent,'10s');f.clock(59999);assert.equal(time.textContent,'59s');f.clock(60000);assert.equal(time.textContent,'1m 00s');status.finish(true);
 assert.ok(status.node.querySelector('.v1-ai-status-label-stack').children.length<=2,'completion creates only one terminal label transition');assert.equal(f.timers.size,0);
}
{
 const f=fixture(),status=f.api.createStatus(f.doc);f.observers[0].fn([{isIntersecting:false}]);status.update('writing');status.finish(true);
 assert.ok(f.animations.every(a=>a.finishedState||a.cancelled),'offscreen completion settles paused finite transitions before detaching observers');assert.equal(status.node.dataset.paused,'false');assert.equal(f.timers.size,0);
}
const refs=Array.from({length:6},(_,i)=>({title:`参考网页 <script> ${i}`,url:`https://example.com/${i}`}));
{
 const f=fixture(),search=f.api.createSearch(f.doc,{status:'searching'}),list=search.node.children[1].children[0];assert.equal(list.children.length,4);assert.ok(list.children.every(n=>n.attrs['aria-hidden']==='true'),'placeholders are never announced as real results');assert.match(search.node.children[0].children[1].textContent,/正在搜索/);
 search.update({status:'done',sources:refs});assert.equal(list.children.length,4,'3 cards plus show more');assert.equal(list.children[0].children[0].href,refs[0].url);assert.equal(list.children[0].children[0].children[0].textContent,refs[0].title,'titles remain inert text');assert.equal(list.children[0].children[0].rel,'noopener noreferrer');list.children[3].children[0].handlers.click();assert.equal(list.children.length,7,'all six real sources plus collapse');list.children[6].children[0].handlers.click();assert.equal(list.children.length,4);
 const trigger=search.node.children[0];trigger.handlers.click();assert.equal(trigger.attrs['aria-expanded'],'false');assert.equal(search.node.children[1].hidden,true);trigger.handlers.click();assert.equal(search.node.children[1].hidden,false);
 search.update({status:'done',sources:[]});assert.equal(list.children.length,0);assert.match(trigger.children[1].textContent,/未取得/);search.update({status:'error'});assert.match(trigger.children[1].textContent,/未完成/);
 assert.throws(()=>search.update({status:'done',sources:[{title:'unsafe',url:'javascript:alert(1)'}]}));assert.throws(()=>search.update({sources:Array(7).fill(refs[0])}));assert.equal(f.timers.size,0,'source cards have no polling or fake progress timers');
}
console.log('conversation activity PASS: timer continuity/cleanup, visibility, unmount, terminal/reduced states, source controls, empty/error, inert URLs/titles');
