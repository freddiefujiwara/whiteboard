import test from 'node:test';import assert from 'node:assert/strict';
import {createPptxLoader,PPTX_LIB_FILE,PPTX_LIB_GLOBAL} from '../pptx-loader.mjs';
function fixture({version='b'.repeat(20)}={}){
 const added=[];
 const document={head:{appendChild:s=>added.push(s)},querySelector:()=>(version?{content:version}:null),
  createElement:tag=>({tag,src:'',listeners:{},addEventListener(k,f){this.listeners[k]=f;},removeEventListener(k){delete this.listeners[k];}})};
 const window={};
 const load=createPptxLoader({document,location:{href:'https://example.invalid/whiteboard/'},window});
 return {load,added,window};
}
test('the PowerPoint library is fetched once, on demand, next to the viewer',async()=>{
 const f=fixture();
 assert.equal(f.added.length,0,'nothing is fetched before the button is pressed');
 const first=f.load(),second=f.load();
 assert.equal(f.added.length,1,'a second press while loading reuses the same request');
 assert.equal(f.added[0].tag,'script');
 assert.equal(f.added[0].src,'https://example.invalid/whiteboard/'+PPTX_LIB_FILE+'?v='+('b'.repeat(20)));
 const Pptx=class{};
 f.window[PPTX_LIB_GLOBAL]=Pptx;
 f.added[0].listeners.load();
 assert.equal(await first,Pptx);assert.equal(await second,Pptx);
 assert.equal(await f.load(),Pptx,'an already loaded library is reused without a new request');
 assert.equal(f.added.length,1);
 assert.equal(f.added[0].listeners.load,undefined,'listeners are removed once settled');
});
test('a failed fetch rejects and a later press retries without the build stamp',async()=>{
 const f=fixture({version:null});
 const failed=f.load();
 assert.equal(f.added[0].src,'https://example.invalid/whiteboard/'+PPTX_LIB_FILE);
 f.added[0].listeners.error();
 await assert.rejects(failed,/PPTライブラリを読み込めません/);
 const retried=f.load();
 assert.equal(f.added.length,2);
 f.window[PPTX_LIB_GLOBAL]=class{};
 f.added[1].listeners.load();
 assert.equal(typeof await retried,'function');
});
test('a load event without the library still rejects',async()=>{
 const f=fixture();
 const pending=f.load();
 f.added[0].listeners.load();
 await assert.rejects(pending,/PPTライブラリを読み込めません/);
});
