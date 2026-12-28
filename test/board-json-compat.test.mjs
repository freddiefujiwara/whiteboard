// 02A: the viewer, posting and PPT export validate and draw through the
// Board JSON common library. These tests pin the installed npm version and
// the v1 compatibility the switch relies on.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateBoard, SUPPORTED_SCHEMAS} from 'board-json';
import {addBoardSlide} from '../pptx.mjs';
import {validatePost,validateStoredBoard,jsonForEditor} from '../board-validation.mjs';
import {canonicalBoard} from '../board.mjs';

const installed = JSON.parse(readFileSync(new URL('../node_modules/board-json/package.json', import.meta.url)));
const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const repoBoard = JSON.parse(readFileSync(new URL('../board.json', import.meta.url)));
const obj = (o) => ({id: 'o', x: 0, y: 0, w: 10, h: 10, color: '#000000', ...o});
const v1 = (...objects) => ({schema: 1, demo: true, objects});
const rejects = (board, re) => assert.throws(() => validateBoard(board), re);

test('board-json comes from the pinned npm package', () => {
  assert.equal(own.dependencies['board-json'], '1.0.1');
  assert.equal(installed.name, 'board-json');
  assert.equal(installed.version, '1.0.1');
});

test('repo board.json and test fixtures validate; canonical form only adds default text', () => {
  const canonical = validateBoard(repoBoard);
  assert.equal(canonical.objects.length, repoBoard.objects.length);
  repoBoard.objects.forEach((o, i) => assert.deepEqual(canonical.objects[i], {...o, text: o.text ?? ''}));
  // Field order matches the Whiteboard canonical order (id,type,x,y,w,h,color,text[,src]).
  for (const o of canonical.objects) {
    assert.deepEqual(Object.keys(o), ['id', 'type', 'x', 'y', 'w', 'h', 'color', 'text', ...(o.type === 'image' ? ['src'] : [])]);
  }
  const fixture = v1(
    obj({id: 'r', type: 'rect', w: 100, h: 50, color: '#dbeafe'}),
    obj({id: 't', type: 'text', text: '見出し'}),
    obj({id: 'l', type: 'line', w: 100, h: 2}),
    obj({id: 'i', type: 'image', src: 'data:image/png;base64,AAAA'}),
  );
  assert.equal(validateBoard(fixture).objects.length, 4);
});

test('limits that already agree with the Whiteboard viewer', () => {
  rejects({...v1(), demo: false}, /Invalid Board JSON/);
  rejects({schema: 1, demo: true, objects: Array.from({length: 51}, (_, i) => obj({id: 'r' + i, type: 'rect'}))}, /Invalid Board JSON/);
  rejects({schema: 9, demo: true, objects: []}, /Unsupported/);
  rejects(v1(obj({type: 'star'})), /id or type/);
  rejects(v1(obj({type: 'image', src: 'https://example.invalid/a.png'})), /Invalid embedded image/);
  rejects(v1(obj({type: 'image', src: 'data:image/png;base64,' + 'A'.repeat(120000)})), /Invalid embedded image/);
});

// Differences the switch must decide explicitly (not silently): the common
// library is stricter than the current Fabric viewer, which only checks the
// scene envelope and image data URIs.
test('stricter in the common library (Whiteboard viewer currently accepts these)', () => {
  rejects(v1(obj({type: 'line', w: 300, h: 0})), /position or size/); // horizontal line with h=0
  rejects(v1(obj({type: 'line', w: 0, h: 300})), /position or size/); // vertical line with w=0
  rejects(v1(obj({type: 'rect', x: -5})), /position or size/);
  rejects(v1(obj({type: 'rect', x: 1801})), /position or size/);
  rejects(v1(obj({type: 'image', src: 'data:image/png;base64,AAA'})), /Invalid embedded image/); // not 4-char groups
  rejects(v1(obj({type: 'text', text: 'a'.repeat(201)})), /color or text/);
  rejects(v1(obj({type: 'rect', color: 'red'})), /color or text/);
  rejects(v1(obj({id: 'a b', type: 'rect'})), /id or type/);
  rejects(v1(obj({type: 'rect'}), obj({type: 'rect'})), /Duplicate/);
});

test('schema 2 is accepted by the library and by PPT export, and by Whiteboard posting', () => {
  assert.deepEqual([...SUPPORTED_SCHEMAS], [1, 2]);
  const board = {schema: 2, demo: true, objects: [obj({id: 'e', type: 'ellipse'})]};
  assert.equal(validateBoard(board).objects[0].type, 'ellipse');
  const calls = [];
  addBoardSlide({addSlide: () => ({addShape: (...a) => calls.push(a)}), shapes: {OVAL: 'ellipse'}}, board);
  assert.equal(calls[0][0], 'ellipse');
  assert.deepEqual(validatePost(JSON.stringify(board)),validateBoard(board));
});

test('schema 2 element animation is registered in the pinned library (1.0.1)', () => {
  assert.equal(installed.version, '1.0.1');
  const animated = validateBoard({schema: 2, demo: true, objects: [obj({type: 'rect', animation: {durationMs: 10, keyframes: [{t: 0}, {t: 10, opacity: 0}]}})]});
  assert.equal(animated.objects[0].animation.keyframes.length, 2);
  rejects({schema: 2, demo: true, objects: [obj({type: 'rect', animation: {}})]}, /animation/);
  // v1 has no animation field: like any unknown v1 field it is not carried into the canonical form.
  const v1Animated = validateBoard({schema: 1, demo: true, objects: [obj({type: 'rect', animation: {durationMs: 10, keyframes: [{t: 0}, {t: 10}]}})]});
  assert.equal('animation' in v1Animated.objects[0], false);
});

test('posting validates with the common library and keeps the v1 canonical form and history ID input', () => {
  const canonical = validatePost(JSON.stringify(repoBoard));
  assert.deepEqual(canonical, validateBoard(repoBoard));
  assert.equal(JSON.stringify(canonical), JSON.stringify(canonicalBoard(repoBoard)));
  // Everything the library rejects is rejected at posting time with a Japanese message.
  const cases = [
    [{...v1(), demo: false}, /Board JSON v1/],
    [{...v1(), orientation: 'sideways'}, /向き/],
    [v1(obj({type: 'star'})), /不正なオブジェクト/],
    [v1(obj({type: 'rect'}), obj({type: 'rect'})), /不正なオブジェクト/],
    [v1(null), /不正なオブジェクト/],
    [v1(obj({type: 'image', src: 'data:image/png;base64,AAA'})), /不正な画像/],
    [v1(obj({type: 'line', w: 300, h: 0})), /不正な位置/],
    [v1(obj({type: 'text', text: 'a'.repeat(201)})), /不正な位置・サイズ・色・テキスト/],
    [null, /Board JSON v1/],
  ];
  for (const [board, re] of cases) assert.throws(() => validatePost(JSON.stringify(board)), re);
  assert.throws(() => validatePost('x'.repeat(200001)), /大きすぎ/);
});

test('Faceboard idle screen is preserved by v2 history IDs and editing',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const fixture=JSON.parse(readFileSync(new URL('./fixtures/faceboard-idle-1.0.5.json',import.meta.url)));
 const canon=validateBoard(fixture);
 assert.deepEqual(validatePost(JSON.stringify(fixture)),canon);
 assert.deepEqual(canonicalBoard(fixture),canon);
 assert.deepEqual(canonicalBoard(fixture,fixture.objects),canon);
 assert.equal(await historyId(fixture),await historyId(canon));
 assert.equal(await historyId(canon),'aeeb05072d863f6663a522b940a871b7a87045a3d24e8e61fdde631933ccacdc');
 const edit={...canon,objects:canon.objects.map(o=>o.id==='state'?{...o,text:'編集中'}:o)};
 assert.notEqual(await historyId(edit),await historyId(canon));
 assert.deepEqual(validatePost(JSON.stringify(edit)).objects.find(o=>o.id==='left-eye').animation,canon.objects.find(o=>o.id==='left-eye').animation);
 assert.deepEqual(canonicalBoard(repoBoard,[]).objects,[]);
});

test('canonical expansion respects the raw editor limit but does not hide a stored v2 board',()=>{
 const frame=(t,fields={})=>({t,...fields});
 const scene={schema:2,demo:true,objects:Array.from({length:50},(_,i)=>({
  id:'t'+i,type:'ellipse',x:0,y:0,w:1,h:1,animation:{durationMs:63,keyframes:Array.from({length:64},(_,t)=>frame(t))}
 }))};
 const raw=JSON.stringify(scene),canon=validateBoard(scene);
 assert.ok(raw.length<200000);assert.ok(JSON.stringify(canon).length>200000);
 assert.throws(()=>validatePost(raw),/正規化後/);
 assert.deepEqual(validateStoredBoard(canon),canon);
 assert.equal(jsonForEditor(canon),JSON.stringify(canon));
 assert.equal(jsonForEditor(repoBoard),JSON.stringify(repoBoard,null,2));
 assert.equal(jsonForEditor({schema:2,demo:true,objects:[]}),JSON.stringify({schema:2,demo:true,objects:[]},null,2));
 assert.deepEqual(validateStoredBoard(repoBoard),validateBoard(repoBoard));
});
