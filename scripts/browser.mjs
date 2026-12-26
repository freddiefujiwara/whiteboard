// PC/mobile drawing measurements stay in the local browser/test process.
// This fixture uses only loopback, synthetic credentials and board data.
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {historyId} from '../history-sync.mjs';
const scene=JSON.parse(readFileSync('board.json','utf8'));
let seq=1,total=0,unchanged=0,lastReadSeq=0,versionChecks=0,nextVersion='';
const html=readFileSync('dist/index.html','utf8'), originalVersion=html.match(/name="whiteboard-build" content="([a-f0-9]{20})"/)[1];
assert.ok(html.includes('app.js?v='+originalVersion)&&html.includes('config.js?v='+originalVersion));
const token='v'.repeat(40),scope='c'.repeat(64),generation='a'.repeat(64),id='b'.repeat(64),reports=[],clients=new Set();
let contentId=await historyId(scene);
const digest=()=>createHash('sha256').update(JSON.stringify({generation,seq,id,contentId})).digest('hex');
const metadata=()=>({id,contentId,version:seq,order:1});
const snapshot=()=>({ok:true,unified:true,generation,seq,digest:digest(),records:[metadata()],latestId:id,id,contentId,board:scene,displayCursor:0,pendingCount:0});

const srv=createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost'),origin='http://127.0.0.1:'+srv.address().port;
 if(u.pathname==='/realtime/events'){
   res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});
   res.write(': connected\n\n');clients.add(res);req.on('close',()=>clients.delete(res));return;
 }
 if((u.pathname==='/gas'||u.pathname==='/realtime')&&req.method==='POST'){
   let raw='';req.on('data',chunk=>raw+=chunk);req.on('end',()=>{
    const body=JSON.parse(raw);res.setHeader('content-type','application/json');
    let result={ok:true};
    if(body.action==='magic')result={ok:true,endpoint:origin+'/realtime',viewToken:token};
    else if(body.token!==token)result={ok:false,error:'forbidden'};
    else if(body.action==='transport_mode')result={ok:true,mode:'unified',generation,scope};
    else if(body.action==='journal_read_view'&&body.generation===generation){
      total++;if(lastReadSeq===seq)unchanged++;lastReadSeq=seq;result=snapshot();
    }else if(body.action==='history_get'&&body.generation===generation&&body.id===id)result={ok:true,generation,seq,digest:digest(),entry:{...metadata(),board:scene}};
    else if(body.action==='render_timing'){reports.push(body);result={ok:false,error:'retired'};}
    else result={ok:false,error:'unsupported action'};
    res.end(JSON.stringify(result));
   });return;
 }
 if(u.pathname==='/'||u.pathname==='/whiteboard/'||/^\/whiteboard\/[a-f0-9]{64}$/.test(u.pathname)){
   if(u.searchParams.has('wb_check'))versionChecks++;
   res.setHeader('content-type','text/html');res.end(nextVersion?html.replaceAll(originalVersion,nextVersion):html);return;
 }
 if(u.pathname==='/config.js'||u.pathname==='/whiteboard/config.js'){
   res.setHeader('content-type','text/javascript');
   res.end('window.BOARD_ENDPOINT='+JSON.stringify(origin+'/gas')+';window.GOOGLE_CLIENT_ID="";');return;
 }
 if(u.pathname==='/app.js'||u.pathname==='/whiteboard/app.js'){
   res.setHeader('content-type','text/javascript');res.end(readFileSync('dist/app.js'));return;
 }
 res.writeHead(404);res.end();
});
srv.listen(0,'127.0.0.1');await once(srv,'listening');
const b=await chromium.launch({executablePath:process.env.PW_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox']});
try {
 const desk=await b.newPage({viewport:{width:1280,height:760}}),phone=await b.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true});
 const origin='http://127.0.0.1:'+srv.address().port,base=origin+'/whiteboard/';
 for(const p of [desk,phone])await p.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
 await desk.clock.install();
 await Promise.all([desk.goto(base+'#measure='+('z'.repeat(40))+'&magic=synthetic'),phone.goto(base+'#magic=synthetic')]);
 for(const p of [desk,phone]){
  await p.locator('#wb-text-caption').filter({hasText:scene.objects.find(x=>x.id==='caption').text}).waitFor();
  assert.equal(await p.locator('#timing').count(),0);
  assert.equal(await p.locator('header strong').getAttribute('aria-label'),'ホワイトボード');
 }
 assert.equal(new URL(desk.url()).hash,'');
 assert.equal(reports.length,0,'initial loads send no timing data');
 const before=await desk.locator('#board').evaluate(c=>c.toDataURL());
 const samples=[];
 for(let i=2;i<=6;i++){
  await new Promise(r=>setTimeout(r,90+i*91));
  const t=performance.now();scene.objects.find(x=>x.id==='caption').text='更新 '+i;seq=i;contentId=await historyId(scene);
  for(const client of clients)client.write('data: '+JSON.stringify({action:'journal_committed',generation,seq})+'\n\n');
  await Promise.all([desk,phone].map(p=>p.locator('#wb-text-caption').filter({hasText:'更新 '+i}).waitFor()));
  samples.push(Math.round(performance.now()-t));
 }
 assert.notEqual(await desk.locator('#board').evaluate(c=>c.toDataURL()),before);
 assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 const lastCanvas=await desk.locator('#board').evaluate(c=>c.toDataURL());
 const beforeReads=total;await desk.clock.fastForward(5000);
 await desk.waitForFunction(()=>document.querySelector('#wb-text-caption')?.textContent==='更新 6');
 for(let i=0;i<100&&total<=beforeReads;i++)await new Promise(r=>setTimeout(r,50));
 assert.ok(total>beforeReads&&unchanged>0);
 assert.equal(await desk.locator('#board').evaluate(c=>c.toDataURL()),lastCanvas,'unchanged responses must preserve the canvas');
 assert.equal(reports.length,0,'neither browser may send rendering telemetry');
 assert.equal(await desk.locator('#update-board').isVisible(),false);
 nextVersion=originalVersion==='a'.repeat(20)?'b'.repeat(20):'a'.repeat(20);
 await desk.clock.fastForward(61_000);
 await desk.locator('#update-board').waitFor({state:'visible'});
 assert.equal(await desk.locator('meta[name="whiteboard-build"]').getAttribute('content'),originalVersion,'must not reload automatically');
 await Promise.all([desk.waitForURL(/\?v=\d+/),desk.locator('#update-board').click()]);
 assert.equal(await desk.locator('meta[name="whiteboard-build"]').getAttribute('content'),nextVersion);
 assert.equal(await desk.locator('#update-board').isVisible(),false);
 assert.ok(versionChecks>=1);
 console.log(JSON.stringify({samplesMs:samples,requests:total,unchanged,versionChecks,reports:reports.length}));
}finally{await b.close();for(const client of clients)client.end();srv.close();}
