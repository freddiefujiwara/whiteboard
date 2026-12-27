import {boardDimensions, fitViewport} from './geometry.mjs';
import {validateBoard} from './validation.mjs';
import {drawShape} from './shapes.mjs';

/** Decode before drawing: invalid images reject instead of partially painting. */
export async function decodeDataImage(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

export async function prepareBoard(input, {loadImage = decodeDataImage} = {}) {
  const board = validateBoard(input);
  const images = new Map();
  for (const object of board.objects) {
    if (object.type === 'image' && !images.has(object.src)) images.set(object.src, Promise.resolve().then(() => loadImage(object.src)));
  }
  const decoded = await Promise.all(Array.from(images, async ([src, pending]) => [src, await pending]));
  return {board, dimensions: boardDimensions(board), images: new Map(decoded)};
}

/** Wrap plain text in logical pixels, including Japanese and emoji. */
export function wrapText(text, maxWidth, measure) {
  const lines = [];
  for (const paragraph of text.split(/\r\n|[\r\n\u2028\u2029]/u)) {
    let line = '';
    // Keep Japanese closing punctuation with its preceding character where possible.
    for (const char of paragraph.match(/.[、。！？」』）】]*/gu) ?? []) {
      if (line && measure(line + char) > maxWidth) {
        lines.push(line);
        line = char;
      } else line += char;
    }
    lines.push(line);
  }
  return lines;
}

const DEFAULT_STYLE = Object.freeze({background: '#ffffff', rectRadius: 14, lineWidth: 4, fontFamily: 'Arial, sans-serif', fontWeight: 600, lineHeight: 1.2});

function drawText(ctx, object, dimensions, style) {
  const width = Math.min(object.w, dimensions.width - object.x);
  const height = dimensions.height - object.y;
  if (width <= 0 || height <= 0) return;
  ctx.save();
  try {
    ctx.beginPath();
    ctx.rect(object.x, object.y, width, height);
    ctx.clip();
    ctx.font = `${style.fontWeight} ${object.h}px ${style.fontFamily}`;
    ctx.textBaseline = 'top';
    const spacing = object.h * style.lineHeight;
    const lines = wrapText(object.text, width, value => ctx.measureText(value).width);
    const visible = Math.max(0, Math.floor((height - object.h) / spacing) + 1);
    lines.slice(0, visible).forEach((line, i) => ctx.fillText(line, object.x, object.y + spacing * i, width));
  } finally { ctx.restore(); }
}

/** Single-object renderer, in board coordinates. Keep shape and animation extensions here or in imported modules. */
export function drawObject(ctx, object, dimensions, images, style = DEFAULT_STYLE) {
  ctx.save();
  try {
    ctx.fillStyle = ctx.strokeStyle = object.color;
    switch (object.type) {
      case 'rect':
        ctx.beginPath();
        ctx.roundRect(object.x, object.y, object.w, object.h, Math.min(style.rectRadius, object.w / 2, object.h / 2));
        ctx.fill();
        break;
      case 'line':
        ctx.lineWidth = style.lineWidth;
        ctx.beginPath();
        ctx.moveTo(object.x, object.y);
        ctx.lineTo(object.x + object.w, object.y + object.h);
        ctx.stroke();
        break;
      case 'text': drawText(ctx, object, dimensions, style); break;
      case 'image': ctx.drawImage(images.get(object.src), object.x, object.y, object.w, object.h); break;
      case 'ellipse':
      case 'polygon': drawShape(ctx, object); break;
      default: throw new TypeError('Unsupported board object type');
    }
  } finally { ctx.restore(); }
}

/** Draw a prepared scene onto a full-viewport Canvas, with an aspect-fit logical board. */
export function renderBoard(canvas, prepared, options = {}) {
  const {width = canvas.clientWidth, height = canvas.clientHeight, pixelRatio = globalThis.devicePixelRatio ?? 1, style: styleOverrides = {}} = options;
  const {board, dimensions, images} = prepared;
  const view = fitViewport(width, height, dimensions);
  if (!Number.isFinite(pixelRatio) || pixelRatio <= 0 || pixelRatio > 8) throw new RangeError('Invalid pixel ratio');
  const pixelsWide = Math.round(width * pixelRatio), pixelsHigh = Math.round(height * pixelRatio);
  if (pixelsWide < 1 || pixelsHigh < 1 || pixelsWide * pixelsHigh > 32_000_000 || pixelsWide > 16384 || pixelsHigh > 16384) {
    throw new RangeError('Canvas dimensions exceed limit');
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  const style = {...DEFAULT_STYLE, ...styleOverrides};
  // Resizing resets the context; do it only if necessary. Always clear every pixel.
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
  ctx.save();
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pixelsWide, pixelsHigh);
    ctx.fillStyle = style.background;
    ctx.fillRect(0, 0, pixelsWide, pixelsHigh);
    const sx = pixelsWide / width, sy = pixelsHigh / height;
    ctx.setTransform(view.scale * sx, 0, 0, view.scale * sy, view.left * sx, view.top * sy);
    ctx.beginPath();
    ctx.rect(0, 0, dimensions.width, dimensions.height);
    ctx.clip();
    for (const object of board.objects) drawObject(ctx, object, dimensions, images, style);
  } finally { ctx.restore(); }
  return view;
}
