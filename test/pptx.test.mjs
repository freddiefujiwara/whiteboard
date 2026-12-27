import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {addBoardSlide, saveBoardAsPptx, SLIDE_W, SLIDE_H} from '../pptx.mjs';

const html = readFileSync('index.html', 'utf8');
const source = readFileSync('source.mjs', 'utf8');

function fakePptx() {
  const calls = [];
  const slide = {
    addShape: (shape, opts) => calls.push(['shape', shape, opts]),
    addText: (text, opts) => calls.push(['text', text, opts]),
    addImage: opts => calls.push(['image', opts]),
  };
  class Fake {
    constructor() { this.shapes = {ROUNDED_RECTANGLE: 'roundRect', LINE: 'line', OVAL: 'ellipse', CUSTOM_GEOMETRY: 'custGeom'}; }
    defineLayout(layout) { calls.push(['layout', layout]); }
    set layout(name) { calls.push(['useLayout', name]); }
    addSlide() { return slide; }
    async writeFile(opts) { calls.push(['write', opts]); }
  }
  return {Fake, calls, slide};
}

const board = {schema: 1, demo: true, objects: [
  {id: 'r', type: 'rect', x: 120, y: 67.5, w: 240, h: 135, color: '#dbeafe'},
  {id: 't', type: 'text', x: 136, y: 85, w: 208, h: 25, color: '#142e4d', text: '見出し'},
  {id: 'l', type: 'line', x: 360, y: 135, w: 60, h: 2, color: '#334155'},
  {id: 'i', type: 'image', x: 0, y: 0, w: 120, h: 67.5, color: '#000000', src: 'data:image/png;base64,AAAA'},
]};

test('converts every object type to an editable shape', () => {
  const {Fake, calls} = fakePptx();
  const pptx = new Fake();
  const slide = addBoardSlide(pptx, board);
  assert.equal(slide.background.color, 'FFFFFF');
  const [, rectShape, rect] = calls[0];
  assert.equal(rectShape, 'roundRect');
  assert.ok(Math.abs(rect.x - 1.3333) < 0.001);
  assert.ok(Math.abs(rect.w - 2.6666) < 0.001);
  assert.equal(rect.fill.color, 'DBEAFE');
  const [, text, textOpts] = calls[1];
  assert.equal(text, '見出し');
  assert.equal(textOpts.fontSize, 20); // 25 logical units * 0.8 pt
  assert.equal(textOpts.color, '142E4D');
  assert.equal(textOpts.bold, true);
  const [, lineShape, line] = calls[2];
  assert.equal(lineShape, 'line');
  assert.equal(line.line.color, '334155');
  const [, image] = calls[3];
  assert.equal(image.data, 'data:image/png;base64,AAAA');
});

test('rejects what the common library rejects, before adding a slide', () => {
  const {Fake, calls} = fakePptx();
  assert.throws(() => addBoardSlide(new Fake(), null), /invalid scene: Invalid Board JSON/);
  assert.throws(() => addBoardSlide(new Fake(), {schema: 2, objects: []}), /invalid scene/);
  assert.throws(() => addBoardSlide(new Fake(), {schema: 1}), /invalid scene/);
  assert.throws(
    () => addBoardSlide(new Fake(), {schema: 1, demo: true, objects: [{id: 'x', type: 'star', x: 0, y: 0, w: 1, h: 1, color: '#000000'}]}),
    /invalid scene: Invalid object id or type/);
  assert.throws(
    () => addBoardSlide(new Fake(), {schema: 1, demo: true, objects: [{id: 'x', type: 'line', x: 0, y: 0, w: 10, h: 0, color: '#000000'}]}),
    /invalid scene: Invalid object position or size/);
  assert.equal(calls.length, 0);
});

test('saves a 16:9 pptx with the default and a custom file name', async () => {
  const a = fakePptx();
  await saveBoardAsPptx(board, a.Fake);
  assert.deepEqual(a.calls[0], ['layout', {name: 'WB_16x9', width: SLIDE_W, height: SLIDE_H}]);
  assert.deepEqual(a.calls[1], ['useLayout', 'WB_16x9']);
  assert.deepEqual(a.calls.at(-1), ['write', {fileName: 'whiteboard.pptx'}]);
  const b = fakePptx();
  await saveBoardAsPptx(board, b.Fake, 'board.pptx');
  assert.deepEqual(b.calls.at(-1), ['write', {fileName: 'board.pptx'}]);
});

test('header button exists, starts hidden, and is wired in the viewer', () => {
  assert.match(html, /id="pptx-save"[^>]*hidden[^>]*>PPT</);
  assert.match(source, /pptx-save/);
  assert.match(source, /saveBoardAsPptx/);
});

test('portrait PPTX uses a portrait layout and keeps coordinates editable', async()=>{
 const a=fakePptx();
 await saveBoardAsPptx({...board,orientation:'portrait'},a.Fake);
 assert.deepEqual(a.calls[0],['layout',{name:'WB_9x16',width:SLIDE_H,height:SLIDE_W}]);
 assert.deepEqual(a.calls[1],['useLayout','WB_9x16']);
 assert.ok(Math.abs(a.calls[2][2].x-1.3333)<0.001);
 assert.throws(()=>addBoardSlide(new a.Fake(),{...board,orientation:'invalid'}),/invalid scene: Invalid board orientation/);
 await assert.rejects(saveBoardAsPptx({...board,orientation:'invalid'},a.Fake),/invalid scene/);
});

const png = 'data:image/png;base64,AAAA', webp = 'data:image/webp;base64,BBBB';
const v2 = {schema: 2, demo: true, objects: [
  {id: 'e', type: 'ellipse', x: 100, y: 100, w: 200, h: 100, color: '#ff0000'},
  {id: 'p', type: 'polygon', x: 0, y: 0, w: 120, h: 120, color: '#00ff00', points: [[0, 0], [1, 0], [0.5, 1]]},
  // t=0 is offset, scaled, rotated and half transparent; later frames must not leak into the still slide.
  {id: 'r', type: 'rect', x: 100, y: 100, w: 100, h: 50, color: '#0000ff',
    animation: {durationMs: 1000, keyframes: [{t: 0, translateX: 60, translateY: -30, scaleX: 2, scaleY: 0.5, rotation: -90, opacity: 0.5}, {t: 1000, translateX: 600, opacity: 1}]}},
  {id: 't', type: 'text', x: 0, y: 300, w: 300, h: 50, color: '#111111', text: '動く文字',
    animation: {durationMs: 500, iterations: 'infinite', keyframes: [{t: 0, scaleY: 2, opacity: 0.8}, {t: 500, scaleY: 1}]}},
  {id: 'l', type: 'line', x: 0, y: 400, w: 100, h: 2, color: '#333333', animation: {durationMs: 500, keyframes: [{t: 0, opacity: 0.25}, {t: 500}]}},
  // Image switching at t=0 exports the switched image; switching later keeps its own src.
  {id: 'i', type: 'image', x: 0, y: 0, w: 120, h: 67.5, src: png, animation: {durationMs: 1000, keyframes: [{t: 0, src: webp}, {t: 1000, src: png}]}},
  {id: 'j', type: 'image', x: 0, y: 0, w: 120, h: 67.5, src: png, animation: {durationMs: 1000, keyframes: [{t: 0, opacity: 0.9}, {t: 1000, src: webp}]}},
  // Invisible at time 0: skipped instead of exported.
  {id: 'z', type: 'rect', x: 0, y: 0, w: 10, h: 10, color: '#000000', animation: {durationMs: 100, keyframes: [{t: 0, opacity: 0}, {t: 100, opacity: 1}]}},
  {id: 'y', type: 'rect', x: 0, y: 0, w: 10, h: 10, color: '#000000', animation: {durationMs: 100, keyframes: [{t: 0, scaleX: 0}, {t: 100, scaleX: 1}]}},
]};

test('schema 2 shapes and animated elements export their time-0 state', () => {
  const {Fake, calls} = fakePptx();
  addBoardSlide(new Fake(), v2);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  const inch = v => v * 13.333 / 1200;
  assert.equal(calls.length, 7);
  const [[, oval, e], [, geom, p], [, round, r], [, text, t], [, line, l], [, i], [, j]] = calls;
  assert.equal(oval, 'ellipse'); near(e.x, inch(100)); near(e.w, inch(200)); assert.equal(e.fill.color, 'FF0000'); assert.equal(e.rotate, undefined);
  assert.equal(geom, 'custGeom'); near(p.w, inch(120));
  assert.deepEqual(p.points.at(-1), {close: true});
  near(p.points[1].x, inch(120)); near(p.points[2].x, inch(60)); near(p.points[2].y, inch(120));
  assert.equal(round, 'roundRect');
  // Scale about the centre (150,125): 200x25, then translate (60,-30).
  near(r.w, inch(200)); near(r.h, inch(25)); near(r.x, inch(150 + 60 - 100)); near(r.y, inch(125 - 30 - 12.5));
  assert.equal(r.rotate, 270); assert.deepEqual(r.fill, {color: '0000FF', transparency: 50}); near(r.rectRadius, inch(7));
  assert.equal(text, '動く文字'); assert.equal(t.fontSize, 80); near(t.h, inch(100 * 1.3)); assert.equal(t.transparency, 20);
  assert.equal(line, 'line'); assert.equal(l.line.transparency, 75);
  assert.equal(i.data, webp); assert.equal(i.transparency, undefined); assert.equal(j.data, png); assert.equal(j.transparency, 10);
});

test('a portrait schema 2 board saves through the same time-0 conversion', async () => {
  const a = fakePptx();
  await saveBoardAsPptx({...v2, orientation: 'portrait'}, a.Fake);
  assert.deepEqual(a.calls[0], ['layout', {name: 'WB_9x16', width: SLIDE_H, height: SLIDE_W}]);
  assert.equal(a.calls.filter(c => c[0] === 'shape' || c[0] === 'text' || c[0] === 'image').length, 7);
});
