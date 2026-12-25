import test from 'node:test';
import assert from 'node:assert/strict';
import {createViewerAddress} from '../viewer-history.mjs';
test('confirmed empty journal replaces or pushes the viewer root; unrelated query survives',()=>{
 const id='a'.repeat(64); const location=new URL('https://example.invalid/whiteboard/'+id+'?id='+id+'&v=1&keep=2#magic=secret');
 const calls=[];const history={state:{},replaceState:(_s,_title,path)=>calls.push(['replace',path]),pushState:(_s,_title,path)=>calls.push(['push',path])};
 const address=createViewerAddress(location,history);address.showBoard(null,false);address.showBoard(null,true);address.showBoard(id,false);
 assert.deepEqual(calls,[['replace','/whiteboard/?keep=2'],['push','/whiteboard/?keep=2'],['replace','/whiteboard/'+id+'?keep=2']]);
});
