// PC/mobile drawing measurements stay in the local browser/test process.
// This fixture uses only loopback, synthetic credentials and board data.
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const scene=JSON.parse(readFileSync('board.json','utf8'));
let rev='1', total=0,unchanged=0,versionChecks=0,nextVersion='';
const html=readFileSync('dist/index.html','utf8'), originalVersion=html.match(/name="whiteboard-build" content="([a-f0-9]{20})"/)[1];
assert.ok(html.includes('app.js?v='+originalVersion)&&html.includes('config.js?v='+originalVersion));
const token='v'.repeat(40),scope='c'.repeat(64),reports=[],clients=new Set();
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
    else if(body.action==='transport_mode')result={ok:true,mode:'legacy',generation:null,scope};
    else if(body.action==='read_view'){
      total++;const same=body.after===rev;if(same)unchanged++;
      result=same?{ok:true,rev,unchanged:true}:{ok:true,rev,board:scene};
    }else if(body.action==='history_list')result={ok:true,entries:[],deletedIds:[]};
    else if(body.action==='fallback_get')result={ok:true,pending:null};
    else if(body.action==='render_timing'){reports.push(body);result={ok:false,error:'retired'};}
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
  await p.waitForFunction(()=>document.body.dataset.revision==='1');
  assert.equal(await p.locator('#timing').count(),0);
  assert.equal(await p.locator('header strong').getAttribute('aria-label'),'ホワイトボード');
 }
 assert.equal(new URL(desk.url()).hash,'');
 const readTiming=p=>p.evaluate(()=>({
   received:Number(document.body.dataset.receivedAtMs),
   rendered:Number(document.body.dataset.renderedAtMs),
   fetchMs:Number(document.body.dataset.requestToReceiveMs),
   drawMs:Number(document.body.dataset.receiveToDrawMs),
 }));
 assert.equal(reports.length,0,'initial loads send no timing data');
 const before=await desk.locator('#board').evaluate(c=>c.toDataURL());
 const samples=[];
 for(let i=2;i<=6;i++){
  await new Promise(r=>setTimeout(r,90+i*91));
  const t=performance.now();scene.objects.find(x=>x.id==='caption').text='更新 '+i;rev=''+i;
  await Promise.all([desk,phone].map(p=>p.waitForFunction(expected=>document.body.dataset.revision===expected,rev)));
  for(const p of [desk,phone]){
    const metrics=await readTiming(p);
    assert.ok(metrics.received>0&&metrics.rendered>=metrics.received);
    assert.ok(Number.isFinite(metrics.fetchMs)&&metrics.fetchMs>=0);
    assert.ok(Number.isFinite(metrics.drawMs)&&metrics.drawMs>=0);
  }
  samples.push(Math.round(performance.now()-t));
 }
 assert.notEqual(await desk.locator('#board').evaluate(c=>c.toDataURL()),before);
 assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 const lastMetrics=await readTiming(desk);
 await new Promise(r=>setTimeout(r,900));
 assert.ok(unchanged>0);
 assert.deepEqual(await readTiming(desk),lastMetrics,'unchanged responses must not replace timings');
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
