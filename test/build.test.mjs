import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
const run=promisify(execFile);
const dummy='https://script.google.com/macros/s/DUMMY/exec';
async function build(env){return run(process.execPath,['build.mjs'],{env:{...process.env,...env}})}
async function outDir(){return mkdtemp(join(tmpdir(),'wb-out-'))}
test('build writes bundle config and versioned html',async()=>{
 const out=await outDir();
 await build({OUT_DIR:out,BOARD_ENDPOINT:dummy,GOOGLE_CLIENT_ID:'dummy-client'});
 const config=await readFile(join(out,'config.js'),'utf8');
 assert.match(config,/DUMMY/);assert.match(config,/dummy-client/);
 assert.doesNotMatch(await readFile(join(out,'index.html'),'utf8'),/__WHITEBOARD_BUILD__/);
 assert.ok((await readFile(join(out,'app.js'))).length>1000);
 assert.match(await readFile(join(out,'404.html'),'utf8'),/location.replace/);
 assert.match(await readFile(join(out,'post/index.html'),'utf8'),/Board JSON v1/);
 assert.ok((await readFile(join(out,'post/app.js'))).length>1000);
 assert.match(await readFile(join(out,'magic/index.html'),'utf8'),/マジックリンク管理/);
 assert.ok((await readFile(join(out,'magic/app.js'))).length>1000);
});
test('build rejects non Apps Script endpoint',async()=>{
 await assert.rejects(build({OUT_DIR:await outDir(),BOARD_ENDPOINT:'https://example.com/exec'}),/expected an Apps Script/);
});
test('build falls back to config endpoint',async()=>{
 const original=await readFile('config.js','utf8');const out=await outDir();
 try{
  await writeFile('config.js',"window.BOARD_ENDPOINT='"+dummy+"';\n");
  await build({OUT_DIR:out,BOARD_ENDPOINT:'',GOOGLE_CLIENT_ID:''});
 }finally{await writeFile('config.js',original)}
 assert.match(await readFile(join(out,'config.js'),'utf8'),/DUMMY/);
});
test('build tolerates missing config',async()=>{
 const out=await outDir();
 await rename('config.js','config.js.bak');
 try{await build({OUT_DIR:out,BOARD_ENDPOINT:'',GOOGLE_CLIENT_ID:''});}
 finally{await rename('config.js.bak','config.js')}
 assert.match(await readFile(join(out,'config.js'),'utf8'),/BOARD_ENDPOINT=""/);
});
test('build defaults to dist',async()=>{
 const env={...process.env,BOARD_ENDPOINT:dummy};delete env.OUT_DIR;
 await run(process.execPath,['build.mjs'],{env});
 assert.match(await readFile('dist/config.js','utf8'),/DUMMY/);
});
test('the viewer bundle stays small and the PowerPoint library ships as its own file',async()=>{
 const {gzipSync}=await import('node:zlib');
 const out=await outDir();
 await build({OUT_DIR:out,BOARD_ENDPOINT:dummy,GOOGLE_CLIENT_ID:'dummy-client'});
 const app=await readFile(join(out,'app.js'));
 const pptx=await readFile(join(out,'pptx-lib.js'));
 // pptxgenjs used to be 85% of app.js (442 KB raw / 152 KB gzip); it now
 // loads only when the PPT button is pressed.
 assert.ok(gzipSync(app).length<60*1024,`app.js gzip ${gzipSync(app).length}`);
 assert.ok(app.length<150*1024,`app.js raw ${app.length}`);
 assert.ok(pptx.length>300*1024,`pptx-lib.js raw ${pptx.length}`);
 assert.ok(gzipSync(pptx).length>100*1024,`pptx-lib.js gzip ${gzipSync(pptx).length}`);
 for(const page of ['index.html','post/index.html','magic/index.html'])
  assert.doesNotMatch(await readFile(join(out,page),'utf8'),/accounts\.google\.com/,`${page} loads the Google library up front`);
});
test('the held-input textarea stays hidden while the sync strip is shown',async()=>{
 // The strip is visible while the transport confirmation is pending, and the
 // textarea carries an inline display:block, so its [hidden] rule must win.
 const out=await outDir();
 await build({OUT_DIR:out,BOARD_ENDPOINT:dummy,GOOGLE_CLIENT_ID:'dummy-client'});
 const html=await readFile(join(out,'index.html'),'utf8');
 assert.match(html,/#journal-held-output\[hidden\]\{display:none!important\}/);
});

