import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const scene=JSON.parse(readFileSync('board.json','utf8'));
let rev='1', total=0,unchanged=0;
const srv=createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/gas'){
   total++;
   const same=u.searchParams.get('after')===rev;if(same)unchanged++;
   res.setHeader('content-type','application/json');res.end(JSON.stringify(same?{ok:true,rev,unchanged:true}:{ok:true,rev,board:scene}));return;
 }
 if(u.pathname==='/config.js'){res.setHeader('content-type','text/javascript');res.end("window.BOARD_ENDPOINT='/gas';");return;}
 const f={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript']}[u.pathname];
 if(!f){res.writeHead(404);res.end();return;}
 res.setHeader('content-type',f[1]);res.end(readFileSync('dist/'+f[0]));
});
srv.listen(0,'127.0.0.1');await once(srv,'listening');
const b=await chromium.launch({executablePath:process.env.PW_CHROMIUM_EXECUTABLE||undefined});
try {
 const desk=await b.newPage({viewport:{width:1280,height:760}}),phone=await b.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true});
 const base='http://127.0.0.1:'+srv.address().port;
 await Promise.all([desk.goto(base),phone.goto(base)]);
 for(const p of [desk,phone])await p.waitForFunction(()=>document.body.dataset.revision==='1');
 const readTiming=p=>p.evaluate(()=>({
   label:document.querySelector('#timing').textContent,
   received:Number(document.body.dataset.receivedAtMs),
   rendered:Number(document.body.dataset.renderedAtMs),
   fetchMs:Number(document.body.dataset.requestToReceiveMs),
   drawMs:Number(document.body.dataset.receiveToDrawMs),
 }));
 for(const p of [desk,phone]){
   const metrics=await readTiming(p);
   assert.match(metrics.label,/^受信 \d{2}:\d{2}:\d{2}\.\d{3} ／ 描画 \d{2}:\d{2}:\d{2}\.\d{3}$/);
   assert.ok(metrics.received>0&&metrics.rendered>=metrics.received);
   assert.ok(Number.isFinite(metrics.fetchMs)&&metrics.fetchMs>=0);
   assert.ok(Number.isFinite(metrics.drawMs)&&metrics.drawMs>=0);
 }
 const before=await desk.locator('#board').evaluate(c=>c.toDataURL());
 const samples=[];
 for(let i=2;i<=6;i++){
  await new Promise(r=>setTimeout(r,90+i*91));
  const t=performance.now();scene.objects.find(x=>x.id==='caption').text='更新 '+i;rev=''+i;
  await Promise.all([desk,phone].map(p=>p.waitForFunction(expected=>document.body.dataset.revision===expected,rev)));
  samples.push(Math.round(performance.now()-t));
 }
 assert.notEqual(await desk.locator('#board').evaluate(c=>c.toDataURL()),before);
 assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 const lastMetrics=await readTiming(desk);
 await new Promise(r=>setTimeout(r,900));
 assert.ok(unchanged>0);
 assert.deepEqual(await readTiming(desk),lastMetrics,'unchanged responses must not replace timings');
 console.log(JSON.stringify({samplesMs:samples,requests:total,unchanged}));
}finally{await b.close();srv.close();}
