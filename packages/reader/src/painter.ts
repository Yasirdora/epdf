/**
 * Carries out the operators of a page's content (ISO 32000-2, 8 and 9) on a
 * canvas. Whatever can't be drawn is reported, never left out in silence.
 */
import { guessedColorSpace, makeColorSpace, type ColorSpace } from './color.js';
import type { PdfFile } from './file.js';
import { makeFont, type Font, type Glyph, type Report } from './font.js';
import type { FontProgram } from './fonts/index.js';
import { makeFunction } from './functions.js';
import type { Layers } from './layers.js';
import { apply, invert, multiply, toMatrix, type Matrix } from './matrix.js';
import { Dict, Name, PdfString, Stream, type PdfValue } from './objects.js';
import { END, Parser, Word } from './parser.js';
import { halve, type PictureReader, type Pixels } from './picture.js';
import { makeShading, type Shading } from './shading.js';
import { BLACK, CAPS, JOINS, blendOf, firstState, type Paint, type State } from './state.js';
import { fillGradient, fillShading, gradientOf } from './shade.js';
import { inlinePicture } from './content.js';

export type Canvas = HTMLCanvasElement | OffscreenCanvas;
export type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** What all the surfaces of one page share. */
export interface Job {
  file: PdfFile;
  pictures: PictureReader;
  layers: Layers;
  fonts: Map<Dict, Font>;
  glyphs: WeakMap<FontProgram, Map<number, Path2D & { drawn?: boolean }>>;
  createCanvas(width: number, height: number): Canvas;
  report: Report;
  /** forms, glyphs and patterns being drawn right now: one that contains itself ends here */
  active: Set<Stream>;
  shadings: Map<Dict, Shading>;
  tiles: Map<string, { canvas: Canvas; base: Matrix }>;
  /** layers that were laid down and can be used again: a page may need thousands, one after the other */
  spare: Context[];
  text: string[];
  /** how many letters were drawn so far */
  letters: number;
  slice: number;
  /** when the page has to be done, as performance.now() counts */
  deadline: number;
}

/** Thrown when a page takes longer than it may: no content goes on after it. */
export class TooLong extends Error {}

/** Forms in forms in forms: deeper than this is a loop. */
const DEEPEST = 24;
/** Letters and spaces collected as a page's text: more than a page of print holds; a form drawn without end stops here. */
const MOST_TEXT = 1 << 20;
/** Cells of patterns kept for one page; each can be as large as LARGEST_TILE square. */
const MOST_TILES = 32;
/** How far a letter of another font may be widened to the width the file gives. */
const WIDEST_FIT = 1.3;
/** The largest side of a pattern's cell in pixels, and how many larger ones are drawn one by one. */
const LARGEST_TILE = 3000;
const MOST_SINGLE_CELLS = 64;
/** The size system fonts are set in before they are scaled. */
const EM = 100;

export class Painter {
  private readonly context: Context;
  private state = firstState();
  private readonly stack: State[] = [];
  private resources = new Dict();
  /** device space of the content's own beginning: patterns are fixed to it */
  private home: Matrix;
  private path = new Path2D();
  private point: [number, number] = [0, 0];
  private clip: CanvasFillRule | undefined;
  private text: Matrix = [1, 0, 0, 1, 0, 0];
  private line: Matrix = [1, 0, 0, 1, 0, 0];
  private textClip: Path2D | undefined;
  /** for every open marked content: does it hide what is in it? */
  private readonly marks: boolean[] = [];
  /** a glyph or a pattern that takes its colour from outside */
  private colorless = false;
  private depth = 0;
  /** inside the drawing of a Type 3 glyph: only there d0 and d1 mean anything */
  private inGlyph = false;
  /** open BX sections: unknown operators are expected in them */
  private compatible = 0;
  private lastText: { x: number; y: number; size: number } | undefined;

  constructor(private readonly job: Job, readonly canvas: Canvas, private readonly base: Matrix) {
    this.context = canvas.getContext('2d') as Context;
    this.context.save();
    this.home = base;
  }

  /** The page is a group of its own (11.4.7): it is drawn on nothing, and only then laid on white paper. */
  paper(): void {
    this.reset();
    this.context.setTransform(1, 0, 0, 1, 0, 0);
    this.context.globalAlpha = 1;
    this.context.globalCompositeOperation = 'destination-over';
    this.context.fillStyle = '#ffffff';
    this.context.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }
  report(problem: string): void {
    this.job.report(problem);
  }
  visible(value: PdfValue): boolean {
    return this.job.layers.visible(value);
  }
  /** Back to the state in which the page began. */
  reset(): void {
    while (this.stack.length) this.restore();
    this.state = firstState();
    this.marks.length = 0;
    // The clip of a page that never saved its state ends here too.
    this.context.restore();
    this.context.save();
  }

  /** The operators of a form, a pattern or a glyph. Damaged data is read as far as it goes, and reported. */
  private data(stream: Stream): Uint8Array {
    return readContent(this.job.file, stream, this.job.report);
  }

  *content(bytes: Uint8Array, resources: Dict): Generator<void> {
    const outer = this.resources;
    this.resources = resources;
    const parser = new Parser(bytes);
    let operands: PdfValue[] = [];
    let since = performance.now();
    for (let token = parser.next(); token !== END; token = parser.next()) {
      if (!(token instanceof Word)) {
        if (operands.length < 512) operands.push(token);
        continue;
      }
      try {
        const fitting = this.fitting(token.word, operands);
        const more = fitting && this.operator(token.word, fitting, parser);
        if (more) yield* more;
      } catch (error) {
        if (error instanceof TooLong) throw error;
        this.job.report(`${token.word}: ${error instanceof Error ? error.message : 'unknown'}`);
      }
      operands = [];
      const now = performance.now();
      // Asked here and not only where the page pauses: patterns and masks are drawn without a pause.
      if (now > this.job.deadline) throw new TooLong();
      if (now - since > this.job.slice) {
        yield;
        since = performance.now();
      }
    }
    this.resources = outer;
  }

  // ---- operators

  /**
   * The operands an operator takes: the last ones when there are too many, as on
   * a stack. With too few the operator is left out and reported: guessing the
   * rest would move or hide everything after it.
   */
  private fitting(word: string, operands: PdfValue[]): PdfValue[] | undefined {
    const wanted = OPERANDS.get(word);
    if (wanted === undefined || operands.length === wanted) return operands;
    if (operands.length > wanted) return operands.slice(operands.length - wanted);
    this.job.report(`the operator ${word} has too few operands`);
    return undefined;
  }

  private operator(word: string, args: PdfValue[], parser: Parser): Generator<void> | undefined {
    const { state } = this;
    const n = (i: number): number => (typeof args[i] === 'number' ? (args[i] as number) : 0);
    switch (word) {
      // graphics state
      case 'q': this.save(); break;
      case 'Q': this.restore(); break;
      case 'cm': state.matrix = multiply(state.matrix, [n(0), n(1), n(2), n(3), n(4), n(5)]); break;
      case 'w': state.lineWidth = Math.abs(n(0)); break;
      case 'J': state.cap = CAPS[n(0)] ?? 'butt'; break;
      case 'j': state.join = JOINS[n(0)] ?? 'miter'; break;
      case 'M': state.miter = n(0); break;
      case 'd': this.dash(args[0], n(1)); break;
      case 'gs': this.extended(this.resource('ExtGState', args[0])); break;
      case 'ri': case 'i': break;
      // paths
      case 'm': this.path.moveTo(n(0), n(1)); this.point = [n(0), n(1)]; break;
      case 'l': this.path.lineTo(n(0), n(1)); this.point = [n(0), n(1)]; break;
      case 'c': this.path.bezierCurveTo(n(0), n(1), n(2), n(3), n(4), n(5)); this.point = [n(4), n(5)]; break;
      case 'v': this.path.bezierCurveTo(...this.point, n(0), n(1), n(2), n(3)); this.point = [n(2), n(3)]; break;
      case 'y': this.path.bezierCurveTo(n(0), n(1), n(2), n(3), n(2), n(3)); this.point = [n(2), n(3)]; break;
      case 'h': this.path.closePath(); break;
      case 're': this.path.rect(n(0), n(1), n(2), n(3)); this.point = [n(0), n(1)]; break;
      case 'S': this.finish(undefined, true); break;
      case 's': this.path.closePath(); this.finish(undefined, true); break;
      case 'f': case 'F': this.finish('nonzero', false); break;
      case 'f*': this.finish('evenodd', false); break;
      case 'B': this.finish('nonzero', true); break;
      case 'B*': this.finish('evenodd', true); break;
      case 'b': this.path.closePath(); this.finish('nonzero', true); break;
      case 'b*': this.path.closePath(); this.finish('evenodd', true); break;
      case 'n': this.finish(undefined, false); break;
      case 'W': this.clip = 'nonzero'; break;
      case 'W*': this.clip = 'evenodd'; break;
      // colours
      case 'g': this.deviceColor('fill', 'DeviceGray', args); break;
      case 'G': this.deviceColor('stroke', 'DeviceGray', args); break;
      case 'rg': this.deviceColor('fill', 'DeviceRGB', args); break;
      case 'RG': this.deviceColor('stroke', 'DeviceRGB', args); break;
      case 'k': this.deviceColor('fill', 'DeviceCMYK', args); break;
      case 'K': this.deviceColor('stroke', 'DeviceCMYK', args); break;
      case 'cs': this.space('fill', args[0]); break;
      case 'CS': this.space('stroke', args[0]); break;
      case 'sc': case 'scn': this.color('fill', args); break;
      case 'SC': case 'SCN': this.color('stroke', args); break;
      case 'sh': this.shade(args[0]); break;
      // text
      case 'BT': this.text = this.line = [1, 0, 0, 1, 0, 0]; this.textClip = undefined; break;
      case 'ET': this.endText(); break;
      case 'Tc': state.charSpace = n(0); break;
      case 'Tw': state.wordSpace = n(0); break;
      case 'Tz': state.stretch = n(0) / 100; break;
      case 'TL': state.leading = n(0); break;
      case 'Ts': state.rise = n(0); break;
      case 'Tr': state.textMode = textMode(n(0)); break;
      case 'Tf': this.font(this.resource('Font', args[0]), n(1)); break;
      case 'Td': this.nextLine(n(0), n(1)); break;
      case 'TD': state.leading = -n(1); this.nextLine(n(0), n(1)); break;
      case 'Tm': this.text = this.line = [n(0), n(1), n(2), n(3), n(4), n(5)]; break;
      case 'T*': this.nextLine(0, -state.leading); break;
      case 'Tj': return this.show([args[0] ?? null]);
      case 'TJ': return this.show(Array.isArray(args[0]) ? args[0] : []);
      case "'": this.nextLine(0, -state.leading); return this.show([args[0] ?? null]);
      case '"': state.wordSpace = n(0); state.charSpace = n(1); this.nextLine(0, -state.leading); return this.show([args[2] ?? null]);
      // pictures and forms
      case 'Do': return this.object(args[0]);
      case 'BI': this.inlinePicture(parser); break;
      // marked content
      case 'BMC': this.marks.push(false); break;
      case 'BDC': this.marks.push(this.hides(args)); break;
      case 'EMC': this.marks.pop(); break;
      // A glyph that takes its colour from the text. Anywhere else d1 means nothing, and must not switch the colours off.
      case 'd1': if (this.inGlyph) this.colorless = true; break;
      case 'd0': case 'MP': case 'DP': break;
      case 'BX': this.compatible++; break;
      case 'EX': this.compatible = Math.max(0, this.compatible - 1); break;
      default:
        // Unknown words are ignored, as 7.8.2 asks; outside BX and EX they mean that the content is damaged.
        if (!this.compatible) this.job.report('the content has operators that are not part of PDF');
    }
    return undefined;
  }

  private resource(kind: string, key: PdfValue | undefined): PdfValue {
    return key instanceof Name ? (this.resources.dict(kind)?.get(key.name) ?? null) : null;
  }

  private hides([tag, properties]: PdfValue[]): boolean {
    if (!(tag instanceof Name) || tag.name !== 'OC') return false;
    return !this.visible(properties instanceof Name ? this.resource('Properties', properties) : (properties ?? null));
  }
  private get hidden(): boolean {
    return this.marks.includes(true);
  }

  private save(): void {
    if (this.stack.length > 2000) throw new Error('too many saved states');
    this.stack.push(this.state);
    this.state = { ...this.state };
    this.context.save();
  }
  private restore(): void {
    const before = this.stack.pop();
    if (!before) return;
    this.state = before;
    this.context.restore();
  }

  private dash(list: PdfValue | undefined, start: number): void {
    const dash = Array.isArray(list) ? list.filter((item): item is number => typeof item === 'number' && item >= 0) : [];
    this.state.dash = dash.some((item) => item > 0) ? dash : [];
    this.state.dashStart = start;
  }

  private extended(value: PdfValue): void {
    if (!(value instanceof Dict)) throw new Error('a graphics state is missing');
    const { state } = this;
    state.lineWidth = value.number('LW') ?? state.lineWidth;
    state.cap = CAPS[value.number('LC') ?? -1] ?? state.cap;
    state.join = JOINS[value.number('LJ') ?? -1] ?? state.join;
    state.miter = value.number('ML') ?? state.miter;
    state.strokeAlpha = value.number('CA') ?? state.strokeAlpha;
    state.fillAlpha = value.number('ca') ?? state.fillAlpha;
    if (changesColors(value)) this.job.report('a transfer function changes the colours');
    const dash = value.array('D');
    if (dash) this.dash(dash[0], typeof dash[1] === 'number' ? dash[1] : 0);
    const font = value.array('Font');
    if (font && typeof font[1] === 'number') this.font(font[0] ?? null, font[1]);
    const blend = value.get('BM');
    const names = (Array.isArray(blend) ? blend : [blend]).filter((item): item is Name => item instanceof Name);
    if (names.length) state.blend = names.map(({ name }) => blendOf(name)).find(Boolean) ?? 'source-over';
    const mask = value.get('SMask');
    if (mask instanceof Name) state.mask = undefined;
    else if (mask instanceof Dict) {
      // Should the new mask fail, the old one must not go on hiding what it was never meant for.
      state.mask = undefined;
      state.mask = this.softMask(mask);
    }
  }

  // ---- painting

  /** user space to pixels */
  private device(): Matrix {
    return multiply(this.base, this.state.matrix);
  }

  private deviceColor(kind: 'fill' | 'stroke', space: string, args: PdfValue[]): void {
    this.space(kind, Name.of(space));
    this.color(kind, args);
  }

  private space(kind: 'fill' | 'stroke', value: PdfValue | undefined): void {
    if (this.colorless) return;
    try {
      const space = makeColorSpace(value ?? null, this.resources, this.job.file.data);
      this.state[kind] = { space, css: space.name === 'Pattern' ? BLACK.css : css(space, space.initial) };
    } catch (error) {
      const own = value instanceof Name ? this.resources.dict('ColorSpace')?.value(value.name) : undefined;
      this.state[kind] = { space: guessedColorSpace(own ?? null), css: BLACK.css };
      throw error;
    }
  }

  private color(kind: 'fill' | 'stroke', args: PdfValue[]): void {
    if (this.colorless) return;
    const { space } = this.state[kind];
    const values = args.filter((item): item is number => typeof item === 'number');
    const last = args[args.length - 1];
    if (last instanceof Name) {
      const pattern = this.resource('Pattern', last);
      if (!(pattern instanceof Dict || pattern instanceof Stream)) throw new Error(`the pattern ${last.name} is missing`);
      const under = space?.base && values.length ? css(space.base, values) : BLACK.css;
      this.state[kind] = { space, css: under, pattern };
    } else if (space) this.state[kind] = { space, css: css(space, values) };
    else this.deviceColor(kind, values.length === 1 ? 'DeviceGray' : values.length === 4 ? 'DeviceCMYK' : 'DeviceRGB', args);
  }

  private finish(fill: CanvasFillRule | undefined, stroke: boolean): void {
    const { path, clip } = this;
    this.path = new Path2D();
    this.clip = undefined;
    const matrix = this.device();
    try {
      if (fill && !this.hidden && !this.fillDirectly(path, fill, matrix)) {
        this.paint(this.state.fill, this.state.fillAlpha, (context) => {
          place(context, matrix);
          context.fill(path, fill);
        });
      }
      if (stroke && !this.hidden) {
        this.paint(this.state.stroke, this.state.strokeAlpha, (context) => this.strokePath(context, path, matrix));
      }
    } finally {
      // The clip belongs to this path, also when painting it fails: left waiting, it would cut the next one.
      if (clip) {
        place(this.context, matrix);
        this.context.clip(path, clip);
      }
    }
  }

  /** Strokes a path given in user space. */
  private strokePath(context: Context, path: Path2D, matrix: Matrix): void {
    const { state } = this;
    const [a, b, c, d] = matrix;
    const widest = state.lineWidth * Math.max(Math.hypot(a, b), Math.hypot(c, d));
    context.lineCap = state.cap;
    context.lineJoin = state.join;
    context.miterLimit = Math.max(1, state.miter);
    if (widest < 1 && !state.dash.length) {
      // Thinner than a pixel: drawn one pixel wide (8.4.3.2 for width 0), because the lines of a form must not vanish.
      const own = new Path2D();
      own.addPath(path, dom(matrix));
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.setLineDash([]);
      context.lineWidth = 1;
      context.stroke(own);
      return;
    }
    place(context, matrix);
    context.setLineDash(state.dash);
    context.lineDashOffset = state.dashStart;
    context.lineWidth = Math.max(state.lineWidth, 1 / (Math.max(Math.hypot(a, b), Math.hypot(c, d)) || 1));
    context.stroke(path);
  }

  /**
   * One thing painted with the current colour. Where a pattern or a soft mask is
   * in force the shape goes onto a layer first, takes the pattern, loses what
   * the mask hides, and is laid onto the page as a whole.
   */
  private paint(paint: Paint, alpha: number, draw: (context: Context, color: string) => void): void {
    const { state, context } = this;
    if (!paint.pattern && !state.mask) {
      context.globalAlpha = alpha;
      context.globalCompositeOperation = state.blend;
      context.fillStyle = context.strokeStyle = paint.css;
      draw(context, paint.css);
      return;
    }
    const layer = this.layer();
    const color = paint.pattern ? BLACK.css : paint.css;
    layer.fillStyle = layer.strokeStyle = color;
    draw(layer, color);
    if (paint.pattern) this.fillPattern(layer, paint);
    this.lay(layer, alpha);
  }

  /** Patterns a canvas knows itself need no layer: tiles, and gradients without a background or box. */
  private fillDirectly(path: Path2D, rule: CanvasFillRule, matrix: Matrix): boolean {
    const { context, state } = this;
    const { pattern, css: color } = state.fill;
    if (!pattern || state.mask) return false;
    const dict = pattern instanceof Stream ? pattern.dict : pattern;
    const own = multiply(this.home, toMatrix(dict.numbers('Matrix')));
    let space = matrix;
    let shape = path;
    let style: CanvasGradient | CanvasPattern | undefined;
    if (pattern instanceof Stream) {
      const back = invert(matrix);
      if (!back || this.largeCells(pattern, own)) return false;
      const { canvas, base } = this.tile(pattern, own, color);
      style = context.createPattern(canvas, 'repeat')!;
      style.setTransform(dom(multiply(back, multiply(own, invert(base)!))));
    } else {
      const shading = this.shading(dict.get('Shading'));
      const back = invert(own);
      if (!back || shading.background || shading.bbox) return false;
      style = gradientOf(context, shading.paint);
      if (!style) return false;
      // A gradient lives in the space it is painted in: the shape is brought there.
      space = own;
      shape = new Path2D();
      shape.addPath(path, dom(multiply(back, matrix)));
    }
    context.globalAlpha = state.fillAlpha;
    context.globalCompositeOperation = state.blend;
    context.fillStyle = style;
    place(context, space);
    context.fill(shape, rule);
    return true;
  }

  /** An empty surface as large as this one. */
  private layer(): Context {
    const { width, height } = this.canvas;
    const { spare } = this.job;
    const found = spare.findIndex((layer) => typeof layer.reset === 'function' && layer.canvas.width === width && layer.canvas.height === height);
    if (found < 0) return this.job.createCanvas(width, height).getContext('2d', { willReadFrequently: false }) as Context;
    const [layer] = spare.splice(found, 1) as [Context];
    layer.reset();
    return layer;
  }

  private lay(layer: Context, alpha: number): void {
    const { state, context } = this;
    if (state.mask) {
      layer.setTransform(1, 0, 0, 1, 0, 0);
      layer.globalAlpha = 1;
      layer.globalCompositeOperation = 'destination-in';
      layer.drawImage(state.mask, 0, 0);
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = alpha;
    context.globalCompositeOperation = state.blend;
    context.drawImage(layer.canvas, 0, 0);
    this.job.spare.push(layer);
  }

  private fillPattern(layer: Context, { pattern, css: color }: Paint): void {
    const dict = pattern instanceof Stream ? pattern.dict : pattern!;
    const matrix = multiply(this.home, toMatrix(dict.numbers('Matrix')));
    layer.globalAlpha = 1;
    layer.globalCompositeOperation = 'source-in';
    if (pattern instanceof Stream) this.fillTiles(layer, pattern, matrix, color);
    else fillShading(layer, this.shading(dict.get('Shading')), matrix, this.layer(), true, this.job.spare);
  }

  private fillTiles(layer: Context, pattern: Stream, matrix: Matrix, color: string): void {
    const large = this.largeCells(pattern, matrix);
    if (large) {
      const own = this.layer();
      for (const [x, y] of large) this.drawCell(own.canvas, pattern, multiply(matrix, [1, 0, 0, 1, x, y]), color);
      own.setTransform(1, 0, 0, 1, 0, 0);
      layer.setTransform(1, 0, 0, 1, 0, 0);
      layer.drawImage(own.canvas, 0, 0);
      this.job.spare.push(own);
      return;
    }
    const { canvas, base } = this.tile(pattern, matrix, color);
    const fill = layer.createPattern(canvas, 'repeat')!;
    fill.setTransform(dom(multiply(matrix, invert(base)!)));
    layer.fillStyle = fill;
    layer.setTransform(1, 0, 0, 1, 0, 0);
    layer.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /**
   * Where the cells of a pattern stand whose steps are too large for one tile:
   * made smaller and stretched again they would be blurred. Only a few of them
   * can be seen, so they are drawn on the page one by one. Undefined for a
   * pattern that is repeated as a tile.
   */
  private largeCells(pattern: Stream, matrix: Matrix): Array<[x: number, y: number]> | undefined {
    const { box, stepX, stepY } = cellOf(pattern.dict);
    const back = invert(matrix);
    if (!back || Math.max(stepX * Math.hypot(matrix[0], matrix[1]), stepY * Math.hypot(matrix[2], matrix[3])) <= LARGEST_TILE) return undefined;
    const { width, height } = this.canvas;
    const corners = [apply(back, 0, 0), apply(back, width, 0), apply(back, 0, height), apply(back, width, height)];
    const reach = (i: 0 | 1, low: number, high: number, step: number): number[] => {
      const seen = corners.map((corner) => corner[i]);
      const first = Math.ceil((Math.min(...seen) - high) / step);
      const count = Math.floor((Math.max(...seen) - low) / step) - first + 1;
      return Array.from({ length: Math.min(MOST_SINGLE_CELLS + 1, Math.max(0, count)) }, (_, k) => (first + k) * step);
    };
    const columns = reach(0, Math.min(box[0]!, box[2]!), Math.max(box[0]!, box[2]!), stepX);
    const rows = reach(1, Math.min(box[1]!, box[3]!), Math.max(box[1]!, box[3]!), stepY);
    if (columns.length * rows.length > MOST_SINGLE_CELLS) return undefined;
    return rows.flatMap((y) => columns.map((x): [number, number] => [x, y]));
  }

  /** The content of a cell, once. */
  private drawCell(canvas: Canvas, pattern: Stream, base: Matrix, color: string): void {
    const { dict } = pattern;
    if (this.job.active.has(pattern)) throw new Error('a pattern contains itself');
    const data = this.data(pattern);
    this.job.active.add(pattern);
    try {
      const painter = this.child(canvas, base);
      if (dict.number('PaintType') === 2) {
        painter.state.fill = painter.state.stroke = { space: undefined, css: color };
        painter.colorless = true;
      }
      painter.box(dict.numbers('BBox')!);
      for (const _ of painter.content(data, dict.dict('Resources') ?? this.resources));
      painter.reset();
    } finally {
      this.job.active.delete(pattern);
    }
  }

  /** One cell of a pattern, drawn once for each size and colour. `base` takes the pattern's space to the cell's pixels. */
  private tile(pattern: Stream, matrix: Matrix, color: string): { canvas: Canvas; base: Matrix } {
    const { box, stepX, stepY } = cellOf(pattern.dict);
    if (stepX * Math.hypot(matrix[0], matrix[1]) < 0.5 || stepY * Math.hypot(matrix[2], matrix[3]) < 0.5) throw new Error('a pattern has steps far below a pixel');
    const pixels = (step: number, x: number, y: number): number => Math.min(LARGEST_TILE, Math.max(1, Math.round(step * Math.hypot(x, y))));
    const width = pixels(stepX, matrix[0], matrix[1]);
    const height = pixels(stepY, matrix[2], matrix[3]);
    const uncolored = pattern.dict.number('PaintType') === 2;
    const key = [this.job.file.numberOf(pattern), width, height, uncolored ? color : ''].join(' ');
    const known = this.job.tiles.get(key);
    if (known) return known;
    const tile = this.job.createCanvas(width, height);
    const base: Matrix = [width / stepX, 0, 0, height / stepY, (-box[0]! * width) / stepX, (-box[1]! * height) / stepY];
    // A cell larger than its step reaches into the cells after it.
    const over = (size: number, step: number): number => Math.min(4, Math.max(0, Math.ceil(size / step - 1.001)));
    for (let y = -over(box[3]! - box[1]!, stepY); y <= 0; y++) {
      for (let x = -over(box[2]! - box[0]!, stepX); x <= 0; x++) this.drawCell(tile, pattern, multiply(base, [1, 0, 0, 1, x * stepX, y * stepY]), color);
    }
    const made = { canvas: tile, base };
    // One cell for each size and colour: a page that asks for thousands keeps the newest only.
    if (this.job.tiles.size >= MOST_TILES) this.job.tiles.delete(this.job.tiles.keys().next().value!);
    this.job.tiles.set(key, made);
    return made;
  }

  private shading(value: PdfValue): Shading {
    if (!(value instanceof Dict || value instanceof Stream)) throw new Error('a shading is missing');
    const key = value instanceof Stream ? value.dict : value;
    let shading = this.job.shadings.get(key);
    if (!shading) this.job.shadings.set(key, (shading = makeShading(value, this.resources, this.job.file.data)));
    return shading;
  }

  private shade(key: PdfValue | undefined): void {
    if (this.hidden) return;
    const shading = this.shading(this.resource('Shading', key));
    const { context, state } = this;
    if (!state.mask && !shading.bbox && (shading.paint.kind === 'axial' || shading.paint.kind === 'radial')) {
      const matrix = this.device();
      context.globalAlpha = state.fillAlpha;
      context.globalCompositeOperation = state.blend;
      place(context, matrix);
      fillGradient(context, shading.paint, matrix);
      return;
    }
    const layer = this.layer();
    fillShading(layer, shading, this.device(), this.layer(), false, this.job.spare);
    this.lay(layer, this.state.fillAlpha);
  }

  private child(canvas: Canvas, base: Matrix): Painter {
    if (this.depth >= DEEPEST) throw new Error('forms are nested too deeply');
    const painter = new Painter(this.job, canvas, base);
    painter.depth = this.depth + 1;
    painter.resources = this.resources;
    return painter;
  }

  private box(box: number[]): void {
    const path = new Path2D();
    path.rect(box[0]!, box[1]!, box[2]! - box[0]!, box[3]! - box[1]!);
    place(this.context, this.device());
    this.context.clip(path);
  }

  // ---- forms and groups

  private object(key: PdfValue | undefined): Generator<void> | undefined {
    const stream = this.resource('XObject', key);
    if (!(stream instanceof Stream)) throw new Error('a picture or form is missing');
    if (this.hidden || (stream.dict.has('OC') && !this.visible(stream.dict.raw('OC')!))) return undefined;
    if (stream.dict.name('Subtype') === 'Form') return this.form(stream);
    this.picture(stream);
    return undefined;
  }

  *form(stream: Stream, before?: Matrix): Generator<void> {
    if (this.job.active.has(stream)) throw new Error('a form contains itself');
    this.job.active.add(stream);
    try {
      yield* this.drawForm(stream, before);
    } finally {
      this.job.active.delete(stream);
    }
  }

  private *drawForm(stream: Stream, before?: Matrix): Generator<void> {
    const { dict } = stream;
    const data = this.data(stream);
    const resources = dict.dict('Resources') ?? this.resources;
    const { state } = this;
    const matrix = multiply(before ? multiply(state.matrix, before) : state.matrix, toMatrix(dict.numbers('Matrix')));
    const box = dict.numbers('BBox');
    const group = dict.dict('Group')?.name('S') === 'Transparency';
    if (group && dict.dict('Group')!.bool('K')) this.job.report('a knockout group is drawn as an ordinary one');
    if (group && (state.fillAlpha < 1 || state.blend !== 'source-over' || state.mask)) {
      // The group is drawn on its own and then laid onto the page as one thing.
      const painter = this.child(this.job.createCanvas(this.canvas.width, this.canvas.height), this.base);
      painter.state = { ...state, matrix, fillAlpha: 1, strokeAlpha: 1, blend: 'source-over', mask: undefined };
      yield* painter.inside(data, resources, box);
      this.lay(painter.context, state.fillAlpha);
      return;
    }
    if (this.depth >= DEEPEST) throw new Error('forms are nested too deeply');
    this.save();
    const level = this.stack.length;
    const marks = this.marks.length;
    this.state.matrix = matrix;
    this.depth++;
    try {
      yield* this.inside(data, resources, box);
    } finally {
      this.depth--;
      while (this.stack.length > level) this.restore();
      this.restore();
      this.marks.length = marks;
    }
  }

  private *inside(data: Uint8Array, resources: Dict, box: number[] | undefined): Generator<void> {
    const { home, path, text, line } = this;
    this.home = this.device();
    this.path = new Path2D();
    if (box && box.length >= 4) this.box(box);
    yield* this.content(data, resources);
    this.home = home;
    this.path = path;
    this.text = text;
    this.line = line;
  }

  private softMask(mask: Dict): CanvasImageSource | undefined {
    const form = mask.stream('G');
    if (!form) return undefined;
    const canvas = this.job.createCanvas(this.canvas.width, this.canvas.height);
    const painter = this.child(canvas, this.base);
    painter.state.matrix = multiply(this.state.matrix, toMatrix(form.dict.numbers('Matrix')));
    const luminosity = mask.name('S') !== 'Alpha';
    const data = this.data(form);
    // A mask that paints nothing at all would hide everything; every reader takes it for a mistake.
    if (luminosity && !DRAWS.test(latin1(data))) return undefined;
    if (luminosity) {
      const space = form.dict.dict('Group')?.value('CS') ?? null;
      const back = mask.numbers('BC');
      painter.context.fillStyle = back && space ? css(makeColorSpace(space, this.resources, this.job.file.data), back) : BLACK.css;
      painter.context.fillRect(0, 0, canvas.width, canvas.height);
    }
    for (const _ of painter.inside(data, form.dict.dict('Resources') ?? this.resources, form.dict.numbers('BBox')));
    const transfer = mask.get('TR');
    const curve = transfer === null || transfer instanceof Name ? undefined : makeFunction(transfer, this.job.file.data);
    if (!luminosity && !curve) return canvas;
    const levels = Uint8ClampedArray.from({ length: 256 }, (_, i) => (curve ? (curve([i / 255])[0] ?? 0) * 255 : i));
    const pixels = painter.context.getImageData(0, 0, canvas.width, canvas.height);
    const own = pixels.data;
    for (let i = 0; i < own.length; i += 4) own[i + 3] = levels[luminosity ? (own[i]! * 77 + own[i + 1]! * 151 + own[i + 2]! * 28) >> 8 : own[i + 3]!]!;
    painter.context.putImageData(pixels, 0, 0);
    return canvas;
  }

  // ---- pictures

  private picture(stream: Stream): void {
    const { dict } = stream;
    const stencil = dict.bool('ImageMask') ?? false;
    const matrix = multiply(this.device(), [1, 0, 0, -1, 0, 1]);
    const width = Math.hypot(matrix[0], matrix[1]);
    const height = Math.hypot(matrix[2], matrix[3]);
    let pixels: Pixels = stencil ? this.job.pictures.stencil(stream) : this.job.pictures.picture(stream, this.resources);
    while (pixels.width > Math.max(1, width * 2) && pixels.height > Math.max(1, height * 2)) pixels = halve(pixels);
    const smooth = (dict.bool('Interpolate') ?? false) || width < pixels.width * 3 || height < pixels.height * 3;
    const canvas = this.job.createCanvas(pixels.width, pixels.height);
    const context = canvas.getContext('2d') as Context;
    context.putImageData(new ImageData(pixels.data as ImageDataArray, pixels.width, pixels.height), 0, 0);
    const paint = stencil ? this.state.fill : BLACK;
    this.paint(paint, this.state.fillAlpha, (target, color) => {
      if (stencil) {
        context.globalCompositeOperation = 'source-in';
        context.fillStyle = color;
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      place(target, matrix);
      target.imageSmoothingEnabled = smooth;
      target.imageSmoothingQuality = 'high';
      target.drawImage(canvas, 0, 0, 1, 1);
    });
  }

  private inlinePicture(parser: Parser): void {
    // The colour space may come from the resources and hold references: the dictionary has to be able to follow them.
    const dict = new Dict(this.job.file);
    for (let key = parser.next(); key !== END && !(key instanceof Word); key = parser.next()) if (key instanceof Name) dict.entries.set(key.name, parser.value());
    const { data } = inlinePicture(parser);
    for (const [short, long] of INLINE_KEYS) if (dict.has(short)) dict.entries.set(long, dict.raw(short)!);
    const space = dict.raw('ColorSpace');
    if (space instanceof Name) dict.entries.set('ColorSpace', this.resource('ColorSpace', space) ?? longSpace(space));
    else if (Array.isArray(space)) dict.entries.set('ColorSpace', space.map((item) => (item instanceof Name ? longSpace(item) : item)));
    if (!this.hidden) this.picture(new Stream(dict, data));
  }

  // ---- text

  private font(value: PdfValue, size: number): void {
    this.state.fontSize = size;
    try {
      if (!(value instanceof Dict)) throw new Error('a font is missing');
      this.state.font = this.fontOf(value);
    } catch (error) {
      // Text in a font that can't be had is still text. It is drawn in a plain font and reported;
      // the font that was set before would give it other letters, and no font none at all.
      this.state.font = this.fontOf(PLAIN_FONT);
      throw error;
    }
  }

  private fontOf(dict: Dict): Font {
    let font = this.job.fonts.get(dict);
    if (!font) this.job.fonts.set(dict, (font = makeFont(dict, this.job.file.data, this.job.report)));
    return font;
  }

  private nextLine(x: number, y: number): void {
    this.text = this.line = multiply(this.line, [1, 0, 0, 1, x, y]);
  }

  private *show(items: PdfValue[]): Generator<void> {
    const { state } = this;
    const { font, fontSize, stretch } = state;
    if (!font) throw new Error('text without a font');
    const placed: Array<{ glyph: Glyph; matrix: Matrix }> = [];
    const unit = font.type3 ? Math.abs(font.type3.matrix[0]) : 0.001;
    for (const item of items) {
      if (typeof item === 'number') {
        const back = (-item / 1000) * fontSize;
        this.text = multiply(this.text, font.vertical ? [1, 0, 0, 1, 0, back] : [1, 0, 0, 1, back * stretch, 0]);
      } else if (item instanceof PdfString) {
        for (const glyph of font.glyphs(item.bytes)) {
          const { vertical } = glyph;
          const start: Matrix = [fontSize * stretch, 0, 0, fontSize, vertical ? (-vertical.x / 1000) * fontSize * stretch : 0, state.rise - (vertical ? (vertical.y / 1000) * fontSize : 0)];
          placed.push({ glyph, matrix: multiply(this.text, start) });
          const space = state.charSpace + (glyph.space ? state.wordSpace : 0);
          this.text = multiply(this.text, vertical ? [1, 0, 0, 1, 0, (vertical.advance / 1000) * fontSize + space] : [1, 0, 0, 1, (glyph.width * unit * fontSize + space) * stretch, 0]);
        }
      }
    }
    this.listen(placed, fontSize);
    if (this.hidden) return;
    this.job.letters += placed.length;
    if (font.type3) yield* this.showType3(font, placed);
    else this.showGlyphs(font, placed);
  }

  /** Collects the text itself: a new line where the pen jumps down, a space where it jumps ahead. */
  private listen(placed: Array<{ glyph: Glyph; matrix: Matrix }>, size: number): void {
    const { text } = this.job;
    if (text.length > MOST_TEXT) return;
    for (const { glyph, matrix } of placed) {
      if (!glyph.text) continue;
      const [x, y] = apply(this.state.matrix, matrix[4], matrix[5]);
      const height = Math.abs(size * (this.text[3] || this.text[1] || 1) * (this.state.matrix[3] || this.state.matrix[1] || 1)) || 1;
      const last = this.lastText;
      if (last && Math.abs(y - last.y) > height * 0.5) text.push('\n');
      else if (last && x - last.x > height * 0.18) text.push(' ');
      text.push(glyph.text);
      this.lastText = { x: x + (glyph.width / 1000) * height, y, size: height };
    }
  }

  private showGlyphs(font: Font, placed: Array<{ glyph: Glyph; matrix: Matrix }>): void {
    const { state } = this;
    const mode = state.textMode;
    const device = this.device();
    if (mode === 3) return;
    if (font.program) this.checkSigns(font, font.program, placed);
    const outlines = font.program && placed.map(({ glyph, matrix }) => ({ path: this.outline(font.program!, glyph.gid ?? 0), matrix: multiply(matrix, font.program!.matrix as Matrix) }));
    if (mode % 4 === 0 || mode % 4 === 2) {
      this.paint(state.fill, state.fillAlpha, (context) => {
        if (outlines) {
          for (const { path, matrix } of outlines) {
            place(context, multiply(device, matrix));
            context.fill(path);
          }
        } else for (const { glyph, matrix } of placed) this.systemGlyph(context, font, glyph, multiply(device, matrix), 'fill');
      });
    }
    if (mode % 4 === 1 || mode % 4 === 2) {
      this.paint(state.stroke, state.strokeAlpha, (context) => {
        if (outlines) {
          const all = new Path2D();
          for (const { path, matrix } of outlines) all.addPath(path, dom(matrix));
          this.strokePath(context, all, device);
        } else for (const { glyph, matrix } of placed) this.systemGlyph(context, font, glyph, multiply(device, matrix), 'stroke');
      });
    }
    if (mode >= 4) {
      this.textClip ??= new Path2D();
      if (outlines) for (const { path, matrix } of outlines) this.textClip.addPath(path, dom(multiply(device, matrix)));
      else this.job.report(`text of the font ${font.name}, which isn't in the file, is used as a mask`);
    }
  }

  /** A letter that comes out empty must not go unnoticed. */
  private checkSigns(font: Font, program: FontProgram, placed: Array<{ glyph: Glyph }>): void {
    for (const { glyph } of placed) {
      const gid = glyph.gid ?? 0;
      if (program.damaged(gid)) this.job.report(`the font ${font.name} has damaged signs`);
      else if (glyph.width > 0 && VISIBLE.test(glyph.text) && !this.outline(program, gid).drawn) this.job.report(`the font ${font.name} has no picture of "${glyph.text}"`);
      // Glyph 0 is the font's sign for "not there", and a number beyond its last glyph is nothing at all. Where that
      // draws nothing, a code led nowhere. (Some fonts keep a real letter in glyph 0; a drawn one is taken as meant.)
      else if ((gid === 0 || gid >= program.glyphCount) && glyph.width > 0 && !glyph.space && !BLANK.test(glyph.text) && !this.outline(program, gid).drawn) {
        this.job.report(`the font ${font.name} has no sign for a code the page uses`);
      }
    }
  }

  private endText(): void {
    if (!this.textClip) return;
    this.context.setTransform(1, 0, 0, 1, 0, 0);
    this.context.clip(this.textClip);
    this.textClip = undefined;
  }

  private outline(program: FontProgram, gid: number): Path2D & { drawn?: boolean } {
    let glyphs = this.job.glyphs.get(program);
    if (!glyphs) this.job.glyphs.set(program, (glyphs = new Map()));
    let path = glyphs.get(gid);
    if (!path) {
      const outline = program.outline(gid);
      glyphs.set(gid, (path = Object.assign(toPath(outline), { drawn: outline.length > 0 })));
    }
    return path;
  }

  private systemGlyph(context: Context, { system }: Font, glyph: Glyph, matrix: Matrix, how: 'fill' | 'stroke'): void {
    const sign = glyph.sign ?? glyph.text;
    if (!sign || sign === ' ') return;
    context.font = `${system.italic ? 'italic ' : ''}${system.bold ? 'bold ' : ''}${EM}px ${system.family}`;
    // The file's own width counts: the letters are narrowed or widened to it.
    const wanted = (glyph.width / 1000) * EM;
    const actual = context.measureText(sign).width;
    let fit = wanted > 0 && actual > 0 ? wanted / actual : 1;
    if (system.common && Math.abs(fit - 1) > 0.3) fit = 1;
    // Widened further than this a thin letter becomes a block; it stands in the middle of its place instead.
    const drawn = Math.min(fit, WIDEST_FIT);
    place(context, multiply(matrix, [drawn / EM, 0, 0, -1 / EM, ((fit - drawn) * actual) / 2 / EM, 0]));
    if (how === 'fill') context.fillText(sign, 0, 0);
    else {
      // The size can be negative, and no line is thinner than a pixel (as in strokePath).
      const pixel = EM / (Math.hypot(matrix[2], matrix[3]) || 1);
      context.lineWidth = Math.max((this.state.lineWidth * EM) / (Math.abs(this.state.fontSize) || 1), pixel);
      context.strokeText(sign, 0, 0);
    }
  }

  private *showType3(font: Font, placed: Array<{ glyph: Glyph; matrix: Matrix }>): Generator<void> {
    if (this.state.textMode === 3) return;
    for (const { glyph, matrix } of placed) {
      if (!glyph.proc || this.job.active.has(glyph.proc)) continue;
      this.job.active.add(glyph.proc);
      if (this.depth >= DEEPEST) throw new Error('glyphs are nested too deeply');
      const { colorless, inGlyph } = this;
      this.inGlyph = true;
      this.save();
      const level = this.stack.length;
      this.state.matrix = multiply(multiply(this.state.matrix, matrix), font.type3!.matrix);
      this.state.stroke = this.state.fill;
      this.depth++;
      try {
        yield* this.inside(this.data(glyph.proc), font.type3!.resources ?? this.resources, undefined);
      } finally {
        this.depth--;
        while (this.stack.length > level) this.restore();
        this.restore();
        this.colorless = colorless;
        this.inGlyph = inGlyph;
        this.job.active.delete(glyph.proc);
      }
    }
  }
}

export function readContent(file: PdfFile, stream: Stream, report: Report): Uint8Array {
  const { bytes, damaged } = file.unfilter(stream);
  if (damaged) report('a part of the content is damaged; what comes after the damage is missing');
  return bytes;
}

/** The box of a pattern's cell, and how far the cells stand apart (8.7.3). */
function cellOf(dict: Dict): { box: number[]; stepX: number; stepY: number } {
  const box = dict.numbers('BBox');
  const stepX = Math.abs(dict.number('XStep') ?? 0) || (box ? Math.abs(box[2]! - box[0]!) : 0);
  const stepY = Math.abs(dict.number('YStep') ?? 0) || (box ? Math.abs(box[3]! - box[1]!) : 0);
  if (!box || !stepX || !stepY) throw new Error('a pattern has no size');
  return { box, stepX, stepY };
}

const PLAIN_FONT = new Dict();
for (const [key, name] of [['Type', 'Font'], ['Subtype', 'Type1'], ['BaseFont', 'Helvetica'], ['Encoding', 'WinAnsiEncoding']] as const) PLAIN_FONT.entries.set(key, Name.of(name));

/** 0 to 7 (table 104). Anything else is refused: taken as it is, it would draw no text at all. */
function textMode(mode: number): number {
  if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw new Error('an unknown way to draw text');
  return mode;
}

/** Any operator that leaves a mark. */
const DRAWS = /(^|[\s\])>])(f|F|f\*|B|B\*|b|b\*|S|s|sh|Do|EI|Tj|TJ|'|")(?=$|[\s/[(<])/;
const latin1 = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return text;
};
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const BLANK = /^\s+$/u;

/** TR and TR2: curves for a printing press; the usual entries leave everything as it is. */
function changesColors(state: Dict): boolean {
  const curve = state.get('TR2') ?? state.get('TR');
  return curve !== null && !(curve instanceof Name);
}

/** Pictures inside the content use short names (table 91); where a file has both, the short one counts. */
const INLINE_KEYS = Object.entries({ BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width' });
const INLINE_SPACES = new Map(Object.entries({ G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed' }));
const longSpace = (name: Name): Name => Name.of(INLINE_SPACES.get(name.name) ?? name.name);

/**
 * How many operands the operators take that take a fixed number (tables 56 to 105).
 * Colours in sc and scn depend on the colour space; marked content is left to itself.
 */
const OPERANDS = new Map<string, number>(Object.entries({
  q: 0, Q: 0, cm: 6, w: 1, J: 1, j: 1, M: 1, d: 2, gs: 1,
  m: 2, l: 2, c: 6, v: 4, y: 4, h: 0, re: 4, S: 0, s: 0, f: 0, F: 0, 'f*': 0, B: 0, 'B*': 0, b: 0, 'b*': 0, n: 0, W: 0, 'W*': 0,
  g: 1, G: 1, rg: 3, RG: 3, k: 4, K: 4, cs: 1, CS: 1, sh: 1,
  BT: 0, ET: 0, Tc: 1, Tw: 1, Tz: 1, TL: 1, Ts: 1, Tr: 1, Tf: 2, Td: 2, TD: 2, Tm: 6, 'T*': 0, Tj: 1, TJ: 1, "'": 1, '"': 3, Do: 1,
}));

const place = (context: Context, [a, b, c, d, e, f]: Matrix): void => context.setTransform(a, b, c, d, e, f);
const dom = ([a, b, c, d, e, f]: Matrix): DOMMatrix => new DOMMatrix([a, b, c, d, e, f]);

function css(space: ColorSpace, values: readonly number[]): string {
  const full = space.name === 'Unknown' ? values : space.initial.map((initial, i) => values[i] ?? initial);
  return `#${space.rgb(full).map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('')}`;
}

function toPath(outline: readonly number[]): Path2D {
  const path = new Path2D();
  for (let i = 0; i < outline.length;) {
    switch (outline[i]) {
      case 0: path.moveTo(outline[i + 1]!, outline[i + 2]!); i += 3; break;
      case 1: path.lineTo(outline[i + 1]!, outline[i + 2]!); i += 3; break;
      case 2: path.bezierCurveTo(outline[i + 1]!, outline[i + 2]!, outline[i + 3]!, outline[i + 4]!, outline[i + 5]!, outline[i + 6]!); i += 7; break;
      default: path.closePath(); i += 1;
    }
  }
  return path;
}
