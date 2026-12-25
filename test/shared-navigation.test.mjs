import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sharedHistoryTargets,hasLocalGutters} from '../viewer-history.mjs';

test('shared targets skip local-only entries and accept the known realtime live ID',()=>{
 const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64);
 const entries=[{remoteId:a},{board:{}},{board:{}},{remoteId:b}];
 const live=entries[1];
 assert.deepEqual(sharedHistoryTargets(entries,1,live,c),{prev:b,next:a});
 assert.deepEqual(sharedHistoryTargets(entries,3,live,c),{prev:null,next:c});
 assert.deepEqual(sharedHistoryTargets(entries,0,live,null),{prev:b,next:null});
 assert.deepEqual(sharedHistoryTargets(entries,-1,live,c),{prev:null,next:null});
});

test('only actual 44px horizontal margin makes local gutter controls available',()=>{
 assert.equal(hasLocalGutters(390,802,1200,675),false);
 assert.equal(hasLocalGutters(390,802,675,1200),false);
 assert.equal(hasLocalGutters(844,348,1200,675),true);
 assert.equal(hasLocalGutters(844,348,675,1200),true);
 assert.equal(hasLocalGutters(1288,675,1200,675),true);
 assert.equal(hasLocalGutters(1286,675,1200,675),false);
});

import {installNavigation} from '../viewer-controls.mjs';
const navDeferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function makeSharedNav(){
 const button=()=>({disabled:false,style:{},addEventListener(){}});
 const ui={prev:button(),next:button(),sharedPrev:button(),sharedNext:button()};
 const session={endpoint:'https://example.invalid/shared',viewToken:'synthetic'};
 const view={linked:true,realtime:session,rev:'3',errors:0,sharedTargets:{prev:'a'.repeat(64),next:'b'.repeat(64)}};
 const calls=[],applied=[],statuses=[];const navigator={onLine:true};
 const app={env:{navigator},io:{window:{addEventListener(){}},AbortSignal:{timeout:ms=>({ms})},fetch:async(url,o)=>{const body=JSON.parse(o.body);calls.push({url,body,signal:o.signal});return {ok:true,json:async()=>({ok:true,id:body.id,cursor:7})};}},ui,view,address:{},renderer:{setNavigationLayout(){}},applyDisplay:async command=>{applied.push(command);},setStatus:s=>statuses.push(s)};
 installNavigation(app);return {app,ui,view,calls,applied,statuses,navigator,session};
}
test('shared arrows dispatch exact authenticated target and serialize until selected cursor is painted',async()=>{
 const h=makeSharedNav(),gate=navDeferred(),started=navDeferred();
 h.app.applyDisplay=async command=>{h.applied.push(command);started.resolve();await gate.promise;};
 assert.equal(h.ui.sharedPrev.disabled,false);assert.equal(h.ui.sharedNext.disabled,false);
 const first=h.app.navigateSharedHistory(1);await started.promise;
 assert.equal(h.ui.sharedPrev.disabled,true);assert.equal(h.ui.sharedNext.disabled,true);
 await h.app.navigateSharedHistory(-1);assert.equal(h.calls.length,1);
 assert.deepEqual(h.calls[0],{url:h.session.endpoint,body:{action:'show_history',token:h.session.viewToken,id:h.view.sharedTargets.prev},signal:{ms:7000}});
 assert.deepEqual(h.applied,[{id:h.view.sharedTargets.prev,cursor:7}]);
 gate.resolve();await first;assert.equal(h.ui.sharedPrev.disabled,false);assert.equal(h.ui.sharedNext.disabled,false);
 await h.app.navigateSharedHistory(-1);assert.equal(h.calls[1].body.id,h.view.sharedTargets.next);
});
test('shared navigation refuses disabled/offline or absent targets without network activity',async()=>{
 const h=makeSharedNav();h.navigator.onLine=false;h.app.refreshSharedArrows();
 assert.equal(h.ui.sharedPrev.disabled,true);await h.app.navigateSharedHistory(1);
 h.navigator.onLine=true;h.view.sharedTargets.prev=null;h.app.refreshSharedArrows();
 assert.equal(h.ui.sharedPrev.disabled,true);assert.equal(h.ui.sharedNext.disabled,false);await h.app.navigateSharedHistory(1);
 assert.deepEqual(h.calls,[]);assert.deepEqual(h.applied,[]);
});
test('shared navigation validates response, handles failure, and never applies old-session acknowledgement',async()=>{
 const h=makeSharedNav();const id=h.view.sharedTargets.prev;
 for(const bad of [{ok:true,id:h.view.sharedTargets.next,cursor:7},{ok:true,id,cursor:'7'}]){
  h.app.io.fetch=async()=>({ok:true,json:async()=>bad});await h.app.navigateSharedHistory(1);
  assert.equal(h.statuses.at(-1),'共有表示の切替を確認できません');assert.equal(h.ui.sharedPrev.disabled,false);
 }
 h.app.io.fetch=async()=>{throw Error('network');};await h.app.navigateSharedHistory(1);assert.equal(h.statuses.length,3);
 const gate=navDeferred();h.app.io.fetch=async()=>{await gate.promise;return {ok:true,json:async()=>({ok:true,id,cursor:8})};};
 const old=h.app.navigateSharedHistory(1);h.view.realtime={...h.session,viewToken:'new'};gate.resolve();await old;
 assert.deepEqual(h.applied,[]);assert.equal(h.statuses.length,3);assert.equal(h.ui.sharedPrev.disabled,false);
 const fail=navDeferred();h.app.io.fetch=async()=>{await fail.promise;throw Error('old network');};
 const previous=h.app.navigateSharedHistory(1);h.view.linked=false;fail.resolve();await previous;
 assert.equal(h.statuses.length,3);assert.equal(h.ui.sharedPrev.disabled,true);
});
import {installLiveFeed} from '../viewer-live.mjs';
test('SSE-first shared display acknowledgement waits for the same pending cursor paint',async()=>{
 const id='f'.repeat(64), gate=navDeferred(),started=navDeferred(),draws=[];
 const view={displayCursor:null,liveBoard:null,currentArchiveId:null};
 const app={env:{},io:{document:{body:{dataset:{}}},performance:{}},view,address:{showBoard(){}},enqueue:step=>Promise.resolve().then(step),historySaved:async()=>{},fetchSnapshot:async value=>{draws.push(value);started.resolve();await gate.promise;view.currentArchiveId=value;},setCurrentId:value=>{view.currentId=value;},showViewStatus(){},refreshArrows:async()=>{},setStatus(){}};
 installLiveFeed(app);
 const sse=app.applyDisplay({id,cursor:9});await started.promise;
 let resolved=false;const ack=app.applyDisplay({id,cursor:9}).then(()=>{resolved=true;});
 for(let i=0;i<10;i++)await Promise.resolve();
 assert.equal(resolved,false);assert.equal(view.currentId,undefined);assert.deepEqual(draws,[id]);
 gate.resolve();await Promise.all([sse,ack]);
 assert.equal(resolved,true);assert.equal(view.currentId,id);assert.deepEqual(draws,[id]);
});
test('local controls use full physical gutters or a separate accessible footer',()=>{
 const h=makeSharedNav();
 const host=()=>({hidden:true,appendChild(button){button.parentNode=this;}});
 const root=host(),footer=host();h.ui.root=root;h.ui.localFooter=footer;
 let layout;h.app.renderer.setNavigationLayout=fn=>{layout=fn;};
 installNavigation(h.app);
 h.view.linked=false;layout({width:1288,height:675,left:44,boardWidth:1200,boardHeight:675});assert.equal(h.ui.prev.parentNode,undefined);
 h.view.linked=true;h.app.refreshLocalLayout();assert.equal(footer.hidden,true);assert.equal(h.ui.prev.parentNode,root);assert.equal(h.ui.prev.style.width,'44px');
 h.app.refreshLocalLayout();assert.equal(h.ui.next.parentNode,root);
 layout({width:390,height:800,left:0,boardWidth:1200,boardHeight:675});
 assert.equal(footer.hidden,false);assert.equal(h.ui.prev.parentNode,footer);assert.equal(h.ui.prev.style.width,'');
 h.app.refreshLocalLayout();assert.equal(h.ui.next.parentNode,footer);
});
