import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
const SourceInput=createRequire(import.meta.url)('../public/source-input-domain.js');
class Target extends EventTarget {
  value='';disabled=false;dataset={};classes=new Set();
  classList={add:name=>this.classes.add(name),remove:name=>this.classes.delete(name),toggle:(name,on)=>on?this.classes.add(name):this.classes.delete(name)};
  contains(value){return value===this;}
  closest(){return null;}
  click(){this.dispatchEvent(new Event('click'));}
}
const previous=globalThis.document,document=globalThis.document=new Target();
const input=new Target(),dropzone=new Target(),calls=[];
document.activeElement=input;
const binding=SourceInput.bind({input,dropzone,onFiles:(files,options)=>calls.push({files,options})});
const file=new File(['synthetic original bytes'],'test.png',{type:'image/png'});
const send=(target,type,dataTransfer={})=>{
  const event=new Event(type,{cancelable:true});Object.assign(event,{dataTransfer});target.dispatchEvent(event);return event;
};
try {
  const data={files:[file],dropEffect:'none'};
  assert.equal(send(input,'dragover',data).defaultPrevented,false,'the real input retains native drop handling');
  assert.equal(data.dropEffect,'copy');assert(dropzone.classes.has('is-dragover'));
  const direct=send(input,'drop',data);
  assert(!direct.defaultPrevented);assert.equal(calls.length,0);
  input.files=[file];send(input,'change');
  assert.equal(calls.length,1);assert.equal(calls[0].files[0],file);
  assert.deepEqual(calls[0].options,{replace:false,captured_via:'DRAG_DROP'});
  assert(!dropzone.classes.has('is-dragover'));
  send(dropzone,'drop',{files:[],items:[{kind:'file',getAsFile:()=>file}]});
  assert.equal(calls.length,2);assert.equal(calls[1].files[0],file);
  // macOS promised files can appear only in the subsequent native change.
  const promised=send(input,'drop',{files:[],items:[]});
  assert.equal(promised.defaultPrevented,false);assert.equal(calls.length,2);
  input.files=[file];send(input,'change');
  assert.equal(calls.length,3);assert.equal(calls[2].options.captured_via,'DRAG_DROP');
  binding.replace();input.files=[file];send(input,'change');
  assert.equal(calls[3].options.replace,true);assert.equal(calls[3].options.captured_via,'FILE_PICKER');
  input.disabled=true;
  const busy={files:[file],dropEffect:'copy'};
  assert(send(input,'dragover',busy).defaultPrevented);assert.equal(busy.dropEffect,'none');
  send(input,'drop',busy);assert.equal(calls.length,4,'busy imports cannot accept more files');
  const picker=new Target(),container=new Target(),list={innerHTML:''};
  SourceInput.renderBundlePreview({picker,container,list},[{name:'<original>.png'}]);
  assert(picker.classes.has('has-sources'));assert(!container.classes.has('hidden'));assert(list.innerHTML.includes('&lt;original&gt;.png'));
  SourceInput.renderBundlePreview({picker,container,list},[]);
  assert(!picker.classes.has('has-sources'));assert(container.classes.has('hidden'));assert.equal(list.innerHTML,'');
  console.log('PASS native input/drop: copy intent, FileList and item fallback, promised-file change, replace, busy guard, compact preview and reset');
  const rapid = new Target(), seen = [], preparing = [];
  let release;
  const sequential = SourceInput.bind({
    input:rapid, dropzone:new Target(), onPreparing:value => preparing.push(value),
    onFiles: async ([first]) => {
      seen.push(first.name);
      if (first === file) await new Promise(resolve => { release = resolve; });
    },
  });
  try {
    for (const cancel of [false, true]) {
      seen.length = 0;
      rapid.files = [file]; send(rapid, 'change');
      rapid.files = [new File(['second'], 'second.jpg')]; send(rapid, 'change');
      assert.deepEqual(seen, ['test.png']);
      assert.equal(preparing.at(-1), true);
      if (cancel) sequential.invalidate();
      release(); await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(seen, cancel ? ['test.png'] : ['test.png', 'second.jpg']);
      assert.equal(preparing.at(-1), false);
    }
    console.log('PASS rapid append preserves selection order, reset invalidates pending appends');
  } finally { sequential.destroy(); }
} finally {binding.destroy();globalThis.document=previous;}

// The native bridge publishes geometry only and scopes each completion to its
// input and drop request. A later manual selection invalidates pending work.
const saved = new Map(['document','webkit','crypto','parent','ResizeObserver','MutationObserver','requestAnimationFrame','cancelAnimationFrame','addEventListener','removeEventListener'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]));
const statuses=[],messages=[],frames=new Map(),windowEvents=new EventTarget();let nextFrame=0;
const nativeInput=new Target(),nativeZone=new Target(),nativeCalls=[];
nativeInput.isConnected=true;nativeInput.getBoundingClientRect=()=>({x:20,y:30,width:100,height:60});
const nativeDocument=new Target();nativeDocument.body=new Target();nativeDocument.documentElement=new Target();
const globals={document:nativeDocument,webkit:{messageHandlers:{ariadneFileDrop:{postMessage:message=>messages.push(message)}}},crypto:webcrypto,parent:globalThis,
  ResizeObserver:class{observe(){}disconnect(){}},MutationObserver:class{observe(){}disconnect(){}},
  requestAnimationFrame:callback=>{frames.set(++nextFrame,callback);return nextFrame;},cancelAnimationFrame:id=>frames.delete(id),
  addEventListener:windowEvents.addEventListener.bind(windowEvents),removeEventListener:windowEvents.removeEventListener.bind(windowEvents)};
for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
const flush=()=>{for(const [id,callback] of [...frames]){frames.delete(id);callback();}};
const native=SourceInput.bind({input:nativeInput,dropzone:nativeZone,maximumFileBytes:30_000_000,onFiles:(files,options)=>nativeCalls.push({files,options}),onStatus:(copy,error)=>statuses.push({copy,error})});
try{
  flush();const token=messages.at(-1).token;
  assert.deepEqual({...messages.at(-1),token:undefined},{token:undefined,active:true,x:20,y:30,width:100,height:60,maximum_bytes:30_000_000});
  assert.equal(SourceInput.nativeDrop('another-input','receiving','r0'),false);
  assert(SourceInput.nativeDrop(token,'receiving','r1'));
  assert(SourceInput.nativeDrop(token,'receiving','r2'));
  assert.equal(SourceInput.nativeDrop(token,'choose','r1'),false,'an older completion cannot replace the new drop');
  assert(SourceInput.nativeDrop(token,'choose_partial','r2'));
  nativeInput.files=[file];nativeInput.dispatchEvent(new Event('change'));
  assert.equal(nativeCalls.length,1);assert.deepEqual(nativeCalls[0].options,{replace:false,captured_via:'DRAG_DROP'});
  await Promise.resolve();assert(statuses.at(-1).copy.includes('部分拖入'));
  assert(SourceInput.nativeDrop(token,'receiving','r3'));native.openChooser();
  assert.equal(SourceInput.nativeDrop(token,'choose','r3'),false,'manual choice takes priority');
  nativeInput.files=[file];nativeInput.dispatchEvent(new Event('change'));
  assert.equal(nativeCalls[1].options.captured_via,'FILE_PICKER');
  assert(SourceInput.nativeDrop(token,'receiving','reset'));
  nativeInput.value='test.png';native.invalidate();
  assert.equal(nativeInput.value,'');
  assert.equal(SourceInput.nativeDrop(token,'choose','reset'),false,'reset also cancels a pending native drop');
  nativeInput.disabled=true;assert.equal(SourceInput.nativeDrop(token,'receiving','r4'),false);
  nativeInput.disabled=false;assert(SourceInput.nativeDrop(token,'receiving','r5'));assert(SourceInput.nativeDrop(token,'failed','r5'));
  assert(statuses.at(-1).error);assert.equal(nativeCalls.length,2,'a failed drop keeps the selection');
  nativeInput.isConnected=false;assert.equal(SourceInput.nativeDrop(token,'receiving','r6'),false);
  native.destroy();assert.equal(messages.at(-1).active,false);assert.equal(SourceInput.nativeDrop(token,'receiving','r7'),false);
  console.log('PASS native bridge: geometry only, stale request/input guards, partial failure, manual picker priority, busy and teardown');
}finally{
  native.destroy();
  for(const [key,descriptor] of saved){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
}
