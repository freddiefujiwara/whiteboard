import test from 'node:test';import assert from 'node:assert/strict';
import {readSession,saveSession,saveCredential,readCredential,clearCredential,clearSession} from '../session.mjs';
function storage(initial={}){
 const store=new Map(Object.entries(initial));
 return {store,getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
}
const throwing={getItem(){throw Error();},setItem(){throw Error();},removeItem(){throw Error();}};
test('session and credential share one saved object',()=>{
 const s=storage();
 assert.equal(readSession(s),null);assert.equal(readCredential(s),null);
 saveCredential(s,'cred');assert.deepEqual(readSession(s),{credential:'cred'});assert.equal(readCredential(s),'cred');
 saveSession(s,{endpoint:'https://example.invalid/',viewToken:'vt'});
 assert.deepEqual(readSession(s),{endpoint:'https://example.invalid/',viewToken:'vt',credential:'cred'});
 saveSession(s,{endpoint:'https://example.invalid/',viewToken:'vt2'},'cred2');
 assert.equal(readCredential(s),'cred2');
 saveSession(s,{endpoint:'https://example.invalid/',viewToken:'vt3',credential:'cred3'});
 assert.equal(readCredential(s),'cred3');
 clearCredential(s);
 assert.deepEqual(readSession(s),{endpoint:'https://example.invalid/',viewToken:'vt3'});assert.equal(readCredential(s),null);
 clearSession(s);assert.equal(readSession(s),null);
});
test('migrates the legacy credential key and clears credential-only sessions',()=>{
 const s=storage({'wb-magic-credential':'legacy'});
 assert.equal(readCredential(s),'legacy');
 assert.equal(s.store.has('wb-magic-credential'),false);
 assert.deepEqual(readSession(s),{credential:'legacy'});
 clearCredential(s);assert.equal(readSession(s),null);
 const t=storage({'wb-session':'broken','wb-magic-credential':''});
 assert.equal(readSession(t),null);assert.equal(readCredential(t),null);
 const u=storage({'wb-session':'"text"'});
 assert.equal(readSession(u),null);
});
test('storage failures are ignored',()=>{
 assert.equal(readSession(throwing),null);assert.equal(readCredential(throwing),null);
 saveSession(throwing,{viewToken:'vt'});saveCredential(throwing,'cred');
 clearCredential(throwing);clearSession(throwing);
});
