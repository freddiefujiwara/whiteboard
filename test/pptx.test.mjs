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
    constructor() { this.shapes = {ROUNDED_RECTANGLE: 'roundRect', LINE: 'line'}; }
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

test('rejects invalid scenes and unknown objects', () => {
  const {Fake} = fakePptx();
  assert.throws(() => addBoardSlide(new Fake(), null), /invalid scene/);
  assert.throws(() => addBoardSlide(new Fake(), {schema: 2, objects: []}), /invalid scene/);
  assert.throws(() => addBoardSlide(new Fake(), {schema: 1}), /invalid scene/);
  assert.throws(
    () => addBoardSlide(new Fake(), {schema: 1, objects: [{id: 'x', type: 'star', x: 0, y: 0, w: 1, h: 1, color: '#000000'}]}),
    /unknown object/);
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
 assert.throws(()=>addBoardSlide(new a.Fake(),{...board,orientation:'invalid'}),/invalid orientation/);
});
