// Synthetic journal read-model fixture. It intentionally implements no journal mutation RPC.
// All HTTP is loopback; UI transitions are synthetic server-side append events.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {historyId} from '../history-sync.mjs';
import {validatePost} from '../board-validation.mjs';
export const text = (id, x, y, w, h, t, color = '#111111') =>
  ({id, type: 'text', x, y, w, h, color, text: t});
export const board = (rev, title) => ({
  schema: 1, demo: true,
  objects: [
    {id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'},
    text('title', 60, 60, 900, 40, title),
    text('sub', 60, 140, 900, 24, `dummy rev ${rev}`, '#bf0000'),
  ],
});

export async function createUnifiedUiFixture(){
const {outputFiles: [bundle]} = await build({
  entryPoints: ['source.mjs'], bundle: true, platform: 'browser',
  format: 'iife', target: 'es2022', write: false,
});
const htmlTemplate = await readFile('index.html', 'utf8');
const {outputFiles:[postBundle]}=await build({entryPoints:['post.mjs'],bundle:true,platform:'browser',format:'iife',target:'es2022',write:false});
const postHtml=await readFile('post.html','utf8');
const magicHtml=await readFile('magic.html','utf8');
const {outputFiles:[magicBundle]}=await build({entryPoints:['magic.mjs'],bundle:true,platform:'browser',format:'iife',target:'es2022',write:false});
// The PowerPoint library is a separate bundle now; the viewer fetches it only
// when the PPT button is pressed.
const {outputFiles:[pptxBundle]}=await build({entryPoints:['pptx-lib.entry.mjs'],bundle:true,platform:'browser',format:'iife',target:'es2022',write:false});

const token='synthetic-journal-view-credential-only'.padEnd(64,'v');
const generation='a'.repeat(64),scope='c'.repeat(64);
const sessions=new Map();
let adminToken='a'.repeat(64);
const state={buildVer:'0123456789abcdef0123',lastAuth:null,lastMagic:null,counts:{auth:0,magic:0,poll:0},requests:[]};
const records=[],receipts=[];
let headSeq=0,headDigest,displayCursor=0;
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
async function append(raw){
  const b=validatePost(JSON.stringify(raw));
  const id=sha({syntheticFixtureId:headSeq+1});
  const contentId=await historyId(b);
  records.push({id,contentId,version:1,order:++headSeq,board:b});
  // Read-only model uses a deterministic synthetic transition digest; it does not claim a durable receipt.
  receipts.push(sha({generation,seq:headSeq,id,contentId}));
  if(records.length>20)records.shift();
  headDigest=sha({generation,seq:headSeq,records,tombstones:[],receipts});
  return records.at(-1).id;
}
await append(board(1,'ダミーの図1'));
function snapshot(){
  const last=records.at(-1);
  return {ok:true,unified:true,generation,seq:headSeq,digest:headDigest,records:records.map(({board,...meta})=>meta),latestId:last?.id??null,id:last?.id??null,contentId:last?.contentId??null,board:last?.board??null,displayCursor,pendingCount:0,blocked:null};
}
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/gas'||url.pathname==='/realtime'){
  if(req.method!=='POST'){res.writeHead(405).end();return;}
  let body='';req.on('data',c=>body+=c);
  req.on('end',()=>{
   const j=JSON.parse(body||'{}');state.requests.push({path:url.pathname,action:j.action});
   const send=data=>res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data));
   if(j.action==='auth'&&url.pathname==='/gas'){
    state.counts.auth++;state.lastAuth=j;assert.equal(j.sessionVersion,1);
    const sessionToken=randomBytes(32).toString('hex'),expiresAt=Date.now()+30*86400000;
    sessions.set(sessionToken,expiresAt);
    return send({ok:true,endpoint:'http://127.0.0.1:'+server.address().port+'/realtime',viewToken:token,canManage:true,sessionToken,expiresAt});
   }
   if(j.action==='logout_session'&&url.pathname==='/gas'){sessions.delete(j.sessionToken);return send({ok:true});}
   if(j.action==='magic'&&url.pathname==='/gas'){
    state.counts.magic++;state.lastMagic=j;
    if(!adminToken||j.token!==adminToken)return send({ok:false,error:'forbidden'});
    return send({ok:true,endpoint:'http://127.0.0.1:'+server.address().port+'/realtime',viewToken:token,admin:false});
   }
   if(j.action?.startsWith('magic_admin_')&&url.pathname==='/gas'){
    assert.equal(j.credential,undefined);
    const expiresAt=sessions.get(j.sessionToken);
    if(!expiresAt||expiresAt<=Date.now())return send({ok:false,error:'forbidden'});
    const allowed=['magic_admin_status','magic_admin_issue','magic_admin_rotate','magic_admin_revoke'];
    if(!allowed.includes(j.action))return send({ok:false,error:'forbidden'});
    if(j.action!=='magic_admin_status'&&(j.expectedToken!==adminToken||(j.action==='magic_admin_issue'&&adminToken!==null)||(j.action==='magic_admin_rotate'&&adminToken===null)))return send({ok:false,error:'conflict'});
    if(['magic_admin_issue','magic_admin_rotate'].includes(j.action)&&(!/^[a-f0-9]{64}$/.test(j.newToken??'')||j.newToken===adminToken))return send({ok:false,error:'invalid token'});
    if(j.action==='magic_admin_revoke')adminToken=null;
    if(j.action==='magic_admin_issue'||j.action==='magic_admin_rotate')adminToken=j.newToken;
    return send({ok:true,active:!!adminToken,token:adminToken,expiresAt});
   }
   if(j.token!==token)return send({ok:false,error:'unified forbidden'});
   if(j.action==='transport_mode')return send({ok:true,mode:'unified',generation,scope});
   if(j.generation!==generation)return send({ok:false,error:'unified forbidden'});
   if(j.action==='journal_read_view'&&url.pathname==='/realtime'){state.counts.poll++;return send(snapshot());}
   if(j.action==='history_get'&&url.pathname==='/realtime'){
    const entry=records.find(x=>x.id===j.id);
    return send(entry?{ok:true,generation,seq:headSeq,digest:headDigest,entry}:{ok:false,error:'not found'});
   }
   // This fixture is strictly journal-read-only; login and key UI use synthetic local state.
   // Any legacy or unimplemented operation is rejected, never mapped to success.
   return send({ok:false,error:'unsupported action'});
  });return;
 }
 if(url.pathname==='/realtime/events'){res.writeHead(409).end();return;} // E2E injects SSE notifications.
  if(['/magic/app.js','/whiteboard/magic/app.js'].includes(url.pathname)){res.setHeader('content-type','text/javascript');res.end(magicBundle.contents);return;}
  if(['/magic/','/whiteboard/magic/'].includes(url.pathname)){res.setHeader('content-type','text/html');res.end(magicHtml);return;}
  if(['/post/app.js','/whiteboard/post/app.js'].includes(url.pathname)){res.setHeader('content-type','text/javascript');res.end(postBundle.contents);return;}
  if(['/post/','/whiteboard/post/'].includes(url.pathname)||/^\/(whiteboard\/)?post\/[a-f0-9]{64}$/.test(url.pathname)){res.setHeader('content-type','text/html');res.end(postHtml);return;}
  if (['/config.js','/whiteboard/config.js'].includes(url.pathname)) {
    res.setHeader('content-type', 'text/javascript');
    res.end(`window.BOARD_ENDPOINT='http://127.0.0.1:${server.address().port}/gas';window.GOOGLE_CLIENT_ID='dummy-client-id';`);
    return;
  }
  if (['/pptx-lib.js','/whiteboard/pptx-lib.js'].includes(url.pathname)) {
    res.setHeader('content-type', 'text/javascript');
    res.end(pptxBundle.contents);
    return;
  }
  if (url.pathname.endsWith('/app.js')) {
    res.setHeader('content-type', 'text/javascript');
    res.end(bundle.contents);
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(htmlTemplate.replaceAll('__WHITEBOARD_BUILD__', state.buildVer));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/whiteboard/`;

return {base,token,generation,scope,state,records,sessions,append,get adminToken(){return adminToken;},get headSeq(){return headSeq;},async close(){server.closeAllConnections();await new Promise(r=>server.close(r));}};
}
