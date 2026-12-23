// Convert an authored landscape or portrait board into an editable
// PowerPoint slide in its own orientation. Pure conversion only:
// the PptxGenJS class is injected so this module is testable in Node.
import {boardDimensions} from './board-size.mjs';
export const SLIDE_W = 13.333;
export const SLIDE_H = 7.5;
const SCALE = SLIDE_W / 1200; // inches per logical unit (same for x and y)
const PT = (SLIDE_H * 72) / 675; // points per logical unit

const inch = v => v * SCALE;
const hex = color => String(color).replace('#', '').toUpperCase();

export function addBoardSlide(pptx, board) {
  if (board?.schema !== 1 || !Array.isArray(board.objects)) throw Error('invalid scene');
  boardDimensions(board);
  const slide = pptx.addSlide();
  slide.background = {color: 'FFFFFF'};
  for (const o of board.objects) {
    const box = {x: inch(o.x), y: inch(o.y), w: inch(o.w), h: inch(o.h)};
    switch (o.type) {
      case 'rect':
        slide.addShape(pptx.shapes.ROUNDED_RECTANGLE, {
          ...box, rectRadius: inch(14),
          fill: {color: hex(o.color)}, line: {type: 'none'},
        });
        break;
      case 'text':
        slide.addText(o.text, {
          ...box, h: inch(o.h * 1.3),
          fontSize: Math.round(o.h * PT * 10) / 10,
          bold: true, color: hex(o.color), fontFace: 'Arial',
          valign: 'top', margin: 0, wrap: true,
        });
        break;
      case 'line':
        slide.addShape(pptx.shapes.LINE, {
          ...box, line: {color: hex(o.color), width: 4 * PT},
        });
        break;
      case 'image':
        slide.addImage({data: o.src, ...box});
        break;
      default:
        throw Error('unknown object');
    }
  }
  return slide;
}

export async function saveBoardAsPptx(board, PptxGenJS, fileName = 'whiteboard.pptx') {
  const pptx = new PptxGenJS();
  const {width} = boardDimensions(board);
  const portrait = width === 675;
  const name = portrait ? 'WB_9x16' : 'WB_16x9';
  pptx.defineLayout({name, width: portrait ? SLIDE_H : SLIDE_W, height: portrait ? SLIDE_W : SLIDE_H});
  pptx.layout = name;
  addBoardSlide(pptx, board);
  await pptx.writeFile({fileName});
}
