import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const Selection=require('../public/runtime-selection-state.js');
const Settings=require('../public/model-settings.js');
const Gate=require('../public/runtime-capability-gate.js');
require('../public/runtime-capabilities.js');
const UI=require('../public/conversation-ui-domain.js');
const data=new Map(), storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
globalThis.localStorage=storage;globalThis.sessionStorage=storage;storage.setItem("ariadne-content-workspace-v1","a".repeat(32));
const sol={mode:'model',provider:'codex',model:'gpt-5.6-sol'};
storage.setItem(Gate.CURRENT_RUNTIME_STORAGE_KEY,JSON.stringify(sol));
let dialogs=0;globalThis.confirm=()=>{dialogs++;return true;};
function checkbox() {
  const attributes=new Map(), events=new Map(), panels=[];
  const ownerDocument={body:{append:p=>panels.push(p)},defaultView:{innerWidth:390,innerHeight:844,
    addEventListener(){},getComputedStyle:()=>({getPropertyValue:key=>key==='--vi-space-8'?'8px':'12px'})},
    createElement:()=>({style:{},offsetWidth:350,offsetHeight:58,open:false,
      setAttribute(name,value){this[name]=value;},addEventListener(name,fn){this[name]=fn;},
      matches(){return this.open;},showPopover(){this.open=true;},hidePopover(){this.open=false;this.toggle({newState:'closed'});}})};
  return {id:'test-consent',ownerDocument,panels,checked:false,disabled:false,validationMessage:'',focusCount:0,reports:0,
    addEventListener(name,fn){if(!events.has(name))events.set(name,[]);events.get(name).push(fn);},setCustomValidity(s){this.validationMessage=s;},
    getAttribute:name=>attributes.get(name),setAttribute:(name,value)=>attributes.set(name,value),removeAttribute:name=>attributes.delete(name),
    getBoundingClientRect:()=>({left:18,top:700}),
    focus(){this.focusCount++;},reportValidity(){this.reports++;},
    choose(value){this.checked=value;events.get('change')?.forEach(fn=>fn());}};
}
for(const operation of ['personal_understanding','job_overview']) {
  const box=checkbox();Selection.bindTransferConsent(operation,box);box.choose(false);
  const snapshot=Selection.resolve(operation,operation);
  // A previous generic approval cannot override an unchecked page checkbox.
  storage.setItem(`ariadne-model-consent:${operation}`,JSON.stringify([Settings.identity(snapshot),snapshot.execution_settings.selection_revision]));
  assert.equal(UI.requireTransferConsent(box),false);
  assert.equal(box.validationMessage,'');assert.equal(box.focusCount,1);assert.equal(box.reports,0,'never use native warning bubble');
  assert.match(box.panels[0].textContent,/勾选底部/);assert.equal(box.panels[0].role,'alert');assert.equal(box.panels[0].open,true);
  assert.equal(box.panels[0].style.left,'18px');assert.equal(box.panels[0].style.top,'634px');
  assert.equal(box.getAttribute('aria-invalid'),'true');
  UI.requireTransferConsent(box);assert.equal(box.panels.length,1,'reuse one hint for repeated sends');
  await assert.rejects(Selection.beforeDispatch(snapshot,operation),/RUNTIME_CONSENT_REQUIRED/);
  box.choose(true);assert.equal(box.validationMessage,'');assert.equal(UI.requireTransferConsent(box),true);
  assert.equal(box.panels[0].open,false);assert.equal(box.getAttribute('aria-invalid'),undefined);
  box.disabled=true; // Busy disables editing the checkbox, not its captured consent.
  await Selection.beforeDispatch(snapshot,operation);await Selection.beforeDispatch(snapshot,operation);
  assert.equal(dialogs,0,'checked consent skips duplicate dialogs, including batch calls');
  box.choose(false);await assert.rejects(Selection.beforeDispatch(snapshot,operation),/RUNTIME_CONSENT_REQUIRED/);
  box.choose(true);
  const next={...sol,execution_settings:Settings.envelope(sol,{reasoning_effort:'low'})};
  await Selection.update({scope:operation,runtime:next,expectedRevision:Selection.version()});
  await assert.rejects(Selection.beforeDispatch(snapshot,operation),/RUNTIME_SELECTION_CHANGED/);
  const changed=Selection.resolve(operation,operation);
  await Selection.beforeDispatch(changed,operation);assert.equal(box.checked,true,"same recipient/settings change retains workspace consent");assert.equal(dialogs,0);
  const reopened=checkbox();Selection.bindTransferConsent(operation,reopened);
  assert.equal(reopened.checked,true,'same workspace and recipient remember prior acceptance');
  await Selection.beforeDispatch(changed,operation);
  const back={...sol,execution_settings:Settings.envelope(sol,snapshot.execution_settings.effective_settings)};
  await Selection.update({scope:operation,runtime:back,expectedRevision:Selection.version()});
  Selection.syncTransferConsent(operation,reopened);
  assert.equal(reopened.checked,true,'model return preserves workspace recipient consent');
  await Selection.beforeDispatch(Selection.resolve(operation,operation),operation);
  reopened.choose(false);
  const revoked=checkbox();Selection.bindTransferConsent(operation,revoked);
  assert.equal(revoked.checked,false,'explicit revocation survives page re-entry');
  revoked.choose(true);
}
// Other conversation surfaces without a transfer checkbox keep their disclosure.
await Selection.beforeDispatch(Selection.resolve('candidate_conversation','candidate-test'),'candidate_conversation');
assert.equal(dialogs,0,"other conversation scopes reuse this workspace receipt");
storage.setItem(Gate.CURRENT_RUNTIME_STORAGE_KEY,JSON.stringify({mode:'local'}));
assert.throws(()=>Selection.assertCurrent({...sol,execution_settings:Settings.envelope(sol,{},'old','personal_understanding')},'personal_understanding'));
console.log('checkbox feedback, persisted exact-recipient consent, no duplicate dialog, revocation, batches, stale model and fallback PASS');
// Old Job-only disclosure cannot authorize the expanded personal/web scope.
storage.setItem(Gate.CURRENT_RUNTIME_STORAGE_KEY,JSON.stringify(sol));
const overviewRuntime=Selection.resolve('job_overview','job_overview');
const oldConsent=JSON.stringify(['conversation-context-and-cost-v1',Settings.identity(overviewRuntime)]);
storage.setItem(Selection.TRANSFER_CONSENT_KEY,JSON.stringify({'job_overview:job_overview':[oldConsent]}));
storage.setItem(Selection.CONVERSATION_CONSENT_KEY,"{}");
const expanded=checkbox();Selection.bindTransferConsent('job_overview',expanded);
assert.equal(expanded.checked,false);
await assert.rejects(Selection.beforeDispatch(overviewRuntime,'job_overview'),/RUNTIME_CONSENT_REQUIRED/);
expanded.choose(true);await Selection.beforeDispatch(overviewRuntime,'job_overview');
console.log('old Job-only consent cannot cover personal context/public links PASS');
