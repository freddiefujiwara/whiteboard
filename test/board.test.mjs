import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const fixture=JSON.parse(readFileSync('board.json','utf8'));
const source=readFileSync('source.mjs','utf8');
const journal=readFileSync('journal-viewer.mjs','utf8');
const transport=readFileSync('unified-journal-client.mjs','utf8');
const html=readFileSync('index.html','utf8');
const config=readFileSync('config.js','utf8');
test('dummy board fixture is a synthetic scene the viewer accepts',()=>{
 assert.equal(fixture.schema,1);
 assert.equal(fixture.demo,true);
 assert.ok(fixture.objects.length>0&&fixture.objects.length<=50);
 for(const o of fixture.objects)assert.ok(['rect','text','line','image'].includes(o.type));
});
test('viewer polls for a new revision and never carries the write key',()=>{
 assert.match(journal,/setInterval\(poll,4000\)/);
 assert.match(transport,/journal_read_view/);
 assert.doesNotMatch(source+journal+transport+html+config,/BOARD_WRITE_KEY/);
 assert.doesNotMatch(source,/installLocalHistory|installArchive|installLiveFeed/);
 assert.match(html,/id="board"/);
 assert.match(html,/id="status"/);
 assert.doesNotMatch(html,/copy-text|文字をコピー/);
 assert.match(html,/id="text-layer"/);
 assert.match(html,/\.wb-text\{[^}]*color:transparent[^}]*user-select:text[^}]*-webkit-touch-callout:default/);
});

test('normal browser bundles contain no retired controller or legacy wire mutation/read actions',async()=>{
 const {build}=await import('esbuild');
 for(const entry of ['source.mjs','post.mjs']){
  const result=await build({entryPoints:[entry],bundle:true,platform:'browser',write:false,minify:true,metafile:true});
  assert.ok(Object.keys(result.metafile.inputs).every(f=>!f.includes('test-support/retired')));
  const code=result.outputFiles[0].text;
  for(const action of ['read_view','publish_view','history_update','history_prepare_edit','history_restore','write_view','history_put','fallback_get','fallback_ack','history_list','insert_history','delete_history'])assert.ok(!code.includes(JSON.stringify(action)),entry+' includes retired wire action '+action);
 }
});
