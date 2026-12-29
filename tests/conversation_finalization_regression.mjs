import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url), T=require('../public/conversation-turn-transport.js'), UI=require('../public/conversation-ui-domain.js');
// Inspect attachment state only in this isolated VM, exercising the real lifecycle.
const context={module:{exports:{}},console,localStorage:{getItem:()=>null}};
vm.createContext(context);
vm.runInContext(readFileSync(new URL('../public/conversation-attachments.js',import.meta.url),'utf8').replace('root.AriadneConversationAttachments = {','root.fixtureMaps = {controllers,pending}; root.AriadneConversationAttachments = {'),context);
const A=context.AriadneConversationAttachments;
const original={AriadneConversationAttachments:globalThis.AriadneConversationAttachments,AriadneConversationControl:globalThis.AriadneConversationControl,AriadneTransport:globalThis.AriadneTransport,AriadneConversationTurnTransport:globalThis.AriadneConversationTurnTransport};
try {
  globalThis.AriadneConversationAttachments=A;
  globalThis.AriadneConversationTurnTransport=T;
  for (const [domain,id] of [['CANDIDATE','candidate-conversation-form'],['CANDIDATE','candidate-workspace-composer'],['JOB','job-conversation-form'],['JOB','job-workspace-composer'],['PERSONAL','personal-conversation-form'],['JOB_OVERVIEW','job-overview-form']]) {
    for (const success of [false,true]) {
      const file={name:'synthetic.pdf',size:10,lastModified:0},events=[],listeners=new Set();
      const form={id,closest:()=>null,setAttribute(){},ownerDocument:{defaultView:null},querySelector(selector){return selector==='textarea'?input:null;}};
      const input={value:'用户原文',closest:()=>form,setAttribute(){},dispatchEvent(){},addEventListener(_n,fn){listeners.add(fn)},removeEventListener(_n,fn){listeners.delete(fn)}};
      const state={form,files:[file],runtime:'synthetic',currentIdentity:()=> 'synthetic',consent:{checked:true},status:{dataset:{},textContent:''},render(){}};
      context.fixtureMaps.controllers.set(id,state);
      const request={request_id:`${id}-${success}`};
      globalThis.AriadneConversationControl={takenDraft(){},session:()=>({form,controller:new AbortController()}),event(){},outcome(_f,ok){events.push(['outcome',ok])},execution(_f,active){events.push(['execution',active]);if(active)A.reserve(form);else A.release(form)}};
      // Preparation has its own independent durable-source tests. Here a local
      // prepared request is enough to reproduce the HTTP/domain lifecycle gap.
      globalThis.AriadneConversationAttachments={...A,async prepare(value){context.fixtureMaps.pending.set(request.request_id,{state,files:[file],selected:state.reserved,request});return value;}};
      globalThis.AriadneTransport={fetch:async()=>({ok:true,json:async()=>({answer:'HTTP success'})})};
      UI.takeDraft(input);UI.setExecutionState({form,active:true});
      await T.execute({request,domain,endpoint:'/api/synthetic'});
      assert.equal(state.status.dataset.stage,'MODEL_REQUEST');
      assert.equal(state.reserved.consumed,undefined,'HTTP receipt cannot consume retry attachments');
      assert.equal(context.fixtureMaps.pending.size,1);
      UI.setExecutionState({form,active:false,success,error:success?null:new Error('DOMAIN_PERSISTENCE_FAILED')});
      assert.equal(context.fixtureMaps.pending.size,0);
      assert.equal(input.value,success?'':'用户原文');
      assert.equal(state.files.length,success?0:1);
      assert.equal(state.status.dataset.stage,success?'COMPLETED':'FAILED');
      assert.equal(state.consent.checked,false,'retry requires fresh transfer confirmation');
      assert.deepEqual(events.at(-1),['execution',false]);
      assert.equal(events.findIndex(([e,v])=>e==='outcome'&&v===success)<events.findLastIndex(([e,v])=>e==='execution'&&v===false),true,'final outcome precedes release and queue dispatch');
      const outcomeCount=events.filter(([event])=>event==='outcome').length;
      UI.setExecutionState({form,active:false});
      assert.equal(events.filter(([event])=>event==='outcome').length,outcomeCount,'passive view refresh cannot change a completed turn or pause the queue');
      T.settle(form,!success);
      assert.equal(state.status.dataset.stage,success?'COMPLETED':'FAILED','late settlement is idempotent');
      assert.equal(listeners.size,0);
    }
  }
} finally {
  for(const [key,value] of Object.entries(original))if(value===undefined)delete globalThis[key];else globalThis[key]=value;
}
console.log('conversation_finalization=PASS: six entries share domain completion, attachment/draft retry and queue ordering');
