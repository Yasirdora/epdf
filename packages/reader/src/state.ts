/** The graphics state (ISO 32000-2, 8.4). */
import type { ColorSpace } from './color.js';
import type { Font } from './font.js';
import { IDENTITY, type Matrix } from './matrix.js';
import type { Dict, Stream } from './objects.js';

export interface Paint {
  space: ColorSpace | undefined;
  css: string;
  pattern?: Dict | Stream;
}

export interface State {
  /** user space to the space the content began in */
  matrix: Matrix;
  fill: Paint;
  stroke: Paint;
  lineWidth: number;
  cap: CanvasLineCap;
  join: CanvasLineJoin;
  miter: number;
  dash: number[];
  dashStart: number;
  font: Font | undefined;
  fontSize: number;
  charSpace: number;
  wordSpace: number;
  stretch: number;
  leading: number;
  rise: number;
  textMode: number;
  fillAlpha: number;
  strokeAlpha: number;
  blend: GlobalCompositeOperation;
  /** how much of what is painted comes through, for the whole surface */
  mask: CanvasImageSource | undefined;
}

export const BLACK: Paint = { space: undefined, css: '#000000' };

export const firstState = (): State => ({
  matrix: IDENTITY, fill: BLACK, stroke: BLACK, lineWidth: 1, cap: 'butt', join: 'miter', miter: 10, dash: [], dashStart: 0,
  font: undefined, fontSize: 0, charSpace: 0, wordSpace: 0, stretch: 1, leading: 0, rise: 0, textMode: 0,
  fillAlpha: 1, strokeAlpha: 1, blend: 'source-over', mask: undefined,
});

export const CAPS: readonly CanvasLineCap[] = ['butt', 'round', 'square'];
export const JOINS: readonly CanvasLineJoin[] = ['miter', 'round', 'bevel'];

const BLENDS = new Map<string, GlobalCompositeOperation>(Object.entries({
  Normal: 'source-over', Compatible: 'source-over', Multiply: 'multiply', Screen: 'screen', Overlay: 'overlay', Darken: 'darken', Lighten: 'lighten',
  ColorDodge: 'color-dodge', ColorBurn: 'color-burn', HardLight: 'hard-light', SoftLight: 'soft-light', Difference: 'difference', Exclusion: 'exclusion',
  Hue: 'hue', Saturation: 'saturation', Color: 'color', Luminosity: 'luminosity',
}));
export const blendOf = (name: string): GlobalCompositeOperation | undefined => BLENDS.get(name);
