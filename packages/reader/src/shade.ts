/** Colours that run (ISO 32000-2, 8.7.4.5) on a canvas. */
import { apply, invert, multiply, type Matrix } from './matrix.js';
import type { Context } from './painter.js';
import type { Shading, ShadingPaint } from './shading.js';

/**
 * Covers the whole surface with a shading. `matrix` takes the shading's space
 * to pixels, `own` is an empty surface to prepare it on (put back into `spare`).
 * As a pattern the shading shows its background where it paints nothing.
 */
export function fillShading(context: Context, shading: Shading, matrix: Matrix, own: Context, pattern: boolean, spare: Context[]): void {
  const { width, height } = context.canvas;
  const { paint, bbox, background } = shading;
  own.save();
  if (paint.kind === 'mesh' || paint.kind === 'function') {
    const pixels = own.createImageData(width, height);
    if (paint.kind === 'mesh') drawTriangles(pixels, paint, matrix);
    else drawFunction(pixels, paint, matrix);
    own.putImageData(pixels, 0, 0);
    if (bbox) {
      own.globalCompositeOperation = 'destination-in';
      own.setTransform(...matrix);
      own.fillRect(...boxOf(bbox));
    }
  } else {
    own.setTransform(...matrix);
    if (bbox) {
      own.beginPath();
      own.rect(...boxOf(bbox));
      own.clip();
    }
    fillGradient(own, paint, matrix);
  }
  own.restore();
  if (pattern && background) {
    own.setTransform(1, 0, 0, 1, 0, 0);
    own.globalCompositeOperation = 'destination-over';
    own.fillStyle = `rgb(${background.join(' ')})`;
    own.fillRect(0, 0, width, height);
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(own.canvas, 0, 0);
  spare.push(own);
}

const boxOf = (box: number[]): [number, number, number, number] => [box[0]!, box[1]!, box[2]! - box[0]!, box[3]! - box[1]!];

/** Undefined for a shading that is more than a gradient. */
export function gradientOf(context: Context, paint: ShadingPaint): CanvasGradient | undefined {
  if (paint.kind !== 'axial' && paint.kind !== 'radial') return undefined;
  const gradient = paint.kind === 'axial' ? context.createLinearGradient(...paint.from, ...paint.to) : context.createRadialGradient(...paint.from, ...paint.to);
  if (!paint.extend[0]) gradient.addColorStop(0, 'transparent');
  for (const [offset, color] of paint.stops) gradient.addColorStop(Math.min(1, Math.max(0, offset)), color);
  if (!paint.extend[1]) gradient.addColorStop(1, 'transparent');
  return gradient;
}

/** Fills everything visible with a gradient; the context stands in the gradient's space already. */
export function fillGradient(context: Context, paint: Extract<ShadingPaint, { kind: 'axial' | 'radial' }>, matrix: Matrix): void {
  const back = invert(matrix);
  if (!back) return;
  context.fillStyle = gradientOf(context, paint)!;
  const { width, height } = context.canvas;
  const corners = [apply(back, 0, 0), apply(back, width, 0), apply(back, 0, height), apply(back, width, height)];
  const left = Math.min(...corners.map(([x]) => x));
  const top = Math.min(...corners.map(([, y]) => y));
  context.fillRect(left, top, Math.max(...corners.map(([x]) => x)) - left, Math.max(...corners.map(([, y]) => y)) - top);
}

function drawFunction({ data, width, height }: ImageData, paint: Extract<ShadingPaint, { kind: 'function' }>, matrix: Matrix): void {
  const back = invert(multiply(matrix, paint.matrix as unknown as Matrix));
  if (!back) return;
  const [x0, x1, y0, y1] = paint.domain;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [u, v] = apply(back, x + 0.5, y + 0.5);
      if (u < x0 || u > x1 || v < y0 || v > y1) continue;
      const at = (y * width + x) * 4;
      const [red, green, blue] = paint.at(u, v);
      data[at] = red;
      data[at + 1] = green;
      data[at + 2] = blue;
      data[at + 3] = 255;
    }
  }
}

/** Each triangle row by row, its colour between those of the corners. */
function drawTriangles({ data, width, height }: ImageData, { triangles, colors }: Extract<ShadingPaint, { kind: 'mesh' }>, matrix: Matrix): void {
  for (let t = 0; t * 6 + 5 < triangles.length; t++) {
    const [ax, ay] = apply(matrix, triangles[t * 6]!, triangles[t * 6 + 1]!);
    const [bx, by] = apply(matrix, triangles[t * 6 + 2]!, triangles[t * 6 + 3]!);
    const [cx, cy] = apply(matrix, triangles[t * 6 + 4]!, triangles[t * 6 + 5]!);
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (!area || !Number.isFinite(area)) continue;
    const c = t * 9;
    const bottom = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
    const right = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
    const left = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    // A little over the edge, so that no seam shows between neighbours.
    const edge = -0.75 / Math.sqrt(Math.abs(area) + 1);
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const v = ((x + 0.5 - ax) * (cy - ay) - (cx - ax) * (y + 0.5 - ay)) / area;
        const w = ((bx - ax) * (y + 0.5 - ay) - (x + 0.5 - ax) * (by - ay)) / area;
        const u = 1 - v - w;
        if (u < edge || v < edge || w < edge) continue;
        const at = (y * width + x) * 4;
        for (let i = 0; i < 3; i++) data[at + i] = u * colors[c + i]! + v * colors[c + 3 + i]! + w * colors[c + 6 + i]!;
        data[at + 3] = 255;
      }
    }
  }
}
