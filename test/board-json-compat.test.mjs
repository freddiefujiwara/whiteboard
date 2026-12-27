// 02A preparation: pin how the existing Whiteboard v1 viewer/PPT boards behave
// under the Board JSON common library before the viewer is switched to it.
// Nothing here changes runtime behaviour; source.mjs/pptx.mjs are untouched.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {validateBoard, SUPPORTED_SCHEMAS} from '../vendor/board-json/index.mjs';
import {addBoardSlide} from '../pptx.mjs';

const vendor = new URL('../vendor/board-json/', import.meta.url);
const lock = JSON.parse(readFileSync(new URL('lock.json', vendor)));
const repoBoard = JSON.parse(readFileSync(new URL('../board.json', import.meta.url)));
const obj = (o) => ({id: 'o', x: 0, y: 0, w: 10, h: 10, color: '#000000', ...o});
const v1 = (...objects) => ({schema: 1, demo: true, objects});
const rejects = (board, re) => assert.throws(() => validateBoard(board), re);

test('vendored board-json matches the SHA-pinned published manifest', () => {
  assert.match(lock.commit, /^[0-9a-f]{40}$/);
  assert.ok(Object.keys(lock.hashes).length >= 6);
  for (const [file, hash] of Object.entries(lock.hashes)) {
    const actual = createHash('sha256').update(readFileSync(new URL(file, vendor))).digest('hex');
    assert.equal(actual, hash, file);
  }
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

test('schema 2 is accepted by the library but not yet by Whiteboard PPT export', () => {
  assert.deepEqual([...SUPPORTED_SCHEMAS], [1, 2]);
  const board = {schema: 2, demo: true, objects: [obj({id: 'e', type: 'ellipse'})]};
  assert.equal(validateBoard(board).objects[0].type, 'ellipse');
  assert.throws(() => addBoardSlide({addSlide: () => ({}), shapes: {}}, board), /invalid scene/);
});

test('schema 2 element animation still fails closed in the pinned library', () => {
  rejects({schema: 2, demo: true, objects: [obj({type: 'rect', animation: {}})]}, /animation/);
});

test.todo('02A: PPT export of an animated schema 2 board uses the time-0 state (after animation side of 01-1C)');
test.todo('02A: viewer renders via prepareBoard/renderBoard with pixel parity to the Fabric viewer on representative boards');
