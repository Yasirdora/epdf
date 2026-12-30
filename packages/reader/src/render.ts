/** Draws a page onto a canvas. */
import { describe } from './appearance.js';
import { Layers } from './layers.js';
import { Painter, type Canvas, type Job } from './painter.js';
import type { Page, PdfFile } from './file.js';
import { apply, multiply, pageMatrix, pageSize, toMatrix, type Matrix } from './matrix.js';
import { Dict, PdfString, Stream } from './objects.js';
import { PictureReader } from './picture.js';
import { contentStreams } from './update.js';

export interface RenderOptions {
  /** pixels for each point; 1 when left out */
  scale?: number;
  createCanvas?: (width: number, height: number) => Canvas;
  signal?: AbortSignal;
}

export interface Rendered {
  canvas: Canvas;
  /** The page's text in the order it is drawn, for people who listen to it. */
  text: string;
  /** What could not be drawn as the file wants it. Empty: the page is complete. */
  missing: string[];
}

/** So long the page may hold up everything else at a time. */
const SLICE = 14;
const MOST_SIDE = 16384;

export async function renderPage(file: PdfFile, page: Page, options: RenderOptions = {}): Promise<Rendered> {
  const size = pageSize(page);
  // No browser has canvases of any size: a page beyond that comes out smaller instead of empty.
  const scale = Math.min(options.scale ?? 1, MOST_SIDE / size.width, MOST_SIDE / size.height);
  const createCanvas = options.createCanvas ?? browserCanvas;
  const canvas = createCanvas(Math.max(1, Math.round(size.width * scale)), Math.max(1, Math.round(size.height * scale)));
  const missing = new Set<string>();
  const job: Job = { file, pictures: new PictureReader(file), layers: new Layers(file), fonts: new Map(), glyphs: new WeakMap(), createCanvas, report: (problem) => missing.add(problem), active: new Set(), shadings: new Map(), tiles: new Map(), spare: [], text: [], slice: SLICE };
  const painter = new Painter(job, canvas, pageMatrix(page, scale));
  for (const _ of drawPage(painter, file, page)) {
    options.signal?.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve));
  }
  painter.paper();
  return { canvas, text: job.text.join('').replace(/[ \t]+\n/g, '\n').trim(), missing: [...missing] };
}

function* drawPage(painter: Painter, file: PdfFile, page: Page): Generator<void> {
  // The streams are one content: an operator's operands may stand in the stream before.
  const parts: Uint8Array[] = [];
  for (const stream of contentStreams(file, page.dict)) {
    try {
      parts.push(file.data(stream), NEWLINE);
    } catch (error) {
      painter.report(`a part of the page can't be read (${error instanceof Error ? error.message : 'unknown'})`);
    }
  }
  yield* painter.content(joined(parts), page.resources ?? new Dict());
  painter.reset();
  yield* drawAnnotations(painter, file, page);
}

const NEWLINE = Uint8Array.of(10);

function joined(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** Filled fields, stamps, notes: each brings its own little drawing (12.5.5). */
function* drawAnnotations(painter: Painter, file: PdfFile, page: Page): Generator<void> {
  const list = page.dict.get('Annots');
  if (!Array.isArray(list)) return;
  for (const raw of list) {
    const annotation = file.resolve(raw);
    if (!(annotation instanceof Dict) || (annotation.number('F') ?? 0) & (2 | 32) || annotation.name('Subtype') === 'Popup') continue;
    if (annotation.has('OC') && !painter.visible(annotation.raw('OC')!)) continue;
    const form = appearance(annotation);
    const rect = annotation.numbers('Rect');
    if (!rect || rect.length < 4) continue;
    if (form) {
      const place = fit(form, rect);
      if (place) yield* painter.form(form, place);
    } else if (!annotation.has('AP')) {
      const described = describe(annotation);
      if (described) yield* painter.form(described);
      else if (isFilled(annotation)) painter.report('a filled field has no picture of its own');
      else if (HAS_TO_SHOW.has(annotation.name('Subtype') ?? '')) painter.report(`a comment (${annotation.name('Subtype')}) has no picture of its own`);
    }
  }
}

/** Kinds whose content would be lost if they can't be drawn; links, widgets and pop-ups have nothing to show. */
const HAS_TO_SHOW = new Set(['FreeText', 'Stamp', 'Ink', 'Line', 'Polygon', 'PolyLine', 'Redact']);

function isFilled(annotation: Dict): boolean {
  const kind = annotation.name('FT') ?? annotation.dict('Parent')?.name('FT');
  const value = annotation.get('V') ?? annotation.dict('Parent')?.get('V') ?? null;
  return annotation.name('Subtype') === 'Widget' && (kind === 'Tx' || kind === 'Ch') && value !== null && !(value instanceof PdfString && !value.bytes.length);
}

function appearance(annotation: Dict): Stream | undefined {
  const normal = annotation.dict('AP')?.get('N');
  if (normal instanceof Stream) return normal;
  if (!(normal instanceof Dict)) return undefined;
  const state = annotation.name('AS');
  return state ? normal.stream(state) : undefined;
}

/** The matrix that brings the appearance's box, as its own Matrix leaves it, onto the annotation's rectangle. */
function fit(form: Stream, rect: number[]): Matrix | undefined {
  const box = form.dict.numbers('BBox');
  if (!box || box.length < 4) return undefined;
  const own = toMatrix(form.dict.numbers('Matrix'));
  const corners = [[box[0]!, box[1]!], [box[2]!, box[1]!], [box[0]!, box[3]!], [box[2]!, box[3]!]].map(([x, y]) => apply(own, x!, y!));
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const [left, bottom, width, height] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  if (!width || !height) return undefined;
  const a = Math.abs(rect[2]! - rect[0]!) / width;
  const d = Math.abs(rect[3]! - rect[1]!) / height;
  return multiply([1, 0, 0, 1, Math.min(rect[0]!, rect[2]!), Math.min(rect[1]!, rect[3]!)], [a, 0, 0, d, -left * a, -bottom * d]);
}

function browserCanvas(width: number, height: number): Canvas {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
