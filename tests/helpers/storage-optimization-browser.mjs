// Use a disposable loopback QA origin. No model or personal data is involved.
export async function checkScopedStorageAndDrafts() {
  const check = (value, message) => { if (!value) throw Error(message); };
  const name = `qa-scoped-${crypto.randomUUID()}`, schema = { conversation_messages: 'message_id', candidate_actions: 'action_id' };
  AriadneWorkspaceStorageContract.databases[name] = schema;
  const native = (name, create) => new Promise((resolve, reject) => {
    const read = indexedDB.open(name); read.onupgradeneeded = () => create(read.result);
    read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error);
  });
  const write = (db, names, callback) => new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite'); callback(tx);
    tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error || Error('write aborted'));
  });
  const rows = Array.from({ length: 1000 }, (_, i) => ({message_id:`m-${i}`,conversation_id:`c-${i % 100}`,text:`exact words ${i}`,__ariadne_query:{original:'unknown user field'}}));
  let old = await native(`ariadne-markdown::${name}`, db => {
    for (const [store,keyPath] of Object.entries(schema)) db.createObjectStore(store,{keyPath});
    db.createObjectStore('__workspace',{keyPath:'id'});
  });
  await write(old,[...Object.keys(schema),'__workspace'],tx=>{
    rows.forEach(row=>tx.objectStore('conversation_messages').add(row));
    tx.objectStore('candidate_actions').add(AriadneContentDocument.pack('candidate_actions','action_id',{action_id:'a-1',conversation_id:'c-7',text:'动作原话'}));
    tx.objectStore('__workspace').add({id:'migration',migrated_at:'synthetic-old-marker'});
  }); old.close();
  const db=await AriadneContentBrowserStorage.open(name,()=>{throw Error('legacy must not reopen');});
  const nativeAll=IDBObjectStore.prototype.getAll,nativeIndexAll=IDBIndex.prototype.getAll;
  let allReads=0,indexReads=0;
  IDBObjectStore.prototype.getAll=function(...args){allReads++;return nativeAll.apply(this,args);};
  IDBIndex.prototype.getAll=function(...args){indexReads++;return nativeIndexAll.apply(this,args);};
  try {
    const result=await db.readScope({conversation_messages:{where:{conversation_id:'c-7'}},candidate_actions:{where:{conversation_id:'c-7'}}});
    check(result.conversation_messages.length===10&&result.candidate_actions[0].text==='动作原话','scope count and Markdown body');
    check(allReads===0&&indexReads===2,'warm native queries must use indexes');
    check(JSON.stringify(result.conversation_messages.find(row=>row.message_id==='m-7'))===JSON.stringify(rows[7]),'unknown original fields must survive indexing');
    await write(db,['conversation_messages'],tx=>tx.objectStore('conversation_messages').put({...rows[7],conversation_id:'another'}));
    check((await db.getRecords('conversation_messages',{where:{conversation_id:'c-7'}})).length===9,'edit updates native index');
    await write(db,['conversation_messages'],tx=>tx.objectStore('conversation_messages').delete('m-107'));
    check((await db.getRecords('conversation_messages',{where:{conversation_id:'c-7'}})).length===8,'delete updates native index');
  } finally { IDBObjectStore.prototype.getAll=nativeAll;IDBIndex.prototype.getAll=nativeIndexAll;db.close(); }
  old=await native(`ariadne-markdown::${name}`,()=>{});
  check(old.version===2,'existing schema upgraded exactly once');old.close();
  const nativeTransaction = IDBDatabase.prototype.transaction;
  let schemaChecks=0;
  IDBDatabase.prototype.transaction=function(...args) {
    if (this.name===`ariadne-markdown::${name}`) schemaChecks++;
    return nativeTransaction.apply(this,args);
  };
  try {
    const reopened=await AriadneContentBrowserStorage.open(name,()=>{throw Error('legacy must not reopen');});
    try {
      check(schemaChecks===1,'check indexes in a single read transaction on reopen');
      let refused=false;
      try { await reopened.readScope({__workspace:{where:{}}}); }
      catch (error) { refused=error.message==='WORKSPACE_TRANSACTION_SCOPE_INVALID'; }
      check(refused,'migration metadata must be outside the scoped record API');
    } finally { reopened.close(); }
  } finally { IDBDatabase.prototype.transaction=nativeTransaction; }
  const drafts=await AriadneContentBrowserStorage.open('ariadne-composer-drafts-v1',()=>native('ariadne-composer-drafts-v1',db=>db.createObjectStore('drafts',{keyPath:'draft_id'})));
  const key=`qa-draft-${crypto.randomUUID()}`;
  try {
    const record={draft_id:key,authority:'UNSENT_USER_DRAFT',draft:{text:'原话\n ',files:[new File(['attachment bytes'],'qa.txt',{type:'text/plain'})]},queue:[{text:'paused'}]};
    check((await drafts.getDraft(key)).revision===0,'new draft revision');
    const pending=structuredClone(record), writing=drafts.putDraft(key,pending,0);
    pending.draft_id=key+'-other';pending.draft.text='later edits';
    check((await writing).revision===1,'native atomic draft save');
    const restored=await drafts.getDraft(key);
    check(restored.record.draft.text===record.draft.text&&await restored.record.draft.files[0].text()==='attachment bytes','native complete draft and attachment');
    check(!(await drafts.getDraft(pending.draft_id)).record,'in-flight mutations cannot redirect a write to another scope');
    let invalid=false;try{await drafts.putDraft(key,undefined,1);}catch(error){invalid=error.message==='WORKSPACE_DRAFT_INVALID';}
    check(invalid,'missing draft payload must not report success');
    let conflict=false;try{await drafts.putDraft(key,{...record,queue:[]},0);}catch(error){conflict=error.message==='WORKSPACE_VERSION_CONFLICT';}
    check(conflict&&(await drafts.getDraft(key)).record.queue.length===1,'stale writer cannot overwrite draft');
  }finally{drafts.close();}
  return {nativeScopeReadCount:10,libraryRecords:1000,indexReads,allReads,existingSchemaUpgrade:2,schemaChecks,unknownFieldsPreserved:true,draftFilePreserved:true,draftSnapshot:true,draftConflict:true};
}

export async function prepareComposerRecovery() {
  const wait=async predicate=>{for(let i=0;i<500;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('composer recovery timeout');};
  const state=AriadneConversationControl.session('PERSONAL');
  await wait(()=>state?.loaded&&!state.restoring);
  // Simulate an active turn only; its real submit handler queues the next
  // message. The QA server rejects all provider requests.
  AriadneConversationControl.execution(state.form,true);
  const attachments=AriadneConversationAttachments;
  attachments.setDraft(state.form,{files:[],consent:false});
  const runtime=attachments.draft(state.form).runtime;
  attachments.setDraft(state.form,{files:[new File(['queued bytes'],'synthetic-queued.txt',{type:'text/plain'})],consent:true,runtime});
  state.input.value='Synthetic queued message';state.input.dispatchEvent(new Event('input',{bubbles:true}));
  state.form.requestSubmit();
  if(!state.queue[0]?.files.consent)throw Error('queued attachment fixture was not confirmed');
  AriadneConversationControl.execution(state.form,false);
  state.input.value='Synthetic unsent draft\n完整尾部';state.input.dispatchEvent(new Event('input',{bubbles:true}));
  attachments.setDraft(state.form,{files:[new File(['exact attachment bytes'],'synthetic-draft.txt',{type:'text/plain'})],consent:true,runtime});
  AriadneAIComposer.restoreOptions(state.form,{web_search:true});AriadneConversationControl.optionsChanged(state.form);
  await wait(()=>!state.saveTimer&&!state.savePending&&!state.saveError);
  if(state.queue.length!==1||state.input.value!=='Synthetic unsent draft\n完整尾部')throw Error('composer draft setup failed');
  const saved=await AriadneComposerDraftStore.load(state.storageKey);
  if(saved.draft.text!==state.input.value||saved.queue.length!==1)throw Error('autosave incomplete');
  return {key:state.storageKey,queue:saved.queue.length,text:saved.draft.text};
}

export async function checkComposerRecovery({webSearch=false}={}) {
  const wait=async predicate=>{for(let i=0;i<500;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('composer restore timeout');};
  const state=AriadneConversationControl.session('PERSONAL');await wait(()=>state?.loaded&&!state.restoring);
  const files=AriadneConversationAttachments.draft(state.form);
  if(state.input.value!=='Synthetic unsent draft\n完整尾部'||state.queue.length!==1||!state.paused||state.active)throw Error('draft/paused queue recovery failed');
  if(files.files.length!==1||await files.files[0].text()!=='exact attachment bytes'||files.consent)throw Error('attachment recovery or consent reset failed');
  const queued=state.queue[0].files;
  if(queued.files.length!==1||await queued.files[0].text()!=='queued bytes'||queued.consent)throw Error('queued attachment recovery or consent reset failed');
  await wait(()=>AriadneAIComposer.captureOptions(state.form).web_search===webSearch);
  return {draft:true,queuePaused:true,attachmentBytes:true,consentReset:true,queueConsentReset:true,webSearch};
}
