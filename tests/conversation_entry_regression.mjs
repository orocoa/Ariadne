import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),S=require('../public/runtime-selection-state.js'),Settings=require('../public/model-settings.js');
require('../public/runtime-capability-gate.js');require('../public/runtime-capabilities.js');
const data=new Map();globalThis.localStorage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};globalThis.sessionStorage=globalThis.localStorage;
globalThis.AriadneConversationEntry={requiresConfirmation:()=>false};let confirmations=0;globalThis.confirm=()=>{confirmations++;return true;};
const runtime={mode:'model',provider:'codex',model:'gpt-5.6-sol'},workspaceKey='ariadne-content-workspace-v1';
data.set('job-radar-selected-runtime',JSON.stringify(runtime));data.set(workspaceKey,'a'.repeat(32));
let first=true;
for(const operation of ['personal_understanding','job_overview','candidate_conversation','job_conversation']){
 if(operation.endsWith('_conversation'))S.bind('test',operation,'conversation-a');
 const before=S.entryConsent(operation);
 assert.equal(before.accepted,!first,'one receipt covers the other existing conversation surfaces');
 if(first){await assert.rejects(S.beforeDispatch(before.runtime,operation),/RUNTIME_CONSENT_REQUIRED/);S.acceptEntryConsent(operation,before.token);first=false;}
 assert.equal(S.entryConsent(operation).accepted,true);await S.beforeDispatch(before.runtime,operation);
 const effort=before.runtime.execution_settings.effective_settings.reasoning_effort==='high'?'low':'high';
 await S.update({scope:before.scope,runtime:{...runtime,execution_settings:Settings.envelope(runtime,{reasoning_effort:effort})},expectedRevision:S.version()});
 assert.equal(S.entryConsent(operation).accepted,true,'effort changes do not re-prompt');
 await assert.rejects(S.beforeDispatch(before.runtime,operation),/RUNTIME_SELECTION_CHANGED/,'frozen requests still reject changed settings');
 await S.beforeDispatch(S.entryConsent(operation).runtime,operation);
 if(operation.endsWith('_conversation')){const old=S.entryConsent(operation).token;S.bind('test',operation,'conversation-b');assert.equal(S.entryConsent(operation).accepted,true);assert.throws(()=>S.acceptEntryConsent(operation,old),/RUNTIME_SELECTION_CHANGED/);}
 S.bind('test',operation,null);
}
const accepted=S.entryConsent('personal_understanding');
data.set(workspaceKey,'b'.repeat(32));assert.equal(S.entryConsent('personal_understanding').accepted,false);
assert.throws(()=>S.acceptEntryConsent('personal_understanding',accepted.token),/RUNTIME_SELECTION_CHANGED/);
await assert.rejects(S.beforeDispatch(S.entryConsent('personal_understanding').runtime,'personal_understanding'),/RUNTIME_CONSENT_REQUIRED/);
const unavailable={getItem:k=>data.get(k)??null,setItem:()=>{throw Error('storage unavailable')}};
const pending=S.entryConsent('personal_understanding',unavailable);assert.throws(()=>S.acceptEntryConsent('personal_understanding',pending.token,unavailable),/storage unavailable/);assert.equal(S.entryConsent('personal_understanding').accepted,false);
data.set(workspaceKey,'a'.repeat(32));assert.equal(S.entryConsent('personal_understanding').accepted,true,'returning to accepted workspace reuses only its receipt');
data.set('job-radar-selected-runtime',JSON.stringify({mode:'model',provider:'deepseek',model:'deepseek-flash'}));assert.equal(S.entryConsent('personal_understanding').accepted,false,'a different recipient does not inherit Codex consent');
data.set('job-radar-selected-runtime',JSON.stringify(runtime));assert.equal(S.entryConsent('personal_understanding').accepted,true);
data.delete(workspaceKey);assert.equal(S.entryConsent('personal_understanding').ready,false);assert.equal(S.entryConsent('personal_understanding').accepted,false);
assert.equal(confirmations,0,'entry never opens duplicate generic confirmations');
console.log('Workspace consent PASS: once across models/efforts/scopes, stale requests, workspace/recipient isolation, failed persistence and no double dialog');
