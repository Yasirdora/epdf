/** Affine maps as PDF writes them: [a b c d e f] takes (x, y) to (ax + cy + e, bx + dy + f). */
import type { Page } from './file.js';

export type Matrix = readonly [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** First `inner`, then `outer`. */
export function multiply(outer: Matrix, inner: Matrix): Matrix {
  const [a, b, c, d, e, f] = outer;
  const [A, B, C, D, E, F] = inner;
  return [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
}

export function apply([a, b, c, d, e, f]: Matrix, x: number, y: number): [number, number] {
  return [a * x + c * y + e, b * x + d * y + f];
}

/** Undefined for a map that flattens everything onto a line. */
export function invert([a, b, c, d, e, f]: Matrix): Matrix | undefined {
  const size = a * d - b * c;
  if (!size || !Number.isFinite(size)) return undefined;
  return [d / size, -b / size, -c / size, a / size, (c * f - d * e) / size, (b * e - a * f) / size];
}

export function toMatrix(numbers: readonly number[] | undefined): Matrix {
  return numbers && numbers.length >= 6 ? (numbers.slice(0, 6) as unknown as Matrix) : IDENTITY;
}

/** The size of a page as it is seen, turned the way /Rotate asks, in points. */
export function pageSize({ box, rotate, unit }: Page): { width: number; height: number } {
  const width = (box[2] - box[0]) * unit;
  const height = (box[3] - box[1]) * unit;
  return rotate % 180 ? { width: height, height: width } : { width, height };
}

/** From the page's own units to what is seen: the origin top left, y downwards, one unit a point times `scale`. */
export function pageMatrix({ box: [left, bottom, right, top], rotate, unit }: Page, scale = 1): Matrix {
  const s = unit * scale;
  switch (rotate) {
    case 90:
      return [0, s, s, 0, -bottom * s, -left * s];
    case 180:
      return [-s, 0, 0, s, right * s, -bottom * s];
    case 270:
      return [0, -s, -s, 0, top * s, right * s];
    default:
      return [s, 0, 0, -s, -left * s, top * s];
  }
}
