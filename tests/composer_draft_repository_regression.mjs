import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const script=fs.readFileSync(new URL('../public/composer-draft-store.js',import.meta.url),'utf8');
const rows=new Map();let workspace='a'.repeat(32),writes=0,closed=0;
const tab=()=>{
  const context=vm.createContext({structuredClone,AriadneContentDatabase:{open:async()=>{
    const selected=workspace;
    return {workspace:selected,close(){closed++;},
      async getDraft(key){return structuredClone(rows.get(JSON.stringify([selected,key]))||{revision:0,record:null});},
      async putDraft(key,record,revision){
        const id=JSON.stringify([selected,key]),prior=rows.get(id)||{revision:0};
        if(prior.revision!==revision)throw Error('WORKSPACE_VERSION_CONFLICT');
        rows.set(id,{revision:revision+1,record:structuredClone(record)});writes++;return{revision:revision+1};
      },
    };
  }}});
  vm.runInContext(script,context);return context.AriadneComposerDraftStore;
};
const first=tab(),second=tab(),key=JSON.stringify([workspace,'personal-conversation-form','PERSONAL']);
assert.equal(await first.load(key),null);assert.equal(await second.load(key),null);
await first.save(key,{draft:{text:'exact original words\n '},queue:[{text:'queued'}],authority:'CONFIRMED',draft_id:'other'});
await assert.rejects(second.save(key,{draft:{text:'stale words'},queue:[]}),/VERSION_CONFLICT/);
const current=await first.load(key);
assert.equal(current.authority,'UNSENT_USER_DRAFT');assert.equal(current.draft_id,key);
assert.equal(current.draft.text,'exact original words\n ');assert.equal(current.queue.length,1);
await first.save(key,{draft:{text:'current edit'},queue:[]});
workspace='b'.repeat(32);
await assert.rejects(first.save(key,{draft:{text:'wrong workspace'}}),/VERSION_CONFLICT/);
assert.equal(writes,2,'a scope switch must not save the old draft into another workspace');
const nextKey=JSON.stringify([workspace,'personal-conversation-form','PERSONAL']);
assert.equal(await first.load(nextKey),null);
await first.save(nextKey,{draft:{text:'separate draft'},queue:[]});
assert.equal(writes,3);assert(closed>=9,'every opened draft connection closes on success and failure');
console.log('PASS draft repository: exact words, queued messages, fixed unsent authority, stale-tab conflict and cross-workspace isolation');
