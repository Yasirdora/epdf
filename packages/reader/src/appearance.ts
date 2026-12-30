/**
 * Annotations that bring no drawing of their own (ISO 32000-2, 12.5.6): the
 * plain ones are drawn from their description, as other readers do.
 */
import { Dict, Name, Stream, type PdfValue } from './objects.js';
import { dictOf } from './update.js';

/** A form in the page's own coordinates; undefined for a kind that has to bring its drawing. */
export function describe(annotation: Dict): Stream | undefined {
  const kind = annotation.name('Subtype') ?? '';
  const draw = DRAW[kind];
  const rect = annotation.numbers('Rect');
  if (!Object.prototype.hasOwnProperty.call(DRAW, kind) || !draw || !rect || rect.length < 4) return undefined;
  const width = annotation.dict('BS')?.number('W') ?? (annotation.array('Border')?.[2] as number | undefined) ?? 1;
  const line = color(annotation.numbers('C'), 'RG');
  const fill = color(annotation.numbers('IC'), 'rg');
  const content = draw({ annotation, rect: rect as Rect, width, line, fill });
  if (!content) return undefined;
  const alpha = annotation.number('CA') ?? 1;
  const state = dictOf({ ca: alpha, CA: alpha, BM: Name.of(kind === 'Highlight' ? 'Multiply' : 'Normal') });
  const box = grown(rect, Math.max(width * 4, 12));
  const entries: Record<string, PdfValue> = { Subtype: Name.of('Form'), BBox: box, Resources: dictOf({ ExtGState: dictOf({ G: state }) }) };
  return new Stream(dictOf(entries), Uint8Array.from(`/G gs ${width} w ${line} ${fill}\n${content}`, (char) => char.charCodeAt(0)));
}

type Rect = [number, number, number, number];
interface Description {
  annotation: Dict;
  rect: Rect;
  width: number;
  /** operators that set the colours; '' when the annotation names none */
  line: string;
  fill: string;
}

const DRAW: Record<string, (description: Description) => string | undefined> = {
  Square: ({ rect, width, line, fill, annotation }) => {
    const [x0, y0, x1, y1] = inner(rect, width, annotation);
    return `${x0} ${y0} ${x1 - x0} ${y1 - y0} re ${finish(line, fill, width)}`;
  },
  Circle: ({ rect, width, line, fill, annotation }) => `${ellipse(inner(rect, width, annotation))} ${finish(line, fill, width)}`,
  Line: ({ annotation }) => polyline(annotation.numbers('L'), 'S'),
  PolyLine: ({ annotation }) => polyline(annotation.numbers('Vertices'), 'S'),
  Polygon: ({ annotation, line, fill, width }) => polyline(annotation.numbers('Vertices'), `h ${finish(line, fill, width)}`),
  Ink: ({ annotation }) => {
    const lines = annotation.array('InkList')?.map((points) => (Array.isArray(points) ? polyline(points.filter(isNumber), 'S') : ''));
    return lines && `1 J 1 j ${lines.join(' ')}`;
  },
  Highlight: ({ annotation }) => quads(annotation, ([x0, y0, x1, y1, x2, y2, x3, y3]) => `${x0} ${y0} m ${x1} ${y1} l ${x3} ${y3} l ${x2} ${y2} l h`, `${color(annotation.numbers('C'), 'rg')} `, ' f'),
  Underline: ({ annotation }) => quads(annotation, ([, , , , x2, y2, x3, y3]) => `${x2} ${y2 + 1} m ${x3} ${y3 + 1} l`, '', ' S'),
  StrikeOut: ({ annotation }) => quads(annotation, ([x0, y0, x1, y1, x2, y2, x3, y3]) => `${(x0 + x2) / 2} ${(y0 + y2) / 2} m ${(x1 + x3) / 2} ${(y1 + y3) / 2} l`, '', ' S'),
  Squiggly: ({ annotation }) => {
    // Bound the whole annotation, even when it spans many lines.
    let remaining = 100000;
    return quads(annotation, ([, , , , x2, y2, x3]) => {
      const steps = Math.max(0, Math.ceil((x3 - x2) / 2));
      if (!Number.isFinite(steps) || steps > remaining) return undefined;
      remaining -= steps;
      let path = `${x2} ${y2 + 1} m`;
      for (let i = 1; i < steps; i++) path += ` ${x2 + i * 2} ${y2 + (i % 2 ? 3 : 1)} l`;
      return path;
    }, '', ' S');
  },
};

const isNumber = (value: PdfValue): value is number => typeof value === 'number';
const grown = ([x0, y0, x1, y1]: number[], by: number): number[] => [Math.min(x0!, x1!) - by, Math.min(y0!, y1!) - by, Math.max(x0!, x1!) + by, Math.max(y0!, y1!) + by];

function color(values: number[] | undefined, operator: 'RG' | 'rg'): string {
  if (!values?.length) return '';
  const name = values.length === 1 ? 'G' : values.length === 4 ? 'K' : 'RG';
  return `${values.join(' ')} ${operator === 'RG' ? name : name.toLowerCase()}`;
}

function finish(line: string, fill: string, width: number): string {
  const stroke = width > 0 && line !== '';
  return fill ? (stroke ? 'B' : 'f') : stroke ? 'S' : 'n';
}

/** The rectangle less its differences (RD) and half the line. */
function inner([x0, y0, x1, y1]: Rect, width: number, annotation: Dict): Rect {
  const [left, bottom, right, top] = (annotation.numbers('RD') ?? [0, 0, 0, 0]) as Rect;
  const half = width / 2;
  return [Math.min(x0, x1) + left + half, Math.min(y0, y1) + bottom + half, Math.max(x0, x1) - right - half, Math.max(y0, y1) - top - half];
}

/** Four curves; 0.5523 is where their handles have to stand for a circle. */
function ellipse([x0, y0, x1, y1]: Rect): string {
  const [x, y, a, b] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2];
  const [i, k] = [a * 0.5523, b * 0.5523];
  return `${x0} ${y} m ${x0} ${y + k} ${x - i} ${y1} ${x} ${y1} c ${x + i} ${y1} ${x1} ${y + k} ${x1} ${y} c ${x1} ${y - k} ${x + i} ${y0} ${x} ${y0} c ${x - i} ${y0} ${x0} ${y - k} ${x0} ${y} c h`;
}

function polyline(points: number[] | undefined, end: string): string | undefined {
  if (!points || points.length < 4) return undefined;
  let path = `${points[0]} ${points[1]} m`;
  for (let i = 2; i + 1 < points.length; i += 2) path += ` ${points[i]} ${points[i + 1]} l`;
  return `${path} ${end}`;
}

/** The marked words, each with its four corners: top left, top right, bottom left, bottom right, as programs write them. */
function quads(annotation: Dict, draw: (corners: [number, number, number, number, number, number, number, number]) => string | undefined, before: string, after: string): string | undefined {
  const points = annotation.numbers('QuadPoints');
  if (!points || points.length < 8) return undefined;
  const parts: string[] = [];
  for (let i = 0; i + 7 < points.length; i += 8) {
    const part = draw(points.slice(i, i + 8) as [number, number, number, number, number, number, number, number]);
    if (!part) return undefined;
    parts.push(part);
  }
  return before + parts.join(' ') + after;
}
