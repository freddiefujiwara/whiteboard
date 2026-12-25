import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';

test('dedicated stage build requires external named output, rejects ordinary source/dist and symlink aliases',async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'wb-stage-build-'));
 t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const build=out=>spawnSync(process.execPath,['scripts/build-unified-stage.mjs'],{env:{...process.env,UNIFIED_STAGE_OUT:out},encoding:'utf8'});
 assert.notEqual(build('').status,0);
 assert.notEqual(build(path.join(tmp,'other')).status,0);
 assert.notEqual(build(path.resolve('dist/unified-stage')).status,0);
 // A symlink to the source root is refused before writing any files.
 const alias=path.join(tmp,'unified-stage');await fs.symlink(process.cwd(),alias);assert.notEqual(build(alias).status,0);await fs.unlink(alias);
 const result=build(alias);assert.equal(result.status,0,result.stderr);
 const html=await fs.readFile(path.join(alias,'index.html'),'utf8'),bundle=await fs.readFile(path.join(alias,'app.js'),'utf8'),cfg=await fs.readFile(path.join(alias,'config.example.js'),'utf8');
 assert.match(html,/ステージング専用/);assert.match(html,/\.wb-inline-input/);
 assert.ok(!html.includes('__WHITEBOARD_STYLE__'));assert.ok(!html.includes('accounts.google.com'));
 assert.match(bundle,/Web Locks/);assert.equal(cfg,'window.WHITEBOARD_UNIFIED_STAGE=null;\n');
 assert.deepEqual((await fs.readdir(alias)).sort(),['app.js','config.example.js','index.html']);
});
