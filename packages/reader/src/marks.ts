/**
 * What a person adds to a page: a signature drawn by hand or lifted from a
 * photo, a line of text. Positions are given as the page is seen, in points
 * from its top left corner, whatever its /Rotate or crop box says.
 */
import { UnsupportedCharacterError, encodeWinAnsi, getFontMetrics } from '@epdf/core';
import type { Page, PdfFile } from './file.js';
import { rectangle } from './file.js';
import { apply, invert, multiply, pageMatrix, type Matrix } from './matrix.js';
import { Dict, Name, PdfString, Ref, dictOf, inherited, isName, latin1Bytes, type PdfValue } from './objects.js';
import { Update } from './update.js';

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

export interface MarkOptions {
  /**
   * A certified file (DocMDP) allows no drawing on its pages; below level 3 not
   * even a stamp. Adding to it makes its certificate invalid, so addMarks
   * refuses unless this is true.
   */
  breakCertification?: boolean;
}

/**
 * The file with the marks on its pages. The original bytes stand unchanged at its beginning.
 *
 * A mark becomes part of the page's content. Where that would hide it or harm
 * the file, it becomes a locked stamp above the page instead: under a form
 * field or another annotation, which readers paint over the content, and in a
 * digitally signed file, where a stamp is a change the signature allows for
 * and new content is not, and on a page whose content can't be read to its end.
 */
export function addMarks(file: PdfFile, marks: readonly Mark[], options: MarkOptions = {}): Uint8Array {
  const level = certification(file);
  if (level !== undefined && level < 3 && !options.breakCertification) {
    throw new Error(`marks: this PDF is certified and allows no additions (DocMDP level ${level}); adding to it makes the certificate invalid`);
  }
  const update = new Update(file);
  const fields = signatureFields(file);
  const signed = hasDigitalSignature(file);
  const hidden = new Set<Dict>();
  for (const mark of marks) {
    const page = file.pages[mark.page];
    if (!page) throw new Error(`marks: there is no page ${mark.page + 1}`);
    if (!(mark.width > 0 && mark.height > 0)) continue;
    // In a signed file the fields stay as they are: changing one is more than a signature may allow for, and the stamp lies above it.
    if (mark.kind !== 'text' && !signed) {
      for (const field of fields) if (field.page === mark.page && covers(mark, field) && hide(update, file, field)) hidden.add(field.dict);
    }
    const back = invert(pageMatrix(page))!;
    // The form's box has its origin bottom left, as everything in PDF; what is seen has it top left.
    const place: Matrix = [1, 0, 0, -1, mark.x, mark.y + mark.height];
    const matrix = multiply(back, place);
    if (signed || liesUnderAnnotation(file, page, mark, hidden) || !update.canDrawOn(page)) update.annotate(page, stamp(update, mark, matrix));
    else update.draw(page, makeForm(update, mark).form, matrix);
  }
  return update.bytes();
}

/** Print, ReadOnly, Locked, LockedContents (table 167): shown on paper too, and not to be moved, changed or deleted. */
const STAMP_FLAGS = 4 | 64 | 128 | 512;

/** The mark as an annotation: its form brings the matrix that puts it on the page, and the rectangle is where that lands. */
function stamp(update: Update, mark: Mark, matrix: Matrix): Dict {
  const { form, box } = makeForm(update, mark, matrix);
  const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]].map(([x, y]) => apply(matrix, x!, y!));
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return dictOf({
    Type: Name.of('Annot'), Subtype: Name.of('Stamp'), Rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    F: STAMP_FLAGS, Border: [0, 0, 0], Contents: textString(mark.kind === 'text' ? mark.text : 'Signature'), AP: dictOf({ N: form }),
  });
}

/** A text string (7.9.2.2): one byte for each character where that is enough, else UTF-16 behind its mark. */
function textString(text: string): PdfString {
  if (/^[\x20-\x7e]*$/.test(text)) return new PdfString(latin1Bytes(text));
  const bytes = [0xfe, 0xff];
  for (let i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i) >> 8, text.charCodeAt(i) & 255);
  return new PdfString(Uint8Array.from(bytes));
}

/** Readers paint annotations over the content, and form fields with a highlight of their own: content under one is hidden. */
function liesUnderAnnotation(file: PdfFile, page: Page, mark: Mark, hidden: ReadonlySet<Dict>): boolean {
  const annotations = page.dict.get('Annots');
  if (!Array.isArray(annotations)) return false;
  return annotations.some((raw) => {
    const dict = file.resolve(raw);
    if (!(dict instanceof Dict) || hidden.has(dict) || NOTHING_TO_SHOW.has(dict.name('Subtype') ?? '') || (dict.number('F') ?? 0) & (HIDDEN | NO_VIEW)) return false;
    const box = rectangle(dict.numbers('Rect'));
    if (!box) return false;
    const over = seen(page, box);
    return over.x < mark.x + mark.width && mark.x < over.x + over.width && over.y < mark.y + mark.height && mark.y < over.y + over.height;
  });
}

const HIDDEN = 2;
const NO_VIEW = 32;
const NOTHING_TO_SHOW = new Set(['Link', 'Popup']);

/** The form that draws a mark, and its box. With a matrix it places itself, as an annotation's appearance has to. */
function makeForm(update: Update, mark: Mark, matrix?: Matrix): { form: Ref; box: number[] } {
  let box = [0, 0, mark.width, mark.height];
  // Half a line of ink may stand over the edge of the box.
  if (mark.kind === 'ink') {
    const over = Math.max(0, ...mark.lines.map(({ width }) => width)) * (mark.width / mark.pad[0]);
    box = [-over, -over, mark.width + over, mark.height + over];
  }
  // Resources of its own, even where it needs none: without them Apple's reader draws an annotation's form in black.
  const entries: Record<string, PdfValue> = { Type: Name.of('XObject'), Subtype: Name.of('Form'), BBox: box, Resources: dictOf({}), ...(matrix ? { Matrix: [...matrix] } : {}) };
  const color = mark.color.map((value) => round(value / 255)).join(' ');
  if (mark.kind === 'ink') return { form: update.stream(entries, latin1Bytes(inkContent(mark, color))), box };
  if (mark.kind === 'text') {
    const font = dictOf({ Type: Name.of('Font'), Subtype: Name.of('Type1'), BaseFont: Name.of('Helvetica'), Encoding: Name.of('WinAnsiEncoding') });
    entries.Resources = dictOf({ Font: dictOf({ F1: update.add(font) }) });
    const hex = [...encodeWinAnsi(mark.text)].map((code) => code.toString(16).padStart(2, '0')).join('');
    const content = `BT /F1 ${round(mark.size)} Tf ${color} rg 0 ${round(mark.height - TEXT_BASELINE * mark.size)} Td <${hex}> Tj ET\n`;
    return { form: update.stream(entries, latin1Bytes(content)), box };
  }
  const [width, height] = mark.pixels;
  if (mark.alpha.length !== width * height) throw new Error('marks: the picture has the wrong size');
  const picture = { Type: Name.of('XObject'), Subtype: Name.of('Image'), BitsPerComponent: 8 };
  const mask = update.stream({ ...picture, Width: width, Height: height, ColorSpace: Name.of('DeviceGray'), Interpolate: true }, mark.alpha);
  // One pixel of colour under a mask of any size.
  const ink = update.stream({ ...picture, Width: 1, Height: 1, ColorSpace: Name.of('DeviceRGB'), SMask: mask }, Uint8Array.from(mark.color));
  entries.Resources = dictOf({ XObject: dictOf({ I1: ink }) });
  return { form: update.stream(entries, latin1Bytes(`q ${round(mark.width)} 0 0 ${round(mark.height)} 0 0 cm /I1 Do Q\n`)), box };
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
      if (!(dict instanceof Dict) || dict.name('Subtype') !== 'Widget' || ((dict.number('F') ?? 0) & HIDDEN)) continue;
      if (!isName(inherited(dict, 'FT'), 'Sig') || inherited(dict, 'V') !== null) continue;
      const box = rectangle(dict.numbers('Rect'));
      if (box) found.push({ page: number, ...seen(page, box), ref: raw instanceof Ref ? raw : undefined, dict });
    }
  });
  return found;
}

/** True when the file already carries a digital signature. */
export function hasDigitalSignature(file: PdfFile): boolean {
  // SigFlags should say so, but not every signing program sets it: the fields themselves are asked.
  return certification(file) !== undefined || someField(file, file.root?.dict('AcroForm')?.get('Fields') ?? null, 0);
}

/**
 * What the author of a certified file allows (DocMDP, 12.8.2.2): 1 nothing,
 * 2 filling in forms and signing, 3 annotations as well. Undefined for a file
 * that is not certified.
 */
export function certification(file: PdfFile): 1 | 2 | 3 | undefined {
  const signature = file.root?.dict('Perms')?.dict('DocMDP');
  if (!signature) return undefined;
  for (const reference of signature.array('Reference') ?? []) {
    if (!(reference instanceof Dict) || reference.name('TransformMethod') !== 'DocMDP') continue;
    const level = reference.dict('TransformParams')?.number('P');
    if (level === 1 || level === 3) return level;
  }
  return 2;
}

function someField(file: PdfFile, fields: PdfValue, depth: number): boolean {
  if (!Array.isArray(fields) || depth > 20) return false;
  return fields.some((raw) => {
    const dict = file.resolve(raw);
    return dict instanceof Dict && ((isName(inherited(dict, 'FT'), 'Sig') && dict.dict('V') !== undefined) || someField(file, dict.get('Kids'), depth + 1));
  });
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

/** A field that was signed by hand must not go on asking for a signature on top of it. False for a field that can't be changed. */
function hide(update: Update, file: PdfFile, { ref, dict }: SignatureField): boolean {
  if (!ref || !file.resolve(ref)) return false;
  const own = new Dict();
  for (const [key, value] of dict.entries) own.entries.set(key, value);
  own.entries.set('F', (dict.number('F') ?? 0) | HIDDEN);
  update.replace(ref, own);
  return true;
}
