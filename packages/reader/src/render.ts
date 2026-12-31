/** Draws a page onto a canvas. */
import { describe } from './appearance.js';
import { utf16 } from './cmap.js';
import { LARGEST } from './filters.js';
import { Layers } from './layers.js';
import { Painter, TooLong, readContent, type Canvas, type Job } from './painter.js';
import type { Page, PdfFile } from './file.js';
import { apply, multiply, pageMatrix, pageSize, toMatrix, type Matrix } from './matrix.js';
import { Dict, Name, PdfString, Stream, inherited, type PdfValue } from './objects.js';
import { PictureReader } from './picture.js';
import { contentStreams, joinContent } from './content.js';

export interface RenderOptions {
  /** pixels for each point; 1 when left out */
  scale?: number;
  createCanvas?: (width: number, height: number) => Canvas;
  signal?: AbortSignal;
  /**
   * Milliseconds a page may take; 30 seconds when left out. A page that is not
   * done by then is returned as far as it got, and `missing` says so. A file
   * can be made to draw for ever; this is what ends it.
   */
  timeLimit?: number;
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
const TIME_LIMIT = 30_000;

export async function renderPage(file: PdfFile, page: Page, options: RenderOptions = {}): Promise<Rendered> {
  const size = pageSize(page);
  // No browser has canvases of any size: a page beyond that comes out smaller instead of empty.
  const scale = Math.min(options.scale ?? 1, MOST_SIDE / size.width, MOST_SIDE / size.height);
  const createCanvas = options.createCanvas ?? browserCanvas;
  const canvas = createCanvas(Math.max(1, Math.round(size.width * scale)), Math.max(1, Math.round(size.height * scale)));
  const missing = new Set<string>();
  const timeLimit = options.timeLimit ?? TIME_LIMIT;
  const report = (problem: string): void => {
    missing.add(problem);
  };
  const job: Job = {
    file, pictures: new PictureReader(file, report), layers: new Layers(file), fonts: new Map(), glyphs: new WeakMap(), createCanvas,
    report, active: new Set(), shadings: new Map(), tiles: new Map(), spare: [], text: [], letters: 0,
    slice: SLICE, deadline: performance.now() + timeLimit,
  };
  const painter = new Painter(job, canvas, pageMatrix(page, scale));
  try {
    for (const _ of drawPage(painter, job, page)) {
      options.signal?.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve));
    }
  } catch (error) {
    if (!(error instanceof TooLong)) throw error;
    missing.add(`the page was not done after ${timeLimit / 1000} seconds; it is shown as far as it got`);
  }
  painter.paper();
  return { canvas, text: job.text.join('').replace(/[ \t]+\n/g, '\n').trim(), missing: [...missing] };
}

function* drawPage(painter: Painter, job: Job, page: Page): Generator<void> {
  const { file } = job;
  if (page.dict.repeated) painter.report('the page names an entry twice with different values; other readers may show the other one');
  const parts: Uint8Array[] = [];
  let size = 0;
  for (const stream of contentStreams(file, page.dict)) {
    try {
      const part = readContent(file, stream, job.report);
      // One packed stream named a thousand times is small in the file and endless in memory.
      if ((size += part.length) > LARGEST) throw new Error('the content is larger than any page needs');
      parts.push(part);
    } catch (error) {
      painter.report(`a part of the page can't be read (${error instanceof Error ? error.message : 'unknown'})`);
    }
  }
  yield* painter.content(joinContent(parts), page.resources ?? new Dict());
  painter.reset();
  yield* drawAnnotations(painter, job, page);
}

/** Filled fields, stamps, notes: each brings its own little drawing (12.5.5). */
function* drawAnnotations(painter: Painter, job: Job, page: Page): Generator<void> {
  const { file } = job;
  const list = page.dict.get('Annots');
  if (!Array.isArray(list)) return;
  for (const raw of list) {
    const annotation = file.resolve(raw);
    if (!(annotation instanceof Dict) || (annotation.number('F') ?? 0) & (HIDDEN | NO_VIEW) || annotation.name('Subtype') === 'Popup') continue;
    if (annotation.has('OC') && !painter.visible(annotation.raw('OC')!)) continue;
    const form = appearance(annotation);
    const rect = annotation.numbers('Rect');
    if (!rect || rect.length < 4) continue;
    const field = fieldOf(annotation);
    if (field?.kind === 'Btn' && !stateFits(annotation, field)) painter.report('a box of the form is drawn in another state than its value says');
    if (form) {
      const box = form.dict.numbers('BBox');
      const place = fit(box, form, rect);
      const before = job.text.length;
      const letters = job.letters;
      if (place) yield* painter.form(form, place);
      else if (!box || box.length < 4) painter.report('the picture of an annotation has no size');
      const wanted = field && textOf(field);
      // A box may be ticked with a drawn line, and the other buttons of its group are empty by right.
      if (field && field.kind !== 'Btn' && isFilled(field) && job.letters === letters) painter.report('a filled field is shown empty');
      else if (wanted && !sameText(wanted, job.text.slice(before).join(''))) painter.report('a field shows another text than the value it holds');
    } else if (!annotation.has('AP')) {
      const described = describe(annotation);
      if (described) yield* painter.form(described);
      else if (field && isFilled(field)) painter.report('a filled field has no picture of its own');
      else if (HAS_TO_SHOW.has(annotation.name('Subtype') ?? '')) painter.report(`a comment (${annotation.name('Subtype')}) has no picture of its own`);
    }
  }
}

/** Annotation flags (table 167): not shown at all, and not shown on a screen. */
const HIDDEN = 2;
const NO_VIEW = 32;

/** Kinds whose content would be lost if they can't be drawn; links, widgets and pop-ups have nothing to show. */
const HAS_TO_SHOW = new Set(['FreeText', 'Stamp', 'Ink', 'Line', 'Polygon', 'PolyLine', 'Redact']);

interface Field {
  /** Tx, Ch, Btn or Sig */
  kind: string | undefined;
  value: PdfValue;
  flags: number;
  /** a script of the form writes the value in its own way: 1000 as 1,000.00 */
  formatted: boolean;
}

/** What a widget says about its field, itself or through the fields above it. */
function fieldOf(annotation: Dict): Field | undefined {
  if (annotation.name('Subtype') !== 'Widget') return undefined;
  const own = (key: string): PdfValue => inherited(annotation, key);
  const kind = own('FT');
  const flags = own('Ff');
  const actions = own('AA');
  return { kind: kind instanceof Name ? kind.name : undefined, value: own('V'), flags: typeof flags === 'number' ? flags : 0, formatted: actions instanceof Dict && actions.has('F') };
}

const PASSWORD = 1 << 13;
const PUSH_BUTTON = 1 << 16;

/** True for a field that has something to show, whatever it looks like: text, a choice, a box that is ticked. */
function isFilled({ kind, value, flags }: Field): boolean {
  if (kind === 'Btn') return !(flags & PUSH_BUTTON) && value instanceof Name && value.name !== 'Off';
  if (kind !== 'Tx' && kind !== 'Ch') return false;
  const values = Array.isArray(value) ? value : [value];
  return values.some((item) => item instanceof PdfString && /\S/.test(decoded(item)));
}

/** A text string (7.9.2.2): UTF-16 behind its mark, else one byte for each character. */
const decoded = ({ bytes, latin1 }: PdfString): string => (bytes[0] === 0xfe && bytes[1] === 0xff ? utf16(bytes.subarray(2)) : latin1);

/**
 * The text a field holds and its picture has to show; undefined for an empty field and for one whose
 * picture may differ by rule: a choice shows another name for its value, a password shows dots.
 */
function textOf({ kind, value, flags, formatted }: Field): string | undefined {
  if (kind !== 'Tx' || flags & PASSWORD || formatted || !(value instanceof PdfString)) return undefined;
  const text = decoded(value);
  return /\S/.test(text) ? text : undefined;
}

/**
 * A picture may show a part of a long value, and breaks its lines where it likes. Only letters this reader
 * can name on both sides are compared: a picture whose font names none says nothing.
 */
function sameText(value: string, shown: string): boolean {
  const plain = (text: string): string => text.normalize('NFKC').replace(/\s+/g, '');
  const [a, b] = [plain(value), plain(shown)];
  return !b || a.includes(b) || b.includes(a);
}

/** A check box or radio button shows the state its field's value names, or Off when that state is another button's (12.7.5.2). */
function stateFits(annotation: Dict, { value, flags }: Field): boolean {
  const states = annotation.dict('AP')?.get('N');
  const state = annotation.name('AS');
  if (flags & PUSH_BUTTON || !(value instanceof Name) || !(states instanceof Dict) || state === undefined) return true;
  return state === (states.has(value.name) ? value.name : 'Off');
}

function appearance(annotation: Dict): Stream | undefined {
  const normal = annotation.dict('AP')?.get('N');
  if (normal instanceof Stream) return normal;
  if (!(normal instanceof Dict)) return undefined;
  const state = annotation.name('AS');
  return state ? normal.stream(state) : undefined;
}

/** The matrix that brings the appearance's box, as its own Matrix leaves it, onto the annotation's rectangle. */
function fit(box: number[] | undefined, form: Stream, rect: number[]): Matrix | undefined {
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
