import test from 'node:test';import assert from 'node:assert/strict';
import {createGoogleLogin} from '../screen-login.mjs';
function fixture({google,canStart,prompt=false}={}){
 const added=[],timers=[],cap={};
 const document={head:{appendChild:s=>added.push(s)},createElement:()=>({src:'',async:false})};
 const start=createGoogleLogin({getGoogle:()=>google,clientId:()=>'cid',button:()=>'btn',callback:'callback',setTimeout:(f,ms)=>{timers.push([f,ms]);return timers.length;},prompt,canStart,document,
  onStart:()=>{cap.started=(cap.started||0)+1;},markStarted:()=>{cap.marked=(cap.marked||0)+1;},onBlocked:()=>{cap.blocked=(cap.blocked||0)+1;}});
 return {start,added,timers,cap};
}
const ready=()=>({accounts:{id:{initialize:o=>{ready.init=o;},renderButton:(b,o)=>{ready.button=[b,o];},prompt:()=>{ready.prompted=true;}}}});
test('the Google library is fetched only when a sign-in screen starts, and only once',()=>{
 const f=fixture();
 f.start();
 assert.equal(f.added.length,1);
 assert.equal(f.added[0].src,'https://accounts.google.com/gsi/client');
 assert.equal(f.added[0].async,true);
 assert.deepEqual(f.timers,[[f.timers[0][0],300]]);
 f.timers[0][0]();
 assert.equal(f.added.length,1,'a retry before the library arrives never injects a second script');
 assert.equal(f.timers.length,2);
});
test('once Google is available the button renders and the One Tap prompt follows the screen',()=>{
 const google=ready();
 const f=fixture({google,prompt:true});
 f.start();
 assert.equal(f.added.length,0,'nothing to fetch when the library is already there');
 assert.equal(ready.init.client_id,'cid');
 assert.deepEqual(ready.button,['btn',{theme:'outline',size:'large'}]);
 assert.equal(ready.prompted,true);
 assert.equal(f.cap.marked,1);assert.equal(f.cap.started,1);
});
test('a blocked or DOM-less screen still fails soft',()=>{
 const blocked=fixture({google:ready(),canStart:()=>false});
 blocked.start();assert.equal(blocked.cap.blocked,1);assert.equal(blocked.cap.started,undefined);
 const noHead={},timers=[];
 const start=createGoogleLogin({getGoogle:()=>undefined,clientId:()=>'cid',button:()=>'btn',callback:'cb',setTimeout:f=>{timers.push(f);return 1;},document:noHead});
 start();assert.equal(timers.length,1);
 const startNoDocument=createGoogleLogin({getGoogle:()=>undefined,clientId:()=>'cid',button:()=>'btn',callback:'cb',setTimeout:f=>{timers.push(f);return 1;}});
 startNoDocument();assert.equal(timers.length,2);
});
