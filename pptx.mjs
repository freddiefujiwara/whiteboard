// Convert an authored landscape or portrait board into an editable
// PowerPoint slide in its own orientation. Pure conversion only:
// the PptxGenJS class is injected so this module is testable in Node.
//
// The board is validated by the Board JSON common library first, so PPT
// export accepts exactly what the viewer draws. A slide is a still image of
// the board at time 0: an animated element is placed in its t=0 state
// (offset, scale, rotation, opacity and image), the same frame the viewer
// shows, and never in a later keyframe.
import {validateBoard,boardDimensions,staticAnimationState} from './vendor/board-json/index.mjs';
export const SLIDE_W = 13.333;
export const SLIDE_H = 7.5;
const SCALE = SLIDE_W / 1200; // inches per logical unit (same for x and y)
const PT = (SLIDE_H * 72) / 675; // points per logical unit

const inch = v => v * SCALE;
const hex = color => String(color).replace('#', '').toUpperCase();

function canonicalScene(board) {
  try { return validateBoard(board); }
  catch (e) { throw Error('invalid scene: ' + e.message); }
}

// Time-0 placement of one element, in logical units. Scale applies about
// the element centre, then the translation; PowerPoint rotates a shape
// about its own centre, which matches the common renderer.
export function timeZeroPlacement(o) {
  const s = staticAnimationState(o);
  const w = o.w * s.scaleX, h = o.h * s.scaleY;
  const x = o.x + o.w / 2 + s.translateX - w / 2, y = o.y + o.h / 2 + s.translateY - h / 2;
  return {x, y, w, h, scaleX: s.scaleX, scaleY: s.scaleY, rotation: s.rotation, opacity: s.opacity, src: s.src};
}

const rotate = deg => ((deg % 360) + 360) % 360;

export function addBoardSlide(pptx, board) {
  const scene = canonicalScene(board);
  const slide = pptx.addSlide();
  slide.background = {color: 'FFFFFF'};
  for (const o of scene.objects) {
    const p = timeZeroPlacement(o);
    // Invisible at time 0 (scaled to nothing or fully transparent).
    if (p.w === 0 || p.h === 0 || p.opacity === 0) continue;
    const box = {x: inch(p.x), y: inch(p.y), w: inch(p.w), h: inch(p.h)};
    const transparency = Math.round((1 - p.opacity) * 100);
    const extra = {...(p.rotation === 0 ? {} : {rotate: rotate(p.rotation)})};
    const fill = {color: hex(o.color), ...(transparency ? {transparency} : {})};
    switch (o.type) {
      case 'rect':
        slide.addShape(pptx.shapes.ROUNDED_RECTANGLE, {
          ...box, ...extra, rectRadius: inch(14 * Math.min(p.scaleX, p.scaleY)),
          fill, line: {type: 'none'},
        });
        break;
      case 'text':
        slide.addText(o.text, {
          ...box, ...extra, h: inch(p.h * 1.3),
          fontSize: Math.round(o.h * p.scaleY * PT * 10) / 10,
          bold: true, color: hex(o.color), ...(transparency ? {transparency} : {}), fontFace: 'Arial',
          valign: 'top', margin: 0, wrap: true,
        });
        break;
      case 'line':
        slide.addShape(pptx.shapes.LINE, {
          ...box, ...extra, line: {color: hex(o.color), width: 4 * PT, ...(transparency ? {transparency} : {})},
        });
        break;
      case 'image':
        slide.addImage({data: p.src, ...box, ...extra, ...(transparency ? {transparency} : {})});
        break;
      case 'ellipse':
        slide.addShape(pptx.shapes.OVAL, {...box, ...extra, fill, line: {type: 'none'}});
        break;
      default: // polygon: the only other type the common library accepts
        slide.addShape(pptx.shapes.CUSTOM_GEOMETRY, {
          ...box, ...extra, fill, line: {type: 'none'},
          points: [...o.points.map(([u, v]) => ({x: u * box.w, y: v * box.h})), {close: true}],
        });
    }
  }
  return slide;
}

export async function saveBoardAsPptx(board, PptxGenJS, fileName = 'whiteboard.pptx') {
  const scene = canonicalScene(board);
  const pptx = new PptxGenJS();
  const {width} = boardDimensions(scene);
  const portrait = width === 675;
  const name = portrait ? 'WB_9x16' : 'WB_16x9';
  pptx.defineLayout({name, width: portrait ? SLIDE_H : SLIDE_W, height: portrait ? SLIDE_W : SLIDE_H});
  pptx.layout = name;
  addBoardSlide(pptx, scene);
  await pptx.writeFile({fileName});
}
