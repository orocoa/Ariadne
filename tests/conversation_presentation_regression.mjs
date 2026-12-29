import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';

// A controllable DOM/frame clock exercises the production control/transport
// boundary. No provider, browser dependency, personal data or persistence.
const frames=new Map();let frameId=0,domWrites=0;
async function until(condition){const deadline=Date.now()+2000;while(!condition()){assert.ok(Date.now()<deadline,'fixture condition timed out');await new Promise(resolve=>setTimeout(resolve,0));}}
class Node {
  constructor(tag,doc){this.tagName=tag;this.ownerDocument=doc;this.nodes=[];this.dataset={};this.attrs={};this.style={};this.className='';this.value='';this.hidden=false;this.events=new Map();this.nodeType=tag==='#text'?3:1;this.data='';
    this.classList={contains:n=>this.className.split(' ').includes(n),add:n=>{if(!this.classList.contains(n))this.className+=' '+n},remove:n=>{this.className=this.className.split(' ').filter(v=>v!==n).join(' ')},toggle:(n,on)=>on?this.classList.add(n):this.classList.remove(n)};}
  get children(){return this.nodes.filter(n=>n.nodeType===1)} get childNodes(){return this.nodes}
  get firstChild(){return this.nodes[0]} get lastElementChild(){return this.children.at(-1)} get parentElement(){return this.parent}
  get isConnected(){return !!this.parent||this===this.ownerDocument.body||this===this.ownerDocument.head}
  get textContent(){return this.nodeType===3?this.data:this.nodes.map(n=>n.textContent).join('')}
  set textContent(value){domWrites++;this.replaceChildren();if(value)this.append(this.ownerDocument.createTextNode(value))}
  appendData(value){domWrites++;this.data+=value}
  append(...nodes){for(const node of nodes)this.insertBefore(node,null)}
  insertBefore(node,ref){node.remove();node.parent=this;const i=ref?this.nodes.indexOf(ref):this.nodes.length;this.nodes.splice(i,0,node);domWrites++;return node}
  replaceChildren(...nodes){for(const n of this.nodes)n.parent=null;this.nodes=[];this.append(...nodes);domWrites++}
  remove(){if(this.parent){this.parent.nodes.splice(this.parent.nodes.indexOf(this),1);this.parent=null;domWrites++}}
  before(node){this.parent.insertBefore(node,this)}
  after(node){this.parent.insertBefore(node,this.parent.nodes[this.parent.nodes.indexOf(this)+1]||null)}
  setAttribute(k,v){this.attrs[k]=String(v)} getAttribute(k){return this.attrs[k]??null}
  matches(selector){return selector.split(',').some(s=>{s=s.trim();return s.startsWith('.')?this.classList.contains(s.slice(1)):s==='button[type="submit"]'?this.tagName==='button'&&this.type==='submit':this.tagName===s})}
  querySelectorAll(s){return this.children.flatMap(n=>[...(n.matches(s)?[n]:[]),...n.querySelectorAll(s)])}
  querySelector(s){return this.querySelectorAll(s)[0]||null}
  closest(s){return this.matches(s)?this:this.parent?.closest(s)||null}
  addEventListener(k,fn,options){const list=this.events.get(k)||[];list.push({fn,once:options?.once});this.events.set(k,list)}
  dispatchEvent(e){for(const item of [...(this.events.get(e.type)||[])]){item.fn(e);if(item.once)this.events.set(e.type,this.events.get(e.type).filter(v=>v!==item))}return true}
  focus(){this.ownerDocument.activeElement=this}
  setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b}
}
const doc={documentElement:{lang:'zh-CN'},createElement(tag){return new Node(tag,this)},createTextNode(text){const n=new Node('#text',this);n.data=text;return n},getElementById(id){return this.body.querySelectorAll('form').find(n=>n.id===id)},querySelector(){return null}};
doc.body=doc.createElement('body');doc.head=doc.createElement('head');
const pane=doc.createElement('div');pane.className='v1-conversation-pane';doc.body.append(pane);
const scroll=doc.createElement('div');scroll.className='v1-conversation-scroll';scroll.scrollTop=0;scroll.clientHeight=300;scroll.scrollHeight=300;pane.append(scroll);
const messages=doc.createElement('div');messages.className='v1-conversation-messages';scroll.append(messages);
const form=doc.createElement('form');form.id='job-conversation-form';pane.append(form);
const input=doc.createElement('textarea'),send=doc.createElement('button');send.type='submit';form.append(input,send);
const selected={provider:'codex',model:'synthetic',reasoning_effort:'low'},stages=[];
const root={document:doc,console,URL,Event,Blob,AbortController,Response,TextDecoder,crypto:webcrypto,setTimeout,clearTimeout,
  localStorage:{getItem:()=>null},addEventListener(){},requestAnimationFrame:fn=>{frames.set(++frameId,fn);return frameId},cancelAnimationFrame:id=>frames.delete(id),
  MutationObserver:class{observe(){}disconnect(){}},AriadneRuntimeSelection:{resolve:()=>selected,scopeFor:()=> 'synthetic-scope'},
  JobRadarRuntimeGate:{operationGate:()=>({allowed:true})},AriadneComposerDraftStore:{load:async()=>null,save:async()=>{}},
  AriadneConversationActivity:{createStatus(){return{node:doc.createElement('div'),update:(...args)=>stages.push(args),finish:ok=>stages.push(['terminal',ok])}}}};
doc.defaultView=root;
vm.createContext(root);
for(const name of ['conversation-control','conversation-turn-transport'])vm.runInContext(readFileSync(new URL(`../public/${name}.js`,import.meta.url),'utf8'),root);
const control=root.AriadneConversationControl,T=root.AriadneConversationTurnTransport;
control.mount(form);await Promise.resolve();await Promise.resolve();
const state=control.session('JOB');await until(()=>state.loaded);control.execution(form,true);
const item={text:'保留光标的排队原文',files:{files:[],consent:false},identity:JSON.stringify(selected),editing:true};state.queue.push(item);control.event('JOB',{type:'control_ready'});
const editor=state.list.querySelector('textarea');editor.focus();editor.setSelectionRange(2,4);
const beforeWrites=domWrites;
for(let i=0;i<2000;i++)control.event('JOB',{type:'preview',text:String(i)});
assert.equal(domWrites,beforeWrites,'stream deltas never rerender the queue');
control.event('JOB',{type:'checking'});input.value='等待中的下一条';input.dispatchEvent(new Event('input'));
assert.equal(state.list.querySelector('textarea'),editor,'phase changes and composer input retain the same editor');
assert.equal(doc.activeElement,editor);assert.deepEqual([editor.selectionStart,editor.selectionEnd],[2,4]);
const another={...item,text:'另一个排队项',editing:false};state.queue.push(another);control.event('JOB',{type:'control_ready'});
state.queue.reverse();control.event('JOB',{type:'checking'});state.list.children[0].querySelectorAll('button').at(-1).onclick();
assert.equal(state.queue[0],item,'keyed callbacks remove their current item after reordering');
assert.equal(state.list.querySelector('textarea'),editor);

let wire,seq=0,observed=0;
root.AriadneTransport={fetch:async()=>new Response(new ReadableStream({start(controller){wire=controller}}),{headers:{'Content-Type':T.STREAM}})};
const emit=event=>wire.enqueue(new TextEncoder().encode(JSON.stringify({seq:++seq,...event})+'\n'));
const running=T.execute({request:{human_message:'合成请求'},domain:'JOB',endpoint:'/api/synthetic',on_event:()=>observed++});
await Promise.resolve();await Promise.resolve();
emit({type:'preview',text:'第一段👩🏽‍💻'});emit({type:'commentary',id:'public',text:'公开说明'});
for(let i=0;i<400;i++)emit({type:'preview_delta',text:'文'});
await until(()=>observed===402);
assert.equal(frames.size,1,'hundreds of validated events schedule just one presentation frame');
const flush=()=>{const batch=[...frames.values()];frames.clear();batch.forEach(fn=>fn())};flush();
const preview=scroll.querySelector('.v1-turn-preview'),textNode=preview.firstChild;
assert.equal(preview.textContent,'第一段👩🏽‍💻'+'文'.repeat(400));
emit({type:'preview_delta',text:'尾部'});await until(()=>observed===403);flush();
assert.equal(preview.firstChild,textNode,'append new bytes without replacing the existing text node');
emit({type:'commentary_delta',id:'public',text:'完整尾部'});emit({type:'result',status:200,result:{answer:'已验证结果'}});wire.close();
assert.equal((await running).answer,'已验证结果');
assert.equal(stages.some(stage=>stage[0]==='terminal'),false,'HTTP success is not yet a successful domain turn');
flush();
assert.equal(scroll.querySelector('.v1-turn-commentary').children.at(-1).textContent,'公开说明完整尾部','terminal flush preserves the last public note');
assert.equal(preview.hidden,false,'no blank interval while the domain persists its final answer');
root.AriadneConversationOutput={execution(){},decorate(){}};
vm.runInContext(readFileSync(new URL('../public/conversation-ui-domain.js',import.meta.url),'utf8'),root);
const UI=root.AriadneConversationUI;UI.renderMessages(messages,[{id:'question',role:'USER',text:'合成问题'}]);UI.setExecutionState({form,active:true});
UI.renderMessages(messages,[{id:'question',role:'USER',text:'合成问题'},{id:'answer',role:'ASSISTANT',text:'正式回答'}]);
assert.equal(messages.lastElementChild.classList.contains('is-entering'),false,'an already streamed answer must not fade or type a second time');
UI.setExecutionState({form,active:false,success:true});
assert.deepEqual(stages.at(-1),['terminal',true],'only validated and persisted domain results finish successfully');
assert.equal(preview.hidden,true);assert.equal(preview.textContent,'');assert.equal(messages.dataset.liveReply,undefined,'a settled turn cannot suppress another turn’s reveal');assert.equal(messages.events.get('ariadne-conversation-reply-settled').length,0,'handoff listener cleans itself up');

// Reproduce a 200 response rejected by the later domain boundary.
root.AriadneTransport.fetch=async()=>new Response(JSON.stringify({response:'received'}),{headers:{'Content-Type':'application/json'}});
await T.execute({request:{human_message:'合成失败'},domain:'JOB',endpoint:'/api/synthetic'});
const terminalCount=stages.filter(stage=>stage[0]==='terminal').length;
UI.setExecutionState({form,active:false,copy:'校验未通过，请重试。',success:false});
assert.equal(stages.filter(stage=>stage[0]==='terminal').length,terminalCount+1);
assert.deepEqual(stages.at(-1),['terminal',false],'post-response validation/persistence failure is never displayed as completed');
state.paused=true;control.execution(form,false);if(state.saveTimer)clearTimeout(state.saveTimer);
console.log('conversation presentation PASS: frame batching, exact append/terminal text, preview handoff, stable queue editor/caret and reordered callbacks');
