import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sharedHistoryChoices,hasLocalGutters} from '../test-support/retired/viewer-history.mjs';

test('shared choices skip local-only or unretained entries, include live once, and cap newest-first order',()=>{
 const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64),board={};
 const entries=[{remoteId:a,board},{board},{board},{remoteId:b,board},{remoteId:a,board},{remoteId:'bad',board},{remoteId:c}];
 const live=entries[1];assert.deepEqual(sharedHistoryChoices(entries,live,c,new Set([a,b,c])).map(x=>x.id),[a,c,b]);
 assert.deepEqual(sharedHistoryChoices(entries,live,c,new Set([b])).map(x=>x.id),[c,b]);
 const many=Array.from({length:25},(_,i)=>({remoteId:i.toString(16).padStart(64,'0'),board,contentId:'content'+i}));
 assert.equal(sharedHistoryChoices(many,null,null,new Set(many.map(e=>e.remoteId))).length,20);
 assert.equal(sharedHistoryChoices(many,null,null,new Set(many.map(e=>e.remoteId)))[0].contentId,'content0');
 assert.deepEqual(sharedHistoryChoices(entries,null,null).map(x=>x.id),[]);
});
test('only actual 44px horizontal margin makes local gutter controls available',()=>{
 assert.equal(hasLocalGutters(390,802,1200,675),false);
 assert.equal(hasLocalGutters(390,802,675,1200),false);
 assert.equal(hasLocalGutters(844,348,1200,675),true);
 assert.equal(hasLocalGutters(844,348,675,1200),true);
 assert.equal(hasLocalGutters(1288,675,1200,675),true);
 assert.equal(hasLocalGutters(1286,675,1200,675),false);
});

import {installNavigation} from '../test-support/retired/viewer-controls.mjs';
const navDeferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function makeSharedNav(){
 const doc={listeners:{},addEventListener(k,f){this.listeners[k]=f;}};
 const node=()=>({disabled:false,hidden:false,style:{},dataset:{},children:[],attributes:{},listeners:{},scrollTop:0,
  addEventListener(k,f){this.listeners[k]=f;},setAttribute(k,v){this.attributes[k]=v;},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},
  get lastChild(){return this.children.at(-1);},contains(el){return el===this||this.children.some(c=>c.contains?.(el));},focus(){doc.activeElement=this;},appendChild(el){this.children.push(el);}});
 doc.createElement=doc.createElementNS=node;const board={schema:1,demo:true,objects:[{id:'t',type:'text',x:1,y:2,w:100,h:20,text:'test'}]};
 const a='a'.repeat(64),b='b'.repeat(64);
 const ui={prev:node(),next:node(),sharedPicker:node(),sharedPanel:node(),sharedList:node(),sharedClose:node()};ui.sharedPanel.hidden=true;ui.sharedPanel.append(ui.sharedList,ui.sharedClose);
 const session={endpoint:'https://example.invalid/shared',viewToken:'synthetic'};
 const view={linked:true,realtime:session,rev:'3',errors:0,currentId:a,sharedChoices:[{id:a,contentId:a,board},{id:b,contentId:b,board}]};
 const calls=[],applied=[],statuses=[],navigator={onLine:true};
 const window={listeners:{},addEventListener(k,fn){this.listeners[k]=fn;}};
 const app={env:{navigator},io:{window,document:doc,AbortSignal:{timeout:ms=>({ms})},fetch:async(url,o)=>{const body=JSON.parse(o.body);calls.push({url,body,signal:o.signal});return {ok:true,json:async()=>({ok:true,id:body.id,cursor:7})};}},ui,view,address:{},renderer:{setNavigationLayout(){}},applyDisplay:async command=>{applied.push(command);},setStatus:s=>statuses.push(s)};
 installNavigation(app);return {app,ui,view,calls,applied,statuses,navigator,session,doc,window,node,a,b};
}
test('picker opens actual thumbnails without broadcast; click dispatches exactly one and serializes acknowledgement',async()=>{
 const h=makeSharedNav(),gate=navDeferred(),started=navDeferred();
 h.app.applyDisplay=async command=>{h.applied.push(command);started.resolve();await gate.promise;};
 assert.equal(h.ui.sharedPicker.disabled,false);
 h.ui.sharedPicker.listeners.click();assert.equal(h.ui.sharedPanel.hidden,false);assert.equal(h.calls.length,0);
 const [first,last]=h.ui.sharedList.children;assert.equal(first.attributes['aria-current'],'true');assert.equal(first.children[0].children[0].attributes.viewBox,'0 0 1200 675');
 assert.equal(first.lastChild.textContent,'最新・表示中');assert.equal(first.lastChild.hidden,false);
 assert.equal(last.lastChild.textContent,'');assert.equal(last.lastChild.hidden,true);
 assert.match(first.attributes['aria-label'],/図 1・最新・表示中：test/);
 assert.match(last.attributes['aria-label'],/図 2：test/);
 const click=last.listeners.click();await started.promise;
 assert.equal(h.ui.sharedPicker.disabled,true);assert.equal(h.ui.sharedPanel.hidden,true);await h.app.navigateSharedHistory(h.a);assert.equal(h.calls.length,1);
 assert.deepEqual(h.calls[0],{url:h.session.endpoint,body:{action:'show_history',token:h.session.viewToken,id:h.b},signal:{ms:7000}});
 assert.deepEqual(h.applied,[{id:h.b,cursor:7}]);gate.resolve();await click;assert.equal(h.ui.sharedPicker.disabled,false);
});
test('picker refuses offline, unavailable and stale choices; current selection can be broadcast explicitly',async()=>{
 const h=makeSharedNav();h.navigator.onLine=false;h.app.refreshSharedPicker();assert.equal(h.ui.sharedPicker.disabled,true);h.ui.sharedPicker.listeners.click();await h.app.navigateSharedHistory(h.a);
 h.navigator.onLine=true;h.view.sharedChoices=[];h.app.refreshSharedPicker();assert.equal(h.ui.sharedPicker.disabled,true);h.ui.sharedPicker.listeners.click();assert.equal(h.calls.length,0);
 h.view.sharedChoices=[{id:h.b,contentId:h.b,board:{objects:{}}}];h.app.refreshSharedPicker();await h.app.navigateSharedHistory(h.a);assert.equal(h.calls.length,0);
 h.ui.sharedPicker.listeners.click();assert.equal(h.ui.sharedList.children[0].children[0].textContent,'プレビュー不可');assert.equal(h.ui.sharedList.children[0].disabled,true);assert.equal(h.doc.activeElement,h.ui.sharedClose);await h.app.navigateSharedHistory(h.b);assert.equal(h.calls.length,0);assert.match(h.statuses.at(-1),/確認できません/);
 h.ui.sharedClose.listeners.click();h.view.sharedChoices=[{id:h.b,contentId:h.b,board:{objects:[null]}}];h.ui.sharedPicker.listeners.click();assert.equal(h.ui.sharedList.children[0].disabled,true);h.ui.sharedClose.listeners.click();h.view.sharedChoices=[{id:h.b,contentId:h.b,board:{schema:1,demo:true,objects:[]}}];await h.app.navigateSharedHistory(h.b);assert.equal(h.calls.length,1);
});
test('picker cancel/outside/Escape, keyboard nav, live replacement and offline dismiss without dispatch',()=>{
 const h=makeSharedNav(),fire=(key,target=h.doc.activeElement)=>h.doc.listeners.keydown({key,target,preventDefault(){}});
 fire('Escape');h.ui.sharedPicker.listeners.click();assert.equal(h.ui.sharedPicker.attributes['aria-expanded'],'true');
 fire('ArrowDown');assert.equal(h.doc.activeElement.dataset.id,h.b);fire('Home');assert.equal(h.doc.activeElement.dataset.id,h.a);fire('End');fire('ArrowUp');
 fire('Tab');h.doc.activeElement=h.ui.sharedClose;fire('ArrowDown');
 h.doc.listeners.pointerdown({target:h.ui.sharedClose});assert.equal(h.ui.sharedPanel.hidden,false);
 h.doc.listeners.pointerdown({target:h.ui.sharedPicker});assert.equal(h.ui.sharedPanel.hidden,false);
 h.doc.listeners.pointerdown({target:h.node()});assert.equal(h.ui.sharedPanel.hidden,true);
 h.ui.sharedPicker.listeners.click();h.ui.sharedClose.listeners.click();assert.equal(h.ui.sharedPanel.hidden,true);
 h.ui.sharedPicker.listeners.click();fire('Escape');assert.equal(h.ui.sharedPanel.hidden,true);assert.equal(h.doc.activeElement,h.ui.sharedPicker);
 h.ui.sharedPicker.listeners.click();h.ui.sharedPicker.listeners.click();assert.equal(h.ui.sharedPanel.hidden,true);
 h.ui.sharedPicker.listeners.click();h.doc.activeElement=h.ui.sharedList.children[1];h.ui.sharedList.scrollTop=30;
 h.view.currentId=h.b;h.app.refreshSharedPicker();assert.equal(h.ui.sharedList.children[1].attributes['aria-current'],'true');assert.equal(h.ui.sharedList.children[0].lastChild.textContent,'最新');assert.equal(h.ui.sharedList.children[1].lastChild.textContent,'表示中');
 h.view.sharedChoices=[...h.view.sharedChoices].reverse();h.app.refreshSharedPicker();assert.equal(h.doc.activeElement.dataset.id,h.b);assert.equal(h.ui.sharedList.scrollTop,30);
 h.navigator.onLine=false;h.window.listeners.offline();assert.equal(h.ui.sharedPanel.hidden,true);assert.equal(h.calls.length,0);
});
test('picker validates response and never applies old-session acknowledgement',async()=>{
 const h=makeSharedNav();const id=h.a;
 for(const bad of [{ok:true,id:h.b,cursor:7},{ok:true,id,cursor:'7'}]){
  h.app.io.fetch=async()=>({ok:true,json:async()=>bad});await h.app.navigateSharedHistory(id);
  assert.equal(h.statuses.at(-1),'共有表示の切替を確認できません');assert.equal(h.ui.sharedPicker.disabled,false);
 }
 h.app.io.fetch=async()=>{throw Error('network');};await h.app.navigateSharedHistory(id);assert.equal(h.statuses.length,3);
 const gate=navDeferred();h.app.io.fetch=async()=>{await gate.promise;return {ok:true,json:async()=>({ok:true,id,cursor:8})};};
 const old=h.app.navigateSharedHistory(id);h.view.realtime={...h.session,viewToken:'new'};gate.resolve();await old;
 assert.deepEqual(h.applied,[]);assert.equal(h.statuses.length,3);assert.equal(h.ui.sharedPicker.disabled,false);
 const fail=navDeferred();h.app.io.fetch=async()=>{await fail.promise;throw Error('old network');};
 const previous=h.app.navigateSharedHistory(id);h.view.linked=false;fail.resolve();await previous;
 assert.equal(h.statuses.length,3);assert.equal(h.ui.sharedPicker.disabled,true);
});
import {installLiveFeed} from '../test-support/retired/viewer-live.mjs';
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
