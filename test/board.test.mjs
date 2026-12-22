import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const fixture=JSON.parse(readFileSync('board.json','utf8'));
const source=readFileSync('source.mjs','utf8');
const html=readFileSync('index.html','utf8');
const config=readFileSync('config.js','utf8');
test('dummy board fixture is a synthetic scene the viewer accepts',()=>{
 assert.equal(fixture.schema,1);
 assert.equal(fixture.demo,true);
 assert.ok(fixture.objects.length>0&&fixture.objects.length<=50);
 for(const o of fixture.objects)assert.ok(['rect','text','line','image'].includes(o.type));
});
test('viewer polls for a new revision and never carries the write key',()=>{
 assert.match(source,/after/);
 assert.match(source,/500/);
 assert.doesNotMatch(source+html+config,/BOARD_WRITE_KEY/);
 assert.match(html,/id="board"/);
 assert.match(html,/id="status"/);
 assert.doesNotMatch(html,/copy-text|文字をコピー/);
 assert.match(html,/id="text-layer"/);
 assert.match(html,/\.wb-text\{[^}]*color:transparent[^}]*user-select:text[^}]*-webkit-touch-callout:default/);
});
