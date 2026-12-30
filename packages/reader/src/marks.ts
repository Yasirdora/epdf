/**
 * What a person adds to a page: a signature drawn by hand or lifted from a
 * photo, a line of text. Positions are given as the page is seen, in points
 * from its top left corner, whatever its /Rotate or crop box says.
 */
import { UnsupportedCharacterError, encodeWinAnsi, getFontMetrics } from '@epdf/core';
import type { Page, PdfFile } from './file.js';
import { rectangle } from './file.js';
import { apply, invert, multiply, pageMatrix, type Matrix } from './matrix.js';
import { Dict, Name, Ref, type PdfValue } from './objects.js';
import { Update, dictOf } from './update.js';

export type Rgb = readonly [red: number, green: number, blue: number];

/** Part of a pen's stroke with one width: x, y, x, y, … */
export interface InkLine {
  width: number;
  points: readonly number[];
}

interface Box {
  /** counted from 0 */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 0 to 255 each */
  color: Rgb;
}
/** Strokes on a pad of `pad` units, scaled into the box. */
export type Ink = Box & { kind: 'ink'; pad: readonly [width: number, height: number]; lines: readonly InkLine[] };
/** Only how opaque each pixel is; the colour is the mark's own. */
export type Lifted = Box & { kind: 'lifted'; pixels: readonly [width: number, height: number]; alpha: Uint8Array };
/** One line in Helvetica; the box should come from measureText. */
export type Text = Box & { kind: 'text'; text: string; size: number };
export type Mark = Ink | Lifted | Text;

/** Where the baseline stands below the top of a line's box, and how high the box is, in font sizes. */
export const TEXT_BASELINE = 0.95;
export const TEXT_HEIGHT = 1.22;

/** The box of a line of text in points; undefined when Helvetica has no letters for it (draw it as a picture then). */
export function measureText(text: string, size: number): { width: number; height: number } | undefined {
  try {
    const metrics = getFontMetrics('Helvetica');
    let width = 0;
    for (const code of encodeWinAnsi(text)) width += metrics.widthOfByte(code);
    return { width: (width / 1000) * size, height: TEXT_HEIGHT * size };
  } catch (error) {
    if (error instanceof UnsupportedCharacterError) return undefined;
    throw error;
  }
}

/** The file with the marks on its pages. The original bytes stand unchanged at its beginning. */
export function addMarks(file: PdfFile, marks: readonly Mark[]): Uint8Array {
  const update = new Update(file);
  const fields = signatureFields(file);
  for (const mark of marks) {
    const page = file.pages[mark.page];
    if (!page) throw new Error(`marks: there is no page ${mark.page + 1}`);
    if (!(mark.width > 0 && mark.height > 0)) continue;
    const back = invert(pageMatrix(page))!;
    // The form's box has its origin bottom left, as everything in PDF; what is seen has it top left.
    const place: Matrix = [1, 0, 0, -1, mark.x, mark.y + mark.height];
    update.draw(page, makeForm(update, mark), multiply(back, place));
    if (mark.kind !== 'text') for (const field of fields) if (field.page === mark.page && covers(mark, field)) hide(update, file, field);
  }
  return update.bytes();
}

function makeForm(update: Update, mark: Mark): Ref {
  const box: PdfValue = [0, 0, mark.width, mark.height];
  const entries: Record<string, PdfValue> = { Type: Name.of('XObject'), Subtype: Name.of('Form'), BBox: box };
  const color = mark.color.map((value) => round(value / 255)).join(' ');
  if (mark.kind === 'ink') {
    // Half a line may stand over the edge of the box.
    const over = Math.max(0, ...mark.lines.map(({ width }) => width)) * (mark.width / mark.pad[0]);
    entries.BBox = [-over, -over, mark.width + over, mark.height + over];
    return update.stream(entries, bytesOf(inkContent(mark, color)));
  }
  if (mark.kind === 'text') {
    const font = dictOf({ Type: Name.of('Font'), Subtype: Name.of('Type1'), BaseFont: Name.of('Helvetica'), Encoding: Name.of('WinAnsiEncoding') });
    entries.Resources = dictOf({ Font: dictOf({ F1: update.add(font) }) });
    const hex = [...encodeWinAnsi(mark.text)].map((code) => code.toString(16).padStart(2, '0')).join('');
    return update.stream(entries, bytesOf(`BT /F1 ${round(mark.size)} Tf ${color} rg 0 ${round(mark.height - TEXT_BASELINE * mark.size)} Td <${hex}> Tj ET\n`));
  }
  const [width, height] = mark.pixels;
  if (mark.alpha.length !== width * height) throw new Error('marks: the picture has the wrong size');
  const picture = { Type: Name.of('XObject'), Subtype: Name.of('Image'), BitsPerComponent: 8 };
  const mask = update.stream({ ...picture, Width: width, Height: height, ColorSpace: Name.of('DeviceGray'), Interpolate: true }, mark.alpha);
  // One pixel of colour under a mask of any size.
  const ink = update.stream({ ...picture, Width: 1, Height: 1, ColorSpace: Name.of('DeviceRGB'), SMask: mask }, Uint8Array.from(mark.color));
  entries.Resources = dictOf({ XObject: dictOf({ I1: ink }) });
  return update.stream(entries, bytesOf(`q ${round(mark.width)} 0 0 ${round(mark.height)} 0 0 cm /I1 Do Q\n`));
}

function inkContent({ lines, pad, width, height }: Ink, color: string): string {
  const out = [`${color} RG 1 J 1 j`, `${round(width / pad[0])} 0 0 ${round(-height / pad[1])} 0 ${round(height)} cm`];
  for (const { width: pen, points } of lines) {
    if (points.length < 2) continue;
    out.push(`${round(pen)} w ${round(points[0]!)} ${round(points[1]!)} m`);
    // A dot is a line without length: round caps make it a circle.
    if (points.length === 2) out.push(`${round(points[0]!)} ${round(points[1]!)} l`);
    for (let i = 2; i + 1 < points.length; i += 2) out.push(`${round(points[i]!)} ${round(points[i + 1]!)} l`);
    out.push('S');
  }
  return out.join('\n') + '\n';
}

const round = (value: number): string => String(Math.round(value * 10000) / 10000);
const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

// ---- signature fields

export interface SignatureField {
  page: number;
  /** as the page is seen, in points from its top left corner */
  x: number;
  y: number;
  width: number;
  height: number;
  ref: Ref | undefined;
  dict: Dict;
}

/** The empty signature fields of a form: the places where the sender wants a signature. */
export function signatureFields(file: PdfFile): SignatureField[] {
  const found: SignatureField[] = [];
  file.pages.forEach((page, number) => {
    const annotations = page.dict.get('Annots');
    if (!Array.isArray(annotations)) return;
    for (const raw of annotations) {
      const dict = file.resolve(raw);
      if (!(dict instanceof Dict) || dict.name('Subtype') !== 'Widget' || ((dict.number('F') ?? 0) & 2)) continue;
      if (inherited(dict, 'FT') !== 'Sig' || dict.has('V') || dict.dict('Parent')?.has('V')) continue;
      const box = rectangle(dict.numbers('Rect'));
      if (box) found.push({ page: number, ...seen(page, box), ref: raw instanceof Ref ? raw : undefined, dict });
    }
  });
  return found;
}

/** True when the file already carries a digital signature. */
export function hasDigitalSignature(file: PdfFile): boolean {
  const fields = file.root?.dict('AcroForm');
  return ((fields?.number('SigFlags') ?? 0) & 1) === 1 && someField(file, fields?.get('Fields') ?? null, 0);
}

function someField(file: PdfFile, fields: PdfValue, depth: number): boolean {
  if (!Array.isArray(fields) || depth > 20) return false;
  return fields.some((raw) => {
    const dict = file.resolve(raw);
    return dict instanceof Dict && ((inherited(dict, 'FT') === 'Sig' && dict.dict('V') !== undefined) || someField(file, dict.get('Kids'), depth + 1));
  });
}

function inherited(dict: Dict, key: string): string | undefined {
  let node: Dict | undefined = dict;
  for (let i = 0; node && i < 20; i++, node = node.dict('Parent')) if (node.has(key)) return node.name(key);
  return undefined;
}

function seen(page: Page, [left, bottom, right, top]: Page['box']): { x: number; y: number; width: number; height: number } {
  const matrix = pageMatrix(page);
  const [ax, ay] = apply(matrix, left, bottom);
  const [bx, by] = apply(matrix, right, top);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
}

/** Does the mark lie on the field, by its middle? */
function covers(mark: Mark, field: SignatureField): boolean {
  const x = mark.x + mark.width / 2;
  const y = mark.y + mark.height / 2;
  return x >= field.x && x <= field.x + field.width && y >= field.y && y <= field.y + field.height;
}

/** A field that was signed by hand must not go on asking for a signature on top of it. */
function hide(update: Update, file: PdfFile, { ref, dict }: SignatureField): void {
  if (!ref || !file.resolve(ref)) return;
  const own = dictOf(Object.fromEntries(dict.entries));
  own.entries.set('F', (dict.number('F') ?? 0) | 2);
  update.replace(ref, own);
}
