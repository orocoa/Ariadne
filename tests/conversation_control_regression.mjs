import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url), T=require('../public/conversation-turn-transport.js');
const original={attachments:globalThis.AriadneConversationAttachments,transport:globalThis.AriadneTransport,control:globalThis.AriadneConversationControl};
const finishes=[], outcomes=[], observed=[], accepted=[];
const session={token:'a'.repeat(32),controller:new AbortController(),form:{},settings:{web_search:false}};
const response=events=>new Response(events.map((e,i)=>JSON.stringify({seq:i+1,...e})).join('\n')+'\n',{headers:{'Content-Type':T.STREAM}});
try {
 globalThis.AriadneConversationAttachments={prepare:async r=>r,stage(){},dispatch(){},finish(_r,ok){finishes.push(ok)}};
 globalThis.AriadneConversationControl={session:()=>session,event(_d,event){if(event.type==='steer_accepted')accepted.push(event.id)},outcome(_form,ok){outcomes.push(ok)}};
 const request=Object.freeze({request_id:'synthetic-steer',human_message:'Original Human',runtime_snapshot:{provider:'codex'}});
 T.watchSteering(request,async human=>{await Promise.resolve();observed.push(human)});
 globalThis.AriadneTransport={fetch:async (_url,options)=>{
  const payload=JSON.parse(options.body);
  assert.equal(payload.conversation_control.token,session.token);
  assert.equal(options.signal,session.controller.signal);
  return response([{type:'control_ready'},{type:'steer_accepted',id:'accepted-1',text:'Current correction'},
   {type:'checking'},{type:'result',status:200,result:{answer:'updated',steering:[{id:'accepted-1',text:'Current correction'}]}}]);
 }};
 const result=await T.execute({request,domain:'CANDIDATE',endpoint:'/api/candidate-conversation-turn'});
 assert.deepEqual(result,{answer:'updated'});
 assert.deepEqual(observed,['Original Human\n\nCurrent correction']);
 assert.deepEqual(accepted,['accepted-1'],'stream and terminal receipts are delivered to queue control once');
 assert.equal(request.human_message,'Original Human','the domain request remains immutable');
 assert.equal(T.effectiveRequest(request).human_message,observed[0]);
 assert.deepEqual(finishes,[], "control waits for the same final domain outcome");
 T.settle(session.form,true);
 assert.deepEqual(finishes,[true]);
 session.controller.abort();let calls=0;
 globalThis.AriadneTransport.fetch=async()=>{calls++;throw Error('must not call')};
 await assert.rejects(T.execute({request:{...request,request_id:'stopped'},domain:'CANDIDATE',endpoint:'/api/candidate-conversation-turn'}),e=>e.code==='EXECUTION_CANCELLED');
 T.settle(session.form,false);
 assert.equal(calls,0,'stop during preparation never dispatches a model request');
 assert.equal(finishes.at(-1),false);assert.deepEqual(outcomes,[],"the shared UI completion owns queue outcome");
 session.controller=new AbortController();
 globalThis.AriadneTransport.fetch=async()=>response([{type:'steer_accepted',id:'bad',text:''},{type:'result',status:200,result:{answer:'invalid'}}]);
 await assert.rejects(T.execute({request:{...request,request_id:'invalid'},domain:'CANDIDATE',endpoint:'/api/candidate-conversation-turn'}),/CONVERSATION_STREAM_EVENT_INVALID/);
 T.settle(session.form,false);
 assert.equal(finishes.at(-1),false);
 globalThis.AriadneTransport.fetch=async()=>response([{type:'result',status:200,result:{answer:'reply',steering:[{id:'receipt-only',text:'Confirmed'}]}}]);
 await T.execute({request:{...request,request_id:'receipt-only'},domain:'CANDIDATE',endpoint:'/api/candidate-conversation-turn'});
 T.settle(session.form,true);
 assert.deepEqual(accepted,['accepted-1','receipt-only'],'the terminal response is also an authoritative steering receipt');
} finally {
 for(const [key,name] of [['attachments','AriadneConversationAttachments'],['transport','AriadneTransport'],['control','AriadneConversationControl']])if(original[key]===undefined)delete globalThis[name];else globalThis[name]=original[key];
}
console.log('conversation control: accepted Human persistence, immutable requests, idempotent receipts, preparation stop and malformed input PASS');
