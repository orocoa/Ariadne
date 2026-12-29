import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as tick } from 'node:timers/promises';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../public/conversation-' + name + '.js', import.meta.url), 'utf8');
const noFiles = () => ({files: [], consent: false});
class Element extends EventTarget {
  constructor() { super(); this.children=[]; this.dataset={}; this.value=''; this.classList={toggle(){}}; }
  append(...items) { for (const node of items) this.insertBefore(node, null); }
  insertBefore(node, next) {
    node.remove(); node.parentElement=this;
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node);
  }
  remove() { const siblings=this.parentElement?.children; if (siblings) siblings.splice(siblings.indexOf(this),1); this.parentElement=null; }
  before() {} setAttribute() {} closest(){return null;}
}
const listeners = new EventTarget(), records = new Map(), saves = [], sent = [];
const form = new Element(), input = new Element(), send = new Element();
form.id='job-conversation-form';
input.closest=()=>form;
form.querySelector = selector => selector==='textarea' ? input : selector.includes('submit') ? send : null;
const model = {provider:'codex',model:'synthetic'};
let scope = 'A', load = async key => records.get(key);
const root = { console, Blob, AbortController, setTimeout, clearTimeout, Event, crypto:webcrypto,
  localStorage:{getItem:()=> 'workspace'}, addEventListener:listeners.addEventListener.bind(listeners),
  MutationObserver: class {observe(){}}, AriadneRuntimeSelection:{scopeFor:()=>scope,resolve:()=>model},
  JobRadarRuntimeGate:{operationGate:()=>({allowed:true})}, AriadneComposerDraftStore:{
    load:key=>load(key), save:async(key,record)=>{saves.push(key);records.set(key,structuredClone({...record,authority:'UNSENT_USER_DRAFT'}));}
  }
};
vm.createContext(root);
vm.runInContext(source('attachments').replace('root.AriadneConversationAttachments = {','root.mounted = controllers; root.pending = pending; root.AriadneConversationAttachments = {'),root);
vm.runInContext(source('ui-domain'),root);
root.document={head:new Element(),documentElement:{lang:'zh'},createElement:()=>new Element()};
vm.runInContext(source('control'),root);
const control=root.AriadneConversationControl, UI=root.AriadneConversationUI, A=root.AriadneConversationAttachments;
const files = {form, files:[], consent:{checked:false}, runtime:'model', currentIdentity:()=> 'model', status:{dataset:{}}, render(){form.dispatchEvent(new Event('ariadne-attachments-change'));}};
root.mounted.set(form.id,files);
const key = name=>JSON.stringify(['workspace',form.id,name]);
const select = name=>{ scope=name;listeners.dispatchEvent(new Event('ariadne-runtime-selection')); };
const type = text=>{input.value=text;input.dispatchEvent(new Event('input'));};
const submit = ()=>form.dispatchEvent(new Event('submit',{cancelable:true}));
const file = name=>({name,size:42,lastModified:101});
const attach = name=>A.setDraft(form,{files:[file(name)],consent:true,runtime:'model'});
const finish = success=>UI.setExecutionState({form,active:false,success});
const restore = async name=>{select(name);await tick();assert.equal(state.loaded,true);};
const flush = async()=>{ if (state.flushSave) {clearTimeout(state.saveTimer);state.flushSave();} await state.saves; };
records.set(key('A'),{authority:'UNSENT_USER_DRAFT',draft:{text:'',files:noFiles()},lastPrompt:'only in A',queue:[]});
control.mount(form);
const state=control.session('JOB');
form.requestSubmit=submit;
form.addEventListener('submit',e=>{
  e.preventDefault(); sent.push(UI.takeDraft(input).text);
  UI.setExecutionState({form,active:true});
});
await tick();
await restore('B');
assert.equal(state.lastPrompt || '', '', 'a new scope cannot recall the previous scope’s prompt with ArrowUp');
assert.equal(saves.length,0,'passive loads and scope changes do not manufacture new draft revisions');
type('draft B');
await restore('A');
await restore('B');
assert.equal(input.value,'draft B');
assert.equal(saves.length,1,'one changed draft, one write');

type('first'); submit(); type('second'); submit(); finish(true);
await tick();
assert.deepEqual(sent,['first','second'],'an empty restored queue does not pause a future queue');
finish(false);
await tick();
assert.equal(input.value,'second','a failed auto-dispatched turn is recoverable');
assert.equal(state.queue.length,0);

type('original'); attach('first.txt'); submit();
type('next'); attach('next.txt');
const request={request_id:'interrupted'};
root.pending.set(request.request_id,{state:files,files:files.reserved.files,selected:files.reserved,request,dispatched:true});
A.finish(request,false);finish(false);
await tick();
assert.equal(input.value,'next');
assert.deepEqual(Array.from(A.draft(form).files,f=>f.name),['next.txt']);
assert.equal(state.queue[0].text,'original');
assert.equal(state.paused,true);
assert.deepEqual(Array.from(state.queue[0].files.files,f=>f.name),['first.txt']);
assert.equal(state.queue[0].files.consent,false,'the failed attachment must be confirmed before another transfer');
state.resume.onclick();
assert.equal(sent.length,3,'resume cannot resend a failed attachment without confirmation');
await restore('C');
type('before dispatch');attach('stopped.txt');submit();
root.pending.set(request.request_id,{state:files,files:files.reserved.files,selected:files.reserved,request});
A.finish(request,false);finish(false);
await tick();
assert.equal(input.value,'before dispatch');
assert.deepEqual(Array.from(A.draft(form).files,f=>f.name),['stopped.txt']);
assert.equal(A.draft(form).consent,false);

await restore('D');
type('D1');submit();type('D2');submit();
select('E');finish(true);await tick();
assert.equal(state.storageKey,key('E'));
assert.equal(state.queue.length,0);
assert.equal(input.value,'');
assert.equal(sent.includes('D2'),false,'a scope change while busy cannot dispatch the old queue');
await restore('D');
assert.equal(state.queue[0].text,'D2');
assert.equal(state.paused,true);

// The stream and command endpoint are separate HTTP requests. Receipt of a
// queued instruction in either order must not submit it again as a new turn.
await restore('steer');
let ack, command;
root.AriadneTransport={fetch:async(_url,{body})=>{
  command=JSON.parse(body);
  return new Promise(resolve=>{ack=()=>resolve({ok:true,json:async()=>({...command,ok:true})});});
}};
type('main');submit();type('add once');submit();
control.event('JOB',{type:'control_ready'});
const pending=state.rows.get(state.queue[0]).send.onclick();
assert.equal(command.text,'add once');
const receipt={type:'steer_accepted',id:command.id,text:command.text};
control.event('JOB',receipt);
assert.equal(state.queue.length,0,'a queued steer leaves the next-turn queue upon stream acceptance');
finish(true);await tick();ack();await pending;
assert.equal(sent.includes('add once'),false);
type('another');submit();control.event('JOB',{type:'control_ready'});
type('late response');state.steer.onclick();submit();
assert.equal(state.queue.length,0,'Enter while that exact instruction is awaiting confirmation cannot duplicate it');
ack();await tick();
assert.equal(input.value,'');
type('late response');
control.event('JOB',{type:'steer_accepted',id:command.id,text:command.text});
assert.equal(input.value,'late response','a later stream event cannot clear matching new text after an HTTP acknowledgment');
finish(true);await tick();

let resolveOld;
load=k=>k===key('slow')?new Promise(resolve=>{resolveOld=resolve;}):Promise.resolve(records.get(k));
select('slow');await tick();await restore('new');type('typed in new');
resolveOld({authority:'UNSENT_USER_DRAFT',draft:{text:'stale',files:noFiles()},queue:[]});await tick();
assert.equal(input.value,'typed in new');
await flush();
load=async()=>{throw Error('DRAFT_READ_FAILED');};
select('broken');await tick();await flush();
assert.equal(records.has(key('broken')),false,'a failed read must not overwrite the original draft with a blank record');
type('written while reconnecting');
load=async()=>({authority:'UNSENT_USER_DRAFT',draft:{text:'before disconnect',files:noFiles()},queue:[]});
listeners.dispatchEvent(new Event('focus'));await tick();
assert.equal(state.loaded,true,'a transient failure can recover without leaving the page');
assert.equal(input.value,'written while reconnecting');
assert.equal(state.queue[0].text,'before disconnect','both drafts survive a late read');
assert.equal(state.paused,true);
await flush();
records.set(key('queued files'), {authority:'UNSENT_USER_DRAFT',queue:[
  {text:'queued',files:{files:[file('verify.txt')],consent:true,runtime:'model'},identity:JSON.stringify(model)},
]});
load=async k=>records.get(k);
await restore('queued files');
assert.equal(state.queue[0].files.files[0].name,'verify.txt');
assert.equal(state.queue[0].files.consent,false,'restored queue attachments must require confirmation too');
state.resume.onclick();
assert.equal(sent.includes('queued'),false);
console.log('conversation queue PASS: scope isolation, passive reads, automatic dispatch, failure recovery, attachment separation and stale loads');
